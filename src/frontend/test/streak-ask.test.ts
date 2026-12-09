// #3933: the web asks the streak goal where it lands on every path — Home, after the first meal is
// logged and the offer or the paywall is behind the account — once, while `streak_goal_days` is
// null; never in the /start walk and never inside the first-meal flow (which only an unpaid account
// ever sees). The wiring is the browser's to prove (app-streak-ask.pw.ts, app-first-meal.pw.ts);
// here, the decision and the one source rule a browser run would only catch by luck.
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

describe("the streak ask on Home (#3933)", () => {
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

  test("the ask removes only its own sheet, never another .fscrim", async () => {
    const sheet = await src("streak-ask.ts");
    expect(sheet).toContain('el("div", "fscrim sask")');
    expect(sheet).not.toMatch(/querySelector[A-Za-z]*\(\s*"\.fscrim"/);
  });
});

// #4227: nothing is preselected, so the sheet's first draw has no selected row to focus. Focus lands on the first option.
test("no row is pressed and focus lands on the first option, never a preselected one (#4227)", async () => {
  const text = await src("streak-ask.ts");
  expect(text).not.toMatch(/aria-pressed",\s*"true"/);
  expect(text).not.toContain('".opt.sel"');
  expect(text).toMatch(/\?\?\s*next\.querySelector<HTMLElement>\(\s*"\.opt"\s*\)/);
});
