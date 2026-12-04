// The portions switch's DISPLAY arithmetic (ieat-app#3877). The stored meal is always the one
// portion the diary logged — the server alone scales it on a write. Whole-recipe and per-100g are
// views of that stored portion, derived here once so the web and the phone cannot disagree.

import { countText, fill, wholeNumbers, type Lang } from "./lang.ts";
import { mealCopyFor } from "./app/meal-copy.ts";
import type { MealItem, MealRecord } from "./types.ts";

export type MealPortionBasis = "whole" | "portion" | "per100g";

type PortionMeal = Pick<MealRecord, "items" | "portions">;

/** How many portions the recipe makes. Absent metadata is the default one plate. */
export const mealPortionCount = (meal: Pick<MealRecord, "portions">): number =>
  meal.portions?.count ?? 1;

/**
 * One item's kcal as the share card draws it: the stored figure, else grams × density. The card and
 * the phone's preview cache key (calodex_app follow-up to #4092) will read this, so they cannot derive it two ways.
 */
export const itemCardKcal = (item: Pick<MealItem, "grams" | "kcal" | "kcal_per_100g">): number | undefined =>
  item.kcal ?? (item.kcal_per_100g !== undefined ? (item.grams * item.kcal_per_100g) / 100 : undefined);

/**
 * The grams of ONE stored portion, or null when the meal does not honestly have them. `typed`
 * grams are a storage unit for numbers the user typed (#2088), never a weight; zero is no weight.
 */
export function mealPortionGrams(meal: Pick<MealRecord, "items">): number | null {
  if (meal.items.length === 0 || meal.items.some((it: MealItem) => it.typed === true)) return null;
  const grams = meal.items.reduce((sum, it) => sum + it.grams, 0);
  return grams > 0 ? grams : null;
}

/** The switch's options in the board's order; per-100g is absent rather than invented. */
export function mealPortionBases(meal: PortionMeal): MealPortionBasis[] {
  return mealPortionGrams(meal) === null ? ["whole", "portion"] : ["whole", "portion", "per100g"];
}

/** The multiplier from the stored one portion to `basis`. */
export function mealPortionFactor(meal: PortionMeal, basis: MealPortionBasis): number {
  if (basis === "whole") return mealPortionCount(meal);
  if (basis === "per100g") {
    const grams = mealPortionGrams(meal);
    return grams === null ? 1 : 100 / grams;
  }
  return 1;
}

/** One nutrient figure under `basis`. Rounding stays a rendering concern of the caller. */
export const mealPortionAmount = (meal: PortionMeal, value: number, basis: MealPortionBasis): number =>
  value * mealPortionFactor(meal, basis);

/** The localized words for one portioned meal's display basis, shared by the sheet, text and card. */
export function mealPortionBasisText(meal: PortionMeal, basis: MealPortionBasis, lang: Lang): string {
  const mc = mealCopyFor(lang);
  const count = mealPortionCount(meal);
  if (basis === "whole") return fill(mc.portionsBasisWhole, { count: countText(lang)(mc.portionsCount, count) });
  if (basis === "per100g") return mc.portionsBasisPer100;
  return fill(mc.portionsBasisOne, { n: wholeNumbers(lang)(count) });
}
