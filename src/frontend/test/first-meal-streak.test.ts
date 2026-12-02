// #3906: the web asks the streak goal where the app does — after the first verdict, once, while
// `streak_goal_days` is null — and never in the /start walk. The screen is DOM code, so the guard
// reads its source like pay-simple.test.ts does, plus the one pure decision it exports.
import { describe, expect, test } from "bun:test";
import { STREAK_GOALS } from "../../shared/types.ts";
import { asksStreak } from "../screens/first-meal.ts";

const src = await Bun.file(new URL("../screens/first-meal.ts", import.meta.url)).text();
/** One part of the source, from a marker to the next. A renamed marker fails here, not on "". */
const part = (from: string, to: string) => {
  const a = src.indexOf(from), b = src.indexOf(to, a + from.length);
  expect(a, `marker ${from}`).toBeGreaterThan(-1);
  expect(b, `marker ${to}`).toBeGreaterThan(a);
  return src.slice(a, b);
};

describe("the streak goal after the first verdict (#3906)", () => {
  test("asked while the goal is null, and not once it is answered", () => {
    expect(asksStreak({ streak_goal_days: null })).toBe(true);
    for (const days of STREAK_GOALS) expect(asksStreak({ streak_goal_days: days })).toBe(false);
  });

  test("the verdict's Keep going and its Escape both go through the streak ask before the offer", () => {
    const verdict = part("const verdictSheet", "const correctStep");
    expect(verdict.split("afterVerdict()").length - 1).toBe(2);
    expect(verdict).not.toContain("openSheet(offerStep()");
    const after = part("const afterVerdict", "const streakStep");
    expect(after).toContain("asksStreak(");
    expect(after).toContain("streakStep(");
    expect(after).toContain("toOffer");
    expect(part("const toOffer", "const afterVerdict")).toContain("openSheet(offerStep()");
  });

  test("the ask is the app's: its words, the four goals with their kg, 14 preselected, one PATCH", () => {
    const step = part("const streakStep", "const offerStep");
    expect(step).toContain("asks.streak_goal_days");
    expect(step).toContain('x.id === "streak"');
    expect(step).toContain("STREAK_GOALS");
    expect(step).toContain("streakDelta(");
    expect(step).toContain("DEFAULT_STREAK_GOAL");
    expect(step).toContain("patchProfile({ streak_goal_days");
  });
});
