import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const lock = readFileSync(new URL("../../bun.lock", import.meta.url), "utf8");

test("every resolved dompurify is out of the GHSA-hrxw-jjj6-2g2j range", () => {
  const found = new Set([...lock.matchAll(/"dompurify@(\d+\.\d+\.\d+)"/g)].map((m) => m[1]!));
  expect([...found].map((v) => `${v} >= 3.5.0: ${Bun.semver.satisfies(v, ">=3.5.0")}`))
    .toEqual([`${[...found][0]} >= 3.5.0: true`]);
});
