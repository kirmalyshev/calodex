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
let probe3: SQL | undefined;
let mutator: SQL | undefined;

beforeAll(async () => {
  if (PG_URL !== undefined) {
    pg = await postgresStore(PG_URL, { maxConnections: TEST_POOL, now: () => clock.now });
    probe = new SQL(PG_URL, { max: 1 }); // raw connections for the row gates below — one tx each
    probe2 = new SQL(PG_URL, { max: 1 });
    probe3 = new SQL(PG_URL, { max: 1 });
    mutator = new SQL(PG_URL, { max: 1 }); // moves a grant's referrer while a retried try is parked
  }
});
afterAll(async () => {
  await probe?.close();
  await probe2?.close();
  await probe3?.close();
  await mutator?.close();
  await pg?.close();
});

type RaceOp = { name: string; run: (rt: AccessRuntime) => Promise<unknown> };
type RacePrepare = (rt: AccessRuntime) => Promise<void>;
const none: RacePrepare = async () => {};

interface RaceResult {
  outcomes: Record<string, unknown>;
  state: string;
}

/** This run's `referral_grants` rows normalised to slots — the bucket is what a relabel writes. */
const grantsState = async (rt: AccessRuntime, accounts: number): Promise<unknown[]> => {
  const ids = await Promise.all(Array.from({ length: accounts }, (_, n) => rt.id(n)));
  const slot = new Map(ids.map((id, n) => [id, n]));
  const rows = await readUnscoped(mutator!,
    `select referrer_id::text as r, referred_id::text as f, bucket, revoked_at is not null as revoked
       from referral_grants where referred_id = any($1::uuid[]) order by referred_id`,
    [`{${ids.join(",")}}`]);
  return (rows as { r: string; f: string; bucket: string; revoked: boolean }[])
    .map((g) => ({ referrer: slot.get(g.r) ?? g.r, friend: slot.get(g.f) ?? g.f, bucket: g.bucket, revoked: g.revoked }))
    // Slot order AFTER mapping — referred_id is a random uuid, so two grants on different friends
    // would otherwise compare equal states in different orders at random (#1403).
    .sort((a, b) => typeof a.friend === "number" && typeof b.friend === "number"
      ? a.friend - b.friend
      : String(a.friend).localeCompare(String(b.friend)));
};

const raceState = async (rt: AccessRuntime, accounts: number, withGrants: boolean): Promise<string> =>
  canonical({
    accounts: await rt.snapshotAccounts(accounts),
    ...(withGrants ? { grants: await grantsState(rt, accounts) } : {}),
  });

