// The pure store decisions whose inputs the Store port cannot always reach.

import { describe, expect, it } from "bun:test";
import { freeDays, type FreeDaysState } from "./store.ts";

const day = (n: number) => new Date(Date.UTC(2026, 9, 10 + n)).toISOString();
const state = (over: Partial<FreeDaysState>): FreeDaysState => ({
  subscriptionExpiresAt: null,
  bonusUntil: null,
  bankedDays: 0,
  ...over,
});

describe("freeDays merge", () => {
  it("keeps only the later of two dated weeks when a live period arrives", () => {
    const merged = freeDays(state({ bonusUntil: day(7) }), {
      kind: "merge",
      other: state({ bonusUntil: day(14) }),
      expiresAt: day(30),
      at: Date.parse(day(0)),
    });
    expect(merged.bonusUntil).toBeNull();
    expect(merged.bankedDays).toBe(14);
  });

  it("keeps only the later of two dated weeks as a date when no live period arrives", () => {
    const merged = freeDays(state({ bonusUntil: day(7) }), {
      kind: "merge",
      other: state({ bonusUntil: day(14) }),
      expiresAt: null,
      at: Date.parse(day(0)),
    });
    expect(merged.bonusUntil).toBe(day(14));
    expect(merged.bankedDays).toBe(0);
  });
});
