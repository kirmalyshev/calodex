// The seam between what a model answered and what the engine may store.
//
// The defect this exists for: a model that lists the items correctly and then writes a total that
// is not their sum. The user sees a card whose rows add up to one number and whose header says
// another, and the diary agrees with the header. The items are the working the model showed, so
// the header is their sum — always, and the tolerance decides only what the card says about it.

import { describe, expect, test } from "bun:test";
import type { AnalyzedMeal } from "../llm/port.ts";
import { prepareAnalysis } from "./analysis.ts";

/** One item worth `kcal`, with macros that are its own and nothing else's. */
const item = (kcal: number, over: Partial<AnalyzedMeal["items"][number]> = {}) => ({
  name: "Something", grams: 100, kcal,
  protein_g: kcal / 10, carbs_g: kcal / 5, fat_g: kcal / 20,
  kcal_per_100g: kcal, ref: "fixture", ...over,
});

/** A plate whose items sum to 400kcal, 40g protein, 80g carbs, 20g fat. */
const plate = (over: Partial<AnalyzedMeal> = {}): AnalyzedMeal => ({
  isFood: true,
  items: [item(300), item(100)],
  kcal: 400, protein_g: 40, carbs_g: 80, fat_g: 20,
  satfat_g: 6, fiber_g: 7, sugar_g: 8, sodium_mg: 900,
  confidence: "high", notes: "",
  ...over,
});

describe("reconciling totals against the items", () => {
  test("the totals are the sum of the items, whatever the model wrote", () => {
    const { analysis } = prepareAnalysis(plate({ kcal: 500 }));
    expect(analysis.kcal).toBe(400);
    expect(analysis.protein_g).toBe(40);
    expect(analysis.carbs_g).toBe(80);
    expect(analysis.fat_g).toBe(20);
  });

  test("a total inside the tolerance is summed too, and keeps its confidence", () => {
    // 50kcal out over a 400kcal plate is inside 15%. The header is still the rows — there is only
    // ever one number on the card — but a gap this size is not worth saying anything about.
    const { analysis } = prepareAnalysis(plate({ kcal: 450, confidence: "medium" }));
    expect(analysis.kcal).toBe(400);
    expect(analysis.confidence).toBe("medium");
  });

  test("a total outside the tolerance costs the analysis a step of confidence", () => {
    // It was wrong about something it could check itself. The card marks low confidence louder and
    // the correction nudge gets louder with it — which is the whole point of the field.
    for (const [before, after] of [["high", "medium"], ["medium", "low"], ["low", "low"]] as const) {
      const { analysis } = prepareAnalysis(plate({ kcal: 500, confidence: before }));
      expect(analysis.kcal).toBe(400);
      expect(analysis.confidence).toBe(after);
    }
  });

  test("exactly at the tolerance is not yet disagreement", () => {
    const { analysis } = prepareAnalysis(plate({ kcal: 460 }));
    expect(analysis.kcal).toBe(400);
    expect(analysis.confidence).toBe("high");
  });

  test("the four totals with no per-item field are never touched", () => {
    // satfat, fibre, sugar and sodium have no per-item counterpart, so there is nothing to sum them
    // from. Replacing them with a zero would be the reconciler inventing a number.
    const { analysis } = prepareAnalysis(plate({ kcal: 500 }));
    expect([analysis.satfat_g, analysis.fiber_g, analysis.sugar_g, analysis.sodium_mg])
      .toEqual([6, 7, 8, 900]);
  });

  test("small plates get a floor, not a percentage", () => {
    // 15% of a 40kcal snack is 6kcal, which is inside the noise of any estimate of anything. A
    // percentage alone would downgrade the confidence of a plate nobody got wrong.
    const snack = { items: [item(40)], protein_g: 4, carbs_g: 8, fat_g: 2 };
    const at = (kcal: number) => prepareAnalysis(plate({ ...snack, kcal })).analysis;
    // The total is the row either way; what the floor buys is the confidence.
    expect([at(45).kcal, at(65).kcal, at(90).kcal]).toEqual([40, 40, 40]);
    expect([at(45).confidence, at(65).confidence]).toEqual(["high", "high"]);
    // Past the floor it is a disagreement like any other.
    expect(at(90).confidence).toBe("medium");
  });

  test("an item with no numbers on it stops the reconciliation, rather than counting as zero", () => {
    // The shared `MealItem` keeps all four optional and an edit may store an item carrying only a
    // name and its grams, so `?? 0` over one of those would reconcile the plate DOWNWARDS to a
    // number nobody estimated — silently, and always in the direction of under-counting.
    const { analysis } = prepareAnalysis(plate({
      items: [item(300), { name: "Soup", grams: 400 }], kcal: 700,
    }));
    expect(analysis.kcal).toBe(700);
    expect(analysis.confidence).toBe("high");
  });

  test("items that sum to nothing are working that says nothing", () => {
    // Every row present and every row zero. The tolerance collapses to the floor, the difference
    // trips it, and a plate's calories are deleted — the loudest possible version of the same bug.
    const { analysis } = prepareAnalysis(plate({
      items: [item(0), item(0)], kcal: 620,
    }));
    expect(analysis.kcal).toBe(620);
    expect(analysis.confidence).toBe("high");
  });

  test("an image with no food in it passes through whole", () => {
    const nothing = plate({ isFood: false, items: [], kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0 });
    expect((prepareAnalysis(nothing)).analysis).toEqual(nothing);
  });

  test("a not-food answer keeps its numbers even when they are not zero", () => {
    // Nothing downstream reads them — `logPhotoMeal` returns `not-food` before it writes — and a
    // reconciler that rewrote them would be answering a question nobody asked.
    const odd = plate({ isFood: false, items: [], kcal: 500 });
    expect((prepareAnalysis(odd)).analysis.kcal).toBe(500);
  });

  test("an empty plate is left alone rather than zeroed", () => {
    // A model that returns totals and no items has failed to itemise, not eaten nothing. Summing
    // zero rows and believing the sum would throw the whole meal away.
    const { analysis } = prepareAnalysis(plate({ items: [], kcal: 300 }));
    expect(analysis.kcal).toBe(300);
    expect(analysis.confidence).toBe("high");
  });
});

