// Long text and attaching (#1511): the field grows; a file comes in by the chooser, a drop or a
// paste into one tray; what will not go is named; text over the server's limit is said before a send.
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, sessionToken, test } from "./fixtures.ts";
import type { ProfileResponse } from "@eait/shared/contract";

const PNG = readFileSync("src/backend/web/browser/fixture-meal.png");
const field = (page: Page) => page.locator(".compose .box");
const good = (page: Page) => page.locator(".tray .thumb:not(.bad)");
const pick = (page: Page, ...names: string[]) =>
  page.locator('input[type="file"]').setInputFiles(names.map((name) => ({ name, mimeType: name.endsWith(".pdf") ? "application/pdf" : "image/png", buffer: PNG })));

/** A drag or a paste carrying `names`, dispatched in the page: a string, this file has no DOM types. */
const carry = (page: Page, selector: string, type: string, names: string[]) => page.evaluate(`(() => {
  const data = new DataTransfer();
  for (const name of ${JSON.stringify(names)}) data.items.add(new File(["x"], name, { type: name.endsWith(".pdf") ? "application/pdf" : "image/png" }));
  const init = { bubbles: true, cancelable: true };
  const event = ${JSON.stringify(type)} === "paste" ? new ClipboardEvent("paste", { ...init, clipboardData: data }) : new DragEvent(${JSON.stringify(type)}, { ...init, dataTransfer: data });
  document.querySelector(${JSON.stringify(selector)}).dispatchEvent(event);
})()`);

test("the field grows with the words up to its limit of lines, then scrolls", async ({ inWebApp: page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const height = async () => (await field(page).boundingBox())!.height;
  await field(page).fill("one");
  const one = await height();
  await field(page).fill(Array(4).fill("line").join("\n"));
  expect(await height()).toBeGreaterThan(one + 50);
  await field(page).fill(Array(20).fill("line").join("\n"));
  // Six lines of 22 on a phone, ten from 500px.
  expect(await height()).toBeLessThanOrEqual(6 * 22 + 16);
  expect(await height()).toBeGreaterThan(6 * 22);
  await page.setViewportSize({ width: 700, height: 900 });
  await expect.poll(height).toBeGreaterThan(10 * 22);
});

test("dropped and pasted files join the chosen ones, and a wrong one is named among them", async ({ inWebApp: page }) => {
  await pick(page, "first.png");
  await carry(page, ".chat", "dragover", ["second.png"]);
  await expect(page.locator(".droplayer")).toContainText("Drop a photo here");
  await carry(page, ".chat", "drop", ["second.png", "menu.pdf"]);
  await expect(page.locator(".droplayer")).toBeHidden();
  // Into the tray alone: nothing is logged, and the screen stays.
  await expect(page).toHaveURL(/#\/chat$/);
  await expect(page.locator(".thread li.me")).toHaveCount(0);
  await carry(page, ".compose .box", "paste", ["third.png"]);
  await expect(good(page).locator("img")).toHaveCount(3);
  await expect(page.getByRole("alert")).toHaveText("menu.pdf: That file is not a photo this can read. JPEG, PNG or WebP.");
  await page.getByRole("button", { name: "Remove menu.pdf" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(good(page)).toHaveCount(3);
});

test("several photos leave the tray for one bubble that shows them all", async ({ inWebApp: page }) => {
  // Held: the tray is empty from the press, not from the answer.
  let hold = true;
  await page.route("**/api/v1/meals/photo", (r) => hold ? new Promise<void>(() => {}) : r.fallback());
  await pick(page, "a.png", "b.png", "c.png");
  await page.getByRole("button", { name: "Send the photo" }).click();
  await expect(page.locator(".thread li.me .album.n3 img")).toHaveCount(3);
  await expect(page.locator(".tray .thumb")).toHaveCount(0);
  await expect(page.locator(".flying")).toHaveCount(0);
  hold = false;
  await page.reload();
  await expect(page.locator(".thread li.me .album.n3 img")).toHaveCount(3);
  await expect(page.locator(".tray .thumb")).toHaveCount(0);
  await expect(page.locator(".flying")).toHaveCount(0);
});

test("text over the server's limit is said before the send, and stays", async ({ inWebApp: page }) => {
  const res = await page.request.get("/api/v1/profile", { headers: { authorization: `Bearer ${await sessionToken(page)}` } });
  const max = (await res.json() as ProfileResponse).limits.maxTextChars!;
  let posted = 0;
  page.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith("/messages")) posted++; });
  const send = page.getByRole("button", { name: "Send", exact: true });
  await field(page).fill("a".repeat(max + 1));
  await expect(page.getByRole("alert")).toHaveText("Too long for one message");
  await expect(send).toBeDisabled();
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("a".repeat(max + 1));
  expect(posted).toBe(0);
  await field(page).fill("a".repeat(max));
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(send).toBeEnabled();
});
