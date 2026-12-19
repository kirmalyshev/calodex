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
export function prepareAnalysis(analysis: AnalyzedMeal): {
  analysis: AnalyzedMeal;
  question: { text: string; options: string[] } | null;
} {
  const { scale: _scale, labelRead: _labelRead, question, ...rest } = analysis;
  // A mark the item's own numbers cannot support is not stored either — `isCookingFat` argues why.
  const meal = {
    ...rest,
    // `high` means identification and portion are both plain; an open question says one of them
    // is not. The prompt is only a request — this is the same cap, enforced where the meal is made.
    confidence: question && rest.confidence === "high" ? "medium" : rest.confidence,
    items: rest.items.map((raw) => {
      const it = reconcileKcal(raw);
      if (it.role !== "cooking-fat" || isCookingFat(it)) return it;
      const { role: _role, ...stripped } = it;
      return stripped;
    }),
  };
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
  const tolerance = Math.max(TOLERANCE_SHARE * sums.kcal, TOLERANCE_FLOOR_KCAL);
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

