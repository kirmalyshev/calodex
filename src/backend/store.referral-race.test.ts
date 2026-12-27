// Referral rewards delivered at the same time on real Postgres (#1381).
//
// One pair of deliveries at once must equal one of the two serial orders — never a third state,
// and never a deadlock (40P01). Every scenario here ran against `main` first: where `main`
// deadlocked, an issue names it and this change is what closes it.
//
// Postgres only — the memory store is single-threaded, so there is nothing to race. Loud-skip
// outside `./dev test`, like the access-history net.

import { SQL } from "bun";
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
let probe: SQL | undefined;
let probe2: SQL | undefined;

beforeAll(async () => {
  if (PG_URL !== undefined) {
    pg = await postgresStore(PG_URL, { maxConnections: TEST_POOL, now: () => clock.now });
    probe = new SQL(PG_URL, { max: 1 }); // raw connections for the row gates below — one tx each
    probe2 = new SQL(PG_URL, { max: 1 });
  }
});
afterAll(async () => {
  await probe?.close();
  await probe2?.close();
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

/** Rows the race gates on: `user` holds the users row, `grantOf` the grant row of that friend. */
type RaceGate = { user?: number; grantOf?: number };

const holdRow = async (sql: SQL, sqlText: string, id: string): Promise<() => Promise<void>> => {
  await sql`begin`;
  await sql`select set_config('app.unscoped', 'on', true)`;
  const held = await sql.unsafe(`${sqlText} for update`, [id]);
  if (held.length === 0) {
    await sql`rollback`;
    throw new Error(`gate locked 0 rows for ${id} (${sqlText})`);
  }
  return async () => { await sql`rollback`; };
};

const runConcurrent = async (ops: RaceOp[], prepare: RacePrepare, accounts: number, gate?: RaceGate): Promise<RaceResult> => {
  clock.now = HISTORY_BASE_MS;
  const rt = new AccessRuntime(pg!, clock, crypto.randomUUID());
  await rt.createAccounts(accounts);
  await prepare(rt);
  // A barrier tx on each gated row, on connections of our own. The ops park behind them — the
  // OTHER writer on the grant row, the payment on the users row. Releasing the grant first lets
  // the waiting writer take it and reach the users row the payment already wants; releasing that
  // lets the payment hold it and reach the grant the writer holds — the lock cycle forms on
  // schedule instead of inside a lucky sleep. With the grants-before-users fix the ops wait while
  // holding only advisory keys, and the release orders a plain serial run.
  const releaseUser = gate?.user !== undefined
    ? await holdRow(probe!, `select 1 from users where id = $1::uuid`, await rt.id(gate.user))
    : undefined;
  const releaseGrant = await (async () => {
    if (gate?.grantOf === undefined) return undefined;
    try {
      return await holdRow(probe2!, `select 1 from referral_grants where referred_id = $1::uuid`, await rt.id(gate.grantOf));
    } catch (error) {
      await releaseUser?.();
      throw error;
    }
  })();
  const pending = ops.map((op) => (async () => {
    try {
      return [op.name, await op.run(rt)] as const;
    } catch (error) {
      return [op.name, `ERROR: ${error instanceof Error ? error.message : String(error)}`] as const;
    }
  })());
  if (releaseUser !== undefined || releaseGrant !== undefined) {
    for (let i = 0; i < 250; i++) { // wait until both ops are parked on the gates
      const [{ n }] = await probe!`select count(*)::int as n from pg_locks where not granted`;
      if ((n as number) >= 2) break;
      await Bun.sleep(20);
    }
    await Bun.sleep(300); // settle past the park
    await releaseGrant?.();
    await Bun.sleep(300); // the grant winner now reaches the users row and parks again
    await releaseUser?.();
  }
  const pairs = await Promise.all(pending);
  return { outcomes: Object.fromEntries(pairs), state: canonical(await rt.snapshotAccounts(accounts)) };
};

const sameResult = (a: RaceResult, b: RaceResult): boolean =>
  canonical(a.outcomes) === canonical(b.outcomes) && a.state === b.state;

/**
 * The concurrent answer is one of the serial orders — or a delivery failed, which is named in the
 * failure rather than allowed to look like a wrong answer.
 */
async function expectRace(ops: RaceOp[], prepare: RacePrepare, accounts: number, gate?: RaceGate): Promise<void> {
  const serial = [
    await runOps(ops, [0, 1], prepare, accounts),
    await runOps(ops, [1, 0], prepare, accounts),
  ];
  for (let i = 0; i < RACE_REPEATS; i++) {
    const concurrent = await runConcurrent(ops, prepare, accounts, gate);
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

    it("a payment and the delete of an account the referrer and it referred each other", async () => {
      // deleteUser(X) cascades to referral_grants on referred_id AND referrer_id and `set null`s
      // the friends' referred_by: while a friend of the referrer pays, the payment's grant-set lock
      // holds X's grant (referrer R) and wants users(R) — which the delete's set-null already holds
      // while its cascade wants that grant. The delete locks the grant set first, referred_id order.
      const prepare: RacePrepare = async (rt) => {
        await invite(0, 1)(rt); // 1 is referred by 0 — its grant names referrer 0
        await invite(1, 0)(rt); // 0 is referred by 1 — the delete's set-null wants users(0)
        await invite(0, 2)(rt); // 2 is referred by 0 — the paying friend
        await purchase(0, t0)(rt); // referrer 0 is paying, so 1's reward banks
        await reward(1, 0, 7, 0, t0)(rt); // grant{referred_id: 1, referrer_id: 0}, banked
        // eventOffsetMs 1: an eventAt equal to the purchase's is refused as stale by putEntitlement.
        await rt.apply(
          { id: 9, kind: "refund-subscription", account: 0, product: "monthly", eventOffsetMs: 1, endOffsetMs: -2 },
        ); // 0's period lapses — 2's reward folds the bank into a date and relabels grant{1,0}
      };
      await expectRace(
        [
          { name: "payment", run: reward(2, 1, 7, 0, t0) },
          { name: "delete", run: deleteAccount(1) },
        ],
        prepare, 4, { user: 0, grantOf: 1 },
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

    it("a banked-fold relabel and a merge of the referrer's other friend", async () => {
      // 1 and 2 referred EACH OTHER; friend 3 pays, so referrer 2's banked days fold into a date and
      // the relabel writes OTHER friends' grants of 2 — friend 1's among them. merge(1 -> 0) gates
      // {1, 0}, disjoint from the delivery's {3, 2}: its `referred_id` repoint locks that same grant
      // row, and its `referred_by` repoint then wants users(2), which the delivery's lockFreeDays
      // already holds. Only locking every grant row BEFORE any users row keeps the cycle open.
      const prepare: RacePrepare = async (rt) => {
        await invite(2, 1)(rt); // friend 1 is referred by friend 2 — the mutual pair
        await invite(1, 2)(rt); // friend 2 is referred by friend 1, so the merge's repoint wants users(2)
        await invite(2, 3)(rt); // friend 3 is referred by friend 2 — the paying friend
        await purchase(0, t0, 10)(rt); // the survivor paid — the merge's referred_by coalesce
        // skips the FK key-share on users(2), so its grant repoint is what parks on the grant gate.
        await purchase(2, t0)(rt); // referrer 2 is paying, so the first reward banks
        await reward(1, 0, 7, 0, t0)(rt); // grant{referred_id: 1, referrer_id: 2}, banked
        await rt.apply(
          { id: 9, kind: "refund-subscription", account: 2, product: "monthly", eventOffsetMs: 1, endOffsetMs: -2 },
        ); // 2's period lapses — 3's reward folds the bank into a date and relabels
      };
      await expectRace(
        [
          { name: "payment", run: reward(3, 1, 7, 0, t0) },
          { name: "merge", run: merge(1, 0) },
        ],
        prepare, 4, { user: 2, grantOf: 1 },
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
