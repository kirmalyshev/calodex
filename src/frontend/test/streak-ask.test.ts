// #3906: the web asks the streak goal where it lands on every path — Home, after the first meal is
// logged and the offer or the paywall is behind the account — once, while `streak_goal_days` is
// null; never in the /start walk and never inside the first-meal flow (which only an unpaid account
// ever sees). The sheet is DOM code, so the wiring is checked on the source, like pay-simple.test.ts.
import { describe, expect, test } from "bun:test";
import type { ProfileResponse } from "../../shared/contract.ts";
import { STREAK_GOALS } from "../../shared/types.ts";
import { streakDue } from "../screens/streak-ask.ts";

const me = (onboarded: boolean, hasLoggedMeal: boolean, streak: number | null, paid = false, refused = false): ProfileResponse =>
  ({
    onboarded, hasLoggedMeal, profile: { streak_goal_days: streak },
    entitlement: { active: paid }, limits: { subscriptionRequired: refused },
  }) as unknown as ProfileResponse;
const src = (f: string) => Bun.file(new URL(`../screens/${f}`, import.meta.url)).text();

describe("the streak ask on Home (#3906)", () => {
  test("due only for an onboarded account with a meal and no goal", () => {
    expect(streakDue(me(false, true, null))).toBe(false);
    expect(streakDue(me(true, false, null))).toBe(false);
    expect(streakDue(me(true, true, null))).toBe(true);
    for (const days of STREAK_GOALS) expect(streakDue(me(true, true, days))).toBe(false);
  });

  test("every account type: entitlement and refusal do not decide it (unlike firstMealDue)", () => {
    expect(streakDue(me(true, true, null, true))).toBe(true);
    expect(streakDue(me(true, true, null, false, true))).toBe(true);
    expect(streakDue(me(true, true, 14, true))).toBe(false);
  });

  test("Home asks it; the first-meal flow does not", async () => {
    const today = await src("today.ts");
    expect(today).toContain("streakDue(");
    expect(today).toContain("openStreakAsk(");
    expect((await src("first-meal.ts")).toLowerCase()).not.toContain("streak");
  });
});
