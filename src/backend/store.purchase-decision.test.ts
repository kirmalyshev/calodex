// The purchase/transfer decision extracted pure (#1392), proven against the OLD rules before the
// stores switched to it. `legacyPurchase`/`legacyTransfer` below transcribe the rules the stores
// ran BEFORE the switch — the same decisions with the grant move derived the way the old callers
// derived it — and `decidePurchase`/`decideTransfer` are held to them on every input the generated
// histories produce. At 4ea689b3 the stores still ran the old code, so their answers there are the
// verbatim check; at the head they run the new functions, so the same file then pins the wiring:
// a wrong caller (wrong side, wrong grants answer) breaks the state equality the steps demand.
//
// The clocked record each decision needs is not on the store port, so the run tracks it itself:
// the clocks move only on covered steps, and the LEGACY answer — the one under comparison — is
// what moves the model, so a drift in the new decision cannot hide inside its own inputs.

import { SQL } from "bun";
import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import {
  AccessRuntime, HISTORY_BASE_MS, HISTORY_DAY_MS, generateHistory,
  type HistoryStep,
} from "./entitlement-history.testkit.ts";
import { memoryStore } from "./store.memory.ts";
import { postgresStore } from "./store.pg.ts";
import {
  decidePurchase, decideTransfer, freeDays, mergeEntitlements, planTransfer,
  type ClockedEntitlement, type EntitlementPatch, type FreeDaysState,
  type PurchaseDecision, type Store, type TransferDecision,
} from "./store.ts";

const PG_URL = process.env.TEST_DATABASE_URL;
const RUNS = Math.max(1, Number.parseInt(process.env.EAIT_PURCHASE_HISTORY_RUNS ?? "6", 10));
const STEPS = Math.max(8, Number.parseInt(process.env.EAIT_PURCHASE_HISTORY_STEPS ?? "20", 10));
const SEEDS = (process.env.EAIT_PURCHASE_HISTORY_SEED ?? "20270101").split(",").map((s) => Number.parseInt(s, 10));
const NONCE = crypto.randomUUID().slice(0, 8);

const clock = { now: HISTORY_BASE_MS };
const iso = (ms: number): string => new Date(ms).toISOString();

let pg: Store | undefined;
let probe: SQL | undefined;

beforeAll(async () => {
  if (PG_URL !== undefined) {
    pg = await postgresStore(PG_URL, { maxConnections: 2, now: () => clock.now });
    probe = new SQL(PG_URL, { max: 1 }); // raw connection to compare the grants' bucket per step
  }
});

afterAll(async () => {
  await probe?.close();
  await pg?.close();
  for (const [where, t] of totals) {
    console.log(`[history-compare] ${where}: ${JSON.stringify({ byKind: Object.fromEntries(t.byKind), applied: t.applied, refused: t.refused, stale: t.stale, gone: t.gone, moved: t.moved, toBank: t.toBank, toDate: t.toDate })}`);
  }
});

/** Per-runtime coverage counters, printed at the end so the run's reach is visible. */
const totals = new Map<string, { byKind: Map<string, number>; applied: number; refused: number; stale: number; gone: number; moved: number; toBank: number; toDate: number }>();
const bump = (where: string, f: (t: { byKind: Map<string, number>; applied: number; refused: number; stale: number; gone: number; moved: number; toBank: number; toDate: number }) => void): void => {
  let t = totals.get(where);
  if (t === undefined) totals.set(where, t = { byKind: new Map(), applied: 0, refused: 0, stale: 0, gone: 0, moved: 0, toBank: 0, toDate: 0 });
  f(t);
};

/** Every live grant row: the bucket is what a relabel writes and what `grants` must predict. */
type GrantRow = { referred: string; referrer: string; bucket: string; revoked: boolean };
const grantRows = async (): Promise<GrantRow[]> => {
  await probe!`begin`;
  await probe!`select set_config('app.unscoped', 'on', true)`;
  try {
    const rows = await probe!.unsafe(
      `select referred_id::text as r, referrer_id::text as f, bucket as b, revoked_at is not null as rev from referral_grants`,
    );
    return (rows as Record<string, unknown>[]).map((r) => ({
      referred: String(r.r), referrer: String(r.f), bucket: String(r.b), revoked: r.rev === true,
    }));
  } finally {
    await probe!`rollback`;
  }
};

/**
 * A covered step's `grants` answers must be ALL that moved a bucket: take the rows before and
 * after, apply the named moves to the before set, and demand exact equality. `to-bank` flips the
 * account's live grants to 'banked', `to-date` to 'bonus', `stay` leaves every row.
 */
