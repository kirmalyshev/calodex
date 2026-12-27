// Referral rewards delivered at the same time on real Postgres (#1381).
//
// One pair of deliveries at once must equal one of the two serial orders — never a third state,
// and never a deadlock (40P01). Every scenario here ran against `main` first: where `main`
// deadlocked, an issue names it and this change is what closes it.
//
// Postgres only — the memory store is single-threaded, so there is nothing to race. Loud-skip
// outside `./dev test`, like the access-history net.

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { AccessRuntime, canonical, HISTORY_BASE_MS, HISTORY_DAY_MS } from "./entitlement-history.testkit.ts";
import { postgresStore } from "./store.pg.ts";
import type { Store } from "./store.ts";

const PG_URL = process.env.TEST_DATABASE_URL;
const TEST_POOL = 4;
const clock = { now: HISTORY_BASE_MS };
const iso = (ms: number): string => new Date(ms).toISOString();
const RACE_REPEATS = Math.max(1, Number.parseInt(process.env.EAIT_REFERRAL_RACE_REPEATS ?? "8", 10));

let pg: Store | undefined;

beforeAll(async () => {
  if (PG_URL !== undefined) pg = await postgresStore(PG_URL, { maxConnections: TEST_POOL, now: () => clock.now });
});
afterAll(async () => {
  await pg?.close();
});

type RaceOp = { name: string; run: (rt: AccessRuntime) => Promise<unknown> };
type RacePrepare = (rt: AccessRuntime) => Promise<void>;
const none: RacePrepare = async () => {};

interface RaceResult {
  outcomes: Record<string, unknown>;
  state: string;
}

const runOps = async (ops: RaceOp[], order: number[], prepare: RacePrepare, accounts: number): Promise<RaceResult> => {
  clock.now = HISTORY_BASE_MS;
  const rt = new AccessRuntime(pg!, clock, crypto.randomUUID());
  await rt.createAccounts(accounts);
  await prepare(rt);
  const outcomes: Record<string, unknown> = {};
  for (const index of order) {
    const op = ops[index]!;
    outcomes[op.name] = await op.run(rt);
  }
  return { outcomes, state: canonical(await rt.snapshotAccounts(accounts)) };
};

const runConcurrent = async (ops: RaceOp[], prepare: RacePrepare, accounts: number): Promise<RaceResult> => {
  clock.now = HISTORY_BASE_MS;
  const rt = new AccessRuntime(pg!, clock, crypto.randomUUID());
  await rt.createAccounts(accounts);
  await prepare(rt);
  const pairs = await Promise.all(ops.map(async (op) => {
    try {
      return [op.name, await op.run(rt)] as const;
    } catch (error) {
      return [op.name, `ERROR: ${error instanceof Error ? error.message : String(error)}`] as const;
    }
  }));
  return { outcomes: Object.fromEntries(pairs), state: canonical(await rt.snapshotAccounts(accounts)) };
};

const sameResult = (a: RaceResult, b: RaceResult): boolean =>
  canonical(a.outcomes) === canonical(b.outcomes) && a.state === b.state;

/**
 * The concurrent answer is one of the serial orders — or a delivery failed, which is named in the
 * failure rather than allowed to look like a wrong answer.
 */
async function expectRace(ops: RaceOp[], prepare: RacePrepare, accounts: number): Promise<void> {
  const serial = [
    await runOps(ops, [0, 1], prepare, accounts),
    await runOps(ops, [1, 0], prepare, accounts),
  ];
  for (let i = 0; i < RACE_REPEATS; i++) {
    const concurrent = await runConcurrent(ops, prepare, accounts);
    const errors = Object.entries(concurrent.outcomes)
      .filter(([, v]) => typeof v === "string" && v.startsWith("ERROR:"))
      .map(([name, v]) => `${name}: ${v}`);
    if (errors.length > 0) throw new Error(`race iteration ${i}: a delivery failed — ${errors.join("; ")}`);
    expect(
      serial.some((s) => sameResult(s, concurrent)),
      `race iteration ${i} found a third state\nconcurrent: ${canonical(concurrent)}\nserial orders: ${serial.map(canonical).join("\n")}`,
    ).toBe(true);
  }
}

const invite = (referrer: number, friend: number, days = 7) =>
  async (rt: AccessRuntime) => { await rt.apply({ id: 1, kind: "invite", referrer, friend, days }); };

const reward = (friend: number, series: number, days: number, tx: number, at: string, id = 2) =>
  (rt: AccessRuntime) => rt.apply(
    { id, kind: "reward", friend, series, days, eventOffsetMs: 0, tx }, at,
  );

const refund = (friend: number, series: number, tx: number, id = 3) =>
  (rt: AccessRuntime) => rt.apply({ id, kind: "refund-reward", friend, series, tx });

const purchase = (account: number, at: string, id = 4) =>
  (rt: AccessRuntime) => rt.apply(
    { id, kind: "purchase", account, product: "monthly", durationDays: 30, trial: false, eventOffsetMs: 0 }, at,
  );

const merge = (from: number, to: number, id = 5) =>
  (rt: AccessRuntime) => rt.apply({ id, kind: "merge", from, to });

const deleteAccount = (slot: number) =>
  async (rt: AccessRuntime) => { await rt.store.deleteUser(await rt.id(slot)); };

