// The access-history net.
//
// One seeded event history is played through the memory store and real Postgres, with one fixed
// clock. After EVERY step the test compares the state an account can read through the store port:
// the paid end, the dated week, the bank, the composed access end, and the public referral rows.
// The stores may not agree by both being wrong, either: a mutation may not create free time unless
// it is a declared gift, a transfer or merge may not grow the two sides together, and a repeated
// delivery must be a no-op.
//
// The run is deterministic. A failure names the seed and a shortened history; raising
// `EAIT_ACCESS_HISTORY_RUNS` / `EAIT_ACCESS_HISTORY_STEPS` widens the same search without editing
// the test. Postgres is loud-skip outside `./dev test`, exactly like the store contract suite.

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  AccessRuntime, HISTORY_BASE_MS, HISTORY_DAY_MS, canonical, freeDayCount, generateHistory, runAccessHistory,
  type AccountSnapshot, type HistoryFailure, type HistoryRunResult, type HistoryStep,
} from "./entitlement-history.testkit.ts";
import { referralBonusEnd, type MealRecord } from "@eait/shared";
import { memoryStore, SEED_CLOCKLESS_FREE_DAYS } from "./store.memory.ts";
import { postgresStore } from "./store.pg.ts";
import type { Store } from "./store.ts";

const PG_URL = process.env.TEST_DATABASE_URL;
const TEST_POOL = 2;
const HISTORY_RUNS = Math.max(1, Number.parseInt(process.env.EAIT_ACCESS_HISTORY_RUNS ?? "6", 10));
const HISTORY_STEPS = Math.max(8, Number.parseInt(process.env.EAIT_ACCESS_HISTORY_STEPS ?? "20", 10));
const HISTORY_SEED = Number.parseInt(process.env.EAIT_ACCESS_HISTORY_SEED ?? "20270101", 10);

const clock = { now: HISTORY_BASE_MS };
const iso = (ms: number): string => new Date(ms).toISOString();

let pg: Store | undefined;

beforeAll(async () => {
  if (PG_URL !== undefined) pg = await postgresStore(PG_URL, { maxConnections: TEST_POOL, now: () => clock.now });
});

afterAll(async () => {
  await pg?.close();
});

const makeMemory = (): Store => memoryStore({ now: () => clock.now });

async function check(steps: HistoryStep[]): Promise<HistoryRunResult> {
  clock.now = HISTORY_BASE_MS;
  try {
    const input = { clock, makeMemory, ...(pg === undefined ? {} : { postgres: pg }) };
    return await runAccessHistory(steps, input, 3);
  } catch (error) {
    return { ok: false, failure: {
      kind: "error", stepIndex: steps.length - 1, step: steps.at(-1) ?? null,
      message: error instanceof Error ? error.message : String(error),
    } };
  }
}

const sameFailureMode = (result: HistoryRunResult, first: HistoryFailure): boolean => {
  if (result.ok) return false;
  return result.failure.kind === first.kind && (result.failure.step?.kind ?? null) === (first.step?.kind ?? null);
};

async function fails(steps: HistoryStep[], first: HistoryFailure): Promise<boolean> {
  return sameFailureMode(await check(steps), first);
}

const repeatsHaveTargets = (steps: HistoryStep[]): boolean => {
  const ids = new Set(steps.map((step) => step.id));
  return steps.every((step) => step.kind !== "repeat" || ids.has(step.targetId));
};

/**
 * A small greedy shrinker. It first drops everything after the failing step, then deletes blocks
 * whenever the same failure mode still reproduces. Replays are capped: this output is a debugging
 * aid, not a second test suite. Repeat steps name stable ids, so deleting a step never renumbers
 * the deliveries that remain.
 */
