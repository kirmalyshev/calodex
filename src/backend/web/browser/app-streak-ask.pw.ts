// The streak goal on Home (#3906): asked of EVERY account once it has a meal and no goal — the
// unpaid one whose first meal went through the log's first verdict and its paywall, and the
// entitled one whose first meal the log simply logged — once per page load, and never again once
// answered. app-first-meal.pw.ts drives the same ask after the first-meal flow's offer.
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

/** One photo through `#/log`, the way app-log.pw.ts sends it. */
const logThroughLog = async (page: Page): Promise<void> => {
  await page.goto("/#/log");
  await expect(page.getByRole("heading", { name: "A photo of the meal" })).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await page.getByRole("button", { name: "Analyse" }).click();
};

test("unpaid: the log's first verdict, Continue to the plans, then Home asks once; Escape writes nothing", async ({ inWebApp: page }) => {
  await streakUnasked(page);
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

test("entitled: the log logs the first meal, Agree goes Home, and Home asks once", async ({ inWebApp: page }) => {
  // The demo server has no route that grants an entitlement (only the purchase webhook does), so
  // the profile answer is the one a paying account gets: `entitlement.active`. The meal, the PATCH
  // and the read-back are the server's own.
  await page.route("**/v1/profile", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = await res.json() as ProfileResponse;
    body.entitlement = { ...body.entitlement, active: true };
    await route.fulfill({ response: res, json: body });
  });
  await streakUnasked(page);
  await logThroughLog(page);
  // Entitled, the first meal is an ordinary logged card — no first verdict, no paywall.
  await expect(page.getByText(/Logged ·/)).toBeVisible();
  await page.getByRole("link", { name: "Agree" }).click();
  await expect(page).toHaveURL(/#\/$/);

  const streak = askDialog(page);
  await expect(streak).toBeVisible();
  await expect(streak).toHaveCount(1);
  await expect(streak.getByRole("button", { pressed: true })).toHaveText(/^14 days/);
  await streak.getByRole("button", { name: /^7 days/ }).click();
  await expect(streak).toHaveCount(0);
  expect(await goal(page)).toBe(7);
  await page.reload();
  await expect(page.locator(".dayc .hk")).toBeVisible();
  await expect(streak).toHaveCount(0);
});

test("an account whose goal is set is not asked, meal or not", async ({ inWebApp: page }) => {
  const res = await page.request.patch("/v1/profile", {
    headers: { authorization: `Bearer ${await sessionToken(page)}`, "content-type": "application/json" },
    data: { streak_goal_days: 14 },
  });
  expect(res.status()).toBe(200);
  await logMeal(page);
  await page.goto("/#/");
  await page.reload();
  await expect(page.locator(".dayc .hk")).toBeVisible();
  await expect(askDialog(page)).toHaveCount(0);
  expect(await goal(page)).toBe(14);
});
