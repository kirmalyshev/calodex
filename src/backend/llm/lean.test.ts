// The lean photo answer (ieat-app#1989, eait#607): what the L1 prompt's shape widens into, and
// what a streamed lean item becomes on the wire.

import { describe, expect, test } from "bun:test";
import { LeanSchema, leanStreamItem, widen } from "./lean.ts";
import { prepareAnalysis } from "../engine/analysis.ts";

const LEAN = {
  isFood: true,
  scale: { reference: "dinner plate", plate_diameter_cm: 26 },
  items: [
    { name: "Rice", name_en: "white rice, cooked", grams: 200, kcal_per_100g: 130 },
    { name: "Chicken", name_en: "chicken breast", grams: 150, kcal_per_100g: 165 },
    { name: "Olive oil (cooking)", name_en: "cooking oil", grams: 10, kcal_per_100g: 884, role: "cooking-fat" },
  ],
  kcal: 900, protein_g: 60, carbs_g: 80, fat_g: 30,
  satfat_g: 8, fiber_g: 6, sugar_g: 21, sodium_mg: 420,
  confidence: "medium", notes: "estimated by eye", question: null,
} as const;

describe("widen", () => {
  const out = widen(LeanSchema.parse({ ...LEAN, protein_g: 40, carbs_g: 70, fat_g: 17 }));

  test("an item's kcal is grams × kcal_per_100g, never asked of the model", () => {
    expect(out.items.map((i) => i.kcal)).toEqual([260, 248, 88]);
  });

  test("an ungrounded item's macros are the meal's, split by its share of the kcal", () => {
    // 260 + 247.5 + 88.4 = 595.9 kcal of item mass — the shares divide over the UNROUNDED
    // densities — and each share is then rounded to a tenth, as a model-written number would be.
    expect(out.items[0]!.protein_g).toBe(17.5);
    expect(out.items[1]!.carbs_g).toBe(29.1);
    expect(out.items[2]!.fat_g).toBe(2.5);
    // And the shares hand the whole pool out: nothing is estimated twice or lost.
    expect(out.items.reduce((s, i) => s + i.protein_g, 0)).toBeCloseTo(40, 0);
  });

  test("the four meal-level micros pass through untouched — never a per-item figure (#1363)", () => {
    expect(out).toMatchObject({ satfat_g: 8, fiber_g: 6, sugar_g: 21, sodium_mg: 420 });
    expect(out.items.every((i) => !("satfat_g" in i))).toBe(true);
  });

  test("a micro the model did not give is a schema failure, never a silent zero (#1363)", () => {
    const { satfat_g: _s, ...missing } = LEAN;
    expect(LeanSchema.safeParse(missing).success).toBe(false);
  });

  test("the role mark survives the widening", () => {
    expect(out.items[2]!.role).toBe("cooking-fat");
  });

  test("the stored meal's totals are the sum of the items, never the model's meal estimate", () => {
    // widen keeps the model's meal-level numbers so the split has a pool; `prepareAnalysis` —
    // the seam every analyzer answer passes — then re-sums them off the items.
    const { analysis } = prepareAnalysis(out);
    expect(analysis.kcal).toBe(260 + 248 + 88);
    expect(analysis.items.reduce((s, i) => s + (i.protein_g ?? 0), 0)).toBeCloseTo(analysis.protein_g, 0);
  });

  test("a zero-kcal drink with positive grams does not divide by zero", () => {
    const zeroed = widen(LeanSchema.parse({
      ...LEAN, items: [{ name: "Water", name_en: "water", grams: 250, kcal_per_100g: 0 }],
    }));
    expect(zeroed.items[0]!.kcal).toBe(0);
    expect(zeroed.items[0]!.protein_g).toBe(0);
  });

  test("LeanSchema refuses a zero-gram food item (calodex_app#4663)", () => {
    expect(LeanSchema.safeParse({
      ...LEAN, items: [{ name: "Rice", name_en: "rice", grams: 0, kcal_per_100g: 130 }],
    }).success).toBe(false);
  });
});

describe("leanStreamItem", () => {
  test("a lean item becomes the MealItem the wire already carries: kcal filled, macros absent", () => {
    const item = leanStreamItem(LeanSchema.shape.items.element.parse(
      { name: "Rice", name_en: "rice", grams: 200, kcal_per_100g: 130 },
    ));
    expect(item).toEqual({ name: "Rice", name_en: "rice", grams: 200, kcal_per_100g: 130, kcal: 260 });
    expect(item).not.toHaveProperty("protein_g");
  });
});
