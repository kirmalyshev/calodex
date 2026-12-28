import { expect, test } from "bun:test";
import type { CorrectedMeal, CorrectionItem } from "../llm/port.ts";
import { correctionWrite, decideCorrection, sameNumbers } from "./correction.ts";

const food = (name: string, kcal: number) => ({
  name, grams: 100, kcal, protein_g: 5, carbs_g: 10, fat_g: 2, ref: "fixture",
});
const salmon = food("Salmon", 285), rice = food("Rice", 264), greens = food("Broccoli", 54), oil = food("Oil", 90);
const chicken = food("Chicken", 180), less = food("Rice", 240);
const swappedChicken = { ...chicken, grams: 150, kcal: 270 };
const plate = {
  items: [salmon, rice, greens, oil], kcal: 693, protein_g: 20, carbs_g: 40, fat_g: 8,
  satfat_g: 4, fiber_g: 6, sugar_g: 2, sodium_mg: 120, notes: "",
};
const one = { ...plate, items: [rice], kcal: 264 };
const chickenPlate = { ...plate, items: [salmon, rice, chicken], kcal: 729 };
const answer = (...items: CorrectionItem[]): CorrectedMeal => ({
  ...plate, isFood: true, confidence: "high", items, kcal: 240,
  satfat_g: 1, fiber_g: 2, sugar_g: 3, sodium_mg: 30,
});
const both = { ...one, items: [rice, food("Fried rice", 200)], kcal: 464 };
const twice = { ...less, from_index: 0 };
const sparse = { name: "Peas", grams: 80 };
const cases: {
  name: string; stored: Parameters<typeof decideCorrection>[0];
  reply: CorrectedMeal; removed?: number[]; expected: "not-food" | "degenerate" | [string[], number, number[]?];
}[] = [
  { name: "replace by position", stored: plate, reply: answer({ ...chicken, from_index: 0 }), expected: [["Chicken", "Rice", "Broccoli", "Oil"], 588] },
  { name: "name and kept micros", stored: plate, reply: answer(less), expected: [["Salmon", "Rice", "Broccoli", "Oil"], 669, [3.9, 5.8, 1.9, 115.8]] },
  { name: "exact before containing", stored: both, reply: answer(food("Fried rice", 180)), expected: [["Rice", "Fried rice"], 444] },
  { name: "add", stored: one, reply: answer(oil), expected: [["Rice", "Oil"], 354] },
  { name: "remove", stored: plate, reply: answer(less), removed: [3], expected: [["Salmon", "Rice", "Broccoli"], 579] },
  { name: "claim beats removal, answer micros", stored: one, reply: answer(twice), removed: [0], expected: [["Rice"], 240, [1, 2, 3, 30]] },
  { name: "#1237 identical position, name and grams count once", stored: one, reply: answer(twice, twice), expected: [["Rice"], 240] },
  { name: "duplicate unkeyed name adds a second rice", stored: one, reply: answer(less, less), expected: [["Rice", "Rice"], 480] },
  { name: "already claimed name still exempts an impossible addition", stored: one, reply: answer(less, { ...less, grams: 1 }), expected: [["Rice", "Rice"], 480] },
  { name: "out of range falls back to name", stored: one, reply: answer({ ...less, from_index: 9 }), expected: [["Rice"], 240] },
  { name: "kept food without numbers", stored: { ...one, items: [sparse, rice] }, reply: answer(less), expected: [["Peas", "Rice"], 240] },
  { name: "stated total scales the answer", stored: one, reply: { ...answer(less), statedTotalKcal: 120 }, expected: [["Rice"], 120] },
  { name: "empty", stored: one, reply: answer(), expected: "degenerate" },
  { name: "zero grams", stored: one, reply: answer({ ...less, grams: 0 }), expected: "degenerate" },
  { name: "not food", stored: one, reply: { ...answer(), isFood: false }, expected: "not-food" },
  { name: "#1437 misnumbered Rice on broccoli is unusable", stored: plate, reply: answer({ ...less, from_index: 2 }), expected: "degenerate" },
  { name: "one-based Rice must not overwrite Fried rice", stored: both,
    reply: answer({ ...less, from_index: 1 }), expected: [["Rice", "Fried rice"], 440] },
  { name: "a removed exact twin cannot rescue a positional containment row", stored: both,
    reply: answer({ ...less, from_index: 1 }), removed: [0], expected: [["Rice"], 240] },
  { name: "correctly keyed Fried rice keeps its position after a misnumbered Rice", stored: both,
    reply: answer({ ...less, from_index: 1 }, { ...food("Fried rice", 180), from_index: 1 }), expected: [["Rice", "Fried rice"], 420] },
  { name: "a containment rename stays in place without an exact alternative", stored: both,
    reply: answer({ ...food("Brown rice", 210), from_index: 0 }), expected: [["Brown rice", "Fried rice"], 410] },
  { name: "a later containment rename does not rescue a misnumbered row", stored: { ...plate, items: [rice, salmon] },
    reply: answer({ ...less, from_index: 1 }, { ...food("Brown rice", 210), from_index: 0 }), expected: "degenerate" },
  { name: "miskeyed exact English name is unusable even with a translated display name", stored: { ...plate, items: [salmon, { ...rice, name_en: "rice" }] },
    reply: answer({ ...less, name: "Reis", name_en: "rice", from_index: 0 }), expected: "degenerate" },
  { name: "miskeyed lowercase exact name is unusable", stored: plate,
    reply: answer({ ...less, name: "rice", from_index: 2 }), expected: "degenerate" },
  { name: "two possible rice rows leave the position in charge", stored: { ...plate, items: [salmon, rice, rice] },
    reply: answer(twice), expected: [["Rice", "Rice", "Rice"], 768] },
  { name: "a correct positional claim is reserved even if it comes last", stored: { ...plate, items: [salmon, rice] },
    reply: answer(twice, { ...rice, from_index: 1 }), expected: [["Rice", "Rice"], 504] },
  { name: "same position and name but different grams is ambiguous", stored: one,
    reply: answer(twice, { ...twice, grams: 120 }), expected: "degenerate" },
  { name: "another portion can be unkeyed", stored: one, reply: answer(twice, { ...less, from_index: null }), expected: [["Rice", "Rice"], 480] },
  { name: "half of the rice was quinoa", stored: one, reply: answer(twice, { ...food("Quinoa", 120), from_index: 0 }), expected: [["Rice", "Quinoa"], 360] },
  { name: "#1437 full keyed swap to a food already on the plate", stored: chickenPlate,
    reply: answer({ ...swappedChicken, from_index: 0 }, { ...rice, from_index: 1 }, { ...chicken, from_index: 2 }),
    expected: [["Chicken", "Rice", "Chicken"], 714] },
  { name: "#1437 partial swap to a food already on the plate is ambiguous", stored: chickenPlate,
    reply: answer({ ...swappedChicken, from_index: 0 }), expected: "degenerate" },
  { name: "#1437 removal of the logged twin validates the positional swap", stored: chickenPlate,
    reply: answer({ ...swappedChicken, from_index: 0 }), removed: [2], expected: [["Chicken", "Rice"], 534] },
  { name: "#1437 an unkeyed exact twin still validates the positional swap", stored: chickenPlate,
    reply: answer({ ...swappedChicken, from_index: 0 }, rice, chicken), expected: [["Chicken", "Rice", "Chicken"], 714] },
  { name: "#1437 one-based swap and correction together are unusable", stored: plate,
    reply: answer({ ...chicken, from_index: 1 }, { ...less, from_index: 2 }), expected: "degenerate" },
  // A new food without a position or explicit removal could equally be an addition.
  { name: "add an egg", stored: one, reply: answer(food("Egg", 70)), expected: [["Rice", "Egg"], 334] },
  { name: "#1237 unkeyed swap keeps salmon", stored: plate, reply: answer(chicken, rice, greens, oil), expected: [["Salmon", "Rice", "Broccoli", "Oil", "Chicken"], 873] },
  { name: "#1237 partial stated total", stored: plate, reply: { ...answer(rice), statedTotalKcal: 500 }, expected: [["Salmon", "Rice", "Broccoli", "Oil"], 500, [2.9, 4.3, 1.4, 86.6]] },
  // A number at or below the subset can describe just that food. Shrinking the
  // rest of the plate would silently turn "the rice was 240 kcal" into a meal cap.
  { name: "item number in the total field", stored: plate, reply: { ...answer(less), statedTotalKcal: 240 }, expected: [["Salmon", "Rice", "Broccoli", "Oil"], 669] },
  { name: "below the subset scales only that food", stored: plate, reply: { ...answer(less), statedTotalKcal: 120 }, expected: [["Salmon", "Rice", "Broccoli", "Oil"], 549] },
  { name: "exactly 15% above the rice is ambiguous", stored: plate, reply: { ...answer(less), statedTotalKcal: 276 }, expected: [["Salmon", "Rice", "Broccoli", "Oil"], 669] },
  { name: "30 kcal above a small food is ambiguous", stored: plate, reply: { ...answer(oil), statedTotalKcal: 120 }, expected: [["Salmon", "Rice", "Broccoli", "Oil"], 693] },
  { name: "ceiling above the plate never scales up", stored: plate, reply: { ...answer(rice), statedTotalKcal: 800 }, expected: [["Salmon", "Rice", "Broccoli", "Oil"], 693] },
  { name: "missing kcal cannot be counted as zero", stored: { ...plate, items: [sparse, salmon, rice] },
    reply: { ...answer(rice), statedTotalKcal: 400 }, expected: [["Peas", "Salmon", "Rice"], 264] },
  { name: "#1237 removal alone", stored: plate, reply: answer(), removed: [3], expected: [["Salmon", "Rice", "Broccoli"], 603, [3.5, 5.2, 1.7, 104.4]] },
  { name: "repeated removal drops once", stored: plate, reply: answer(), removed: [3, 3], expected: [["Salmon", "Rice", "Broccoli"], 603] },
  { name: "#1437 removal number belonging to the removed food does not cap survivors", stored: plate,
    reply: { ...answer(), statedTotalKcal: 90 }, removed: [3], expected: [["Salmon", "Rice", "Broccoli"], 603, [3.5, 5.2, 1.7, 104.4]] },
  { name: "#1437 removal number at the tolerance edge does not cap survivors", stored: plate,
    reply: { ...answer(), statedTotalKcal: 120 }, removed: [3], expected: [["Salmon", "Rice", "Broccoli"], 603] },
  { name: "#1437 removal numbers are summed across the removed foods", stored: plate,
    reply: { ...answer(), statedTotalKcal: 150 }, removed: [2, 3], expected: [["Salmon", "Rice"], 549] },
  { name: "#1437 removal total clearly above the removed food still caps survivors", stored: plate,
    reply: { ...answer(), statedTotalKcal: 150 }, removed: [3], expected: [["Salmon", "Rice", "Broccoli"], 150] },
  { name: "remove everything", stored: one, reply: answer(), removed: [0], expected: "degenerate" },
  { name: "invalid position among removals", stored: plate, reply: answer(), removed: [3, 9], expected: "degenerate" },
  { name: "survivor lacks macros", stored: { ...plate, items: [rice, { ...sparse, kcal: 70 }] }, reply: answer(), removed: [0], expected: "degenerate" },
  { name: "zero calorie survivors cannot replace answer totals", stored: { ...plate, items: [rice, food("Water", 0)] }, reply: answer(), removed: [0], expected: "degenerate" },
];

