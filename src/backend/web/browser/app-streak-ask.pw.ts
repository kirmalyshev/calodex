// The streak goal on Home (#3933): asked of EVERY account once it has a meal and no goal — the
// unpaid one whose first meal went through the log's first verdict and its paywall, the entitled
// one whose first meal the log simply logged, and the refused one — once per page load while it
// is unanswered, and never again once answered. app-first-meal.pw.ts drives the same ask after
// the first-meal flow's offer.
import type { Page } from "@playwright/test";
import type { ProfileResponse } from "@eait/shared/contract";
import { expect, logMeal, sessionToken, streakUnasked, test } from "./fixtures.ts";

const FIXTURE = "src/backend/web/browser/fixture-meal.png";

const askDialog = (page: Page) => page.getByRole("dialog", { name: "Pick a streak to aim for" });

/** The account's goal, read back off the server. */
const goal = async (page: Page): Promise<number | null> =>
  (await page.request.get("/v1/profile", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
  }).then((r) => r.json()) as ProfileResponse).profile.streak_goal_days ?? null;

/**
 * The profile answer edited in the browser. The demo server has no route that grants an
 * entitlement (only the purchase webhook does) or refuses an account, so the account type is the
 * profile answer such an account gets; the meal, the PATCH and the read-back are the server's own.
 */
const asAccount = async (page: Page, edit: (body: ProfileResponse) => void): Promise<void> => {
  await page.route("**/v1/profile", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = await res.json() as ProfileResponse;
    edit(body);
    await route.fulfill({ response: res, json: body });
  });
};

/** One photo through `#/log`, the way app-log.pw.ts sends it. */
const logThroughLog = async (page: Page): Promise<void> => {
  await page.goto("/#/log");
  await expect(page.getByRole("heading", { name: "A photo of the meal" })).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await page.getByRole("button", { name: "Analyse" }).click();
};

