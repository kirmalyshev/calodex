// A sent photo stays on screen when its meal arrives, until the stored one can take its place (#1549).
import type { Page } from "@playwright/test";
import { expect, sessionToken, test } from "./fixtures.ts";

const FIXTURE = "src/backend/web/browser/fixture-meal.png";
/** One pixel, so the stored picture is told apart from the one that was sent. */
const STORED = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

/** At every frame: a cell of the sent bubble with no picture, and the line above it going down. A
    string: this file is typechecked without the DOM. */
const watch = (page: Page, count: number) => page.evaluate(`(() => {
  window.__bare = 0;
  window.__down = 0;
  const last = [...document.querySelectorAll(".thread li.them[data-line]")].at(-1).dataset.line;
  let full = false, top = Infinity;
  const frame = () => {
    const pics = [...document.querySelectorAll(".thread li.me.pic")].at(-1)?.querySelectorAll(":scope > .hero img, :scope > .album img") ?? [];
    const all = pics.length === ${count} && [...pics].every((img) => img.complete && img.naturalWidth > 0);
    if (full && !all) window.__bare++;
    full ||= all;
    const old = document.querySelector('.thread li[data-line="' + last + '"]');
    if (old) {
      const now = old.getBoundingClientRect().top;
      window.__down = Math.max(window.__down, now - top);
      top = now;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
})()`);

const widths = (page: Page) =>
  page.evaluate<number[]>(`[...[...document.querySelectorAll(".thread li.me.pic")].at(-1).querySelectorAll("img")].map((img) => img.naturalWidth)`);

for (const count of [1, 3]) {
  for (const stored of ["loads late", "fails to load"] as const) {
    test(`a send of ${count}: the picture stays when the stored one ${stored}`, async ({ inWebApp: page }) => {
      let release = (): void => {};
      const held = new Promise<void>((done) => { release = done; });
      let asked = 0;
      await page.route("**/api/v1/meals/*/photos/*", async (r) => {
        asked++;
        await held;
        await (stored === "loads late" ? r.fulfill({ contentType: "image/png", body: STORED }) : r.abort());
      });
      const headers = { authorization: `Bearer ${await sessionToken(page)}` };
      for (let i = 0; i < 6; i++) {
        const res = await page.request.post("/api/v1/messages", {
          headers, data: { text: `is dish ${i} fine?`, clientId: crypto.randomUUID(), capturedAt: new Date().toISOString() },
        });
        expect(res.status(), await res.text()).toBe(200);
      }
      await page.reload();
      await expect(page.locator(".thread li.them")).toHaveCount(6);
      await page.locator('input[type="file"]').setInputFiles(Array(count).fill(FIXTURE));
      await page.waitForTimeout(500);
      await watch(page, count);
      await page.getByRole("button", { name: "Send the photo" }).click();
      const bubble = page.locator(".thread li.me.pic").last();
      await expect(bubble.locator(".card .d22")).toBeVisible();
      await expect.poll(() => asked).toBe(count);
      const sent = await widths(page);
      expect(Math.min(...sent)).toBeGreaterThan(1);
      release();
      await expect.poll(() => widths(page)).toEqual(stored === "loads late" ? Array(count).fill(1) : sent);
      // A later redraw, as any next turn makes one.
      await page.locator(".compose .box").fill("and this one?");
      await page.locator(".compose .box").press("Enter");
      await expect(page.locator(".thread li.me", { hasText: "and this one?" })).toBeVisible();
      await page.waitForTimeout(800);
      expect(await widths(page)).toEqual(stored === "loads late" ? Array(count).fill(1) : sent);
      expect(await page.evaluate<number>("window.__bare")).toBe(0);
      expect(await page.evaluate<number>("window.__down")).toBeLessThan(1);
    });
  }
}