async function shrink(initial: HistoryStep[], first: HistoryFailure): Promise<HistoryStep[]> {
  let best = initial.slice(0, Math.max(0, first.stepIndex + 1));
  if (!(await fails(best, first))) best = initial;
  let replays = 0;
  const budget = 18;
  let size = Math.max(1, Math.floor(best.length / 2));
  while (size >= 1 && replays < budget && best.length > 1) {
    let removed = false;
    for (let at = 0; at < best.length && replays < budget; at++) {
      const candidate = [...best.slice(0, at), ...best.slice(at + size)];
      if (candidate.length === best.length || !repeatsHaveTargets(candidate)) continue;
      replays++;
      if (await fails(candidate, first)) {
        best = candidate;
        removed = true;
        break;
      }
    }
    if (!removed) size = Math.floor(size / 2);
  }
  return best;
}

async function expectHistoriesAgree(withPostgres: boolean): Promise<void> {
  for (let index = 0; index < HISTORY_RUNS; index++) {
    const steps = generateHistory(HISTORY_SEED, index, HISTORY_STEPS);
    const result = await check(steps);
    if (!result.ok) {
      const short = await shrink(steps, result.failure);
      const detail = [
        `access history divergence`,
        `seed: ${HISTORY_SEED}, history: ${index}, step: ${result.failure.stepIndex}, kind: ${result.failure.kind}`,
        `message: ${result.failure.message}`,
        `shrunk history (${short.length} steps): ${JSON.stringify(short)}`,
        `memory: ${JSON.stringify(result.failure.memory)}`,
        `postgres: ${JSON.stringify(result.failure.postgres)}`,
        withPostgres ? "postgres: compared" : "postgres: not in this run",
      ].join("\n");
      throw new Error(detail);
    }
  }
}

