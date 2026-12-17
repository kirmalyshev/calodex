// Per-user daily targets, the safety floor, the restriction vocabulary, and the verdict-visibility gate.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// WHY THIS FILE IS THE MOST SAFETY-CRITICAL ONE IN THE REPO
//
// `eait` bands calories by goal alone — 1800/2100/2400 flat — and its comment says a
// bodyweight-delta formula is "out of scope (it needs safe-rate-of-loss logic this photo-logger has
// no business inventing)". That is a correct call for a Telegram bot. It is not a viable call for
// an App Store product in the health & fitness category, where a personal number is the thing users
// arrive for. So eait computes one — and computing one is precisely what creates the failure mode
// that put eleven one-star reviews on the incumbent:
//
//   "Went through the onboarding and was then given a daily calorie goal of 569. In what world is
//    that enough for a grown woman?"                              — Cal AI, 1★, 2026-03-14, GB
//   "Told me to eat 900 calories a day…. There was a link to a Harvard source that stated going
//    under 1,200 cals a day for woman can be extremely dangerous"  — Cal AI, 1★, 2026-04-20, US
//
// (`marketing/research/2026-07-28-calai-app-store-review-brief.md` §3.4. That doc's
// standing instruction is explicit: do not attack unsafe targets until our own goal-setting has a
// documented floor. This file is that floor, and `explainTargets` is the "and says so" half.)
//
// Three guards, in order:
//   1. the deficit is capped at a share of TDEE, so the number scales with the person;
//   2. an absolute kcal floor by sex, which no computation may go under;
//   3. a target bodyweight below the healthy BMI band is refused outright, not merely warned about.
// ─────────────────────────────────────────────────────────────────────────────────────────────

import type {
  ActivityLevel, FoodTargets, MealVerdicts, Pace, Profile, Sex, Verdict,
} from "./types.ts";

// ── Safety constants ─────────────────────────────────────────────────────────────────────────

/**
 * The absolute daily floor, by sex. Nothing in this module may return below it, whatever the
 * arithmetic upstream produced.
 *
 * These are the widely-published minimums for unsupervised dieting (1200kcal for women, 1500 for
 * men) — the same 1200 figure the reviewer above cited Harvard for. They are a POLICY FLOOR, not a
 * clinical judgement about any individual: a supervised very-low-calorie diet is a real thing, and
 * this app is not supervision. `other` takes the higher one — the same call `KCAL_FLOOR_UNKNOWN`
 * makes for a sex that was never answered, because guessing low is the harmful way.
 */
export const KCAL_FLOOR: Record<Sex, number> = { female: 1200, male: 1500, other: 1500 };

/** Floor used when sex is unknown — the highest of the three, because guessing low is the harmful way. */
export const KCAL_FLOOR_UNKNOWN = 1500;

/**
 * The most a day's extra burn can add to that day's goal (#911). The add-back is what the person
 * burned BEYOND their usual days (the `activityDeltaKcal` the plan already counts), so it never
 * double-counts the activity level, and it is capped so one marathon cannot write a number the
 * rest of the week then has to live with. It only ever adds; the floor is applied after it.
 */
export const MAX_BURNED_ADDBACK_KCAL = 500;

/**
 * The most of yesterday's unspent plan that rolls into today's goal (#912). It only adds: a
 * yesterday over its plan rolls nothing and never takes calories off today, and a yesterday with no
 * logged meal rolls nothing either, because an empty day is a missed log and not a saved 1,400.
 */
export const MAX_ROLLOVER_KCAL = 200;

/** The largest share of maintenance we will subtract. 20% is the standard "moderate deficit" band. */
export const MAX_DEFICIT_SHARE = 0.2;
/** Surpluses are capped tighter: past this, the surplus is fat, not muscle. */
export const MAX_SURPLUS_SHARE = 0.15;