describe("the prompt-side fields", () => {
  const SCALE = { reference: "dinner plate", plate_diameter_cm: 27 };
  const QUESTION = { text: "Was there oil on the salad?", options: ["Yes", "No"] };

  test("scale and the question are stripped from what may be stored", () => {
    const { analysis } = prepareAnalysis(plate({ scale: SCALE, question: QUESTION }));
    expect(analysis).not.toHaveProperty("scale");
    expect(analysis).not.toHaveProperty("question");
  });

  test("the question is handed to the caller instead", () => {
    const out = prepareAnalysis(plate({ question: QUESTION }));
    expect(out.question).toEqual(QUESTION);
  });

  test("a high-confidence answer cannot carry an open question", () => {
    // The question exists because identification or portion is not plain, and `high` is defined
    // as both being plain. The prompt says so; this is the part a model cannot talk its way past.
    expect(prepareAnalysis(plate({ question: QUESTION, confidence: "high" })).analysis.confidence).toBe("medium");
    expect(prepareAnalysis(plate({ question: QUESTION, confidence: "medium" })).analysis.confidence).toBe("medium");
    expect(prepareAnalysis(plate({ question: QUESTION, confidence: "low" })).analysis.confidence).toBe("low");
  });

  test("no question is null, not undefined — the caller branches on it", () => {
    expect((prepareAnalysis(plate())).question).toBeNull();
    expect((prepareAnalysis(plate({ question: null }))).question).toBeNull();
  });

  test("they are stripped from a not-food answer too", () => {
    // The early return is the branch a strip is easiest to forget on.
    const { analysis } = prepareAnalysis(plate({ isFood: false, items: [], scale: null, question: QUESTION }));
    expect(analysis).not.toHaveProperty("scale");
    expect(analysis).not.toHaveProperty("question");
  });
});

