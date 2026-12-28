// What a model answered, turned into something the engine may store.
//
// One responsibility, and every analyzer output passes through it: the photo path and both text
// paths. What comes out is an `AnalyzedMeal` with no prompt-side fields left on it, and totals that
// describe the items under them.

import type { AnalyzedMeal } from "../llm/port.ts";

/** The four totals that have a per-item counterpart. satfat, fibre, sugar and sodium do not. */
const SUMMED = ["kcal", "protein_g", "carbs_g", "fat_g"] as const;

/**
 * How much of an item's energy must come from fat before a `cooking-fat` mark on it can be true.
 * Oils, ghee and lard are ~100% fat-kcal, butter and margarine ~99%; the fatty FOODS a mark could
 * be wrongly hung on — eggs ~60%, salmon ~55%, nuts, avocado, cheese ~70-80% — all sit below.
 */
const FAT_KCAL_SHARE = 0.85;

/**
 * Whether a `cooking-fat` mark on this item is one the item could really carry.
 *
 * The mark means "the fat this meal was cooked in, listed as its own row" — the ONE inferred row
 * `buildRepertoire` keeps out of the foods-this-person-eats prior. But to the schema `role` is a
 * single-value enum, and a model can fill a field rather than decide it: qwen3-vl marked EVERY
 * item on all nine production reads it was audited on (#317), and a plate whose every row is
 * marked feeds an empty repertoire to the next call. So the mark fails CLOSED — it survives only
 * where the item's own numbers say the thing is essentially pure fat, and a mark those numbers
 * contradict, or cannot confirm because the shared type keeps them optional, goes rather than
 * being believed.
 */
export function isCookingFat(item: { role?: string | undefined; kcal?: number | undefined; fat_g?: number | undefined }): boolean {
  if (item.role !== "cooking-fat") return false;
  if (typeof item.kcal !== "number" || typeof item.fat_g !== "number" || item.kcal <= 0) return false;
  return item.fat_g * 9 >= item.kcal * FAT_KCAL_SHARE;
}

/**
 * How far a total may sit from the sum of its items before the card says the model disagreed with
 * its own working. The items are the totals either way; this decides only the confidence.
 *
 * A percentage alone flags an olive against a rounding difference; a flat number alone lets a
 * 900kcal plate drift by a fifth. The floor is what stops a 40kcal snack being downgraded over
 * 6kcal nobody got wrong.
 */
const TOLERANCE_SHARE = 0.15;
const TOLERANCE_FLOOR_KCAL = 30;

export function kcalTolerance(sum: number): number {
  return Math.max(TOLERANCE_SHARE * sum, TOLERANCE_FLOOR_KCAL);
}

/**
 * An ungrounded item whose kcal sits this far from its own macros (4/4/9) is rescaled to them.
 * Alcohol and fibre make the two legitimately differ a little, hence the share and the floor.
 */
const MACRO_KCAL_SHARE = 0.25;
const MACRO_KCAL_FLOOR = 20;

function reconcileKcal<T extends { ref?: string | undefined; kcal?: number | undefined; protein_g?: number | undefined; carbs_g?: number | undefined; fat_g?: number | undefined }>(it: T): T {
  const { kcal, protein_g: p, carbs_g: c, fat_g: f } = it;
  if (it.ref || typeof kcal !== "number" || typeof p !== "number" || typeof c !== "number" || typeof f !== "number") return it;
  const fromMacros = Math.round(4 * p + 4 * c + 9 * f);
  if (fromMacros <= 0) return it;
  return Math.abs(kcal - fromMacros) > Math.max(MACRO_KCAL_SHARE * Math.max(kcal, fromMacros), MACRO_KCAL_FLOOR) ? { ...it, kcal: fromMacros } : it;
}

/** One step down, and no further. `low` is already the loudest thing the card can say. */
const DOWNGRADE: Record<string, string> = { high: "medium", medium: "low", low: "low" };

const round1 = (n: number): number => Math.round(n * 10) / 10;

/** The meal-level micros a portion scaling moves with the portion. */
const MEAL_MICROS = ["satfat_g", "fiber_g", "sugar_g", "sodium_mg"] as const;

/**
 * Floor on a user-stated meal total in kcal (calodex_app#4663). No user states a meal total of
 * 0.01 or 1 kcal — tiny positive values are constrained-decoding leakage on `statedTotalKcal` and
 * would otherwise scale every item down to 0 g / 0 kcal while leaving the meal header untouched.
 */
