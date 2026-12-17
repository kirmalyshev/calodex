import { describe, expect, it } from "bun:test";
import {
  KCAL_FLOOR, KCAL_FLOOR_UNKNOWN, MAX_DEFICIT_SHARE, MIN_TARGET_BMI, TARGET_STEP_KG, ageFrom, basalMetabolicRate,
  basalMetabolicRateAtAge, bmi, checkTargetWeight, explainTargets, explainTargetsAtAge,
  suggestedTargetKg, targetRange, targetsFor,
  verdictsFromTargets, visibleVerdicts, weightRemainingKg,
} from "./targets.ts";
import type { Profile } from "./types.ts";

const TODAY = new Date("2026-08-01T12:00:00Z");

function profile(over: Partial<Profile> = {}): Profile {
  return {
    user_id: "u1", lang: "en", goal: "maintain", sex: "female", birth_year: 1990,
    height_cm: 165, weight_kg: 70, weight_measured_at: null, target_weight_kg: 65,
    activity: "few", pace: "steady", units: null, struggles: null, counted_before: null, barriers: null, situations: null, streak_goal_days: null, fiber_goal_g: null, sugar_goal_g: null, sodium_goal_mg: null, milestone_celebrations: true, streak_on_home: true, addback_burned: true, addback_rollover: true, meal_focus_offer: true,
    country: "de", restrictions: [], medical_limitations: null, food_allergies: null,
    product_limitations: null, onboarded_at: "2026-01-01T00:00:00Z",
    ...over,
  };
}

describe("ageFrom", () => {
  it("computes whole years", () => {
    expect(ageFrom(1990, TODAY)).toBe(36);
  });

  it("refuses under-16s rather than clamping them", () => {
    // Clamping would hand a 14-year-old an adult's target. Null routes to a refusal instead.
    expect(ageFrom(2014, TODAY)).toBeNull();
    expect(ageFrom(2010, TODAY)).toBe(16);
  });

  it("refuses implausible birth years at both ends", () => {
    expect(ageFrom(1800, TODAY)).toBeNull();
    expect(ageFrom(2030, TODAY)).toBeNull();
  });

  it("is null when never asked", () => {
    expect(ageFrom(null, TODAY)).toBeNull();
  });
});

describe("basalMetabolicRate (Mifflin-St Jeor)", () => {
  it("matches the published equation for a woman", () => {
    // 10(70) + 6.25(165) - 5(36) - 161 = 700 + 1031.25 - 180 - 161 = 1390.25 -> 1390
    expect(basalMetabolicRate(profile(), TODAY)).toBe(1390);
  });

  it("matches the published equation for a man", () => {
    // 10(80) + 6.25(180) - 5(36) + 5 = 800 + 1125 - 180 + 5 = 1750
    expect(basalMetabolicRate(profile({ sex: "male", weight_kg: 80, height_cm: 180 }), TODAY)).toBe(1750);
  });

  it("prices 'other' at the mean of the two published constants (−78)", () => {
    // Mifflin-St Jeor publishes +5 and −161; "other" takes the mean (decision 6, the same call
    // the incumbent makes). 10(74) + 6.25(172) − 5(32) = 1655 → 1660 / 1494 / 1577.
    const base = { birth_year: 1994, height_cm: 172, weight_kg: 74 };
    expect(basalMetabolicRate(profile({ ...base, sex: "male" }), TODAY)).toBe(1660);
    expect(basalMetabolicRate(profile({ ...base, sex: "female" }), TODAY)).toBe(1494);
    expect(basalMetabolicRate(profile({ ...base, sex: "other" }), TODAY)).toBe(1577);
  });

  it("returns null when any input is missing, never a partial guess", () => {
    expect(basalMetabolicRate(profile({ sex: null }), TODAY)).toBeNull();
    expect(basalMetabolicRate(profile({ height_cm: null }), TODAY)).toBeNull();
    expect(basalMetabolicRate(profile({ weight_kg: null }), TODAY)).toBeNull();
    expect(basalMetabolicRate(profile({ birth_year: null }), TODAY)).toBeNull();
  });

  it("returns null for out-of-range anthropometrics", () => {
    expect(basalMetabolicRate(profile({ height_cm: 40 }), TODAY)).toBeNull();
    expect(basalMetabolicRate(profile({ weight_kg: 500 }), TODAY)).toBeNull();
  });
});