describe("a total the user states (calodex_app#4629)", () => {
  // "It is laksa, half portion, 300 kcal at most": the model replaced the dish but its items sum
  // to 432 while its notes swear the cap was applied. Proportional arithmetic over four macros x N
  // rows is exactly what a model cannot be trusted to do in its head — so it writes the number in
  // `statedTotalKcal` and the arithmetic happens here, where it is deterministic.
  test("items summing past the stated total are scaled down to it, proportionally", () => {
    const { analysis } = prepareAnalysis(plate({ kcal: 300, statedTotalKcal: 300 }));
    expect(analysis.kcal).toBe(300);
    // The plate sums to 400, so every row scales by 0.75 — grams included, because "half portion"
    // is a portion, not a lower density.
    expect(analysis.items[0]!.grams).toBeCloseTo(75, 1);
    expect(analysis.items[0]!.kcal).toBeCloseTo(225, 0);
    expect(analysis.items[1]!.grams).toBeCloseTo(75, 1);
    expect(analysis.items[1]!.kcal).toBeCloseTo(75, 0);
    // The density is the item's own: scaling grams and kcal by one factor cannot move it.
    expect(analysis.items[0]!.kcal_per_100g).toBe(300);
  });

  test("macros and the meal-level micros scale by the same factor", () => {
    const { analysis } = prepareAnalysis(plate({ kcal: 200, statedTotalKcal: 200 }));
    expect(analysis.kcal).toBe(200);
    expect(analysis.protein_g).toBeCloseTo(20, 0);
    expect(analysis.carbs_g).toBeCloseTo(40, 0);
    expect(analysis.fat_g).toBeCloseTo(10, 0);
    expect(analysis.satfat_g).toBeCloseTo(3, 1);
    expect(analysis.sodium_mg).toBeCloseTo(450, 0);
  });

  test("a stated total is never scaled UP to — a ceiling is not a serving instruction", () => {
    // "300 at most" over a plate whose items honestly sum to 250 is already satisfied: scaling up
    // would invent food nobody ate.
    const { analysis } = prepareAnalysis(plate({ kcal: 300, statedTotalKcal: 500 }));
    expect(analysis.kcal).toBe(400);
    expect(analysis.items[0]!.grams).toBe(100);
  });

  test("items already inside the stated total are left alone", () => {
    const { analysis } = prepareAnalysis(plate({ statedTotalKcal: 400 }));
    expect(analysis.items[0]!.grams).toBe(100);
    expect(analysis.kcal).toBe(400);
  });

  test("the stated total is prompt-side: stripped, never stored", () => {
    const { analysis } = prepareAnalysis(plate({ statedTotalKcal: 300 }));
    expect(analysis).not.toHaveProperty("statedTotalKcal");
  });

  test("scaling down to a stated total never rounds a positive-gram item to 0 g (calodex_app#4663)", () => {
    const { analysis } = prepareAnalysis(plate({
      items: [item(500, { grams: 200 }), item(1, { name: "Garnish", grams: 0.2, kcal_per_100g: 500 })],
      kcal: 501,
      statedTotalKcal: 50,
    }));
    expect(analysis.items[1]!.grams).toBeGreaterThan(0);
  });

  test("a bogus tiny statedTotalKcal (< 10) is ignored rather than zeroing items out (calodex_app#4663)", () => {
    const { analysis } = prepareAnalysis(plate({
      items: [item(175, { grams: 350, kcal_per_100g: 50 }), item(312, { grams: 120, kcal_per_100g: 260 })],
      kcal: 487,
      statedTotalKcal: 0.01,
    }));
    expect(analysis.items.map((i) => i.grams)).toEqual([350, 120]);
    expect(analysis.items.map((i) => i.kcal)).toEqual([175, 312]);
    expect(analysis.kcal).toBe(487);
  });
});

describe("deriving computable zero-kcal items from grams × density (calodex_app#4663)", () => {
  test("positive grams + density with kcal 0 and total 520 derives item kcal, splits meal macros, and recomputes total", () => {
    const { analysis } = prepareAnalysis(plate({
      items: [
        { name: "Тарелка борща", name_en: "borscht", grams: 350, kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, kcal_per_100g: 50 },
        { name: "Кусок хлеба", name_en: "bread", grams: 120, kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, kcal_per_100g: 260 },
      ],
      kcal: 520, protein_g: 18, carbs_g: 75, fat_g: 14,
    }));
    expect(analysis.items.map((i) => i.kcal)).toEqual([175, 312]);
    expect(analysis.kcal).toBe(487);
    expect(analysis.protein_g).toBeCloseTo(18, 0);
    expect(analysis.carbs_g).toBeCloseTo(75, 0);
    expect(analysis.fat_g).toBeCloseTo(14, 0);
  });

  test("when another item already carries macros, derives only the missing item's kcal without rewriting sibling macros", () => {
    const { analysis } = prepareAnalysis(plate({
      items: [
        item(300, { name: "Chicken", grams: 200, protein_g: 60, carbs_g: 0, fat_g: 6, kcal_per_100g: 150 }),
        { name: "Bread", name_en: "bread", grams: 50, kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, kcal_per_100g: 260 },
      ],
      kcal: 430, protein_g: 64, carbs_g: 25, fat_g: 7,
    }));
    expect(analysis.items.map((i) => i.kcal)).toEqual([300, 130]);
    expect(analysis.items[0]!.protein_g).toBe(60);
    expect(analysis.items[1]!.protein_g).toBe(0);
    expect(analysis.kcal).toBe(430);
  });
});

describe("the cooking-fat mark", () => {
  // #317 — to the schema `role` is a single-value enum, and a model can fill a field rather than
  // decide it: qwen3-vl marked EVERY item on every production read, and `buildRepertoire` skips
  // marked rows, so the prior those users' next calls were fed was empty. The mark fails closed:
  // it survives only where the item's own numbers say it is essentially pure fat, which is the
  // only thing "the fat this was cooked in" can mean. A row that is quinoa keeps its name and its
  // place; the one that is oil keeps the mark.
  test("survives only on the row that IS a fat", () => {
    const { analysis } = prepareAnalysis(plate({
      items: [
        item(160, { name: "Quinoa", fat_g: 2.8, role: "cooking-fat" }),
        item(89, { name: "Olive oil (cooking)", protein_g: 0, carbs_g: 0, fat_g: 10, role: "cooking-fat" }),
        // And where the numbers are absent there is nothing to judge by — the mark goes with them.
        { ...item(200, { name: "A pastry", role: "cooking-fat" }), fat_g: undefined },
      ],
    }));
    expect(analysis.items.map((i) => i.role)).toEqual([undefined, "cooking-fat", undefined]);
    expect(analysis.items.map((i) => i.name)).toEqual(["Quinoa", "Olive oil (cooking)", "A pastry"]);
  });
});
