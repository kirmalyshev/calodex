// Test harness for the access rules: paid periods, the dated free week and banked days.
//
// It is deliberately not part of the server. PRs that change those rules replay the same seeded
// histories through both store implementations and compare what the public store port exposes
// after every step. Everything a history needs is logical — account numbers, reward series and
// transaction labels — so a failing history can be replayed or shortened without depending on the
// UUIDs or referral codes one particular run minted.

import { entitlementLive, referralBonusEnd } from "@eait/shared";
import type { EntitlementPatch, Store } from "./store.ts";

export const HISTORY_DAY_MS = 86_400_000;
export const HISTORY_BASE_MS = Date.parse("2027-01-01T00:00:00.000Z");

export type BoundaryOffset = -1 | 0 | 1;

export type HistoryStep = { id: number } & (
  | { kind: "advance"; ms: number }
  | { kind: "boundary"; account: number; offset: BoundaryOffset; paidOnly: boolean }
  | { kind: "lapse"; account: number }
  | { kind: "purchase"; account: number; product: string; durationDays: number; trial: boolean; eventOffsetMs: number }
  | { kind: "renewal"; account: number; product: string; durationDays: number; trial: boolean; eventOffsetMs: number }
  | { kind: "refund-subscription"; account: number; product: string; eventOffsetMs: number; endOffsetMs: number }
  | { kind: "lifetime"; account: number; product: string; eventOffsetMs: number }
  | { kind: "refund-lifetime"; account: number; product: string; eventOffsetMs: number }
  | { kind: "transfer"; from: number; to: number; eventOffsetMs: number }
  | { kind: "merge"; from: number; to: number }
  | { kind: "free-code"; account: number; days: 3 | 7 | 30 }
  | { kind: "sponsor-code"; account: number; days: 3 | 7 | 30 }
  | { kind: "invite"; referrer: number; friend: number; days: number }
  | { kind: "reward"; friend: number; series: number; days: number; eventOffsetMs: number; tx: number }
  | { kind: "resize-reward"; friend: number; series: number; days: number; eventOffsetMs: number; tx: number }
  | { kind: "refund-reward"; friend: number; series: number; tx: number }
  | { kind: "repeat"; targetId: number }
);

type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;
type NonMutationKind = "repeat" | "advance" | "boundary" | "lapse";
type MutationStep = Exclude<HistoryStep, { kind: NonMutationKind }>;

export interface AccountSnapshot {
  entitlement: unknown;
  paidEnd: string | null;
  bonusUntil: string | null;
  bankedDays: number;
  freeEnd: string | null;
  accessEnd: string | "lifetime" | null;
  accessLive: boolean;
  reward: unknown;
  mergedInto: number | null;
}

export interface HistoryFailure {
  kind: "store-divergence" | "outcome-divergence" | "free-growth" | "repeat-mutation" | "move-growth" | "time-growth" | "error";
  stepIndex: number;
  step: HistoryStep | null;
  message: string;
  memory?: unknown;
  postgres?: unknown;
}

export type HistoryRunResult = { ok: true } | { ok: false; failure: HistoryFailure };

const iso = (ms: number): string => new Date(ms).toISOString();
const parse = (v: string | null): number => (v === null ? NaN : Date.parse(v));

