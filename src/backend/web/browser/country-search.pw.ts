// The country search's browser behaviour (#4195): English is an alias in every locale on the
// server-rendered onboarding page.

import { expect, sessionToken, test } from "./fixtures.ts";


test("the onboarding country filter finds Serbia by its English name", async ({ signedIn: page }) => {
  // Sign-in runs in English; only the country page itself asks for German, so the rows and
  // their search aliases are the German ones while the fixture can still drive the sign-in.
  await page.request.patch("/v1/profile", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
    data: { country: null },
  });
  await page.setExtraHTTPHeaders({ "accept-language": "de-DE" });
  await page.goto("/start/country");
  const search = page.getByRole("searchbox");
  await search.fill("serbia");
  await expect(page.locator('label.opt:has(input[value="rs"])')).toBeVisible();
  await expect(page.locator('label.opt:has(input[value="de"])')).toBeHidden();
  // The sentinel stays visible as the honest answer when the intended place is absent.
  await expect(page.locator('label.opt:has(input[value="other"])')).toBeVisible();
  await expect(page.locator('input[value="rs"]')).toBeChecked();
});


test("Enter checks the exact country name before a substring hit", async ({ signedIn: page }) => {
  await page.request.patch("/v1/profile", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
    data: { country: null },
  });
  await page.goto("/start/country");
  const search = page.getByRole("searchbox");

  await search.fill("netherlands");
  await search.press("Enter");
  await expect(page.locator('input[value="nl"]')).toBeChecked();
  await expect(page.locator('input[value="bq"]')).not.toBeChecked();

  await search.fill("sudan");
  await search.press("Enter");
  await expect(page.locator('input[value="sd"]')).toBeChecked();
  await expect(page.locator('input[value="ss"]')).not.toBeChecked();
});

test("the live filter folds saint and hyphenated country names", async ({ signedIn: page }) => {
  await page.request.patch("/v1/profile", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
    data: { country: null },
  });
  await page.goto("/start/country");
  const search = page.getByRole("searchbox");

  await search.fill("saint lucia");
  await expect(page.locator('label.opt:has(input[value="lc"])')).toBeVisible();
  await search.fill("st. lucia");
  await expect(page.locator('label.opt:has(input[value="lc"])')).toBeVisible();
  await search.fill("guinea bissau");
  await expect(page.locator('label.opt:has(input[value="gw"])')).toBeVisible();
});
