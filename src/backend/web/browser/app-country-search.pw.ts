// The profile editor country search (#4195): the ISO list is filtered in place.

import { expect, test } from "./fixtures.ts";

test("the profile country editor filters the ISO list", async ({ inWebApp: page }) => {
  await page.goto("/#/you");
  await page.getByRole("button", { name: "edit" }).click();
  await page.getByRole("button", { name: /^Country/ }).click();
  const group = page.getByRole("radiogroup", { name: "Country" });
  await expect(group.getByRole("radio")).toHaveCount(250);

  await page.getByRole("searchbox").fill("serbia");
  await expect(group.getByRole("radio")).toHaveCount(2);
  await expect(page.getByRole("radio", { name: "Serbia" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Somewhere else" })).toBeVisible();

  await page.getByRole("radio", { name: "Serbia" }).click();
  await expect(page.getByRole("radio", { name: "Serbia" })).toHaveAttribute("aria-checked", "true");
});
