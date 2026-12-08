import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const retired = "sp" + "ud";
const needle = new RegExp(retired, "i");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

test("no source names the retired mascot", () => {
  const root = join(import.meta.dir, "..");
  const offenders = files(root).filter((path) => needle.test(readFileSync(path, "utf8")));
  expect(offenders).toEqual([]);
});
