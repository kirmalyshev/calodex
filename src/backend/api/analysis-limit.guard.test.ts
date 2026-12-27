// One function takes the per-address analysis allowance (#1375): `analysisGate` in
// `api/ratelimit.ts`. Every billed road — the photo routes, the chat turns, the queued meal
// update, the web page's `say`/`photo` — asks it, so the paid-account exemption is one rule and
// not one per road. This fails on a second taker.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..", "..");
/** The gate and the tests that talk about it. */
const OWNERS = new Set(["backend/api/ratelimit.ts"]);
/** A bucket literal reaching a limiter: `"analysis"` / `"typed"` as an argument, or `analysis:`/`typed:` as a key prefix. */
const bucket = /["'`,]\s*["'`](?:analysis|typed)["'`,]|["'`](?:analysis|typed):/;

test("only the shared gate takes the analysis or the typed bucket", () => {
  const found: string[] = [];
  for (const f of new Bun.Glob("backend/**/*.ts").scanSync(SRC)) {
    if (/\.test\.ts$|\.pw\.ts$|node_modules/.test(f) || OWNERS.has(f)) continue;
    readFileSync(join(SRC, f), "utf8").split("\n").forEach((l, i) => {
      if (bucket.test(l)) found.push(`${f}:${i + 1}: ${l.trim()}`);
    });
  }
  expect(found).toEqual([]);
});
