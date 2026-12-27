// The purchase/transfer decision extracted pure (#1392), proven against the OLD rules before the
// stores switch to it. `legacyPurchase` and `legacyTransfer` below are the pre-refactor store rules
// copied verbatim — the derived grant move included — so `decidePurchase`/`decideTransfer` are held
// to them on every input the generated histories produce, while the real memory and Postgres
// stores answer the same steps through their untouched code and must match state-for-state.
//
// The clocked record each decision needs is not on the store port, so the run tracks it itself:
// the clocks move only on covered steps, and the LEGACY answer — the one under comparison — is
// what moves the model, so a drift in the new decision cannot hide inside its own inputs.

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
const SEED = Number.parseInt(process.env.EAIT_PURCHASE_HISTORY_SEED ?? "20270101", 10);

const clock = { now: HISTORY_BASE_MS };
const iso = (ms: number): string => new Date(ms).toISOString();

let pg: Store | undefined;

beforeAll(async () => {
  if (PG_URL !== undefined) pg = await postgresStore(PG_URL, { maxConnections: 2, now: () => clock.now });
});

afterAll(async () => {
  await pg?.close();
});

const PURCHASE_KINDS = new Set(["purchase", "renewal", "refund-subscription", "lifetime", "refund-lifetime"]);

/** The pre-refactor putEntitlement rule, verbatim: clock order per stream, conditional clearing. */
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
      // The OLD derivation: the date went to the bank when a set bonusUntil came back cleared.
      freeDays: { ...days, grants: free.bonusUntil !== null && days.bonusUntil === null ? "to-bank" : "stay" },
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

/** The pre-refactor moveEntitlement rule, verbatim — same conditional per-side free-day moves. */
function legacyTransfer(
  from: ClockedEntitlement, into: ClockedEntitlement | null,
  fromFree: FreeDaysState, intoFree: FreeDaysState,
  eventAt: string, now: number,
): TransferDecision | null {
  const plan = planTransfer(from, into, eventAt, now);
  if (plan === null) return null;
  const intoDays = plan.into.expiresAt === null ? null : (() => {
    const d = freeDays(intoFree, { kind: "transfer", expiresAt: plan.into.expiresAt, at: now });
    return { ...d, grants: intoFree.bonusUntil !== null && d.bonusUntil === null ? "to-bank" as const : "stay" as const };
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
  const stepLabel = (i: number, s: HistoryStep, where: string) =>
    `step ${i} (${s.kind}) on ${where} — seed ${SEED}`;

  for (let run = 0; run < RUNS; run++) {
    it(`run ${run}: every covered step agrees`, async () => {
      clock.now = HISTORY_BASE_MS;
      const steps = generateHistory(SEED, run, STEPS);
      const runtimes: [string, AccessRuntime][] = [["memory", new AccessRuntime(memoryStore({ now: () => clock.now }), clock, `run-${run}`)]];
      if (pg !== undefined) runtimes.push(["postgres", new AccessRuntime(pg, clock, `run-${run}`)]);
      for (const [, rt] of runtimes) await rt.createAccounts(3);
      // Per-slot clocked records; an ABSENT entry is a row the merge deleted, null a row with none.
      const models = new Map<string, Map<number, ClockedEntitlement | null>>(
        runtimes.map(([name]) => [name, new Map<number, ClockedEntitlement | null>([[0, null], [1, null], [2, null]])]),
      );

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
        if (step.kind !== "repeat") materialized.set(step.id, played);
        for (const [where, rt] of runtimes) {
          const model = models.get(where)!;
          const label = stepLabel(i, step, where);
          const playedStep = played.step;
          if (PURCHASE_KINDS.has(playedStep.kind)) {
            const slot = (playedStep as { account: number }).account;
            const id = await rt.id(slot);
            const patch = rt.patchFor(playedStep as Parameters<typeof rt.patchFor>[0], played.eventAt)!;
            if (!model.has(slot)) {
              expect(await rt.store.putEntitlement(id, patch), label).toBe(false);
              continue;
            }
            const free = await freeStateOf(rt.store, id);
            const before = model.get(slot) ?? null;
            const legacy = legacyPurchase(before, free, patch, clock.now);
            expect(decidePurchase(before, free, patch, clock.now), label).toEqual(legacy);
            expect(await rt.store.putEntitlement(id, patch), label).toBe(legacy.applied);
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
              expect(await rt.store.moveEntitlement(fromId, toId, at), label).toBe(false);
              continue;
            }
            const intoRec = model.get(playedStep.to) ?? null;
            const fromFree = await freeStateOf(rt.store, fromId), intoFree = await freeStateOf(rt.store, toId);
            const legacy = legacyTransfer(fromRec, intoRec, fromFree, intoFree, at, clock.now);
            expect(decideTransfer(fromRec, intoRec, fromFree, intoFree, at, clock.now), label).toEqual(legacy);
            expect(await rt.store.moveEntitlement(fromId, toId, at), label).toBe(legacy !== null);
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
