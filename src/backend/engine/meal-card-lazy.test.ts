import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

/** Runs `bun` away from the repo, so no `.env` and no variable of this shell reaches the boot. */
const bootApart = (args: (dir: string) => string[], env: Record<string, string>) => {
  const dir = mkdtempSync(join(tmpdir(), "meal-card-lazy-"));
  try {
    return spawnSync(process.execPath, args(dir), {
      cwd: dir, encoding: "utf8", timeout: 30_000, env: { PATH: process.env.PATH ?? "", ...env },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const server = join(import.meta.dir, "..", "index.ts");

test("booting a demo server loads no renderer module, wherever an eager edge is added", () => {
  const r = bootApart((dir) => {
    const probe = join(dir, "probe.ts");
    writeFileSync(probe, `
      await import(${JSON.stringify(server)});
      const forbidden = Object.keys(require.cache ?? {}).filter((file) =>
        (file.includes("/engine/meal-card") && !file.endsWith("/engine/meal-card-lazy.ts"))
        || file.includes("/node_modules/harfbuzzjs/")
      );
      if (forbidden.length) console.error("share-card renderer loaded at boot: " + forbidden.join(", "));
      process.exit(forbidden.length ? 1 : 0);
    `);
    return [probe, "--demo"];
  }, { EAIT__BACKEND__PORT: "0" });
  expect(r.status, `${r.stdout}\n${r.stderr}`).toBe(0);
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

test("a real server loads the renderer before it opens the database or the listener", () => {
  const r = bootApart((dir) => {
    const broken = join(dir, "broken-renderer.ts");
    writeFileSync(broken, `
      Bun.plugin({ name: "broken-renderer", setup(build) {
        build.onLoad({ filter: /engine\\/meal-card\\.ts$/ }, () => ({
          contents: 'throw new Error("probe: broken renderer")', loader: "ts",
        }));
      } });
    `);
    return ["--preload", broken, server];
  }, {
    // Nothing listens on port 1: a boot that reaches the database first fails on that instead.
    EAIT__BACKEND__DATABASE_URL: "postgres://probe:probe@127.0.0.1:1/probe",
    EAIT__BACKEND__LLM_API_KEY: "probe",
    EAIT__BACKEND__PORT: "0",
  });
  expect(r.status, `${r.stdout}\n${r.stderr}`).not.toBe(0);
  expect(r.stderr).toContain("probe: broken renderer");
});