for (const { name, stored, reply, removed, expected } of cases) {
  test(name, () => {
    const result = decideCorrection(stored, reply, removed);
    if (typeof expected === "string") return expect(result.kind).toBe(expected);
    if (result.kind !== "corrected") throw new Error(result.kind);
    const { items, kcal, satfat_g, fiber_g, sugar_g, sodium_mg } = result.meal;
    expect(items.map(i => i.name)).toEqual(expected[0]);
    expect(kcal).toBe(expected[1]);
    expect(items.some(i => "from_index" in i)).toBe(false);
    if (expected[2]) expect([satfat_g, fiber_g, sugar_g, sodium_mg]).toEqual(expected[2]);
  });
}

test("calodex_app#2720: changes to any correction field invalidate the snapshot", () => {
  for (const change of [
    { sodium_mg: 9 }, { fiber_g: 9 }, { sugar_g: 9 }, { satfat_g: 9 }, { notes: "edited" },
    { kcal: 1 }, { protein_g: 1 }, { carbs_g: 1 }, { fat_g: 1 }, { items: [rice] },
  ]) expect(sameNumbers(plate, { ...plate, ...change })).toBe(false);
});

test("photo, date, focus and version changes leave the correction valid", () => {
  const fresh = { ...structuredClone(plate), photos: 2, date: "2026-11-08", focus: { minutes: 5, completed: true }, version: 7 };
  expect(sameNumbers(plate, fresh)).toBe(true);
});

