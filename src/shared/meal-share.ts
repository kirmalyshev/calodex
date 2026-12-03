// One-line text summary for sharing a meal (ieat-app#3875):
//   "Salmon, rice, greens — 540kcal · P 34 · F 23 · C 48 · https://calodex.app/r/K7M2QD"
//
// Carries dish name, kcal, the three macros and the sharer's own referral link ONLY — never
// verdicts, health score or goal, which describe the eater rather than the dish.

import { fill, kcalNumbers, wholeNumbers } from "./lang.ts";
import { mealCopyFor } from "./app/meal-copy.ts";
import type { Lang } from "./types.ts";

export interface MealShareInput {
  /** Dish name (e.g. `mealNames(meal.items) || untitled`). Blank omits the leading dish + em-dash. */
  name: string;
  kcal: number;
  protein_g: number;
  fat_g: number;
  carbs_g: number;
  /** The sharer's own referral link (`ReferralView.link`). Empty/blank/undefined omits the link tail. */
  link?: string | undefined;
  /** The already-localized portions basis the figures are shown under (#3877); omitted for the logged plate. */
  basis?: string | undefined;
}

export function formatMealShareText(meal: MealShareInput, lang: Lang): string {
  const mc = mealCopyFor(lang);
  const kn = kcalNumbers(lang);
  const n = wholeNumbers(lang);
  const basis = meal.basis?.trim() ?? "";
  const stats = fill(basis.length > 0 ? mc.shareLineBasis : mc.shareLine, {
    kcal: kn(meal.kcal),
    basis,
    p: n(meal.protein_g),
    f: n(meal.fat_g),
    c: n(meal.carbs_g),
  });
  const dish = meal.name.trim();
  const body = dish.length > 0 ? `${dish} — ${stats}` : stats;
  const url = meal.link?.trim() ?? "";
  return url.length > 0 ? `${body} · ${url}` : body;
}