const expectBucketMoves = async (before: GrantRow[], moves: [string, "stay" | "to-bank" | "to-date"][], label: string): Promise<void> => {
  const expected = new Map(before.map((g) => [g.referred, { ...g }]));
  for (const [id, move] of moves) {
    const want = move === "to-bank" ? "banked" : move === "to-date" ? "bonus" : null;
    if (want === null) continue;
    for (const g of expected.values()) if (g.referrer === id && !g.revoked) g.bucket = want;
  }
  const after = await grantRows();
  const actual = new Map(after.map((g) => [g.referred, g]));
  expect([...actual.keys()].sort(), `${label} — grant set changed`).toEqual([...expected.keys()].sort());
  for (const [k, g] of expected) {
    const a = actual.get(k)!;
    expect({ referrer: a.referrer, bucket: a.bucket, revoked: a.revoked }, `${label} — grant ${k}`).toEqual({ referrer: g.referrer, bucket: g.bucket, revoked: g.revoked });
  }
};

const PURCHASE_KINDS = new Set(["purchase", "renewal", "refund-subscription", "lifetime", "refund-lifetime"]);

/** The pre-refactor putEntitlement rule, transcribed: clock order per stream, conditional
 *  clearing. It calls the NEW `freeDays`, so a `grants` answer is checked where the write can be
 *  seen — the bucket comparison on Postgres — not by this reference alone. */
function legacyPurchase(
  record: ClockedEntitlement | null,
  free: FreeDaysState,
  patch: EntitlementPatch,
  now: number,
): PurchaseDecision {
  const at = Date.parse(patch.eventAt);
  const eventAt = record === null ? patch.eventAt
    : (Date.parse(record.eventAt) > at ? record.eventAt : patch.eventAt);
  if (patch.expiresAt !== undefined) {
    if (record?.expiresEventAt != null && Date.parse(record.expiresEventAt) >= at) {
      return { applied: false, reason: "stale" };
    }
    const days = freeDays(free, { kind: "subscription", expiresAt: patch.expiresAt, at: now });
    return {
      applied: true,
      record: {
        expiresAt: patch.expiresAt, expiresEventAt: patch.eventAt,
        lifetimeProductId: record?.lifetimeProductId ?? null,
        lifetimeEventAt: record?.lifetimeEventAt ?? null,
        productId: patch.productId, eventAt,
        trial: patch.trial === true, store: patch.store ?? null, sandbox: patch.sandbox === true,
      },
      // The OLD caller read the result one way: a set bonusUntil that came back cleared went to
      // the bank ("to-bank"); `bankedBecameDate` (now "to-date") it did not read — the decided
      // #1347 fold is NEW behaviour, so the answer passes through here and the bucket comparison
      // on Postgres is what checks the relabel it commands.
      freeDays: { ...days, grants: days.grants === "to-date" ? "to-date" : free.bonusUntil !== null && days.bonusUntil === null ? "to-bank" : "stay" },
    };
  }
  if (patch.lifetimeProductId === undefined) return { applied: false, reason: "empty" };
  if (record?.lifetimeEventAt != null && Date.parse(record.lifetimeEventAt) >= at) {
    return { applied: false, reason: "stale" };
  }
  if (patch.lifetimeProductId === null && (record?.lifetimeProductId ?? null) !== patch.productId) {
    return { applied: false, reason: "not-this-product" };
  }
  return {
    applied: true,
    record: {
      expiresAt: record?.expiresAt ?? null, expiresEventAt: record?.expiresEventAt ?? null,
      lifetimeProductId: patch.lifetimeProductId, lifetimeEventAt: patch.eventAt,
      productId: record?.productId ?? "", eventAt,
      trial: record?.trial ?? false, store: record?.store ?? null, sandbox: patch.sandbox === true,
    },
    freeDays: null,
  };
}