describe("access history net", () => {
  const snapshot = (patch: Partial<AccountSnapshot>): AccountSnapshot => ({
    entitlement: null,
    paidEnd: null,
    bonusUntil: null,
    bankedDays: 0,
    freeEnd: null,
    accessEnd: null,
    accessLive: false,
    reward: null,
    mergedInto: null,
    ...patch,
  });

  it("counts only banked free time still ahead, and keeps a clockless bank whole", () => {
    const paidEnd = iso(HISTORY_BASE_MS + 30 * HISTORY_DAY_MS);
    const now = HISTORY_BASE_MS + 40 * HISTORY_DAY_MS + 1;
    expect(freeDayCount(snapshot({ paidEnd, bankedDays: 7 }), now)).toBe(0);
    expect(freeDayCount(snapshot({ paidEnd: null, bankedDays: 7 }), now)).toBe(7);
  });

  it("plays the lapsed-bank purchase history without free-time growth", async () => {
    const result = await check([
      { id: 1, kind: "purchase", account: 0, product: "monthly", durationDays: 30, trial: false, eventOffsetMs: 0 },
      { id: 2, kind: "free-code", account: 0, days: 7 },
      { id: 3, kind: "lapse", account: 0 },
      { id: 4, kind: "advance", ms: 10 * HISTORY_DAY_MS },
      { id: 5, kind: "purchase", account: 0, product: "monthly", durationDays: 30, trial: false, eventOffsetMs: 0 },
    ]);
    expect(result).toEqual({ ok: true });
  });

  it("leaves no bank when a purchase follows ten lapsed days", async () => {
    const clocked = { now: HISTORY_BASE_MS };
    const store = memoryStore({ now: () => clocked.now });
    const userId = (await store.upsertDeviceUser(crypto.randomUUID(), "en")).userId;
    const code = `LAPSED${crypto.randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`;
    await store.putPromoCode({
      code, kind: "free", days: 7, discountCode: null, percent: null, checkoutUrl: null,
      expiresAt: null, maxRedemptions: null,
    });
    expect(await store.putEntitlement(userId, {
      productId: "monthly", expiresAt: iso(HISTORY_BASE_MS + 30 * HISTORY_DAY_MS),
      eventAt: iso(HISTORY_BASE_MS), trial: false,
    })).toBe(true);
    expect(await store.redeemPromoCampaign(userId, code, HISTORY_BASE_MS)).toBe("ok");
    expect(await store.bankedDays(userId)).toBe(7);

    clocked.now = HISTORY_BASE_MS + 40 * HISTORY_DAY_MS + 1;
    expect(await store.putEntitlement(userId, {
      productId: "monthly", expiresAt: iso(clocked.now + 30 * HISTORY_DAY_MS),
      eventAt: iso(clocked.now), trial: false,
    })).toBe(true);
    expect(await store.bankedDays(userId)).toBe(0);
    expect((await store.getEntitlement(userId))?.expiresAt).toBe("2027-03-12T00:00:00.001Z");
    await store.close();
  });

  it("calodex#1347: an already-over later paid end folds the bank into the end it had", async () => {
    const clocked = { now: Date.parse("2027-01-11T00:00:00.000Z") };
    const store = memoryStore({ now: () => clocked.now });
    const userId = (await store.upsertDeviceUser(crypto.randomUUID(), "en")).userId;
    const seed = (store as unknown as Record<symbol, ((id: string, state: { bonusUntil: string | null; bankedDays: number }) => void) | undefined>)[SEED_CLOCKLESS_FREE_DAYS];
    if (seed === undefined) throw new Error("memory store without its clockless free-day test hook");
    seed(userId, { bonusUntil: "2027-01-05T00:00:00.000Z", bankedDays: 6 });
    expect(await store.putEntitlement(userId, {
      productId: "monthly", expiresAt: "2027-01-01T00:00:00.000Z",
      eventAt: "2027-01-01T00:00:00.000Z", trial: false,
    })).toBe(true);
    expect(await store.putEntitlement(userId, {
      productId: "monthly", expiresAt: "2027-01-08T00:00:00.000Z",
      eventAt: "2027-01-08T00:00:00.000Z", trial: false,
    })).toBe(true);

    // The bank ran the dated week then six days to 11 January. The notice ending the 8th would
    // re-describe it as running to the 14th; the decided rule gives used days no second time.
    expect(await store.bankedDays(userId)).toBe(0);
    expect(await store.bonusUntil(userId)).toBe("2027-01-11T00:00:00.000Z");
    expect((await store.getEntitlement(userId))?.expiresAt).toBe("2027-01-08T00:00:00.000Z");
    expect(referralBonusEnd(
      await store.bonusUntil(userId), await store.bankedDays(userId), (await store.getEntitlement(userId))?.expiresAt,
    )).toBe("2027-01-11T00:00:00.000Z");
    await store.close();
  });

  it("gives the bank's days no second time in the seeded history that found it (calodex#1347)", async () => {
    const result = await check([
      { id: 1, kind: "purchase", account: 0, product: "monthly", durationDays: 30, trial: false, eventOffsetMs: 0 },
      { id: 2, kind: "free-code", account: 0, days: 7 },
      { id: 3, kind: "refund-subscription", account: 0, product: "monthly", eventOffsetMs: 1, endOffsetMs: -1 },
      { id: 4, kind: "advance", ms: 10 * HISTORY_DAY_MS },
      { id: 5, kind: "refund-subscription", account: 0, product: "monthly", eventOffsetMs: -3 * HISTORY_DAY_MS, endOffsetMs: 0 },
    ]);
    expect(result).toEqual({ ok: true });
  });

  it("lets a repeated delivery apply when its first delivery was refused", async () => {
    const result = await check([
      { id: 1, kind: "refund-lifetime", account: 0, product: "lifetime", eventOffsetMs: HISTORY_DAY_MS },
      { id: 2, kind: "lifetime", account: 0, product: "lifetime", eventOffsetMs: 0 },
      { id: 3, kind: "repeat", targetId: 1 },
    ]);
    expect(result).toEqual({ ok: true });
  });

  it("lets a repeated transfer apply when the empty source was filled in between (calodex#1346)", async () => {
    // The transfer was refused with the source holding nothing; the purchase's older event time
    // lands the days, and the repeat applies — a refused delivery is not a delivered no-op.
    const result = await check([
      { id: 1, kind: "transfer", from: 0, to: 1, eventOffsetMs: 0 },
      { id: 2, kind: "purchase", account: 0, product: "monthly", durationDays: 30, trial: false, eventOffsetMs: -60_000 },
      { id: 3, kind: "repeat", targetId: 1 },
    ]);
    expect(result).toEqual({ ok: true });
  });

  it("lets a repeated reward apply when the invite landed in between (calodex#1346)", async () => {
    // The reward's event is a millisecond out; the friend was not invited yet, so it was refused.
    // The repeat, after the invite, applies.
    const result = await check([
      { id: 1, kind: "reward", friend: 1, series: 0, days: 7, eventOffsetMs: 1, tx: 0 },
      { id: 2, kind: "invite", referrer: 0, friend: 1, days: 7 },
      { id: 3, kind: "repeat", targetId: 1 },
    ]);
    expect(result).toEqual({ ok: true });
  });

  it("the seeds whose repeats were false alarms now pass (calodex#1346)", async () => {
    // The rule only demands a no-op when the first delivery was APPLIED: both histories the issue
    // names as repeat-mutation failures run clean — memory found them, Postgres answers the same.
    for (const [seed, index, steps] of [[20270101, 44, 80], [20270105, 41, 80]] as const) {
      const result = await check(generateHistory(seed, index, steps));
      if (!result.ok) {
        throw new Error(`seed ${seed} history ${index}: ${result.failure.kind} — ${result.failure.message}`);
      }
    }
  }, 120_000);

  it("memory obeys the free-time invariants over seeded histories", async () => {
    // The memory half runs even without a database, so a failure of the invariant is never hidden
    // behind the loud Postgres skip. Cross-store equality is the database-backed test below.
    if (pg !== undefined) {
      // Avoid paying for the same generated histories twice in `./dev test`; the cross-store
      // half below checks the invariants in each store as it compares them.
      return;
    }
    await expectHistoriesAgree(false);
  }, 120_000);

  if (PG_URL === undefined) {
    it.skip("SKIPPED: TEST_DATABASE_URL unset — memory and Postgres access histories not compared", () => {});
  } else {
    it("memory and Postgres agree after every step of the same seeded histories", async () => {
      await expectHistoriesAgree(true);
    }, 120_000);
  }
});