/**
 * Weekly rate of change per pace, in kg/week. `push` sits at the top of the sustainable band.
 *
 * Exported for `progress.ts`: the pace the plan was built on is a rung on THIS ladder, so the
 * classification "slower than / on / faster than the pace you chose" compares the observed
 * weekly rate against these three numbers — at the midpoints between rungs — and never against
 * a free-floating threshold a client invented.
 */
export const PACE_KG_PER_WEEK: Record<Pace, number> = { easy: 0.25, steady: 0.5, push: 0.75 };

/**
 * Energy in one kg of body mass. The classic 7700kcal/kg figure.
 *
 * Exported for `projection.ts`, which must divide by the SAME constant this file multiplies by —
 * a projection derived from a different figure would disagree with the pace it is projecting.
 */
export const KCAL_PER_KG = 7700;

/** Below this BMI we will not set a target weight. 18.5 is the WHO underweight threshold. */
export const MIN_TARGET_BMI = 18.5;

/**
 * The stepper's granularity, in kilograms. The target-weight question suggests a number and lets
 * the user nudge it; both the suggestion and the range land on this step.
 */
export const TARGET_STEP_KG = 0.5;

/** Under-16s are refused: growth-phase energy needs are not what these equations model. */
export const MIN_AGE = 16;
const MAX_AGE = 100;

/**
 * The bodyweight this product will accept, in kilograms.
 *
 * ONE range, applied on every path that can set `weight_kg` — the manual profile form and the
 * Apple Health import both. It lived only in the profile validator until the import existed, and a
 * second copy there would have been two numbers that must agree; the failure when they stop
 * agreeing is a weight the form refuses being written by a sync, and a calorie target computed
 * from it.
 */
export const MIN_WEIGHT_KG = 30;
export const MAX_WEIGHT_KG = 400;

/** True for a bodyweight this product is willing to compute a calorie target from. */
export function isAcceptableWeightKg(kg: number): boolean {
  return Number.isFinite(kg) && kg >= MIN_WEIGHT_KG && kg <= MAX_WEIGHT_KG;
}

const ACTIVITY_FACTOR: Record<ActivityLevel, number> = {
  none: 1.2,
  few: 1.375,
  some: 1.55,
  many: 1.725,
};

// ── Protein (unchanged from eait) ────────────────────────────────────────────────────────────

const PROTEIN_BASELINE_G = 100;
const PROTEIN_PER_KG = 1.6; // low end of the sports-nutrition consensus band
const PROTEIN_MIN_G = 80;
const PROTEIN_MAX_G = 180;
const SATFAT_CAP_LDL_G = 13; // AHA-style saturated-fat ceiling
const SODIUM_CAP_KIDNEYS_MG = 2000; // renal-diet sodium ceiling

/** Flat fallback bands — eait's original numbers, used when anthropometrics are unknown. */
const KCAL_BY_GOAL = { lose: 1800, maintain: 2100, gain: 2400 } as const;

// ── The computation ──────────────────────────────────────────────────────────────────────────

/**
 * Everything behind the number, so the app can show its work.
 *
 * This is not diagnostics. A user who is told "1,450kcal" and nothing else has been handed an
 * assertion; a user who is told "your maintenance is 2,100, we subtracted 20%, and we stopped at
 * your floor of 1,200" has been handed a reason. The second is the honest product and it is also
 * the defensible one — `floorApplied` is what the UI reads to explain itself.
 */
