// Refer a friend in the web APPLICATION (#899): the card above the settings list, one Share link
// button — the browser's share sheet where there is one, else the clipboard — and the share is
// counted only once it finished.
import { dayMonthAt, type Lang } from "@eait/shared";
import { expect, test } from "./fixtures.ts";

test("the card shares the account's link and counts the share when the sheet finishes", async ({ inWebApp: page }) => {
  // Strings, not functions: this suite typechecks without the DOM library.
  await page.addInitScript("window.shared = []; navigator.share = async (data) => { window.shared.push(data); };");
  await page.goto("/#/you");
  await page.reload();
  const card = page.getByLabel("Refer a friend");
  await expect(card).toContainText("You get a free week when they buy Monthly, and 2 if they buy Yearly.");
  const counted = page.waitForRequest((r) => r.url().endsWith("/api/v1/referral/shared") && r.method() === "POST");
  await card.getByRole("button", { name: "Share link" }).click();
  expect((await counted).postDataJSON()).toEqual({ via: "web-share" });
  const shared = await page.evaluate("window.shared") as { text: string }[];
  expect(shared[0]!.text).toMatch(/^A week of Calodex free: \S+\/r\/[A-HJ-NP-Z2-9]{6}$/);
});

test("without a share sheet it copies the link instead, and says so", async ({ inWebApp: page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript("delete Navigator.prototype.share;");
  await page.goto("/#/you");
  await page.reload();
  const counted = page.waitForRequest((r) => r.url().endsWith("/api/v1/referral/shared"));
  await page.getByLabel("Refer a friend").getByRole("button", { name: "Share link" }).click();
  expect((await counted).postDataJSON()).toEqual({ via: "copy" });
  await expect(page.getByText("Link copied")).toBeVisible();
  expect(await page.evaluate("navigator.clipboard.readText()")).toMatch(/\/r\/[A-HJ-NP-Z2-9]{6}$/);
});

// Review of #600: what the referral weeks mean for this account, drawn from the server's numbers —
// the bank while a subscription runs, the date while the bonus is what keeps the account in.
const withProfile = async (page: import("@playwright/test").Page, edit: (p: Record<string, any>) => void): Promise<Record<string, any>> => {
  let edited!: (body: Record<string, any>) => void;
  const handled = new Promise<Record<string, any>>((resolve) => { edited = resolve; });
  await page.route("**/api/v1/profile", async (route) => {
    const res = await route.fetch();
    const body = await res.json() as Record<string, any>;
    edit(body);
    edited(body);
    await route.fulfill({ response: res, json: body });
  });
  // The body the handler edited, AWAITED from the handler itself. The profile request is the
  // render's second fetch — it follows the session-token POST — so `reload()`'s load event resolves
  // while it is still in flight, and a caller that read a variable the handler sets found its
  // initial value: "UTC" beside the card's Europe/Berlin, a day behind every night once the bonus
  // instant crosses 23:00 UTC (#604), and `{}` — so `timezone` undefined — when a
  // `waitForResponse` settled before the handler had run (#619).
  await page.goto("/#/you");
  await page.reload();
  return handled;
};

test("a paying referrer is told the whole weeks banked behind the subscription", async ({ inWebApp: page }) => {
  await withProfile(page, (p) => { p.referral.bankedDays = 14; });
  await expect(page.getByLabel("Refer a friend")).toContainText("2 free weeks banked, used if you stop");
});

test("a bank that is not whole weeks is told in days", async ({ inWebApp: page }) => {
  await withProfile(page, (p) => { p.referral.bankedDays = 10; });
  await expect(page.getByLabel("Refer a friend")).toContainText("10 free days banked, used if you stop");
});

// Twenty days out: a `bonusUntil` instant for the card to draw. The expected string is computed
// with the card's OWN formatter — `dayMonthAt`, the account's zone from the same response — so the
// assertion cannot drift from what the screen does: a hand-rolled `Intl` expectation in the wrong
// zone is the day-shift that went red after 23:00 UTC (#604), and one that omits the year is red
// again every December when `dayMonthAt` appends it.
const until = new Date(Date.now() + 20 * 86_400_000);
const bonusDate = (lang: Lang, zone: string): string =>
  dayMonthAt(lang, zone, until).replace(/\.$/, "");

test("while the bonus keeps the account in, the card says until when", async ({ inWebApp: page }) => {
  const p = await withProfile(page, (body) => {
    body.entitlement.active = true;
    body.entitlement.bonusUntil = until.toISOString();
  });
  await expect(page.getByLabel("Refer a friend")).toContainText(`Calodex is yours until ${bonusDate("en", String(p.timezone))}.`);
});

// German writes its short month with a full stop ("12. Okt."): the sentence's own full stop is
// that one, never a second.
test("a date that ends in a full stop ends the sentence once", async ({ inWebApp: page }) => {
  const p = await withProfile(page, (body) => {
    body.profile.lang = "de";
    body.entitlement.active = true;
    body.entitlement.bonusUntil = until.toISOString();
  });
  const card = page.getByLabel(/Freunde einladen|Refer a friend/);
  await expect(card).toContainText(`Calodex gehört dir bis ${bonusDate("de", String(p.timezone))}.`);
  await expect(card).not.toContainText("..");
});

// The board's status lines, with real plurals (#600 review).
test("a friend on their free week reads as the board draws it", async ({ inWebApp: page }) => {
  await withProfile(page, (p) => { Object.assign(p.referral, { joined: 1, subscribed: 0, weeksEarned: 0 }); });
  await expect(page.getByLabel("Refer a friend")).toContainText("1 friend joined · on their free week");
});

test("earned weeks and the counts read as the board draws them", async ({ inWebApp: page }) => {
  await withProfile(page, (p) => { Object.assign(p.referral, { joined: 2, subscribed: 1, weeksEarned: 2 }); });
  const card = page.getByLabel("Refer a friend");
  await expect(card).toContainText("2 free weeks earned");
  await expect(card).toContainText("2 friends joined · 1 subscribed");
});

// calodex_app#4187: a promo code or the invite week is not Apple's. The panel names its end — no
// "Renews", and nothing about the App Store.
test("the subscription panel of a bonus grant says until when, and nothing about Apple", async ({ inWebApp: page }) => {
  const p = await withProfile(page, (body) => {
    body.entitlement.active = true;
    body.entitlement.expiresAt = null;
    body.entitlement.bonusUntil = until.toISOString();
  });
  await page.getByRole("button", { name: /^Subscription/ }).click();
  const panel = page.getByRole("dialog");
  await expect(panel).toContainText(`until ${bonusDate("en", String(p.timezone))}`);
  await expect(panel).not.toContainText("Renews");
  await expect(panel).not.toContainText("App Store");
});
