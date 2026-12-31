// The pinned meal of a correction (`chat-focus`, phone and web): the × that leaves it has its own
// place beside the card, and nothing in the card lies under it or leaves the bubble (#5899).
import type { DayResponse } from "@eait/shared/contract";
import { expect, logMeal, sessionToken, test } from "./fixtures.ts";

const CASES = [
  { id: "a usual meal", lang: "en" },
  { id: "a four-digit figure", lang: "en", kcal: 2480 },
  { id: "a long German name", lang: "de", kcal: 1480, name: "Hähnchenbrustfilet mit Süßkartoffelpüree und Rosenkohlgemüse" },
  { id: "a long Russian name", lang: "ru", kcal: 1480, name: "Куриная грудка с картофельным пюре и брюссельской капустой" },
  { id: "no photo", lang: "en", kcal: 2480, photos: 0 },
];

for (const c of CASES) {
  for (const width of [390, 1440]) {
    test(`the focused meal's × covers nothing: ${c.id} at ${width}`, async ({ inWebApp: page }) => {
      await page.setViewportSize({ width, height: 900 });
      await logMeal(page);
      const headers = { authorization: `Bearer ${await sessionToken(page)}` };
      await page.request.patch("/v1/profile", { headers, data: { lang: c.lang } });
      const day = (await (await page.request.get("/v1/diary/day", { headers })).json()) as DayResponse;
      // The demo analyzer reads one meal; the case's figures and name are put on its way out.
      await page.route("**/diary/day*", async (route) => {
        const res = await route.fetch();
        const body = (await res.json()) as DayResponse;
        for (const meal of body.meals) {
          if (c.kcal !== undefined) meal.kcal = c.kcal;
          if (c.name !== undefined) meal.items = [{ ...meal.items[0]!, name: c.name, typed: true }];
          if (c.photos !== undefined) meal.photos = c.photos;
        }
        await route.fulfill({ response: res, json: body });
      });
      await page.goto(`/#/chat?focus=${day.meals[0]!.id}`);
      await page.reload();
      const bubble = page.locator(".thread li.focus-meal");
      await expect(bubble.locator(".card")).toContainText(String(c.kcal ?? ""));
      if (c.photos !== 0) {
        await expect.poll(() => bubble.locator("img.f-thumb").evaluate((i) => (i as unknown as { naturalWidth: number }).naturalWidth))
          .toBeGreaterThan(0);
      }

      const close = bubble.locator(".fx");
      const x = (await close.boundingBox())!;
      expect(x.width).toBeGreaterThanOrEqual(44);
      expect(x.height).toBeGreaterThanOrEqual(44);
      for (const part of [".card .row.between > b", ".card .num"]) {
        const box = (await bubble.locator(part).boundingBox())!;
        const meets = x.x < box.x + box.width && box.x < x.x + x.width && x.y < box.y + box.height && box.y < x.y + x.height;
        expect(meets, `× over ${part}`).toBe(false);
      }
      // Nothing is drawn past the bubble's sides, and no box holds more than it shows.
      const spilled = await bubble.evaluate((li) => {
        type Node = { tagName: string; className: string; scrollWidth: number; clientWidth: number;
          getBoundingClientRect(): { left: number; right: number; width: number } };
        const root = li as unknown as Node & { querySelectorAll(all: string): ArrayLike<Node> };
        const edge = root.getBoundingClientRect();
        return Array.from(root.querySelectorAll("*")).filter((n) => {
          const r = n.getBoundingClientRect();
          return r.width > 0 && (r.left < edge.left - 0.5 || r.right > edge.right + 0.5
            || (n.clientWidth > 0 && n.scrollWidth > n.clientWidth + 1));
        }).map((n) => `${n.tagName}.${n.className}`);
      });
      expect(spilled).toEqual([]);

      await close.click();
      await expect(page).toHaveURL(/#\/chat$/);
      await expect(bubble).toHaveCount(0);
    });
  }
}
