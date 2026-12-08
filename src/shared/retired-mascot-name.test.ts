import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const retired = "sp" + "ud";
const needle = new RegExp(retired, "i");

test("no source names the retired mascot", () => {
  const repo = join(import.meta.dir, "..", "..");
  const tracked = execFileSync("git", ["ls-files", "-z", "src"], { cwd: repo, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
  const offenders = tracked.filter((path) => {
    if (needle.test(path)) return true;
    const bytes = readFileSync(join(repo, path));
    return !bytes.includes(0) && needle.test(bytes.toString("utf8"));
  });
  expect(offenders).toEqual([]);
});
