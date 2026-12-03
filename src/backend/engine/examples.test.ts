import { describe, expect, it, spyOn } from "bun:test";
import { DEFAULT_EXAMPLE_TABLE, type ExampleTable } from "@eait/shared";
import { onboardingExamples, saveOnboardingExamples } from "./examples.ts";

// A store whose row can change without its version moving: a hand edit, or a delete and re-insert.
const depsOver = (rows: { table: ExampleTable; version: number }[]) => {
  let i = 0;
  return { store: { getOnboardingExamples: async () => rows[Math.min(i++, rows.length - 1)]! } } as never;
};

describe("the stored example table on the read (#4021)", () => {
  it("checks a row whose content changed under the same version, and refuses the bad one", async () => {
    const bad = {} as ExampleTable;
    const deps = depsOver([{ table: DEFAULT_EXAMPLE_TABLE, version: 1 }, { table: bad, version: 1 }]);
    const err = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await onboardingExamples(deps)).table).toBe(DEFAULT_EXAMPLE_TABLE);
      const second = await onboardingExamples(deps);
      expect(second.table).toBe(DEFAULT_EXAMPLE_TABLE); // the seed, not the unchecked `{}`
      expect(err.mock.calls.filter((c) => String(c[0]).includes("onboarding_examples:")).length).toBe(1);
    } finally { err.mockRestore(); }
  });

  it("refuses a save at the last version Postgres can bump", async () => {
    const r = await saveOnboardingExamples({} as never, DEFAULT_EXAMPLE_TABLE, 2147483647);
    expect(r.ok).toBe(false);
  });
});
