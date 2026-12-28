// The ONE referral-reward decision both stores ask (#1381): a payment or a refund names a friend,
// and the pure decider answers what the grant row becomes, where the days move, and the port's
// boolean. The stores only fetch the view and write the answer — no day arithmetic of their own
// (the guard at the end fails if `make_interval`/`greatest`/`DAY_MS` ever returns to them).

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import {
  decideReferralReward, freeDays, REFERRAL_GRANT_TRANSITIONS,
  type FreeDaysState, type ReferralRewardView,
} from "./store.ts";

const NOW = Date.parse("2027-01-01T00:00:00.000Z");
const day = (n: number, from = NOW) => new Date(from + n * 86_400_000).toISOString();

const free = (over: Partial<FreeDaysState> = {}): FreeDaysState => ({
  subscriptionExpiresAt: null,
  bonusUntil: null,
  bankedDays: 0,
  ...over,
});

const view = (over: Partial<ReferralRewardView> = {}): ReferralRewardView => ({
  friend: { referredBy: "R", referredAtMs: Date.parse(day(-7)) },
  grant: null,
  refunded: false,
  subscriptionTaken: false,
  referrer: { R: free() },
  now: NOW,
  ...over,
});

const pay = (over: Partial<Extract<Parameters<typeof decideReferralReward>[1], { kind: "payment" }>> = {}) => ({
  kind: "payment" as const,
  eventAt: day(0), days: 7, transactionId: "tx-1", originalTransactionId: "orig-1",
  ...over,
});

const refund = (transactionId = "tx-1") => ({ kind: "refund" as const, transactionId });

