import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { kcalNumbers } from "../../shared/lang.ts";

const source = (name: string): string => readFileSync(join(import.meta.dir, "..", name), "utf8");

const groupedKcalInvocations = (src: string): string[] => {
  const aliases = [...src.matchAll(/const\s+(\w+)\s*=\s*(?:numbers|wholeNumbers)\((?:o\.)?lang\)/g)].map((m) => m[1]!);
  return aliases.flatMap((alias) => [
    ...src.matchAll(new RegExp(`\\b${alias}\\([^\\n)]*(?:kcal|Kcal)[^\\n)]*\\)`, "g")),
  ].map((m) => m[0]));
};

describe("every kcal figure is ungrouped (calodex_app#4747)", () => {
  test("the formatter itself never groups thousands, including in grouping locales", () => {
    expect(kcalNumbers("en")(1837)).toBe("1837");
    expect(kcalNumbers("de")(1837)).toBe("1837");
    expect(kcalNumbers("fr")(1837)).toBe("1837");
  });

  for (const name of ["screens/numbers.ts", "screens/food-search.ts", "screens/you.ts"]) {
    test(`${name} routes every kcal figure through it`, () => {
      const src = source(name);
      expect(src).toContain("kcalNumbers");
      expect(groupedKcalInvocations(src)).toEqual([]);
    });
  }
});
