import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  DEFAULT_EXAMPLE_TABLE, EXAMPLE_SEED_PHOTOS, LANGS_READY, exampleFor, localizedGaps, validateExampleTable,
  type ExampleTable,
} from "./index.ts";

const copy = (): ExampleTable => structuredClone(DEFAULT_EXAMPLE_TABLE);

describe("the example meal (#4021)", () => {
  it("serves the country's row, and the default for a country with none", () => {
    expect(exampleFor(DEFAULT_EXAMPLE_TABLE, "br", "pt-BR").title).toBe("Prato feito");
    expect(exampleFor(DEFAULT_EXAMPLE_TABLE, "br", "pt-BR").key).toBe("br");
    expect(exampleFor(DEFAULT_EXAMPLE_TABLE, "th", "th").title).toBe("ข้าวกะเพราไก่ไข่ดาว");
    expect(exampleFor(DEFAULT_EXAMPLE_TABLE, "de", "de").title).toBe("Schnitzel, Kartoffel, Salat");
    const fallback = exampleFor(DEFAULT_EXAMPLE_TABLE, "fr", "en");
    expect(fallback.key).toBe("default");
    expect(fallback.title).toBe("Salmon, rice, greens");
    expect(exampleFor(DEFAULT_EXAMPLE_TABLE, null, "en").key).toBe("default");
    expect(exampleFor(DEFAULT_EXAMPLE_TABLE, "other", "en").key).toBe("default");
  });

  it("draws the board's numbers, and the flags in the verdict copy's words", () => {
    const salmon = exampleFor(DEFAULT_EXAMPLE_TABLE, "us", "en");
    expect([salmon.kcal, salmon.protein_g, salmon.carbs_g, salmon.fat_g]).toEqual([540, 34, 48, 23]);
    expect(salmon.items).toEqual([
      { name: "Salmon", grams: 140, kcal: 290 },
      { name: "Rice", grams: 150, kcal: 195 },
      { name: "Broccoli", grams: 90, kcal: 55 },
    ]);
    expect(salmon.flags.map((f) => f.label)).toEqual(["Calories high", "Saturated fat high"]);
    expect(exampleFor(DEFAULT_EXAMPLE_TABLE, "de", "de").flags.map((f) => f.label)).toEqual(["Kalorien hoch"]);
  });

  it("falls back to English per key, never per meal", () => {
    const t = copy();
    t.default.items[0]!.name = { en: "Salmon" };
    const served = exampleFor(t, null, "fr");
    expect(served.items[0]!.name).toBe("Salmon");
    expect(served.items[1]!.name).not.toBe("Rice");
  });

  it("seeds a valid table, its words in every language the product renders", () => {
    expect(validateExampleTable(DEFAULT_EXAMPLE_TABLE)).toEqual([]);
    expect(localizedGaps({ DEFAULT_EXAMPLE_TABLE }, LANGS_READY)).toEqual([]);
  });

  it("names each seed photo by the sha256 of the file the backend serves for it", () => {
    for (const [sha, file] of Object.entries(EXAMPLE_SEED_PHOTOS)) {
      const bytes = readFileSync(new URL(`./assets/img/${file}`, import.meta.url));
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(sha);
    }
    for (const meal of Object.values(DEFAULT_EXAMPLE_TABLE)) expect(EXAMPLE_SEED_PHOTOS[meal!.photo]).toBeDefined();
  });

  describe("the admin's write is refused when", () => {
    const errs = (t: unknown, known?: ReadonlySet<string>) => validateExampleTable(t, known);

    it("has no default row, or a row for no country", () => {
      const t = copy() as Partial<ExampleTable>;
      delete t.default;
      expect(errs(t).join()).toContain("default");
      expect(errs({ ...copy(), xx: copy().default }).join()).toContain("xx");
      expect(errs({ ...copy(), other: copy().default }).join()).toContain("other");
      expect(errs(null).length).toBeGreaterThan(0);
    });

    it("a string has no English", () => {
      const t = copy();
      (t.default.title as Record<string, string>) = { fr: "Saumon" };
      expect(errs(t).join()).toContain("default.title");
    });

    it("a string in any language is empty or only spaces", () => {
      const t = copy();
      t.default.title = { ...t.default.title, fr: "   " };
      t.default.items[0]!.name = { ...t.default.items[0]!.name, de: "" };
      const e = errs(t).join();
      expect(e).toContain("default.title.fr");
      expect(e).toContain("default.items[0].name.de");
    });

    it("a string is longer than 200 characters", () => {
      const t = copy();
      t.default.alt = { ...t.default.alt, fr: "x".repeat(201) };
      expect(errs(t).join()).toContain("default.alt.fr");
      t.default.alt.fr = "x".repeat(200);
      expect(errs(t)).toEqual([]);
    });

    it("the items are not 1 to 5, or a gram or a kcal is not positive", () => {
      const t = copy();
      t.default.items = [];
      expect(errs(t).join()).toContain("items");
      const six = copy();
      six.default.items = Array.from({ length: 6 }, () => ({ grams: 10, kcal: 90, name: { en: "x" } }));
      expect(errs(six).join()).toContain("items");
      const zero = copy();
      zero.default.items[0]!.grams = 0;
      expect(errs(zero).join()).toContain("grams");
    });

    it("the kcal is more than 5 away from the items' sum", () => {
      const t = copy();
      t.default.kcal = 546;
      expect(errs(t).join()).toContain("kcal");
      t.default.kcal = 545;
      expect(errs(t)).toEqual([]);
    });

    it("a flag is not a verdict dimension", () => {
      const t = copy();
      (t.default.flags as string[]) = ["sugar"];
      expect(errs(t).join()).toContain("sugar");
    });

    it("the photo is not an asset the server holds", () => {
      const t = copy();
      t.default.photo = "a".repeat(64);
      expect(errs(t, new Set()).join()).toContain("photo");
      expect(errs(t, new Set(["a".repeat(64)]))).toEqual([]);
      t.default.photo = "salmon.webp";
      expect(errs(t).join()).toContain("photo");
    });

    it("any string, in any language, makes a claim", () => {
      const t = copy();
      t.default.alt = { en: "Salmon, rice and broccoli", de: "Garantierter Gewichtsverlust" };
      expect(errs(t).join()).toContain("guarantee");
      const free = copy();
      free.default.title = { en: "Free forever" };
      expect(errs(free).join()).toContain("free");
    });
  });
});
