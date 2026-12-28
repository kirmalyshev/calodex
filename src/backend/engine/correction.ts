import type { MealAnalysis, MealItem } from "@eait/shared";
import { correctionPosition, correctionPositionMatch, distinctCorrectionRows, exactItemName, degenerateEstimate, itemNameMatch, type AnalyzedMeal, type CorrectedMeal, type CorrectionItem } from "../llm/port.ts";
import { kcalTolerance, prepareAnalysis } from "./analysis.ts";

// Every value the logged correction replaces must still match the model's snapshot.
// The decision can only read a subset of those guarded fields.
const correctionFields = [
  "items", "kcal", "protein_g", "carbs_g", "fat_g", "satfat_g", "fiber_g", "sugar_g", "sodium_mg", "notes",
] as const;
type Snapshot = Pick<MealAnalysis, typeof correctionFields[number]>;
type Plate = Pick<Snapshot, "items" | "kcal" | "satfat_g" | "fiber_g" | "sugar_g" | "sodium_mg">;
type Decision =
  | { kind: "not-food" }
  | { kind: "degenerate"; reconciled: AnalyzedMeal }
  | { kind: "corrected"; meal: AnalyzedMeal };

export function decideCorrection(
  stored: Plate, answer: Omit<CorrectedMeal, "removed_item_indexes">, removed: readonly number[] | null | undefined,
): Decision {
  if (!answer.isFood) return { kind: "not-food" };
  const rows = distinctCorrectionRows(answer.items, stored.items, removed);
  if (!rows) return { kind: "degenerate", reconciled: prepareAnalysis(answer).analysis };
  const { analysis: reconciled } = prepareAnalysis({ ...answer, items: rows });
  // Except for a valid removal, an empty estimate would zero the meal. Matched rows skip
  // impossibility checks because a stored claim is the person's own arithmetic (#1213).
  if (degenerateEstimate(reconciled, stored.items, removed)) return { kind: "degenerate", reconciled };

  const items = mergeCorrectionItems(stored.items, reconciled.items, removed);
  // Scaling clones rows. Check identity while kept foods are still the stored objects.
  const kept = items.some(it => stored.items.includes(it));
  // The first pass already caps the answered foods. A number near or below their sum
  // could be an item's own kcal. Only a clearly larger number can cap the whole plate.
  const cap = answer.statedTotalKcal;
  const sum = reconciled.items.reduce((total, it) => total + (it.kcal ?? NaN), 0);
  // A removal-only answer has no answered subset to compare against. A number matching the
  // dropped rows' own energy is those rows' number, never a cap on what survived.
  const drops = [...new Set((removed ?? []).filter(i => Number.isInteger(i) && i >= 0 && i < stored.items.length))];
  const removedKcal = answer.items.length === 0 && drops.length > 0 && drops.every(i => typeof stored.items[i]!.kcal === "number")
    ? drops.reduce((total, i) => total + stored.items[i]!.kcal!, 0) : null;
  const removalNumber = removedKcal !== null && typeof cap === "number" && Math.abs(cap - removedKcal) <= kcalTolerance(removedKcal);
  const whole = kept && typeof cap === "number" && !removalNumber && cap > sum + kcalTolerance(sum);
  const { analysis } = prepareAnalysis({ ...reconciled, items, statedTotalKcal: whole ? cap : null });
  // A kept item's micros are the STORED ones; the answer's own figures describe only the
  // plate it returned. The stored figure scaled by the kcal move is the estimate
  // `editMeal` makes of an items-only patch — the partial answer's never stands in.
  if (!kept) return { kind: "corrected", meal: analysis };
  const f = stored.kcal > 0 ? analysis.kcal / stored.kcal : 1;
  const scale = (n: number) => Math.round(n * f * 10) / 10;
  const meal = { ...analysis, satfat_g: scale(stored.satfat_g), fiber_g: scale(stored.fiber_g), sugar_g: scale(stored.sugar_g), sodium_mg: scale(stored.sodium_mg) };
  return { kind: "corrected", meal };
}

export function sameNumbers(a: Snapshot, b: Snapshot): boolean {
  return correctionFields.every(field => field === "items"
    ? JSON.stringify(a.items) === JSON.stringify(b.items)
    : a[field] === b[field]);
}

