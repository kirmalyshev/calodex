import { describe, expect, test } from "bun:test";
import { freeAnalysesLeft } from "./free-analyses.ts";

describe("freeAnalysesLeft (#4622)", () => {
  test("is the one free-analysis count for both clients", () => {
    const cases: Array<{
      name: string;
      sells: boolean;
      profile: Parameters<typeof freeAnalysesLeft>[0];
      expected: number;
    }> = [
      { name: "null profile", sells: true, profile: null, expected: 0 },
      { name: "undefined profile", sells: true, profile: undefined, expected: 0 },
      { name: "entitled", sells: true, profile: { entitlement: { active: true }, limits: { freeAnalysesLeft: 3 } }, expected: 0 },
      { name: "not selling", sells: false, profile: { entitlement: { active: false }, limits: { freeAnalysesLeft: 3 } }, expected: 0 },
      { name: "negative count", sells: true, profile: { entitlement: { active: false }, limits: { freeAnalysesLeft: -2 } }, expected: 0 },
      { name: "missing limits", sells: true, profile: { entitlement: { active: false } }, expected: 0 },
      { name: "zero count", sells: true, profile: { entitlement: { active: false }, limits: { freeAnalysesLeft: 0 } }, expected: 0 },
      { name: "positive count", sells: true, profile: { entitlement: { active: false }, limits: { freeAnalysesLeft: 3 } }, expected: 3 },
    ];
    for (const c of cases) expect(freeAnalysesLeft(c.profile, c.sells), c.name).toBe(c.expected);
  });
});
