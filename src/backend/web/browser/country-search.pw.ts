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
