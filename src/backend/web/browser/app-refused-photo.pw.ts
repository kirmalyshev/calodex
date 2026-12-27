// A photo refused for no subscription is kept and sent after a purchase, so it says so and offers only
// Remove; the dock is the one button, worded by the goal, else by what the plans page would offer.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

const FIXTURE = "src/backend/web/browser/fixture-meal.png";
const TITLE = "Not logged yet";
const NOTE = "We'll log it when you subscribe.";
const MUTED = "rgb(106, 111, 118)";

const PLAN = { checkoutUrl: "https://pay.example/y/{userId}", price: "€39.99", pricePerMonth: "€3.33", perMonthSave: "€3.33/month", save: "save 33%", trialDays: 3 };

interface Account { left: number; goal: string | null; trialDays: number; lapsed: boolean; sells?: boolean }

/** The profile answer as an account without a subscription; the spec moves `account` between reads. */
async function unpaid(page: Page, account: Account): Promise<void> {
  await page.route("**/v1/profile", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    body.profile.goal = account.goal;
    body.entitlement = { active: false, status: "none", expiresAt: null, productId: null, lapsed: account.lapsed };
    body.limits.freeAnalysesLeft = account.left;
    body.limits.subscriptionRequired = account.left === 0;
    const sells = account.sells !== false;
    body.paywall = {
      trialDays: account.trialDays, yearly: sells ? { ...PLAN, trialDays: account.trialDays } : null,
      monthly: sells ? { checkoutUrl: "https://pay.example/m/{userId}", price: "€4.99", trialDays: 0 } : null,
      exitOffer: null, promoCheckoutUrl: null, promoYearly: null,
      termsUrl: "https://example.com/terms", privacyUrl: "https://example.com/privacy",
    };
    await route.fulfill({ response: res, json: body });
  });
}

const refuse = { status: 402, contentType: "application/json", body: JSON.stringify({ error: "subscription-required" }) };

test("Home's row: a refused photo waits with Remove alone, and offers Try again once analyses are back", async ({ inWebApp: page }) => {
  const account: Account = { left: 1, goal: "lose", trialDays: 3, lapsed: false };
  await unpaid(page, account);
  await page.route("**/api/v1/meals/photo/queue", (r) => {
    if (r.request().method() !== "POST") return r.fallback();
    account.left = 0;
    return r.fulfill(refuse);
  });
  await page.goto("/#/");
  const picked = page.waitForResponse((r) => r.url().endsWith("/meals/photo/queue") && r.status() === 402);
  await page.locator('input[type="file"][aria-label="Upload a photo"]').setInputFiles(FIXTURE);
  await picked;
  const row = page.locator(".meal.q");
  await expect(row).toContainText(TITLE);
  await expect(page.locator(".paydock")).toHaveText("Start losing weight");
  await expect(row).toContainText(NOTE);
  await expect(row.getByRole("button")).toHaveText(["Remove"]);
  // Quiet, not the accent of a first action: the dock is the one button.
  await expect(row.getByRole("button", { name: "Remove" })).toHaveCSS("color", MUTED);

  // A host that sells no plans has no dock, so the row keeps a way to send.
  account.sells = false;
  await page.reload();
  await expect(row).not.toContainText(NOTE);
  await expect(row.getByRole("button", { name: "Try again" })).toBeVisible();
  account.sells = true;

  account.left = 2;
  await page.reload();
  await expect(row).not.toContainText(NOTE);
  await expect(row.getByRole("button", { name: "Try again" })).toBeVisible();
});

test("Chat's kept line: a refused photo waits with Remove alone", async ({ inWebApp: page }) => {
  const account: Account = { left: 1, goal: "lose", trialDays: 3, lapsed: false };
  await unpaid(page, account);
  // The first send gets no answer, so the outbox keeps it; its own retry is the one refused.
  let posts = 0;
  await page.route("**/api/v1/meals/photo", (r) => {
    if (++posts === 1) return r.abort("connectionreset");
    account.left = 0;
    return r.fulfill(refuse);
  });
  await page.goto("/#/chat");
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await page.getByRole("button", { name: "Send the photo" }).click();
  await expect.poll(() => posts).toBe(2);
  const line = page.locator(".thread li.me", { hasText: TITLE });
  await expect(line).toContainText(NOTE);
  // Remove stands flush with the words above it.
  const left = async (l: ReturnType<typeof line.getByText>) => Math.round((await l.boundingBox())!.x);
  expect(await left(line.getByRole("button", { name: "Remove" }))).toBe(await left(line.getByText(NOTE)));
  await expect(line.getByRole("button", { name: "Remove" })).toBeVisible();
  await expect(line.getByRole("button", { name: /again|Resend/i })).toHaveCount(0);
  const note = await line.getByText(NOTE).evaluate((n) => getComputedStyle(n).color);
  await expect(line.getByRole("button", { name: "Remove" })).toHaveCSS("color", note);
  await expect(line.locator(".i-alert-circle")).toHaveCount(0);

  account.sells = false;
  await page.reload();
  // It reads as any other refusal again, under another title.
  await expect(line).toHaveCount(0);
  await expect(page.locator(".thread li.me").getByRole("button", { name: /again|Resend/i })).toBeVisible();
  account.sells = true;
  await page.reload();

  await line.getByRole("button", { name: "Remove" }).click();
  await expect(page.locator(".thread li.me", { hasText: TITLE })).toHaveCount(0);
});

const DOCKS: [string, Partial<Account>, string][] = [
  ["a goal keeps its own words", { goal: "lose" }, "Start losing weight"],
  ["no goal, free days offered", { goal: null }, "Try it for free"],
  ["no goal, no free days sold", { goal: null, trialDays: 0 }, "Subscribe"],
  ["no goal, a subscription that ended", { goal: null, lapsed: true }, "Subscribe"],
];
for (const [name, patch, words] of DOCKS) {
  test(`the dock: ${name}`, async ({ inWebApp: page }) => {
    await unpaid(page, { left: 0, goal: "lose", trialDays: 3, lapsed: false, ...patch });
    await page.goto("/#/");
    await expect(page.locator(".paydock")).toHaveText(words);
  });
}
