import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lazyMealCard } from "./meal-card-lazy.ts";
import type { EngineDeps } from "./deps.ts";

const deps = {} as EngineDeps;

test("the share-card renderer is not imported until a card is asked for, and is imported once", async () => {
  let loads = 0;
  let calls = 0;
  const mealCard = lazyMealCard(async () => {
    loads++;
    return {
      mealCard: async () => {
        calls++;
        return null;
      },
    };
  });

  expect(loads).toBe(0);
  expect(await mealCard(deps, "user", "meal", "post")).toBeNull();
  expect(loads).toBe(1);
  expect(calls).toBe(1);
  expect(await mealCard(deps, "user", "meal", "post")).toBeNull();
  expect(loads).toBe(1);
  expect(calls).toBe(2);
});

test("the engine surface has no value edge into the renderer module", () => {
  const index = readFileSync(join(import.meta.dir, "index.ts"), "utf8");
  const valueEdges = index.match(/(?:import|export)\s+(?!type\b)[^;]*from\s+["']\.\/meal-card\.ts["']/g) ?? [];
  expect(valueEdges).toEqual([]);
});