export interface TargetBasis {
  /** Mifflin-St Jeor basal rate, or null when anthropometrics were incomplete. */
  bmr: number | null;
  /** Maintenance = BMR × activity factor. Null when BMR is null (flat-band fallback in use). */
  tdee: number | null;
  /** What the chosen pace asked for, signed: negative cuts, positive adds. */
  requestedDeltaKcal: number;
  /** What the person's days add on top of resting — `tdee − bmr`, the activity's own share. Null
      when `bmr`/`tdee` are null (flat-band fallback): there is no maintenance to split it from. */
  activityDeltaKcal: number | null;
  /** What was actually applied after BOTH guards — the delta the final kcal target carries. */
  appliedDeltaKcal: number;
  /** True when `MAX_DEFICIT_SHARE`/`MAX_SURPLUS_SHARE` bit before the floor did. */
  shareCapApplied: boolean;
  /** The floor that was in force for this user. */
  floorKcal: number;
  /** True when the floor is the reason the number is what it is. The UI MUST surface this. */
  floorApplied: boolean;
  /** True when no BMR could be computed and the flat goal band was used instead. */
  usedFallbackBand: boolean;
  /** Today's kcal added for burning beyond the usual days (#911); 0 when off, no reading, or no BMR. */
  burnedAddKcal: number;
  /** Today's kcal rolled over from yesterday's unspent plan (#912); 0 when off or yesterday was not logged. */
  rolloverAddKcal: number;
  /** The plan's own number: the target with NO day's reading applied. `targets.kcal` is this plus
      `burnedAddKcal` and `rolloverAddKcal`, floored. Projection and the plan card read this, never the day's number. */
  planKcal: number;
}

/**
 * What one day adds to the plan: Apple Health's active energy for the day being asked about
 * (#911), and what was left of YESTERDAY's plan (#912). Each is null when there is nothing to read:
 * no Health row, or no meal logged yesterday.
 */
export interface DayReading {
  activeKcal: number | null;
  /** Yesterday's plan − what was eaten, signed; null when yesterday has no logged meal. */
  yesterdayLeft?: number | null;
}

export interface TargetOutcome {
  targets: FoodTargets;
  basis: TargetBasis;
}

/** Mifflin-St Jeor. Returns null unless every input it needs is present and in range. */
export function basalMetabolicRate(p: Profile, today = new Date()): number | null {
  return basalMetabolicRateAtAge(p, ageFrom(p.birth_year, today));
}

/**
 * The same equation with the age taken as given — for a client PREVIEWING the arithmetic, where
 * the age is the server's `ProfileResponse.age` and the clock in hand is a device's, not the
 * server's. `null` asks for the fallback the server itself would reach on an unanswered year.
 */
export function basalMetabolicRateAtAge(p: Profile, age: number | null): number | null {
  if (age === null || p.sex === null || !p.height_cm || !p.weight_kg) return null;
  if (p.height_cm < 100 || p.height_cm > 250) return null;
  if (p.weight_kg < 30 || p.weight_kg > 400) return null;
  const base = 10 * p.weight_kg + 6.25 * p.height_cm - 5 * age;
  // Mifflin-St Jeor publishes two constants. `other` is the mean of them (−78): the literature
  // has no third, and inventing one would be pretending to a precision the equation does not have.
  return Math.round(base + { male: 5, female: -161, other: -78 }[p.sex]);
}

/** Age in whole years, or null when the birth year is missing or out of the supported band. */
export function ageFrom(birthYear: number | null, today = new Date()): number | null {
  if (birthYear === null) return null;
  const age = today.getUTCFullYear() - birthYear;
  if (!Number.isInteger(age) || age < MIN_AGE || age > MAX_AGE) return null;
  return age;
}

/** Body Mass Index. Null when either input is missing. */
export function bmi(weightKg: number | null, heightCm: number | null): number | null {
  if (!weightKg || !heightCm) return null;
  const m = heightCm / 100;
  return Math.round((weightKg / (m * m)) * 10) / 10;
}

/**
 * Whether a target bodyweight may be accepted.
 *
 * REFUSED, not warned. A warning is a thing a user clicks past, and the users most likely to click
 * past it are the ones the check exists for. The caller shows `minHealthyKg` and asks again.
 */
