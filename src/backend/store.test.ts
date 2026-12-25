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

  it("carries the elapsed days once when unused banks move onto a surviving lapse clock", () => {
    const merged = freeDays(state({ subscriptionExpiresAt: day(-9), bankedDays: 10 }), {
      kind: "merge",
      other: state({ subscriptionExpiresAt: day(-2), bankedDays: 5 }),
      expiresAt: day(-2),
      at: Date.parse(day(0)),
    });
    // One and three days are unused; the stored six are those four plus the two days the surviving
    // clock has already run, so `referralBonusEnd` ends the access four days from now.
    expect(merged.bankedDays).toBe(6);
  });

  it("does not carry elapsed days while a dated week still runs", () => {
    const merged = freeDays(state({ bankedDays: 3, bonusUntil: day(5) }), {
      kind: "merge",
      other: state({ bankedDays: 2 }),
      expiresAt: day(-1),
      at: Date.parse(day(0)),
    });
    expect(merged.bonusUntil).toBe(day(5));
    expect(merged.bankedDays).toBe(5);
  });
});