describe("decideReferralReward: payment", () => {
  it("no friend is nothing", () => {
    const d = decideReferralReward(view({ friend: null }), pay());
    expect(d).toEqual({ outcome: "nothing", applied: false, writes: { refund: null, grant: null, freeDays: null, relabelBanked: false } });
  });

  it("a friend nobody referred is nothing", () => {
    const d = decideReferralReward(view({ friend: { referredBy: null, referredAtMs: null } }), pay());
    expect(d.outcome).toBe("nothing");
    expect(d.applied).toBe(false);
  });

  it("a first payment grants — unpaid referrer gets the dated week from now", () => {
    const d = decideReferralReward(view(), pay({ days: 7 }));
    expect(d.outcome).toBe("grant");
    expect(d.applied).toBe(true);
    expect(d.writes.grant).toMatchObject({ kind: "insert-live", referrerId: "R", bucket: "bonus", days: 7 });
    expect(d.writes.freeDays).toMatchObject({ accountId: "R", state: { bonusUntil: day(7), bankedDays: 0, grants: "stay" } });
    expect(d.writes.relabelBanked).toBe(false);
  });

  it("a paying referrer banks the days behind the live period", () => {
    const d = decideReferralReward(view({ referrer: { R: free({ subscriptionExpiresAt: day(30) }) } }), pay());
    expect(d.outcome).toBe("grant");
    expect(d.writes.grant).toMatchObject({ bucket: "banked" });
    expect(d.writes.freeDays).toMatchObject({ accountId: "R", state: { bankedDays: 7, bonusUntil: null } });
  });

  it("a dated week already running keeps running — the new week queues behind it", () => {
    const d = decideReferralReward(view({ referrer: { R: free({ bonusUntil: day(10) }) } }), pay({ days: 7 }));
    expect(d.writes.freeDays).toMatchObject({ accountId: "R", state: { bonusUntil: day(17), bankedDays: 0 } });
  });

  it("a running bank FOLDS into the dated week, grants relabelled", () => {
    // 10 banked days behind a subscription that ended 5 days ago, no dated week: they run out at
    // day(5), so the new 7-day week lands on day(12) and the bank empties.
    const d = decideReferralReward(
      view({ referrer: { R: free({ subscriptionExpiresAt: day(-5), bankedDays: 10 }) } }),
      pay({ days: 7 }),
    );
    expect(d.writes.grant).toMatchObject({ bucket: "bonus" });
    expect(d.writes.freeDays).toMatchObject({ accountId: "R", state: { bonusUntil: day(12), bankedDays: 0, grants: "to-date" } });
    expect(d.writes.relabelBanked).toBe(true);
  });

  it("a bank with no subscription clock never started — the week still lands from now", () => {
    const d = decideReferralReward(view({ referrer: { R: free({ bankedDays: 10 }) } }), pay({ days: 7 }));
    expect(d.writes.freeDays).toMatchObject({ accountId: "R", state: { bonusUntil: day(7), bankedDays: 0, grants: "to-date" } });
  });

  it("a payment before the code applied voids the friend for good", () => {
    const d = decideReferralReward(view(), pay({ eventAt: day(-10) }));
    expect(d.outcome).toBe("void-friend");
    expect(d.applied).toBe(false);
    expect(d.writes.grant).toMatchObject({ kind: "insert-void", referrerId: "R", eventAt: day(-10) });
    expect(d.writes.freeDays).toBeNull();
  });

  it("a payment before the code applied takes a live grant back and still answers false", () => {
    const d = decideReferralReward(
      view({
        grant: { referrerId: "R", eventAt: day(0), days: 7, transactionId: "tx-0", originalTransactionId: "", revokedAt: null, bucket: "bonus" },
        referrer: { R: free({ bonusUntil: day(7) }) },
      }),
      pay({ eventAt: day(-10) }),
    );
    expect(d.outcome).toBe("revoke");
    expect(d.applied).toBe(false);
    expect(d.writes.grant).toMatchObject({ kind: "revoke" });
    // The dated week gives the seven days back but never below now.
    expect(d.writes.freeDays).toMatchObject({ accountId: "R", state: { bonusUntil: day(0) } });
  });

  it("a payment before the code applied over a void row writes nothing new", () => {
    const d = decideReferralReward(
      view({ grant: { referrerId: "R", eventAt: day(-10), days: 0, transactionId: "tx-0", originalTransactionId: "", revokedAt: day(-9), bucket: "bonus" } }),
      pay({ eventAt: day(-10) }),
    );
    expect(d.outcome).toBe("nothing");
  });

  it("a refunded payment earns nothing", () => {
    const d = decideReferralReward(view({ refunded: true }), pay());
    expect(d.outcome).toBe("nothing");
    expect(d.writes.grant).toBeNull();
  });

  it("a subscription that already earned one earns nothing again", () => {
    const d = decideReferralReward(view({ subscriptionTaken: true }), pay({ originalTransactionId: "orig-x" }));
    expect(d.outcome).toBe("nothing");
  });

  it("an empty original transaction id never collides", () => {
    const d = decideReferralReward(view({ subscriptionTaken: true }), pay({ originalTransactionId: "" }));
    expect(d.outcome).toBe("grant");
  });

  it("a redelivery of the granted period is nothing", () => {
    const d = decideReferralReward(
      view({ grant: { referrerId: "R", eventAt: day(0), days: 7, transactionId: "tx-1", originalTransactionId: "orig-1", revokedAt: null, bucket: "bonus" } }),
      pay({ eventAt: day(0), days: 7 }),
    );
    expect(d.outcome).toBe("nothing");
  });

  it("a later period delivered before its earlier one is still nothing", () => {
    const d = decideReferralReward(
      view({ grant: { referrerId: "R", eventAt: day(0), days: 7, transactionId: "tx-1", originalTransactionId: "orig-1", revokedAt: null, bucket: "bonus" } }),
      pay({ eventAt: day(30) }),
    );
    expect(d.outcome).toBe("nothing");
  });

  it("an EARLIER period delivered late re-sizes the grant by the difference, in its bucket", () => {
    const d = decideReferralReward(
      view({
        grant: { referrerId: "R", eventAt: day(10), days: 30, transactionId: "tx-1", originalTransactionId: "orig-1", revokedAt: null, bucket: "banked" },
        referrer: { R: free({ subscriptionExpiresAt: day(40), bankedDays: 30 }) },
      }),
      pay({ eventAt: day(0), days: 7 }),
    );
    expect(d.outcome).toBe("resize");
    expect(d.applied).toBe(true);
    expect(d.writes.grant).toMatchObject({ kind: "resize", days: 7, eventAt: day(0) });
    expect(d.writes.freeDays).toMatchObject({ accountId: "R", state: { bankedDays: 7 } });
  });

  it("a re-size of a refunded transaction is nothing", () => {
    const d = decideReferralReward(
      view({
        refunded: true,
        grant: { referrerId: "R", eventAt: day(10), days: 30, transactionId: "tx-1", originalTransactionId: "orig-1", revokedAt: null, bucket: "bonus" },
      }),
      pay({ eventAt: day(0), days: 7 }),
    );
    expect(d.outcome).toBe("nothing");
  });

  it("a payment over a revoked row is nothing — terminal stays terminal", () => {
    const d = decideReferralReward(
      view({ grant: { referrerId: "R", eventAt: day(0), days: 7, transactionId: "tx-1", originalTransactionId: "orig-1", revokedAt: day(1), bucket: "bonus" } }),
      pay({ eventAt: day(0) }),
    );
    expect(d.outcome).toBe("nothing");
  });
});