test("unpaid: the log's first verdict, Continue to the plans, then Home asks once; Escape writes nothing", async ({ inWebApp: page }) => {
  await streakUnasked(page);
  // The page booted with the answered goal cached; the goal was cleared behind its back.
  await page.reload();
  await logThroughLog(page);
  await expect(page.getByText("Your first macros")).toBeVisible();
  // The log's own first verdict has no ask on it: Continue is the paywall, as on the phone.
  await expect(askDialog(page)).toHaveCount(0);
  await page.getByRole("link", { name: "Continue" }).click();
  await expect(page).toHaveURL(/#\/pay/);
  await expect(askDialog(page)).toHaveCount(0);

  await page.goto("/#/");
  await expect(askDialog(page)).toBeVisible();
  await expect(askDialog(page).locator(".opt")).toHaveCount(4);
  await page.keyboard.press("Escape");
  await expect(askDialog(page)).toHaveCount(0);
  expect(await goal(page)).toBeNull();
  // Dismissed, it is not asked again this page load.
  await page.goto("/#/chat");
  await page.goto("/#/");
  await expect(page.locator(".dayc .hk")).toBeVisible();
  await expect(askDialog(page)).toHaveCount(0);
});

/**
 * Boot the page FRESH on Home under the stubbed profile: the spec fixture landed on `#/chat` with
 * the real (unpaid) profile cached, and the stub only answers reads made after it. Home draws its
 * diary with no meal and no ask — the state a paid or refused account is in before its first meal.
 */
const homeWithNoMeal = async (page: Page): Promise<void> => {
  await page.goto("/#/");
  await page.reload();
  await expect(page.locator(".compose .box")).toBeVisible();
  await expect(askDialog(page)).toHaveCount(0);
};

test("entitled: Home before any meal, then #/log logs it, Agree goes Home, and Home asks without a reload", async ({ inWebApp: page }) => {
  await asAccount(page, (b) => { b.entitlement = { ...b.entitlement, active: true }; });
  await streakUnasked(page);
  await homeWithNoMeal(page);
  // Same document from here on: the ask must come from what this page learnt, not from a reload.
  await logThroughLog(page);
  // Entitled, the first meal is an ordinary logged card — no first verdict, no paywall.
  await expect(page.getByText(/Logged ·/)).toBeVisible();
  await page.getByRole("link", { name: "Agree" }).click();
  await expect(page).toHaveURL(/#\/$/);

  const streak = askDialog(page);
  await expect(streak).toBeVisible();
  await expect(streak).toHaveCount(1);
  // No default row: nothing is pressed until she answers (#4227).
  await expect(streak.getByRole("button", { pressed: true })).toHaveCount(0);
  // The sheet is modal: ← is not the day strip's behind it.
  const viewed = await page.locator(".week .dy.now").getAttribute("data-date");
  await page.keyboard.press("ArrowLeft");
  await page.waitForTimeout(300);
  await expect(page.locator(".week .dy.now")).toHaveAttribute("data-date", viewed!);
  await expect(streak).toBeVisible();
  await streak.getByRole("button", { name: /^7 days/ }).click();
  await expect(streak).toHaveCount(0);
  expect(await goal(page)).toBe(7);
  await page.reload();
  await expect(page.locator(".dayc .hk")).toBeVisible();
  await expect(streak).toHaveCount(0);
});

test("refused (a host that sells no free meal): Home before any meal, a meal through Home's composer, and the ask without a reload", async ({ inWebApp: page }) => {
  await asAccount(page, (b) => { b.limits = { ...b.limits, subscriptionRequired: true }; });
  await streakUnasked(page);
  await homeWithNoMeal(page);
  // A typed meal is proposed first; Log it confirms it, and the diary redraws under the turn.
  await page.locator(".compose .box").fill("two boiled eggs and a slice of rye bread");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await page.getByRole("button", { name: "Log it" }).click();

  const streak = askDialog(page);
  await expect(streak).toBeVisible();
  await streak.getByRole("button", { name: /^50 days/ }).click();
  await expect(streak).toHaveCount(0);
  expect(await goal(page)).toBe(50);
  await page.reload();
  await expect(page.locator(".dayc .hk")).toBeVisible();
  await expect(streak).toHaveCount(0);
});

test("an account whose goal is set is not asked, meal or not", async ({ inWebApp: page }) => {
  // `onboardFast` answers the goal (14), as a returning account has.
  await logMeal(page);
  await page.goto("/#/");
  await page.reload();
  await expect(page.locator(".dayc .hk")).toBeVisible();
  await expect(askDialog(page)).toHaveCount(0);
  expect(await goal(page)).toBe(14);
});

test("a meal logged outside this tab (another tab, Chat's food search): Home reads the profile afresh and asks", async ({ inWebApp: page }) => {
  await asAccount(page, (b) => { b.entitlement = { ...b.entitlement, active: true }; });
  await streakUnasked(page);
  await homeWithNoMeal(page);
  // Logged behind the page's back: the cached profile still says "no meal".
  await logMeal(page);
  await page.goto("/#/chat");
  await page.goto("/#/");
  await expect(askDialog(page)).toBeVisible();
});

test("the ask waits under another dialog, uncounted, and comes when that dialog closes", async ({ inWebApp: page }) => {
  await streakUnasked(page);
  await logMeal(page);
  // A dialog already up when Home draws, as a badge popup or a panel would be. Synthetic, so the
  // spec does not depend on which badge a first meal unlocks; the ask reads only `aria-modal`.
  // A string, because this file is typechecked without the DOM library.
  await page.evaluate(`(() => {
    const d = document.createElement("div");
    d.id = "other-dialog";
    d.setAttribute("role", "dialog");
    d.setAttribute("aria-modal", "true");
    d.setAttribute("aria-label", "Another dialog");
    document.body.append(d);
  })()`);
  await page.goto("/#/");
  await expect(page.locator(".dayc .hk")).toBeVisible();
  await expect(askDialog(page)).toHaveCount(0);
  // No render follows: the dialog going is what brings the ask.
  await page.evaluate(`document.getElementById("other-dialog")?.remove()`);
  await expect(askDialog(page)).toBeVisible();
  await expect(askDialog(page)).toHaveCount(1);
});

test("a failed profile re-read on Home keeps the cached profile: the diary and its composer still draw", async ({ inWebApp: page }) => {
  await asAccount(page, (b) => { b.entitlement = { ...b.entitlement, active: true }; });
  await homeWithNoMeal(page);
  // From here every profile read fails. Routes added later are matched first.
  await page.route("**/v1/profile", (route) =>
    route.request().method() === "GET" ? route.fulfill({ status: 500, json: { error: "down" } }) : route.fallback());
  await page.goto("/#/chat");
  // Home re-reads while the cached profile says "no meal"; the read fails, the cache stays.
  await page.goto("/#/");
  await expect(page.locator(".compose .box")).toBeVisible();
  await expect(page.locator("p.error")).toHaveCount(0);
});
