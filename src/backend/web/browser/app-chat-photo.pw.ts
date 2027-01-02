// A sent photo stays on screen when its meal arrives, until the stored one can take its place (#1549).
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

const FIXTURE = "src/backend/web/browser/fixture-meal.png";

/** From the first frame all `count` cells show a picture: every later frame on which one does not. */
const watch = (page: Page, count: number) => page.evaluate(`(() => {
  window.__bare = 0;
  let full = false;
  const frame = () => {
    const pics = [...document.querySelectorAll(".thread li.me.pic")].at(-1)?.querySelectorAll(":scope > .hero img, :scope > .album img") ?? [];
    const all = pics.length === ${count} && [...pics].every((img) => img.complete && img.naturalWidth > 0);
    if (full && !all) window.__bare++;
    full ||= all;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
})()`);

for (const count of [1, 3]) {
  for (const stored of ["loads late", "fails to load"] as const) {
    test(`a send of ${count}: the picture stays when the stored one ${stored}`, async ({ inWebApp: page }) => {
      let release = (): void => {};
      const held = new Promise<void>((done) => { release = done; });
      let asked = 0;
      await page.route("**/api/v1/meals/*/photos/*", async (r) => {
        asked++;
        await held;
        await (stored === "loads late" ? r.fallback() : r.abort());
      });
      await page.goto("/#/chat");
      await page.locator('input[type="file"]').setInputFiles(Array(count).fill(FIXTURE));
      await watch(page, count);
      await page.getByRole("button", { name: "Send the photo" }).click();
      const bubble = page.locator(".thread li.me.pic").last();
      await expect(bubble.locator(".card .d22")).toBeVisible();
      await expect.poll(() => asked).toBe(count);
      release();
      await page.waitForTimeout(500);
      expect(await page.evaluate<number>("window.__bare")).toBe(0);
      await expect(bubble.locator("img")).toHaveCount(count);
    });
  }
}