describe("decideReferralReward: refund", () => {
  it("an empty transaction id is nothing — as now", () => {
    const d = decideReferralReward(view(), refund(""));
    expect(d).toEqual({ outcome: "nothing", applied: false, writes: { refund: null, grant: null, freeDays: null, relabelBanked: false } });
  });

  it("a friend nobody referred leaves no refund row either", () => {
    const d = decideReferralReward(view({ friend: { referredBy: null, referredAtMs: null } }), refund());
    expect(d.outcome).toBe("nothing");
    expect(d.writes.refund).toBeNull();
  });

  it("a refund before any payment voids the friend and writes the refund row", () => {
    const d = decideReferralReward(view(), refund("tx-9"));
    expect(d.outcome).toBe("void-friend");
    expect(d.applied).toBe(false);
    expect(d.writes.refund).toEqual({ transactionId: "tx-9", at: day(0) });
    expect(d.writes.grant).toMatchObject({ kind: "insert-void", referrerId: "R", transactionId: "tx-9" });
  });

  it("a refund of the live grant's own transaction takes it back", () => {
    const d = decideReferralReward(
      view({
        grant: { referrerId: "R", eventAt: day(-2), days: 7, transactionId: "tx-1", originalTransactionId: "orig-1", revokedAt: null, bucket: "bonus" },
        referrer: { R: free({ bonusUntil: day(5) }) },
      }),
      refund("tx-1"),
    );
    expect(d.outcome).toBe("revoke");
    expect(d.applied).toBe(true);
    expect(d.writes.refund).toMatchObject({ transactionId: "tx-1" });
    expect(d.writes.grant).toMatchObject({ kind: "revoke" });
    // The dated week gives the seven days back but never below now.
    expect(d.writes.freeDays).toMatchObject({ accountId: "R", state: { bonusUntil: day(0) } });
  });

  it("a live grant is revoked even when the friend is no longer referred (merged into its own referrer)", () => {
    // calodex#1345: after the friend merges into its own referrer the surviving account's
    // `referred_by` is null while the grant row stands — the refund still takes it back, and
    // no refund row is written for an account nobody referred.
    const d = decideReferralReward(
      view({
        friend: { referredBy: null, referredAtMs: null },
        grant: { referrerId: "R", eventAt: day(-2), days: 7, transactionId: "tx-1", originalTransactionId: "orig-1", revokedAt: null, bucket: "bonus" },
        referrer: { R: free({ bonusUntil: day(5) }) },
      }),
      refund("tx-1"),
    );
    expect(d.outcome).toBe("revoke");
    expect(d.applied).toBe(true);
    expect(d.writes.refund).toBeNull();
    expect(d.writes.grant).toMatchObject({ kind: "revoke" });
    expect(d.writes.freeDays).toMatchObject({ accountId: "R", state: { bonusUntil: day(0) } });
  });

  it("a refund naming another transaction writes the refund row and nothing else", () => {
    const d = decideReferralReward(
      view({ grant: { referrerId: "R", eventAt: day(-2), days: 7, transactionId: "tx-1", originalTransactionId: "orig-1", revokedAt: null, bucket: "bonus" } }),
      refund("tx-other"),
    );
    expect(d.outcome).toBe("nothing");
    expect(d.applied).toBe(false);
    expect(d.writes.refund).toMatchObject({ transactionId: "tx-other" });
    expect(d.writes.grant).toBeNull();
    expect(d.writes.freeDays).toBeNull();
  });

  it("a banked grant gives its days back floored at zero", () => {
    const d = decideReferralReward(
      view({
        grant: { referrerId: "R", eventAt: day(-2), days: 7, transactionId: "tx-1", originalTransactionId: "orig-1", revokedAt: null, bucket: "banked" },
        referrer: { R: free({ subscriptionExpiresAt: day(30), bankedDays: 3 }) },
      }),
      refund("tx-1"),
    );
    expect(d.writes.freeDays).toMatchObject({ accountId: "R", state: { bankedDays: 0 } });
  });

  it("an unset dated week stays unset on a revoke", () => {
    const d = decideReferralReward(
      view({
        grant: { referrerId: "R", eventAt: day(-2), days: 7, transactionId: "tx-1", originalTransactionId: "orig-1", revokedAt: null, bucket: "bonus" },
        referrer: { R: free() },
      }),
      refund("tx-1"),
    );
    expect(d.writes.freeDays).toMatchObject({ accountId: "R", state: { bonusUntil: null } });
  });

  it("a second refund of an already-revoked grant writes the row and nothing else", () => {
    const d = decideReferralReward(
      view({ grant: { referrerId: "R", eventAt: day(-2), days: 7, transactionId: "tx-1", originalTransactionId: "orig-1", revokedAt: day(-1), bucket: "bonus" } }),
      refund("tx-1"),
    );
    expect(d.outcome).toBe("nothing");
    expect(d.writes.refund).toMatchObject({ transactionId: "tx-1" });
  });
});

