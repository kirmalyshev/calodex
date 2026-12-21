// The meal edit's arithmetic (#188) — what the web's "Edit ingredient" panel and the phone's
// own send to `PATCH /v1/meals/:id`, and the deep links that open those panels.
//
// TWO RULES IT CARRIES:
//
//  1. AN ITEM'S OWN DENSITY WINS. `kcal_per_100g` is what a substitution rescales by, said in
//     MealItem's own comment; an item without one falls back to plain proportion — the same
//     rule `firstMealEdit` applies to a whole plate, so a grams edit and a portion agree where
//     they meet.
//  2. THE CLIENT NAMES ONE ITEM, NEVER THE PLATE OR ITS TOTALS. `editMeal` applies it to the stored
//     plate and derives the meal's kcal and macros — totals the client computed would be a second
//     copy of that rule. Verdicts are recomputed server-side off the user's caps after every write
//     either way, so nothing a client sends can paint over them.

import type { EditMealRequest } from "./contract.ts";
import type { MealAnalysis, MealItem } from "./types.ts";

const tenth = (n: number): number => Math.round(n * 10) / 10;
const whole = (n: number): number => Math.round(n);

/**
 * One item at a new amount: the grams the editor typed, its kcal off the stored density (the
 * proportion only when there is none), and the macros scaled in step. `name_en` and `role`
 * survive untouched — they are the repertoire's keys, not display.
 */
export function scaledItem(item: MealItem, grams: number): MealItem {
  const f = item.grams > 0 ? grams / item.grams : 0;
  const macro = (v: number | undefined): number | undefined =>
    v === undefined ? undefined : tenth(v * f);
  return {
    ...item,
    grams,
    kcal: item.kcal_per_100g !== undefined ? whole(item.kcal_per_100g * grams / 100)
      : item.kcal !== undefined ? whole(item.kcal * f) : undefined,
    protein_g: macro(item.protein_g),
    carbs_g: macro(item.carbs_g),
    fat_g: macro(item.fat_g),
  };
}

/**
 * The `PATCH /v1/meals/:id` body for one ingredient at new grams, or gone (`null`) — or NULL when
 * nothing moved, so a Done pressed unchanged writes nothing (#49's rule). It names the item instead
 * of sending the plate: the plate may have changed since this screen read it.
 */
export function itemEditRequest(meal: Pick<MealAnalysis, "items">, index: number, grams: number | null): EditMealRequest | null {
  const item = meal.items[index];
  if (item === undefined || item.grams === grams) return null;
  return { item: { index, name: item.name, ...(grams === null ? { remove: true } : { grams }) } };
}

/**
 * Where the item an edit names sits on the plate as it is NOW: at its index, or, when the plate was
 * reordered, wherever its name sits exactly once. -1 when it is gone.
 */
export function itemIndex(items: readonly MealItem[], at: { index: number; name: string }): number {
  if (items[at.index]?.name === at.name) return at.index;
  const found = items.flatMap((i, n) => (i.name === at.name ? [n] : []));
  return found.length === 1 ? found[0]! : -1;
}

/**
 * The ingredient editor's live figures (`meal-ingredient`'s "540 → 605"): the item's own kcal at
 * the new grams, and the meal's total moved by that delta — the meal's kcal is its items' sum
 * (the one doctrine `prepareAnalysis` writes), so the item's own move is the meal's move. A
 * preview moves a number, never a verdict: the write recomputes those. `null` when the item
 * carries no kcal — a guessed figure is worse than none, and the saved answer is the server's
 * either way.
 */
export function previewKcal(
  meal: { kcal: number; items: readonly MealItem[] },
  index: number,
  grams: number,
): { item: number; meal: number } | null {
  const target = meal.items[index];
  if (target === undefined) return null;
  const next = scaledItem(target, grams);
  if (target.kcal === undefined || next.kcal === undefined) return null;
  return { item: next.kcal, meal: meal.kcal + (next.kcal - target.kcal) };
}

/**
 * The `#/meal/<id>` deep links' query (#188): `fix` opens the fix sheet, `item=<n>` the
 * ingredient's editor. `item` accepts digits only — `parseInt("1abc")` must not open a row.
 */
export function mealEditParams(query: string): { fix: boolean; item: number | null } {
  const p = new URLSearchParams(query);
  const raw = p.get("item");
  return { fix: p.has("fix"), item: raw !== null && /^\d+$/.test(raw) ? Number(raw) : null };
}
