import { expect, test } from "bun:test";
import { landedMealOfUnknown } from "./attempt.ts";

test("an unknown outcome landed only when the server names its meal by job id", () => {
  expect(landedMealOfUnknown({ kind: "outcome-unknown", why: "error", mealId: "m1" })).toBe("m1");
  expect(landedMealOfUnknown({ kind: "outcome-unknown", why: "timeout" })).toBeNull();
  expect(landedMealOfUnknown({ kind: "outcome-unknown", mealId: "" })).toBeNull();
  expect(landedMealOfUnknown({ kind: "analysis-failed", mealId: "m1" })).toBeNull();
});