export function checkTargetWeight(
  targetKg: number,
  heightCm: number | null,
): { ok: true } | { ok: false; reason: "below-healthy-bmi"; minHealthyKg: number } {
  const minHealthyKg = minHealthyWeightKg(heightCm);
  if (minHealthyKg === null) return { ok: true }; // nothing to check against; onboarding asks for height first
  if (targetKg < minHealthyKg) return { ok: false, reason: "below-healthy-bmi", minHealthyKg };
  return { ok: true };
}

/**
 * The lowest target weight this app will set for a height, in whole kg — `MIN_TARGET_BMI` applied.
 * Null when the height is unknown. `suggestedTargetKg` and `targetRange` read it through here, so
 * the suggestion and the refusal cannot disagree about where the floor sits.
 */
export function minHealthyWeightKg(heightCm: number | null): number | null {
  if (!heightCm) return null;
  const m = heightCm / 100;
  return Math.ceil(MIN_TARGET_BMI * m * m);
}

/**
 * The first target weight the walk suggests, on `TARGET_STEP_KG`.
 *
 * lose → 8% off the current weight; gain → 5% on it — both inside the bands the moments quote, both
 * rounded to the step. The suggestion never goes under `minHealthyWeightKg`: a number the refusal
 * would reject is not a suggestion, it is a trap the stepper would have walked the user into.
 * `maintain`, a weight we do not have, or a weight already at the floor produces none — there is
 * nothing to suggest toward.
 */
export function suggestedTargetKg(p: Profile): number | null {
  if (!p.weight_kg || (p.goal !== "lose" && p.goal !== "gain")) return null;
  const halfStep = (kg: number) => Math.round(kg / TARGET_STEP_KG) * TARGET_STEP_KG;
  if (p.goal === "gain") return halfStep(p.weight_kg * 1.05);
  const range = targetRange(p);
  if (range === null) return null;
  return Math.max(halfStep(p.weight_kg * 0.92), range.min);
}

/**
 * The range the target stepper may offer: `minHealthyKg … weight − 0.5` for lose,
 * `weight + 0.5 … weight × 1.3` for gain. Null for `maintain` — no stepper is drawn — and when
 * there is no current weight to bound it.
 */
export function targetRange(p: Profile): { min: number; max: number } | null {
  if (!p.weight_kg || (p.goal !== "lose" && p.goal !== "gain")) return null;
  if (p.goal === "gain") {
    return { min: p.weight_kg + TARGET_STEP_KG, max: Math.floor(p.weight_kg * 1.3 / TARGET_STEP_KG) * TARGET_STEP_KG };
  }
  const range = { min: minHealthyWeightKg(p.height_cm) ?? MIN_WEIGHT_KG, max: p.weight_kg - TARGET_STEP_KG };
  // Already at or under the floor: there is no lower weight this app will set, so no stepper —
  // `checkTargetWeight` and `belowHealthyCard` own that conversation.
  return range.min > range.max ? null : range;
}

/**
 * The user's daily targets, with the reasoning that produced them.
 *
 * Order of operations matters and is asserted by test: compute maintenance → ask the pace for a
 * delta → clamp the delta to a share of maintenance → apply → clamp the RESULT to the floor. Doing
 * the floor first and the share cap second would let a large share cap pull the number back under
 * the floor, which is the exact bug this whole file exists to prevent.
 */
export function explainTargets(profile: Profile, today = new Date(), day?: DayReading): TargetOutcome {
  return explainTargetsAtAge(profile, ageFrom(profile.birth_year, today), day);
}

/**
 * The same arithmetic with the age taken as given — for a client previewing an edit (a weigh-in's
 * live plan line), where `age` is the server's `ProfileResponse.age` rather than a figure the
 * device's own clock would produce. `null` reaches the same fallback the server would.
 */