type RaceOp = {
  name: string;
  run: (rt: AccessRuntime) => Promise<unknown>;
};

type RacePrepare = (rt: AccessRuntime) => Promise<void>;

async function raceResult(ops: RaceOp[], order: number[], prepare: RacePrepare): Promise<string> {
  clock.now = HISTORY_BASE_MS;
  const rt = new AccessRuntime(pg!, clock, crypto.randomUUID());
  await rt.createAccounts(3);
  await rt.preparePromoCodes();
  await prepare(rt);
  const outcomes: Record<string, unknown> = {};
  for (const index of order) {
    const op = ops[index]!;
    outcomes[op.name] = await op.run(rt);
  }
  return canonical({ outcomes, state: await rt.snapshotAccounts(3) });
}

async function concurrentRaceResult(ops: RaceOp[], prepare: RacePrepare): Promise<string> {
  clock.now = HISTORY_BASE_MS;
  const rt = new AccessRuntime(pg!, clock, crypto.randomUUID());
  await rt.createAccounts(3);
  await rt.preparePromoCodes();
  await prepare(rt);
  const pairs = await Promise.all(ops.map(async (op) => [op.name, await op.run(rt)] as const));
  return canonical({ outcomes: Object.fromEntries(pairs), state: await rt.snapshotAccounts(3) });
}

/**
 * Two deliveries at once. Postgres serialises them under the row lock by necessity; the net's
 * question is which serial order, never a third state. Operation outcomes are compared with the
 * state, because a no-op answer is itself part of the serial order the database chose.
 */
async function expectRaceIsOneSerialOrder(ops: RaceOp[], prepare: RacePrepare = async () => {}): Promise<void> {
  const serial = [
    await raceResult(ops, [0, 1], prepare),
    await raceResult(ops, [1, 0], prepare),
  ];
  // Several trials per pair (#1346): a lost lock could pass a single run by timing — a result
  // outside the two serial orders has to hold up against three.
  for (let trial = 0; trial < 3; trial++) {
    const concurrent = await concurrentRaceResult(ops, prepare);
    expect(serial).toContain(concurrent);
  }
}

const none: RacePrepare = async () => {};

