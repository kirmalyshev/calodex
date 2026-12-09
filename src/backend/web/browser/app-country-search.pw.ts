// The profile editor country search (#4195): the ISO list is filtered in place.

import { expect, test } from "./fixtures.ts";

test("the profile country editor filters the ISO list", async ({ inWebApp: page }) => {
  await page.goto("/#/you");
  await page.getByRole("button", { name: "edit" }).click();
  await page.getByRole("button", { name: /^Country/ }).click();
  const group = page.getByRole("radiogroup", { name: "Country" });
  await expect(group.getByRole("radio")).toHaveCount(250);
  // Germany is the held fixture country, far enough down the ISO list that opening the row scrolls it into view.
  await expect.poll(() => group.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

  await page.getByRole("searchbox").fill("serbia");
  await expect(group.getByRole("radio")).toHaveCount(2);
  await expect(page.getByRole("radio", { name: "Serbia" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Somewhere else" })).toBeVisible();

  // The hidden held country must not keep the group's one Tab stop: Tab leaves the search for Serbia.
  await page.keyboard.press("Tab");
  await expect(page.getByRole("radio", { name: "Serbia" })).toBeFocused();

  await page.getByRole("radio", { name: "Serbia" }).click();
  await expect(page.getByRole("radio", { name: "Serbia" })).toHaveAttribute("aria-checked", "true");

  // Closing the row clears the query: reopening starts from the whole ISO list again.
  const countryRow = page.getByRole("button", { name: /^Country/ });
  await countryRow.click();
  await expect(page.getByRole("searchbox")).toHaveCount(0);
  await countryRow.click();
  await expect(page.getByRole("searchbox")).toHaveValue("");
  await expect(page.getByRole("radiogroup", { name: "Country" }).getByRole("radio")).toHaveCount(250);
});