/**
 * The items a correction may actually write (calodex#1224).
 *
 * The correction answer is a DIFF, not a plate: `from_index` on a returned row names the logged
 * row it is the corrected version of, and `removed` lists the logged positions the answer says
 * the user's words took off. A position allows a swap like "chicken, not salmon". When the food
 * at that position does not match the row's name and exactly one other logged food exactly does,
 * the keyed row is contradictory unless that other position is removed or exactly claimed, and
 * the answer is refused before this merge. When the position itself matches only by containment
 * ("Rice" against "Fried rice"), a unique exact name elsewhere can still correct a miscount —
 * never onto a row the answer removed. The removal list is the only warrant for a drop:
 * an answer that re-emits fewer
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
  // `from_index` is prompt-side wiring — it keys this merge, and no stored row ever carries it.
  const strip = (it: CorrectionItem): MealItem => {
    const { from_index: _fromIndex, ...rest } = it;
    return rest;
  };

  const slots: (MealItem | null)[] = before.map(() => null);
  const taken = new Set<number>();
  const unresolved: CorrectionItem[] = [];
  // Reserve matching positions before placing a mismatched row. Otherwise an earlier
  // answer could steal the target of a later, correctly keyed correction.
  for (const it of after) {
    const i = correctionPosition(it, before);
    // "Rice" also matches "Fried rice" by containment. Reserve a rename such as
    // "Brown rice" only when there is no exact target elsewhere on the plate.
    if (i === null || taken.has(i)) {
      unresolved.push(it);
      continue;
    }
    const target = before[i]!;
    if (correctionPositionMatch(it, target, before)) {
      taken.add(i);
      slots[i] = strip(it);
    } else unresolved.push(it);
  }
  const byName: CorrectionItem[] = [];
  for (const it of unresolved) {
    const i = correctionPosition(it, before);
    if (i === null || taken.has(i)) {
      byName.push(it);
      continue;
    }
    // Only a positional containment match may be rescued by exact name: "Rice" pointing at
    // "Fried rice" can still mean the plain rice. On a true mismatch the position is the
    // evidence for a swap such as chicken instead of salmon; contradiction was refused above.
    const matches = !itemNameMatch(before[i]!, it) ? [] : before.flatMap((b, j) =>
      !taken.has(j) && !removed?.includes(j) && exactItemName(b, it) ? [j] : []);
    const hit = matches.length === 1 ? matches[0]! : i;
    taken.add(hit);
    slots[hit] = strip(it);
  }
  const added: MealItem[] = [];
  for (const it of byName) {
    // An exact name over the WHOLE plate before a containing one: an unkeyed "Fried rice" lands on
    // the "Fried rice" row — the first containment match would claim the plain "Rice" before it.
    const exact = before.findIndex((b, i) =>
      !taken.has(i) && exactItemName(b, it));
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

type LoggedCorrection = Snapshot & { corrected: true; question: null } & (
  | { label: null; portions: null }
  | { label?: never; portions?: never }
);

export function correctionWrite(target: "proposal", answer: AnalyzedMeal): AnalyzedMeal;
export function correctionWrite(target: Plate, answer: AnalyzedMeal): LoggedCorrection;
export function correctionWrite(target: Plate | "proposal", answer: AnalyzedMeal): LoggedCorrection | AnalyzedMeal {
  if (target === "proposal") return { ...answer, confidence: "low" };

  // These rows were grounded by the server this turn (#562). Auditing them as client edits
  // would strip ref/food from new or renamed items. An all-zero plate keeps the old rows,
  // but the supplied totals still land.
  const { items, kcal, protein_g, carbs_g, fat_g, satfat_g, fiber_g, sugar_g, sodium_mg, notes } = answer;
  const written = items.length > 0 && items.every(i => i.grams === 0) ? target.items : items;
  // Counts describe the old plate. A kept food or a new weight for the same food
  // carries them forward, but a wholly different dish has no such baseline.
  const sameFood = written.some(row => target.items.some(old => itemNameMatch(old, row)));
  return {
    ...(sameFood ? {} : { label: null, portions: null }),
    items: written,
    kcal, protein_g, carbs_g, fat_g, satfat_g, fiber_g, sugar_g, sodium_mg, notes,
    corrected: true, question: null,
  };
}
