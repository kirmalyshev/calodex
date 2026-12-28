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
    expect(merged.grants).toBe("to-date");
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

// calodex#1347: a subscription notice already over when written, and later than the moment the
// bank started to run, does not restart the bank — used free days are not given a second time.
// What the bank still owes becomes a date (the row-end rule's shape); every other case is
// unchanged.
describe("freeDays subscription notices that arrive already over", () => {
  const at0 = Date.parse(day(0));
  const late = (expiresAt: string) => ({ kind: "subscription" as const, expiresAt, at: at0 });

  it("folds a bank the later end re-dates into the end it already had", () => {
    // End day -2, a bank of 6 running to day 4 — two days of it spent when the notice lands.
    // The new end (-1) would re-describe the bank as running to day 5: one day given twice.
    const r = freeDays(state({ subscriptionExpiresAt: day(-2), bankedDays: 6 }), late(day(-1)));
    expect(r.bonusUntil).toBe(day(4));
    expect(r.bankedDays).toBe(0);
    expect(r.grants).toBe("to-date");
  });

  it("folds a fully spent bank to the date it ran out, inventing nothing", () => {
    // The bank ran -9 → -3 and is gone; a notice ending -1 would re-run all six days from it.
    const r = freeDays(state({ subscriptionExpiresAt: day(-9), bankedDays: 6 }), late(day(-1)));
    expect(r.bonusUntil).toBe(day(-3));
    expect(r.bankedDays).toBe(0);
    expect(r.grants).toBe("to-date");
  });

  it("runs the bank from the dated week when that is the later start", () => {
    // End -9, dated week to -5, bank of 6: the bank runs from the week, ending day 1.
    const r = freeDays(state({ subscriptionExpiresAt: day(-9), bonusUntil: day(-5), bankedDays: 6 }), late(day(-1)));
    expect(r.bonusUntil).toBe(day(1));
    expect(r.bankedDays).toBe(0);
    expect(r.grants).toBe("to-date");
  });

  it("folds when the new end is exactly now — already over, not live", () => {
    const r = freeDays(state({ subscriptionExpiresAt: day(-2), bankedDays: 6 }), late(day(0)));
    expect(r.bonusUntil).toBe(day(4));
    expect(r.bankedDays).toBe(0);
    expect(r.grants).toBe("to-date");
  });

  it("leaves the bank alone when a live period is ended early — it runs from the new end", () => {
    const r = freeDays(state({ subscriptionExpiresAt: day(30), bankedDays: 6 }), late(day(-1)));
    expect(r.bonusUntil).toBeNull();
    expect(r.bankedDays).toBe(6);
    expect(r.grants).toBe("stay");
  });

  it("leaves the bank alone when the new end is at or before the stored one", () => {
    const r = freeDays(state({ subscriptionExpiresAt: day(-2), bankedDays: 6 }), late(day(-3)));
    expect(r.bonusUntil).toBeNull();
    expect(r.bankedDays).toBe(6);
    expect(r.grants).toBe("stay");
  });

  it("leaves the bank alone when no subscription end was ever stored", () => {
    const r = freeDays(state({ bankedDays: 6 }), late(day(-1)));
    expect(r.bonusUntil).toBeNull();
    expect(r.bankedDays).toBe(6);
    expect(r.grants).toBe("stay");
  });

  it("folds once: a second late notice finds no bank to fold", () => {
    const first = freeDays(state({ subscriptionExpiresAt: day(-2), bankedDays: 6 }), late(day(-1)));
    const second = freeDays(
      { subscriptionExpiresAt: day(-1), bonusUntil: first.bonusUntil, bankedDays: first.bankedDays },
      late(day(-0.5)),
    );
    expect(second.bonusUntil).toBe(day(4));
    expect(second.bankedDays).toBe(0);
    expect(second.grants).toBe("stay");
  });

  it("banks only what the folded date still owes when a live period arrives after", () => {
    const r = freeDays(
      { subscriptionExpiresAt: day(-1), bonusUntil: day(4), bankedDays: 0 },
      { kind: "subscription", expiresAt: day(30), at: at0 },
    );
    expect(r.bonusUntil).toBeNull();
    expect(r.bankedDays).toBe(4);
    expect(r.grants).toBe("to-bank");
  });
});