/** The pre-refactor moveEntitlement rule, transcribed — same conditional per-side free-day moves. */
function legacyTransfer(
  from: ClockedEntitlement, into: ClockedEntitlement | null,
  fromFree: FreeDaysState, intoFree: FreeDaysState,
  eventAt: string, now: number,
): TransferDecision | null {
  const plan = planTransfer(from, into, eventAt, now);
  if (plan === null) return null;
  const intoDays = plan.into.expiresAt === null ? null : (() => {
    const d = freeDays(intoFree, { kind: "transfer", expiresAt: plan.into.expiresAt, at: now });
    // The old caller unbanked on `bankedBecameDate` ("to-date") AND banked on the cleared date.
    return { ...d, grants: d.grants === "to-date" ? "to-date" as const : intoFree.bonusUntil !== null && d.bonusUntil === null ? "to-bank" as const : "stay" as const };
  })();
  const fromDays = from.expiresAt === null || plan.from.expiresAt !== null ? null : (() => {
    const d = freeDays({ ...fromFree, subscriptionExpiresAt: from.expiresAt }, { kind: "transfer-source", at: now });
    // The old caller unbanked on bankedBecameDate — the flag that is now the "to-date" answer.
    return { ...d, grants: d.grants };
  })();
  return {
    from: { record: plan.from, freeDays: fromDays },
    into: { record: plan.into, freeDays: intoDays },
  };
}

const freeStateOf = async (store: Store, userId: string): Promise<FreeDaysState> => ({
  subscriptionExpiresAt: (await store.getEntitlement(userId))?.expiresAt ?? null,
  bonusUntil: await store.bonusUntil(userId),
  bankedDays: await store.bankedDays(userId),
});

/** The port-visible fields a decision predicts, read back after the real delivery. */
const observed = async (store: Store, userId: string) => {
  const e = await store.getEntitlement(userId);
  return {
    record: e === null ? null : {
      expiresAt: e.expiresAt, productId: e.productId, trial: e.trial === true,
      store: e.store ?? null, sandbox: e.sandbox === true,
      lifetimeProductId: e.lifetimeProductId, eventAt: e.eventAt,
    },
    bonusUntil: await store.bonusUntil(userId),
    bankedDays: await store.bankedDays(userId),
  };
};

const recordView = (r: ClockedEntitlement | null) => r === null ? null : {
  expiresAt: r.expiresAt, productId: r.productId, trial: r.trial === true,
  store: r.store ?? null, sandbox: r.sandbox === true,
  lifetimeProductId: r.lifetimeProductId, eventAt: r.eventAt,
};

describe("the purchase decision extracted pure", () => {
  const rec = (over: Partial<ClockedEntitlement> = {}): ClockedEntitlement => ({
    expiresAt: null, expiresEventAt: null, lifetimeProductId: null, lifetimeEventAt: null,
    productId: "", eventAt: "2027-01-01T00:00:00.000Z", trial: false, sandbox: false, store: null,
    ...over,
  });
  const free = (over: Partial<FreeDaysState> = {}): FreeDaysState => ({
    subscriptionExpiresAt: null, bonusUntil: null, bankedDays: 0, ...over,
  });
  const patch = (over: { [K in keyof EntitlementPatch]?: EntitlementPatch[K] | undefined } = {}): EntitlementPatch => {
    const p: Record<string, unknown> = {
      expiresAt: iso(HISTORY_BASE_MS + 30 * HISTORY_DAY_MS), productId: "monthly",
      eventAt: iso(HISTORY_BASE_MS + 1000), trial: false, ...over,
    };
    for (const k of Object.keys(p)) if (p[k] === undefined) delete p[k];
    return p as unknown as EntitlementPatch;
  };

  it("answers late, equal and newer clocks for both grants, a wrong-product clear, trial and sandbox, and no record", () => {
    const bought = rec({ expiresAt: iso(HISTORY_BASE_MS + 60 * HISTORY_DAY_MS), expiresEventAt: iso(HISTORY_BASE_MS) });
    // A subscription event at the SAME clock is stale — the guard is strictly older-than.
    expect(decidePurchase(bought, free(), patch(), HISTORY_BASE_MS).applied).toBe(true);
    expect(decidePurchase(bought, free(), patch({ eventAt: iso(HISTORY_BASE_MS) }), HISTORY_BASE_MS))
      .toEqual({ applied: false, reason: "stale" });
    expect(decidePurchase(bought, free(), patch({ eventAt: iso(HISTORY_BASE_MS - 1000) }), HISTORY_BASE_MS))
      .toEqual({ applied: false, reason: "stale" });
    // The lifetime clock ignores the subscription's and vice versa.
    const withLife = rec({ lifetimeProductId: "life", lifetimeEventAt: iso(HISTORY_BASE_MS + 500) });
    expect(decidePurchase(withLife, free(), patch(), HISTORY_BASE_MS).applied).toBe(true);
    expect(decidePurchase(bought, free(), patch({ expiresAt: undefined, lifetimeProductId: "life" }), HISTORY_BASE_MS).applied).toBe(true);
    // A newer clock re-buys: the guard does not care that the product differs.
    expect(decidePurchase(withLife, free(), patch({ expiresAt: undefined, lifetimeProductId: "life2" }), HISTORY_BASE_MS))
      .toMatchObject({ applied: true, record: { lifetimeProductId: "life2" } });
    // Clearing: only the product that bought it may clear it.
    const clear = patch({ expiresAt: undefined, lifetimeProductId: null, productId: "other" });
    expect(decidePurchase(withLife, free(), clear, HISTORY_BASE_MS))
      .toEqual({ applied: false, reason: "not-this-product" });
    const cleared = decidePurchase(withLife, free(), patch({ expiresAt: undefined, lifetimeProductId: null, productId: "life" }), HISTORY_BASE_MS);
    expect(cleared).toMatchObject({ applied: true, record: { lifetimeProductId: null } });
    // Trial and sandbox ride the patch; an empty patch applies nothing.
    expect(decidePurchase(null, free(), patch({ trial: true, sandbox: true, store: "APP_STORE" }), HISTORY_BASE_MS))
      .toMatchObject({ applied: true, record: { trial: true, sandbox: true, store: "APP_STORE" } });
    expect(decidePurchase(null, free(), patch({ expiresAt: undefined }), HISTORY_BASE_MS))
      .toEqual({ applied: false, reason: "empty" });
    // No record at all: a subscription or a lifetime still lands, clocks at the event.
    expect(decidePurchase(null, free(), patch({ expiresAt: undefined, lifetimeProductId: "life" }), HISTORY_BASE_MS))
      .toMatchObject({ applied: true, record: { lifetimeProductId: "life", lifetimeEventAt: patch().eventAt, expiresAt: null } });
  });
});

