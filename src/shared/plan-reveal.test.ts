import { expect, test } from "bun:test";
import { paceRateLine, paceRateParts, planHowBars, planJourneyTicks, planPaceLine } from "./plan-reveal.ts";
import { explainTargets } from "./targets.ts";
import { LANGS, type Profile } from "./types.ts";

const at = (y: number, m: number, d: number) => new Date(y, m, d, 12);
const months = (from: Date, weeks: number, lang: "en" | "de" = "en") =>
  planJourneyTicks(from, weeks, lang).filter((k) => k.kind === "month");

test("a month tick whose label would touch Today is dropped (Nov at x~62, TodayNov)", () => {
  expect(months(at(2026, 9, 7), 20).map((k) => k.label)).not.toContain("Nov");
});

test("a start mid-month keeps a month tick that has room", () => {
  expect(months(at(2026, 9, 7), 8).map((k) => k.label)).toEqual(["Nov"]);
});

test("a start near a month boundary has no month tick beside Today", () => {
  expect(months(at(2026, 9, 28), 9)).toEqual([]);
});

test("no month label, in any language, starts within 4px of Today's real width", () => {
  const today = { en: 36, de: 40 };
  for (const lang of ["en", "de"] as const)
    for (let day = 0; day < 120; day++)
      for (const weeks of [4, 8, 12, 16, 20, 30])
        for (const k of months(at(2026, 9, 1 + day), weeks, lang))
          expect(k.x - 12).toBeGreaterThanOrEqual(14 + today[lang] + 4);
});

const baseProfile = (over: Partial<Profile> = {}): Profile => ({
  user_id: "u1", lang: "en", sex: "male", birth_year: 1994,
  height_cm: 175, weight_kg: 74, weight_measured_at: null, target_weight_kg: 68,
  goal: "lose", pace: "steady", activity: "some", units: "metric",
  struggles: null, counted_before: null, barriers: null, situations: null,
  streak_goal_days: null, fiber_goal_g: null, sugar_goal_g: null, sodium_goal_mg: null,
  milestone_celebrations: true, streak_on_home: true, addback_burned: true, addback_rollover: true, meal_focus_offer: true,
  country: "de", restrictions: [], medical_limitations: null, food_allergies: null,
  product_limitations: null, onboarded_at: "2026-01-01T00:00:00Z",
  ...over,
});

test("planHowBars puts burn (Rest + Activity) and eat + gap on one shared scale for lose", () => {
  const { targets, basis } = explainTargets(baseProfile(), new Date("2026-12-09T12:00:00Z"));
  const bars = planHowBars(basis, targets.kcal)!;
  expect(bars).not.toBeNull();
  expect(bars.kind).toBe("lose");
  expect(bars.restKcal + bars.activityKcal).toBe(bars.burnKcal);
  expect(bars.targetKcal + bars.gapKcal).toBe(bars.burnKcal);
  expect(bars.scaleKcal).toBe(bars.burnKcal);
  expect(bars.burnShare).toBe(1);
  expect(bars.restInBurnShare + bars.activityInBurnShare).toBeCloseTo(1, 6);
  expect(bars.targetShare + bars.gapShare).toBeCloseTo(1, 6);
  expect(bars.surplusKcal).toBe(0);
});

test("planHowBars matches the board's 1670 + 919 = 2589, 2071 + 518 = 2589 invariant", () => {
  const bars = planHowBars({
    bmr: 1670, tdee: 2589, activityDeltaKcal: 919,
    requestedDeltaKcal: -550, appliedDeltaKcal: -518, shareCapApplied: true,
    floorKcal: 1500, floorApplied: false, usedFallbackBand: false,
    burnedAddKcal: 0, rolloverAddKcal: 0, planKcal: 2071,
  })!;
  expect(bars.kind).toBe("lose");
  expect(bars.burnKcal).toBe(2589);
  expect(bars.targetKcal).toBe(2071);
  expect(bars.gapKcal).toBe(518);
  expect(bars.deltaKcal).toBe(-518);
  expect(bars.targetShare).toBeCloseTo(2071 / 2589, 6);
  expect(bars.gapShare).toBeCloseTo(518 / 2589, 6);
});

test("planHowBars draws full-width equal bars with zero gap for maintain", () => {
  const { targets, basis } = explainTargets(baseProfile({ goal: "maintain", target_weight_kg: null }), new Date("2026-12-09T12:00:00Z"));
  const bars = planHowBars(basis, targets.kcal)!;
  expect(bars.kind).toBe("maintain");
  expect(bars.burnKcal).toBe(bars.targetKcal);
  expect(bars.burnShare).toBe(1);
  expect(bars.targetShare).toBe(1);
  expect(bars.gapShare).toBe(0);
  expect(bars.gapKcal).toBe(0);
  expect(bars.surplusKcal).toBe(0);
});

test("planHowBars scales both bars to target when gaining so eat extends past burn", () => {
  const { targets, basis } = explainTargets(
    baseProfile({ goal: "gain", target_weight_kg: 80, activity: "none" }),
    new Date("2026-12-09T12:00:00Z"),
  );
  const bars = planHowBars(basis, targets.kcal)!;
  expect(bars.kind).toBe("gain");
  expect(bars.scaleKcal).toBe(bars.targetKcal);
  expect(bars.burnShare).toBeLessThan(1);
  expect(bars.targetShare).toBe(1);
  expect(bars.gapShare).toBe(0);
  expect(bars.burnKcal + bars.surplusKcal).toBe(bars.targetKcal);
});

test("planHowBars returns null on the fallback band (incomplete anthropometrics)", () => {
  const { targets, basis } = explainTargets(baseProfile({ sex: null, birth_year: null }));
  expect(basis.usedFallbackBand).toBe(true);
  expect(planHowBars(basis, targets.kcal)).toBeNull();
});

test("planPaceLine computes the signed weekly rate from appliedDeltaKcal in the user's units and language", () => {
  expect(planPaceLine(-518, "metric", "en")).toBe("−0.5 kg / week");
  expect(planPaceLine(-550, "imperial", "en")).toBe("−1.1 lb / week");
  expect(planPaceLine(240, "metric", "en")).toBe("+0.2 kg / week");
  expect(planPaceLine(-518, "metric", "ru")).toBe("−0,5 кг / нед.");
  expect(planPaceLine(0, "metric", "en")).toBeNull();
  expect(planPaceLine(-20, "metric", "en")).toBeNull();
});

test("paceRateLine writes the positive weekly rate once in the plan screen's short form", () => {
  expect(paceRateLine(0.3, "metric", "en")).toBe("0.3 kg / week");
  expect(paceRateLine(0.3, "metric", "de")).toBe("0,3 kg / Woche");
  expect(paceRateLine(0.4, "imperial", "en")).toBe("0.9 lb / week");
  expect(paceRateLine(0, "metric", "en")).toBeNull();
});

test("paceRateParts splits the same line into its figure and unit without reformatting it", () => {
  expect(paceRateParts(0.3, "metric", "de")).toEqual({ line: "0,3 kg / Woche", num: "0,3", rest: "kg / Woche" });
  expect(paceRateParts(0.4, "imperial", "en")).toEqual({ line: "0.9 lb / week", num: "0.9", rest: "lb / week" });
  expect(paceRateParts(0, "metric", "en")).toBeNull();
});

test("paceRateParts keeps its figure split in every language", () => {
  for (const lang of LANGS) {
    const parts = paceRateParts(0.3, "metric", lang);
    expect(parts, lang).not.toBeNull();
    expect(`${parts!.num} ${parts!.rest}`, lang).toBe(parts!.line);
  }
});
