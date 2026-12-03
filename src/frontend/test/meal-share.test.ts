// #3989: the web share sheet carries the same per-device Show meal name switch as the phone.
// The route builder is executed here; the browser suite toggles the real switch and observes the
// request and browser storage, so this behavior is not pinned by source text alone.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MEAL_CARD } from "../shell.ts";

const ROOT = resolve(import.meta.dir, "..");
const meal = readFileSync(resolve(ROOT, "screens/meal.ts"), "utf8");

describe("web share-card meal-name route", () => {
  test("MEAL_CARD adds name=1 only when the per-device choice is on", () => {
    expect(MEAL_CARD("meal id", "story", "portion", true)).toBe("/meals/meal%20id/card?format=story&name=1");
    expect(MEAL_CARD("meal id", "story", "portion", false)).toBe("/meals/meal%20id/card?format=story");
    expect(MEAL_CARD("meal id", "post", "per100g", true)).toBe("/meals/meal%20id/card?format=post&basis=per100g&name=1");
    expect(MEAL_CARD("meal id", "post", "per100g", false)).toBe("/meals/meal%20id/card?format=post&basis=per100g");
    expect(MEAL_CARD("meal id", "post")).toBe("/meals/meal%20id/card?format=post");
  });
});

describe("web one-Share entry and fallback", () => {
  test("the menu has one Share row that opens the preview", () => {
    expect(meal).toContain('item("share", mc.phoneMenuShare, () => openPanel(cardOverlay(meal)))');
    expect(meal).not.toContain('item("share", mealCardCopyFor(lang).shareCard');
  });

  test("a failed card download degrades to the text line rather than a dead share", () => {
    expect(meal).toContain("const shareLine = (): void =>");
    expect(meal).toContain('if (mode === "text" || !cards)');
    expect(meal).toContain("}).catch(shareLine);");
    expect(meal).toContain('mode = "text"; draw();');
    expect(meal).toContain('cards ? "story" : "text"');
  });
});
