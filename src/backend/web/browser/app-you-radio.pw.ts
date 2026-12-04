// The profile pickers' radio pattern (#1070): one Tab stop per radiogroup, with the arrow keys
// moving the checked radio instead of leaving every option in the tab order.

import { expect, test } from "./fixtures.ts";

test("the units picker is one tab stop, and an arrow chooses the next radio", async ({ inWebApp: page }) => {
  await page.goto("/#/you/settings");
  await page.getByRole("button", { name: "Units: kg · cm" }).click();
  const radios = page.getByRole("dialog", { name: "Units" }).getByRole("radio");
  await expect(radios).toHaveCount(2);
  expect(await radios.evaluateAll((els) => els.map((el) => el.getAttribute("tabindex")))).toEqual(["0", "-1"]);
  await expect(radios.first()).toHaveAttribute("aria-checked", "true");

  await page.keyboard.press("Tab");
  await expect(radios.first()).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(radios.first()).not.toBeFocused();
  await expect(radios.nth(1)).not.toBeFocused();

  await radios.first().focus();
  const sent = page.waitForRequest((r) => r.method() === "PATCH" && r.url().includes("/api/v1/profile"));
  await page.keyboard.press("ArrowDown");
  expect((await sent).postDataJSON()).toEqual({ units: "imperial" });
});

test("the editor's single picks move selection and focus together, wrapping at the ends", async ({ inWebApp: page }) => {
  await page.goto("/#/you");
  await page.getByRole("button", { name: "edit" }).click();
  await page.getByRole("button", { name: /^Goal/ }).click();
  const radios = page.getByRole("radiogroup", { name: "Goal" }).getByRole("radio");
  await expect(radios).toHaveCount(3);
  expect(await radios.evaluateAll((els) => els.map((el) => el.getAttribute("tabindex")))).toEqual(["0", "-1", "-1"]);
  await expect(radios.first()).toHaveAttribute("aria-checked", "true");

  await radios.first().focus();
  await page.keyboard.press("ArrowRight");
  await expect(radios.nth(1)).toHaveAttribute("aria-checked", "true");
  await expect(radios.nth(1)).toBeFocused();
  expect(await radios.evaluateAll((els) => els.map((el) => el.getAttribute("tabindex")))).toEqual(["-1", "0", "-1"]);

  await page.keyboard.press("ArrowLeft");
  await expect(radios.first()).toHaveAttribute("aria-checked", "true");
  await expect(radios.first()).toBeFocused();

  await page.keyboard.press("ArrowLeft");
  await expect(radios.nth(2)).toHaveAttribute("aria-checked", "true");
  await expect(radios.nth(2)).toBeFocused();

  await page.keyboard.press("ArrowUp");
  await expect(radios.nth(1)).toHaveAttribute("aria-checked", "true");
  await expect(radios.nth(1)).toBeFocused();

  await page.keyboard.press("ArrowDown");
  await expect(radios.nth(2)).toHaveAttribute("aria-checked", "true");
  await expect(radios.nth(2)).toBeFocused();
});
