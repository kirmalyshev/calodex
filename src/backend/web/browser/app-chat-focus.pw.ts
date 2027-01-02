// The pinned meal of a correction (`chat-s2-pinned`): it stands over the field, its × has its own
// place, and a long name never pushes it off the window.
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
    test(`the pinned meal's × stays reachable: ${c.id} at ${width}`, async ({ inWebApp: page }) => {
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
      const pin = page.locator(".chat .pin");
      // The whole figure, with whatever the language puts between its thousands.
      await expect(pin).toContainText(c.kcal === undefined ? /kcal/ : new RegExp(String(c.kcal).split("").join("\\D?")));
      if (c.photos !== 0) {
        await expect.poll(() => pin.locator("img").evaluate((i) => (i as unknown as { naturalWidth: number }).naturalWidth))
          .toBeGreaterThan(0);
      }

      const close = pin.getByRole("button", { name: /.+/ });
      const x = (await close.boundingBox())!;
      expect(x.width).toBeGreaterThanOrEqual(44);
      expect(x.height).toBeGreaterThanOrEqual(44);
      // A long name is cut with an ellipsis: nothing pushes the × off the window.
      const words = (await pin.locator("div").boundingBox())!;
      expect(words.x + words.width).toBeLessThanOrEqual(x.x + 0.5);
      expect(x.x + x.width).toBeLessThanOrEqual(width + 0.5);

      await close.click();
      await expect(page).toHaveURL(/#\/chat$/);
      await expect(pin).toBeHidden();
    });
  }
}
