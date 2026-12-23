// The web's Workouts screen is one column of one width (calodex_app#4960): Profile's cards' edges on
// a phone, 390 px on a computer, with nothing sent and with workouts alike — never as wide as the
// longest row.
import type { Page } from "@playwright/test";
import { expect, logMeal, sessionToken, test } from "./fixtures.ts";

/** Left edge and width, whole pixels. */
const edges = async (page: Page, selector: string): Promise<[number, number]> => {
  const box = await page.locator(selector).first().boundingBox();
  expect(box, selector).not.toBeNull();
  return [Math.round(box!.x), Math.round(box!.width)];
};

/** Both doors, then the column's edges at both widths. */
const columns = async (page: Page, cards: number) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#/");
  await page.reload();
  await page.locator(".dots button").nth(1).click();
  await page.locator(".wkrow").click();
  await expect(page).toHaveURL(/#\/you\/workouts$/);
  await expect(page.locator(".wks .card")).toHaveCount(cards);

  await page.goto("/#/you");
  await expect(page.locator("a.uwk")).toBeVisible();
  const profile = await edges(page, "a.uwk");
  await page.locator("a.uwk").click();
  await expect(page).toHaveURL(/#\/you\/workouts$/);
  await expect(page.locator(".wks .card")).toHaveCount(cards);
  for (let i = 0; i < cards; i++) expect(await edges(page, `.wks .card >> nth=${i}`)).toEqual(profile);

  await page.setViewportSize({ width: 1440, height: 900 });
  for (let i = 0; i < cards; i++) expect(await edges(page, `.wks .card >> nth=${i}`)).toEqual([525, 390]);
};

test("the Workouts column has one width, with nothing sent and with a short list", async ({ inWebApp: page }) => {
  // No meal on the account and `#/` is the first-meal flow, not Home's card.
  await logMeal(page);
  await columns(page, 1);

  const end = new Date(Date.now() - 60_000);
  const start = new Date(end.getTime() - 20 * 60_000);
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(start);
  const res = await page.request.post("/api/v1/health/days", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
    data: { days: [], workouts: [{ date, items: [{ id: crypto.randomUUID(), kind: 37, start: start.toISOString(), end: end.toISOString(), kcal: 90, activeEnergy: true }] }] },
  });
  expect(res.status(), await res.text()).toBe(200);
  await columns(page, 2);
});