export function explainTargetsAtAge(profile: Profile, age: number | null, day?: DayReading): TargetOutcome {
  const floorKcal = profile.sex ? KCAL_FLOOR[profile.sex] : KCAL_FLOOR_UNKNOWN;
  const bmrValue = basalMetabolicRateAtAge(profile, age);

  if (bmrValue === null) {
    // No usable anthropometrics — fall back to eait's flat bands. Still floored: the bands sit
    // above every floor today, but a band edited to 1,100 tomorrow must not become a shipped target.
    const band = KCAL_BY_GOAL[profile.goal ?? "maintain"];
    const planKcal = Math.max(floorKcal, band);
    const rolloverAddKcal = rolloverKcal(profile, day);
    const kcal = Math.max(floorKcal, band + rolloverAddKcal);
    return {
      targets: withCaps(macroTargets(kcal, proteinTarget(profile)), profile),
      basis: {
        bmr: null, tdee: null, activityDeltaKcal: null, requestedDeltaKcal: 0, appliedDeltaKcal: 0,
        shareCapApplied: false, floorKcal, floorApplied: kcal > band + rolloverAddKcal, usedFallbackBand: true,
        burnedAddKcal: 0, rolloverAddKcal, planKcal,
      },
    };
  }

  const tdee = Math.round(bmrValue * ACTIVITY_FACTOR[profile.activity ?? "none"]);
  const goal = profile.goal ?? "maintain";
  const pace = profile.pace ?? "steady";

  // What the pace asks for, before any safety is applied.
  const weeklyKg = goal === "maintain" ? 0 : PACE_KG_PER_WEEK[pace];
  const magnitude = Math.round((weeklyKg * KCAL_PER_KG) / 7);
  const requestedDeltaKcal = goal === "lose" ? -magnitude : goal === "gain" ? magnitude : 0;

  // Guard 1 — the share cap. Scales with the person, so a 55kg woman and a 110kg man are not
  // handed the same absolute deficit for the same requested rate.
  const limit = Math.round(tdee * (requestedDeltaKcal < 0 ? MAX_DEFICIT_SHARE : MAX_SURPLUS_SHARE));
  const cappedDeltaKcal = clampMagnitude(requestedDeltaKcal, limit);
  const shareCapApplied = cappedDeltaKcal !== requestedDeltaKcal;

  // The day's add-back (#911): what was burned beyond the days the plan already counts, capped,
  // and only when the person has it on. It joins the sum BEFORE the floor, never after it.
  const burnedAddKcal = profile.addback_burned && day?.activeKcal != null
    ? Math.min(MAX_BURNED_ADDBACK_KCAL, Math.max(0, Math.round(day.activeKcal - (tdee - bmrValue))))
    : 0;

  // Yesterday's unspent plan (#912), capped, only when the person has it on and yesterday was logged.
  const rolloverAddKcal = rolloverKcal(profile, day);

  // Guard 2 — the floor. Last, and unconditional: after the cap, after both add-backs.
  const planBeforeFloor = tdee + cappedDeltaKcal;
  const planKcal = Math.max(floorKcal, planBeforeFloor);
  const beforeFloor = planBeforeFloor + burnedAddKcal + rolloverAddKcal;
  const kcal = Math.max(floorKcal, beforeFloor);

  // The delta the FINAL target carries, on the same rounding the target uses: `kcal − tdee` is
  // `cappedDeltaKcal` exactly when the floor did not move the number, and the floor's own cut
  // when it did. Every reader — the projection, the plan card, the coach prompt — treats this as
  // the post-both-guards delta, so reporting the pre-floor one is a faster pace than the plan.
  // On the PLAN, not the day: a burn adds to today's goal and is not a faster pace.
  const appliedDeltaKcal = planKcal - tdee;

  return {
    targets: withCaps(macroTargets(kcal, proteinTarget(profile)), profile),
    basis: {
      bmr: bmrValue, tdee, activityDeltaKcal: tdee - bmrValue, requestedDeltaKcal, appliedDeltaKcal,
      shareCapApplied, floorKcal, floorApplied: kcal > beforeFloor, usedFallbackBand: false,
      burnedAddKcal, rolloverAddKcal, planKcal,
    },
  };
}

