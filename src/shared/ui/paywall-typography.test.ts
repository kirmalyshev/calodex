import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PAYWALL_PLAN_TYPE } from "./paywall-typography.ts";

test("Paywall A plan typography is the board's and carries no design-system dependency", () => {
  expect(PAYWALL_PLAN_TYPE).toEqual({ titleSize: 26, nameWeight: 400 });
  expect(readFileSync(join(import.meta.dir, "../design.ts"), "utf8")).not.toContain("PAYWALL_PLAN_TYPE");
  expect(readFileSync(join(import.meta.dir, "../index.ts"), "utf8")).not.toContain("paywall-typography");
});