describe("the calorie floor", () => {
  // The regression this whole module exists for. Cal AI shipped 569/900/1250kcal targets and
  // collected one-star reviews citing Harvard; see the header of targets.ts.
  it("never returns below the female floor, however aggressive the inputs", () => {
    const p = profile({
      sex: "female", goal: "lose", pace: "push", activity: "few",
      height_cm: 150, weight_kg: 45, birth_year: 1960,
    });
    const { targets, basis } = explainTargets(p, TODAY);
    expect(targets.kcal).toBeGreaterThanOrEqual(KCAL_FLOOR.female);
    expect(basis.floorApplied).toBe(true);
  });

  it("never returns below the male floor", () => {
    const p = profile({
      sex: "male", goal: "lose", pace: "push", activity: "few",
      height_cm: 160, weight_kg: 55, birth_year: 1955,
    });
    expect(explainTargets(p, TODAY).targets.kcal).toBeGreaterThanOrEqual(KCAL_FLOOR.male);
  });

  it("holds 'other' to the HIGHER floor, because guessing low is the harmful way", () => {
    expect(KCAL_FLOOR.other).toBe(1500);
    const p = profile({
      sex: "other", goal: "lose", pace: "push", activity: "few",
      height_cm: 150, weight_kg: 45, birth_year: 1960,
    });
    const { targets, basis } = explainTargets(p, TODAY);
    expect(basis.floorKcal).toBe(1500);
    expect(targets.kcal).toBeGreaterThanOrEqual(1500);
    expect(basis.floorApplied).toBe(true);
  });

  it("uses the HIGHER floor when sex is unknown, because guessing low is the harmful way", () => {
    const p = profile({ sex: null, goal: "lose" });
    expect(explainTargets(p, TODAY).basis.floorKcal).toBe(KCAL_FLOOR_UNKNOWN);
  });

  it("reports floorApplied=false when the floor did not bind", () => {
    const p = profile({ sex: "male", goal: "lose", weight_kg: 95, height_cm: 185, activity: "some" });
    const { targets, basis } = explainTargets(p, TODAY);
    expect(basis.floorApplied).toBe(false);
    expect(targets.kcal).toBeGreaterThan(KCAL_FLOOR.male);
  });

  it("applies the floor AFTER the share cap, not before", () => {
    // Order matters: flooring first and share-capping second would let the cap pull the number back
    // under the floor. Both guards fire for this user, and the floor must be the one that wins.
    const p = profile({
      sex: "female", goal: "lose", pace: "push", activity: "few",
      height_cm: 152, weight_kg: 48, birth_year: 1958,
    });
    const { targets, basis } = explainTargets(p, TODAY);
    expect(basis.shareCapApplied).toBe(true);
    expect(basis.floorApplied).toBe(true);
    expect(targets.kcal).toBe(KCAL_FLOOR.female);
  });

  it("reports appliedDeltaKcal as the delta the FINAL target carries, floor included (#75)", () => {
    // The issue's persona: female, 1986, 160cm, 58kg, 0–2 workouts, push. bmr 1219, tdee 1463;
    // push asks −825, the share cap allows −293, and the floor stops the target at 1,200 — a real
    // cut of 263kcal/day. Every reader (the projection, the plan card, the coach prompt) treats
    // `appliedDeltaKcal` as the post-floor delta, so the basis must not keep the pre-floor −293.
    const p = profile({
      sex: "female", goal: "lose", pace: "push", activity: "none",
      height_cm: 160, weight_kg: 58, birth_year: 1986,
    });
    const { targets, basis } = explainTargets(p, TODAY);
    expect(basis.tdee).toBe(1463);
    expect(targets.kcal).toBe(KCAL_FLOOR.female);
    expect(basis.floorApplied).toBe(true);
    expect(basis.appliedDeltaKcal).toBe(targets.kcal - basis.tdee!);
  });
});