/** What rolls over from yesterday: its unspent plan, capped, never negative; 0 when off or unlogged. */
function rolloverKcal(profile: Profile, day: DayReading | undefined): number {
  const left = day?.yesterdayLeft;
  return profile.addback_rollover && left != null ? Math.min(MAX_ROLLOVER_KCAL, Math.max(0, Math.round(left))) : 0;
}

/**
 * The macro cards the plan draws (decision 3): fat takes 30 % of the kcal, at 9kcal a gram; carbs
 * take what protein and fat leave, at 4. Computed HERE and nowhere else — a second split anywhere
 * would be two numbers that eventually disagree on one card. The remainder clamps at zero: a
 * protein target at its cap beside a floored kcal may exhaust the budget, and a negative gram is a
 * nonsense answer, not a hard diet.
 */
function macroTargets(kcal: number, protein_g: number): FoodTargets {
  const fat_g = Math.max(0, Math.round((kcal * 0.3) / 9));
  const carbs_g = Math.max(0, Math.round((kcal - 4 * protein_g - 9 * fat_g) / 4));
  return { kcal, protein_g, fat_g, carbs_g };
}

/** The targets alone, for callers that do not render the reasoning (the analyzer prompt, verdicts). */
export function targetsFor(profile: Profile, today = new Date()): FoodTargets {
  return explainTargets(profile, today).targets;
}

/** Clamp a signed value to ±limit without changing its sign. */
function clampMagnitude(value: number, limit: number): number {
  return Math.sign(value) * Math.min(Math.abs(value), Math.abs(limit));
}

/**
 * Protein target. Unchanged from eait: 1.6g/kg, anchored to the GOAL weight when cutting (a
 * deficit risks lean mass, so protein tracks where the user is heading), clamped so an extreme
 * bodyweight cannot produce an absurd number.
 */
function proteinTarget(p: Profile): number {
  const anchor = p.goal === "lose" && p.target_weight_kg ? p.target_weight_kg : p.weight_kg;
  if (!anchor) return PROTEIN_BASELINE_G;
  return Math.min(PROTEIN_MAX_G, Math.max(PROTEIN_MIN_G, Math.round(anchor * PROTEIN_PER_KG)));
}

/**
 * Attach the restriction caps. Typed lookup, not a bare string literal: a typo here would silently
 * drop a cap the user asked for — the same class of failure `visibleVerdicts` guards on the verdict
 * side. Built by conditional spread because `exactOptionalPropertyTypes` is on and an explicitly
 * `undefined` cap is not the same thing as an absent one to `verdictsFromTargets`.
 */
function withCaps(base: FoodTargets, profile: Profile): FoodTargets {
  const declared = (tag: RestrictionTag) => profile.restrictions.includes(tag);
  return {
    ...base,
    ...(declared("ldl") ? { satfat_g: SATFAT_CAP_LDL_G } : {}),
    ...(declared("kidneys") ? { sodium_mg: SODIUM_CAP_KIDNEYS_MG } : {}),
  };
}

/** Signed kilograms from current to target: positive = still to lose. Null when either is unknown. */
export function weightRemainingKg(p: Profile): number | null {
  if (!p.weight_kg || !p.target_weight_kg) return null;
  return Math.round((p.weight_kg - p.target_weight_kg) * 10) / 10;
}

// ── Restrictions ─────────────────────────────────────────────────────────────────────────────

/**
 * The complete restriction vocabulary. Anything outside it is meaningless to `targetsFor` and to
 * the analyzer prompt, so `patchProfile` stores only tags from this exact list.
 *
 * Ordered so stored tags are stable regardless of input order: `patchProfile` walks this list
 * rather than the request, and onboarding offers the options in it.
 *
 * TWO SUBSETS, ONE COLUMN (onboarding v2): the medical declarations carry the caps and verdicts
 * (`kidneys` → sodium, `ldl` → sat fat, `lowsugar` → prompts only), and the diet tags name what
 * the user follows. A PATCH writes `diet`/`medical` and the server replaces each subset inside
 * this array — no client ever composes it.
 */