const MIN_STATED_TOTAL_KCAL = 10;

/**
 * Repair computable items whose model-written `kcal` is 0 despite positive `grams` and
 * `kcal_per_100g` (calodex_app#4663).
 *
 * When a model reports positive grams and energy density (`kcal_per_100g > 0`) on an item but
 * leaves `kcal` (and macros) at 0, the item's calories are computable as
 * `Math.round(grams × kcal_per_100g / 100)` — the same formula `lean.ts`'s `widen` uses.
 * Ungrounded items carry no per-100 g macro densities, so when EVERY item carried zero macros
 * while the meal-level macros are positive, the meal's protein/carbs/fat pool is split across
 * items proportionally by their derived kcal (matching `widen`). When sibling items already carry
 * their own macros, only the missing item's kcal is derived and its ungrounded macros stay 0.
 */
function deriveZeroKcalItems<T extends {
  isFood: boolean;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  items: Array<{
    grams: number;
    kcal?: number | undefined;
    protein_g?: number | undefined;
    carbs_g?: number | undefined;
    fat_g?: number | undefined;
    kcal_per_100g?: number | undefined;
  }>;
}>(meal: T): T {
  if (!meal.isFood || meal.items.length === 0) return meal;
  let changed = false;
  const derived = meal.items.map((it) => {
    if (
      !(it.grams > 0)
      || typeof it.kcal !== "number"
      || it.kcal > 0
      || typeof it.kcal_per_100g !== "number"
      || !(it.kcal_per_100g > 0)
    ) {
      return it;
    }
    const kcal = Math.round((it.grams * it.kcal_per_100g) / 100);
    if (kcal <= 0) return it;
    changed = true;
    return { ...it, kcal };
  });
  if (!changed) return meal;

  const allMacrosZero = derived.every(
    (it) => (it.protein_g ?? 0) <= 0 && (it.carbs_g ?? 0) <= 0 && (it.fat_g ?? 0) <= 0,
  );
  const hasMealMacros = meal.protein_g > 0 || meal.carbs_g > 0 || meal.fat_g > 0;
  if (!allMacrosZero || !hasMealMacros) return { ...meal, items: derived };

  const totalKcal = derived.reduce((s, it) => s + (typeof it.kcal === "number" ? it.kcal : 0), 0);
  if (totalKcal <= 0) return { ...meal, items: derived };
  const share = (pool: number, k: number) => round1((pool * k) / totalKcal);
  return {
    ...meal,
    items: derived.map((it) => {
      const k = typeof it.kcal === "number" ? it.kcal : 0;
      return {
        ...it,
        protein_g: share(meal.protein_g, k),
        carbs_g: share(meal.carbs_g, k),
        fat_g: share(meal.fat_g, k),
      };
    }),
  };
}

/**
 * The stated-total enforcement (calodex_app#4629). A correction the user states a total in —
 * exact, or a maximum like "300 kcal at most" — carries the number in `statedTotalKcal`, because
 * proportional rescaling over four macros x N rows is arithmetic a model cannot be trusted to do
 * in its head: it wrote rows summing to 432 under notes swearing the 300 cap was applied. The rows
 * ARE the portion — "half portion" is fewer grams, not a lower density — so grams, the four macros
 * and the meal-level micros all scale by one factor, and `kcal_per_100g` alone stays: scaling
 * grams and kcal together cannot move a density.
 *
 * DOWN only, never up. A ceiling the honest rows already satisfy is met, and an exact total above
 * them is not a serving instruction: scaling up would invent food nobody ate. An item missing its
 * kcal is no working to scale by, and the meal passes through unscaled — the reconciliation below
 * already refuses to read a missing number as zero.
 */