describe("decideReferralReward: the grant's own referrer is who the days move", () => {
  it("after a merge the grant's referrer, not the friend's, takes the days back", () => {
    const d = decideReferralReward(
      view({
        friend: { referredBy: "R2", referredAtMs: Date.parse(day(-7)) },
        grant: { referrerId: "R1", eventAt: day(-2), days: 7, transactionId: "tx-1", originalTransactionId: "", revokedAt: null, bucket: "bonus" },
        referrer: { R1: free({ bonusUntil: day(5) }), R2: free() },
      }),
      refund("tx-1"),
    );
    expect(d.outcome).toBe("revoke");
    expect(d.writes.freeDays?.accountId).toBe("R1");
  });
});

describe("referral grant phases", () => {
  it("the transition table is the one a reviewer reads", () => {
    expect(REFERRAL_GRANT_TRANSITIONS).toEqual({
      none: ["void", "live"],
      void: [],
      live: ["revoked", "live"],
      revoked: [],
    });
  });
});

describe("no day arithmetic in either store method (guard)", () => {
  // Finds either an `async name(` member or a `const name =` helper, then reads to the next
  // sibling declaration at the SAME indent — the loaders/writers the delegates call are consts.
  const method = (file: string, name: string): string => {
    const src = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    const start = src.search(new RegExp(`async ${name}\\s*\\(|const ${name}\\s*=`));
    expect(start, `${file} must still have ${name}`).toBeGreaterThan(-1);
    const indent = src.slice(src.lastIndexOf("\n", start) + 1, start);
    const rest = src.slice(start);
    const next = rest.slice(1).search(
      new RegExp(`\\n${indent}(?:async\\s+\\w+\\s*\\(|const\\s+\\w+\\s*=|class\\s+\\w+)`),
    );
    return next === -1 ? rest : rest.slice(0, next + 1);
  };

  it("store.pg.ts's referral methods compute no dates", () => {
    for (const name of ["grantReferralWeek", "revokeReferralWeek", "deliverReferralReward"]) {
      const body = method("store.pg.ts", name);
      expect(body).not.toMatch(/make_interval|greatest\(|referral_banked_days\s*\+|bonus_until\s*\+|86_400_000|86400000|3_600_000|3600000|DAY_MS|\*\s*1000\s*\*\s*60|60\s*\*\s*60\s*\*\s*1000|24\s*\*\s*3600\s*\*\s*1000|\.set(?:UTC)?(?:FullYear|Month|Date|Day|Hours|Minutes|Seconds|Milliseconds|Time|Year)\(/);
    }
  });

  it("store.pg.ts's purchase and transfer methods compute no dates", () => {
    for (const name of ["putEntitlement", "moveEntitlement"]) {
      const body = method("store.pg.ts", name);
      expect(body).not.toMatch(/make_interval|referral_banked_days\s*\+|bonus_until\s*\+|86_400_000|86400000|3_600_000|3600000|DAY_MS|\*\s*1000\s*\*\s*60|60\s*\*\s*60\s*\*\s*1000|24\s*\*\s*3600\s*\*\s*1000|\.set(?:UTC)?(?:FullYear|Month|Date|Day|Hours|Minutes|Seconds|Milliseconds|Time|Year)\(/);
    }
  });

  it("store.memory.ts's referral methods compute no dates", () => {
    for (const name of ["grantReferralWeek", "revokeReferralWeek", "referralRewardView", "applyReferralReward"]) {
      const body = method("store.memory.ts", name);
      expect(body).not.toMatch(/86_400_000|86400000|3_600_000|3600000|DAY_MS|bankedRunningEnd|moveBucket|takeBack|extend\(|24\s*\*\s*3600\s*\*\s*1000|\.set(?:UTC)?(?:FullYear|Month|Date|Day|Hours|Minutes|Seconds|Milliseconds|Time|Year)\(/);
    }
  });

  it("store.memory.ts's purchase and transfer methods compute no dates", () => {
    for (const name of ["putEntitlement", "moveEntitlement"]) {
      const body = method("store.memory.ts", name);
      expect(body).not.toMatch(/86_400_000|86400000|3_600_000|3600000|DAY_MS|bankedRunningEnd|moveBucket|takeBack|extend\(|24\s*\*\s*3600\s*\*\s*1000|\.set(?:UTC)?(?:FullYear|Month|Date|Day|Hours|Minutes|Seconds|Milliseconds|Time|Year)\(/);
    }
  });
});
