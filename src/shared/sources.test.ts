// The sources the meal result cites (calodex_app#4013, App Review 1.4.1). Each source names the
// constants it `backs`; this file pins every one of those to the value the source states, so a
// number that moves without its source moving is red here before it ships.
//
// `targets.ts` is a published promise and is not edited for this: its module-private consts
// (`PROTEIN_PER_KG`, `SATFAT_CAP_LDL_G`, `SODIUM_CAP_KIDNEYS_MG`, the 0.3 fat share) are read as
// SOURCE TEXT, and what it already exports is imported.

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HEALTH_SCORE } from "./scores.ts";
import { FOOD_SOURCES } from "./foods.ts";
import { FOOD_TABLES, HEALTH_SOURCES, SOURCE_TOPICS } from "./sources.ts";
import { KCAL_FLOOR, KCAL_PER_KG, basalMetabolicRateAtAge } from "./targets.ts";
import type { Profile } from "./types.ts";

const TARGETS = readFileSync(join(import.meta.dir, "targets.ts"), "utf8");
const constInTargets = (name: string): number => {
  const m = TARGETS.match(new RegExp(`^const ${name} = ([0-9.]+);`, "m"));
  if (!m) throw new Error(`targets.ts has no "const ${name} = <number>;" line`);
  return Number(m[1]);
};
const part = (factor: string) => HEALTH_SCORE.parts.find((p) => p.factor === factor)!;

/** Every key a source may back, and the check that its value is still what the source states. */
const PINNED: Record<string, () => void> = {
  // Mifflin 1990: 10·kg + 6.25·cm − 5·age + 5 (men) / −161 (women).
  basalMetabolicRate: () => {
    const p = { sex: "male", height_cm: 175, weight_kg: 70 } as Profile;
    expect(basalMetabolicRateAtAge(p, 30)).toBe(1649);
    expect(basalMetabolicRateAtAge({ ...p, sex: "female" }, 30)).toBe(1483);
  },
  // NHLBI 1998: 1,000–1,200 kcal for women, 1,200–1,600 for men.
  KCAL_FLOOR: () => {
    expect(KCAL_FLOOR.female).toBe(1200);
    expect(KCAL_FLOOR.male).toBeGreaterThanOrEqual(1200);
    expect(KCAL_FLOOR.male).toBeLessThanOrEqual(1600);
  },
  // Wishnofsky 1958: 3,500 kcal per lb, about 7,700 per kg.
  KCAL_PER_KG: () => expect(KCAL_PER_KG).toBe(7700),
  // Morton 2018: 1.6 g/kg/day.
  PROTEIN_PER_KG: () => expect(constInTargets("PROTEIN_PER_KG")).toBe(1.6),
  // WHO healthy diet: total fat under 30 % of energy.
  FAT_SHARE: () => expect(TARGETS).toMatch(/\(kcal \* 0\.3\) \/ 9/),
  // WHO healthy diet: saturated fat under 10 % of energy — the score's no-penalty band.
  "HEALTH_SCORE.satfat": () => expect(part("satfat").bands[0]).toEqual({ lte: 10, points: 0 }),
  // AHA: 5–6 % of energy, about 13 g at 2,000 kcal.
  SATFAT_CAP_LDL_G: () => expect(constInTargets("SATFAT_CAP_LDL_G")).toBe(13),
  // WHO 2012 and KDIGO 2021: under 2 g sodium a day.
  SODIUM_CAP_KIDNEYS_MG: () => expect(constInTargets("SODIUM_CAP_KIDNEYS_MG")).toBe(2000),
  // WHO 2012's 2 g at 2,000 kcal is 100 mg per 100 kcal — the score's no-penalty band.
  "HEALTH_SCORE.salt": () => {
    expect(part("salt").perKcal).toBe(100);
    expect(part("salt").bands[0]).toEqual({ lte: 100, points: 0 });
  },
  // IOM 2005: 14 g per 1,000 kcal, i.e. 1.4 g per 100 kcal; the score's top band asks at least that.
  "HEALTH_SCORE.fibre": () => {
    expect(part("fibre").perKcal).toBe(100);
    expect(part("fibre").bands[0]!.gte).toBeGreaterThanOrEqual(1.4);
  },
};

describe("HEALTH_SOURCES", () => {
  it("links every source over https", () => {
    for (const s of HEALTH_SOURCES) expect(s.url, s.id).toMatch(/^https:\/\/[^\s]+$/);
  });

  it("has unique ids and a citation for each", () => {
    expect(new Set(HEALTH_SOURCES.map((s) => s.id)).size).toBe(HEALTH_SOURCES.length);
    for (const s of HEALTH_SOURCES) expect(s.cite.length, s.id).toBeGreaterThan(10);
  });

  it("backs only constants this test pins, and every pinned value still matches its source", () => {
    for (const s of HEALTH_SOURCES) {
      expect(s.backs.length, s.id).toBeGreaterThan(0);
      for (const key of s.backs) {
        expect(Object.keys(PINNED), `${s.id} backs ${key}`).toContain(key);
        PINNED[key]!();
      }
    }
  });

  it("cites every pinned constant at least once", () => {
    const backed = new Set(HEALTH_SOURCES.flatMap((s) => s.backs));
    for (const key of Object.keys(PINNED)) expect([...backed], key).toContain(key);
  });

  it("places every source under a topic, and names only real sources there", () => {
    const ids = new Set(HEALTH_SOURCES.map((s) => s.id));
    const placed = new Set(Object.values(SOURCE_TOPICS).flat());
    for (const id of placed) expect([...ids], id).toContain(id);
    for (const id of ids) expect([...placed], id).toContain(id);
  });

  it("names every published food table, and not fooddb's own recipes", () => {
    expect(FOOD_TABLES.length).toBe(Object.keys(FOOD_SOURCES).length - 1);
    expect(FOOD_TABLES).toContain("USDA FoodData Central");
    expect(FOOD_TABLES).not.toContain(FOOD_SOURCES.recipe!.name);
  });
});