function scaleToStatedTotal<T extends {
  isFood: boolean;
  items: Array<{ grams: number; kcal?: number | undefined; protein_g?: number | undefined; carbs_g?: number | undefined; fat_g?: number | undefined }>;
}>(meal: T, stated: number | null | undefined): T {
  if (!meal.isFood || meal.items.length === 0 || typeof stated !== "number" || !(stated >= MIN_STATED_TOTAL_KCAL)) return meal;
  let sum = 0;
  for (const it of meal.items) {
    if (typeof it.kcal !== "number") return meal;
    sum += it.kcal;
  }
  if (!(sum > stated) || sum <= 0) return meal;
  const f = stated / sum;
  const num = (v: number | undefined, round: (n: number) => number): number | undefined =>
    typeof v === "number" ? round(v * f) : undefined;
  const scaledItems = meal.items.map((it) => ({
    ...it,
    grams: it.grams > 0 ? Math.max(0.1, round1(it.grams * f)) : 0,
    kcal: num(it.kcal, Math.round),
    protein_g: num(it.protein_g, round1),
    carbs_g: num(it.carbs_g, round1),
    fat_g: num(it.fat_g, round1),
  }));
  // Never let rounding collapse a positive plate down to zero-kcal items.
  if (scaledItems.reduce((s, it) => s + (it.kcal ?? 0), 0) <= 0) return meal;
  return {
    ...meal,
    items: scaledItems,
    ...Object.fromEntries(
      MEAL_MICROS.map((k) => [k, num((meal as Record<string, unknown>)[k] as number | undefined, round1)]),
    ),
  };
}

/**
 * Reconcile an analysis with itself, and take the prompt-side fields off it.
 *
 * THE ITEMS ARE THE WORKING THE MODEL SHOWED. When a total disagrees loudly with them, one of the
 * two is wrong and it is not the list — the rows are what the user reads, what the editor rescales,
 * and what a substitution recomputes from. A card whose rows add up to 700 under a header saying
 * 1100 is the same defect the correction loop exists for, arriving before the user can even see it.
 * The items are the working, so the card's header is their sum. A row edit and the header can
 * therefore never disagree, because there is only ever one number and the rows are it.
 *
 * `scale` and `question` come off here because they belong to the estimate rather than to the meal.
 * `question` is handed back to the caller instead of dropped — that is what Task 3 reads.
 */
export function prepareAnalysis(
  analysis: AnalyzedMeal,
  opts?: { /** Whether `statedTotalKcal` may scale items down. Corrections only — false on fresh meals/photos. */ allowStatedTotal?: boolean },
): {
  analysis: AnalyzedMeal;
  question: { text: string; options: string[] } | null;
} {
  const { scale: _scale, labelRead: _labelRead, statedTotalKcal, question, ...rest } = analysis;
  // A mark the item's own numbers cannot support is not stored either — `isCookingFat` argues why.
  const reconciledItems = rest.items.map((raw) => {
    const it = reconcileKcal(raw);
    if (it.role !== "cooking-fat" || isCookingFat(it)) return it;
    const { role: _role, ...stripped } = it;
    return stripped;
  });
  const normalised = deriveZeroKcalItems({
    ...rest,
    // `high` means identification and portion are both plain; an open question says one of them
    // is not. The prompt is only a request — this is the same cap, enforced where the meal is made.
    confidence: question && rest.confidence === "high" ? "medium" : rest.confidence,
    items: reconciledItems,
  });
  const meal = scaleToStatedTotal(
    normalised,
    opts?.allowStatedTotal === false ? null : statedTotalKcal,
  );
  const out = { analysis: meal, question: question ?? null };

  // Nothing to reconcile against. A model that returned totals and no items has failed to itemise,
  // not seen an empty plate, so believing a sum over zero rows would throw the whole meal away.
  if (!meal.isFood || meal.items.length === 0) return out;

  // A MISSING PER-ITEM NUMBER IS NOT A ZERO. The shared `MealItem` keeps all four optional, an edit
  // may store an item carrying only a name and its grams, and `--demo`'s own correction maps over
  // the stored items and hands back whatever they had. Counting one of those as zero reconciles the
  // plate downwards to a number nobody estimated — silently, and always in the direction of
  // under-counting. There is no working to believe, so nothing is reconciled.
  const sums = { kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0 };
  for (const it of meal.items) {
    for (const k of SUMMED) {
      const v = it[k];
      if (typeof v !== "number") return out;
      sums[k] += v;
    }
  }
  // Every row present and every row zero says nothing either — and it is the loudest version of the
  // same failure, because the tolerance collapses to the floor and the plate's calories are deleted.
  if (sums.kcal <= 0) return out;

  // The totals are the sums, whatever the model wrote over them. The tolerance decides one thing
  // only: whether the gap between the two is worth saying out loud on the card.
  const tolerance = kcalTolerance(sums.kcal);
  const disagreed = Math.abs(meal.kcal - sums.kcal) > tolerance;

  return {
    ...out,
    analysis: {
      ...meal, ...sums,
      // It was wrong about the one thing it could have checked itself.
      confidence: disagreed ? DOWNGRADE[meal.confidence] ?? meal.confidence : meal.confidence,
    },
  };
}

