// #3989: the web share sheet carries the same per-device Show meal name switch as the phone.
// The route builder is executed here; the browser suite toggles the real switch and observes the
// request and browser storage, so this behavior is not pinned by source text alone.

import { describe, expect, test } from "bun:test";
import { MEAL_CARD } from "../shell.ts";

describe("web share-card meal-name route", () => {
  test("MEAL_CARD adds name=1 only when the per-device choice is on", () => {
    expect(MEAL_CARD("meal id", "story", "portion", true)).toBe("/meals/meal%20id/card?format=story&name=1");
    expect(MEAL_CARD("meal id", "story", "portion", false)).toBe("/meals/meal%20id/card?format=story");
    expect(MEAL_CARD("meal id", "post", "per100g", true)).toBe("/meals/meal%20id/card?format=post&basis=per100g&name=1");
    expect(MEAL_CARD("meal id", "post", "per100g", false)).toBe("/meals/meal%20id/card?format=post&basis=per100g");
    expect(MEAL_CARD("meal id", "post")).toBe("/meals/meal%20id/card?format=post");
  });
});