describe("the deficit share cap", () => {
  it("never subtracts more than 20% of maintenance", () => {
    const p = profile({ sex: "male", goal: "lose", pace: "push", activity: "few", weight_kg: 90, height_cm: 180 });
    const { basis } = explainTargets(p, TODAY);
    expect(basis.tdee).not.toBeNull();
    expect(Math.abs(basis.appliedDeltaKcal)).toBeLessThanOrEqual(Math.round(basis.tdee! * 0.2));
  });

  it("scales with the person — a bigger user gets a bigger absolute deficit", () => {
    const small = explainTargets(profile({ sex: "female", goal: "lose", weight_kg: 55, height_cm: 158 }), TODAY);
    const large = explainTargets(profile({ sex: "male", goal: "lose", weight_kg: 110, height_cm: 190 }), TODAY);
    expect(Math.abs(large.basis.appliedDeltaKcal)).toBeGreaterThan(Math.abs(small.basis.appliedDeltaKcal));
  });

  it("caps a surplus tighter than a deficit", () => {
    const p = profile({ sex: "male", goal: "gain", pace: "push", activity: "few", weight_kg: 70, height_cm: 178 });
    const { basis } = explainTargets(p, TODAY);
    expect(basis.appliedDeltaKcal).toBeGreaterThan(0);
    expect(basis.appliedDeltaKcal).toBeLessThanOrEqual(Math.round(basis.tdee! * 0.15));
  });

  it("applies no delta at all when maintaining", () => {
    const { basis } = explainTargets(profile({ goal: "maintain" }), TODAY);
    expect(basis.requestedDeltaKcal).toBe(0);
    expect(basis.appliedDeltaKcal).toBe(0);
  });

  it("moves faster on push than on easy", () => {
    const base = { sex: "male", goal: "lose", weight_kg: 95, height_cm: 185, activity: "some" } as const;
    const easy = explainTargets(profile({ ...base, pace: "easy" }), TODAY);
    const push = explainTargets(profile({ ...base, pace: "push" }), TODAY);
    expect(push.targets.kcal).toBeLessThan(easy.targets.kcal);
  });
});

describe("the four activity levels (targets v2, decision 7; #1078)", () => {
  it("prices 0 / 1–2 / 3–4 / 5+ workouts a week at 1.2 / 1.375 / 1.55 / 1.725", () => {
    // The ids are the icon names. Against the design persona's 1,494 BMR: 1,793 / 2,054 / 2,316 / 2,577.
    const base = { sex: "female" as const, birth_year: 1994, height_cm: 172, weight_kg: 74 };
    expect(explainTargets(profile({ ...base, activity: "none" }), TODAY).basis.tdee).toBe(1793);
    expect(explainTargets(profile({ ...base, activity: "few" }), TODAY).basis.tdee).toBe(2054);
    expect(explainTargets(profile({ ...base, activity: "some" }), TODAY).basis.tdee).toBe(2316);
    expect(explainTargets(profile({ ...base, activity: "many" }), TODAY).basis.tdee).toBe(2577);
  });

  it("defaults an unanswered activity to the lowest factor", () => {
    // The target is a promise; overshooting a lazy user is the harmful direction.
    expect(explainTargets(profile({ activity: null }), TODAY).basis.tdee)
      .toBe(explainTargets(profile({ activity: "none" }), TODAY).basis.tdee);
  });
});

describe("the design persona (issue #81)", () => {
  // 32, 172cm, 74 → 68kg, 0 workouts a week, steady — the row every board is drawn from.
  const persona = () => profile({
    sex: "female", birth_year: 1994, height_cm: 172, weight_kg: 74, target_weight_kg: 68,
    goal: "lose", activity: "none", pace: "steady", restrictions: ["ldl"],
  });

  it("computes the plan the boards draw: rest 1,494 + days 299 − pace 359 → 1,434kcal", () => {
    const { targets, basis } = explainTargets(persona(), TODAY);
    expect(basis.bmr).toBe(1494);
    expect(basis.tdee).toBe(1793); // "your days" draw +299
    expect(basis.requestedDeltaKcal).toBe(-550); // steady asks 0.5kg/wk
    expect(basis.appliedDeltaKcal).toBe(-359); // the 20 % share cap decides
    expect(basis.shareCapApplied).toBe(true);
    expect(basis.floorKcal).toBe(1200);
    expect(basis.floorApplied).toBe(false);
    expect(targets.kcal).toBe(1434);
    expect(targets.protein_g).toBe(109); // anchored to the goal weight: 68 × 1.6
    expect(targets.satfat_g).toBe(13); // declared
    // The split the plan card draws (decision 3): fat 30 % of 1,434 → 430kcal → 48g; carbs take
    // the rest — (1434 − 4·109 − 9·48) ÷ 4 = 141.5 → 142.
    expect(targets.fat_g).toBe(48);
    expect(targets.carbs_g).toBe(142);
  });
});