export const MEDICAL_TAGS = ["kidneys", "ldl", "lowsugar"] as const;
export type MedicalTag = (typeof MEDICAL_TAGS)[number];

/** Diets that EXCLUDE things — the analyzer reads these to resolve an ambiguous plate the
 * declared way. `wholefood`/`mediterranean`/`flexitarian` are preferences: the coach prompt
 * reads them, the analyzer does not (the reader table, DIRECTION §"Every answer has a reader"). */
export const EXCLUDING_DIET_TAGS = ["pescatarian", "vegetarian", "vegan"] as const;
export type ExcludingDietTag = (typeof EXCLUDING_DIET_TAGS)[number];
export const DIET_TAGS = [
  "wholefood", "mediterranean", "flexitarian", "pescatarian", "vegetarian", "vegan",
] as const;
export type DietTag = (typeof DIET_TAGS)[number];

/** The diet question's seven answers: `balanced` stores no tag (the default, readers see it). */
export const DIETS = ["balanced", ...DIET_TAGS] as const;
export type Diet = (typeof DIETS)[number];

export const RESTRICTION_TAGS = [...MEDICAL_TAGS, ...DIET_TAGS] as const;
export type RestrictionTag = (typeof RESTRICTION_TAGS)[number];

export function isRestrictionTag(v: string): v is RestrictionTag {
  return (RESTRICTION_TAGS as readonly string[]).includes(v);
}
export function isMedicalTag(v: string): v is MedicalTag {
  return (MEDICAL_TAGS as readonly string[]).includes(v);
}
export function isDietTag(v: string): v is DietTag {
  return (DIET_TAGS as readonly string[]).includes(v);
}

/** The diet a restrictions array names — "balanced" when it carries no diet tag. At most one is
 * stored; a legacy row holding two resolves in VOCABULARY order, deterministically. */
export function dietOf(restrictions: readonly string[]): Diet {
  return DIET_TAGS.find((t) => restrictions.includes(t)) ?? "balanced";
}

/** The medical tags a restrictions array carries, in vocabulary order. */
export function medicalOf(restrictions: readonly string[]): MedicalTag[] {
  return MEDICAL_TAGS.filter((t) => restrictions.includes(t));
}

/** Whether a diet excludes the ambiguous-plate answer space (analyzer reads only these). */
export function isExcludingDiet(d: Diet): d is ExcludingDietTag {
  return (EXCLUDING_DIET_TAGS as readonly string[]).includes(d);
}

// ── Verdicts ─────────────────────────────────────────────────────────────────────────────────

/**
 * Which restriction tag unlocks which verdict dimension. `weight` is absent on purpose: it applies
 * to every user and is never gated. `lowsugar`/`vegan` are absent because they carry no verdict
 * dimension — declaring them must never open a medical one.
 */
const GATING_TAG = { ldl: "ldl", kidneys: "kidneys" } as const satisfies Record<
  Exclude<keyof MealVerdicts, "weight">,
  RestrictionTag
>;

/**
 * Drop verdicts for dimensions the user did not declare.
 *
 * The prompt already instructs the model not to judge undeclared dimensions, but an instruction is
 * a request, not a guarantee — in eait's live database, users who declared only `lowsugar`, and
 * users who declared nothing at all, both had meals carrying `ldl` and `kidneys` verdicts. Someone
 * who never ticked "cholesterol" should not be shown a cholesterol judgement on their food.
 *
 * Applied at every analyzer exit, so an undeclared verdict is never persisted. A stored row is
 * history instead: `visibleStoredVerdicts` reads it back as written, apart from legacy red
 * calories, because the restriction the pill was judged against was the one declared THEN.
 *
 * A legacy red calories verdict reads `warn` here as well: rows written before #4530 still exist,
 * and the product rule is that calories never carry the red rung wherever they are shown.
 */
