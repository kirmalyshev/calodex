// The /start walk's ORDER in a real browser (#3907): pace is asked before the plan, and the plan's
// Continue lands on the offer — the tail `ONBOARDING_PLACES` and the app share. The web once asked
// the streak goal between them (#3906), and a Continue that did not navigate was reported with it
// (#3888). The order for every language, goal and arm is unit-tested in `start.test.ts`; this
// proves a person clicking through gets it, at a phone and a desktop width, in two languages.
//
// The suite's shared servers sell nothing, so their offer redirects straight past itself; this
// runs on the selling server the config starts for the promo spec (`EAIT_PROMO_E2E_SERVER`).

import { expect, onboard, test } from "./fixtures.ts";

const SERVER = process.env.EAIT_PROMO_E2E_SERVER;
if (!SERVER) throw new Error("EAIT_PROMO_E2E_SERVER is not set — playwright.config.ts exports it");

for (const locale of ["en-GB", "ru-RU"]) {
  for (const width of [390, 1440]) {
    test(`${locale} at ${width}: pace before the plan, and the plan's Continue lands on the offer`, async ({ browser }) => {
      const ctx = await browser.newContext({ baseURL: SERVER, locale, viewport: { width, height: 900 } });
      const page = await ctx.newPage();
      await page.goto("/start");
      await page.locator("a.cta").first().click();
      await expect(page).toHaveURL(/\/start\/q/);
      // Stops with the pace question open: it is asked, and before the plan.
      await onboard(page, {}, "pace");
      await expect(page.locator('input[name="prompt"]')).toHaveAttribute("value", "pace");
      await onboard(page);
      await expect(page).toHaveURL(/\/start\/plan/);
      await page.locator("a.cta").first().click();
      await expect(page).toHaveURL(/\/start\/offer/);
      await expect(page.locator("a.x")).toBeVisible();
      await ctx.close();
    });
  }
}
