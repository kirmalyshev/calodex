import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lazyMealCard, preloadMealCardAtBoot } from "./meal-card-lazy.ts";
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

test("importing the engine loads no renderer module, wherever an eager edge is added", () => {
  const dir = mkdtempSync(join(tmpdir(), "meal-card-lazy-"));
  try {
    const probe = join(dir, "probe.ts");
    const engine = join(import.meta.dir, "index.ts");
    writeFileSync(probe, `
      await import(${JSON.stringify(engine)});
      const forbidden = Object.keys(require.cache ?? {}).filter((file) =>
        (file.includes("/engine/meal-card") && !file.endsWith("/engine/meal-card-lazy.ts"))
        || file.includes("/node_modules/harfbuzzjs/")
      );
      if (forbidden.length) {
        console.error("share-card renderer loaded at engine import: " + forbidden.join(", "));
        process.exit(1);
      }
    `);
    const r = spawnSync("bun", [probe], { encoding: "utf8" });
    expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a real server preloads the renderer at boot, and its failure refuses boot", async () => {
  let loads = 0;
  await expect(preloadMealCardAtBoot(false, async () => {
    loads++;
    throw new Error("missing harfbuzz.wasm");
  })).rejects.toThrow("missing harfbuzz.wasm");
  expect(loads).toBe(1);
});

test("a demo server skips the renderer preload", async () => {
  let loads = 0;
  await preloadMealCardAtBoot(true, async () => {
    loads++;
  });
  expect(loads).toBe(0);
});

test("the composition root awaits the boot preload decision", () => {
  const index = readFileSync(join(import.meta.dir, "..", "index.ts"), "utf8");
  expect(index).toContain("await preloadMealCardAtBoot(demo)");
});