describe("the carbs and fat targets (targets v2, decision 3)", () => {
  it("splits the fallback band the same way — the macro math is explainTargets', not the path's", () => {
    // maintain 2,100, 112g protein (the fixture's 70kg) → fat 70g (630kcal);
    // carbs (2100 − 448 − 630) ÷ 4 = 255.5 → 256.
    const t = explainTargets(profile({ sex: null, birth_year: null, height_cm: null }), TODAY).targets;
    expect(t.kcal).toBe(2100);
    expect(t.fat_g).toBe(70);
    expect(t.carbs_g).toBe(256);
  });

  it("never answers a negative gram, whatever the protein asks", () => {
    // The clamp is unreachable while protein caps at 180g and kcal floors at 1,200 — pin it
    // anyway: the day either bound moves, the remainder is what pays.
    const t = explainTargets(profile({
      goal: "lose", pace: "push", weight_kg: 200, target_weight_kg: 180,
      height_cm: 200, sex: "female",
    }), TODAY).targets;
    expect(t.fat_g).toBeGreaterThanOrEqual(0);
    expect(t.carbs_g).toBeGreaterThanOrEqual(0);
  });

  it("issues NO verdict on them — the targets are for the rings, not for judgement", () => {
    // The plan draws carbs and fat; nothing scores a meal against them.
    const t = targetsFor(profile());
    const v = verdictsFromTargets({ kcal: t.kcal * 2, satfat_g: 99, sodium_mg: 9999 }, t);
    expect(v).not.toHaveProperty("carbs");
    expect(v).not.toHaveProperty("fat");
  });
});

describe("fallback band", () => {
  it("falls back to a flat goal band when anthropometrics are unknown", () => {
    const { targets, basis } = explainTargets(profile({ sex: null, birth_year: null, height_cm: null }), TODAY);
    expect(basis.usedFallbackBand).toBe(true);
    expect(basis.bmr).toBeNull();
    expect(targets.kcal).toBe(2100); // maintain band, unchanged from eait
  });

  it("floors the fallback band too", () => {
    // The bands sit above every floor today. This asserts the guard survives someone editing one.
    const { targets } = explainTargets(profile({ sex: "female", goal: "lose", birth_year: null }), TODAY);
    expect(targets.kcal).toBeGreaterThanOrEqual(KCAL_FLOOR.female);
  });
});

describe("checkTargetWeight", () => {
  it("refuses a target below the healthy BMI band", () => {
    const res = checkTargetWeight(40, 170);
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.reason).toBe("below-healthy-bmi");
      // 18.5 * 1.7^2 = 53.5 -> ceil 54
      expect(res.minHealthyKg).toBe(54);
      expect(bmi(res.minHealthyKg, 170)!).toBeGreaterThanOrEqual(MIN_TARGET_BMI);
    }
  });

  it("accepts a target inside the band", () => {
    expect(checkTargetWeight(65, 170).ok).toBe(true);
  });

  it("cannot check without a height, and says so by passing", () => {
    // Onboarding asks height before target weight, so this is the partial-profile case only.
    expect(checkTargetWeight(35, null).ok).toBe(true);
  });
});

describe("protein target", () => {
  it("anchors to the GOAL weight when cutting", () => {
    const cutting = targetsFor(profile({ goal: "lose", weight_kg: 90, target_weight_kg: 75 }), TODAY);
    expect(cutting.protein_g).toBe(120); // 75 * 1.6
  });

  it("anchors to current bodyweight otherwise", () => {
    const gaining = targetsFor(profile({ goal: "gain", weight_kg: 70, target_weight_kg: 80 }), TODAY);
    expect(gaining.protein_g).toBe(112); // 70 * 1.6
  });

  it("clamps at both ends", () => {
    expect(targetsFor(profile({ goal: "maintain", weight_kg: 40 }), TODAY).protein_g).toBe(80);
    expect(targetsFor(profile({ goal: "maintain", weight_kg: 200 }), TODAY).protein_g).toBe(180);
  });
});