if (PG_URL !== undefined) {
  describe("referral rewards at the same time on Postgres", () => {
    const t0 = iso(HISTORY_BASE_MS);

    it("the same payment twice", async () => {
      await expectRace(
        [
          { name: "first", run: reward(1, 0, 7, 0, t0) },
          { name: "second", run: reward(1, 0, 7, 0, t0, 6) },
        ],
        invite(0, 1), 3,
      );
    }, 60_000);

    it("a payment and its refund", async () => {
      await expectRace(
        [
          { name: "payment", run: reward(1, 0, 7, 0, t0) },
          { name: "refund", run: refund(1, 0, 0) },
        ],
        invite(0, 1), 3,
      );
    }, 60_000);

    it("a payment and the referrer's own purchase", async () => {
      await expectRace(
        [
          { name: "payment", run: reward(1, 0, 7, 0, t0) },
          { name: "purchase", run: purchase(0, t0) },
        ],
        invite(0, 1), 3,
      );
    }, 60_000);

    it("a payment and a sign-in merge of the referrer", async () => {
      await expectRace(
        [
          { name: "payment", run: reward(1, 0, 7, 0, t0) },
          { name: "merge", run: merge(0, 2) },
        ],
        invite(0, 1), 3,
      );
    }, 60_000);

    it("a payment and a sign-in merge of the friend", async () => {
      await expectRace(
        [
          { name: "payment", run: reward(1, 0, 7, 0, t0) },
          { name: "merge", run: merge(1, 2) },
        ],
        invite(0, 1), 3,
      );
    }, 60_000);

    it("a payment and the friend merging into its own referrer", async () => {
      await expectRace(
        [
          { name: "payment", run: reward(1, 0, 7, 0, t0) },
          { name: "merge", run: merge(1, 0) },
        ],
        invite(0, 1), 3,
      );
    }, 60_000);

    it("a payment and the friend's account deleted", async () => {
      await expectRace(
        [
          { name: "payment", run: reward(1, 0, 7, 0, t0) },
          { name: "delete", run: deleteAccount(1) },
        ],
        invite(0, 1), 3,
      );
    }, 60_000);

    it("a payment and the referrer's account deleted", async () => {
      await expectRace(
        [
          { name: "payment", run: reward(1, 0, 7, 0, t0) },
          { name: "delete", run: deleteAccount(0) },
        ],
        invite(0, 1), 3,
      );
    }, 60_000);

    it("a refund and a sign-in merge of the friend", async () => {
      const prepare: RacePrepare = async (rt) => {
        await invite(0, 1)(rt);
        await reward(1, 0, 7, 0, t0)(rt);
      };
      await expectRace(
        [
          { name: "refund", run: refund(1, 0, 0) },
          { name: "merge", run: merge(1, 2) },
        ],
        prepare, 3,
      );
    }, 60_000);

    it("two friends of one referrer", async () => {
      const prepare: RacePrepare = async (rt) => {
        await invite(0, 1)(rt);
        await invite(0, 2)(rt);
      };
      await expectRace(
        [
          { name: "first", run: reward(1, 0, 7, 0, t0) },
          { name: "second", run: reward(2, 1, 7, 0, t0) },
        ],
        prepare, 3,
      );
    }, 60_000);

    it("two friends of each other", async () => {
      const prepare: RacePrepare = async (rt) => {
        await invite(2, 1)(rt); // friend 1 is referred by friend 2
        await invite(1, 2)(rt); // friend 2 is referred by friend 1
      };
      await expectRace(
        [
          { name: "first", run: reward(1, 0, 7, 0, t0) },
          { name: "second", run: reward(2, 1, 7, 0, t0) },
        ],
        prepare, 3,
      );
    }, 60_000);

    it("a banked-fold relabel and a merge of the referrer into a third account", async () => {
      // merge(F2 -> S) gates F2 and S, not the referrer's other friend F1: it holds F2-side grant
      // rows and then wants `users where referred_by = F2`, which is F1 — while the payment's
      // banked-fold relabel writes OTHER friends' grants of F2 and holds F2's users row. All grant
      // rows before any users row is what keeps the cycle from closing.
      const prepare: RacePrepare = async (rt) => {
        await invite(2, 1)(rt); // friend 1 is referred by friend 2
        await invite(1, 2)(rt); // friend 2 is referred by friend 1 — cross-friends
        await invite(2, 3)(rt); // friend 3 is referred by friend 2 too
        await purchase(2, t0)(rt); // referrer 2 is paying, so the first reward banks
        await reward(1, 0, 7, 0, t0)(rt); // banked grant on 2
        await rt.apply(
          { id: 9, kind: "refund-subscription", account: 2, product: "monthly", eventOffsetMs: 0, endOffsetMs: -1 },
          t0,
        ); // 2's period lapses — the second reward folds the bank into a date and relabels
      };
      await expectRace(
        [
          { name: "payment", run: reward(3, 1, 7, 0, t0) },
          { name: "merge", run: merge(2, 0) },
        ],
        prepare, 4,
      );
    }, 60_000);

    it("one store subscription paying two accounts' referrers", async () => {
      const shared = `shared-original-${crypto.randomUUID()}`;
      const prepare: RacePrepare = async (rt) => {
        await invite(0, 1)(rt);
        await invite(2, 3)(rt);
      };
      const pay = (friend: number, tx: string) => async (rt: AccessRuntime) =>
        await rt.store.grantReferralWeek(await rt.id(friend), t0, 7, tx, shared);
      await expectRace(
        [
          { name: "first", run: pay(1, `tx-a-${shared}`) },
          { name: "second", run: pay(3, `tx-b-${shared}`) },
        ],
        prepare, 4,
      );
    }, 60_000);
  });
} else {
  describe.skip("referral rewards at the same time on Postgres", () => {});
}
