// One mechanism counts a day (Kirill, 21 Dec): `dayCalories` in budget.ts. This fails on a second one.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { dayMathIn } from "./day-calories.fixture.ts";

const SRC = join(import.meta.dir, "..");
/** The calculation, the floor it stands on, and the one reader of the rows it takes. */
const OWNERS = new Set(["shared/budget.ts", "shared/targets.ts", "backend/engine/day-ledger.ts", "shared/day-calories.fixture.ts"]);
/** Not a day: the plan's own bars (burn − target), and one item's edit inside its meal. */
const NOT_A_DAY = new Set(["shared/plan-reveal.ts", "shared/meal-edit.ts"]);

test("the pattern finds the calculations that were deleted, and leaves reads alone", () => {
  for (const line of [
    "const rest = explainTargets(profile).targets.kcal - logged.totals.kcal;",
    "left: day === null ? null : day.targets.kcal - day.totals.kcal,",
    "const overBy = i.totals.kcal - i.targets.kcal;",
    "Math.max(0, targets.kcal - eaten)",
    "Math.round(d.kcal - targets.kcal)",
    "explainTargets(profile, now, { activeKcal: 1, yesterdayEaten: 2 })",
  ]) expect(dayMathIn(line), line).toHaveLength(1);
  for (const line of [
    "eaten: n(calories.eaten), plan: n(calories.target),",
    "const delta = Math.round(targets.kcal - basis.tdee);",
    "// left is targets.kcal - totals.kcal",
  ]) expect(dayMathIn(line), line).toEqual([]);
});

test("no surface counts a day's calories by itself", () => {
  const found: string[] = [];
  for (const f of new Bun.Glob("{shared,backend,frontend}/**/*.ts").scanSync(SRC)) {
    if (/\.test\.ts$|\.pw\.ts$|node_modules/.test(f) || OWNERS.has(f) || NOT_A_DAY.has(f)) continue;
    for (const l of dayMathIn(readFileSync(join(SRC, f), "utf8"))) found.push(`${f}: ${l}`);
  }
  expect(found).toEqual([]);
});