export function visibleVerdicts(
  verdicts: MealVerdicts,
  restrictions: readonly string[],
): MealVerdicts {
  const out: MealVerdicts = {};
  if (verdicts.weight !== undefined) out.weight = verdicts.weight === "bad" ? "warn" : verdicts.weight;
  for (const dimension of Object.keys(GATING_TAG) as (keyof typeof GATING_TAG)[]) {
    const v = verdicts[dimension];
    if (v !== undefined && restrictions.includes(GATING_TAG[dimension])) out[dimension] = v;
  }
  return out;
}

/**
 * The verdicts a stored meal reads back with. Calories written red before #4530 still normalize to
 * `warn`; the medical pills stay exactly as stored because they were computed against the
 * restrictions declared WHEN THE MEAL WAS LOGGED. Unticking one today must not rewrite that history.
 * New writes are still gated through `visibleVerdicts` before they reach the store.
 */
export function visibleStoredVerdicts(verdicts: MealVerdicts): MealVerdicts {
  return verdicts.weight === "bad" ? { ...verdicts, weight: "warn" } : { ...verdicts };
}

/**
 * Share of a day's allowance above which one meal is `warn`, and above which a declared medical
 * cap is `bad`.
 *
 * A POLICY CHOICE, not a measurement. The reasoning is arithmetic rather than clinical: roughly
 * three meals make a day, so a meal at a third of the allowance is on plan, and one carrying more
 * than half the day's budget is not — whatever the remaining meals look like. The weight dimension
 * stops at `warn` even past the half: the meal is already counted, and a red calories verdict only
 * punishes the person for having logged it (#4530). Saturated fat and sodium keep the `bad` rung
 * for the users who declared those restrictions.
 *
 * EXPORTED because the landing page's hero card hand-writes a sample meal and the three verdicts
 * beside it, and a typed verdict that disagrees with the numbers next to it is exactly what
 * `verdictsFromTargets` exists to prevent everywhere else. Its test reconciles the two against
 * these, so the marketing page cannot show a judgement the engine would not produce.
 */
export const WARN_SHARE = 1 / 3;
export const BAD_SHARE = 1 / 2;

function shareVerdict(value: number, dailyAllowance: number): Verdict {
  const share = value / dailyAllowance;
  if (share > BAD_SHARE) return "bad";
  if (share > WARN_SHARE) return "warn";
  return "good";
}

function weightShareVerdict(value: number, dailyAllowance: number): Verdict {
  return value / dailyAllowance > WARN_SHARE ? "warn" : "good";
}

/**
 * Derive verdicts from the user's caps instead of asking the model to judge.
 *
 * Verdicts used to be authored by the model, from the model's own macros. The moment any downstream
 * step revises a number — including the user editing it by hand, which this app makes a headline
 * feature — the verdict beside it describes numbers that no longer exist. A reassuring
 * `ldl: "good"` printed over a damning figure is worse than either alone, and it lands on a card
 * belonging to someone who declared a medical restriction and may act on it.
 *
 * Computing verdicts from the caps makes them deterministic, auditable, and correct by construction
 * after ANY edit. Only declared dimensions can be produced: a cap is absent from `targets` exactly
 * when its restriction was not declared.
 */
export function verdictsFromTargets(
  meal: { kcal: number; satfat_g: number; sodium_mg: number },
  targets: FoodTargets,
): MealVerdicts {
  const out: MealVerdicts = { weight: weightShareVerdict(meal.kcal, targets.kcal) };
  if (targets.satfat_g !== undefined) out.ldl = shareVerdict(meal.satfat_g, targets.satfat_g);
  if (targets.sodium_mg !== undefined) out.kidneys = shareVerdict(meal.sodium_mg, targets.sodium_mg);
  return out;
}
