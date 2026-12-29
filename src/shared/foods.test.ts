import { describe, expect, it } from "bun:test";
import { SEARCH_FOLD_FROM, SEARCH_FOLD_TO, foldSearchMarks, foodNameIn, type FoodRef } from "./foods.ts";

// calodex#1424 step 3 — the fold alphabet is ONE map: Postgres' translate() and the memory
// store's walk must agree, so a drifted length is the first thing to fail.
describe("foldSearchMarks", () => {
  it("keeps FROM and TO the same length — translate() deletes no char silently", () => {
    expect([...SEARCH_FOLD_TO].length).toBe([...SEARCH_FOLD_FROM].length);
  });

  it("folds the marks the translated names carry — ё, á, ñ, ü — and keeps й", () => {
    expect(foldSearchMarks("Чёрный хлеб")).toBe("черный хлеб");
    expect(foldSearchMarks("plátano jalapeño")).toBe("platano jalapeno");
    expect(foldSearchMarks("puré de patata")).toBe("pure de patata");
    // й loses its breve under NFD; folded it would merge "мой" and "мои" — it stays.
    expect(foldSearchMarks("МОЙ")).toBe("мой");
    // The map alone decides — a mark outside the alphabet (û) is left alone on both sides,
    // so Postgres' translate() and this walk can never disagree.
    expect(foldSearchMarks("Crème brûlée")).toBe("creme brûlee");
    // A decomposed letter a client typed composes first: е + diaeresis is ё and folds,
    // и + breve is й and stays й — never dropped to и.
    expect(foldSearchMarks("ё")).toBe("е");   // е + combining diaeresis → ё → е
    expect(foldSearchMarks("й")).toBe("й");   // и + combining breve → й, kept
  });
});

const food = (names: FoodRef["names"]): FoodRef => ({
  id: "bls:x", source: "bls", name: "Magerquark", name_de: "Quark, mager", name_en: null,
  names, category: null,
  kcal_per_100g: 67, protein_g_per_100g: 12, carbs_g_per_100g: 4, fat_g_per_100g: 0.2,
  satfat_g_per_100g: null, fiber_g_per_100g: null, sugar_g_per_100g: null, sodium_mg_per_100g: null,
  nutrients: {}, portions: [], source_url: null, attribution: [],
});

describe("foodNameIn", () => {
  it("shows the stored translated name since the visible step", () => {
    const f = food({ ru: "творог", es: "requesón", fr: "quark maigre" });
    expect(foodNameIn(f, "ru")).toBe("творог");
    expect(foodNameIn(f, "es")).toBe("requesón");
    expect(foodNameIn(f, "fr")).toBe("quark maigre");
    expect(foodNameIn(f, "de")).toBe("Quark, mager");
    expect(foodNameIn(f, "en")).toBe("Magerquark");
    expect(foodNameIn(f, "pt")).toBe("Magerquark");
  });
});
