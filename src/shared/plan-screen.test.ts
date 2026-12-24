import { describe, expect, test } from "bun:test";
import type { PlanProjection } from "./contract.ts";
import { LANGS_READY } from "./lang.ts";
import { onboardingContentFor } from "./onboarding-content.ts";
import { balancedLines, heldArc, planScreen, type PlanScreenInput } from "./plan-screen.ts";
import { explainTargets } from "./targets.ts";
import type { Lang, Profile } from "./types.ts";

const NOW = new Date("2026-09-24T12:00:00Z");

const profile = (over: Partial<Profile> = {}): Profile => ({
  user_id: "u1", lang: "en", goal: "lose", sex: "female", birth_year: 1994,
  height_cm: 172, weight_kg: 74, weight_measured_at: null, target_weight_kg: 68,
  activity: "none", pace: "easy", units: null, struggles: null, counted_before: null, barriers: null, situations: null, streak_goal_days: null, fiber_goal_g: null, sugar_goal_g: null, sodium_goal_mg: null, milestone_celebrations: true, streak_on_home: true, addback_burned: true, addback_rollover: true, meal_focus_offer: true,
  country: "de", restrictions: ["ldl"], medical_limitations: null, food_allergies: null,
  product_limitations: null, onboarded_at: "2026-01-01T00:00:00Z",
  ...over,
} as Profile);

const arc = (over: Partial<PlanProjection> = {}): PlanProjection => ({
  startKg: 74, currentKg: 74, targetKg: 68, weeks: 18, kgPerWeek: 0.3, month: "January 2027", beyondHorizon: false, ...over,
});

const view = (over: Partial<Profile> = {}, projection: PlanProjection | null = arc(), lang: Lang = "en") => {
  const p = profile({ lang, ...over });
  const { targets, basis } = explainTargets(p);
  const input: PlanScreenInput = { profile: p, targets, basis, projection, content: onboardingContentFor(lang), lang, today: NOW };
  return planScreen(input);
};

const rows = (v: ReturnType<typeof view>) => v.info.map((r) => `${r.label}: ${r.text}`);

describe("planScreen", () => {
  test("losing: the goal line, the curve from today's weight, one weight row before a weigh-in", () => {
    const v = view();
    expect(v.title).toBe("Goal: lose 6kg by January 2027");
    expect(v.curve?.startLabel).toBe("74kg");
    expect(v.curve?.targetLabel).toBe("68kg");
    expect(rows(v).filter((r) => /weight/i.test(r))).toEqual(["Starting weight: 74kg", "Goal weight: 68kg"]);
    expect(rows(v).some((r) => r.startsWith("Target"))).toBe(false);
    expect(rows(v).slice(2)).toEqual(["Activity: No workouts", "Saturated fat: ≤ 13g a day"]);
  });

  test("after a weigh-in: the curve starts at the newest weight and the start is still said", () => {
    const v = view({ weight_kg: 73.4 }, arc({ currentKg: 73.4 }));
    expect(v.title).toBe("Goal: lose 5.4kg by January 2027");
    expect(v.curve?.startLabel).toBe("73.4kg");
    expect(rows(v).slice(0, 3)).toEqual(["Starting weight: 74kg", "Weight: 73.4kg", "Goal weight: 68kg"]);
  });

  test("gaining", () => {
    const v = view({ goal: "gain", target_weight_kg: 78 }, arc({ targetKg: 78 }));
    expect(v.title).toBe("Goal: gain 4kg by January 2027");
    expect(v.curve).not.toBeNull();
  });

  test("keeping the weight: the range, no curve, the plain weight row", () => {
    const v = view({ goal: "maintain", target_weight_kg: null }, null);
    expect(v.title).toBe("Goal: stay around 74kg");
    expect(v.range).toBe("Range: 73–75kg");
    expect(v.curve).toBeNull();
    expect(rows(v).slice(0, 2)).toEqual(["Weight: 74kg", "Goal weight: 73–75kg"]);
  });

  test("goal reached, or past the horizon: nothing is projected and nothing is invented", () => {
    for (const projection of [null, arc({ beyondHorizon: true })]) {
      const v = view({ weight_kg: 67 }, projection);
      expect(v.title).toBeNull();
      expect(v.curve).toBeNull();
      expect(rows(v).slice(0, 2)).toEqual(["Weight: 67kg", "Goal weight: 68kg"]);
    }
  });

  test("no weight yet: no title, no curve, no weight row, the targets still shown", () => {
    const v = view({ weight_kg: null }, null);
    expect(v.title).toBeNull();
    expect(v.curve).toBeNull();
    expect(rows(v).some((r) => r.startsWith("Weight:") || r.startsWith("Starting"))).toBe(false);
    expect(v.daily.kcal).toBeGreaterThan(0);
  });

  test("the floor line names the floor the targets were computed with", () => {
    const v = view();
    expect(v.floor).toBe("never below 1200");
    expect(v.daily.kcal).toBe(explainTargets(profile()).targets.kcal);
  });

  test("every ready language fills every placeholder", () => {
    for (const lang of LANGS_READY) {
      for (const v of [view({}, arc(), lang), view({ goal: "maintain" }, null, lang)]) {
        const all = [v.title, v.range, v.floor, ...rows(v), ...v.daily.macros.map((m) => `${m.label} ${m.text}`)].join(" ");
        expect(all, lang).not.toMatch(/\{\w+\}|undefined|null|NaN/);
      }
    }
  });
});

describe("before the weights answer", () => {
  const pending = (over: Partial<Profile> = {}) => {
    const p = profile(over);
    const { targets, basis } = explainTargets(p);
    return planScreen({ profile: p, targets, basis, projection: null, pending: true, content: onboardingContentFor("en"), lang: "en", today: NOW });
  };

  test("the curve and its goal line wait; everything else is already said", () => {
    const v = pending();
    expect(v.waiting).toBe(true);
    expect([v.title, v.curve]).toEqual([null, null]);
    expect(v.daily.kcal).toBeGreaterThan(0);
    expect(v.info.length).toBeGreaterThan(2);
  });

  test("keeping the weight, or with nothing to draw toward, nothing waits", () => {
    expect(pending({ goal: "maintain" }).waiting).toBe(false);
    expect(pending({ goal: "maintain" }).title).toBe("Goal: stay around 74kg");
    expect(pending({ target_weight_kg: null }).waiting).toBe(false);
    expect(pending({ weight_kg: null }).waiting).toBe(false);
  });

  test("a held arc seeds the curve only while it starts at the profile's weight", () => {
    expect(heldArc(arc(), profile())).toEqual(arc());
    expect(heldArc(arc(), profile({ weight_kg: 73.4 }))).toBeNull();
    expect(heldArc(arc(), profile({ target_weight_kg: 65 }))).toBeNull();
    expect(heldArc(null, profile())).toBeNull();
  });
});

describe("balancedLines", () => {
  test("a long line breaks at the space nearest its middle", () => {
    expect(balancedLines("Goal: lose 5.4kg by January 2027")).toBe("Goal: lose 5.4kg\nby January 2027");
  });
  test("a short line, and one with no space, stay whole", () => {
    expect(balancedLines("Goal: stay around 74kg")).toBe("Goal: stay around 74kg");
    expect(balancedLines("あ".repeat(30))).toBe("あ".repeat(30));
  });
});
