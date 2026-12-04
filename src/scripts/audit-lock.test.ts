import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const root = new URL("../../", import.meta.url);
const lock = readFileSync(new URL("bun.lock", root), "utf8");

function atLeast(version: string, minimum: string): boolean {
  const a = version.split(".").map(Number);
  const b = minimum.split(".").map(Number);
  for (let i = 0; i < b.length; i++) {
    const av = a[i] ?? 0;
    const bv = b[i]!;
    if (av !== bv) return av > bv;
  }
  return true;
}

test("dompurify is forced out of the GHSA-hrxw-jjj6-2g2j range", () => {
  const version = lock.match(/"dompurify": \["dompurify@([^"]+)"/)?.[1];
  expect(version).toBeDefined();
  expect(atLeast(version!, "3.5.0")).toBe(true);
});