const runOps = async (ops: RaceOp[], order: number[], prepare: RacePrepare, accounts: number, withGrants: boolean): Promise<RaceResult> => {
  clock.now = HISTORY_BASE_MS;
  const rt = new AccessRuntime(pg!, clock, crypto.randomUUID());
  await rt.createAccounts(accounts);
  await prepare(rt);
  const outcomes: Record<string, unknown> = {};
  for (const index of order) {
    const op = ops[index]!;
    outcomes[op.name] = await op.run(rt);
  }
  return { outcomes, state: await raceState(rt, accounts, withGrants) };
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

/**
 * A held transaction-scoped advisory key — the exact one `lockAccounts` takes. An op whose
 * `lockAccounts` set contains the account parks on it BEFORE it locks a row, so whatever is
 * written while it waits is what its try reads.
 */
const holdAdvisory = async (sql: SQL, uuid: string): Promise<() => Promise<void>> => {
  await sql`begin`;
  await sql`select pg_advisory_xact_lock(hashtext('account:' || ${uuid}::uuid::text))`;
  return async () => { await sql`rollback`; };
};

/** A read with RLS off on a connection of our own — for assertions on the written state. */
const readUnscoped = async (sql: SQL, text: string, params: unknown[] = []): Promise<unknown[]> => {
  await sql`begin`;
  await sql`select set_config('app.unscoped', 'on', true)`;
  try {
    return await sql.unsafe(text, params);
  } finally {
    await sql`rollback`;
  }
};

/** Wait until a backend is parked on the advisory key `lockAccounts` would take for `uuid`. */
const waitAdvisoryPark = async (sql: SQL, uuid: string): Promise<void> => {
  for (let i = 0; i < 500; i++) {
    const [{ n }] = await sql`select count(*)::int as n from pg_locks
      where locktype = 'advisory' and not granted
        and objid = hashtext('account:' || ${uuid}::uuid::text)`;
    if ((n as number) > 0) return;
    await Bun.sleep(10);
  }
  throw new Error(`nothing parked on the account key of ${uuid}`);
};

/** Wait until a backend of this database is parked on a row lock, and answer its pid. */
const waitRowPark = async (sql: SQL): Promise<number> => {
  const pid = await waitRowParks(sql, 1);
  return pid[0]!;
};

/** Wait until `n` backends of this database are parked on row locks, and answer their pids. */
const waitRowParks = async (sql: SQL, n: number): Promise<number[]> => {
  for (let i = 0; i < 500; i++) {
    // A `for update` wait shows as 'transactionid' and carries no `database` — scope by the
    // waiting backend's database instead.
    const rows = await sql`select l.pid::int as pid from pg_locks l
      join pg_stat_activity a on a.pid = l.pid
      where not l.granted and l.locktype <> 'advisory' and a.datname = current_database()`;
    if (rows.length >= n) return (rows as { pid: number }[]).slice(0, n).map((r) => r.pid);
    await Bun.sleep(10);
  }
  throw new Error(`fewer than ${n} parked on rows`);
};

/** Wait until `n` backends of this database hold ANY ungranted lock — row or advisory. */
const waitParks = async (sql: SQL, n: number): Promise<void> => {
  for (let i = 0; i < 500; i++) {
    const [{ c }] = await sql`select count(*)::int as c from pg_locks l
      join pg_stat_activity a on a.pid = l.pid
      where not l.granted and a.datname = current_database()`;
    if ((c as number) >= n) return;
    await Bun.sleep(10);
  }
  throw new Error(`fewer than ${n} ungranted locks`);
};

const runConcurrent = async (ops: RaceOp[], prepare: RacePrepare, accounts: number, gate?: RaceGate, withGrants = false): Promise<RaceResult> => {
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
  const pending: Promise<readonly [string, unknown]>[] = [];
  const launch = (op: RaceOp) => pending.push((async () => {
    try {
      return [op.name, await op.run(rt)] as const;
    } catch (error) {
      return [op.name, `ERROR: ${error instanceof Error ? error.message : String(error)}`] as const;
    }
  })());
  if (releaseUser !== undefined && releaseGrant === undefined) {
    // STAGED, only a users barrier: the FIRST op parks on it holding everything it took before;
    // the second launches after that park is seen, so it is the one mid-flight when the barrier
    // drops — no waiting for a second waiter that a completed op never becomes (#1391). The
    // release is a finally: a wait that throws would otherwise leave the barrier's transaction
    // open on probe, and every later test in the file parks behind it forever (#1396).
    launch(ops[0]!);
    try {
      await waitRowParks(probe!, 1);
      launch(ops[1]!);
      // Any locktype — a gated op can park on an advisory key before it ever reaches a row.
      await waitParks(probe!, 2);
    } finally {
      await releaseUser();
    }
  } else {
    for (const op of ops) launch(op);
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
  }
  const pairs = await Promise.all(pending);
  return { outcomes: Object.fromEntries(pairs), state: await raceState(rt, accounts, withGrants) };
};

const sameResult = (a: RaceResult, b: RaceResult): boolean =>
  canonical(a.outcomes) === canonical(b.outcomes) && a.state === b.state;

/**
 * The concurrent answer is one of the serial orders — or a delivery failed, which is named in the
 * failure rather than allowed to look like a wrong answer.
 */
async function expectRace(ops: RaceOp[], prepare: RacePrepare, accounts: number, gate?: RaceGate, withGrants = false): Promise<void> {
  const serial = [
    await runOps(ops, [0, 1], prepare, accounts, withGrants),
    await runOps(ops, [1, 0], prepare, accounts, withGrants),
  ];
  for (let i = 0; i < RACE_REPEATS; i++) {
    const concurrent = await runConcurrent(ops, prepare, accounts, gate, withGrants);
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

const renewal = (account: number, at: string, id = 7) =>
  (rt: AccessRuntime) => rt.apply(
    { id, kind: "renewal", account, product: "monthly", durationDays: 30, trial: false, eventOffsetMs: 0 }, at,
  );

const lifetime = (account: number, product: string, at: string, id = 8) =>
  (rt: AccessRuntime) => rt.apply({ id, kind: "lifetime", account, product, eventOffsetMs: 0 }, at);

const transfer = (from: number, to: number, at: string, id = 9) =>
  (rt: AccessRuntime) => rt.apply({ id, kind: "transfer", from, to, eventOffsetMs: 0 }, at);

const merge = (from: number, to: number, id = 5) =>
  (rt: AccessRuntime) => rt.apply({ id, kind: "merge", from, to });

const deleteAccount = (slot: number) =>
  async (rt: AccessRuntime) => { await rt.store.deleteUser(await rt.id(slot)); };

/** Imposes an id order the random uuids didn't draw: after this, rt.id(slots[i]) < rt.id(slots[i+1]). */
const imposeIdOrder = async (rt: AccessRuntime, slots: number[]): Promise<void> => {
  for (let i = 1; i < slots.length; i++) {
    for (let j = 0; j < slots.length - i; j++) {
      if ((await rt.id(slots[j]!)) > (await rt.id(slots[j + 1]!))) await rt.swapSlots(slots[j]!, slots[j + 1]!);
    }
  }
};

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

    it("a payment and a merge of another rewarded friend into an unpaid account", async () => {
      // R=0 referred BOTH A=2 (already rewarded — grant{A,R} exists) and F=1 (paying now). A signs
      // in and merges into B=3, unpaid and unreferred, so the merge's `referred_by` coalesce writes
      // B.referred_by = R — a foreign-key KEY SHARE on users(R) — BEFORE its `referred_id` repoint
      // reaches grant{A,R}. The advisory keys {A,B} and {F,R} are disjoint, so the gate cannot
      // order the pair; only locking A's own grant before any users row does. The users(F) barrier
      // parks the payment after it holds the grants, so the merge reaches its repoint while the
      // payment is mid-flight — the reviewer's measured 40P01 (merge was the victim).
      const prepare: RacePrepare = async (rt) => {
        await invite(0, 2)(rt);       // A is referred by R
        await reward(2, 0, 7, 0, t0)(rt); // grant{A,R} — A already earned R a reward
        await invite(0, 1)(rt);       // F is referred by R
      };
      await expectRace(
        [
          { name: "payment", run: reward(1, 0, 7, 0, t0) },
          { name: "merge", run: merge(2, 3) },
        ],
        prepare, 4, { user: 1 },
      );
    }, 60_000);

    it("a payment and the referrer redeeming the friend's own code", async () => {
      // #1390: redeemReferral's guarded update holds users(me) AND takes a foreign-key key-share
      // on the referrer's row — TWO users rows, and no gate before this fix. G=0 redeems F=1's
      // code while F's payment rewards G: the redeem holds users(G) and wants users(F), the
      // delivery holds users(F) and wants users(G). The users(G) barrier parks the redeem FIRST
      // in the tuple's queue while the delivery (ungated advisory keys are free) takes users(F)
      // and queues behind it — the release hands G to the redeem, and the cycle closes on F.
      const redeem = async (rt: AccessRuntime) => {
        const ref = await rt.store.referralOf(await rt.id(1));
        if (ref === null) throw new Error("friend has no referral code");
        return await rt.store.redeemReferral(await rt.id(0), ref.code, 7);
      };
      await expectRace(
        [
          { name: "redeem", run: redeem },
          { name: "payment", run: reward(1, 0, 7, 0, t0) },
        ],
        invite(0, 1), 2, { user: 0 },
      );
    }, 60_000);

    it("a redeem parked on the gate while the code's owner is deleted answers unknown", async () => {
      // The gate can wait on a delete (or merge) of the code's owner: when it wakes, the update
      // matches nothing — and without the owner re-read the refusal named "paid", where the
      // ungated code answered "unknown" (#1390, round 2). The owner's key is held and its row
      // deleted in the same transaction, so the park and the vanish line up exactly.
      const rt = new AccessRuntime(pg!, clock, crypto.randomUUID());
      await rt.createAccounts(2);
      const owner = await rt.id(0), me = await rt.id(1);
      const ref = await rt.store.referralOf(owner);
      if (ref === null) throw new Error("owner has no referral code");
      await mutator!`begin`;
      await mutator!`select set_config('app.unscoped', 'on', true)`;
      await mutator!`select pg_advisory_xact_lock(hashtext('account:' || ${owner}::uuid::text))`;
      const redeem = rt.store.redeemReferral(me, ref.code, 7);
      await waitAdvisoryPark(probe!, owner); // the redeem is parked on the owner's key
      await mutator!`delete from users where id = ${owner}`; // the owner goes while it waits
      await mutator!`commit`;
      expect(await redeem).toBe("unknown");
    }, 60_000);

    it("a delivery following a merge and the delete of the referrers' shared referrer", async () => {
      // #1390: the delivery locks its `needed` account rows in VIEW order — friend, referred_by,
      // grant referrer — and the last two differ once a merge repointed the grant: friend S=3 is
      // referred by R2=2 while its grant names R1=1, and BOTH were referred by Y=0. deleteUser(Y)
      // `set null`s their referred_by in its own scan order on the same rows — no advisory key is
      // shared. The users(R2) barrier parks the delivery holding users(S); the cascade then takes
      // R1 and queues on R2 behind it — the release hands R2 to the delivery while the cascade
      // holds R1: a 40P01 unless every writer takes account rows in one id order.
      const prepare: RacePrepare = async (rt) => {
        await invite(0, 1)(rt);            // R1 is referred by Y
        await invite(0, 2)(rt);            // R2 is referred by Y
        await invite(2, 3)(rt);            // S is referred by R2
        await invite(1, 4)(rt);            // F is referred by R1
        await reward(4, 0, 7, 0, t0)(rt);  // grant{F,R1}
        await merge(4, 3)(rt);             // F folds into S — grant{S,R1} while S.referred_by = R2
      };
      await expectRace(
        [
          {
            name: "payment",
            run: async (rt) => await rt.store.grantReferralWeek(
              await rt.id(4), t0, 7, `tx-${crypto.randomUUID()}`, `orig-${crypto.randomUUID()}`),
          },
          { name: "delete", run: deleteAccount(0) },
        ],
        prepare, 5, { user: 2 },
      );
    }, 60_000);

    it("a sign-in merge and the delete of the accounts' shared referrer", async () => {
      // #1390, round 2: mergeUsers(X->Z) took users(X) by role first and reached users(Z) late,
      // while deleteUser(Y) takes the friends X and Z in one id order — no advisory key is
      // shared. With Z.id < X.id the delete holds Z and wants X while the merge holds X and
      // wants Z — a 40P01. The users(X) barrier parks the merge first in the queue; the delete
      // takes Z and queues behind it — the release hands X to the merge and the cycle closes on
      // Z. swapSlots imposes X=1 > Z=2 in id so the serial and concurrent runs agree on who
      // merges into whom.
      const prepare: RacePrepare = async (rt) => {
        if ((await rt.id(1)) < (await rt.id(2))) await rt.swapSlots(1, 2); // slot 1 carries the LARGER id
        await invite(0, 1)(rt); // X is referred by Y
        await invite(0, 2)(rt); // Z is referred by Y
      };
      await expectRace(
        [
          { name: "merge", run: merge(1, 2) },
          { name: "delete", run: deleteAccount(0) },
        ],
        prepare, 3, { user: 1 },
      );
    }, 60_000);

    it("a delivery following a merge and the identity removal that deletes the shared referrer", async () => {
      // #1396: removeIdentity(Y) deletes users(Y) when the removed identity was its last way in,
      // and the `set null` cascade writes the friends' rows in scan order — with NO account gate
      // and NO ordered pre-lock, the pair deleteUser takes. Same shape as the shared-referrer
      // delete above: friend S=3 is referred by R2=2 while its grant names R1=1, and BOTH were
      // referred by Y=0. The users(R2) barrier parks the delivery holding users(S); the removal's
      // cascade takes R1 and queues on R2; the release hands R2 to the delivery while the cascade
      // holds R1 — a 40P01 until the removal takes the same gate and ordered locks.
      // swapSlots imposes id(S) < id(R2) < id(R1), so the delivery's id-ordered take parks on R2
      // still owing R1 — the row the cascade's own scan reaches first (created earlier).
      const prepare: RacePrepare = async (rt) => {
        await imposeIdOrder(rt, [3, 2, 1]);
        await invite(0, 1)(rt);            // R1 is referred by Y
        await invite(0, 2)(rt);            // R2 is referred by Y
        await invite(2, 3)(rt);            // S is referred by R2
        await invite(1, 4)(rt);            // F is referred by R1
        await reward(4, 0, 7, 0, t0)(rt);  // grant{F,R1}
        await merge(4, 3)(rt);             // F folds into S — grant{S,R1} while S.referred_by = R2
      };
      const removal = async (rt: AccessRuntime) => {
        const y = await rt.id(0);
        const rows = await readUnscoped(mutator!,
          `select device_id::text as d from users where id = $1::uuid`, [y]);
        const deviceId = (rows as { d: string | null }[])[0]?.d;
        if (typeof deviceId !== "string") throw new Error("the shared referrer holds no device id");
        return await rt.store.removeIdentity(y, "device", deviceId);
      };
      await expectRace(
        [
          {
            name: "payment",
            run: async (rt) => await rt.store.grantReferralWeek(
              await rt.id(4), t0, 7, `tx-${crypto.randomUUID()}`, `orig-${crypto.randomUUID()}`),
          },
          { name: "removal", run: removal },
        ],
        prepare, 5, { user: 2 },
      );
    }, 60_000);

    it("a delivery following a merge and the sweep deleting the shared referrer", async () => {
      // #1396: pruneAbandonedAccounts is the second unguarded delete — one statement across every
      // shell account, whose `set null` cascade writes friends' rows in scan order. The delivery's
      // shape is the shared-referrer one again; Y=0 alone is back-dated past the sweep's bound so
      // only its `set null` reaches R1 and R2 mid-race.
      const prepare: RacePrepare = async (rt) => {
        await imposeIdOrder(rt, [3, 2, 1]);
        await invite(0, 1)(rt);            // R1 is referred by Y
        await invite(0, 2)(rt);            // R2 is referred by Y
        await invite(2, 3)(rt);            // S is referred by R2
        await invite(1, 4)(rt);            // F is referred by R1
        await reward(4, 0, 7, 0, t0)(rt);  // grant{F,R1}
        await merge(4, 3)(rt);             // F folds into S — grant{S,R1} while S.referred_by = R2
        await mutator!`begin`;
        await mutator!`select set_config('app.unscoped', 'on', true)`;
        await mutator!.unsafe(
          `update users set created_at = $1::timestamptz where id = $2::uuid`,
          ["2020-01-01T00:00:00Z", await rt.id(0)]);
        await mutator!`commit`;
      };
      const sweep = async (rt: AccessRuntime) =>
        await rt.store.pruneAbandonedAccounts(new Date("2020-06-01T00:00:00Z").getTime());
      await expectRace(
        [
          {
            name: "payment",
            run: async (rt) => await rt.store.grantReferralWeek(
              await rt.id(4), t0, 7, `tx-${crypto.randomUUID()}`, `orig-${crypto.randomUUID()}`),
          },
          { name: "sweep", run: sweep },
        ],
        prepare, 5, { user: 2 },
      );
    }, 60_000);

    it("two deletes of mutual referrers", async () => {
      // #1394's known case, on the hook now (#1406): X and Y referred each other. deleteUser(X)
      // gates on X alone and takes Y's row in the prelude; deleteUser(Y) gates on Y alone and
      // takes X's — disjoint gates covering the same rows is a cycle: the users(Y) barrier parks
      // X's delete first, Y's delete takes X and queues on Y, and the release hands Y to X's
      // delete while it reaches for X — a 40P01 until the gate names the friends too.
      const prepare: RacePrepare = async (rt) => {
        await invite(0, 1)(rt); // 1 is referred by 0
        await invite(1, 0)(rt); // 0 is referred by 1 — mutual
      };
      await expectRace(
        [
          { name: "deleteX", run: deleteAccount(1) },
          { name: "deleteY", run: deleteAccount(0) },
        ],
        prepare, 2, { user: 0 },
      );
    }, 60_000);

    it("two merges with disjoint account keys, one needing the other's held row", async () => {
      // #1396: X=1 is referred by Y=0 and Z=2 has no referrer. merge(X->Z) holds users(X) and
      // users(Z), then copies X's referred_by into Z — a foreign-key KEY SHARE on users(Y).
      // merge(Y->W) holds users(Y), then its friends' repoint wants users(X) — Y's friend.
      // The gates {X,Z} and {Y,W} share no key, so nothing orders the pair: the X barrier parks
      // merge(X->Z) holding Z, merge(Y->W) takes Y and W and queues on X, and the release walks
      // merge(X->Z) onto Y — a 40P01. swapSlots imposes id(Z) < id(X) so the id-ordered take
      // parks on X holding Z.
      const prepare: RacePrepare = async (rt) => {
        await imposeIdOrder(rt, [2, 1]);
        await invite(0, 1)(rt); // X is referred by Y
      };
      await expectRace(
        [
          { name: "mergeXtoZ", run: merge(1, 2) },
          { name: "mergeYtoW", run: merge(0, 3) },
        ],
        prepare, 4, { user: 1 },
      );
    }, 60_000);

    it("a merge whose target was deleted while it waited on the gate answers 'into-gone'", async () => {
      // #1343: the sign-in resolved B, then B was deleted before mergeUsers' locks landed.
      // A's advisory key is held so the merge parks at its gate; deleteUser(B) gates {B} plus
      // its friends — disjoint from {A,B} on an unlinked pair — and commits underneath. For the
      // park to leave B's key FREE, A's must sort first (lockAccounts takes them in hash order),
      // so the pair is picked by the hashed key, not the slot. The release lets the users read
      // find A alone: "into-gone", not "gone" (the source stands), and the merge wrote nothing.
      const rt = new AccessRuntime(pg!, clock, crypto.randomUUID());
      await rt.createAccounts(4);
      // Only rt's own four — an older test's account could carry a referrer that grows the gate.
      const own = await Promise.all([0, 1, 2, 3].map((i) => rt.id(i)));
      const ids = (await readUnscoped(mutator!, `select u.id::text as id from users u
        where u.id = any($1::uuid[]) order by hashtext('account:' || u.id::text)`,
        [`{${own.join(",")}}`])) as { id: string }[];
      const a = ids[0]!.id, b = ids[ids.length - 1]!.id;
      const releaseGate = await holdAdvisory(probe!, a);
      const merged = rt.store.mergeUsers(a, b);
      try {
        await waitAdvisoryPark(probe!, a);
        await rt.store.deleteUser(b);
        await releaseGate();
        expect(await merged).toBe("into-gone");
      } finally {
        await releaseGate().catch(() => {});
      }
      expect(await rt.store.getProfile(a)).not.toBeNull();
    }, 60_000);

    it("a merge whose 'from' referrer changed between the hint and the lock retries on the grown set", async () => {
      // #1396: mergeUsers reads from.referred_by unlocked, gates {from, into, referrer}, then
      // re-reads under the users locks and retries the prelude on the grown set when it moved.
      // The staging holds users(X) by an uncommitted `referred_by = Y` write: the hint still reads
      // NULL, the try parks on the row, and the commit lands the referrer under it. The retried
      // try's gate then parks on Y's held advisory key — that park IS the proof the set grew —
      // and the merge writes the referrer the locked read saw, not the one the hint missed.
      const rt = new AccessRuntime(pg!, clock, crypto.randomUUID());
      await rt.createAccounts(3);
      const y = await rt.id(0), x = await rt.id(1), z = await rt.id(2);
      const releaseGate = await holdAdvisory(probe!, y);   // the grown set's key, held first
      await probe2!`begin`;
      await probe2!`select set_config('app.unscoped', 'on', true)`;
      await probe2!`update users set referred_by = ${y}::uuid where id = ${x}::uuid`;
      const merged = rt.store.mergeUsers(x, z);
      try {
        await waitRowPark(probe!);             // the try is parked on users(X), holding {X,Z}
        await probe2!`commit`;                 // referred_by = Y lands under its feet
        await waitAdvisoryPark(probe!, y);     // the retried try's gate names Y
        await releaseGate();
        expect(typeof await merged).toBe("number"); // merged, not "gone" for a row that lives
      } finally {
        await releaseGate().catch(() => {});
        await probe2!`rollback`.catch(() => {});
      }
      const ref = await readUnscoped(mutator!,
        `select referred_by::text as r from users where id = $1::uuid`, [z]);
      expect((ref as { r: string | null }[])[0]!.r).toBe(y); // the locked read's referrer stands
    }, 60_000);

    it("a merge whose 'from' referrer moves on every try throws after the bound, naming no account", async () => {
      // #1412 item 2: the grown-set retry is bounded; the throw says what looped, not who. The
      // staging is the delivery test's shape: each retried try is parked at the gate on the key
      // it just added, holding nothing, while referred_by is repointed to the next account.
      const rt = new AccessRuntime(pg!, clock, crypto.randomUUID());
      await rt.createAccounts(5);
      const a = await rt.id(0), b = await rt.id(1);
      const r1 = await rt.id(2), r2 = await rt.id(3), r3 = await rt.id(4);
      const repoint = async (to: string) => {
        await mutator!`begin`;
        await mutator!`select set_config('app.unscoped', 'on', true)`;
        await mutator!`update users set referred_by = ${to}::uuid where id = ${a}::uuid`;
        await mutator!`commit`;
      };
      const relA = await holdAdvisory(probe!, a);   // try 0's gate key
      const merged = rt.store.mergeUsers(a, b);
      let rel1: (() => Promise<void>) | undefined;
      let rel2: (() => Promise<void>) | undefined;
      try {
        await waitAdvisoryPark(probe!, a);          // try 0 is parked at the gate, holding nothing
        await repoint(r1);                          // its locked read then names a referrer it never gated
        rel1 = await holdAdvisory(probe2!, r1);     // the grown set's key, held before the release
        await relA();
        await waitAdvisoryPark(probe!, r1);         // try 1 is parked on it, holding nothing
        await repoint(r2);
        rel2 = await holdAdvisory(probe3!, r2);
        await rel1();
        await waitAdvisoryPark(probe!, r2);         // try 2 — the bound — is parked on it
        await repoint(r3);
        await rel2();
        const err = await merged.then(
          () => { throw new Error("the merge settled on a referrer set that kept growing"); },
          (e: unknown) => e as Error,
        );
        expect(err.message).toBe("mergeUsers: the referral's accounts changed under the gate");
        for (const id of [a, b, r1, r2, r3]) expect(err.message).not.toContain(id);
      } finally {
        // A wait that threw leaves the held keys taken and the merge parked on them — all three
        // go back, and the merge is awaited so nothing of it can outlive the test (#1415).
        await relA().catch(() => {});
        await rel1?.().catch(() => {});
        await rel2?.().catch(() => {});
        await merged.catch(() => {});
      }
      expect(await rt.store.getProfile(a)).not.toBeNull(); // nothing was merged
      expect(await rt.store.getProfile(b)).not.toBeNull();
    }, 60_000);

    it("the sweep keeps an account that stops qualifying after the candidate read", async () => {
      // #1396: pruneAbandonedAccounts reads the candidates ONCE, then runs each delete under its
      // own transaction with the conditions still inside it. Park tx(B) on B's advisory key, set
      // its entitlement_event_at — one of the vetoes — while it waits, and release: the delete
      // re-evaluates on the committed row and leaves B standing. A, a candidate too, is gone.
      const rt = new AccessRuntime(pg!, clock, crypto.randomUUID());
      await rt.createAccounts(2);
      const a = await rt.id(0), b = await rt.id(1);
      const bound = new Date("2020-06-01T00:00:00Z").getTime();
      await mutator!`begin`;
      await mutator!`select set_config('app.unscoped', 'on', true)`;
      await mutator!`update users set created_at = '2020-01-01T00:00:00Z'
        where id in (${a}::uuid, ${b}::uuid)`;
      await mutator!`commit`;
      // The candidates the read will name — other tests in this file leave back-dated shells too,
      // so the expected count is the list minus the one that stops qualifying, not a literal.
      const candidates = await readUnscoped(mutator!,
        `select u.id::text as id from users u
         where u.created_at < $1 and u.entitlement_event_at is null
           and not exists (select 1 from identities i where i.user_id = u.id and i.provider <> 'device')
           and not exists (select 1 from meals m where m.user_id = u.id)
           and not exists (select 1 from tokens t where t.user_id = u.id and t.last_used_at >= $1)
           and not exists (select 1 from onboarding_events e where e.user_id = u.id)`,
        [new Date(bound)]);
      const releaseGate = await holdAdvisory(probe!, b);
      const swept = rt.store.pruneAbandonedAccounts(bound);
      try {
        await waitAdvisoryPark(probe!, b);     // tx(B) is parked at B's gate
        await mutator!`begin`;
        await mutator!`select set_config('app.unscoped', 'on', true)`;
        await mutator!`update users set entitlement_event_at = now() where id = ${b}::uuid`;
        await mutator!`commit`;                // B stops qualifying while the sweep is parked
        await releaseGate();
        expect(await swept).toBe(candidates.length - 1); // every candidate but B went
      } finally {
        await releaseGate().catch(() => {});
      }
      const left = await readUnscoped(mutator!,
        `select id::text as id from users where id = any($1::uuid[]) order by id`,
        [`{${[a, b].join(",")}}`]);
      expect((left as { id: string }[]).map((r) => r.id)).toEqual([b]);
    }, 60_000);

    it("a failed account does not stop the sweep — the failure is reported at the end", async () => {
      // #1406: candidates are read in id order, so an account whose transaction fails every time
      // used to keep every later one from being swept. Terminating tx(B)'s backend while it is
      // parked on B's gate is the failure: the sweep carries on to C, then answers ONE error
      // naming the account it lost. A and C are gone; B stands.
      const rt = new AccessRuntime(pg!, clock, crypto.randomUUID());
      await rt.createAccounts(3);
      const a = await rt.id(0), b = await rt.id(1), c = await rt.id(2);
      const bound = new Date("2020-06-01T00:00:00Z").getTime();
      await mutator!`begin`;
      await mutator!`select set_config('app.unscoped', 'on', true)`;
      await mutator!`update users set created_at = '2020-01-01T00:00:00Z'
        where id in (${a}::uuid, ${b}::uuid, ${c}::uuid)`;
      await mutator!`commit`;
      const releaseGate = await holdAdvisory(probe!, b);
      const swept = rt.store.pruneAbandonedAccounts(bound);
      try {
        await waitAdvisoryPark(probe!, b);     // tx(B) is parked at B's gate
        const [{ pid }] = await mutator!`select l.pid::int as pid from pg_locks l
          where l.locktype = 'advisory' and not l.granted
            and l.objid = hashtext('account:' || ${b}::uuid::text)`;
        await mutator!`select pg_terminate_backend(${pid as number})`;
        // COUNTS ONLY, never the ids (#1407): index.ts logs the message, and a down database
        // would print every candidate to the log. B is the only failure; the candidate count
        // is loose because earlier tests leave back-dated shells.
        const message = await swept.then(
          () => { throw new Error("the sweep settled"); },
          (e) => (e as Error).message);
        expect(message).toContain("pruneAbandonedAccounts");
        expect(message).toMatch(/\b1 of \d+ accounts failed\b/);
        expect(message).not.toContain(b);
      } finally {
        await releaseGate().catch(() => {});
      }
      const left = await readUnscoped(mutator!,
        `select id::text as id from users where id = any($1::uuid[]) order by id`,
        [`{${[a, b, c].join(",")}}`]);
      expect((left as { id: string }[]).map((r) => r.id)).toEqual([b]);
    }, 60_000);

    it("the sweep finishes on a store holding a single connection", async () => {
      // #1405: with maxConnections 1 an outer transaction holds the pool's only slot, so every
      // per-account transaction would wait on the connection its own method keeps — the sweep
      // must open them with no outer transaction at all. The bound names the hang rather than
      // waiting on it.
      const one = await postgresStore(PG_URL!, { maxConnections: 1, now: () => clock.now });
      try {
        const rt = new AccessRuntime(one, clock, crypto.randomUUID());
        await rt.createAccounts(2);
        const bound = new Date("2020-06-01T00:00:00Z").getTime();
        await mutator!`begin`;
        await mutator!`select set_config('app.unscoped', 'on', true)`;
        await mutator!.unsafe(`update users set created_at = '2020-01-01T00:00:00Z'
          where id in ($1::uuid, $2::uuid)`, [await rt.id(0), await rt.id(1)]);
        await mutator!`commit`;
        const swept = await Promise.race([
          one.pruneAbandonedAccounts(bound),
          Bun.sleep(10_000).then(() => "hung" as const),
        ]);
        expect(swept).not.toBe("hung");
        // This test's two, plus whatever shells other runs of this file left back-dated.
        expect(swept).toBeGreaterThanOrEqual(2);
      } finally {
        await one.close();
      }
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

    it("a delivery that follows the friend's merge drops the abandoned try's locks", async () => {
      // Try 1 of a delivery on a merged-away friend takes account:F's key, finds the row gone,
      // follows merged_users to the survivor and retries — in a SAVEPOINT, or try 1's locks survive
      // into the next lockAccounts, which then takes the grown set while still holding them: the
      // out-of-order take the gate exists to exclude. While try 2 parks on the survivor's users
      // row, pg_locks on its backend must name ONLY try 2's key — account:F's still being held
      // names the bug. (Which of the two hashed keys sorts first is luck; the check is the
      // stronger one: nothing of the abandoned try remains.)
      const rt = new AccessRuntime(pg!, clock, crypto.randomUUID());
      await rt.createAccounts(4);
      await invite(0, 1)(rt);   // F=1 is referred by 0
      await invite(3, 2)(rt);   // the survivor is referred by 3 — try 2's set grows once more
      await merge(1, 2)(rt);    // merged_users[1]=2; users(1) is gone
      const uuid1 = await rt.id(1), uuid2 = await rt.id(2), uuid3 = await rt.id(3);
      const release = await holdRow(probe!, `select 1 from users where id = $1::uuid`, uuid2);
      const delivery = rt.store.grantReferralWeek(uuid1, t0, 7, `${crypto.randomUUID()}-tx`, `${crypto.randomUUID()}-orig`);
      const pid = await waitRowPark(probe!);
      const held = await probe!`select objid::int as k from pg_locks
        where pid = ${pid} and locktype = 'advisory' and granted`;
      const [{ k: wanted }] = await probe!`select hashtext('account:' || ${uuid2}::uuid::text)::int as k`;
      expect((held as { k: number }[]).map((r) => r.k)).toEqual([wanted]);
      await release();
      expect(await delivery).toBe(true); // the reward lands on the survivor's referrer
      const grant = await readUnscoped(probe!,
        `select referrer_id::text as r from referral_grants where referred_id = $1::uuid`, [uuid2]);
      expect((grant as { r: string }[]).map((r) => r.r)).toEqual([uuid3]);
    }, 60_000);

    it("a delivery that cannot settle in three tries throws and wrote nothing", async () => {
      // The referrer set keeps changing under the gate: a second writer moves the grant's
      // referrer_id each time the retried try parks on the next barrier key — what a merge's
      // repoint does, sequenced so it lands INSIDE the hint-to-locks window every time. The
      // third unsettled try throws; the handler turns it into the 500 that makes RevenueCat
      // redeliver (api/revenuecat.ts names the mapping), and the savepoints wrote nothing.
      const rt = new AccessRuntime(pg!, clock, crypto.randomUUID());
      await rt.createAccounts(6);
      await invite(0, 1)(rt);
      await reward(1, 0, 7, 0, t0)(rt); // grant{1,0} — the referrer the mutator moves
      const f = await rt.id(1), r3 = await rt.id(3), r4 = await rt.id(4), r5 = await rt.id(5);
      const six = await Promise.all([0, 1, 2, 3, 4, 5].map((n) => rt.id(n)));
      const sixArr = `{${six.join(",")}}`; // array LITERAL: unsafe binds a JS array as csv text
      const txId = `${crypto.randomUUID()}-tx`;
      const before = await readUnscoped(mutator!,
        `select id::text as id, bonus_until, referral_banked_days
           from users where id = any($1::uuid[]) order by id`, [sixArr]);
      const relF = await holdAdvisory(probe!, f);
      const rel3 = await holdAdvisory(probe2!, r3);
      const rel4 = await holdAdvisory(probe3!, r4);
      const move = async (to: string) => {
        await mutator!`begin`;
        await mutator!`select set_config('app.unscoped', 'on', true)`;
        await mutator!.unsafe(
          `update referral_grants set referrer_id = $1::uuid where referred_id = $2::uuid`, [to, f]);
        await mutator!`commit`;
      };
      const delivery = rt.store.grantReferralWeek(f, t0, 7, txId, `${crypto.randomUUID()}-orig`);
      for (const [parkedOn, moveTo, release] of [[f, r3, relF], [r3, r4, rel3], [r4, r5, rel4]] as const) {
        await waitAdvisoryPark(mutator!, parkedOn); // the try is parked at its gate, holding nothing
        await move(moveTo);                       // its view then names a referrer it never gated
        await release();
      }
      const err = await delivery.then(
        () => { throw new Error("the delivery settled on a referrer set that kept growing"); },
        (e: unknown) => e as Error,
      );
      expect(err.message).toBe("deliverReferralReward: payment — the referral's accounts changed under the gate");
      for (const id of [f, r3, r4, r5]) expect(err.message).not.toContain(id); // #1412 item 3: no account id
      const refunds = await readUnscoped(mutator!,
        `select count(*)::int as n from referral_refunds where transaction_id = $1`, [txId]);
      expect((refunds as { n: number }[])[0]!.n).toBe(0);
      const grants = await readUnscoped(mutator!,
        `select referrer_id::text as r from referral_grants where referred_id = $1::uuid`, [f]);
      expect((grants as { r: string }[]).map((r) => r.r)).toEqual([r5]); // the mutator's write stands
      const after = await readUnscoped(mutator!,
        `select id::text as id, bonus_until, referral_banked_days
           from users where id = any($1::uuid[]) order by id`, [sixArr]);
      expect(after).toEqual(before); // no free-day column moved on this test's six accounts
    }, 60_000);

    it("a redeem that reaches the account behind a merge parked on its row answers 'gone'", async () => {
      // #1342, merge-first order: mergeUsers(A->B) is parked on users(A) holding the account's
      // gate, so the redeem queues behind it — on the insert's foreign-key key-share today, on
      // the gate itself after the fix. The release lets the merge delete A and commit; today's
      // redeem then inserts for a users row that is gone and Postgres refuses it (23503), while
      // a gated redeem wakes, finds no users(A) under the lock, and answers 'gone'.
      const rt = new AccessRuntime(pg!, clock, crypto.randomUUID());
      await rt.createAccounts(2);
      await rt.preparePromoCodes();
      const a = await rt.id(0), b = await rt.id(1);
      const code = rt.promoCode(7);
      const releaseRow = await holdRow(probe!, `select 1 from users where id = $1::uuid`, a);
      const merged = rt.store.mergeUsers(a, b);
      try {
        await waitRowParks(probe!, 1);          // the merge is parked on users(A)
        const redeemed = rt.store.redeemPromoCampaign(a, code, clock.now);
        await waitAdvisoryPark(probe!, a);      // the redeem is parked on the merge's gate key
        await releaseRow();
        expect(await merged).toBeTypeOf("number");
        expect(await redeemed).toBe("gone");
      } finally {
        await releaseRow().catch(() => {});
      }
    }, 60_000);

    it("a redeem parked on the code row while a merge removes the account still lands", async () => {
      // #1342, redeem-first order: the redeem holds promo_codes FOR UPDATE and the account's
      // gate for its whole transaction, so mergeUsers(A->B) parks on the gate underneath it —
      // today it does NOT (redeem holds no key of A's), commits, and the released redeem's insert
      // dies on promo_redemptions_user_id_fkey. Gated, the redeem finishes on the live row and
      // the merge then moves its promo_redemptions row to B.
      const rt = new AccessRuntime(pg!, clock, crypto.randomUUID());
      await rt.createAccounts(2);
      await rt.preparePromoCodes();
      const a = await rt.id(0), b = await rt.id(1);
      const code = rt.promoCode(7);
      const releaseCode = await holdRow(probe!, `select 1 from promo_codes where code = $1`, code);
      const redeemed = rt.store.redeemPromoCampaign(a, code, clock.now);
      try {
        await waitRowParks(probe!, 1);          // the redeem is parked on the code row, gate held
        const merged = rt.store.mergeUsers(a, b); // only then — it cannot win the gate
        await waitAdvisoryPark(probe!, a);      // it is parked on the redeem's key
        await releaseCode();
        expect(await redeemed).toBe("ok");
        expect(await merged).toBeTypeOf("number");
      } finally {
        await releaseCode().catch(() => {});
      }
      expect(await rt.store.hasPromoRedemption(b, code)).toBe(true); // moved to the survivor
    }, 60_000);

    it("a sponsor redeem that reaches the account behind a merge parked on its row answers 'gone'", async () => {
      // #1412, merge-first order, staged as the campaign race: mergeUsers(A->B) parked on users(A)
      // holding the account's gate. Before #1412 the sponsor redeem held no key of A's: its
      // update's `exists` saw the not-yet-committed A and spent the code, and creditDays then
      // waited on the merge's row lock and silently credited nothing — 'ok', spent, no days.
      // Gated, it parks on the merge's key and answers 'gone'; the code stays UNSPENT.
      const rt = new AccessRuntime(pg!, clock, crypto.randomUUID());
      await rt.createAccounts(2);
      const a = await rt.id(0), b = await rt.id(1);
      const sponsorId = crypto.randomUUID(), code = crypto.randomUUID();
      await rt.store.issueSponsorCode({ sponsorId, login: "octo", days: 7, code });
      const releaseRow = await holdRow(probe!, `select 1 from users where id = $1::uuid`, a);
      const merged = rt.store.mergeUsers(a, b);
      try {
        await waitRowParks(probe!, 1);          // the merge is parked on users(A), gate held
        const redeemed = rt.store.redeemSponsorCode(a, code, clock.now);
        await waitAdvisoryPark(probe!, a);      // the redeem is parked on the merge's gate key
        await releaseRow();
        expect(await merged).toBeTypeOf("number");
        expect(await redeemed).toBe("gone");
      } finally {
        await releaseRow().catch(() => {});
      }
      const row = (await rt.store.sponsorCodes()).find((r) => r.code === code);
      expect(row?.redeemedAt).toBeNull();      // nothing was redeemed
    }, 60_000);

    it("a sponsor redeem parked on the code row while a merge removes the account still lands", async () => {
      // #1412, redeem-first order: before #1412 the redeem took no key of A's, so the merge
      // committed underneath while its update parked on the sponsor_codes row — released, the
      // `exists` found A gone and the redeem answered 'already' though nothing was redeemed
      // (#1410 item 4). Gated, the merge parks on the account's key, the redeem spends once and
      // credits A, and the merge carries the days to B — one spend, one grant, on the survivor.
      const rt = new AccessRuntime(pg!, clock, crypto.randomUUID());
      await rt.createAccounts(2);
      const a = await rt.id(0), b = await rt.id(1);
      const sponsorId = crypto.randomUUID(), code = crypto.randomUUID();
      await rt.store.issueSponsorCode({ sponsorId, login: "octo", days: 7, code });
      const releaseCode = await holdRow(probe!, `select 1 from sponsor_codes where code = $1`, code);
      const redeemed = rt.store.redeemSponsorCode(a, code, clock.now);
      try {
        await waitRowParks(probe!, 1);          // the redeem is parked on the code row, gate held
        const merged = rt.store.mergeUsers(a, b); // only then — it cannot win the gate
        await waitAdvisoryPark(probe!, a);      // it is parked on the redeem's key
        await releaseCode();
        expect(await redeemed).toBe("ok");
        expect(await merged).toBeTypeOf("number");
      } finally {
        await releaseCode().catch(() => {});
      }
      expect(await rt.store.bonusUntil(b)).not.toBeNull(); // the merge carried the days to B
      const row = (await rt.store.sponsorCodes()).find((r) => r.code === code);
      expect(row?.redeemedAt).not.toBeNull();   // spent exactly once
    }, 60_000);
  });

  // Purchase and transfer deliveries at the same time (#1392). With the guarded `where` lifted
  // into `decidePurchase`/`decideTransfer` on the locked read, each pair must still land as one of
  // its two serial orders — the parked reader re-decides on the row the first writer committed.
  describe("purchases and transfers at the same time on Postgres", () => {
    const t0 = iso(HISTORY_BASE_MS), t1 = iso(HISTORY_BASE_MS + 60_000), t2 = iso(HISTORY_BASE_MS + 120_000);
    const holds = (account: number, product: string): RacePrepare =>
      async (rt) => { await lifetime(account, product, t0)(rt); };

    it("two subscription events on one account", async () => {
      await expectRace(
        [
          { name: "purchase", run: purchase(0, t0) },
          { name: "renewal", run: renewal(0, t1) },
        ],
        none, 3, { user: 0 },
      );
    }, 60_000);

    it("two lifetime events on one account", async () => {
      // The proof the NO KEY UPDATE path needs: the second delivery's read waits on the first's
      // row lock, and READ COMMITTED hands it the row the first committed — so the later event
      // wins whichever order the locks came in, and the earlier one's write is refused stale.
      await expectRace(
        [
          { name: "newer", run: lifetime(0, "life-b", t1) },
          { name: "older", run: lifetime(0, "life-a", t0) },
        ],
        none, 3, { user: 0 },
      );
    }, 60_000);

    it("a subscription and a lifetime event on one account", async () => {
      await expectRace(
        [
          { name: "purchase", run: purchase(0, t0) },
          { name: "lifetime", run: lifetime(0, "life", t1) },
        ],
        none, 3, { user: 0 },
      );
    }, 60_000);

    it("a purchase and a transfer of that account", async () => {
      // The source holds a live subscription; the destination holds a dated free week with a
      // live grant on it — whichever order runs, the transfer banks the week and relabels the
      // grant, so free days and the grant bucket move under the race, not only the record.
      const holds = async (rt: AccessRuntime) => {
        await purchase(0, t0)(rt);
        await invite(1, 2)(rt);
        await reward(2, 0, 7, 0, t0)(rt);
      };
      await expectRace(
        [
          { name: "purchase", run: purchase(0, t1) },
          { name: "transfer", run: transfer(0, 1, t2) },
        ],
        holds, 3, { user: 0 }, true,
      );
    }, 60_000);

    it("a purchase and a sign-in merge of that account", async () => {
      // Serial [merge, purchase]: the merge deletes the row and the purchase finds no account.
      // Serial [purchase, merge]: the merge carries the landed period to the survivor.
      await expectRace(
        [
          { name: "purchase", run: purchase(0, t1) },
          { name: "merge", run: merge(0, 1) },
        ],
        none, 3, { user: 0 },
      );
    }, 60_000);

    it("two opposite transfers", async () => {
      const both = async (rt: AccessRuntime) => {
        await lifetime(0, "life-a", t0)(rt);
        await lifetime(1, "life-b", t0)(rt);
      };
      await expectRace(
        [
          { name: "0-to-1", run: transfer(0, 1, t1) },
          { name: "1-to-0", run: transfer(1, 0, t1) },
        ],
        both, 3, { user: 0 },
      );
    }, 60_000);
  });
} else {
  describe.skip("referral rewards at the same time on Postgres", () => {});
}