const freshMemory = (): Store => memoryStore({ now: () => HISTORY_BASE_MS });

async function putHistoryPromo(store: Store, tag: string): Promise<string> {
  const code = `KNOWN${tag}${crypto.randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase()}`;
  await store.putPromoCode({
    code, kind: "free", days: 7, discountCode: null, percent: null, checkoutUrl: null,
    expiresAt: null, maxRedemptions: null,
  });
  return code;
}

async function promoAfterMerge(store: Store, tag: string) {
  const a = (await store.upsertDeviceUser(crypto.randomUUID(), "en")).userId;
  const b = (await store.upsertDeviceUser(crypto.randomUUID(), "en")).userId;
  const code = await putHistoryPromo(store, tag);
  expect(await store.mergeUsers(a, b)).toBe(0);
  let outcome: unknown = null;
  let error: string | null = null;
  try {
    outcome = await store.redeemPromoCampaign(a, code, HISTORY_BASE_MS);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  return {
    outcome, error,
    redemptionA: await store.hasPromoRedemption(a, code),
    redemptionB: await store.hasPromoRedemption(b, code),
    bankedA: await store.bankedDays(a),
    bankedB: await store.bankedDays(b),
  };
}

async function sponsorAfterMerge(store: Store, tag: string) {
  const a = (await store.upsertDeviceUser(crypto.randomUUID(), "en")).userId;
  const b = (await store.upsertDeviceUser(crypto.randomUUID(), "en")).userId;
  const code = `KS${tag}${crypto.randomUUID().replaceAll("-", "").slice(0, 16).toUpperCase()}`;
  await store.issueSponsorCode({ sponsorId: `known-${tag}-${crypto.randomUUID()}`, login: "history", days: 7, code });
  expect(await store.mergeUsers(a, b)).toBe(0);
  const outcome = await store.redeemSponsorCode(a, code, HISTORY_BASE_MS);
  const spent = (await store.sponsorCodes()).find((r) => r.code === code)?.redeemedAt !== null;
  return { outcome, spent };
}

async function rewardRefundAfterMergeIntoReferrer(store: Store) {
  clock.now = HISTORY_BASE_MS;
  const referrer = (await store.upsertDeviceUser(crypto.randomUUID(), "en")).userId;
  const friend = (await store.upsertDeviceUser(crypto.randomUUID(), "en")).userId;
  const code = (await store.referralOf(referrer))?.code;
  expect(code).toBeString();
  expect(await store.redeemReferral(friend, code!, 7)).toBe("ok");
  expect(await store.putEntitlement(friend, {
    productId: "monthly", expiresAt: iso(HISTORY_BASE_MS + 30 * HISTORY_DAY_MS),
    eventAt: iso(HISTORY_BASE_MS), trial: false,
  })).toBe(true);
  const transaction = `refund-merge-${crypto.randomUUID()}`;
  expect(await store.grantReferralWeek(
    friend, iso(HISTORY_BASE_MS + 1_000), 14, transaction, `original-${transaction}`,
  )).toBe(true);
  expect(await store.mergeUsers(friend, referrer)).toBe(0);
  const merged = (await store.mergedInto(friend)) === referrer;
  const revoked = await store.revokeReferralWeek(referrer, transaction);
  return {
    merged, revoked,
    daysEarned: (await store.referralOf(referrer))?.daysEarned ?? null,
    subscribed: (await store.referralOf(referrer))?.subscribed ?? null,
  };
}

async function mergeIntoErasedTarget(store: Store, tag: string) {
  const a = (await store.upsertDeviceUser(crypto.randomUUID(), "en")).userId;
  const b = (await store.upsertDeviceUser(crypto.randomUUID(), "en")).userId;
  const code = await putHistoryPromo(store, tag);
  await store.putEntitlement(a, {
    productId: "monthly", expiresAt: iso(HISTORY_BASE_MS + 30 * HISTORY_DAY_MS),
    eventAt: iso(HISTORY_BASE_MS), trial: false,
  });
  expect(await store.redeemPromoCampaign(a, code, HISTORY_BASE_MS)).toBe("ok");
  await store.deleteUser(b);
  let result: unknown = null;
  let error: string | null = null;
  try {
    result = await store.mergeUsers(a, b);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  return {
    result, error,
    aProfile: (await store.getProfile(a)) !== null,
    aEntitlement: (await store.getEntitlement(a)) !== null,
    aPromo: await store.hasPromoRedemption(a, code),
    aBanked: await store.bankedDays(a),
    aMergedIntoB: (await store.mergedInto(a)) === b,
    bProfile: (await store.getProfile(b)) !== null,
    bEntitlement: (await store.getEntitlement(b)) !== null,
    bPromo: await store.hasPromoRedemption(b, code),
    bBanked: await store.bankedDays(b),
  };
}

if (PG_URL !== undefined) {
  // Divergences that were once open, each closed by the issue it names — kept as pins, not
  // characterization: both stores are expected to answer the same thing now, for good.
  describe("closed divergences at a sign-in merge", () => {
    it("calodex#1342 closed: a campaign redemption reaching a merged-away account is 'gone' in both stores", async () => {
      // Before: memory answered "already" for a redemption that never happened, and Postgres met
      // the deleted users row at the insert — promo_redemptions_user_id_fkey.
      const memory = await promoAfterMerge(freshMemory(), "m");
      const postgres = await promoAfterMerge(pg!, "p");
      const shape = {
        outcome: "gone", error: null,
        redemptionA: false, redemptionB: false, bankedA: 0, bankedB: 0,
      };
      expect(memory).toMatchObject(shape);
      expect(postgres).toMatchObject(shape);
    }, 30_000);

    it("calodex#1410 closed: a sponsor-code redemption reaching a merged-away account is 'gone' in both stores", async () => {
      // #1410 item 4: a dead account used to answer "already" though nothing was redeemed — and
      // #1412 item 1: on Postgres the spend could even commit while creditDays met a deleted row.
      // "gone" now, and the code stays UNSPENT for the survivor to take.
      const memory = await sponsorAfterMerge(freshMemory(), "m");
      const postgres = await sponsorAfterMerge(pg!, "p");
      expect(memory).toMatchObject({ outcome: "gone", spent: false });
      expect(postgres).toMatchObject({ outcome: "gone", spent: false });
    }, 30_000);

    it("calodex#1345 closed: a reward refund for a friend merged into the referrer is revoked in both stores", async () => {
      // Memory used to lose this refund (the friend's `referred_by` no longer reaches the grant);
      // one pure decision (#1381) revoked it like Postgres — the grant, not `referred_by`, is what
      // a matching refund takes back.
      const memory = await rewardRefundAfterMergeIntoReferrer(freshMemory());
      const postgres = await rewardRefundAfterMergeIntoReferrer(pg!);
      expect(memory).toMatchObject({ merged: true, revoked: true, daysEarned: 0, subscribed: 0 });
      expect(postgres).toMatchObject({ merged: true, revoked: true, daysEarned: 0, subscribed: 0 });
    }, 30_000);

    it("calodex#1343 closed: a merge whose target was erased answers 'into-gone' in both stores", async () => {
      // Before: Postgres answered "gone" — the sign-in read it as "the source already merged" —
      // and memory merged anyway, leaving A's rows under an account that does not exist.
      const memory = await mergeIntoErasedTarget(freshMemory(), "m");
      const postgres = await mergeIntoErasedTarget(pg!, "p");
      const shape = {
        result: "into-gone", error: null,
        aProfile: true, aEntitlement: true, aPromo: true, aBanked: 7, aMergedIntoB: false,
        bProfile: false, bEntitlement: false, bPromo: false, bBanked: 0,
      };
      expect(postgres).toMatchObject(shape);
      expect(memory).toMatchObject(shape);
    }, 30_000);

    it("calodex#1343 closed: with a meal on the source the answer is 'into-gone', nothing moved", async () => {
      // Before: the repoint reached `update meals set user_id = <dead id>` and the foreign key
      // turned the sign-in into a 500 with the whole merge rolled back.
      const a = (await pg!.upsertDeviceUser(crypto.randomUUID(), "en")).userId;
      const b = (await pg!.upsertDeviceUser(crypto.randomUUID(), "en")).userId;
      const meal: MealRecord = {
        id: crypto.randomUUID(), user_id: a, ts: iso(HISTORY_BASE_MS), date: "2027-01-01",
        isFood: true, items: [{ name: "Rice", grams: 200, name_en: "rice" }], kcal: 260, protein_g: 5,
        carbs_g: 56, fat_g: 1, satfat_g: 0.2, fiber_g: 1, sugar_g: 0.1, sodium_mg: 5,
        verdicts: { weight: "good" }, confidence: "high", notes: "", corrected: false, model: "test", healthScore: null,
      };
      await pg!.insertMeal(meal);
      await pg!.deleteUser(b);
      expect(await pg!.mergeUsers(a, b)).toBe("into-gone");
      expect((await pg!.mealsSince(a, "2027-01-01", "2027-01-01", 10)).length).toBe(1);
      expect(await pg!.getProfile(a)).not.toBeNull();
      expect(await pg!.mergedInto(a)).toBeNull();
    }, 30_000);
  });
}

if (PG_URL !== undefined) {
  describe("access events at the same time on Postgres", () => {
    it("a free-code grant and a paid period resolve as one serial order", async () => {
      const at = iso(HISTORY_BASE_MS);
      await expectRaceIsOneSerialOrder([
        { name: "gift", run: (rt) => rt.apply({ id: 1, kind: "free-code", account: 0, days: 7 }) },
        { name: "purchase", run: (rt) => rt.apply({
          id: 2, kind: "purchase", account: 0, product: "monthly", durationDays: 30, trial: false, eventOffsetMs: 0,
        }, at) },
      ], none);
    }, 30_000);

    it("a free-code grant and a sign-in merge resolve as one serial order", async () => {
      const prepare: RacePrepare = async (rt) => {
        await rt.apply({ id: 10, kind: "free-code", account: 0, days: 3 });
        await rt.apply({
          id: 11, kind: "purchase", account: 1, product: "monthly", durationDays: 30, trial: false, eventOffsetMs: 0,
        }, iso(clock.now));
      };
      await expectRaceIsOneSerialOrder([
        { name: "gift", run: (rt) => rt.apply({ id: 1, kind: "free-code", account: 1, days: 7 }) },
        { name: "merge", run: (rt) => rt.apply({ id: 2, kind: "merge", from: 0, to: 1 }) },
      ], prepare);
    }, 30_000);

    it("a reward refund and a reward re-size resolve as one serial order", async () => {
      const purchaseAt = iso(HISTORY_BASE_MS + 3_600_000);
      const resizeAt = iso(HISTORY_BASE_MS);
      const prepare: RacePrepare = async (rt) => {
        await rt.apply({ id: 10, kind: "invite", referrer: 0, friend: 1, days: 7 });
        await rt.apply({ id: 11, kind: "reward", friend: 1, series: 0, days: 14, eventOffsetMs: 0, tx: 0 }, purchaseAt);
        clock.now += 2 * 3_600_000;
      };
      await expectRaceIsOneSerialOrder([
        { name: "refund", run: (rt) => rt.apply({ id: 1, kind: "refund-reward", friend: 1, series: 0, tx: 0 }) },
        { name: "resize", run: (rt) => rt.apply({ id: 2, kind: "resize-reward", friend: 1, series: 0, days: 7, eventOffsetMs: 0, tx: 1 }, resizeAt) },
      ], prepare);
    }, 30_000);

    it("the same paid-period delivery twice resolves as one serial order", async () => {
      const at = iso(HISTORY_BASE_MS);
      const purchase = (id: number) => ({
        id, kind: "purchase" as const, account: 0, product: "monthly", durationDays: 30, trial: false, eventOffsetMs: 0,
      });
      await expectRaceIsOneSerialOrder([
        { name: "first", run: (rt) => rt.apply(purchase(1), at) },
        { name: "second", run: (rt) => rt.apply(purchase(2), at) },
      ], none);
    }, 30_000);
  });
}