/** JSON with object keys in one order, so two semantically equal port answers compare byte-for-byte. */
export function canonical(value: unknown): string {
  const write = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(write);
    if (v !== null && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(v as Record<string, unknown>).sort()) {
        const x = (v as Record<string, unknown>)[key];
        if (x !== undefined) out[key] = write(x);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(write(value));
}

/**
 * Free time in the whole-day unit the rules themselves use: dated days still ahead, plus the
 * part of the bank still ahead at `now`. The bank's own end is `referralBonusEnd`'s answer; a
 * bank with no subscription end has not started running and stays whole.
 */
export function freeDayCount(snapshot: AccountSnapshot, now: number): number {
  const bonus = parse(snapshot.bonusUntil);
  const dated = Number.isFinite(bonus) ? Math.ceil(Math.max(0, bonus - now) / HISTORY_DAY_MS) : 0;
  if (snapshot.bankedDays <= 0) return dated;
  const subscription = parse(snapshot.paidEnd);
  if (!Number.isFinite(subscription)) return dated + snapshot.bankedDays;
  const end = parse(referralBonusEnd(snapshot.bonusUntil, snapshot.bankedDays, snapshot.paidEnd));
  if (!Number.isFinite(end)) return dated;
  const starts = Math.max(subscription, Number.isFinite(bonus) ? bonus : -Infinity);
  const remaining = now < starts ? snapshot.bankedDays * HISTORY_DAY_MS : Math.max(0, end - now);
  return dated + Math.ceil(remaining / HISTORY_DAY_MS);
}

/**
 * One logical-account view of one store. Concrete user ids and referral codes are random in both
 * implementations, so they never leave this class unnormalised: every snapshot names logical slots.
 */
export class AccessRuntime {
  private readonly ids = new Map<number, string>();
  private readonly codeOwners = new Map<string, number>();
  private readonly rewards = new Map<number, { transaction: string; original: string; days: number; friend: number; referrer: number | null }>();

  constructor(
    readonly store: Store,
    readonly clock: { now: number },
    readonly run: string,
  ) {}

  async createAccounts(count: number): Promise<void> {
    for (let slot = 0; slot < count; slot++) {
      if (this.ids.has(slot)) continue;
      const { userId } = await this.store.upsertDeviceUser(`${crypto.randomUUID()}-${this.run}-${slot}`, "en");
      this.ids.set(slot, userId);
      const referral = await this.store.referralOf(userId);
      if (referral !== null) this.codeOwners.set(referral.code, slot);
    }
  }

  async preparePromoCodes(): Promise<void> {
    for (const days of [3, 7, 30] as const) {
      await this.store.putPromoCode({
        code: this.promoCode(days), kind: "free", days,
        discountCode: null, percent: null, checkoutUrl: null,
        expiresAt: iso(this.clock.now + 400 * HISTORY_DAY_MS), maxRedemptions: null,
      });
      await this.store.issueSponsorCode({
        sponsorId: `${this.run}-${days}`, login: "history", days, code: this.sponsorCode(days),
      });
    }
  }

  promoCode(days: 3 | 7 | 30): string {
    return `H${days}${this.run.replaceAll("-", "").slice(0, 20).toUpperCase()}`;
  }

  sponsorCode(days: 3 | 7 | 30): string {
    return `HS${days}${this.run.replaceAll("-", "").slice(0, 18).toUpperCase()}`;
  }

  async id(slot: number): Promise<string> {
    const id = this.ids.get(slot);
    if (id === undefined) throw new Error(`history names account ${slot}, which this run does not have`);
    return id;
  }

  /** Point two slots at each other's accounts — to impose an id order the random uuids didn't draw. */
  async swapSlots(a: number, b: number): Promise<void> {
    const ia = await this.id(a), ib = await this.id(b);
    this.ids.set(a, ib);
    this.ids.set(b, ia);
    for (const [code, slot] of this.codeOwners) {
      if (slot === a) this.codeOwners.set(code, b);
      else if (slot === b) this.codeOwners.set(code, a);
    }
  }

  private tx(series: number, n: number): string {
    return `${this.run}-s${series}-t${n}`;
  }

  private original(series: number): string {
    return `${this.run}-s${series}-original`;
  }

  /** The `EntitlementPatch` a step's delivery carries — the one mapping `apply` uses. */
  patchFor(step: MutationStep, eventAt?: string): EntitlementPatch | null {
    const at = eventAt ?? iso(this.clock.now + ("eventOffsetMs" in step ? step.eventOffsetMs : 0));
    const eventMs = Date.parse(at);
    if (step.kind === "purchase" || step.kind === "renewal") {
      return {
        expiresAt: iso(eventMs + step.durationDays * HISTORY_DAY_MS),
        productId: step.product, eventAt: at, trial: step.trial,
      };
    }
    if (step.kind === "refund-subscription") {
      return {
        expiresAt: iso(eventMs + step.endOffsetMs),
        productId: step.product, eventAt: at, trial: false,
      };
    }
    if (step.kind === "lifetime") return { lifetimeProductId: step.product, productId: step.product, eventAt: at };
    if (step.kind === "refund-lifetime") return { lifetimeProductId: null, productId: step.product, eventAt: at };
    return null;
  }

  /** Apply one mutation through the public port. `eventAt` is materialised by the player, so a repeat is byte-for-byte the same delivery. */
  async apply(step: MutationStep, eventAt?: string): Promise<unknown> {
    const at = eventAt ?? iso(this.clock.now + ("eventOffsetMs" in step ? step.eventOffsetMs : 0));
    if (step.kind === "purchase" || step.kind === "renewal" || step.kind === "refund-subscription"
        || step.kind === "lifetime" || step.kind === "refund-lifetime") {
      return await this.store.putEntitlement(await this.id(step.account), this.patchFor(step, eventAt)!);
    }
    if (step.kind === "transfer") return await this.store.moveEntitlement(await this.id(step.from), await this.id(step.to), at);
    if (step.kind === "merge") {
      // A target that is itself merged away cannot be the account a real sign-in resolved: that
      // target is always the surviving, already-identified account. A target can still be erased
      // between that resolution and this write; memory and Postgres diverge there, and
      // store.access-history.test.ts names that reachable race as a known divergence. This random
      // universe has no deletion event, so an absent target here is the generator-only shape.
      // The SOURCE may be gone — a retried sign-in merge is a real delivery both stores answer.
      const to = await this.id(step.to);
      if ((await this.store.referralOf(to)) === null) return "invalid";
      return await this.store.mergeUsers(await this.id(step.from), to);
    }
    if (step.kind === "free-code") {
      // KNOWN DIVERGENCE, characterized in store.access-history.test.ts: an authenticated request
      // can resolve this account before a sign-in merge and reach the store after it. Memory then
      // answers "already" while Postgres raises the redemption row's foreign key. Until that issue
      // is fixed this driver does not compare the delivery; the exclusion is not unreachability.
      const userId = await this.id(step.account);
      if ((await this.store.referralOf(userId)) === null) return "already";
      return await this.store.redeemPromoCampaign(userId, this.promoCode(step.days), this.clock.now);
    }
    if (step.kind === "sponsor-code") {
      // Unlike a campaign redemption, both stores answer "already" for a merged-away account:
      // the Postgres update is guarded on the users row. No precondition is needed here.
      return await this.store.redeemSponsorCode(await this.id(step.account), this.sponsorCode(step.days), this.clock.now);
    }
    if (step.kind === "invite") {
      const referrer = await this.store.referralOf(await this.id(step.referrer));
      if (referrer === null) return "unknown";
      const friendId = await this.id(step.friend);
      if ((await this.store.referralOf(friendId)) === null) return "already";
      return await this.store.redeemReferral(friendId, referrer.code, step.days);
    }
    if (step.kind === "reward" || step.kind === "resize-reward") {
      const transaction = this.tx(step.series, step.tx);
      const original = this.rewards.get(step.series)?.original ?? this.original(step.series);
      // The webhook names the SURVIVING account once the friend has merged away (#1381): it is the
      // delivery that reaches the states where `referred_by` and the grant's `referrer_id` differ.
      const friendId = await this.survivingId(step.friend);
      const referral = await this.store.referralOf(friendId);
      const referrer = referral?.referredBy == null ? null : (this.codeOwners.get(referral.referredBy) ?? null);
      const granted = await this.store.grantReferralWeek(friendId, at, step.days, transaction, original);
      if (granted) this.rewards.set(step.series, { transaction, original, days: step.days, friend: step.friend, referrer });
      return granted;
    }
    // A refund names one store transaction, exactly as the webhook does, and names the SURVIVING
    // account like a payment does. Before that payment's grant it is a well-formed delivery that
    // simply matches nothing.
    return await this.store.revokeReferralWeek(await this.survivingId(step.friend), this.tx(step.series, step.tx));
  }

  /** The account a delivery naming `slot` reaches today — after a sign-in merge, the survivor's. */
  private async survivingId(slot: number): Promise<string> {
    const id = await this.id(slot);
    return (await this.store.mergedInto(id)) ?? id;
  }

  /** The length this run last successfully gave a reward series, for the re-size gift's delta. */
  rewardDays(series: number): number | undefined {
    return this.rewards.get(series)?.days;
  }

  async snapshotAccount(slot: number): Promise<AccountSnapshot> {
    const id = await this.id(slot);
    const [entitlement, bonusUntil, bankedDays, reward, merged] = await Promise.all([
      this.store.getEntitlement(id), this.store.bonusUntil(id), this.store.bankedDays(id),
      this.store.referralOf(id), this.store.mergedInto(id),
    ] as const);
    const record = entitlement as { expiresAt: string | null; lifetimeProductId: string | null } | null;
    const paidEnd = record?.expiresAt ?? null;
    const freeEnd = referralBonusEnd(bonusUntil, bankedDays, paidEnd);
    const ends = [paidEnd, freeEnd].filter((x): x is string => x !== null).sort();
    const normalisedReward = reward === null ? null : {
      applied: reward.applied,
      referredBy: reward.referredBy === null ? null : (this.codeOwners.get(reward.referredBy) ?? -1),
      joined: reward.joined,
      subscribed: reward.subscribed,
      daysEarned: reward.daysEarned,
    };
    let mergedInto: number | null = null;
    if (merged !== null) {
      mergedInto = -1;
      for (const [slotOfId, userId] of this.ids) if (userId === merged) mergedInto = slotOfId;
    }
    return {
      entitlement,
      paidEnd,
      bonusUntil,
      bankedDays,
      freeEnd,
      accessEnd: record?.lifetimeProductId != null ? "lifetime" : (ends.at(-1) ?? null),
      accessLive: entitlementLive(record, this.clock.now, freeEnd),
      reward: normalisedReward,
      mergedInto,
    };
  }

  async snapshotAccounts(count: number): Promise<AccountSnapshot[]> {
    return await Promise.all(Array.from({ length: count }, (_, slot) => this.snapshotAccount(slot)));
  }
}

interface StoresForHistory {
  clock: { now: number };
  makeMemory: () => Store;
  postgres?: Store;
}

interface Materialized {
  step: MutationStep;
  eventAt?: string;
  applied: boolean;
}

const isMutation = (step: HistoryStep): step is MutationStep =>
  step.kind !== "repeat" && step.kind !== "advance" && step.kind !== "boundary" && step.kind !== "lapse";

const timed = (step: HistoryStep): step is Extract<HistoryStep, { eventOffsetMs: number }> =>
  "eventOffsetMs" in step;

/** Whether this delivery itself wrote anything; only such a delivery must be a no-op when repeated. */
const mutationApplied = (step: MutationStep, outcome: unknown): boolean => {
  if (step.kind === "free-code" || step.kind === "sponsor-code" || step.kind === "invite") return outcome === "ok";
  if (step.kind === "merge") return typeof outcome === "number";
  return outcome === true;
};

function expiryTarget(snapshots: AccountSnapshot[], account: number, paidOnly: boolean, now: number): number | null {
  const s = snapshots[account];
  if (s === undefined) return null;
  const ends = [s.paidEnd, ...(paidOnly ? [] : [s.freeEnd])]
    .filter((x): x is string => x !== null)
    .map(Date.parse)
    .filter((x) => Number.isFinite(x) && x >= now);
  if (ends.length === 0) return null;
  return Math.min(...ends);
}

function growthRecipient(step: HistoryStep, beforeRows: AccountSnapshot[]): number | null {
  if (step.kind === "free-code" || step.kind === "sponsor-code") return step.account;
  if (step.kind === "invite") return step.friend;
  if (step.kind === "reward" || step.kind === "resize-reward") {
    const reward = beforeRows[step.friend]?.reward;
    if (reward !== null && typeof reward === "object" && "referredBy" in reward) {
      const referrer = (reward as { referredBy?: unknown }).referredBy;
      if (typeof referrer === "number" && referrer >= 0) return referrer;
    }
  }
  return null;
}

/**
 * KNOWN calodex#1347: a subscription write whose new end is later than the stored one but already
 * over at `now` moves the bank's start forward, so already-spent days become ahead again. The net
 * names that open product case and allows only its largest whole-day rewind: the paid-end move after
 * the later of the old end and dated week, capped by the bank. A LIVE period gets nothing here.
 */
function lapsedSubscriptionRewindAllowance(
  step: MutationStep, before: AccountSnapshot, after: AccountSnapshot, outcome: unknown, now: number,
): number {
  if (outcome !== true) return 0;
  if (step.kind !== "purchase" && step.kind !== "renewal" && step.kind !== "refund-subscription") return 0;
  const oldEnd = parse(before.paidEnd);
  const newEnd = parse(after.paidEnd);
  if (!Number.isFinite(oldEnd) || !Number.isFinite(newEnd) || newEnd <= oldEnd || newEnd > now) return 0;
  const bonus = parse(before.bonusUntil);
  const start = Math.max(oldEnd, Number.isFinite(bonus) ? bonus : -Infinity);
  const moved = newEnd - start;
  if (moved <= 0) return 0;
  return Math.min(Math.ceil(moved / HISTORY_DAY_MS), before.bankedDays);
}

function growthAllowance(step: HistoryStep, outcome: unknown, priorRewardDays: number | undefined): number {
  if (step.kind === "free-code") return outcome === "ok" ? step.days : 0;
  if (step.kind === "sponsor-code") return outcome === "ok" ? step.days : 0;
  if (step.kind === "invite") return outcome === "ok" ? step.days : 0;
  if (step.kind === "reward") return outcome === true ? step.days : 0;
  // A re-size is a gift only by its growth; a smaller or equal one is a reduction, never new time.
  // With no earlier successful delivery it is the first grant, so its whole length is the gift.
  if (step.kind === "resize-reward") return outcome === true ? Math.max(0, step.days - (priorRewardDays ?? 0)) : 0;
  return 0;
}

/**
 * Play one logical history on memory and, when supplied, real Postgres. Every step is followed by
 * a complete public-port comparison; the free-time invariants are local to one store, so equally
 * wrong implementations cannot hide behind equality.
 */
export async function runAccessHistory(steps: HistoryStep[], stores: StoresForHistory, accountCount = 3): Promise<HistoryRunResult> {
  const memory = stores.makeMemory();
  const run = crypto.randomUUID();
  const mem = new AccessRuntime(memory, stores.clock, run);
  const pg = stores.postgres === undefined ? undefined : new AccessRuntime(stores.postgres, stores.clock, run);
  const materialized = new Map<number, Materialized>();
  try {
    await mem.createAccounts(accountCount);
    await mem.preparePromoCodes();
    if (pg !== undefined) {
      await pg.createAccounts(accountCount);
      await pg.preparePromoCodes();
    }

    const snapshots = async (): Promise<{ mem: AccountSnapshot[]; pg?: AccountSnapshot[] }> => {
      const memSnap = await mem.snapshotAccounts(accountCount);
      const pgSnap = pg === undefined ? undefined : await pg.snapshotAccounts(accountCount);
      return pgSnap === undefined ? { mem: memSnap } : { mem: memSnap, pg: pgSnap };
    };
    const compare = async (stepIndex: number, step: HistoryStep | null): Promise<HistoryFailure | null> => {
      if (pg === undefined) return null;
      const both = await snapshots();
      if (canonical(both.mem) !== canonical(both.pg)) {
        return {
          kind: "store-divergence", stepIndex, step,
          message: "memory and Postgres expose different access state",
          memory: both.mem, postgres: both.pg,
        };
      }
      return null;
    };

    const initialDivergence = await compare(-1, null);
    if (initialDivergence !== null) return { ok: false, failure: initialDivergence };

    for (let index = 0; index < steps.length; index++) {
      const step = steps[index];
      if (step === undefined) continue;

      if (step.kind === "advance" || step.kind === "boundary" || step.kind === "lapse") {
        const before = await snapshots();
        const freeCounts = (rows: AccountSnapshot[]): number[] => rows.map((row) => freeDayCount(row, stores.clock.now));
        const beforeCounts = { mem: freeCounts(before.mem), pg: before.pg === undefined ? undefined : freeCounts(before.pg) };
        if (step.kind === "advance") {
          stores.clock.now += step.ms;
        } else {
          const paidOnly = step.kind === "lapse" ? true : step.paidOnly;
          const offset = step.kind === "lapse" ? 1 : step.offset;
          const target = expiryTarget(before.mem, step.account, paidOnly, stores.clock.now);
          const at = target === null ? stores.clock.now + HISTORY_DAY_MS : Math.max(stores.clock.now, target + offset);
          stores.clock.now = at;
        }
        const after = await snapshots();
        const sides = [
          { name: "memory", beforeRows: before.mem, afterRows: after.mem, beforeCounts: beforeCounts.mem },
          ...(before.pg !== undefined && after.pg !== undefined && beforeCounts.pg !== undefined
            ? [{ name: "postgres", beforeRows: before.pg, afterRows: after.pg, beforeCounts: beforeCounts.pg }]
            : []),
        ];
        for (const side of sides) {
          for (let account = 0; account < accountCount; account++) {
            const beforeCount = side.beforeCounts[account]!;
            const afterCount = freeDayCount(side.afterRows[account]!, stores.clock.now);
            if (afterCount > beforeCount) {
              return { ok: false, failure: {
                kind: "time-growth", stepIndex: index, step,
                message: `${side.name}: account ${account}'s free days grew from ${beforeCount} to ${afterCount} while only time moved`,
                memory: { before: before.mem[account], after: after.mem[account] },
                postgres: before.pg === undefined || after.pg === undefined ? undefined : { before: before.pg[account], after: after.pg[account] },
              } };
            }
          }
        }
      } else {
        let mutation: Materialized | null = null;
        if (step.kind === "repeat") {
          mutation = materialized.get(step.targetId) ?? null;
        } else if (isMutation(step)) {
          mutation = { step, applied: false, ...(timed(step) ? { eventAt: iso(stores.clock.now + step.eventOffsetMs) } : {}) };
          materialized.set(step.id, mutation);
        }
        if (mutation !== null) {
          const before = await snapshots();
          const wasApplied = mutation.applied;
          const priorRewardDays = mutation.step.kind === "resize-reward" ? mem.rewardDays(mutation.step.series) : undefined;
          let memoryOutcome: unknown;
          let postgresOutcome: unknown;
          try {
            memoryOutcome = await mem.apply(mutation.step, mutation.eventAt);
            postgresOutcome = pg === undefined ? undefined : await pg.apply(mutation.step, mutation.eventAt);
          } catch (error) {
            return { ok: false, failure: {
              kind: "error", stepIndex: index, step,
              message: error instanceof Error ? error.message : String(error),
            } };
          }
          const after = await snapshots();

          if (pg !== undefined && canonical(memoryOutcome) !== canonical(postgresOutcome)) {
            return { ok: false, failure: {
              kind: "outcome-divergence", stepIndex: index, step,
              message: "the two stores answered the same delivery differently",
              memory: memoryOutcome, postgres: postgresOutcome,
            } };
          }

          if (mutationApplied(mutation.step, memoryOutcome)) mutation.applied = true;

          if (step.kind === "repeat" && wasApplied && (canonical(before.mem) !== canonical(after.mem) || (before.pg !== undefined && canonical(before.pg) !== canonical(after.pg)))) {
            return { ok: false, failure: {
              kind: "repeat-mutation", stepIndex: index, step,
              message: "a repeated delivery changed the exposed state",
              memory: { before: before.mem, after: after.mem }, postgres: { before: before.pg, after: after.pg },
            } };
          }

          const allowance = growthAllowance(
            mutation.step,
            memoryOutcome,
            priorRewardDays,
          );
          const moving = mutation.step.kind === "transfer" || mutation.step.kind === "merge";
          const recipient = growthRecipient(mutation.step, before.mem);
          const sides = [
            { name: "memory", beforeRows: before.mem, afterRows: after.mem },
            ...(before.pg !== undefined && after.pg !== undefined ? [{ name: "postgres", beforeRows: before.pg, afterRows: after.pg }] : []),
          ];
          for (const side of sides) {
            let gains = 0;
            let rewindAllowance = 0;
            const accountAllowance = (account: number): number => {
              const rewind = lapsedSubscriptionRewindAllowance(
                mutation.step, side.beforeRows[account]!, side.afterRows[account]!, memoryOutcome, stores.clock.now,
              );
              rewindAllowance += rewind;
              return allowance + rewind;
            };
            for (let account = 0; account < accountCount; account++) {
              const beforeCount = freeDayCount(side.beforeRows[account]!, stores.clock.now);
              const afterCount = freeDayCount(side.afterRows[account]!, stores.clock.now);
              const growth = afterCount - beforeCount;
              if (growth <= 0) continue;
              gains += growth;
              const allowed = accountAllowance(account);
              const wrongAccount = recipient !== null && account !== recipient;
              if (!moving && (allowed === 0 || growth > allowed || wrongAccount)) {
                return { ok: false, failure: {
                  kind: "free-growth", stepIndex: index, step,
                  message: wrongAccount
                    ? `${side.name}: account ${account} gained ${growth} free day(s); only account ${recipient} was entitled`
                    : `${side.name}: account ${account} gained ${growth} free day(s) outside a gift or named rewind of at most ${allowed}`,
                  memory: { before: before.mem[account], after: after.mem[account] },
                  postgres: before.pg === undefined || after.pg === undefined ? undefined : { before: before.pg[account], after: after.pg[account] },
                } };
              }
            }
            if (!moving && gains > allowance + rewindAllowance) {
              return { ok: false, failure: {
                kind: "free-growth", stepIndex: index, step,
                message: `${side.name}: free-day gains over all accounts total ${gains}, above a gift or named rewind of at most ${allowance + rewindAllowance}`,
                memory: { before: before.mem, after: after.mem },
                postgres: before.pg === undefined || after.pg === undefined ? undefined : { before: before.pg, after: after.pg },
              } };
            }
            if (moving) {
              const sum = (rows: AccountSnapshot[]): number => rows.reduce((n, row) => n + freeDayCount(row, stores.clock.now), 0);
              const beforeSum = sum(side.beforeRows);
              const afterSum = sum(side.afterRows);
              if (afterSum > beforeSum) {
                return { ok: false, failure: {
                  kind: "move-growth", stepIndex: index, step,
                  message: `${side.name}: a ${mutation.step.kind} grew the accounts' free days together from ${beforeSum} to ${afterSum}`,
                  memory: { before: before.mem, after: after.mem },
                  postgres: before.pg === undefined || after.pg === undefined ? undefined : { before: before.pg, after: after.pg },
                } };
              }
            }
          }
        }
      }

      const divergence = await compare(index, step);
      if (divergence !== null) return { ok: false, failure: divergence };
    }
    return { ok: true };
  } finally {
    await memory.close();
  }
}

/** A tiny deterministic generator. The seed is the whole input: no wall clock and no system randomness. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a += 0x6D2B79F5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = <T>(r: () => number, values: readonly T[]): T => values[Math.floor(r() * values.length)]!;
const int = (r: () => number, lo: number, hi: number): number => lo + Math.floor(r() * (hi - lo + 1));

/**
 * One pseudo-random history. The first three steps are a deliberate spine — invite, first paid
 * period, reward — so every seed exercises the reward path; everything after that is shuffled by
 * the seed, including out-of-order event times, exact expiry boundaries, repeated deliveries and
 * moves in both directions.
 */
export function generateHistory(seed: number, index: number, length: number): HistoryStep[] {
  const r = rng((seed + index * 0x9E3779B9) >>> 0);
  const out: HistoryStep[] = [];
  const add = (step: WithoutId<HistoryStep>): void => {
    out.push({ ...step, id: out.length + 1 } as HistoryStep);
  };
  const account = () => int(r, 0, 2);
  const pair = (): [number, number] => {
    const a = account();
    let b = account();
    while (b === a) b = account();
    return [a, b];
  };
  const eventOffset = (): number => {
    const x = r();
    if (x < 0.08) return pick(r, [-1, 0, 1]);
    if (x < 0.16) return int(r, 1, 3_600_000);
    return -int(r, 0, 5 * HISTORY_DAY_MS);
  };

  add({ kind: "invite", referrer: 0, friend: 1, days: 7 });
  add({ kind: "purchase", account: 1, product: "monthly", durationDays: 30, trial: false, eventOffsetMs: 0 });
  add({ kind: "reward", friend: 1, series: 0, days: pick(r, [7, 14]), eventOffsetMs: 0, tx: 0 });
  add({ kind: "refund-subscription", account: 1, product: "monthly", eventOffsetMs: 1, endOffsetMs: -1 });

  while (out.length < length) {
    const x = r();
    if (x < 0.09) {
      add({ kind: "advance", ms: pick(r, [0, 1, 999, 3_600_000, HISTORY_DAY_MS, 3 * HISTORY_DAY_MS, 10 * HISTORY_DAY_MS]) });
    } else if (x < 0.17) {
      if (r() < 0.35) add({ kind: "lapse", account: account() });
      else add({ kind: "boundary", account: account(), offset: pick(r, [-1, 0, 1] as const), paidOnly: r() < 0.55 });
    } else if (x < 0.30) {
      const durationDays = pick(r, [7, 30, 30, 365]);
      add({
        kind: r() < 0.45 ? "renewal" : "purchase", account: account(), product: durationDays === 365 ? "yearly" : "monthly",
        durationDays, trial: durationDays === 7 && r() < 0.7, eventOffsetMs: eventOffset(),
      });
    } else if (x < 0.34) {
      add({
        kind: "refund-subscription", account: account(), product: r() < 0.8 ? "monthly" : "yearly",
        eventOffsetMs: eventOffset(), endOffsetMs: pick(r, [0, -1, -999, -3_600_000, -HISTORY_DAY_MS]),
      });
    } else if (x < 0.40) {
      const a = account();
      if (r() < 0.55) add({ kind: "lifetime", account: a, product: "lifetime", eventOffsetMs: eventOffset() });
      else add({ kind: "refund-lifetime", account: a, product: "lifetime", eventOffsetMs: eventOffset() });
    } else if (x < 0.50) {
      const [from, to] = pair();
      add({ kind: "transfer", from, to, eventOffsetMs: eventOffset() });
    } else if (x < 0.59) {
      const [from, to] = pair();
      add({ kind: "merge", from, to });
    } else if (x < 0.67) {
      if (r() < 0.62) add({ kind: "free-code", account: account(), days: pick(r, [3, 7, 30] as const) });
      else add({ kind: "sponsor-code", account: account(), days: pick(r, [3, 7, 30] as const) });
    } else if (x < 0.74) {
      const [referrer, friend] = pair();
      add({ kind: "invite", referrer, friend, days: pick(r, [7, 14]) });
    } else if (x < 0.81) {
      add({ kind: "reward", friend: account(), series: int(r, 0, 2), days: pick(r, [7, 14]), eventOffsetMs: eventOffset(), tx: int(r, 0, 4) });
    } else if (x < 0.87) {
      add({ kind: "resize-reward", friend: account(), series: int(r, 0, 2), days: pick(r, [7, 14]), eventOffsetMs: eventOffset(), tx: int(r, 5, 9) });
    } else if (x < 0.92) {
      add({ kind: "refund-reward", friend: account(), series: int(r, 0, 2), tx: int(r, 0, 9) });
    } else {
      const targets = out.filter((s) => s.kind !== "repeat" && s.kind !== "advance" && s.kind !== "boundary" && s.kind !== "lapse");
      if (targets.length > 1 && r() < 0.75) {
        add({ kind: "repeat", targetId: pick(r, targets).id });
      } else {
        add({ kind: "advance", ms: int(r, 1, 2 * HISTORY_DAY_MS) });
      }
    }
  }
  return out;
}
