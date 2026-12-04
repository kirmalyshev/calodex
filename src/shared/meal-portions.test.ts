import { describe, expect, it } from "bun:test";
import { itemCardKcal, mealPortionAmount, mealPortionBases, mealPortionCount, mealPortionGrams } from "./meal-portions.ts";
import type { MealItem, MealRecord } from "./types.ts";

const item = (grams: number, extra: Partial<MealItem> = {}): MealItem => ({ name: "rice", grams, ...extra });
const meal = (items: MealItem[], count?: number): Pick<MealRecord, "items" | "portions"> => ({
  items,
  portions: count === undefined || count === 1 ? null : { count },
});

describe("meal portions display arithmetic", () => {
  it("reads the default count as one and the stored count otherwise", () => {
    expect(mealPortionCount(meal([item(100)]))).toBe(1);
    expect(mealPortionCount(meal([item(100)], 4))).toBe(4);
  });

  it("offers whole and per-100g beside the portion when the items carry weighed grams", () => {
    expect(mealPortionBases(meal([item(100), item(150)], 4))).toEqual(["whole", "portion", "per100g"]);
  });

  it("hides per-100g when any item's grams are a typed storage unit, or the plate has no weight", () => {
    expect(mealPortionBases(meal([item(100), item(50, { typed: true })], 4))).toEqual(["whole", "portion"]);
    expect(mealPortionBases(meal([item(0)], 4))).toEqual(["whole", "portion"]);
    expect(mealPortionGrams(meal([item(100, { typed: true })]))).toBeNull();
  });

  it("scales whole from the stored portion, and per-100g from the portion's weighed grams", () => {
    const m = meal([item(100), item(150)], 4);
    // Stored is one portion. Whole multiplies by the count; per 100g divides by 2.5 portion grams.
    expect(mealPortionAmount(m, 540, "portion")).toBe(540);
    expect(mealPortionAmount(m, 540, "whole")).toBe(2160);
    expect(mealPortionAmount(m, 540, "per100g")).toBeCloseTo(216, 5);
  });
});

describe("itemCardKcal (#4092)", () => {
  it("reads the stored kcal, else derives it from the item's density", () => {
    expect(itemCardKcal(item(100, { kcal: 40 }))).toBe(40);
    expect(itemCardKcal(item(150, { kcal_per_100g: 200 }))).toBe(300);
    expect(itemCardKcal(item(150))).toBeUndefined();
    // A stored zero is a figure, not absence: `??` keeps it, as the card always did.
    expect(itemCardKcal(item(100, { kcal: 0, kcal_per_100g: 200 }))).toBe(0);
  });
});
