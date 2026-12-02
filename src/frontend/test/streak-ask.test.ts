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
/** The source from a marker to the next `end` after it; a renamed marker fails here, not on "". */
const between = (text: string, from: string, end: string): string => {
  const a = text.indexOf(from);
  expect(a, `marker ${from}`).toBeGreaterThan(-1);
  const b = text.indexOf(end, a);
  expect(b, `end of ${from}`).toBeGreaterThan(a);
  return text.slice(a, b);
};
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

  test("Home asks after every diary draw, and never in the first-meal flow's place", async () => {
    const today = await src("today.ts");
    const home = between(today, "export async function homeScreen", "\n}\n");
    // Every return but the first-meal flow's hands back a diary drawn BEFORE the ask is tried.
    const returns = home.match(/return [^;]+;/g) ?? [];
    expect(returns).toEqual(["return diaryScreen(frame, fresh);", "return home;", "return home;"]);
    expect(home.match(/askStreak\(/g)?.length).toBe(2);
    expect((await src("first-meal.ts"))).not.toContain("streak_goal_days");
  });

  test("another sheet over Home (the verdict, its correction, the offer) defers the ask without spending it", async () => {
    const ask = between(await src("today.ts"), "async function askStreak", "\n}\n");
    const guard = ask.indexOf('.fscrim:not(.sask)');
    expect(guard).toBeGreaterThan(-1);
    // The once-flag is set only after the guard, and only from a sheet that actually opened.
    expect(ask.indexOf("streakAsked = openStreakAsk(")).toBeGreaterThan(guard);
    expect(ask.match(/streakAsked = /g)?.length).toBe(1);
  });

  test("the ask removes only its own sheet, never another .fscrim", async () => {
    const sheet = await src("streak-ask.ts");
    expect(sheet).toContain('el("div", "fscrim sask")');
    expect(sheet).not.toMatch(/querySelector[A-Za-z]*\(\s*"\.fscrim"/);
  });
});
