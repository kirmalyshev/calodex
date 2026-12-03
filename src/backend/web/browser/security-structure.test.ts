// The browser suite's own budget rules. A spec that signs in two accounts pays for two front-door
// walks inside one test timeout; the regression is that budget being silently removed again.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

test("the two-account thread-isolation walk declares the slow-test budget", () => {
  const source = readFileSync(new URL("./security.pw.ts", import.meta.url), "utf8");
  const walk = source.match(/test\("one account's thread is invisible to another"[\s\S]*?\n\}\);/);
  expect(walk).not.toBeNull();
  expect(walk![0]).toContain("test.slow()");
});
