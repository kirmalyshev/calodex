import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// #4625: the web queue writes a job's state only through `move` (src/shared/photo-queue.ts).
// Creation literals (`state: "reading"` in a new job object) are the `new` rows and stay.
const src = readFileSync(join(import.meta.dir, "..", "queue.ts"), "utf8");

describe("web photo queue moves", () => {
  test("no direct assignment to a job's state outside move()", () => {
    const direct = src.split("\n").filter((l) => /\.state\s*=(?!=)/.test(l));
    expect(direct).toEqual([]);
  });

  test("every move goes through move()", () => {
    expect(src.match(/\bmove\(/g)?.length ?? 0).toBe(7);
  });
});
