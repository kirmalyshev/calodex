// The anonymous payer needs no rescue affordance (#3752): the web account is usable without
// sign-up, and the decided design keeps save access out of Home. Linking is optional in Account.

import { expect, onboard, test } from "./fixtures.ts";

// Metric answers, as the other full walks pin them.
test.use({ locale: "en-GB" });

// The anonymous walk, with the profile answer patched only in flight: the demo backend sells
// nothing, while the state under test is an entitled account. Everything else is real — the
// session, the questions, the deferred country and the web application's own fetch.
async function entitledAnonymousHome(page: import("@playwright/test").Page) {
  await page.route("**/api/v1/profile", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    body.entitlement = { ...(body.entitlement ?? {}), active: true, expiresAt: null, trial: false };
    await route.fulfill({ response: res, json: body });
  });
  await page.goto("/");
  await expect(page).toHaveURL(/\/start$/);
  await page.getByRole("link", { name: "Get started", exact: true }).click();
  await onboard(page);
  await page.getByRole("link", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/start\/streak/);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/start\/country/);
  await page.locator('label.opt:has(input[value="de"])').click();
  await page.locator('main button[type="submit"]').last().click();
  await expect(page.getByRole("button", { name: "Upload a photo" }).first()).toBeVisible();
}

test("an entitled anonymous account reaches Home with no save-access card", async ({ page }) => {
  test.slow();
  await entitledAnonymousHome(page);

  await expect(page.getByRole("button", { name: "Upload a photo" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Save your diary" })).toBeHidden();
});
