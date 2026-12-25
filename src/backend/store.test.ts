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

  it("turns unused banks into one exact date when no live period survives", () => {
    const merged = freeDays(state({ subscriptionExpiresAt: day(-9), bankedDays: 10 }), {
      kind: "merge",
      other: state({ subscriptionExpiresAt: day(-2), bankedDays: 5 }),
      expiresAt: day(-2),
      at: Date.parse(day(0)),
    });
    // One and three days are unused. No live period survives, so the four are a date and no bank.
    expect(merged.bonusUntil).toBe(day(4));
    expect(merged.bankedDays).toBe(0);
    expect(merged.bankedBecameDate).toBe(true);
  });

  it("adds unused banks after the later dated week while it still runs", () => {
    const merged = freeDays(state({ subscriptionExpiresAt: day(-1), bankedDays: 3, bonusUntil: day(5) }), {
      kind: "merge",
      other: state({ subscriptionExpiresAt: day(-1), bankedDays: 2 }),
      expiresAt: day(-1),
      at: Date.parse(day(0)),
    });
    // The first bank still owes three days after the dated week, the second one day after now.
    expect(merged.bonusUntil).toBe(day(9));
    expect(merged.bankedDays).toBe(0);
  });

  it("keeps a part-day bank remainder exact rather than rounding it onto a lapse clock", () => {
    const merged = freeDays(state({ subscriptionExpiresAt: day(-2.9), bankedDays: 5 }), {
      kind: "merge",
      other: state({ subscriptionExpiresAt: day(-1) }),
      expiresAt: day(-1),
      at: Date.parse(day(0)),
    });
    expect(merged.bonusUntil).toBe(day(2.1));
    expect(merged.bankedDays).toBe(0);
  });
});