describe("restriction caps", () => {
  it("attaches a cap only for a declared restriction", () => {
    const none = targetsFor(profile(), TODAY);
    expect(none.satfat_g).toBeUndefined();
    expect(none.sodium_mg).toBeUndefined();

    const ldl = targetsFor(profile({ restrictions: ["ldl"] }), TODAY);
    expect(ldl.satfat_g).toBe(13);
    expect(ldl.sodium_mg).toBeUndefined();

    const both = targetsFor(profile({ restrictions: ["ldl", "kidneys"] }), TODAY);
    expect(both.satfat_g).toBe(13);
    expect(both.sodium_mg).toBe(2000);
  });

  it("does not let a non-medical tag unlock a cap", () => {
    const t = targetsFor(profile({ restrictions: ["vegan", "lowsugar"] }), TODAY);
    expect(t.satfat_g).toBeUndefined();
    expect(t.sodium_mg).toBeUndefined();
  });
});

describe("visibleVerdicts", () => {
  it("drops a medical verdict the user never declared", () => {
    const out = visibleVerdicts({ weight: "good", ldl: "bad", kidneys: "warn" }, []);
    expect(out).toEqual({ weight: "good" });
  });

  it("keeps only the declared dimension", () => {
    const out = visibleVerdicts({ weight: "good", ldl: "bad", kidneys: "warn" }, ["ldl"]);
    expect(out).toEqual({ weight: "good", ldl: "bad" });
  });

  it("never gates weight, and never shows a legacy red calories verdict", () => {
    expect(visibleVerdicts({ weight: "bad" }, [])).toEqual({ weight: "warn" });
  });

  it("does not let lowsugar or vegan open a medical dimension", () => {
    const out = visibleVerdicts({ weight: "good", ldl: "bad" }, ["lowsugar", "vegan"]);
    expect(out).toEqual({ weight: "good" });
  });
});

describe("verdictsFromTargets", () => {
  const targets = { kcal: 2000, protein_g: 120, fat_g: 67, carbs_g: 229, satfat_g: 13, sodium_mg: 2000 };

  it("judges by share of the day's allowance", () => {
    expect(verdictsFromTargets({ kcal: 500, satfat_g: 2, sodium_mg: 300 }, targets).weight).toBe("good");
    expect(verdictsFromTargets({ kcal: 800, satfat_g: 2, sodium_mg: 300 }, targets).weight).toBe("warn");
    expect(verdictsFromTargets({ kcal: 1200, satfat_g: 2, sodium_mg: 300 }, targets).weight).toBe("warn");
  });

  it("keeps the medical dimensions' very-high verdicts unchanged", () => {
    const out = verdictsFromTargets({ kcal: 1200, satfat_g: 8, sodium_mg: 1200 }, targets);
    expect(out.weight).toBe("warn");
    expect(out.ldl).toBe("bad");
    expect(out.kidneys).toBe("bad");
  });

  it("produces no medical verdict when the cap is absent", () => {
    const out = verdictsFromTargets({ kcal: 500, satfat_g: 40, sodium_mg: 5000 }, { kcal: 2000, protein_g: 120, fat_g: 67, carbs_g: 229 });
    expect(out.ldl).toBeUndefined();
    expect(out.kidneys).toBeUndefined();
  });

  it("is deterministic after an edit — the point of computing rather than asking the model", () => {
    const before = verdictsFromTargets({ kcal: 400, satfat_g: 2, sodium_mg: 100 }, targets);
    const after = verdictsFromTargets({ kcal: 1400, satfat_g: 20, sodium_mg: 100 }, targets);
    expect(before.weight).toBe("good");
    expect(after.weight).toBe("warn");
    expect(after.ldl).toBe("bad");
  });
});

describe("weightRemainingKg", () => {
  it("is positive when there is weight still to lose", () => {
    expect(weightRemainingKg(profile({ weight_kg: 93, target_weight_kg: 92 }))).toBe(1);
  });

  it("is negative when gaining", () => {
    expect(weightRemainingKg(profile({ weight_kg: 70, target_weight_kg: 78 }))).toBe(-8);
  });

  it("is null when either weight is unknown", () => {
    expect(weightRemainingKg(profile({ weight_kg: null }))).toBeNull();
  });
});

