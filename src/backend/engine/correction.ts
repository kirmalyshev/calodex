import type { MealAnalysis, MealItem } from "@eait/shared";
import { degenerateEstimate, itemNameMatch, type AnalyzedMeal, type CorrectedMeal, type CorrectionItem } from "../llm/port.ts";
import { prepareAnalysis } from "./analysis.ts";

type Plate = Pick<MealAnalysis, "items" | "kcal" | "satfat_g" | "fiber_g" | "sugar_g" | "sodium_mg">;
type Snapshot = Pick<MealAnalysis, "items" | "kcal" | "protein_g" | "carbs_g" | "fat_g">;
type Decision =
  | { kind: "not-food" }
  | { kind: "degenerate"; reconciled: AnalyzedMeal }
  | { kind: "corrected"; meal: AnalyzedMeal };

export function decideCorrection(
  stored: Plate, answer: Omit<CorrectedMeal, "removed_item_indexes">, removed: readonly number[] | null | undefined,
): Decision {
  const { analysis: reconciled } = prepareAnalysis(answer);
  // An empty estimate would zero the meal. Matched rows are exempt from impossibility
  // checks because a stored claim is the person's own arithmetic (#1213).
  if (!reconciled.isFood) return { kind: "not-food" };
  if (degenerateEstimate(reconciled, stored.items)) return { kind: "degenerate", reconciled };

  // Reconcile again because the kept foods move the totals.
  const { analysis } = prepareAnalysis({ ...reconciled, items: mergeCorrectionItems(stored.items, reconciled.items, removed) });
  // A kept item's micros are the STORED ones; the answer's own figures describe only the
  // plate it returned. The stored figure scaled by the kcal move is the estimate
  // `editMeal` makes of an items-only patch — the partial answer's never stands in.
  if (!analysis.items.some((it) => stored.items.includes(it))) return { kind: "corrected", meal: analysis };
  const f = stored.kcal > 0 ? analysis.kcal / stored.kcal : 1;
  const scale = (n: number) => Math.round(n * f * 10) / 10;
  const meal = { ...analysis, satfat_g: scale(stored.satfat_g), fiber_g: scale(stored.fiber_g), sugar_g: scale(stored.sugar_g), sodium_mg: scale(stored.sodium_mg) };
  return { kind: "corrected", meal };
}

/** Whether two reads of one meal carry the same numbers: what a correction is computed from. */
export function sameNumbers(a: Snapshot, b: Snapshot): boolean {
  return a.kcal === b.kcal && a.protein_g === b.protein_g && a.carbs_g === b.carbs_g && a.fat_g === b.fat_g &&
    JSON.stringify(a.items) === JSON.stringify(b.items);
}

/**
 * The items a correction may actually write (calodex#1224).
 *
 * The correction answer is a DIFF, not a plate: `from_index` on a returned row names the logged
 * row it is the corrected version of, and `removed` lists the logged positions the answer says
 * the user's words took off. Positions — not names — are what let "it was chicken, not salmon"
 * swap one row in place, or "the fried rice was 50 g" land on the fried rice while the plain
 * rice stays. The position is also the ONLY warrant for a drop: an answer that re-emits fewer
 * rows than the meal holds is not the person asking for a deletion, and "the rice was 200 g"
 * answered with the rice alone once wrote the other three foods out of the diary. A logged item
 * the answer neither claims nor lists is kept, exactly as logged.
 *
 * A row carrying no `from_index` — an answer written before the schema keyed items, or a model
 * that never filled it — still falls back to matching by name (`name_en` and the display `name`,
 * either may say it, one token set containing the other, an exact name taken before a containing
 * one), because for an unkeyed row the worst case of a name match is a swap and the worst case
 * of calling every unkeyed row new is the whole plate duplicated. A row matching nothing is an
 * addition, appended after the kept rows. A claimed position wins over the removal list — a
 * row the answer re-emits cannot be gone.
 */
function mergeCorrectionItems(before: readonly MealItem[], after: readonly CorrectionItem[], removed: readonly number[] | null | undefined): MealItem[] {
  // The estimate gate accepts any match, even one already taken. Here only an unclaimed
  // row can be replaced, so a duplicate claim may add a second food (#1237).
  // `from_index` is prompt-side wiring — it keys this merge, and no stored row ever carries it.
  const strip = (it: CorrectionItem): MealItem => {
    const { from_index: _fromIndex, ...rest } = it;
    return rest;
  };

  const slots: (MealItem | null)[] = before.map(() => null);
  const taken = new Set<number>();
  const unkeyed: CorrectionItem[] = [];
  for (const it of after) {
    const i = it.from_index;
    if (typeof i === "number" && Number.isInteger(i) && i >= 0 && i < before.length && !taken.has(i)) {
      taken.add(i);
      slots[i] = strip(it);
    } else unkeyed.push(it);
  }
  const added: MealItem[] = [];
  for (const it of unkeyed) {
    // An exact name over the WHOLE plate before a containing one: an unkeyed "Fried rice" lands on
    // the "Fried rice" row — the first containment match would claim the plain "Rice" before it.
    const exact = before.findIndex((b, i) =>
      !taken.has(i) && (b.name === it.name || (b.name_en !== undefined && b.name_en === it.name_en)));
    const hit = exact !== -1 ? exact : before.findIndex((b, i) => !taken.has(i) && itemNameMatch(b, it));
    if (hit === -1) added.push(strip(it));
    else {
      taken.add(hit);
      slots[hit] = strip(it);
    }
  }
  const dropped = new Set(
    (removed ?? []).filter((i) => Number.isInteger(i) && i >= 0 && i < before.length && !taken.has(i)),
  );
  return [...before.flatMap((it, i) => (dropped.has(i) ? [] : [slots[i] ?? it])), ...added];
}

type LoggedCorrection = Pick<AnalyzedMeal,
  "items" | "kcal" | "protein_g" | "carbs_g" | "fat_g" | "satfat_g" | "fiber_g" | "sugar_g" | "sodium_mg" | "notes"
> & { corrected: true; question: null };

export function correctionWrite(target: "proposal", answer: AnalyzedMeal): AnalyzedMeal;
export function correctionWrite(target: Plate, answer: AnalyzedMeal): LoggedCorrection;
export function correctionWrite(target: Plate | "proposal", answer: AnalyzedMeal): LoggedCorrection | AnalyzedMeal {
  if (target === "proposal") return { ...answer, confidence: "low" };

  // These rows were grounded by the server this turn (#562). Auditing them as client edits
  // would strip ref/food from new or renamed items. An all-zero plate keeps the old rows,
  // but the supplied totals still land. Label servings and recipe portions stay untouched.
  const { items, kcal, protein_g, carbs_g, fat_g, satfat_g, fiber_g, sugar_g, sodium_mg, notes } = answer;
  return {
    items: items.length > 0 && items.every(i => i.grams === 0) ? target.items : items,
    kcal, protein_g, carbs_g, fat_g, satfat_g, fiber_g, sugar_g, sodium_mg, notes,
    corrected: true, question: null,
  };
}
