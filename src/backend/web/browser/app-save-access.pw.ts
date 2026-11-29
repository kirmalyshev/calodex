// The anonymous payer's rescue affordance (#3752): the web account is usable without sign-up,
// so saving access is an offer on Home rather than a gate. The offer is for an ENTITLED account
// whose only way in is the anonymous credential; a provider landing on the account ends it because
// access is saved.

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

test("an entitled anonymous account is offered the save-diary row on Home", async ({ page }) => {
  test.slow();
  await entitledAnonymousHome(page);

  const offer = page.getByRole("link", { name: "Save your diary" });
  await expect(offer).toBeVisible();
  await expect(offer).toHaveAttribute("href", "/start/signup");
  // It is an offer beside the diary, never a gate: the upload action stays there with it.
  await expect(page.getByRole("button", { name: "Upload a photo" }).first()).toBeVisible();
});

test("an anonymous account with no entitlement is not offered save access", async ({ page }) => {
  test.slow();
  await page.goto("/");
  await expect(page).toHaveURL(/\/start$/);
  await page.getByRole("link", { name: "Get started", exact: true }).click();
  await onboard(page);
  await page.getByRole("link", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page).toHaveURL(/\/start\/country/);
  await page.locator('label.opt:has(input[value="de"])').click();
  await page.locator('main button[type="submit"]').last().click();
  await expect(page.getByRole("button", { name: "Upload a photo" }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Save your diary" })).toBeHidden();
});