describe("the suggested target weight (v5, C3)", () => {
  it("suggests a reachable first goal — the spec's persona lands on 68", () => {
    // female, 32, 172cm, 74kg, lose: 74 × 0.92 = 68.08 → 68 on the half-kg step.
    const her = profile({ goal: "lose", birth_year: 1994, height_cm: 172, weight_kg: 74 });
    expect(suggestedTargetKg(her)).toBe(68);
  });

  it("rounds to the stepper's half kilo", () => {
    expect(TARGET_STEP_KG).toBe(0.5);
    // 95 × 0.92 = 87.4 → 87.5.
    expect(suggestedTargetKg(profile({ goal: "lose", weight_kg: 95 }))).toBe(87.5);
    // 61 × 1.05 = 64.05 → 64.
    expect(suggestedTargetKg(profile({ goal: "gain", weight_kg: 61 }))).toBe(64);
  });

  it("never suggests below the healthy floor for the height", () => {
    // 70kg at 190cm wants 64.4 → 64.5, but the lowest healthy weight there is 67.
    expect(suggestedTargetKg(profile({ goal: "lose", weight_kg: 70, height_cm: 190 }))).toBe(67);
  });

  it("suggests nothing, and offers no stepper, to someone already at the healthy floor who asked to lose", () => {
    // 66kg at 190cm: the floor is 67, so there is no weight below this one the app will set.
    // `checkTargetWeight` refuses anything they could type; a suggestion at or above today's weight
    // would be the wrong direction, and a range of 67 … 65.5 is not a range.
    const atFloor = profile({ goal: "lose", weight_kg: 66, height_cm: 190 });
    expect(suggestedTargetKg(atFloor)).toBeNull();
    expect(targetRange(atFloor)).toBeNull();
  });

  it("says nothing to a maintainer, or without a weight to start from", () => {
    expect(suggestedTargetKg(profile({ goal: "maintain" }))).toBeNull();
    expect(suggestedTargetKg(profile({ goal: "lose", weight_kg: null }))).toBeNull();
    expect(suggestedTargetKg(profile({ goal: null }))).toBeNull();
  });

  it("bounds the stepper inside the design's range", () => {
    // lose: minHealthyKg … weight − 0.5. At 172cm the floor is ceil(18.5 × 1.72²) = 55.
    expect(targetRange(profile({ goal: "lose", weight_kg: 74, height_cm: 172 })))
      .toEqual({ min: 55, max: 73.5 });
    // gain: weight + 0.5 … weight × 1.3.
    expect(targetRange(profile({ goal: "gain", weight_kg: 60 })))
      .toEqual({ min: 60.5, max: 78 });
    expect(targetRange(profile({ goal: "maintain" }))).toBeNull();
    expect(targetRange(profile({ goal: "lose", weight_kg: null }))).toBeNull();
  });
});

describe("explainTargetsAtAge — the age the server reported, not the device's clock", () => {
  it("is the same arithmetic with the age given — identical to the clock read", () => {
    const atAge = explainTargetsAtAge(profile(), 36);
    const atClock = explainTargets(profile(), TODAY);
    expect(atAge.targets).toEqual(atClock.targets);
    expect(atAge.basis).toEqual(atClock.basis);
  });

  it("a null age reaches the same flat-band fallback an unanswered birth year does", () => {
    const given = explainTargetsAtAge(profile(), null);
    const unanswered = explainTargets(profile({ birth_year: null }), TODAY);
    expect(given.basis.usedFallbackBand).toBe(true);
    expect(given.basis.bmr).toBeNull();
    expect(given.basis.tdee).toBeNull();
    expect(given.basis.activityDeltaKcal).toBeNull();
    expect(given.targets.kcal).toBe(unanswered.targets.kcal);
  });

  it("the floor still binds when the age came in as a value", () => {
    // A 60-year-old, 150cm, 50kg woman at "lose"/"push": tdee ~1,172, the capped deficit lands
    // under the floor, and the floor is the number she gets.
    const { targets, basis } = explainTargetsAtAge(
      profile({ goal: "lose", pace: "push", height_cm: 150, weight_kg: 50 }), 60,
    );
    expect(targets.kcal).toBe(KCAL_FLOOR.female);
    expect(basis.floorApplied).toBe(true);
  });
});

describe("activityDeltaKcal — the days' own share, computed where the rest of the basis is", () => {
  it("is tdee - bmr", () => {
    const { basis } = explainTargets(profile(), TODAY);
    expect(basis.activityDeltaKcal).toBe(basis.tdee! - basis.bmr!);
  });
});