describe("the old and the new answer on the same histories", () => {
  const stepLabel = (i: number, s: HistoryStep, where: string, seed: number) =>
    `step ${i} (${s.kind}) on ${where} — seed ${seed}`;

  for (const seed of SEEDS) for (let run = 0; run < RUNS; run++) {
    it(`seed ${seed} run ${run}: every covered step agrees`, async () => {
      clock.now = HISTORY_BASE_MS;
      const steps = generateHistory(seed, run, STEPS);
      // One label per invocation AND run: both stores share it (their deliveries must name the
      // same transaction ids) but earlier invocations' grant rows in the test database must never
      // satisfy this run's `subscriptionTaken` — the check reads original_transaction_id globally.
      const label = `run-${NONCE}-s${seed}-${run}`;
      const runtimes: [string, AccessRuntime][] = [["memory", new AccessRuntime(memoryStore({ now: () => clock.now }), clock, label)]];
      if (pg !== undefined) runtimes.push(["postgres", new AccessRuntime(pg, clock, label)]);
      for (const [, rt] of runtimes) await rt.createAccounts(3);
      // Per-slot clocked records; an ABSENT entry is a row the merge deleted, null a row with none.
      const models = new Map<string, Map<number, ClockedEntitlement | null>>(
        runtimes.map(([name]) => [name, new Map<number, ClockedEntitlement | null>([[0, null], [1, null], [2, null]])]),
      );
      // The two stores must decide IDENTICALLY per step: a grants answer that differs by runtime
      // is a divergence the field checks would not catch (a relabel leaves no bonusUntil trace).
      let stepDecision: { set: boolean; d: unknown } = { set: false, d: undefined };
      const sameDecision = (d: unknown, label: string): void => {
        if (stepDecision.set) expect(d, `${label} — runtime divergence`).toEqual(stepDecision.d);
        else stepDecision = { set: true, d };
      };

      type Mutation = Parameters<AccessRuntime["apply"]>[0];
      const materialized = new Map<number, { step: Mutation; eventAt: string | undefined }>();
      const isMutationStep = (s: HistoryStep): s is Mutation =>
        !["advance", "boundary", "lapse", "repeat"].includes(s.kind);
      const clockTarget = async (rt: AccessRuntime, step: HistoryStep): Promise<void> => {
        const paidOnly = step.kind === "lapse" ? true : (step as { paidOnly: boolean }).paidOnly;
        const offset = step.kind === "lapse" ? 1 : (step as { offset: number }).offset;
        const snap = await rt.snapshotAccounts(3);
        const row = snap[(step as { account: number }).account];
        const ends = [row?.paidEnd, ...(paidOnly ? [] : [row?.freeEnd])]
          .filter((x): x is string => x != null).map(Date.parse).filter((x) => x >= clock.now);
        clock.now = ends.length === 0 ? clock.now + HISTORY_DAY_MS : Math.max(clock.now, Math.min(...ends) + offset);
      };

      for (let i = 0; i < steps.length; i++) {
        const step = steps[i]!;
        if (step.kind === "advance") { clock.now += step.ms; continue; }
        if (step.kind === "boundary" || step.kind === "lapse") { await clockTarget(runtimes[0]![1], step); continue; }
        const played: { step: Mutation; eventAt: string | undefined } | undefined = step.kind === "repeat"
          ? materialized.get((step as { targetId: number }).targetId)
          : (isMutationStep(step) ? { step, eventAt: "eventOffsetMs" in step ? iso(clock.now + step.eventOffsetMs) : undefined } : undefined);
        if (played === undefined) continue;
        stepDecision = { set: false, d: undefined };
        if (step.kind !== "repeat") materialized.set(step.id, played);
        for (const [where, rt] of runtimes) {
          const model = models.get(where)!;
          const label = stepLabel(i, step, where, seed);
          const playedStep = played.step;
          if (PURCHASE_KINDS.has(playedStep.kind)) {
            const slot = (playedStep as { account: number }).account;
            const id = await rt.id(slot);
            const patch = rt.patchFor(playedStep as Parameters<typeof rt.patchFor>[0], played.eventAt)!;
            if (!model.has(slot)) {
              bump(where, (t) => { t.gone++; t.byKind.set(playedStep.kind, (t.byKind.get(playedStep.kind) ?? 0) + 1); });
              expect(await rt.store.putEntitlement(id, patch), label).toBe(false);
              continue;
            }
            bump(where, (t) => t.byKind.set(playedStep.kind, (t.byKind.get(playedStep.kind) ?? 0) + 1));
            const free = await freeStateOf(rt.store, id);
            const before = model.get(slot) ?? null;
            const legacy = legacyPurchase(before, free, patch, clock.now);
            bump(where, (t) => {
              if (legacy.applied) {
                t.applied++;
                if (legacy.freeDays?.grants === "to-bank") t.toBank++;
                if (legacy.freeDays?.grants === "to-date") t.toDate++;
              } else {
                t.refused++;
                if (legacy.reason === "stale") t.stale++;
              }
            });
            expect(decidePurchase(before, free, patch, clock.now), label).toEqual(legacy);
            sameDecision(legacy, label);
            const grantsBefore = where === "postgres" ? await grantRows() : undefined;
            expect(await rt.store.putEntitlement(id, patch), label).toBe(legacy.applied);
            if (grantsBefore !== undefined) {
              // The subscription path relabels both ways the decision names them: to-bank on a
              // cleared date, to-date when an already-over later end folds the bank (#1347).
              const move = !legacy.applied || legacy.freeDays === null ? "stay" as const
                : legacy.freeDays.grants === "to-bank" ? "to-bank" as const
                  : legacy.freeDays.grants === "to-date" ? "to-date" as const : "stay" as const;
              await expectBucketMoves(grantsBefore, [[id, move]], label);
            }
            if (legacy.applied) {
              const after = await observed(rt.store, id);
              expect(after.record, label).toEqual(recordView(legacy.record));
              expect({ bonusUntil: after.bonusUntil, bankedDays: after.bankedDays }, label)
                .toEqual({ bonusUntil: legacy.freeDays === null ? free.bonusUntil : legacy.freeDays.bonusUntil, bankedDays: legacy.freeDays === null ? free.bankedDays : legacy.freeDays.bankedDays });
              model.set(slot, legacy.record);
            }
            continue;
          }
          if (playedStep.kind === "transfer") {
            const fromId = await rt.id(playedStep.from), toId = await rt.id(playedStep.to);
            const at = played.eventAt!;
            const fromRec = model.has(playedStep.from) ? (model.get(playedStep.from) ?? null) : null;
            if (!model.has(playedStep.from) || !model.has(playedStep.to) || fromRec === null) {
              bump(where, (t) => { t.gone++; t.byKind.set("transfer", (t.byKind.get("transfer") ?? 0) + 1); });
              expect(await rt.store.moveEntitlement(fromId, toId, at), label).toBe(false);
              continue;
            }
            bump(where, (t) => t.byKind.set("transfer", (t.byKind.get("transfer") ?? 0) + 1));
            const intoRec = model.get(playedStep.to) ?? null;
            const fromFree = await freeStateOf(rt.store, fromId), intoFree = await freeStateOf(rt.store, toId);
            const legacy = legacyTransfer(fromRec, intoRec, fromFree, intoFree, at, clock.now);
            bump(where, (t) => {
              if (legacy === null) t.refused++;
              else {
                t.moved++;
                for (const f of [legacy.into.freeDays?.grants, legacy.from.freeDays?.grants]) {
                  if (f === "to-bank") t.toBank++;
                  if (f === "to-date") t.toDate++;
                }
              }
            });
            expect(decideTransfer(fromRec, intoRec, fromFree, intoFree, at, clock.now), label).toEqual(legacy);
            sameDecision(legacy, label);
            const grantsBefore = where === "postgres" ? await grantRows() : undefined;
            expect(await rt.store.moveEntitlement(fromId, toId, at), label).toBe(legacy !== null);
            if (grantsBefore !== undefined) {
              await expectBucketMoves(grantsBefore, [
                [toId, legacy?.into.freeDays?.grants ?? "stay"],
                [fromId, legacy?.from.freeDays?.grants ?? "stay"],
              ], label);
            }
            if (legacy !== null) {
              const afterInto = await observed(rt.store, toId), afterFrom = await observed(rt.store, fromId);
              expect(afterInto.record, label).toEqual(recordView(legacy.into.record));
              expect(afterFrom.record, label).toEqual(recordView(legacy.from.record));
              if (legacy.into.freeDays !== null) {
                expect({ bonusUntil: afterInto.bonusUntil, bankedDays: afterInto.bankedDays }, label)
                  .toEqual({ bonusUntil: legacy.into.freeDays.bonusUntil, bankedDays: legacy.into.freeDays.bankedDays });
              }
              if (legacy.from.freeDays !== null) {
                expect({ bonusUntil: afterFrom.bonusUntil, bankedDays: afterFrom.bankedDays }, label)
                  .toEqual({ bonusUntil: legacy.from.freeDays.bonusUntil, bankedDays: legacy.from.freeDays.bankedDays });
              }
              model.set(playedStep.from, legacy.from.record);
              model.set(playedStep.to, legacy.into.record);
            }
            continue;
          }
          if (playedStep.kind === "merge" && step.kind !== "repeat") {
            bump(where, (t) => t.byKind.set("merge", (t.byKind.get("merge") ?? 0) + 1));
            // mergeEntitlements + freeDays were already pure — this step pins the model to them so
            // later covered steps still see the real inputs, and the merge's grants answer is
            // checked against the callers' old bonusUntil-diff derivation.
            const to = await rt.id(playedStep.to);
            if ((await rt.store.referralOf(to)) === null) { await rt.apply(playedStep as Parameters<typeof rt.apply>[0], played.eventAt); continue; }
            const fromRec = model.get(playedStep.from) ?? null, intoRec = model.get(playedStep.to) ?? null;
            const fromId = await rt.id(playedStep.from);
            const rowGone = !model.has(playedStep.from);
            const fromFree = rowGone ? null : await freeStateOf(rt.store, fromId);
            const intoFree = await freeStateOf(rt.store, to);
            const paid = mergeEntitlements(fromRec, intoRec, clock.now);
            const merged = freeDays(intoFree, {
              kind: "merge", other: fromFree ?? { subscriptionExpiresAt: null, bonusUntil: null, bankedDays: 0 },
              expiresAt: paid?.expiresAt ?? null, at: clock.now,
            });
            // The OLD caller derivation for the bank move: a surviving date is gone while one
            // existed on either side before.
            const oldBank = merged.bonusUntil === null && (fromFree?.bonusUntil != null || intoFree.bonusUntil !== null);
            expect(merged.grants === "to-bank", `merge grants answer at ${label}`).toBe(oldBank);
            bump(where, (t) => { if (merged.grants === "to-bank") t.toBank++; if (merged.grants === "to-date") t.toDate++; });
            const outcome = await rt.apply(playedStep as Parameters<typeof rt.apply>[0], played.eventAt);
            if (typeof outcome === "number" || outcome === true) {
              const after = await observed(rt.store, to);
              expect(after.record, label).toEqual(recordView(paid));
              expect({ bonusUntil: after.bonusUntil, bankedDays: after.bankedDays }, label)
                .toEqual({ bonusUntil: merged.bonusUntil, bankedDays: merged.bankedDays });
              model.set(playedStep.to, paid);
              model.delete(playedStep.from);
            }
            continue;
          }
          await rt.apply(playedStep as Parameters<typeof rt.apply>[0], played.eventAt);
        }
      }
    });
  }
});
