import { LANGS } from "./types.ts";
import { describe, expect, it } from "bun:test";
import { LANGS_READY } from "./lang.ts";
import { formatMealShareText } from "./meal-share.ts";

describe("formatMealShareText", () => {
  it("formats dish, kcal, P/F/C and the sharer's referral link on one line", () => {
    const out = formatMealShareText({
      name: "Salmon, rice, greens",
      kcal: 540,
      protein_g: 34,
      fat_g: 23,
      carbs_g: 48,
      link: "https://calodex.app/r/K7M2QD",
    }, "en");
    expect(out).toBe("Salmon, rice, greens — 540kcal · P 34 · F 23 · C 48 · https://calodex.app/r/K7M2QD");
    expect(out).not.toContain("\n");
  });

  it("names the portions basis after kcal when the figures are not the logged plate", () => {
    const out = formatMealShareText({
      name: "Salmon, rice, greens",
      kcal: 142,
      protein_g: 9,
      fat_g: 6,
      carbs_g: 13,
      basis: "per 100 g",
      link: "https://calodex.app/r/K7M2QD",
    }, "en");
    expect(out).toBe("Salmon, rice, greens — 142kcal · per 100 g · P 9 · F 6 · C 13 · https://calodex.app/r/K7M2QD");
  });

  it("omits the link cleanly when empty, whitespace or undefined", () => {
    const base = {
      name: "Salmon, rice, greens",
      kcal: 540,
      protein_g: 34,
      fat_g: 23,
      carbs_g: 48,
    };
    const expected = "Salmon, rice, greens — 540kcal · P 34 · F 23 · C 48";
    expect(formatMealShareText({ ...base, link: "" }, "en")).toBe(expected);
    expect(formatMealShareText({ ...base, link: "   " }, "en")).toBe(expected);
    expect(formatMealShareText(base, "en")).toBe(expected);
  });

  it("rounds fractional kcal and macro figures and leaves kcal ungrouped", () => {
    const out = formatMealShareText({
      name: "Pasta bake",
      kcal: 1249.6,
      protein_g: 34.4,
      fat_g: 22.5,
      carbs_g: 108.49,
      link: "  https://calodex.app/r/K7M2QD  ",
    }, "en");
    expect(out).toBe("Pasta bake — 1250kcal · P 34 · F 23 · C 108 · https://calodex.app/r/K7M2QD");
  });

  it("omits the dish prefix cleanly when the name is blank", () => {
    expect(formatMealShareText({
      name: "   ",
      kcal: 420,
      protein_g: 20,
      fat_g: 15,
      carbs_g: 50,
      link: "https://calodex.app/r/K7M2QD",
    }, "en")).toBe("420kcal · P 20 · F 15 · C 50 · https://calodex.app/r/K7M2QD");

    expect(formatMealShareText({
      name: "",
      kcal: 420,
      protein_g: 20,
      fat_g: 15,
      carbs_g: 50,
    }, "en")).toBe("420kcal · P 20 · F 15 · C 50");
  });

  it("formats in Russian with Cyrillic kcal and Б/Ж/У", () => {
    const out = formatMealShareText({
      name: "Лосось, рис, зелень",
      kcal: 540,
      protein_g: 34,
      fat_g: 23,
      carbs_g: 48,
      link: "https://calodex.app/r/K7M2QD",
    }, "ru");
    expect(out).toBe("Лосось, рис, зелень — 540ккал · Б 34 · Ж 23 · У 48 · https://calodex.app/r/K7M2QD");
  });

  it("produces one clean line with no leftover placeholders in every shipped language", () => {
    for (const lang of LANGS_READY) {
      const out = formatMealShareText({
        name: "Salmon",
        kcal: 540,
        protein_g: 34,
        fat_g: 23,
        carbs_g: 48,
        basis: "per portion · 1 of 4",
        link: "https://calodex.app/r/K7M2QD",
      }, lang);
      expect(out, lang).not.toContain("{");
      expect(out, lang).not.toContain("}");
      expect(out, lang).not.toContain("\n");
      expect(out, lang).toContain("540");
      expect(out, lang).toContain("34");
      expect(out, lang).toContain("23");
      expect(out, lang).toContain("48");
      expect(out, lang).toContain("per portion · 1 of 4");
      expect(out, lang).toContain("https://calodex.app/r/K7M2QD");
    }
  });
});

it("carries no calorie figure in any language when kcal is absent", () => {
  for (const lang of LANGS) {
    for (const basis of [undefined, "per 100 g"]) {
      const out = formatMealShareText({ name: "Dish", protein_g: 34, fat_g: 23, carbs_g: 48, basis }, lang);
      expect(out, lang).not.toMatch(/kcal|ккал|\{/i);
      expect(out, lang).toContain("34");
      if (basis) expect(out, lang).toContain(basis);
    }
  }
});