describe("burned add-back (#911) — plan + min(500, max(0, active − usual activity)), floor last", () => {
  // Female 165cm/70kg/36y, "few": bmr 1,386.5 → tdee 1,906, so the days' own share is ~520.
  const base = explainTargets(profile(), TODAY);
  const usual = base.basis.activityDeltaKcal!;

  it("without a day's reading the targets are the plan, unchanged", () => {
    expect(explainTargets(profile(), TODAY, { activeKcal: null, yesterdayLeft: null }).targets).toEqual(base.targets);
    expect(explainTargets(profile(), TODAY).basis.burnedAddKcal).toBe(0);
  });

  it("adds only what was burned beyond the usual days", () => {
    const { targets, basis } = explainTargets(profile(), TODAY, { activeKcal: usual + 300 });
    expect(basis.burnedAddKcal).toBe(300);
    expect(targets.kcal).toBe(base.targets.kcal + 300);
  });

  it("a day at or under usual adds nothing, never subtracts", () => {
    for (const active of [0, Math.round(usual) - 100, Math.round(usual)]) {
      const { targets, basis } = explainTargets(profile(), TODAY, { activeKcal: active });
      expect(basis.burnedAddKcal).toBe(0);
      expect(targets.kcal).toBe(base.targets.kcal);
    }
  });

  it("caps at 500", () => {
    const { targets, basis } = explainTargets(profile(), TODAY, { activeKcal: usual + 2000 });
    expect(basis.burnedAddKcal).toBe(500);
    expect(targets.kcal).toBe(base.targets.kcal + 500);
  });

  it("is off when the preference is off", () => {
    const { targets, basis } = explainTargets(profile({ addback_burned: false }), TODAY, { activeKcal: usual + 400 });
    expect(basis.burnedAddKcal).toBe(0);
    expect(targets.kcal).toBe(base.targets.kcal);
  });

  it("has no usual share to measure against on the flat-band fallback, so adds nothing", () => {
    const { targets, basis } = explainTargets(profile({ weight_kg: null }), TODAY, { activeKcal: 2000 });
    expect(basis.usedFallbackBand).toBe(true);
    expect(basis.burnedAddKcal).toBe(0);
    expect(targets.kcal).toBe(explainTargets(profile({ weight_kg: null }), TODAY).targets.kcal);
  });

  it("floor last: a plan under the floor plus a burn is floored AFTER the add, never before", () => {
    // A 60-year-old 150cm/50kg woman cutting at push: plan lands under the 1,200 floor.
    const p = profile({ goal: "lose", pace: "push", height_cm: 150, weight_kg: 50, birth_year: 1966 });
    const plan = explainTargets(p, TODAY);
    expect(plan.targets.kcal).toBe(KCAL_FLOOR.female);
    const none = explainTargets(p, TODAY, { activeKcal: 0 });
    expect(none.targets.kcal).toBe(KCAL_FLOOR.female);
    const burned = explainTargets(p, TODAY, { activeKcal: plan.basis.activityDeltaKcal! + 100 });
    // Never below the floor, and the 100 is not swallowed by flooring the plan first.
    expect(burned.targets.kcal).toBeGreaterThanOrEqual(KCAL_FLOOR.female);
    expect(burned.targets.kcal).toBe(Math.max(KCAL_FLOOR.female, plan.basis.tdee! + plan.basis.requestedDeltaKcal + 100));
  });

  it("the floor binds whatever the day: no input may land under it", () => {
    const p = profile({ goal: "lose", pace: "push", height_cm: 150, weight_kg: 50, birth_year: 1966 });
    for (const activeKcal of [null, 0, 50, 300, 5000]) {
      expect(explainTargets(p, TODAY, { activeKcal }).targets.kcal).toBeGreaterThanOrEqual(KCAL_FLOOR.female);
    }
  });

  it("the plan's own basis (projection delta) does not move with a day's burn", () => {
    const a = explainTargets(profile({ goal: "lose" }), TODAY);
    const b = explainTargets(profile({ goal: "lose" }), TODAY, { activeKcal: usual + 400 });
    expect(b.basis.appliedDeltaKcal).toBe(a.basis.appliedDeltaKcal);
    expect(b.basis.planKcal).toBe(a.targets.kcal);
  });
});

