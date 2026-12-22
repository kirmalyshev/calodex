import { describe, expect, it } from "bun:test";
import { workoutKind } from "./workout-kinds.ts";

describe("workout kinds", () => {
  it("an unknown kind gets the fallback", () => {
    expect(workoutKind(999_999)).toEqual({
      type: "other",
      sf: "figure.mixed.cardio",
      web: "sports",
    });
  });
});