function matchingOutsideDecision(source: string) {
  // The router may unpack the removal list and forward it unchanged, nothing else.
  const rest = source.replace(/\/\/[^\n]*/g, "")
    .replace(/const\s*\{\s*removed_item_indexes\s*,\s*\.\.\.\w+\s*\}\s*=\s*routed\.analysis/, "")
    .replace(/(decideCorrection\([^;]*?,)\s*removed_item_indexes\s*\)/, "$1)");
  return rest.match(/\b(mergeCorrectionItems|itemNameMatch|from_index|removed_item_indexes)\b|\.name(?:_en)?\s*[!=]==?\s*\w+\.name(?:_en)?\b/)?.[0];
}

test("the guard catches independent matching and removal filtering", () => {
  expect(matchingOutsideDecision("before.find(b => b.name === row.name)")).toBeDefined();
  expect(matchingOutsideDecision("removed_item_indexes.filter(valid)")).toBeDefined();
});

test("only the correction decision matches answer rows to stored foods", async () => {
  for (const file of ["meals.ts", "text.ts"]) {
    const source = await Bun.file(new URL(file, import.meta.url)).text();
    expect(matchingOutsideDecision(source)).toBeUndefined();
  }
});

const grounded = { ...less, ref: "catalog", name: "Steamed rice" };
const stored = { ...plate, label: { servings: 2 }, portions: { count: 3 }, confidence: "medium" };
const corrected = { ...answer(grounded), notes: "changed", label: { servings: 1 } };
const sixty = { ...rice, grams: 60 };
const laksa = food("Laksa", 240);
const reset = { label: null, portions: null };
for (const [name, target, items, expected, counts] of [
  ["grounded name match", stored, [grounded], [grounded], {}],
  ["one food with new grams", one, [sixty], [sixty], {}],
  ["one kept food", stored, [chicken, oil], [chicken, oil], {}],
  ["whole plate replaced", stored, [laksa], [laksa], reset],
  ["all zero", stored, [{ ...less, grams: 0 }], stored.items, {}],
  ["empty", stored, [], [], reset],
] as const) {
  test(`logged write: ${name} uses the surviving foods for counts (calodex_app#3697)`, () => {
    expect(correctionWrite(target, { ...corrected, items: [...items] })).toEqual({
      ...counts, items: [...expected], kcal: 240, protein_g: 20, carbs_g: 40, fat_g: 8,
      satfat_g: 1, fiber_g: 2, sugar_g: 3, sodium_mg: 30, notes: "changed", corrected: true, question: null,
    });
  });
  test(`proposal write: ${name} replaces the analysis at low confidence`, () => {
    const reply = { ...corrected, items: [...items] };
    expect(correctionWrite("proposal", reply)).toEqual({ ...reply, confidence: "low" });
  });
}