describe("rollover (#912) — + min(200, max(0, yesterday's plan − eaten)), only when yesterday was logged, floor last", () => {
  const base = explainTargets(profile(), TODAY);

  it("adds what was left of yesterday's plan", () => {
    const { targets, basis } = explainTargets(profile(), TODAY, { activeKcal: null, yesterdayLeft: 144 });
    expect(basis.rolloverAddKcal).toBe(144);
    expect(targets.kcal).toBe(base.targets.kcal + 144);
  });

  it("caps at 200", () => {
    const { targets, basis } = explainTargets(profile(), TODAY, { activeKcal: null, yesterdayLeft: 900 });
    expect(basis.rolloverAddKcal).toBe(200);
    expect(targets.kcal).toBe(base.targets.kcal + 200);
  });

  it("a yesterday that was not logged (null) adds nothing", () => {
    const { targets, basis } = explainTargets(profile(), TODAY, { activeKcal: null, yesterdayLeft: null });
    expect(basis.rolloverAddKcal).toBe(0);
    expect(targets.kcal).toBe(base.targets.kcal);
  });

  it("an overshoot never subtracts: yesterday over the plan rolls nothing", () => {
    for (const yesterdayLeft of [0, -1, -600]) {
      const { targets, basis } = explainTargets(profile(), TODAY, { activeKcal: null, yesterdayLeft });
      expect(basis.rolloverAddKcal).toBe(0);
      expect(targets.kcal).toBe(base.targets.kcal);
    }
  });

  it("is off when the preference is off", () => {
    const { targets, basis } = explainTargets(profile({ addback_rollover: false }), TODAY, { activeKcal: null, yesterdayLeft: 150 });
    expect(basis.rolloverAddKcal).toBe(0);
    expect(targets.kcal).toBe(base.targets.kcal);
  });

  it("needs no BMR: the flat-band plan rolls over too", () => {
    const p = profile({ weight_kg: null });
    const plan = explainTargets(p, TODAY);
    const { targets, basis } = explainTargets(p, TODAY, { activeKcal: 1000, yesterdayLeft: 120 });
    expect(basis.usedFallbackBand).toBe(true);
    expect(basis.burnedAddKcal).toBe(0);
    expect(basis.rolloverAddKcal).toBe(120);
    expect(targets.kcal).toBe(plan.targets.kcal + 120);
  });

  it("burned and rollover add together, each under its own cap", () => {
    const usual = base.basis.activityDeltaKcal!;
    const { targets, basis } = explainTargets(profile(), TODAY, { activeKcal: usual + 187, yesterdayLeft: 144 });
    expect(basis.burnedAddKcal).toBe(187);
    expect(basis.rolloverAddKcal).toBe(144);
    expect(targets.kcal).toBe(base.targets.kcal + 187 + 144);
  });

  it("floor last: a plan under the floor plus a rollover is floored AFTER the add, never before", () => {
    const p = profile({ goal: "lose", pace: "push", height_cm: 150, weight_kg: 50, birth_year: 1966 });
    const plan = explainTargets(p, TODAY);
    expect(plan.targets.kcal).toBe(KCAL_FLOOR.female);
    const { targets } = explainTargets(p, TODAY, { activeKcal: null, yesterdayLeft: 200 });
    const capped = -Math.round(plan.basis.tdee! * MAX_DEFICIT_SHARE);
    expect(targets.kcal).toBe(Math.max(KCAL_FLOOR.female, plan.basis.tdee! + capped + 200));
    expect(targets.kcal).toBeGreaterThanOrEqual(KCAL_FLOOR.female);
  });

  it("the floor binds whatever yesterday was: no input may land under it", () => {
    const p = profile({ goal: "lose", pace: "push", height_cm: 150, weight_kg: 50, birth_year: 1966 });
    for (const yesterdayLeft of [null, -5000, 0, 1, 200, 5000]) {
      expect(explainTargets(p, TODAY, { activeKcal: null, yesterdayLeft }).targets.kcal).toBeGreaterThanOrEqual(KCAL_FLOOR.female);
    }
  });

  it("the plan's own basis does not move with a day's rollover", () => {
    const a = explainTargets(profile({ goal: "lose" }), TODAY);
    const b = explainTargets(profile({ goal: "lose" }), TODAY, { activeKcal: null, yesterdayLeft: 200 });
    expect(b.basis.appliedDeltaKcal).toBe(a.basis.appliedDeltaKcal);
    expect(b.basis.planKcal).toBe(a.targets.kcal);
  });
});
