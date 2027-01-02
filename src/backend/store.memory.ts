// In-memory Store. What the tests run against, and what `bun run start:demo` runs against.
//
// It is a real implementation of the same interface, not a stub with holes: the user-scoping rules
// are enforced here exactly as they are in Postgres, so a test that proves "another user's meal id
// resolves to null" is proving something about the engine rather than about a mock's mood.

import type { AppId, DistributionChannel, MealReminders, ScreenTemplateDraft } from "@eait/shared";
import { FOOD_SOURCE_IDS, FUNNEL_DIMENSIONS, ONBOARDING_PLACES, TRANSLATED_FOOD_LANGS, effectiveAcqSource, REFERRAL_ALPHABET, REFERRAL_CODE_LENGTH, dateMinus, emptyHealthDay, entitlementLive, foldSearchMarks, referralBonusEnd, healthScore, localDate, mealIsGuessed, migrateActivityLevel, pushSenderOf, signsIn } from "@eait/shared";
import type {
  DayTotals, ExampleTable, FoodRef, HealthDay, Lang, MealMirrorRow, MealRecord, NotificationCopySet, OffProduct, StoredHealthWorkout,
  FunnelDimensions, FunnelFilters, OnboardingContentSet, OnboardingEvent,
  Profile, Provider, PushKind, PushTemplateRow, SavedMeal,
} from "@eait/shared";
import {
  DEFAULT_SESSION_TTL_MS, hashToken, newSessionToken, sessionRefreshAfterMs,
} from "./auth/tokens.ts";
import { timingSafeEqual } from "./auth/timingsafe.ts";
import { buildFoodIndex, searchFoodForms, searchFoodWords, searchPairTargets, searchWordExtras, extraTail } from "./food-index.ts";
import { PROMPT_DEFAULTS, PROMPT_KEYS } from "./llm/prompt.ts";
import { type ChatMessage,
  ADMIN_METRICS_MAX_DAYS, SWITCH_KEYS, VALUE_KEYS, ADMIN_USER_PAGE_MAX,
  PORTION_PRIOR_ROWS, blankProfile, decidePurchase, decideReferralReward, decideTransfer, freeDays, isTester, mergeEntitlements, portionPriorsFrom, type AdminUserRow, type FunnelAggregate,
  type MealPatch, type MealUndo, type MilestoneRow, type Role,
  type CampaignRow, type JobRecord, type OnboardingAssignment, type OnboardingExperiment, type ScreenTemplateRecord, type OnboardingExperimentFunnelRow, type ExperimentSurfaceCounts, type PendingMeal, type PortionCorrection, type ProfilePatch, type PromptRevision, type PushPlatform, type PushStatRow, type PushToken, type SendLogRow, type SwitchFlip, type AdminValueSet,
  type StoredEntitlement, type Store, type StoreOptions, type StoredPhoto, type LlmCall, type FreeDaysState, type ReferralRefusal, type ReferralRewardDecision, type ReferralRewardEvent, type ReferralRewardView, type ReferralStats,
  HELD_ANSWER_SEQ_RESERVE, HELD_MESSAGE_TRANSITIONS, type HeldMessage, type NewHeldMessage, type HeldLinePatch,
  type RecognitionWrite, type AdminRecognition, type AdminRecognitionListRow,
  type AdminOnboardingAccount, type AdminOnboardingEvent, NO_EVENT_CONTEXT, type NullableEventContext,
  type Acquisition, type PendingAttribution, type PromoCode, type SponsorCode, type RevenueCatEventRow, type OnboardingServed, type OnboardingServedRecord,
  PENDING_ATTRIBUTION_TRANSITIONS, pendingAttributionId,
  MCP_USED_REFRESH_MS, type McpCode, type McpConnectionRow, type McpTokenPair,
} from "./store.ts";

/** A stored funnel event: what the client sent, plus who and when we received it. */
type StoredEvent = OnboardingEvent & { userId: string; receivedAt: number; context: NullableEventContext };

/** The middle value, or the mean of the two middles. Null for an empty sample. */
/** A saved row as the port returns it: without the account key the store keeps. */
function strip(s: SavedMeal & { userId: string }): SavedMeal {
  const { userId: _u, ...meal } = s;
  return { ...meal, items: meal.items.map((i) => ({ ...i })) };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
}

/** What `aggregateFunnel` needs of an account's entitlement record: the earliest instant either grant clock holds, and the rest of the record's shape. */
export interface FunnelGrant {
  firstGrantAt: string | null;
  trial: boolean;
  lifetime: boolean;
  productId: string;
}

/**
 * Aggregate raw events into the admin's funnel. Shared by both stores' unit of meaning.
 *
 * The Postgres store does this in SQL rather than calling this function — but it must produce the
 * same numbers, and `store.contract.test.ts` runs the same assertions against both. A median that
 * differs between implementations is a metric that means nothing.
 *
 * `grantOf` reads the account's own entitlement record — the paid step's only source (#812). A
 * run counts as converted when its earliest recorded grant came at or after the run's first event.
 */
export function aggregateFunnel(events: StoredEvent[], grantOf: (userId: string) => FunnelGrant | null = () => null): Omit<FunnelAggregate, "dimensions" | "builds"> {
  const byPlace = new Map<string, { views: number; people: Set<string>; answers: number; backs: number; rejects: number; ms: number[] }>();
  const sessions = new Set<string>();
  const completed = new Set<string>();
  // The furthest screen (index in the default order) each session SAW, and who saw the paywall (ieat-app#3339).
  const furthest = new Map<string, number>();
  // `(user_id, session_id)` — the pair Postgres groups by, so two accounts reusing one session
  // string are two runs here exactly as they are there.
  const runs = new Map<string, { userId: string; started: number; paywall: boolean }>();

  for (const e of events) {
    sessions.add(e.sessionId);
    if (e.action === "complete") completed.add(e.sessionId);
    const key = `${e.userId}|${e.sessionId}`;
    const t = Date.parse(e.at);
    const r = runs.get(key);
    if (r === undefined || t < r.started) runs.set(key, { userId: e.userId, started: r === undefined ? t : Math.min(r.started, t), paywall: r?.paywall ?? false });
    if (e.action === "view" && e.place === "paywall") runs.get(key)!.paywall = true;
    const row = byPlace.get(e.place) ?? { views: 0, people: new Set<string>(), answers: 0, backs: 0, rejects: 0, ms: [] };
    if (e.action === "view") {
      row.views++; row.people.add(e.sessionId);
      const at = (ONBOARDING_PLACES as readonly string[]).indexOf(e.place);
      if (at > (furthest.get(key) ?? -1)) furthest.set(key, at);
    }
    if (e.action === "answer") {
      row.answers++;
      if (typeof e.ms === "number") row.ms.push(e.ms);
    }
    if (e.action === "back") row.backs++;
    if (e.action === "reject") row.rejects++;
    byPlace.set(e.place, row);
  }

  let converted = 0, trial = 0, viaPaywall = 0;
  const deltas: number[] = [];
  // Keyed `lifetime|product` — the same id answering both grant kinds is two rows, as SQL's
  // `group by product, trial, is_lifetime` makes it.
  const products = new Map<string, { productId: string; lifetime: boolean; n: number }>();
  for (const run of runs.values()) {
    const g = grantOf(run.userId);
    if (g === null || g.firstGrantAt === null) continue;
    const gt = Date.parse(g.firstGrantAt);
    if (!(gt >= run.started)) continue;
    converted++;
    if (run.paywall) viaPaywall++;
    if (g.trial && !g.lifetime) trial++;
    const key = `${g.lifetime}|${g.productId}`;
    const p = products.get(key);
    if (p) p.n++; else products.set(key, { productId: g.productId, lifetime: g.lifetime, n: 1 });
    deltas.push(gt - run.started);
  }

  return {
    sessions: sessions.size,
    completed: completed.size,
    paid: {
      converted,
      viaPaywall,
      trial,
      products: [...products.values()]
        .sort((a, b) => b.n - a.n || a.productId.localeCompare(b.productId)),
      medianMs: median(deltas),
    },
    rows: [...byPlace.entries()].map(([place, r]) => ({
      place, views: r.views, people: r.people.size,
      answers: r.answers, backs: r.backs, rejects: r.rejects,
      medianMs: median(r.ms),
    })),
    reached: Object.fromEntries(ONBOARDING_PLACES.map((place, i) => [place, [...furthest.values()].filter((at) => at >= i).length])),
    paywallSince: null,
  };
}

/**
 * A stored copy document as a LANGUAGE MAP, whatever shape an older build left behind.
 *
 * Three shapes reach this. A language map is returned as it is. A JSON STRING is what
 * `${JSON.stringify(doc)}::jsonb` used to write — bun's driver already encodes a bound value, so
 * the cast was a no-op — and spreading one scatters it into numeric keys. A BARE revision predates
 * the language dimension entirely and was English, because English was all there was.
 *
 * The Postgres statements repair both on write; this exists so the two implementations agree,
 * which is the whole contract `store.contract.test.ts` is for.
 */
function legacyLanguageMap(stored: unknown): Record<string, unknown> {
  if (stored === null || stored === undefined) return {};
  if (typeof stored === "string") {
    try { return legacyLanguageMap(JSON.parse(stored)); } catch { return {}; }
  }
  if (typeof stored !== "object" || Array.isArray(stored)) return {};
  const o = stored as Record<string, unknown>;
  const bare = Array.isArray(o.screens) || typeof o.evening === "object";
  return bare ? { en: o } : o;
}

/** A subscription end that is not there: the epoch stands in for -Infinity, the same thing `extend`'s skipped dates are. */
const EPOCH = new Date(0).toISOString();

/** The same shape `store.pg.ts` checks client-supplied ids and cursors against. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Where the dated week and a folded bank run out, mirroring `greatest(bonus_until, expires_at)` in
 * `store.pg.ts`'s fold: Postgres's `greatest` IGNORES a null subscription end and runs the bank from
 * the dated week alone — a merged account's bank can land on a survivor with none — while
 * `referralBonusEnd` only runs the bank against a finite one. The epoch stands in: with no dated
 * week either it lands in 1970, which loses to `now()` in `extend` exactly the way Postgres's
 * all-null `greatest` loses to `t`.
 */
export function bankedRunningEnd(bonusUntil: string | null, bankedDays: number, expiresAt: string | null | undefined): string | null {
  return referralBonusEnd(bonusUntil, bankedDays, expiresAt ?? EPOCH);
}

/**
 * TEST HOOK, memory store only: write the legacy free-day shape no current Store method can —
 * banked days whose subscription clock is gone. Rows like it are what the first entitlement
 * transfers left behind, and the contract suite reproduces them rather than pretending the port
 * can mint them. The symbol never widens the Store port.
 */
export const SEED_CLOCKLESS_FREE_DAYS = Symbol("memoryStore.seedClocklessFreeDays");

export function memoryStore(opts: StoreOptions = {}): Store {
  const sessionTtlMs = opts.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
  const now = opts.now ?? Date.now;

  const users = new Map<string, Profile>();
  /** merged-away id → survivor (#2694), as `merged_users` holds it. */
  const mergedAway = new Map<string, string>();
  // WHEN the account was made. A column on `users` in Postgres and a second map here, like the
  // entitlement and the role — the admin's list (#374) is the only reader, and a store that could
  // not answer it would be a store the panel had to guess against.
  const createdAt = new Map<string, number>();
  const pushOffers = new Map<string, string>();
  const mealReminders = new Map<string, MealReminders>();
  const pushOff = new Map<string, string>();
  /**
   * Roles, in their own map rather than on the profile (#391a).
   *
   * Kept apart for the same reason Postgres keeps the column out of its profile allowlist: a role
   * that lived on the `Profile` object would be writable by `patchProfile` here — this store writes
   * every key it is handed — and refused there. An absent entry is "user", never `undefined`.
   */
  /** `users.closed_day_evaluated` (#4591), a map for the reason `roles` is one. */
  const closedDayEvaluated = new Map<string, string>();
  const roles = new Map<string, Role>();
  /** `users.staff`; a second set here for the same reason `roles` is a map. */
  const staffSet = new Set<string>();
  /** `users.channel` / `users.channel_first` (ieat-app#2899), a map for the reason `roles` is one. */
  const channels = new Map<string, { latest: DistributionChannel; first: DistributionChannel }>();
  /** `users.tester`, the generated column Postgres holds — `isTester` over the same two inputs. */
  const tester = (userId: string): boolean =>
    isTester(channels.get(userId)?.latest ?? null, entitlements.get(userId)?.sandbox === true);
  /**
   * The sign-up consent stamps (S8). Postgres keeps them as columns on `users`; here it is a map,
   * keyed the same way and gone when the account is. An absent entry is "never given" — the two
   * timestamps answer null the way the columns do.
   */
  const consents = new Map<string, { termsAcceptedAt: string | null; marketingConsentAt: string | null }>();
  /**
   * The stored record PLUS the two per-grant ordering clocks, which are this store's own
   * bookkeeping and never leave it — `getEntitlement` projects them away. Postgres keeps the same
   * pair in two columns; the port declares neither, because nothing outside a store may order
   * events for itself.
   */
  interface StoredWithClocks extends StoredEntitlement {
    expiresEventAt: string | null;
    lifetimeEventAt: string | null;
  }
  const entitlements = new Map<string, StoredWithClocks>();
  /** `users.acq_*` (ieat-app#3196), a map for the reason `roles` is one. */
  const acquisitions = new Map<string, Acquisition>();
  /** `adservices_tokens`, keyed by the deterministic token id; terminal rows keep no token. */
  const pendingAttributions = new Map<string, PendingAttribution>();
  /** `users.web_attribution_consent` (ieat-app#3621). */
  const webConsent = new Map<string, boolean>();
  /** `revenuecat_events`, keyed on RevenueCat's event id as its primary key is. */
  const rcEvents = new Map<string, RevenueCatEventRow>();
  /** `mergeUsers`' rule for `users.acq_*`, in both stores: fill a gap, or replace RevenueCat's with Apple's. */
  const mergedAcquisitionWins = (from: Acquisition | undefined, into: Acquisition | undefined): from is Acquisition =>
    from !== undefined && (into === undefined || (into.via === "revenuecat" && from.via === "adservices"));
  const freeAnalyses = new Map<string, number>(); // userId -> the analyses the admin granted
  /**
   * The referral columns of `users` (#899) — maps beside the profile for the reason `roles` is
   * one: off `Profile`, `patchProfile` here cannot write them either.
   */
  const referralCodes = new Map<string, string>(); // userId -> code
  const referredBy = new Map<string, string>(); // friend -> referrer
  const referredAt = new Map<string, number>(); // friend -> when the code applied
  /** "Bought something": any stored purchase except a free trial that never converted. */
  const hasPaid = (userId: string): boolean => {
    const e = entitlements.get(userId);
    return !!e && !(e.trial === true && e.lifetimeProductId === null);
  };
  const bonusUntil = new Map<string, string>(); // userId -> ISO
  /** `promo_codes` by code, and `promo_redemptions` (userId -> code): the account is the key, one free code per account. */
  const promoCodes = new Map<string, Omit<PromoCode, "redeemed">>();
  const promoRedemptions = new Map<string, string>();
  let sponsorRows: SponsorCode[] = [];
  /** `referral_grants`, keyed on the friend as its primary key is. */
  /** `bucket`: where the days went — `bonus_until` (a dated week) or `referral_banked_days`. */
  type Grant = {
    referrerId: string; eventAt: string; days: number; transactionId: string; originalTransactionId: string;
    revoked: boolean; bucket: "bonus" | "banked";
  };
  const referralGrants = new Map<string, Grant>();
  /** `users.referral_banked_days` — free days waiting behind a live subscription. */
  const bankedDays = new Map<string, number>();
  /** `referral_refunds`: every refunded transaction of a referred account, so its payment, if late, earns nothing. */
  const referralRefunds = new Map<string, string>(); // transaction -> the friend's account
  /** `referral_events`: a share or an open is a label and an instant, nothing that names the person. */
  const referralShares: { kind: "share" | "open"; referrerId: string; via: string; at: number }[] = [];
  /** `referral_refusals`: a reason and an instant, no account. */
  const referralRefusals: { reason: ReferralRefusal; at: number }[] = [];
  /** A code nobody holds — Postgres's `new_referral_code()`. */
  const newReferralCode = (): string => {
    const taken = new Set(referralCodes.values());
    for (;;) {
      const bytes = crypto.getRandomValues(new Uint8Array(REFERRAL_CODE_LENGTH));
      const code = [...bytes].map((b) => REFERRAL_ALPHABET[b % REFERRAL_ALPHABET.length]).join("");
      if (!taken.has(code)) return code;
    }
  };
  /** The account a delivery for `id` decides on: itself, or the survivor a merge moved it to (#899).
   * One hop is enough — a merge re-points every entry that named its `into`, as `merged_users` does. */
  const referralTarget = (id: string): string => mergedAway.get(id) ?? id;

  /**
   * The view `decideReferralReward` decides on (#1381): both referrers by name — the friend's
   * `referred_by` and the grant's own `referrer_id`, which a merge can leave different — plus the
   * free-day state of each account the answer could pay or move.
   */
  const referralRewardView = (referredId: string, event: ReferralRewardEvent): ReferralRewardView => {
    const held = referralGrants.get(referredId);
    const friend = users.has(referredId)
      ? { referredBy: referredBy.get(referredId) ?? null, referredAtMs: referredAt.get(referredId) ?? null }
      : null;
    const referrer: Record<string, FreeDaysState> = {};
    for (const id of [friend?.referredBy, held?.referrerId]) {
      if (id === undefined || id === null || !users.has(id)) continue;
      referrer[id] = {
        subscriptionExpiresAt: entitlements.get(id)?.expiresAt ?? null,
        bonusUntil: bonusUntil.get(id) ?? null,
        bankedDays: bankedDays.get(id) ?? 0,
      };
    }
    return {
      friend,
      grant: held === undefined ? null : {
        referrerId: held.referrerId, eventAt: held.eventAt, days: held.days,
        transactionId: held.transactionId, originalTransactionId: held.originalTransactionId,
        revokedAt: held.revoked ? held.eventAt : null, bucket: held.bucket,
      },
      refunded: event.kind === "payment" && referralRefunds.has(event.transactionId),
      subscriptionTaken: event.kind === "payment" && event.originalTransactionId !== ""
        && [...referralGrants.values()].some((o) => o.originalTransactionId === event.originalTransactionId),
      referrer, now: now(),
    };
  };

  /** The decision's writes, applied — the `on conflict do nothing`s are the same keys, in memory. */
  const applyReferralReward = (referredId: string, d: ReferralRewardDecision): boolean => {
    const w = d.writes;
    if (w.refund !== null) referralRefunds.set(w.refund.transactionId, referredId);
    const g = w.grant;
    let landed = true;
    if (g?.kind === "insert-void") {
      if (!referralGrants.has(referredId)) {
        referralGrants.set(referredId, {
          referrerId: g.referrerId, eventAt: g.eventAt, days: 0,
          transactionId: g.transactionId, originalTransactionId: "", revoked: true, bucket: "bonus",
        });
      }
    } else if (g?.kind === "insert-live") {
      if (!referralGrants.has(referredId)
        && (g.originalTransactionId === "" || ![...referralGrants.values()].some((o) => o.originalTransactionId === g.originalTransactionId))) {
        referralGrants.set(referredId, {
          referrerId: g.referrerId, eventAt: g.eventAt, days: g.days,
          transactionId: g.transactionId, originalTransactionId: g.originalTransactionId, revoked: false, bucket: g.bucket,
        });
      } else landed = false;
    } else if (g?.kind === "resize") {
      const held = referralGrants.get(referredId);
      if (held !== undefined && !held.revoked) Object.assign(held, { eventAt: g.eventAt, days: g.days, transactionId: g.transactionId });
    } else if (g?.kind === "revoke") {
      const held = referralGrants.get(referredId);
      if (held !== undefined && !held.revoked) held.revoked = true;
    }
    if (landed && w.relabelBanked && g?.kind === "insert-live") {
      for (const o of referralGrants.values()) {
        if (o.referrerId === g.referrerId && o.bucket === "banked" && !o.revoked) o.bucket = "bonus";
      }
    }
    if (landed && w.freeDays !== null) {
      bankedDays.set(w.freeDays.accountId, w.freeDays.state.bankedDays);
      if (w.freeDays.state.bonusUntil === null) bonusUntil.delete(w.freeDays.accountId);
      else bonusUntil.set(w.freeDays.accountId, w.freeDays.state.bonusUntil);
    }
    return landed && d.applied;
  };
  /** `creditDays` in store.pg.ts: free days are the pure decider's answer in both stores. */
  const creditDays = (id: string, days: number, at: number): void => {
    const next = freeDays({
      subscriptionExpiresAt: entitlements.get(id)?.expiresAt ?? null,
      bonusUntil: bonusUntil.get(id) ?? null,
      bankedDays: bankedDays.get(id) ?? 0,
    }, { kind: "credit", days, at });
    bankedDays.set(id, next.bankedDays);
    if (next.bonusUntil === null) bonusUntil.delete(id);
    else bonusUntil.set(id, next.bonusUntil);
  };
  /**
   * Per-user push state kept beside the profile (`users.timezone`, `push_slot`, `send_log`). Maps for the same reason
   * `roles` and `consents` are: the column lives on `users`, not on `Profile`, and this store's
   * profiles hold only what the port declares.
   */
  const timezones = new Map<string, string>();
  /** Accounts whose zone a phone reported (`users.timezone_by`). */
  const phoneZones = new Set<string>();
  /** `push_claim`: `${userId}|${localDate}|${sender}` -> the kind that claimed. */
  const pushSlots = new Map<string, PushKind>();
  /** `users.push_daily_max`. */
  const pushDailyMax = new Map<string, number>();
  const pushClaimVerdict = (
    userId: string, localDate: string, kind: PushKind, ref: string | null, defaultMax: number | null,
  ): "sender-taken" | "account-cap" | null => {
    const day = `${userId}|${localDate}|`;
    if (pushSlots.has(`${day}${pushSenderOf(kind, ref)}`)) return "sender-taken";
    const max = pushDailyMax.get(userId) ?? defaultMax;
    if (max !== null && [...pushSlots.keys()].filter((k) => k.startsWith(day)).length >= max) return "account-cap";
    return null;
  };
  const sendLog = new Map<string, SendLogRow>();
  /** `push_open`: `${userId}|${sendId}` for each send the phone reported opened — the table's primary key. */
  const pushOpens = new Set<string>();
  const campaigns = new Map<string, CampaignRow>();
  /** `campaign_send`: `${userId}|${campaignId}` -> handed. */
  const campaignSends = new Set<string>();
  let campaignKill = false;
  const devices = new Map<string, string>(); // deviceId -> userId
  // Keyed by the HASH of the token, exactly as Postgres is. Storing the raw value here would make
  // demo mode the one environment where a token is recoverable from the store — and demo mode is
  // where the sign-in flows get driven, so it is the environment where that would be noticed last.
  // `ttlMs` is the row's OWN idle lifetime and undefined means the store's (#407). Postgres holds
  // the same thing in a nullable column, so both implementations answer the same question.
  const tokens = new Map<string, { userId: string; lastUsedAt: number; ttlMs?: number; parentHash?: string }>();
  const meals = new Map<string, MealRecord>(); // mealId -> record
  // Must match `NUMBER_COLUMNS` in store.pg.ts: the writes that move a meal's version.
  const NUMBER_KEYS = new Set(["items", "kcal", "protein_g", "carbs_g", "fat_g", "satfat_g", "fiber_g", "sugar_g", "sodium_mg", "verdicts", "notes", "corrected", "model", "confidence", "portions"]);
  const versions = new Map<string, number>(); // mealId -> count of number-changing writes (#2695), absent = 0
  const writeMeal = (userId: string, mealId: string, patch: MealPatch, ifVersion: number | null): MealRecord | "conflict" | null => {
    const m = meals.get(mealId);
    if (!m || m.user_id !== userId) return null;
    if (ifVersion !== null && (versions.get(mealId) ?? 0) !== ifVersion) return "conflict";
    const next: MealRecord = { ...m };
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) (next as unknown as Record<string, unknown>)[k] = v;
    }
    meals.set(mealId, clone(next));
    if (Object.keys(patch).some((k) => NUMBER_KEYS.has(k) && (patch as Record<string, unknown>)[k] !== undefined)) versions.set(mealId, (versions.get(mealId) ?? 0) + 1);
    return scored(clone(next));
  };
  /**
   * `healthScore` is computed at READ (#118), like the Postgres `toMeal`: from the meal's own
   * numbers and stored verdicts plus the account's declared restrictions. Never trusted off the
   * stored record — an `updateMeal` patch can move every number under it.
   */
  const scored = (m: MealRecord): MealRecord =>
    ({ ...m, healthScore: healthScore(m, users.get(m.user_id)?.restrictions ?? []) });
  const photos = new Map<string, (StoredPhoto & { userId: string })[]>(); // mealId -> in position order
  const pendings = new Map<string, PendingMeal>(); // pendingId -> pending
  // Keyed by the HASH of the code, exactly as Postgres is — a demo store that held the code
  // itself would be the one environment where a dump is a way in, and demo mode is where this
  // flow gets driven.
  const pairingCodes = new Map<string, { userId: string; expiresAt: number }>();
  // The assistants' credentials (#1180), keyed by hash as in Postgres.
  const mcpCodes = new Map<string, McpCode & { userId: string }>();
  const mcpConns = new Map<string, McpConnectionRow & { userId: string }>();
  const mcpTokens = new Map<string, { connectionId: string; kind: "access" | "refresh"; expiresAt: number; spentAt: number | null }>();
  const mealUndos = new Map<string, MealUndo & { userId: string; connectionId: string; mealId: string; expiresAt: number; version: number; photos: StoredPhoto[] }>();
  const dropMcpConnection = (id: string): void => {
    mcpConns.delete(id);
    for (const [u, c] of mealUndos) if (c.connectionId === id) mealUndos.delete(u);
    for (const [h, t] of mcpTokens) if (t.connectionId === id) mcpTokens.delete(h);
  };
  const putMcpTokens = (connectionId: string, t: McpTokenPair): void => {
    mcpTokens.set(t.accessHash, { connectionId, kind: "access", expiresAt: t.accessExpiresAt, spentAt: null });
    mcpTokens.set(t.refreshHash, { connectionId, kind: "refresh", expiresAt: t.refreshExpiresAt, spentAt: null });
  };
  const dropMcpOf = (userId: string): void => {
    for (const [h, c] of mcpCodes) if (c.userId === userId) mcpCodes.delete(h);
    for (const [id, c] of mcpConns) if (c.userId === userId) dropMcpConnection(id);
  };
  // Email sign-in codes, keyed by row id — spent rows are KEPT (`usedAt` set), because the
  // hour's sends are counted from them, exactly as the Postgres table keeps them (#569).
  const emailCodes = new Map<string, {
    email: string; codeHash: string; createdAt: number; expiresAt: number;
    attempts: number; usedAt: number | null;
  }>();
  // Append-only; `seq` comes from a monotonic counter, never reused, the same way the Postgres
  // bigserial is. Rows of a deleted user are removed, so it gaps.
  const chat: ChatMessage[] = [];
  let chatSeq = 0;
  /** `held_messages`, keyed by its primary key. The seq positions of its answer live in `chatSeq` itself. */
  const heldMessages = new Map<string, HeldMessage>();
  const heldKey = (userId: string, clientId: string) => `${userId}\n${clientId}`;
  let notificationCopy = (opts.seed?.notificationCopy ?? null) as NotificationCopySet | null;
  let onboardingExamples: { table: ExampleTable; version: number } | null = null;
  // Keyed (key, lang, variant), as the Postgres primary key is.
  const pushTemplates = new Map<string, PushTemplateRow>();
  const pushTemplateId = (r: Pick<PushTemplateRow, "key" | "lang" | "variant">) => `${r.key}/${r.lang}/${r.variant}`;
  // Keyed by the TOKEN, exactly as Postgres is: a token is an installation, so registering it under
  // a second account moves it rather than adding a row.
  const pushTokens = new Map<string, { userId: string; platform: PushPlatform; app: AppId; createdAt: number }>();
  const analyses: {
    id: string; userId: string; date: string; scope: "photo" | "text"; costUsd: number | null; unpricedCalls: number;
    /** Settled-turn timings, written by `recordTiming`; undefined until one lands. */
    msQueue?: number; msFirstItem?: number | null; msTotal?: number; msGround?: number | null;
  }[] = [];
  let analysisSeq = 0;
  // One row per provider call — metrics, never content (#602). The Postgres table is
  // `llm_calls`, in `RLS_TABLES`, with `analysis_id` set null when the analysis is refunded.
  const llmCalls: (LlmCall & { id: string; userId: string; createdAt: number })[] = [];
  let llmCallSeq = 0;
  // `recognitions` (ieat-app#3422): the model's own answer per analysis — the content `llm_calls`
  // refuses on purpose. `analysisId` goes null on refund like the calls'; `mealId` is written by
  // `attachRecognitionMeal` once the turn's meal exists.
  const recognitions: (Omit<RecognitionWrite, "analysisId"> & {
    id: string; userId: string; analysisId: string | null; mealId: string | null; createdAt: number;
  })[] = [];
  let recognitionSeq = 0;

  // The admin's row, joined to the meal it made — the meal as it stands NOW, edits included.
  // `items` rides the detail read only: the list stays light, like the join in Postgres.
  const recognitionRow = (
    r: (typeof recognitions)[number], mealsMap: Map<string, MealRecord>, withItems: boolean,
  ): AdminRecognitionListRow => {
    const m = r.mealId === null ? undefined : mealsMap.get(r.mealId);
    return {
      id: r.id, userId: r.userId, analysisId: r.analysisId, mealId: r.mealId,
      model: r.model, promptKey: r.promptKey, promptVersion: r.promptVersion,
      kcal: r.kcal, createdAt: new Date(r.createdAt).toISOString(),
      meal: m === undefined ? null : {
        date: m.date, kcal: m.kcal, corrected: m.corrected,
        ...(withItems ? { items: clone(m.items) } : {}),
        photos: m.photos ?? 0,
      },
    };
  };

  // `${userId}\n${clientId}` -> the claim. The key IS the uniqueness the Postgres primary key gives.
  const turns = new Map<string, { userId: string; clientId: string; outcome: object | null; claimedAt: number }>();
  const jobs = new Map<string, JobRecord & { photos: { mime: string; bytes: Uint8Array }[]; group?: string }>();
  // Append-only and read newest-first, which is the order Postgres reads them in.
  const portionCorrections: (PortionCorrection & { userId: string })[] = [];
  const savedMeals: (SavedMeal & { userId: string })[] = [];
  const identities: {
    userId: string; provider: Provider; subject: string; linkedAt: string; email: string | null;
  }[] = [];
  const onboardingEvents = new Map<string, StoredEvent>(); // event id -> event
  // Experiments by id; assignments by `${userId}\n${experimentId}`, the primary key in Postgres.
  const onboardingExperiments = new Map<string, OnboardingExperiment>();
  // ieat-app#3167: key → revisions in version order; sha256 → asset.
  const screenTemplates = new Map<string, ScreenTemplateRecord[]>();
  const templateAssets = new Map<string, { mime: string; bytes: Uint8Array }>();
  const onboardingAssignments = new Map<string, OnboardingAssignment>();
  // ieat-app#3194: what GET /v1/onboarding served, insertion order. Screens compare as Postgres's jsonb
  // `=` does — key order is not part of the value.
  const onboardingServedRows: (OnboardingServedRecord & { userId: string })[] = [];
  const canonical = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === "object" && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x);
  const sameServing = (a: OnboardingServedRecord, b: OnboardingServed) =>
    a.contentVersion === b.contentVersion && a.lang === b.lang && a.surface === b.surface
    && canonical(a.screens) === canonical(b.screens)
    && a.experimentId === (b.experiment?.id ?? null) && a.arm === (b.experiment?.arm ?? null);
  // `${userId}\n${date}` -> the day. One row per user per date, exactly as in Postgres, so the
  // upsert semantics the tests assert are the semantics production has.
  const healthDays = new Map<string, HealthDay & { userId: string }>();
  // `${userId}\n${id}` -> the workout. Apple Health's id is unique inside one account, never across
  // accounts, exactly as the Postgres primary key says. `healthWorkoutSynced` marks a date whose
  // list is authoritative even when that list is empty — the state a count column cannot represent.
  const healthWorkouts = new Map<string, StoredHealthWorkout & { userId: string }>();
  const healthWorkoutSynced = new Set<string>();
  // `${userId}\n${date}` -> the typed weigh-in. One row per day — `putWeight` upserts, the last
  // write of a day winning, which is `on conflict` on Postgres and a `set` here.
  const weights = new Map<string, { userId: string; date: string; kg: number }>();
  // `${userId}\n${badgeId}` -> the earned badge; `mealLoggedAt` is meals.created_at, kept apart so a
  // MealRecord reads back the same shape it does out of Postgres.
  const milestones = new Map<string, { userId: string } & MilestoneRow>();
  const mealLoggedAt = new Map<string, string>();
  // The food catalog — global reference data, keyed on the row's own ids: food_ref on
  // `<source>:<code>`, off_product on the barcode itself.
  const foodRefs = new Map<string, FoodRef>();
  const offProducts = new Map<string, OffProduct>();
  // The food index Postgres builds from its table (#615); here it shadows `foodRefs` instead,
  // kept in step by `putFoodRefs` so both stores answer `foodCandidates` identically.
  let foodIndex = buildFoodIndex([]);
  // `opts.seed` is how a test starts from a row an OLDER server wrote — see `StoreOptions`. Cast
  // rather than validated, because the whole point of those shapes is that no current type fits.
  let onboardingContent = (opts.seed?.onboardingContent ?? null) as OnboardingContentSet | null;
  // The high-water mark the shared version counter has reached — Postgres's `version` column, here.
  // A variant bump moves it without touching the document, so a live save and a variant can never
  // hand the same number to two different sets of words.
  let onboardingVersionHighwater = 0;
  /**
   * Every prompt revision ever written, exactly as Postgres keeps them: nothing is overwritten and
   * the newest version per key is the live one. A flat list rather than a map by key, because the
   * history IS the storage here — a map would hold the live text and quietly drop the audit trail
   * the Postgres table keeps, and the two implementations would disagree about what the port means.
   *
   * IT STARTS WITH THE SHIPPED TEXT, which is what `postgresStore` reaches by running
   * `syncShippedPrompts` at boot. Synchronous here because this constructor is, and the result is
   * the same state — a contract test pins it against both. Every test therefore reads its prompts
   * out of a ROW, the way production does, rather than exercising the fallback and shipping the
   * other path untested.
   */
  const switchRows: SwitchFlip[] = [];
  const valueRows: AdminValueSet[] = [];
  const promptRevisionRows: PromptRevision[] = PROMPT_KEYS.map((key) => ({
    key, version: 1, text: PROMPT_DEFAULTS[key], source: "shipped" as const,
    updated_at: new Date(now()).toISOString(),
  }));

  /** Deep-copies on the way out so a caller mutating a returned object cannot edit the store. */
  const clone = <T>(v: T): T => structuredClone(v);
  const asRecord = ({ photos: _photos, group: _group, ...j }: JobRecord & { photos: unknown; group?: string }): JobRecord => ({
    ...clone(j), outcome: turns.get(`${j.userId}\n${j.clientId}`)?.outcome ?? null,
  });
  // `onJobNotify`'s twin: delivered after the write, as Postgres delivers on commit.
  const listeners = new Set<{ job: (userId: string, clientId: string) => void; enqueued: () => void }>();
  const notifyJob = (userId: string, clientId: string) =>
    queueMicrotask(() => { for (const l of listeners) l.job(userId, clientId); });
  const notifyEnqueued = () => queueMicrotask(() => { for (const l of listeners) l.enqueued(); });
  const settle = (j: JobRecord & { photos: unknown[] }, outcome: object) => {
    j.state = "settled"; j.leaseOwner = null; j.leaseUntil = null; j.updatedAt = now(); j.photos = [];
    const t = turns.get(`${j.userId}\n${j.clientId}`);
    if (t) t.outcome = clone(outcome);
    notifyJob(j.userId, j.clientId);
  };

  /**
   * Shared by `pruneExpiredTokens` and `issueToken`. A plain closure rather than `this.prune()`:
   * every method here is reachable as a detached function — `const { issueToken } = store` is a
   * thing callers do — and a `this` that silently becomes undefined is a runtime error in the one
   * path that mints credentials.
   */
  const prune = (): number => {
    const at = now();
    let removed = 0;
    for (const [hash, row] of tokens) {
      if (at - row.lastUsedAt > (row.ttlMs ?? sessionTtlMs)) {
        tokens.delete(hash);
        removed++;
      }
    }
    return removed;
  };

  /**
   * Erase one account and everything hanging off it.
   *
   * A closure rather than a method, because `removeIdentity` erases in the same step it
   * removes the last identity — the whole point of that step being one step — and reaching
   * it through `this` would break the moment a caller detached the method, which callers do.
   */
  /** Postgres's cascades and `on delete set null` for the referral rows of a deleted account. */
  const eraseReferrals = (userId: string): void => {
    referralCodes.delete(userId);
    referredBy.delete(userId);
    referredAt.delete(userId);
    bankedDays.delete(userId);
    for (const [t, owner] of referralRefunds) if (owner === userId) referralRefunds.delete(t);
    bonusUntil.delete(userId);
    promoRedemptions.delete(userId);
    for (const [friend, referrer] of referredBy) if (referrer === userId) referredBy.delete(friend);
    for (const [friend, g] of referralGrants) if (friend === userId || g.referrerId === userId) referralGrants.delete(friend);
    for (let i = referralShares.length - 1; i >= 0; i--) if (referralShares[i]!.referrerId === userId) referralShares.splice(i, 1);
  };

  const eraseUser = (userId: string): void => {
    users.delete(userId);
    for (const [from, into] of mergedAway) if (into === userId) mergedAway.delete(from);
    createdAt.delete(userId);
    // Goes with the account. In Postgres this is a column on `users` and needs no statement at
    // all; here it is a second map, so it needs this line to keep the two stores honest.
    entitlements.delete(userId);
    // Same argument, same reason: a column there, a map here. An admin grant that outlived its
    // account would be handed to whoever the id belonged to next.
    roles.delete(userId);
    closedDayEvaluated.delete(userId);
    staffSet.delete(userId);
    channels.delete(userId);
    acquisitions.delete(userId);
    for (const [id, row] of pendingAttributions) if (row.userId === userId) pendingAttributions.delete(id);
    webConsent.delete(userId);
    for (const [id, e] of rcEvents) if (e.userId === userId) rcEvents.delete(id);
    // Same again (S8): consent stamps are `users` columns in Postgres and a map here — an account
    // that consented and was deleted keeps neither the record nor the timestamp.
    consents.delete(userId);
    pushOffers.delete(userId);
    mealReminders.delete(userId);
    pushOff.delete(userId);
    // The evening line's claim goes with the account, like the consent stamp beside it.
    timezones.delete(userId);
    phoneZones.delete(userId);
    for (const k of [...pushSlots.keys()]) if (k.startsWith(`${userId}|`)) pushSlots.delete(k);
    pushDailyMax.delete(userId);
    for (const [k, r] of sendLog) if (r.userId === userId) { sendLog.delete(k); pushOpens.delete(`${userId}|${k}`); }
    freeAnalyses.delete(userId);
    eraseReferrals(userId);
    for (const [d, u] of devices) if (u === userId) devices.delete(d);
    for (const [h, row] of tokens) if (row.userId === userId) tokens.delete(h);
    for (const [id, m] of meals) if (m.user_id === userId) meals.delete(id);
    for (const [id, list] of photos) if (list.some((p) => p.userId === userId)) photos.delete(id);
    for (const [id, p] of pendings) if (p.userId === userId) pendings.delete(id);
    // In Postgres this is the cascade on the foreign key; here it is this line. A code that
    // outlived its account would mint a session for a user id nothing resolves.
    for (const [h, c] of pairingCodes) if (c.userId === userId) pairingCodes.delete(h);
    dropMcpOf(userId);
    // The thread holds the medical free text a person typed at Calodex. It goes with the account.
    for (let i = chat.length - 1; i >= 0; i--) if (chat[i]!.userId === userId) chat.splice(i, 1);
    for (const [k, h] of heldMessages) if (h.userId === userId) heldMessages.delete(k);
    for (let i = analyses.length - 1; i >= 0; i--) {
      if (analyses[i]!.userId === userId) analyses.splice(i, 1);
    }
    for (let i = llmCalls.length - 1; i >= 0; i--) {
      if (llmCalls[i]!.userId === userId) llmCalls.splice(i, 1);
    }
    for (let i = recognitions.length - 1; i >= 0; i--) {
      if (recognitions[i]!.userId === userId) recognitions.splice(i, 1);
    }
    for (const [k, t] of turns) if (t.userId === userId) turns.delete(k);
    for (const [k, j] of jobs) if (j.userId === userId) jobs.delete(k);
    // Identities go too, so deleting an account genuinely releases the Apple/Google subject
    // rather than leaving a row that would collide when the same person signs in again.
    for (let i = identities.length - 1; i >= 0; i--) {
      if (identities[i]!.userId === userId) identities.splice(i, 1);
    }
    // And the funnel rows. See the note on `deleteUser` in the port: onboarding promises erasure
    // while asking about the user's kidneys, so the analytics table is not an exception to it.
    for (const [id, e] of onboardingEvents) if (e.userId === userId) onboardingEvents.delete(id);
    // Nor are the experiment assignments — `on delete cascade` in Postgres, this loop here.
    for (const [k, a] of onboardingAssignments) if (a.user_id === userId) onboardingAssignments.delete(k);
    for (let i = onboardingServedRows.length - 1; i >= 0; i--) {
      if (onboardingServedRows[i]!.userId === userId) onboardingServedRows.splice(i, 1);
    }
    // A device the account no longer has is a device this server would still push to. In here
    // rather than in `deleteUser`, so the Apple server-to-server revocation path erases it too.
    for (const [token, row] of pushTokens) if (row.userId === userId) pushTokens.delete(token);
    for (let i = portionCorrections.length - 1; i >= 0; i--) {
      if (portionCorrections[i]!.userId === userId) portionCorrections.splice(i, 1);
    }
    for (let i = savedMeals.length - 1; i >= 0; i--) {
      if (savedMeals[i]!.userId === userId) savedMeals.splice(i, 1);
    }
    // Health days are the most sensitive rows here — bodyweight, sleep, heart rate. Erasure that
    // left them would make the settings screen's promise false in the one place it matters most.
    for (const [k, d] of healthDays) if (d.userId === userId) healthDays.delete(k);
    for (const [k, w] of healthWorkouts) if (w.userId === userId) healthWorkouts.delete(k);
    for (const key of [...healthWorkoutSynced]) if (key.startsWith(`${userId}\n`)) healthWorkoutSynced.delete(key);
    // The typed weigh-ins are the same data by another door: they go with it.
    for (const [k, w] of weights) if (w.userId === userId) weights.delete(k);
    for (const [k, r] of milestones) if (r.userId === userId) milestones.delete(k);
  };

  /**
   * The page cursor: where one row sits in the order, and nothing else.
   *
   * Both stores spell it the same way because it crosses the port — a page taken from one and
   * continued against the other has to mean the same thing, and the contract test runs the same
   * assertions against both.
   */
  const cursorOf = (userId: string, at: number): string => `${new Date(at).toISOString()}~${userId}`;

  /**
   * The accounts a `q` names, or null for "no filter". An EMPTY array means it named none.
   *
   * Exact address or id prefix, and nothing else — never a substring. The distinction is the whole
   * point: both questions the admin actually asks are an index seek, and a substring is a scan of
   * every account on the box that serves the app.
   */
  const matchingUsers = (q: string | undefined): string[] | null => {
    const needle = (q ?? "").trim();
    if (needle === "") return null;
    const byEmail = identities
      .filter((i) => i.email !== null && i.email.toLowerCase() === needle.toLowerCase())
      .map((i) => i.userId);
    if (byEmail.length > 0) return [...new Set(byEmail)];
    // A prefix of a uuid, which is what a crash report or a support thread carries. Anything that
    // is not one matches nothing — never everything, which is what a `q` falling through to an
    // unfiltered list would do.
    if (!/^[0-9a-f-]{4,36}$/i.test(needle)) return [];
    return [...users.keys()].filter((id) => id.startsWith(needle.toLowerCase()));
  };

  /** `getEntitlement`'s answer without the await, for the admin list's row builder. */
  const storedEntitlement = (userId: string): StoredEntitlement | null => {
    const e = entitlements.get(userId);
    if (!e) return null;
    return {
      expiresAt: e.expiresAt, lifetimeProductId: e.lifetimeProductId,
      productId: e.productId, eventAt: e.eventAt, trial: e.trial === true,
      ...(e.sandbox === true ? { sandbox: true } : {}),
      ...(e.store ? { store: e.store } : {}),
    };
  };

  /**
   * `least(expires_event_at, lifetime_event_at)` plus the record's shape — the funnel's paid
   * step (#812) in the shape `aggregateFunnel` and the per-account read share. Null when the
   * account holds no record, exactly as `getEntitlement` decides it (the record's own stamp,
   * not either grant, is what proves one).
   */
  const funnelGrant = (userId: string): FunnelGrant | null => {
    const e = entitlements.get(userId);
    if (e === undefined || e.eventAt === "") return null;
    const clocks = [e.expiresEventAt, e.lifetimeEventAt].filter((x): x is string => x !== null)
      .sort((a, b) => Date.parse(a) - Date.parse(b) || a.localeCompare(b));
    return {
      firstGrantAt: clocks[0] ?? null,
      trial: e.trial === true,
      lifetime: e.lifetimeProductId !== null,
      productId: e.lifetimeProductId ?? e.productId,
    };
  };

  const pushChatLine = (userId: string, line: Parameters<Store["appendChat"]>[1][number], seq: number, ts: string): void => {
    chat.push({
      id: crypto.randomUUID(), userId, seq, ts, role: line.role, kind: line.kind,
      text: "text" in line ? line.text : null,
      mealId: line.kind === "meal" ? line.mealId : line.mealId ?? null,
      event: line.kind === "meal" ? line.event : null,
      clientId: line.role === "user" && line.kind === "text" ? line.clientId ?? null : null,
      pendingId: line.role === "user" && line.kind === "text" ? line.pendingId ?? null : null,
      speaker: line.role === "assistant" ? line.speaker ?? null : null,
      replyTo: line.role === "user" && line.kind === "text" ? line.replyTo ?? null : null,
      intent: line.role === "user" && line.kind === "text" ? line.intent ?? null : null,
      model: line.role === "assistant" && line.kind === "text" ? line.model ?? null : null,
      analysisId: line.role === "user" ? line.analysisId ?? null : null,
    });
  };
  const heldCopy = (h: HeldMessage): HeldMessage => clone({ ...h, answerSeqs: [...h.answerSeqs] });
  /** The row may remember the id after the words are gone; the words themselves have one home, the thread line. */
  const clearHeldText = (userId: string, clientId: string): void => {
    const row = heldMessages.get(heldKey(userId, clientId));
    if (row === undefined) return;
    row.text = "";
    if ((row.state === "held" || row.state === "released") && HELD_MESSAGE_TRANSITIONS[row.state].includes("removed")) {
      row.state = "removed";
      row.settledAt = now();
    }
  };

  const dropLineAt = (userId: string, index: number): void => {
    const line = chat[index]!;
    if (line.clientId !== null) {
      clearHeldText(userId, line.clientId);
      for (const [id, pending] of pendings) {
        if (pending.userId === userId && pending.heldClientId === line.clientId) pendings.delete(id);
      }
    }
    chat.splice(index, 1);
  };

  /** The failed line a resend stands in for. Any other line — another state, another kind, another account's — is ignored. */
  const dropReplacedFailedLine = (userId: string, lineId: string | undefined): void => {
    if (lineId === undefined) return;
    const index = chat.findIndex((l) => l.id === lineId && l.userId === userId);
    if (index === -1) return;
    const row = [...heldMessages.values()].find((h) => h.userId === userId && h.lineSeq === chat[index]!.seq);
    if (row?.state !== "failed") return;
    dropLineAt(userId, index);
  };

  const store: Store = {
    async upsertDeviceUser(deviceId, lang: Lang) {
      const existing = devices.get(deviceId);
      const userId = existing ?? crypto.randomUUID();
      if (existing === undefined) {
        devices.set(deviceId, userId);
        users.set(userId, blankProfile(userId, lang));
        createdAt.set(userId, now());
        referralCodes.set(userId, newReferralCode());
      }
      // Re-asserted on every device auth, matching Postgres: the device map is what this method
      // resolves through and the identity row is what "is anything else still linked" counts, so
      // the two disagreeing is an account device auth can open and `removeIdentity` would delete.
      if (!identities.some((i) => i.provider === "device" && i.subject === deviceId)) {
        identities.push({
          userId, provider: "device", subject: deviceId, linkedAt: new Date().toISOString(),
          email: null,
        });
      }
      return { userId, created: existing === undefined };
    },

    async roleOf(userId) {
      if (!users.has(userId)) return null;
      return roles.get(userId) ?? "user";
    },

    async setRole(userId, role) {
      if (!users.has(userId)) return false;
      if (role === "user") roles.delete(userId); else roles.set(userId, role);
      return true;
    },

    async isStaff(userId) {
      return staffSet.has(userId);
    },

    async setStaff(userId, staff) {
      if (!users.has(userId)) return false;
      if (staff) staffSet.add(userId); else staffSet.delete(userId);
      return true;
    },

    async staffLangs() {
      const out = new Set<string>();
      for (const id of staffSet) {
        const p = users.get(id);
        if (p?.lang) out.add(p.lang);
      }
      return [...out];
    },

    async hasAdmin() {
      for (const [id, role] of roles) if (role === "admin" && users.has(id)) return true;
      return false;
    },

    async recordConsent(userId, consent) {
      if (!users.has(userId)) return;
      // `terms` is the FIRST stamp — a call only reaches this carrying the consent, which every
      // sign-in now does, so an existing stamp stands — and the
      // marketing stamp only moves forward: an unticked box is no new consent, not a withdrawal
      // (the box starts empty on every screen; a deliberate switch-off is a settings act).
      const prior = consents.get(userId) ?? { termsAcceptedAt: null, marketingConsentAt: null };
      consents.set(userId, {
        termsAcceptedAt: prior.termsAcceptedAt ?? new Date().toISOString(),
        marketingConsentAt: consent.marketing ? new Date().toISOString() : prior.marketingConsentAt,
      });
    },

    async pushOffersOf(userId) {
      return pushOffers.get(userId) ?? null;
    },

    async setPushOffers(userId, on) {
      if (!users.has(userId)) return;
      if (!on) pushOffers.delete(userId);
      else if (!pushOffers.has(userId)) pushOffers.set(userId, new Date().toISOString());
    },

    async pushOffOf(userId) {
      return pushOff.get(userId) ?? null;
    },

    async setPushOff(userId, off) {
      if (!users.has(userId)) return;
      if (!off) pushOff.delete(userId);
      else if (!pushOff.has(userId)) pushOff.set(userId, new Date().toISOString());
    },

    async mealRemindersOf(userId) {
      return mealReminders.get(userId) ?? null;
    },

    async setMealReminders(userId, settings) {
      if (users.has(userId)) mealReminders.set(userId, settings);
    },

    async consentOf(userId) {
      if (!users.has(userId)) return null;
      return consents.get(userId) ?? { termsAcceptedAt: null, marketingConsentAt: null };
    },

    async createUser(lang: Lang) {
      const userId = crypto.randomUUID();
      users.set(userId, blankProfile(userId, lang));
      createdAt.set(userId, now());
      referralCodes.set(userId, newReferralCode());
      return userId;
    },

    async issueToken(userId, ttlMs, parentToken) {
      const token = newSessionToken();
      tokens.set(await hashToken(token), {
        userId, lastUsedAt: now(), ...(ttlMs === undefined ? {} : { ttlMs }),
        ...(parentToken === undefined ? {} : { parentHash: await hashToken(parentToken) }),
      });
      prune();
      return token;
    },

    async userIdForToken(token) {
      const row = tokens.get(await hashToken(token));
      if (!row) return null;

      const at = now();
      // THE ROW'S lifetime, not the store's — see `issueToken`.
      const ttl = row.ttlMs ?? sessionTtlMs;
      // Idle past its lifetime is indistinguishable from never issued, and deliberately so. The row
      // is dropped on the way out rather than left for the next prune: a token that has just been
      // refused must not be answerable again if the clock moves backwards.
      if (at - row.lastUsedAt > ttl) {
        tokens.delete(await hashToken(token));
        return null;
      }

      // Slide the deadline, but only once the value is actually stale. See `sessionRefreshAfterMs`.
      // Computed from the ROW's lifetime: an eighth of the store's would never come around inside
      // a short-lived token's life, so it would expire mid-use however often it was presented.
      if (at - row.lastUsedAt >= sessionRefreshAfterMs(ttl)) row.lastUsedAt = at;
      return row.userId;
    },

    async revokeToken(token) {
      tokens.delete(await hashToken(token));
    },

    async pruneExpiredTokens() {
      return prune();
    },

    async userIdForIdentity(provider, subject) {
      return identities.find((i) => i.provider === provider && i.subject === subject)?.userId ?? null;
    },

    async identityFor(provider, subject) {
      const row = identities.find((i) => i.provider === provider && i.subject === subject);
      return row ? { userId: row.userId, linkedAt: row.linkedAt, email: row.email } : null;
    },

    async addIdentity(userId, provider, subject) {
      const clash = identities.find((i) => i.provider === provider && i.subject === subject);
      // Uniqueness is enforced here, not merely expected — the Postgres implementation has a
      // constraint and the in-memory one must fail the same way or a test proves nothing.
      if (clash && clash.userId !== userId) throw new Error("identity already linked to another account");
      if (clash) return;
      identities.push({
        userId, provider, subject, linkedAt: new Date().toISOString(), email: null,
      });
    },

    async moveIdentity(userId, provider, subject) {
      const held = identities.find((i) => i.provider === provider && i.subject === subject);
      if (!held) {
        identities.push({ userId, provider, subject, linkedAt: new Date().toISOString(), email: null });
        return "linked";
      }
      if (held.userId === userId) return "linked";
      // The row moves; the account it came off is left exactly as it was, empty of identities or not.
      held.userId = userId;
      held.linkedAt = new Date().toISOString();
      return "moved";
    },

    async setIdentityEmail(userId, provider, subject, email) {
      // Scoped by `userId`: a row belonging to another account is not this caller's to write.
      const row = identities.find(
        (i) => i.provider === provider && i.subject === subject && i.userId === userId,
      );
      if (row) row.email = email;
    },

    async removeIdentity(userId, provider, subject) {
      // Matched on all three, exactly like the Postgres predicate — an identity is removable only
      // by the account that holds it.
      const at = identities.findIndex(
        (i) => i.userId === userId && i.provider === provider && i.subject === subject);
      if (at < 0) return "not-found";
      identities.splice(at, 1);

      // Synchronous from here to the erase, which is what makes this the same single step the
      // Postgres transaction is: nothing can interleave between the test and the delete.
      //
      // `signsIn`, not "any row": a `telegram` row is a transport onto this account and cannot put
      // anybody into it, so an account left holding only that one is an account nobody can reach.
      if (identities.some((i) => i.userId === userId && signsIn(i.provider))) return "removed";
      eraseUser(userId);
      return "account-deleted";
    },

    async revokeBrowserSession(userId, token) {
      // The mirror of store.pg.ts, down to the legacy sweep — see the comment there.
      const parent = await hashToken(token);
      for (const [h, row] of tokens) {
        if (row.userId !== userId) continue;
        if (h === parent || row.parentHash === parent || (row.ttlMs !== undefined && row.parentHash === undefined)) {
          tokens.delete(h);
        }
      }
    },

    async revokeTokensFor(userId) {
      for (const [hash, row] of tokens) if (row.userId === userId) tokens.delete(hash);
    },

    async listIdentities(userId) {
      return identities
        .filter((i) => i.userId === userId)
        .map((i) => ({ provider: i.provider, linkedAt: i.linkedAt }));
    },

    async adminListUsers({ q, limit, cursor, today, from, to, channel }) {
      const bounded = Math.min(Math.max(1, Math.trunc(limit)), ADMIN_USER_PAGE_MAX);
      const wanted = matchingUsers(q);
      if (wanted !== null && wanted.length === 0) return { rows: [], nextCursor: null };

      const ordered = [...users.keys()]
        .filter((id) => (wanted === null || wanted.includes(id))
          && (from == null || (createdAt.get(id) ?? 0) >= from.getTime())
          && (to == null || (createdAt.get(id) ?? 0) <= to.getTime())
          && (channel === undefined || (channels.get(id)?.latest ?? "unknown") === channel))
        .map((id) => ({ id, at: createdAt.get(id) ?? 0 }))
        // Newest first, the id settling a tie, exactly as Postgres orders it — two accounts made in
        // the same millisecond must come back in ONE order or the cursor skips a row.
        .sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));

      const after = cursor === undefined ? 0
        : ordered.findIndex((r) => cursorOf(r.id, r.at) === cursor) + 1;
      // An unknown cursor is an empty page, never the first one: paging from the top again would
      // walk the whole table a second time and look like it worked.
      if (cursor !== undefined && after === 0) return { rows: [], nextCursor: null };

      const page = ordered.slice(after, after + bounded);
      const rows = page.map(({ id, at }): AdminUserRow => {
        const mine = identities
          .filter((i) => i.userId === id)
          .sort((a, b) => a.linkedAt.localeCompare(b.linkedAt));
        const sessions = [...tokens.values()].filter((t) => t.userId === id);
        return {
          userId: id,
          createdAt: new Date(at).toISOString(),
          onboardedAt: users.get(id)?.onboarded_at ?? null,
          providers: mine.map((i) => i.provider),
          email: mine.find((i) => i.email)?.email ?? null,
          entitlement: storedEntitlement(id),
          bonusUntil: bonusUntil.get(id) ?? null,
          bankedDays: bankedDays.get(id) ?? 0,
          freeAnalyses: freeAnalyses.get(id) ?? null,
          analysesToday: analyses.filter((a) => a.userId === id && a.date === today).length,
          spent: analyses.filter((a) => a.userId === id).length,
          lastSeen: sessions.length === 0 ? null
            : new Date(Math.max(...sessions.map((t) => t.lastUsedAt))).toISOString(),
          staff: staffSet.has(id),
          pushDailyMax: pushDailyMax.get(id) ?? null,
          pushOffers: pushOffers.has(id),
          channel: channels.get(id)?.latest ?? null,
          channelFirst: channels.get(id)?.first ?? null,
        };
      });
      const last = page[page.length - 1];
      return {
        rows,
        nextCursor: ordered.length > after + page.length && last ? cursorOf(last.id, last.at) : null,
      };
    },

    async identitySubject(userId, provider) {
      return identities.find((i) => i.userId === userId && i.provider === provider)?.subject ?? null;
    },

    async adminMetrics({ days, from: fromAt, to: toAt, today, timezone }) {
      const dayOf = (at: number) => localDate(timezone, new Date(at));

      // The same day resolution as Postgres: `days` is the calendar ask ending today, `from`/`to`
      // the range control's instants (#2776), each landing on the instance-zone day it belongs to.
      let from: string;
      let toDay: string;
      if (fromAt !== undefined || toAt !== undefined) {
        toDay = toAt == null ? today : dayOf(toAt.getTime());
        const fromDay = fromAt == null ? dateMinus(toDay, ADMIN_METRICS_MAX_DAYS - 1)
          : dayOf(fromAt.getTime());
        if (fromDay > toDay) {
          return {
            days: [], d1: { eligible: 0, returned: 0 }, d7: { eligible: 0, returned: 0 },
            latency: { n: 0, queue: { p50: null, p95: null }, firstItem: { p50: null, p95: null }, total: { p50: null, p95: null } },
          };
        }
        from = fromDay < dateMinus(toDay, ADMIN_METRICS_MAX_DAYS - 1)
          ? dateMinus(toDay, ADMIN_METRICS_MAX_DAYS - 1) : fromDay;
      } else {
        const window = Math.min(Math.max(1, Math.trunc(days ?? 30)), ADMIN_METRICS_MAX_DAYS);
        from = dateMinus(today, window - 1);
        toDay = today;
      }
      const dates: string[] = [];
      for (let d = from; d <= toDay; d = dateMinus(d, -1)) dates.push(d);
      const refDay = toDay < today ? toDay : today;

      const signups = new Map<string, number>();
      const activations = new Map<string, number>();
      const bump = (m: Map<string, number>, d: string) => m.set(d, (m.get(d) ?? 0) + 1);
      for (const [id, at] of createdAt) {
        bump(signups, dayOf(at));
        const on = users.get(id)?.onboarded_at;
        if (on) bump(activations, dayOf(Date.parse(on)));
      }
      const spent = new Map<string, number>();
      const cost = new Map<string, number>();
      const unpriced = new Map<string, number>();
      for (const a of analyses) {
        bump(spent, a.date);
        if (a.costUsd !== null) cost.set(a.date, (cost.get(a.date) ?? 0) + a.costUsd);
        if (a.costUsd === null || a.unpricedCalls > 0) bump(unpriced, a.date);
      }

      // Who logged something on which day, so a return is one lookup rather than a scan per user.
      const active = new Map<string, Set<string>>();
      for (const a of analyses) {
        if (!active.has(a.userId)) active.set(a.userId, new Set());
        active.get(a.userId)!.add(a.date);
      }
      const cohort = (n: number) => {
        let eligible = 0;
        let returned = 0;
        for (const [id, at] of createdAt) {
          const born = dayOf(at);
          // Inside the window, and old enough to have HAD its nth day.
          if (born < from || dateMinus(refDay, n) < born) continue;
          eligible++;
          if (active.get(id)?.has(dateMinus(born, -n))) returned++;
        }
        return { eligible, returned };
      };

      return {
        days: dates.map((date) => ({
          date,
          signups: signups.get(date) ?? 0,
          activations: activations.get(date) ?? 0,
          analyses: spent.get(date) ?? 0,
          costUsd: cost.get(date) ?? null,
          unpriced: unpriced.get(date) ?? 0,
        })),
        d1: cohort(1),
        d7: cohort(7),
        latency: (() => {
          // The percentile math Postgres does with percentile_cont, over the rows the window
          // holds — same rule the days series gets: outside the window is invisible.
          const inWindow = analyses.filter((a) => a.date >= from && a.date <= toDay);
          const at = (p: number, xs: number[]) =>
            xs.length === 0 ? null : xs[Math.min(xs.length - 1, Math.max(0, Math.ceil(p * xs.length) - 1))]!;
          const legs = (pick: (a: typeof inWindow[number]) => number | null | undefined) => {
            const xs = inWindow.map(pick).filter((x): x is number => typeof x === "number").sort((a, b) => a - b);
            return { p50: at(0.5, xs), p95: at(0.95, xs) };
          };
          return {
            n: inWindow.filter((a) => a.msTotal !== undefined).length,
            queue: legs((a) => a.msQueue),
            firstItem: legs((a) => a.msFirstItem),
            total: legs((a) => a.msTotal),
          };
        })(),
      };
    },

    async emailForUser(userId) {
      // Same order as Postgres: the oldest identity that has one. Sorted rather than assumed —
      // the array is append-ordered today and a merge already reassigns rows in it.
      return identities
        .filter((i) => i.userId === userId && i.email)
        .sort((a, b) => a.linkedAt.localeCompare(b.linkedAt))[0]?.email ?? null;
    },

    async mergeUsers(fromUserId, intoUserId, overlay) {
      if (!users.has(fromUserId)) return "gone";
      // The target missing is its own answer, named before the anonymity check and before
      // anything is written — the same order store.pg.ts answers in under its users-row lock
      // (gone, into-gone, not-anonymous; #1343).
      if (!users.has(intoUserId)) return "into-gone";
      // Anonymity, re-checked at the merge itself the way store.pg.ts re-checks it under its lock.
      if (identities.some((i) => i.userId === fromUserId && i.provider !== "device" && signsIn(i.provider))) {
        return "not-anonymous";
      }
      const into = users.get(intoUserId);
      if (overlay !== undefined && into) {
        const next: Profile = { ...into };
        for (const [k, v] of Object.entries(overlay)) {
          if (v !== undefined && k in into) (next as unknown as Record<string, unknown>)[k] = v;
        }
        users.set(intoUserId, next);
      }
      let moved = 0;
      for (const [id, m] of meals) {
        if (m.user_id !== fromUserId) continue;
        meals.set(id, { ...m, user_id: intoUserId });
        moved++;
      }
      for (const p of pendings.values()) if (p.userId === fromUserId) p.userId = intoUserId;
      for (const list of photos.values()) for (const p of list) if (p.userId === fromUserId) p.userId = intoUserId;
      // Workouts follow their day, so this has to run BEFORE the health rows move: a day the real
      // account already had keeps its own list, while a gap receives the anonymous one whole.
      for (const [k, w] of healthWorkouts) {
        if (w.userId !== fromUserId) continue;
        healthWorkouts.delete(k);
        const dayTaken = healthDays.has(`${intoUserId}\n${w.date}`);
        const idTaken = healthWorkouts.get(`${intoUserId}\n${w.id}`) !== undefined;
        if (!dayTaken && !idTaken) healthWorkouts.set(`${intoUserId}\n${w.id}`, { ...w, userId: intoUserId });
      }
      for (const key of [...healthWorkoutSynced]) {
        if (!key.startsWith(`${fromUserId}\n`)) continue;
        healthWorkoutSynced.delete(key);
        const date = key.slice(fromUserId.length + 1);
        if (!healthDays.has(`${intoUserId}\n${date}`)) healthWorkoutSynced.add(`${intoUserId}\n${date}`);
      }
      // Health days move, but NEVER over a day the real account already has. The merge direction is
      // anonymous -> real, and the real account's own history is the one with a person's deliberate
      // corrections in it. Filling gaps is a gift; overwriting is data loss with no undo.
      for (const [k, d] of healthDays) {
        if (d.userId !== fromUserId) continue;
        healthDays.delete(k);
        const target = `${intoUserId}\n${d.date}`;
        if (!healthDays.has(target)) healthDays.set(target, { ...d, userId: intoUserId });
      }
      // A workout both sides held stays the survivor's one recording. If that was the whole list on
      // a day moving into a gap, the day still moves — but its authoritative count follows the list
      // it arrives with, not the anonymous account's count before the conflict was decided.
      for (const [key, d] of healthDays) {
        if (d.userId !== intoUserId || !healthWorkoutSynced.has(key)) continue;
        d.workouts = [...healthWorkouts.values()].filter((w) => w.userId === intoUserId && w.date === d.date).length;
      }
      // Typed weigh-ins follow the same rule as health days: into a gap, never over a day the
      // surviving account already has. `store.pg.ts` runs the identical statements.
      for (const [k, w] of weights) {
        if (w.userId !== fromUserId) continue;
        weights.delete(k);
        const target = `${intoUserId}\n${w.date}`;
        if (!weights.has(target)) weights.set(target, { ...w, userId: intoUserId });
      }
      for (const [k, r] of milestones) {
        if (r.userId !== fromUserId) continue;
        milestones.delete(k);
        const target = `${intoUserId}\n${r.badge_id}`;
        if (!milestones.has(target)) milestones.set(target, { ...r, userId: intoUserId });
      }
      for (const a of analyses) if (a.userId === fromUserId) a.userId = intoUserId;
      for (const c of llmCalls) if (c.userId === fromUserId) c.userId = intoUserId;
      for (const r of recognitions) if (r.userId === fromUserId) r.userId = intoUserId;
      // A turn the anonymous session sent is replayed by the same phone under the real account.
      // One id claimed on both sides keeps the survivor's.
      for (const [k, t] of turns) {
        if (t.userId !== fromUserId) continue;
        turns.delete(k);
        const into = `${intoUserId}\n${t.clientId}`;
        const held = turns.get(into);
        if (!held) turns.set(into, { ...t, userId: intoUserId });
        else if (held.outcome == null && t.outcome != null) held.outcome = t.outcome;
      }
      for (const [k, j] of jobs) {
        if (j.userId !== fromUserId) continue;
        jobs.delete(k);
        const into = `${intoUserId}\n${j.clientId}`;
        if (!jobs.has(into)) jobs.set(into, { ...j, userId: intoUserId });
      }
      // What the app has learned about this person's portions is learned before they sign in.
      for (const c of portionCorrections) if (c.userId === fromUserId) c.userId = intoUserId;
      // A source meal the real account already saved keeps ITS row; the other goes with the account.
      for (const s of savedMeals) {
        if (s.userId === fromUserId && !savedMeals.some((o) => o.userId === intoUserId && o.source_meal_id === s.source_meal_id)) {
          s.userId = intoUserId;
        }
      }
      for (const m of chat) if (m.userId === fromUserId) m.userId = intoUserId;
      for (const [k, h] of heldMessages) {
        if (h.userId !== fromUserId) continue;
        heldMessages.delete(k);
        const into = heldKey(intoUserId, h.clientId);
        if (!heldMessages.has(into)) heldMessages.set(into, { ...h, userId: intoUserId });
      }
      // The paid tier moves too: `mergeEntitlements`, the rule both stores apply. The free-day
      // decision is taken before either side's referral state is combined: without a live period
      // each bank's unused remainder becomes a date, two dates keep only the later one, and a live
      // period banks that date.
      const paid = mergeEntitlements(entitlements.get(fromUserId) ?? null, entitlements.get(intoUserId) ?? null, now());
      const freeState = (id: string) => ({
        subscriptionExpiresAt: entitlements.get(id)?.expiresAt ?? null,
        bonusUntil: bonusUntil.get(id) ?? null,
        bankedDays: bankedDays.get(id) ?? 0,
      });
      const free = freeDays(freeState(intoUserId), {
        kind: "merge", other: freeState(fromUserId), expiresAt: paid?.expiresAt ?? null, at: now(),
      });
      const movedDatedWeek = free.grants === "to-bank";
      if (paid) entitlements.set(intoUserId, paid);
      entitlements.delete(fromUserId);
      // The admin's grant moves the same way: into a gap, never over the survivor's own.
      const ownCap = freeAnalyses.get(fromUserId);
      if (ownCap !== undefined && !freeAnalyses.has(intoUserId)) freeAnalyses.set(intoUserId, ownCap);
      freeAnalyses.delete(fromUserId);
      const ownPushMax = pushDailyMax.get(fromUserId);
      if (ownPushMax !== undefined && !pushDailyMax.has(intoUserId)) pushDailyMax.set(intoUserId, ownPushMax);
      pushDailyMax.delete(fromUserId);
      // Notifications off, offers and reminder times: what the session chose fills a gap (store.pg.ts).
      for (const chosen of [pushOff, pushOffers, mealReminders] as Map<string, unknown>[]) {
        if (chosen.has(fromUserId) && !chosen.has(intoUserId)) chosen.set(intoUserId, chosen.get(fromUserId));
        chosen.delete(fromUserId);
      }

      // Funnel rows move with the account. Signing in halfway through onboarding is a normal thing
      // to do, and a run split across two user ids reads as two abandoned runs.
      for (const e of onboardingEvents.values()) if (e.userId === fromUserId) e.userId = intoUserId;

      // Assignments move by the same gap rule as health days: the account's own row wins, the
      // anonymous session's fills what is missing. Matches `store.pg.ts`; a test asserts both.
      for (const a of [...onboardingAssignments.values()]) {
        if (a.user_id !== fromUserId) continue;
        if (onboardingAssignments.has(`${intoUserId}\n${a.experiment_id}`)) {
          onboardingAssignments.delete(`${fromUserId}\n${a.experiment_id}`);
        } else {
          onboardingAssignments.delete(`${fromUserId}\n${a.experiment_id}`);
          onboardingAssignments.set(`${intoUserId}\n${a.experiment_id}`, { ...a, user_id: intoUserId });
        }
      }
      // What was served moves with the funnel rows it explains, every row: each is a dated serving.
      for (const r of onboardingServedRows) if (r.userId === fromUserId) r.userId = intoUserId;

      // The merged-away account's identities are DROPPED, not repointed. It is anonymous by the
      // time we get here, so those are the device identity and, since #205, possibly a `telegram`
      // row — and repointing either would mean that after signing out, plain device auth silently
      // walks back into the full account without any credential being presented, or that whoever
      // holds that Telegram is handed the real account this one merged into. Sign-out has to mean
      // something, and a connected bot is re-connected in one tap (`linkTelegram` moves a link).
      for (let i = identities.length - 1; i >= 0; i--) {
        if (identities[i]!.userId === fromUserId) identities.splice(i, 1);
      }
      for (const [d, u] of devices) if (u === fromUserId) devices.delete(d);

      // The DEVICE moves with the account. A push token is an address, not a credential: the same
      // phone is now signed into the real account, so its evening line belongs there. It is the
      // opposite decision from the bearer tokens below, and for the opposite reason — moving a
      // credential would let a signed-out session back in, while moving an address is the whole
      // point of a merge. Deleting it instead would cost the user their 20:30 line until their next
      // launch; leaving it on the emptied account would send that account's numbers to a phone
      // whose owner has since signed in as somebody else.
      for (const [t, row] of pushTokens) {
        if (row.userId === fromUserId) pushTokens.set(t, { ...row, userId: intoUserId });
      }
      // The day's slot moves too, never over a day the survivor already holds (see store.pg).
      for (const [k, kind] of [...pushSlots]) {
        if (!k.startsWith(`${fromUserId}|`)) continue;
        const into = `${intoUserId}|${k.slice(fromUserId.length + 1)}`;
        if (!pushSlots.has(into)) pushSlots.set(into, kind);
        pushSlots.delete(k);
      }
      for (const [id, r] of sendLog) {
        if (r.userId !== fromUserId) continue;
        sendLog.set(id, { ...r, userId: intoUserId });
        // The open follows its send, as `push_open` does in Postgres.
        if (pushOpens.delete(`${fromUserId}|${id}`)) pushOpens.add(`${intoUserId}|${id}`);
      }

      // The referral moves as `store.pg.ts` moves it: the survivor's own `referred_by` stands, the
      // anonymous one's fills a gap (never as the survivor's own code), the later week wins, and
      // what the anonymous account earned or was granted follows the person.
      const fromReferrer = referredBy.get(fromUserId);
      // Never onto an account that has paid: a code is refused there, and a merge is not a way round it.
      if (!referredBy.has(intoUserId) && fromReferrer !== undefined && fromReferrer !== intoUserId && !hasPaid(intoUserId)) {
        referredBy.set(intoUserId, fromReferrer);
        referredAt.set(intoUserId, referredAt.get(fromUserId)!);
      }
      bankedDays.set(intoUserId, free.bankedDays);
      if (free.bonusUntil === null) bonusUntil.delete(intoUserId);
      else bonusUntil.set(intoUserId, free.bonusUntil);
      const fromPromo = promoRedemptions.get(fromUserId);
      if (fromPromo !== undefined && !promoRedemptions.has(intoUserId)) promoRedemptions.set(intoUserId, fromPromo);
      promoRedemptions.delete(fromUserId);
      const fromGrant = referralGrants.get(fromUserId);
      if (fromGrant && !referralGrants.has(intoUserId)) referralGrants.set(intoUserId, fromGrant);
      referralGrants.delete(fromUserId);
      for (const [friend, referrer] of referredBy) {
        if (referrer === fromUserId && friend !== intoUserId) referredBy.set(friend, intoUserId);
      }
      for (const [friend, g] of referralGrants) if (g.referrerId === fromUserId && friend !== intoUserId) g.referrerId = intoUserId;
      // Reward rows say where their days are held after the grants have followed the person: a
      // dated week banked by a live period, or a bank turned back into a date when no period remains.
      if (movedDatedWeek) {
        for (const g of referralGrants.values()) if (g.referrerId === intoUserId && g.bucket === "bonus" && !g.revoked) g.bucket = "banked";
      }
      if (free.grants === "to-date") {
        for (const g of referralGrants.values()) if (g.referrerId === intoUserId && g.bucket === "banked" && !g.revoked) g.bucket = "bonus";
      }
      for (const e of referralShares) if (e.referrerId === fromUserId) e.referrerId = intoUserId;
      for (const [t, owner] of referralRefunds) if (owner === fromUserId) referralRefunds.set(t, intoUserId);
      eraseReferrals(fromUserId);

      // Tokens are deleted, not moved: one that pointed at the now-empty account must stop working
      // rather than silently start addressing someone else's diary.
      for (const [h, row] of tokens) if (row.userId === fromUserId) tokens.delete(h);
      users.delete(fromUserId);
      dropMcpOf(fromUserId);
      for (const [from, into] of mergedAway) if (into === fromUserId) mergedAway.set(from, intoUserId);
      mergedAway.set(fromUserId, intoUserId);
      // Goes with the row, exactly as `eraseUser` takes it. Postgres gets both of these for free —
      // one is a column on a deleted row, the other is a column this method never copies.
      createdAt.delete(fromUserId);
      // NOT MOVED, deleted with the account. A merge is anonymous→real, so the surviving account's
      // own role is the answer; carrying one across would let an anonymous session hand an admin
      // grant to somebody else's account. Postgres gets this for free by not listing the column.
      roles.delete(fromUserId);
      channels.delete(fromUserId);
      const fromAcq = acquisitions.get(fromUserId);
      if (mergedAcquisitionWins(fromAcq, acquisitions.get(intoUserId))) acquisitions.set(intoUserId, fromAcq);
      acquisitions.delete(fromUserId);
      for (const row of pendingAttributions.values()) if (row.userId === fromUserId) row.userId = intoUserId;
      // The /start banner's answer (ieat-app#3621).
      const fromConsent = webConsent.get(fromUserId);
      // A Decline on either side wins; a lone answer carries over (matches store.pg.ts).
      const intoConsent = webConsent.get(intoUserId);
      if (fromConsent !== undefined) webConsent.set(intoUserId, intoConsent === undefined ? fromConsent : intoConsent && fromConsent);
      webConsent.delete(fromUserId);
      for (const e of rcEvents.values()) if (e.userId === fromUserId) e.userId = intoUserId;
      // The merged-away zone and slots were handled above (the zone only fills a gap); what is left
      // of it dies with the row, as Postgres drops it.
      const fromZone = timezones.get(fromUserId);
      if (fromZone !== undefined && !timezones.has(intoUserId)) {
        timezones.set(intoUserId, fromZone);
        if (phoneZones.has(fromUserId)) phoneZones.add(intoUserId);
      }
      timezones.delete(fromUserId);
      phoneZones.delete(fromUserId);
      return moved;
    },

    async getProfile(userId) {
      const p = users.get(userId);
      if (!p) return null;
      // The same read-side migration `rowToProfile` applies in store.pg: an activity level in the
      // five-level vocabulary — however it got here — answers in the three-level one.
      const next = clone(p);
      next.activity = migrateActivityLevel(next.activity);
      return next;
    },

    async swapRestrictions(userId, from, to) {
      const current = users.get(userId);
      if (!current || current.restrictions.length !== from.length || current.restrictions.some((t, i) => t !== from[i])) return false;
      users.set(userId, { ...current, restrictions: [...to] });
      return true;
    },

    async patchProfile(userId, patch: ProfilePatch) {
      const current = users.get(userId);
      if (!current) throw new Error("no such user");
      // Explicit key iteration, not a spread of `patch`: a spread would copy keys whose value is
      // `undefined` and overwrite a stored value with nothing. Absent means "leave alone".
      //
      // AND ONLY KEYS A PROFILE ALREADY HAS. Postgres allowlists the columns it will write
      // (`PROFILE_COLUMNS`); without the same rule here this store accepted any key at all and put
      // it on the object `getProfile` hands back — so the two disagreed about what a profile even
      // IS, which is the divergence class the contract suite exists to catch. Found by the test
      // that patches `{ role: "admin" }`: Postgres dropped it, this kept it.
      const next: Profile = { ...current };
      for (const [k, v] of Object.entries(patch)) {
        if (v !== undefined && k in current) (next as unknown as Record<string, unknown>)[k] = v;
      }
      users.set(userId, next);
      return clone(next);
    },

    async bonusUntil(userId) {
      return bonusUntil.get(userId) ?? null;
    },

    async bankedDays(userId) {
      return bankedDays.get(userId) ?? 0;
    },

    async redeemReferral(userId, code, days) {
      const owner = [...referralCodes].find(([, c]) => c === code)?.[0];
      if (owner === userId) return "own";
      if (owner === undefined) return "unknown";
      if (referredBy.has(userId) || !users.has(userId)) return "already";
      if (hasPaid(userId)) return "paid";
      referredBy.set(userId, owner);
      referredAt.set(userId, now());
      creditDays(userId, days, now());
      return "ok";
    },

    async promoCode(code) {
      const c = promoCodes.get(code);
      return c === undefined ? null : { ...c, redeemed: [...promoRedemptions.values()].filter((r) => r === code).length };
    },

    async putPromoCode(c) {
      promoCodes.set(c.code, c);
    },

    async createPromoCode(c) {
      if (promoCodes.has(c.code)) return false;
      promoCodes.set(c.code, c);
      return true;
    },

    async promoCodes() {
      return [...promoCodes.values()]
        .sort((a, b) => a.code.localeCompare(b.code))
        .map((c) => ({ ...c, redeemed: [...promoRedemptions.values()].filter((r) => r === c.code).length }));
    },

    async disablePromoCode(code, nowMs) {
      const c = promoCodes.get(code);
      if (c === undefined) return null;
      promoCodes.set(code, { ...c, expiresAt: new Date(nowMs).toISOString() });
      return { ...promoCodes.get(code)!, redeemed: [...promoRedemptions.values()].filter((r) => r === code).length };
    },

    async issueSponsorCode({ sponsorId, login, days, code }) {
      const mine = sponsorRows.filter((r) => r.sponsorId === sponsorId);
      const same = mine.find((r) => r.days === days);
      if (same) return { ...same };
      if (mine.some((r) => r.days > days)) return null;
      sponsorRows = sponsorRows.filter((r) => r.sponsorId !== sponsorId || r.redeemedAt !== null);
      const row = { sponsorId, login, days, code, sentTo: null, issuedAt: new Date(now()).toISOString(), redeemedAt: null };
      sponsorRows.push(row);
      return { ...row };
    },
    async sponsorCodeSent(code, sentTo) {
      for (const r of sponsorRows) if (r.code === code) r.sentTo = sentTo;
    },
    async sponsorCodes() {
      return sponsorRows.map((r) => ({ ...r }));
    },
    async redeemSponsorCode(userId, code, nowMs) {
      // The account check answers FIRST and in the same word as Postgres (#1342, #1410 item 4):
      // a merged-away or deleted account is "gone", never "already" — nothing was redeemed.
      if (!users.has(userId)) return "gone";
      const r = sponsorRows.find((x) => x.code === code);
      if (!r) return "unknown";
      if (r.redeemedAt !== null) return "already";
      r.redeemedAt = new Date(nowMs).toISOString();
      creditDays(userId, r.days, nowMs);
      return "ok";
    },

    async redeemPromoCampaign(userId, code, nowMs) {
      // The account check answers FIRST and in the same word as Postgres (#1342): a merged-away
      // or deleted account is "gone", never "already" — nothing was redeemed.
      if (!users.has(userId)) return "gone";
      const c = promoCodes.get(code);
      if (c === undefined || (c.kind !== "free" && c.kind !== "trial")) return "already";
      if (c.expiresAt !== null && Date.parse(c.expiresAt) <= nowMs) return "expired";
      if (promoRedemptions.has(userId)) return "already";
      if (c.maxRedemptions !== null && [...promoRedemptions.values()].filter((r) => r === code).length >= c.maxRedemptions) return "exhausted";
      promoRedemptions.set(userId, code);
      if (c.kind === "free") creditDays(userId, c.days ?? 0, nowMs);
      return "ok";
    },

    async hasPromoRedemption(userId, code) {
      return promoRedemptions.get(userId) === code;
    },

    async grantReferralWeek(referredId, eventAt, days, transactionId, originalTransactionId) {
      const event: ReferralRewardEvent = { kind: "payment", eventAt, days, transactionId, originalTransactionId };
      const target = referralTarget(referredId.toLowerCase());
      return applyReferralReward(target, decideReferralReward(referralRewardView(target, event), event));
    },

    async recordReferralShare(userId, via) {
      if (users.has(userId)) referralShares.push({ kind: "share", referrerId: userId, via, at: now() });
    },

    async recordReferralOpen(code) {
      const owner = [...referralCodes].find(([, c]) => c === code)?.[0];
      if (owner === undefined) return false;
      referralShares.push({ kind: "open", referrerId: owner, via: "", at: now() });
      return true;
    },

    async recordReferralRefusal(reason) {
      referralRefusals.push({ reason, at: now() });
    },

    async referralStats(range, timezone) {
      const lo = range.from?.getTime() ?? -Infinity;
      const hi = range.to?.getTime() ?? Infinity;
      const rows = new Map<string, ReferralStats["days"][number]>();
      const row = (at: number) => {
        const day = localDate(timezone, new Date(at));
        let r = rows.get(day);
        if (!r) rows.set(day, r = { day, shared: 0, opened: 0, joined: 0, paid: 0 });
        return r;
      };
      const events = referralShares.filter((e) => e.at >= lo && e.at <= hi);
      const via = new Map<string, number>();
      for (const e of events) {
        if (e.kind === "open") { row(e.at).opened++; continue; }
        row(e.at).shared++;
        via.set(e.via, (via.get(e.via) ?? 0) + 1);
      }
      const joined = [...referredAt].filter(([, at]) => at >= lo && at <= hi);
      for (const [, at] of joined) row(at).joined++;
      // A revoked or void grant paid nobody anything.
      const grants = [...referralGrants.values()].filter((g) => !g.revoked
        && Date.parse(g.eventAt) >= lo && Date.parse(g.eventAt) <= hi);
      for (const g of grants) row(Date.parse(g.eventAt)).paid++;
      const sharers = new Set(events.filter((e) => e.kind === "share").map((e) => e.referrerId));
      const joinedThrough = new Set(joined.map(([friend]) => referredBy.get(friend)));
      const refusals = { unknown: 0, own: 0, already: 0, paid: 0 };
      for (const r of referralRefusals) if (r.at >= lo && r.at <= hi) refusals[r.reason]++;
      return {
        days: [...rows.values()].sort((a, b) => b.day.localeCompare(a.day)),
        via: [...via].map(([v, shares]) => ({ via: v, shares })).sort((a, b) => b.shares - a.shares || a.via.localeCompare(b.via)),
        refusals,
        sharers: sharers.size,
        sharersJoined: [...sharers].filter((id) => joinedThrough.has(id)).length,
        paidMonthly: grants.filter((g) => g.days < 14).length,
        paidYearly: grants.filter((g) => g.days >= 14).length,
        daysGranted: grants.reduce((n, g) => n + g.days, 0),
      };
    },

    async revokeReferralWeek(referredId, transactionId) {
      const event: ReferralRewardEvent = { kind: "refund", transactionId };
      const target = referralTarget(referredId.toLowerCase());
      return applyReferralReward(target, decideReferralReward(referralRewardView(target, event), event));
    },

    async referralOf(userId) {
      const code = referralCodes.get(userId);
      if (code === undefined) return null;
      // A revoked grant earned nothing: it stays only so that friend can never earn it again.
      const grants = [...referralGrants.values()].filter((g) => g.referrerId === userId && !g.revoked);
      return {
        code,
        applied: referredBy.has(userId),
        referredBy: referralCodes.get(referredBy.get(userId) ?? "") ?? null,
        joined: [...referredBy.values()].filter((r) => r === userId).length,
        subscribed: grants.length,
        daysEarned: grants.reduce((n, g) => n + g.days, 0),
        shares: referralShares.filter((e) => e.kind === "share" && e.referrerId === userId).length,
      };
    },

    async referrerOf(userId) {
      return referredBy.get(userId) ?? null;
    },

    async getEntitlement(userId) {
      // The per-grant clocks are the store's own bookkeeping and are deliberately NOT part of
      // `StoredEntitlement`: nothing outside here may order events, and a field that escapes the
      // port is a field somebody will branch on. `storedEntitlement` is that projection, shared
      // with the admin list so the two cannot disagree about which fields leave.
      return storedEntitlement(userId);
    },

    async mergedInto(userId) {
      return mergedAway.get(userId) ?? null;
    },

    async moveEntitlement(fromUserId, intoUserId, eventAt) {
      const from = entitlements.get(fromUserId);
      if (!from || fromUserId === intoUserId || !users.has(intoUserId)) return false;
      const into = entitlements.get(intoUserId) ?? null;
      const d = decideTransfer(from, into, {
        subscriptionExpiresAt: from.expiresAt,
        bonusUntil: bonusUntil.get(fromUserId) ?? null,
        bankedDays: bankedDays.get(fromUserId) ?? 0,
      }, {
        subscriptionExpiresAt: into?.expiresAt ?? null,
        bonusUntil: bonusUntil.get(intoUserId) ?? null,
        bankedDays: bankedDays.get(intoUserId) ?? 0,
      }, eventAt, now());
      if (d === null) return false;
      const writeFree = (userId: string, free: { bonusUntil: string | null; bankedDays: number }): void => {
        bankedDays.set(userId, free.bankedDays);
        if (free.bonusUntil === null) bonusUntil.delete(userId);
        else bonusUntil.set(userId, free.bonusUntil);
      };
      const bankedToBonus = (userId: string): void => {
        for (const g of referralGrants.values()) if (g.referrerId === userId && g.bucket === "banked" && !g.revoked) g.bucket = "bonus";
      };
      if (d.into.freeDays !== null) {
        writeFree(intoUserId, d.into.freeDays);
        if (d.into.freeDays.grants === "to-bank") {
          for (const g of referralGrants.values()) if (g.referrerId === intoUserId && g.bucket === "bonus" && !g.revoked) g.bucket = "banked";
        }
        if (d.into.freeDays.grants === "to-date") bankedToBonus(intoUserId);
      }
      // The source decides from the record BEFORE the transfer clears its expiry. Its bank then
      // becomes the date that keeps the unused free time on the account the period left.
      if (d.from.freeDays !== null) {
        writeFree(fromUserId, d.from.freeDays);
        if (d.from.freeDays.grants === "to-date") bankedToBonus(fromUserId);
      }
      entitlements.set(intoUserId, d.into.record);
      entitlements.set(fromUserId, d.from.record);
      return true;
    },

    async recordRevenueCatEvent(row) {
      if (rcEvents.has(row.id)) return false;
      // An id that names no account of ours is kept with no owner — the foreign key's answer there.
      rcEvents.set(row.id, { ...row, userId: row.userId !== null && users.has(row.userId) ? row.userId : null });
      return true;
    },

    async revenueCatEventsOf(userId) {
      return [...rcEvents.values()].filter((e) => e.userId === userId)
        .sort((a, b) => a.eventAt.localeCompare(b.eventAt)).map((e) => ({ ...e }));
    },

    async promoStats(since, environment) {
      const sinceMs = since.getTime();
      type CohortRow = { key: string; offerCode: string; userId: string; firstMs: number; lastMs: number };
      const cohort = new Map<string, CohortRow>();
      const firstCoded = new Map<string, number>();
      for (const e of rcEvents.values()) {
        if (e.environment !== environment || e.offerCode === null || e.userId === null || !users.has(e.userId)) continue;
        const at = Date.parse(e.eventAt);
        if (!Number.isFinite(at)) continue;
        const key = `${e.offerCode}\n${e.userId}`;
        firstCoded.set(key, Math.min(firstCoded.get(key) ?? at, at));
        if (at < sinceMs) continue;
        const row = cohort.get(key) ?? { key, offerCode: e.offerCode, userId: e.userId, firstMs: at, lastMs: at };
        row.firstMs = Math.min(row.firstMs, at);
        row.lastMs = Math.max(row.lastMs, at);
        cohort.set(key, row);
      }

      return [...cohort.values()]
        .sort((a, b) => a.offerCode === b.offerCode
          ? a.userId.localeCompare(b.userId)
          : a.offerCode.localeCompare(b.offerCode))
        .map((row) => {
          const firstAt = firstCoded.get(row.key)!;
          const paid = [...rcEvents.values()].some((e) =>
            e.environment === environment && e.userId === row.userId
            && (e.type === "RENEWAL" || e.type === "INITIAL_PURCHASE")
            && e.price !== null && e.price > 0 && Date.parse(e.eventAt) >= firstAt);
          return {
            offerCode: row.offerCode, userId: row.userId, paid,
            firstSeenAt: new Date(row.firstMs).toISOString(), lastSeenAt: new Date(row.lastMs).toISOString(),
          };
        });
    },

    async acquisitionOf(userId) {
      const a = acquisitions.get(userId);
      return a ? { ...a } : null;
    },

    async putAcquisition(userId, acquisition) {
      if (!users.has(userId) || acquisitions.get(userId)?.via === "adservices") return false;
      acquisitions.set(userId, { ...acquisition });
      return true;
    },

    async putPendingAttribution(userId, token, nextAttemptAt, expiresAt) {
      if (!users.has(userId)) return;
      const id = pendingAttributionId(token);
      if (pendingAttributions.has(id)) return;
      pendingAttributions.set(id, {
        id, userId, status: "pending", token, attempts: 0, nextAttemptAt, expiresAt, claimId: null,
      });
    },

    async pendingAttributionsOf(userId) {
      return [...pendingAttributions.values()].filter((row) => row.userId === userId).map(clone);
    },

    async claimPendingAttributions(nowMs, claimUntil, limit) {
      const due = [...pendingAttributions.values()]
        .filter((row) => row.status === "pending" && row.nextAttemptAt <= nowMs)
        .sort((a, b) => a.nextAttemptAt - b.nextAttemptAt)
        .slice(0, limit);
      for (const row of due) {
        row.claimId = crypto.randomUUID();
        row.nextAttemptAt = claimUntil;
      }
      return due.map(clone);
    },

    async reschedulePendingAttribution(userId, id, claimId, nextAttemptAt) {
      const row = pendingAttributions.get(id);
      if (!row || row.userId !== userId || row.status !== "pending" || row.claimId !== claimId) return false;
      if (!PENDING_ATTRIBUTION_TRANSITIONS[row.status].includes("pending")) return false;
      row.attempts += 1;
      row.nextAttemptAt = nextAttemptAt;
      row.claimId = null;
      return true;
    },

    async settlePendingAttribution(userId, id, claimId, outcome) {
      const row = pendingAttributions.get(id);
      if (!row || row.userId !== userId || row.claimId !== claimId) return false;
      if (!PENDING_ATTRIBUTION_TRANSITIONS[row.status].includes(outcome)) return false;
      row.status = outcome;
      row.token = null;
      row.claimId = null;
      return true;
    },

    async settlePendingAttributionByToken(userId, token, outcome) {
      const row = pendingAttributions.get(pendingAttributionId(token));
      if (!row || row.userId !== userId || row.claimId !== null) return false;
      if (!PENDING_ATTRIBUTION_TRANSITIONS[row.status].includes(outcome)) return false;
      row.status = outcome;
      row.token = null;
      row.claimId = null;
      return true;
    },

    async webAttributionConsentOf(userId) {
      return webConsent.get(userId) ?? null;
    },

    async setWebAttributionConsent(userId, consented) {
      if (users.has(userId)) webConsent.set(userId, consented);
    },

    async adoptWebAttributionConsent(userId, accepted) {
      if (!users.has(userId)) return null;
      const held = accepted ? webConsent.get(userId) ?? true : false;
      webConsent.set(userId, held);
      return held;
    },

    async putEntitlement(userId, patch) {
      // No such user is a NO-OP, not a new row. RevenueCat names accounts by an id we gave it, and
      // it also has ids of its own for a device that never signed in here — writing an entitlement
      // for one would create paid state belonging to nobody.
      if (!users.has(userId)) return false;
      const current = entitlements.get(userId) ?? null;
      const d = decidePurchase(current, {
        subscriptionExpiresAt: current?.expiresAt ?? null,
        bonusUntil: bonusUntil.get(userId) ?? null,
        bankedDays: bankedDays.get(userId) ?? 0,
      }, patch, now());
      if (!d.applied) return false;
      if (d.freeDays !== null) {
        bankedDays.set(userId, d.freeDays.bankedDays);
        if (d.freeDays.bonusUntil === null) bonusUntil.delete(userId);
        else bonusUntil.set(userId, d.freeDays.bonusUntil);
        // Dated referral rewards moved with the date: their rows say where a refund or a late
        // re-size takes its days back, exactly as the fold into a dated week relabels them there.
        if (d.freeDays.grants === "to-bank") {
          for (const g of referralGrants.values()) if (g.referrerId === userId && g.bucket === "bonus" && !g.revoked) g.bucket = "banked";
        }
        // An already-over later end folds the bank into a date (#1347): its grants follow it.
        if (d.freeDays.grants === "to-date") {
          for (const g of referralGrants.values()) if (g.referrerId === userId && g.bucket === "banked" && !g.revoked) g.bucket = "bonus";
        }
      }
      entitlements.set(userId, d.record);
      return true;
    },

    async putPushToken(userId, token, platform, app = "eait") {
      // A re-put MOVES the token (see store.pg.ts): the original registration instant stays.
      pushTokens.set(token, { userId, platform, app, createdAt: pushTokens.get(token)?.createdAt ?? now() });
    },

    async dropPushToken(userId, token) {
      const row = pushTokens.get(token);
      if (!row || row.userId !== userId) return false;
      pushTokens.delete(token);
      return true;
    },

    async pushTokensFor(userId) {
      const out: PushToken[] = [];
      for (const [token, row] of pushTokens) {
        if (row.userId === userId) out.push({ token, platform: row.platform, app: row.app });
      }
      return out;
    },

    async pushAudience() {
      return [...new Set([...pushTokens.values()].map((r) => r.userId))]
        .filter((userId) => !pushOff.has(userId))
        .map((userId) => ({
          userId, timezone: timezones.get(userId) ?? null,
          createdAt: new Date(createdAt.get(userId) ?? 0).toISOString(),
          onboardedAt: users.get(userId)?.onboarded_at ?? null,
          deviceAt: new Date(Math.min(
            ...[...pushTokens.values()].filter((r) => r.userId === userId).map((r) => r.createdAt),
          )).toISOString(),
        }));
    },

    async timezoneOf(userId) {
      return timezones.get(userId) ?? null;
    },

    async setChannel(userId, channel) {
      if (users.has(userId)) channels.set(userId, { latest: channel, first: channels.get(userId)?.first ?? channel });
    },

    async setTimezone(userId, timezone, by = "app") {
      if (!users.has(userId) || (by === "web" && phoneZones.has(userId))) return;
      timezones.set(userId, timezone);
      if (by === "app") phoneZones.add(userId);
    },

    async claimPushSlot(userId, localDate, kind, ref, defaultMax = null) {
      // Postgres refuses an unknown account through the foreign key; so does this.
      if (!users.has(userId)) throw new Error("push_claim: no such user");
      const verdict = pushClaimVerdict(userId, localDate, kind, ref, defaultMax);
      if (verdict !== null) return { claimed: false, reason: verdict };
      pushSlots.set(`${userId}|${localDate}|${pushSenderOf(kind, ref)}`, kind);
      return { claimed: true };
    },

    async pushSlotFree(userId, localDate, kind, ref, defaultMax = null) {
      return pushClaimVerdict(userId, localDate, kind, ref, defaultMax) === null;
    },

    async getPushDailyMax(userId) {
      return pushDailyMax.get(userId) ?? null;
    },

    async setPushDailyMax(userId, n) {
      if (!users.has(userId)) return false;
      if (n === null) pushDailyMax.delete(userId); else pushDailyMax.set(userId, n);
      return true;
    },

    async createSend(userId, row) {
      if (!users.has(userId)) throw new Error("send_log: no such user");
      sendLog.set(row.id, {
        ...row, title: row.title ?? null, body: row.body ?? null, userId, ticketId: null, receiptError: null,
        createdAt: new Date(now()).toISOString(), receiptAt: null, deliveredAt: null,
      });
    },

    async settleSend(userId, id, patch) {
      const row = sendLog.get(id);
      if (!row || row.userId !== userId) return;
      sendLog.set(id, {
        ...row, state: patch.state,
        ticketId: patch.ticketId !== undefined ? patch.ticketId : row.ticketId,
        receiptError: patch.receiptError !== undefined ? patch.receiptError : row.receiptError,
        receiptAt: patch.receipt ? new Date().toISOString() : row.receiptAt,
      });
    },

    async sendsAwaitingReceipt(limit) {
      return [...sendLog.values()]
        .filter((r) => r.state === "accepted" && r.ticketId !== null && r.receiptAt === null)
        .slice(0, limit);
    },

    async expireStuckSends(before) {
      const stuck = [...sendLog].filter(([, r]) => r.state === "queued" && Date.parse(r.createdAt) < before);
      for (const [id, r] of stuck) sendLog.set(id, { ...r, state: "expired", receiptError: "interrupted", receiptAt: new Date().toISOString() });
      return stuck.length;
    },

    async sendLogFor(userId, limit) {
      return [...sendLog.values()].filter((r) => r.userId === userId).reverse().slice(0, limit);
    },

    async recentSends(limit) {
      return [...sendLog.values()].filter((r) => r.state !== "dry" && r.state !== "would_have_sent").reverse().slice(0, limit);
    },

    async recordPushOpen(userId, sendId, _action) {
      const row = sendLog.get(sendId);
      const key = `${userId}|${sendId}`;
      if (!row || row.userId !== userId || pushOpens.has(key)) return false;
      pushOpens.add(key);
      return true;
    },

    async recordPushDelivered(userId, sendId) {
      const row = sendLog.get(sendId);
      if (!row || row.userId !== userId || row.deliveredAt !== null) return false;
      row.deliveredAt = new Date().toISOString();
      return true;
    },

    async pushOpenStats(range, timezone) {
      const lo = range.from?.getTime() ?? -Infinity;
      const hi = range.to?.getTime() ?? Infinity;
      const DAY = 24 * 60 * 60 * 1000;
      const out = new Map<string, PushStatRow>();
      for (const r of sendLog.values()) {
        const at = Date.parse(r.createdAt);
        if (at < lo || at > hi || r.state === "would_have_sent" || r.ref === "admin-test") continue;
        const day = localDate(timezone, new Date(at));
        const key = `${day}|${r.kind}|${r.templateKey}`;
        const row = out.get(key) ?? { day, kind: r.kind, templateKey: r.templateKey, sent: 0, accepted: 0, dead: 0, delivered: 0, opened: 0, converted: 0 };
        row.sent++;
        // `expired` (no receipt within 24 h) is accepted-but-unconfirmed, never dead.
        if (["accepted", "delivered-to-apns", "expired"].includes(r.state)) row.accepted++;
        if (r.state === "dead") row.dead++;
        // A send that never reached a phone (`dead`, `refused`, `dry`) cannot have been opened or
        // acted on: counting its stray open or the meal that followed would be a false conversion.
        if (r.deliveredAt !== null) row.delivered++;
        const reached = r.state !== "dead" && r.state !== "refused" && r.state !== "dry";
        if (reached && pushOpens.has(`${r.userId}|${r.id}`)) row.opened++;
        // [send, send + 24 h): a meal at the send's own instant counts, one a day later does not.
        if (reached && [...meals.values()].some((m) => m.user_id === r.userId && Date.parse(m.ts) >= at && Date.parse(m.ts) < at + DAY)) row.converted++;
        out.set(key, row);
      }
      return [...out.values()].sort((a, b) => b.day.localeCompare(a.day) || a.templateKey.localeCompare(b.templateKey));
    },

    async listCampaigns() {
      return [...campaigns.values()].map(clone).sort((x, y) => y.createdAt.localeCompare(x.createdAt));
    },

    async getCampaign(id) {
      const c = campaigns.get(id);
      return c ? clone(c) : null;
    },

    async createCampaign(row) {
      if (campaigns.has(row.id)) throw new Error("campaign: duplicate id");
      campaigns.set(row.id, clone(row));
    },

    async updateCampaign(id, patch, from) {
      const c = campaigns.get(id);
      if (!c || (from !== undefined && c.status !== from)) return null;
      const next: CampaignRow = { ...c, ...clone(patch), updatedAt: new Date(now()).toISOString() };
      campaigns.set(id, next);
      return clone(next);
    },

    async markCampaignRunning(id) {
      const c = campaigns.get(id);
      if (!c || c.status !== "scheduled") return false;
      campaigns.set(id, { ...c, status: "running", updatedAt: new Date(now()).toISOString() });
      return true;
    },

    async campaignsKilled() {
      return campaignKill;
    },

    async setCampaignsKilled(killed) {
      campaignKill = killed;
    },

    async hasCampaignSend(userId, campaignId) {
      return campaignSends.has(`${userId}|${campaignId}`);
    },

    async claimCampaignSend(userId, campaignId) {
      if (!users.has(userId)) throw new Error("campaign_send: no such user");
      const key = `${userId}|${campaignId}`;
      if (campaignSends.has(key)) return false;
      campaignSends.add(key);
      return true;
    },

    async campaignReport(campaignId, range) {
      const lo = range.from?.getTime() ?? -Infinity;
      const hi = range.to?.getTime() ?? Infinity;
      const out = { sent: 0, accepted: 0, dead: 0, dry: 0, opened: 0, test: 0, held: 0 };
      const DAY = 24 * 60 * 60 * 1000;
      const groups = new Map<string, Map<string, { opened: boolean; converted: boolean }>>();
      for (const r of sendLog.values()) {
        if (r.kind !== "campaign" || r.ref !== campaignId) continue;
        const sentAt = Date.parse(r.createdAt);
        if (sentAt < lo || sentAt > hi) continue;
        if (r.variant === "test") { out.test++; continue; }
        if (r.state === "dry") { out.dry++; continue; }
        const held = r.state === "would_have_sent";
        if (held) out.held++;
        else {
          out.sent++;
          if (["accepted", "delivered-to-apns", "expired"].includes(r.state)) out.accepted++;
          if (r.state === "dead") out.dead++;
          if (r.state !== "refused" && r.state !== "dead" && pushOpens.has(`${r.userId}|${r.id}`)) out.opened++;
        }
        const name = held ? "holdout" : (r.variant ?? "default");
        const users = groups.get(name) ?? new Map();
        const mine = users.get(r.userId) ?? { opened: false, converted: false };
        const reached = r.state !== "dead" && r.state !== "refused";
        if (!held && reached && pushOpens.has(`${r.userId}|${r.id}`)) mine.opened = true;
        // INTENT TO TREAT: a meal within 24 h of the account's send counts whatever became of the
        // delivery. The holdout has no dead rows, so filtering them out here would lower only the treated rate.
        if ([...meals.values()].some((m) => m.user_id === r.userId && Date.parse(m.ts) >= sentAt && Date.parse(m.ts) < sentAt + DAY)) mine.converted = true;
        users.set(r.userId, mine);
        groups.set(name, users);
      }
      // `out.held` counted rows; the report says accounts, and a held-out account has exactly one row.
      return {
        ...out,
        groups: [...groups.entries()].sort(([x], [y]) => x.localeCompare(y)).map(([group, users]) => ({
          group, users: users.size,
          opened: [...users.values()].filter((u) => u.opened).length,
          converted: [...users.values()].filter((u) => u.converted).length,
        })),
      };
    },

    async getOnboardingContent() {
      return onboardingContent ? clone(onboardingContent) : null;
    },

    async putOnboardingContent(lang, content, floorVersion) {
      // MERGE, not replace — the Postgres one does this with `jsonb_set` on the locked row, and a
      // memory store that replaced the document instead would prove the engine safe against a race
      // the real store is the only one that can have.
      //
      // AND IT MIGRATES THE TWO LEGACY SHAPES, because Postgres does. A spread of a STRING scatters
      // it character by character into numeric keys and destroys the revision under it; a spread of
      // a BARE pre-#358 revision hangs the language off it beside `screens`, which `usableContentFor`
      // then reads as bare English forever. Both were live here while the Postgres statement
      // repaired them, so `--demo` and every engine test ran against behaviour the real store does
      // not have — which is worse than a bug, because it is a bug that proves things.
      const set = { ...legacyLanguageMap(onboardingContent) } as Record<string, { version?: number }>;
      const highest = Math.max(onboardingVersionHighwater, ...Object.values(set)
        .map((c) => c?.version)
        .filter((v): v is number => typeof v === "number"));
      const version = Math.max(floorVersion, highest + 1);
      onboardingVersionHighwater = version;
      onboardingContent = clone({ ...set, [lang]: { ...content, version } }) as typeof onboardingContent;
      return version;
    },

    async getNotificationCopy() {
      return notificationCopy ? clone(notificationCopy) : null;
    },

    async getOnboardingExamples() {
      return onboardingExamples ? clone(onboardingExamples) : null;
    },

    async putOnboardingExamples(table, expected) {
      if ((onboardingExamples?.version ?? 0) !== expected) return null;
      onboardingExamples = { table: clone(table), version: expected + 1 };
      return expected + 1;
    },

    async listPushTemplates() {
      return [...pushTemplates.values()].map(clone).sort((a, b) => pushTemplateId(a).localeCompare(pushTemplateId(b)));
    },

    async seedPushTemplates(rows) {
      for (const r of rows) if (!pushTemplates.has(pushTemplateId(r))) pushTemplates.set(pushTemplateId(r), clone(r));
    },

    async putPushTemplate(row) {
      pushTemplates.set(pushTemplateId(row), clone(row));
    },

    async getPrompts() {
      const live = new Map<string, PromptRevision>();
      for (const r of promptRevisionRows) {
        const seen = live.get(r.key);
        if (!seen || r.version > seen.version) live.set(r.key, r);
      }
      return [...live.values()].map(clone).sort((a, b) => a.key.localeCompare(b.key));
    },

    async promptRevisions(key) {
      return promptRevisionRows
        .filter((r) => r.key === key)
        .sort((a, b) => b.version - a.version)
        .map(clone);
    },

    async putPrompt(key, text, source) {
      const version = Math.max(0, ...promptRevisionRows.filter((r) => r.key === key).map((r) => r.version)) + 1;
      // `now()` rather than `new Date()`: every other timestamp in this store comes from the
      // injectable clock, and a fixture that ignores it is one a time-travelling test cannot pin.
      promptRevisionRows.push({ key, version, text, source, updated_at: new Date(now()).toISOString() });
      return version;
    },

    async switchEnabled(key) {
      return switchRows.findLast((r) => r.key === key)?.enabled ?? null;
    },

    async setSwitch(key, enabled, adminId) {
      // Postgres's check constraint, said again: the two stores refuse the same keys.
      if (!(SWITCH_KEYS as readonly string[]).includes(key)) throw new Error(`unknown switch: ${key}`);
      switchRows.push({ key, enabled, set_by: adminId, set_at: new Date(now()).toISOString() });
    },

    async switchHistory(limit) {
      return switchRows.slice().reverse().slice(0, limit).map(clone);
    },

    async adminValue(key) {
      return valueRows.findLast((r) => r.key === key)?.value ?? null;
    },

    async setAdminValue(key, value, adminId) {
      // Postgres's check constraint, said again: the two stores refuse the same keys.
      if (!(VALUE_KEYS as readonly string[]).includes(key)) throw new Error(`unknown admin value: ${key}`);
      valueRows.push({ key, value, set_by: adminId, set_at: new Date(now()).toISOString() });
    },

    async adminValueHistory(limit) {
      return valueRows.slice().reverse().slice(0, limit).map(clone);
    },

    async putNotificationCopy(lang, copy) {
      // Merged and migrated, for `putOnboardingContent`'s reasons.
      notificationCopy = clone({ ...legacyLanguageMap(notificationCopy), [lang]: copy }) as typeof notificationCopy;
    },

    // ── The food catalog ────────────────────────────────────────────────────────────────────

    async foodCandidates(words) {
      // The same index the Postgres side answers from (#615), kept live by `putFoodRefs`.
      // Rows are frozen in the index, so callers share them instead of receiving clones.
      return foodIndex.candidates(words);
    },
    async refreshFoodIndex() {
      const t0 = Date.now();
      foodIndex = buildFoodIndex([...foodRefs.values()]);
      return { rows: foodIndex.size, ms: Date.now() - t0 };
    },
    async searchFoods(query, limit, lang) {
      // Same match and same order as Postgres: case-insensitive substring in any of the three
      // name columns, earliest position first, then shortest name, then alphabetical.
      // calodex#1424 step 3: a TRANSLATED language adds `names[lang]` as a fourth target — the
      // only folded one (`foldSearchMarks`, the alphabet Postgres' translate() gets) — needle
      // included; the English targets compare raw, exactly as today. The shorter-name rung
      // measures the SHOWN name — `names[lang] ?? name`.
      const searchLang = (TRANSLATED_FOOD_LANGS as readonly string[]).includes(lang ?? "") ? lang! : undefined;
      const needle = query.toLowerCase();
      const needleF = searchLang === undefined ? undefined : foldSearchMarks(query);
      const ws = searchFoodWords(query);
      // A query without any letter or digit asks for nothing — never for every row (calodex#1419).
      if (ws.length === 0) return [];
      const engTexts = (f: FoodRef) => [f.name, f.name_de, f.name_en].filter((n): n is string => n !== null);
      const langText = (f: FoodRef) =>
        searchLang === undefined ? null : (f.names[searchLang] === undefined ? null : foldSearchMarks(f.names[searchLang]));
      const shown = (f: FoodRef) => (searchLang === undefined ? f.name : (f.names[searchLang] ?? f.name));
      // calodex#1419 — \m is a lookbehind for a non-word char, \M a lookahead (Postgres counts
      // letters, digits and _ as word chars).
      const WC = "[\\p{L}\\p{N}_]";
      // One word keeps today's match and today's order.
      if (ws.length === 1) {
        const score = (f: FoodRef) =>
          Math.min(...engTexts(f)
            .map((n) => { const i = n.toLowerCase().indexOf(needle); return i < 0 ? Infinity : i; }));
        const scoreF = (f: FoodRef) => {
          const t = langText(f);
          return t === null ? Infinity : t.toLowerCase().indexOf(needleF ?? needle) < 0 ? Infinity : t.toLowerCase().indexOf(needleF ?? needle);
        };
        // calodex#1446 — the word's pair targets and inflection forms widen the match; the
        // singular o/a swap stays off (calodex#1455: one word has no OTHER word that could
        // fire a pair, and on its own the swap invents words — "pato"→"pata"). Each extra
        // carries its own bounded tail (a word edge follows it), so a stem can never land
        // inside another word ("col" in "brócoli").
        const extras = searchLang === undefined ? [] : searchWordExtras(needleF!, searchLang);
        const xRe = extras.length === 0 ? null :
          new RegExp(`(?<!${WC})(?:${extras.map((e) => `${e}${extraTail(e, searchLang!)}`).join("|")})(?!${WC})`, "iu");
        const scoreX = (f: FoodRef) => {
          const t = langText(f);
          if (t === null || xRe === null) return Infinity;
          const i = t.search(xRe);
          return i < 0 ? Infinity : i;
        };
        const pos = (f: FoodRef) => Math.min(score(f), scoreF(f));
        return [...foodRefs.values()]
          .filter((f) => pos(f) !== Infinity || scoreX(f) !== Infinity)
          .sort((a, b) =>
            pos(a) - pos(b) || shown(a).length - shown(b).length || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
          .slice(0, limit)
          .map(clone);
      }
      // calodex#1419 — the ladder Postgres's `~*` patterns answer with. One word stands for its
      // plural spellings, and a plural in the name counts as the whole word.
      const ladder = (words: string[]) => {
        const forms = words.map(searchFoodForms);
        const alt = (fs: string[]) => `(${fs.join("|")})`;
        return {
          starts: forms.map((fs) => new RegExp(`(?<!${WC})${alt(fs)}`, "iu")),
          wholes: forms.map((fs) => new RegExp(`(?<!${WC})${alt(fs)}(e?s)?(?!${WC})`, "iu")),
          startsWord: new RegExp(`^${alt(forms.flat())}(e?s)?(?!${WC})`, "iu"),
          startsPhrase: new RegExp(`^${forms.map((fs) => `(?<!${WC})${alt(fs)}(e?s)?`).join("[^\\p{L}\\p{N}]+")}`, "iu"),
        };
      };
      const eng = ladder(ws);
      const traWords = searchLang === undefined ? [] : searchFoodWords(needleF!);
      const tra = searchLang === undefined ? null : ladder(traWords);
      // calodex#1446 — the folded block gains a second alternation per word: its pair targets
      // and inflection stems, each closed by its own bounded tail and a word edge, so an extra
      // can never match inside another word. A row matching only through them is tier two —
      // below every row that matches the words as typed. calodex#1455 — the singular o/a
      // swap joins a word's extras only when ANOTHER word of the query fired a pair: on a
      // pair-less word it invents different words ("pato"→"pata", "vino"→"viña"), but a pair
      // like "frijol→judía" needs the adjective beside it to swap too ("negro"→"negra").
      const paired = tra === null ? [] : traWords.map((w) => searchPairTargets(w, searchLang!).length > 0);
      const traXStarts = tra === null ? null : traWords.map((w, i) => {
        const ex = searchWordExtras(w, searchLang!, paired.some((p, j) => p && j !== i));
        return ex.length === 0 ? tra.starts[i]!
          : new RegExp(`(?<!${WC})(${[...searchFoodForms(w),
              ...ex.map((e) => `${e}${extraTail(e, searchLang!)}(?!${WC})`)].join("|")})`, "iu");
      });
      const engHit = (f: FoodRef) => engTexts(f).some((n) =>
        eng.starts.every((r) => r.test(n)) || n.toLowerCase().includes(needle));
      const langHit = (f: FoodRef) => {
        const t = langText(f);
        return tra !== null && t !== null &&
          (tra.starts.every((r) => r.test(t)) || t.toLowerCase().includes(needleF!));
      };
      const expandedHit = (f: FoodRef) => {
        const t = langText(f);
        return traXStarts !== null && t !== null && traXStarts.every((r) => r.test(t));
      };
      const direct = (f: FoodRef) => engHit(f) || langHit(f);
      // calodex#1446 — inside the widened tier, rows whose matched words sit compactly at the
      // start of the name ARE the dish the query names: for "жареная картошка" the
      // "картофель жареный" rows (matches at 0 and ~10) outrank "жареная курица с картофелем"
      // (0 and ~17), and "patatas fritas" (0+8) outranks "pollo frito con patatas" (6+16).
      // calodex#1453 — the name's own length counts too, so a dish that merely contains the
      // words inside a longer name loses to the one the words describe.
      const span = (f: FoodRef) => {
        const t = langText(f);
        if (t === null || traXStarts === null) return 0;
        return traXStarts.reduce((k, r) => k + Math.max(0, t.search(r)), 0) + t.length;
      };
      const rank = (f: FoodRef): readonly [number, number, number] => [
        engTexts(f).some((n) => eng.startsWord.test(n)) || (langText(f) !== null && tra!.startsWord.test(langText(f)!)) ? 0 : 1,
        engTexts(f).some((n) => eng.startsPhrase.test(n)) || (langText(f) !== null && tra!.startsPhrase.test(langText(f)!)) ? 0 : 1,
        engTexts(f).some((n) => eng.wholes.every((r) => r.test(n))) || (langText(f) !== null && tra!.wholes.every((r) => r.test(langText(f)!))) ? 0 : 1,
      ];
      return [...foodRefs.values()]
        .filter((f) => direct(f) || expandedHit(f))
        .sort((a, b) => {
          const tier = (direct(a) ? 0 : 1) - (direct(b) ? 0 : 1);
          if (tier !== 0) return tier;
          if (!direct(a)) { const sp = span(a) - span(b); if (sp !== 0) return sp; }
          const ra = rank(a), rb = rank(b);
          for (let i = 0; i < 3; i++) if (ra[i] !== rb[i]) return ra[i]! - rb[i]!;
          return shown(a).length - shown(b).length || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
        })
        .slice(0, limit)
        .map(clone);
    },

    async foodById(id) {
      const f = foodRefs.get(id);
      return f ? clone(f) : null;
    },

    async offProductByBarcode(barcode) {
      const row = offProducts.get(barcode);
      return row ? clone(row) : null;
    },

    async putFoodRefs(foodRows) {
      // Postgres's food_ref_source_check, said again — and checked before any row lands, so a
      // rejected batch is all-or-nothing here as it is in Postgres.
      for (const row of foodRows)
        if (!(FOOD_SOURCE_IDS as readonly string[]).includes(row.source))
          throw new Error(`unknown food source: ${row.source}`);
      for (const row of foodRows) foodRefs.set(row.id, clone(row));
      foodIndex.upsert(foodRows);
      return foodRows.length;
    },

    async putOffProducts(products) {
      let written = 0;
      for (const row of products) {
        const existing = offProducts.get(row.barcode);
        // The Postgres `where` clause, stated the same way: a fetched row may replace a
        // `label-ocr` row only when it carries a calorie figure.
        if (existing && row.source !== "label-ocr" && existing.source === "label-ocr" && row.kcal_per_100g === null) continue;
        offProducts.set(row.barcode, clone(row));
        written++;
      }
      return written;
    },

    async recordOnboardingEvents(userId, events, context) {
      let added = 0;
      for (const e of events) {
        // Keyed on the CLIENT's id, so a retried batch overwrites nothing and adds nothing. The
        // Postgres implementation gets the same behaviour from a primary key.
        if (onboardingEvents.has(e.id)) continue;
        onboardingEvents.set(e.id, { ...clone(e), userId, receivedAt: now(), context: { ...NO_EVENT_CONTEXT, ...context, template: e.template ?? context?.template ?? null, paywall_offering: e.paywallOffering ?? context?.paywall_offering ?? null } });
        added++;
      }
      return added;
    },

    async countOnboardedSince(hours) {
      const since = now() - hours * 60 * 60 * 1000;
      return [...users.values()].filter((u) => u.onboarded_at && Date.parse(u.onboarded_at) >= since).length;
    },

    async onboardingFunnel(range, staffIds = [], includeTesters = false, filters: FunnelFilters = {}) {
      const lo = range.from?.getTime() ?? -Infinity;
      const hi = range.to?.getTime() ?? Infinity;
      // A COHORT (ieat-app#3326): a run with any event before the window began earlier, and is out.
      const before = new Set([...onboardingEvents.values()].filter((e) => e.receivedAt < lo).map((e) => `${e.userId}|${e.sessionId}`));
      const population = [...onboardingEvents.values()]
        .filter((e) => e.receivedAt >= lo && e.receivedAt <= hi && !staffSet.has(e.userId) && !staffIds.includes(e.userId)
          && !before.has(`${e.userId}|${e.sessionId}`) && (includeTesters || !tester(e.userId)));
      const valueOf = (e: StoredEvent, k: keyof FunnelFilters) =>
        k === "acq_source" ? effectiveAcqSource(acquisitions.get(e.userId)?.source ?? null, referredBy.has(e.userId))
          : k === "surface" ? e.context.surface ?? "app" : e.context[k];
      const narrowed = population.filter((e) =>
        (Object.keys(filters) as (keyof FunnelFilters)[]).every((k) => filters[k] === undefined || valueOf(e, k) === filters[k]));
      const sorted = (vs: (string | null)[]) => [...new Set(vs.filter((v): v is string => v !== null))].sort();
      const arms = new Map<string, { experiment_id: string; arm: string }>();
      for (const e of population) {
        if (e.context.experiment_id !== null && e.context.arm !== null) {
          arms.set(`${e.context.experiment_id}\u0000${e.context.arm}`, { experiment_id: e.context.experiment_id, arm: e.context.arm });
        }
      }
      const dimensions = {
        ...Object.fromEntries(FUNNEL_DIMENSIONS.map((k) => [k, sorted(population.map((e) => valueOf(e, k)))])),
        arm: [...arms.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, v]) => v),
      } as FunnelDimensions;
      const paywallAts = [...onboardingEvents.values()].filter((e) => e.place === "paywall" && e.action === "view").map((e) => e.receivedAt);
      const paywallSince = paywallAts.length ? new Date(Math.min(...paywallAts)).toISOString() : null;
      const builds = Object.fromEntries(dimensions.app_version.map((v) =>
        [v, sorted(population.filter((e) => e.context.app_version === v).map((e) => e.context.build))]));
      return { ...aggregateFunnel(narrowed, funnelGrant), paywallSince, dimensions, builds };
    },

    async adminOnboardingFlow(query) {
      const { userId, range, staffIds = [], cursor, limit, leftAt, includeTesters = false, filters = {} } = query;
      const lo = range.from?.getTime() ?? -Infinity;
      const hi = range.to?.getTime() ?? Infinity;
      const inRange = (e: StoredEvent) => e.receivedAt >= lo && e.receivedAt <= hi;
      // The event order the store returns — client stamp first, then the arrival the batch
      // carried, then the id settling a tie, exactly as Postgres orders the same read. Postgres
      // compares `at` as a timestamp, so the parsed instant leads and the raw string is the tiebreak.
      const stamp = (s: string) => { const t = Date.parse(s); return Number.isNaN(t) ? 0 : t; };
      const ordered = (evs: StoredEvent[]) => [...evs].sort(
        (a, b) => (stamp(a.at) - stamp(b.at)) || a.at.localeCompare(b.at)
          || a.receivedAt - b.receivedAt || a.id.localeCompare(b.id));
      const toAccount = (uid: string, evs: StoredEvent[]): AdminOnboardingAccount => {
        const p = users.get(uid);
        const g = funnelGrant(uid);
        const sorted = ordered(evs);
        return {
          userId: uid,
          lang: p?.lang ?? "en",
          country: p?.country ?? null,
          startedAt: sorted[0]?.at ?? null,
          lastPlace: sorted[sorted.length - 1]?.place ?? null,
          sessions: new Set(evs.map((e) => e.sessionId)).size,
          completed: evs.some((e) => e.action === "complete"),
          sawPaywallAt: sorted.find((e) => e.action === "view" && (e.place === "summary" || e.place === "health" || e.place === "paywall"))?.at ?? null,
          // The sheet's own answer — Postgres' `paywall_result`, the newest paywall event's value.
          paywallResult: sorted.findLast((e) => e.place === "paywall" && e.value != null)?.value ?? null,
          exitOfferSeen: evs.some((e) => e.place === "paywall_offer"
            || (e.place === "paywall" && e.context.paywall_offering === "exit_offer")),
          exitOfferSeenAt: sorted.find((e) => e.place === "paywall_offer"
            || (e.place === "paywall" && e.context.paywall_offering === "exit_offer"))?.at ?? null,
          exitOfferBoughtAt: [...rcEvents.values()]
            .filter((r) => r.userId === uid && r.presentedOfferingId === "exit_offer"
              && (r.type === "INITIAL_PURCHASE" || r.type === "NON_RENEWING_PURCHASE"))
            .map((r) => r.eventAt).sort()[0] ?? null,
          entitledAt: g === null ? null : g.firstGrantAt,
          entitlement: g === null ? null : storedEntitlement(uid),
          bonusUntil: bonusUntil.get(uid) ?? null,
          bankedDays: bankedDays.get(uid) ?? 0,
          channel: channels.get(uid)?.latest ?? null,
        };
      };

      if (userId !== undefined) {
        // ONE account, scoped by the argument — a staff account named outright is answered too.
        if (!users.has(userId)) return { rows: [], nextCursor: null };
        const evs = ordered([...onboardingEvents.values()].filter((e) => e.userId === userId && inRange(e)));
        const toEvent = (e: StoredEvent): AdminOnboardingEvent => ({
          sessionId: e.sessionId, place: e.place, action: e.action,
          ms: typeof e.ms === "number" ? e.ms : null,
          field: e.field ?? null, value: e.value ?? null, contentVersion: e.contentVersion, at: e.at,
          context: { ...e.context },
        });
        return { rows: [{ ...toAccount(userId, evs), events: evs.map(toEvent) }], nextCursor: null };
      }

      // The admin's list: the same population and window as `onboardingFunnel`, one row per
      // account, newest start first, keyset-paged on (started, user_id) like `adminListUsers`.
      const byUser = new Map<string, StoredEvent[]>();
      // The same COHORT as the funnel (ieat-app#3326): a run with an event before the window is out.
      const before = new Set([...onboardingEvents.values()].filter((e) => e.receivedAt < lo).map((e) => `${e.userId}|${e.sessionId}`));
      const valueOf = (e: StoredEvent, k: keyof FunnelFilters) =>
        k === "acq_source" ? effectiveAcqSource(acquisitions.get(e.userId)?.source ?? null, referredBy.has(e.userId))
          : k === "surface" ? e.context.surface ?? "app" : e.context[k];
      const narrowed = (e: StoredEvent) =>
        (Object.keys(filters) as (keyof FunnelFilters)[]).every((k) => filters[k] === undefined || valueOf(e, k) === filters[k]);
      for (const e of onboardingEvents.values()) {
        if (before.has(`${e.userId}|${e.sessionId}`)) continue;
        if (!inRange(e) || staffSet.has(e.userId) || staffIds.includes(e.userId) || (!includeTesters && tester(e.userId)) || !narrowed(e)) continue;
        const l = byUser.get(e.userId);
        if (l) l.push(e); else byUser.set(e.userId, [e]);
      }
      // The Postgres read is a join on users — an event with no account behind it is not a row.
      const rows = [...byUser.entries()].filter(([uid]) => users.has(uid))
        .map(([uid, evs]) => toAccount(uid, evs))
        // The "▼ N left" drill-down (#814): the run's last screen is the place and no
        // `complete` closed it — the same predicate the Postgres HAVING applies.
        .filter((a) => leftAt === undefined || (a.lastPlace === leftAt && !a.completed))
        .sort((a, b) => (stamp(b.startedAt ?? "") - stamp(a.startedAt ?? ""))
          || (b.startedAt ?? "").localeCompare(a.startedAt ?? "")
          || (a.userId < b.userId ? 1 : a.userId > b.userId ? -1 : 0));
      const bounded = Math.min(Math.max(1, Math.trunc(Number.isFinite(limit) ? limit! : 50)), 200);
      // A keyset cursor names a position, not a row: a valid cursor for a row that is gone still
      // continues after that position, exactly as Postgres' `(started, user_id) < (cur)` does. A
      // malformed one is an empty page, never a throw — `adminListUsers`'s rule.
      const tilde = cursor === undefined ? -1 : cursor.lastIndexOf("~");
      const curAt = tilde < 0 ? null : cursor!.slice(0, tilde);
      const curId = tilde < 0 ? null : cursor!.slice(tilde + 1);
      if (cursor !== undefined && (curAt === null || curId === null
        || !Number.isFinite(Date.parse(curAt)) || !UUID.test(curId))) {
        return { rows: [], nextCursor: null };
      }
      const curAtMs = curAt === null ? 0 : stamp(curAt);
      const curIdLc = curId === null ? null : curId.toLowerCase();
      const after = cursor === undefined ? 0
        : rows.findIndex((r) => stamp(r.startedAt ?? "") < curAtMs
          || (stamp(r.startedAt ?? "") === curAtMs && r.userId.toLowerCase() < curIdLc!));
      // -1: the cursor's position is past the last row — nothing follows it.
      const page = after < 0 ? [] : rows.slice(after, after + bounded);
      const last = page[page.length - 1];
      return {
        rows: page,
        nextCursor: rows.length > after + page.length && last ? `${last.startedAt}~${last.userId}` : null,
      };
    },

    async listScreenTemplates() {
      return [...screenTemplates.keys()].sort().map((k) => clone(screenTemplates.get(k)!.at(-1)!));
    },

    async screenTemplate(key: string, version: number) {
      const t = screenTemplates.get(key)?.find((r) => r.version === version);
      return t ? clone(t) : null;
    },

    async putScreenTemplate(key: string, draft: ScreenTemplateDraft, createdBy: string) {
      const revs = screenTemplates.get(key) ?? [];
      const rec: ScreenTemplateRecord = {
        ...clone(draft), key, version: revs.length + 1, created_by: createdBy, created_at: new Date().toISOString(),
      };
      screenTemplates.set(key, [...revs, rec]);
      return clone(rec);
    },

    async putTemplateAsset(sha256: string, mime: string, bytes: Uint8Array) {
      if (!templateAssets.has(sha256)) templateAssets.set(sha256, { mime, bytes: new Uint8Array(bytes) });
    },

    async templateAsset(sha256: string) {
      const a = templateAssets.get(sha256);
      return a ? { mime: a.mime, bytes: new Uint8Array(a.bytes) } : null;
    },

    async knownTemplateAssets(shas: readonly string[]) {
      return new Set(shas.filter((s) => templateAssets.has(s)));
    },

    async listOnboardingExperiments() {
      return [...onboardingExperiments.values()]
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .map(clone);
    },

    async runningOnboardingExperiment(lang) {
      const e = [...onboardingExperiments.values()]
        .find((x) => x.lang === lang && x.status === "running");
      return e ? clone(e) : null;
    },

    async putOnboardingExperiment(experiment: OnboardingExperiment, expectedRevision?: number) {
      const existing = onboardingExperiments.get(experiment.id);
      if (existing) {
        // The freeze the Postgres upsert encodes in its WHERE — a row that left draft ignores the
        // write — and its same field set: lang, rules, variants. Status, creator and the stamps
        // are not a draft's to rewrite. And the same optimistic guard: a put that read an older
        // revision loses, rather than overwriting the draft a second writer already moved.
        if (existing.status !== "draft") return false;
        if (expectedRevision !== undefined && existing.revision !== expectedRevision) return false;
        existing.lang = experiment.lang;
        existing.rules = clone(experiment.rules);
        existing.variants = clone(experiment.variants);
        if (expectedRevision !== undefined) existing.revision += 1;
        return true;
      }
      // Born draft, like the Postgres insert: a row born running would skip the guard.
      onboardingExperiments.set(experiment.id, { ...clone(experiment), status: "draft" });
      return true;
    },

    async startOnboardingExperiment(id) {
      const e = onboardingExperiments.get(id);
      if (!e || e.status !== "draft") return false;
      // The weighted-arm rule lives in the same check the draft guard is in — pg's EXISTS does
      // both inside one UPDATE; the same statement-shaped decision here.
      if (!e.variants.some((v) => v.weight > 0)) return false;
      if ([...onboardingExperiments.values()].some((o) => o.lang === e.lang && o.status === "running")) {
        return false;
      }
      e.status = "running";
      e.started_at = new Date(now()).toISOString();
      return true;
    },

    async stopOnboardingExperiment(id) {
      const e = onboardingExperiments.get(id);
      if (!e || e.status !== "running") return false;
      e.status = "stopped";
      e.stopped_at = new Date(now()).toISOString();
      return true;
    },

    async onboardingAssignment(userId, experimentId) {
      const a = onboardingAssignments.get(`${userId}\n${experimentId}`);
      return a ? clone(a) : null;
    },

    async putOnboardingAssignment(userId, experimentId, variantId) {
      // Sticky like the Postgres upsert: the first row wins and is what comes back.
      const key = `${userId}\n${experimentId}`;
      const existing = onboardingAssignments.get(key);
      if (existing) return clone(existing);
      const row: OnboardingAssignment = {
        user_id: userId, experiment_id: experimentId, variant_id: variantId,
        assigned_at: new Date(now()).toISOString(),
      };
      onboardingAssignments.set(key, row);
      return clone(row);
    },

    async onboardingAssignments(experimentId) {
      return [...onboardingAssignments.values()]
        .filter((a) => a.experiment_id === experimentId)
        .map(clone);
    },

    async recordOnboardingServed(userId, served) {
      const at = new Date(now()).toISOString();
      // Only the LATEST row absorbs a repeat, as in Postgres.
      const latest = onboardingServedRows.filter((r) => r.userId === userId)
        .reduce<(typeof onboardingServedRows)[number] | undefined>((m, r) => (!m || r.servedAt >= m.servedAt ? r : m), undefined);
      if (latest && sameServing(latest, served)) latest.lastServedAt = at;
      else onboardingServedRows.push({
        contentVersion: served.contentVersion, lang: served.lang, surface: served.surface,
        screens: clone(served.screens), userId, servedAt: at, lastServedAt: at,
        experimentId: served.experiment?.id ?? null, arm: served.experiment?.arm ?? null,
      });
    },

    async onboardingServed(userId) {
      return onboardingServedRows.filter((r) => r.userId === userId)
        .sort((a, b) => Date.parse(a.servedAt) - Date.parse(b.servedAt))
        .map(({ userId: _u, ...r }) => clone(r));
    },

    async onboardingExperimentFunnel(experimentId, range, staffIds = []) {
      const lo = range.from?.getTime() ?? -Infinity;
      const hi = range.to?.getTime() ?? Infinity;
      const events = [...onboardingEvents.values()];
      const experiment = onboardingExperiments.get(experimentId);
      const out = new Map<number, OnboardingExperimentFunnelRow>();
      for (const a of onboardingAssignments.values()) {
        if (a.experiment_id !== experimentId || staffSet.has(a.user_id) || staffIds.includes(a.user_id) || tester(a.user_id)) continue;
        // `range` narrows inside the experiment's own window, never widens it (#2776): an
        // assignment outside it is out, and so are that account's events outside it.
        const assignedAt = Date.parse(a.assigned_at);
        if (assignedAt < lo || assignedAt > hi) continue;
        const blank = () => ({ sessions: 0, completed: 0, completed_users: 0, fell_back: 0 });
        const row = out.get(a.variant_id)
          ?? { variant_id: a.variant_id, assigned: 0, sessions: 0, completed: 0, completed_users: 0, fell_back: 0, paid: 0, by_surface: { app: blank(), web: blank() } };
        row.assigned += 1;
        const grant = funnelGrant(a.user_id)?.firstGrantAt ?? null;
        if (grant !== null && Date.parse(grant) >= assignedAt) row.paid += 1;
        const bySurface = { app: new Map<string, { completed: boolean; fell: boolean }>(), web: new Map<string, { completed: boolean; fell: boolean }>() };
        // One session's verdicts: a run is completed if ANY of its events completes, and fell
        // back if ANY event names a revision other than the assigned one. The window is the
        // experiment's: events before the assignment — or after a stop — are the user's history,
        // not this arm's result.
        const runs = new Map<string, { completed: boolean; fell: boolean }>();
        for (const e of events) {
          if (e.userId !== a.user_id) continue;
          const at = Date.parse(e.at);
          if (at < assignedAt || at < lo || at > hi) continue;
          if (experiment?.stopped_at != null && at > Date.parse(experiment.stopped_at)) continue;
          const surface = e.context.surface === "web" ? "web" : "app";
          for (const m of [runs, bySurface[surface]]) {
            const r = m.get(e.sessionId) ?? { completed: false, fell: false };
            if (e.action === "complete") r.completed = true;
            if (e.contentVersion !== a.variant_id) r.fell = true;
            m.set(e.sessionId, r);
          }
        }
        const tally = (into: ExperimentSurfaceCounts, m: Map<string, { completed: boolean; fell: boolean }>) => {
          into.sessions += m.size;
          if ([...m.values()].some((r) => r.completed)) into.completed_users += 1;
          for (const r of m.values()) {
            if (r.completed) into.completed += 1;
            if (r.fell) into.fell_back += 1;
          }
        };
        tally(row, runs);
        tally(row.by_surface.app, bySurface.app);
        tally(row.by_surface.web, bySurface.web);
        out.set(a.variant_id, row);
      }
      return [...out.values()];
    },

    async onboardingExperimentPlaces(experimentId, range, staffIds = []) {
      const lo = range.from?.getTime() ?? -Infinity;
      const hi = range.to?.getTime() ?? Infinity;
      const experiment = onboardingExperiments.get(experimentId);
      // The population and window `onboardingExperimentFunnel` reads, per arm, then the one
      // aggregation the whole-host funnel uses — so a place row is counted the same way in both.
      const byArm = new Map<number, StoredEvent[]>();
      for (const a of onboardingAssignments.values()) {
        if (a.experiment_id !== experimentId || staffSet.has(a.user_id) || staffIds.includes(a.user_id) || tester(a.user_id)) continue;
        const assignedAt = Date.parse(a.assigned_at);
        if (assignedAt < lo || assignedAt > hi) continue;
        // Only runs that RENDERED this arm: a run that fell back walked another order, so its
        // rows would be read against a sequence its user never met (ieat-app#2788). Its share
        // stays visible as `fell_back` on the arm's funnel.
        const mine = [...onboardingEvents.values()].filter((e) => {
          if (e.userId !== a.user_id || e.contentVersion !== a.variant_id) return false;
          const at = Date.parse(e.at);
          if (at < assignedAt || at < lo || at > hi) return false;
          return experiment?.stopped_at == null || at <= Date.parse(experiment.stopped_at);
        });
        byArm.set(a.variant_id, [...(byArm.get(a.variant_id) ?? []), ...mine]);
      }
      return [...byArm].flatMap(([variant_id, events]) =>
        aggregateFunnel(events).rows.map((r) => ({ ...r, variant_id })));
    },

    async bumpOnboardingContentVersion(floorVersion) {
      // The counter counts the SET's versions too — seeded content at version 42 means the next
      // number off the counter is 43, not 1 (the pg column never forgets it; neither may this).
      const highest = Math.max(onboardingVersionHighwater, ...Object.values(legacyLanguageMap(onboardingContent))
        .map((c) => (c as { version?: number })?.version)
        .filter((v): v is number => typeof v === "number"));
      onboardingVersionHighwater = Math.max(floorVersion, highest + 1);
      return onboardingVersionHighwater;
    },

    async insertMeal(record) {
      if (meals.has(record.id)) return false;
      // `?? null` so a meal nobody was asked a question about reads back the same shape it does out
      // of Postgres, where an unwritten jsonb column is null and never an absent key.
      meals.set(record.id, clone({ ...record, question: record.question ?? null, photo_compression: record.photo_compression ?? null, photo_max_edge: record.photo_max_edge ?? null }));
      mealLoggedAt.set(record.id, new Date().toISOString());
      return true;
    },

    async getMeals(userId, mealIds) {
      const want = new Set(mealIds);
      return [...meals.values()].filter((m) => m.user_id === userId && want.has(m.id)).map((m) => scored(clone(m)));
    },

    async getMeal(userId, mealId) {
      const m = meals.get(mealId);
      // The scoping rule, enforced here and not merely intended: a meal belonging to someone else
      // is indistinguishable from a meal that does not exist.
      return m && m.user_id === userId ? scored(clone(m)) : null;
    },

    async deleteMeal(userId, mealId) {
      // What a person deletes in the app is gone, the copy an assistant's change left included, and
      // also when the assistant had deleted the meal first.
      for (const [u, c] of mealUndos) if (c.mealId === mealId && c.userId === userId) mealUndos.delete(u);
      const m = meals.get(mealId);
      if (!m || m.user_id !== userId) return false;
      meals.delete(mealId);
      photos.delete(mealId);
      // `on delete set null` on recognitions.meal_id — the read stays, the link goes.
      for (const r of recognitions) if (r.mealId === mealId) r.mealId = null;
      return true;
    },

    async updateMeal(userId, mealId, patch: MealPatch) {
      const out = writeMeal(userId, mealId, patch, null);
      return out === "conflict" ? null : out;
    },

    async updateMealIfVersion(userId, mealId, patch: MealPatch, version: number, undo) {
      const before = meals.get(mealId);
      if (undo !== undefined && mealUndos.has(undo.id)) throw new Error("undo ticket already used");
      const out = writeMeal(userId, mealId, patch, version);
      if (undo !== undefined && out !== null && out !== "conflict") {
        mealUndos.set(undo.id, {
          userId, connectionId: undo.connectionId, mealId, expiresAt: undo.expiresAt,
          before: clone(before!), afterVersion: version + 1, version, photos: [],
        });
      }
      return out;
    },

    async getMealVersioned(userId, mealId) {
      const m = meals.get(mealId);
      return !m || m.user_id !== userId ? null : { ...scored(clone(m)), version: versions.get(mealId) ?? 0 };
    },

    async mealsForDate(userId, date) {
      return [...meals.values()]
        .filter((m) => m.user_id === userId && m.date === date)
        .sort((a, b) => a.ts.localeCompare(b.ts))
        .map((m) => ({ ...scored(clone(m)), version: versions.get(m.id) ?? 0 }));
    },

    async mealMirrorRows(userId, from, to): Promise<MealMirrorRow[]> {
      return [...meals.values()]
        .filter((m) => m.user_id === userId && m.date >= from && m.date <= to)
        .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
        .map((m) => ({
          id: m.id,
          version: versions.get(m.id) ?? 0,
          ts: new Date(m.ts).toISOString(),
          date: m.date,
          logged_zone: m.logged_zone ?? null,
          kcal: m.kcal,
          protein_g: m.protein_g,
          carbs_g: m.carbs_g,
          fat_g: m.fat_g,
          satfat_g: m.satfat_g,
          fiber_g: m.fiber_g,
          sugar_g: m.sugar_g,
          sodium_mg: m.sodium_mg,
        }));
    },

    async mealDates(userId, mealIds) {
      // Lower-cased like the uuid column compares, and UUIDs only — Postgres's `::uuid[]` cast
      // drops nothing but would ERROR on a malformed id, so both stores filter it away instead.
      const want = new Set(mealIds.filter((id) => UUID.test(id)).map((id) => id.toLowerCase()));
      return [...meals.values()]
        .filter((m) => m.user_id === userId && want.has(m.id.toLowerCase()))
        // A uuid column normalises on write, so Postgres's id is always lower case; match that.
        .map((m) => ({ id: m.id.toLowerCase(), date: m.date }));
    },

    async mealsSince(userId, from, to, limit) {
      return [...meals.values()]
        .filter((m) => m.user_id === userId && m.date >= from && m.date <= to)
        .sort((a, b) => b.date.localeCompare(a.date) || b.ts.localeCompare(a.ts))
        .slice(0, Math.max(0, limit))
        .map((m) => scored(clone(m)));
    },

    async putPhotos(userId, mealId, input) {
      const m = meals.get(mealId);
      if (!m || m.user_id !== userId || input.length === 0) return;
      const list = photos.get(mealId) ?? [];
      for (const [i, p] of input.entries()) {
        if (list.some((q) => q.position === i)) continue;
        list.push({ userId, position: i, mime: p.mime, bytes: new Uint8Array(p.bytes) });
      }
      list.sort((a, b) => a.position - b.position);
      photos.set(mealId, list);
      meals.set(mealId, { ...m, photos: list.length });
    },
    async appendPhotos(userId, mealId, input, compression, maxEdge) {
      const m = meals.get(mealId);
      if (!m || m.user_id !== userId) return 0;
      const list = photos.get(mealId) ?? [];
      let next = list.reduce((n, q) => Math.max(n, q.position + 1), 0);
      for (const p of input) {
        list.push({ userId, position: next++, mime: p.mime, bytes: new Uint8Array(p.bytes) });
      }
      list.sort((a, b) => a.position - b.position);
      photos.set(mealId, list);
      meals.set(mealId, {
        ...m, photos: list.length,
        // The appended angles were compressed to it — the row's value is the LAST send's.
        ...(compression === undefined ? {} : { photo_compression: compression }),
        ...(maxEdge === undefined ? {} : { photo_max_edge: maxEdge }),
      });
      return list.length;
    },

    async getPhotos(userId, mealId) {
      return (photos.get(mealId) ?? [])
        .filter((p) => p.userId === userId)
        .map(({ position, mime, bytes }) => ({ position, mime, bytes: new Uint8Array(bytes) }));
    },

    async getPhoto(userId, mealId, position) {
      const p = (photos.get(mealId) ?? []).find((q) => q.userId === userId && q.position === position);
      return p ? { position: p.position, mime: p.mime, bytes: new Uint8Array(p.bytes) } : null;
    },

    async totalsSince(userId, since) {
      const byDate = new Map<string, DayTotals>();
      for (const m of meals.values()) {
        if (m.user_id !== userId || m.date < since) continue;
        const row = byDate.get(m.date) ??
          { date: m.date, kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, satfat_g: 0, guessed: false };
        row.kcal += m.kcal;
        row.protein_g += m.protein_g;
        row.carbs_g += m.carbs_g;
        row.fat_g += m.fat_g;
        row.satfat_g += m.satfat_g;
        row.guessed ||= mealIsGuessed(m);
        byDate.set(m.date, row);
      }
      return [...byDate.values()].sort((a, b) => b.date.localeCompare(a.date));
    },

    async putWeight(userId, date, kg) {
      weights.set(`${userId}\n${date}`, { userId, date, kg });
    },

    async deleteWeight(userId, date) {
      return weights.delete(`${userId}\n${date}`);
    },

    async milestoneMeals(userId) {
      return [...meals.values()]
        .filter((x) => x.user_id === userId)
        .sort((a, b) => a.ts.localeCompare(b.ts))
        .map((x) => ({ meal: clone(x), createdAt: mealLoggedAt.get(x.id) ?? x.ts }));
    },

    async getMilestones(userId) {
      return [...milestones.values()]
        .filter((r) => r.userId === userId)
        .sort((a, b) => a.earned_at.localeCompare(b.earned_at) || a.badge_id.localeCompare(b.badge_id))
        .map(({ userId: _u, ...r }) => ({ ...r }));
    },

    async earnMilestones(userId, ids, at) {
      for (const id of ids) {
        const k = `${userId}\n${id}`;
        if (!milestones.has(k)) milestones.set(k, { userId, badge_id: id, earned_at: at, seen_at: null });
      }
    },

    async seeMilestones(userId, ids, at) {
      for (const id of ids) {
        const r = milestones.get(`${userId}\n${id}`);
        if (r && r.seen_at === null) r.seen_at = at;
      }
    },

    async closedDayEvaluatedOn(userId) {
      return closedDayEvaluated.get(userId) ?? null;
    },

    async stampClosedDayEvaluated(userId, day) {
      closedDayEvaluated.set(userId, day);
    },

    async weightsSince(userId, since) {
      return [...weights.values()]
        .filter((w) => w.userId === userId && w.date >= since)
        .map(({ date, kg }) => ({ date, kg }))
        .sort((a, b) => b.date.localeCompare(a.date));
    },

    async saveMeal(userId, row) {
      const had = savedMeals.find((s) => s.userId === userId && s.source_meal_id === row.source_meal_id);
      if (had) return strip(had);
      const stored = { ...row, items: row.items.map((i) => ({ ...i })), created_at: new Date().toISOString(), userId };
      savedMeals.push(stored);
      return strip(stored);
    },

    async listSavedMeals(userId) {
      return savedMeals.filter((s) => s.userId === userId).map(strip).reverse();
    },

    async getSavedMeal(userId, id) {
      const s = savedMeals.find((m) => m.userId === userId && m.id === id);
      return s ? strip(s) : null;
    },

    async deleteSavedMeal(userId, id) {
      const i = savedMeals.findIndex((m) => m.userId === userId && m.id === id);
      if (i < 0) return false;
      savedMeals.splice(i, 1);
      return true;
    },

    async recordPortionCorrections(userId, rows) {
      // A zero before is a division by zero, not a small portion. Refused here as well as at the
      // call site, so no such row can exist to poison a median. Postgres refuses it identically.
      for (const r of rows) if (r.grams_before > 0) portionCorrections.push({ ...r, userId });
    },

    async portionPriors(userId, minCount, limit) {
      const mine: PortionCorrection[] = [];
      for (let i = portionCorrections.length - 1; i >= 0 && mine.length < PORTION_PRIOR_ROWS; i--) {
        if (portionCorrections[i]!.userId === userId) mine.push(portionCorrections[i]!);
      }
      return portionPriorsFrom(mine, minCount, limit);
    },

    async putPending(pending) {
      // Never a proposal for a meal that is already logged under its id (#2695).
      if (meals.get(pending.id)?.user_id === pending.userId) return;
      pendings.set(pending.id, clone(pending));
    },

    async getPending(userId, pendingId) {
      const p = pendings.get(pendingId);
      // A read never deletes (#2695): expiry is a filter here, `pruneExpiredPendings` the sweep.
      if (!p || p.userId !== userId || p.expiresAt <= now()) return null;
      return clone(p);
    },

    async setPendingDate(userId, pendingId, date) {
      const p = pendings.get(pendingId);
      if (!p || p.userId !== userId || p.expiresAt <= now()) return false;
      p.date = date;
      return true;
    },

    async pendingsFor(userId) {
      return [...pendings.values()]
        .filter((p) => p.userId === userId && p.expiresAt > now())
        .sort((a, b) => a.expiresAt - b.expiresAt)
        .map((p) => clone(p));
    },

    async pruneExpiredPendings() {
      let n = 0;
      for (const [id, p] of pendings) if (p.expiresAt <= now()) { pendings.delete(id); n++; }
      return n;
    },

    async dropPending(userId, pendingId) {
      const p = pendings.get(pendingId);
      return p !== undefined && p.userId === userId && p.expiresAt > now() && pendings.delete(pendingId);
    },

    async updatePending(userId, pending) {
      const p = pendings.get(pending.id);
      if (!p || p.userId !== userId || p.expiresAt <= now()) return false;
      // Analysis and expiry only — the day belongs to `setPendingDate` (#2695).
      pendings.set(pending.id, clone({ ...pending, date: p.date }));
      return true;
    },

    async landPending(userId, meal) {
      if (!(await this.dropPending(userId, meal.id))) return false;
      for (const [id, p] of pendings) if (p.userId === userId && p.heldClientId == null) pendings.delete(id);
      return await this.insertMeal(meal);
    },

    async putPairingCode(userId, codeHash, expiresAt) {
      // The account's previous code and every expired one, then the insert — the same order and
      // the same lazy sweep as the Postgres statement.
      for (const [h, c] of pairingCodes) {
        if (c.userId === userId || c.expiresAt <= now()) pairingCodes.delete(h);
      }
      pairingCodes.set(codeHash, { userId, expiresAt });
    },

    async claimPairingCode(codeHash) {
      const row = pairingCodes.get(codeHash);
      // Deleted whether or not it is spendable, exactly as the Postgres delete-returning is: an
      // expired row that survived its refusal is a row a backwards clock would make live again.
      if (row === undefined) return null;
      pairingCodes.delete(codeHash);
      return row.expiresAt > now() ? row.userId : null;
    },

    async putMcpCode(userId, codeHash, code) {
      for (const [h, c] of mcpCodes) if (c.expiresAt <= now()) mcpCodes.delete(h);
      mcpCodes.set(codeHash, { ...code, userId });
    },

    async spendMcpCode(codeHash) {
      const row = mcpCodes.get(codeHash);
      if (row === undefined) return null;
      mcpCodes.delete(codeHash);
      return row.expiresAt > now() ? row : null;
    },

    async openMcpConnection(userId, grant, tokens) {
      const id = crypto.randomUUID();
      mcpConns.set(id, { ...grant, id, userId, createdAt: now(), lastUsedAt: now() });
      putMcpTokens(id, tokens);
      return id;
    },

    async refreshMcpConnection(refreshHash, clientId, tokens, graceMs) {
      const t = mcpTokens.get(refreshHash);
      const c = t === undefined ? undefined : mcpConns.get(t.connectionId);
      if (t === undefined || c === undefined || t.kind !== "refresh" || c.clientId !== clientId || t.expiresAt <= now()) return null;
      if (t.spentAt !== null && now() - t.spentAt > graceMs) {
        dropMcpConnection(c.id);
        return null;
      }
      // A first use spends every sibling a repeat inside the grace left behind, as in Postgres.
      if (t.spentAt === null) {
        for (const o of mcpTokens.values()) if (o.connectionId === c.id && o.kind === "refresh") o.spentAt ??= now();
      }
      c.lastUsedAt = now();
      putMcpTokens(c.id, tokens);
      return { userId: c.userId, connectionId: c.id, clientId };
    },

    async mcpAccess(accessHash) {
      const t = mcpTokens.get(accessHash);
      const c = t === undefined ? undefined : mcpConns.get(t.connectionId);
      if (t === undefined || c === undefined || t.kind !== "access" || t.expiresAt <= now()) return null;
      if (now() - c.lastUsedAt >= MCP_USED_REFRESH_MS) c.lastUsedAt = now();
      return { userId: c.userId, connectionId: c.id, clientId: c.clientId };
    },

    async mcpConnections(userId) {
      const live = new Set([...mcpTokens.values()].filter((t) => t.spentAt === null && t.expiresAt > now()).map((t) => t.connectionId));
      return [...mcpConns.values()].filter((c) => c.userId === userId && live.has(c.id))
        .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1))
        .map(({ userId: _, ...c }) => ({ ...c}));
    },

    async revokeMcpConnection(userId, connectionId) {
      if (mcpConns.get(connectionId)?.userId !== userId) return false;
      dropMcpConnection(connectionId);
      return true;
    },

    async revokeMcpConnections(userId) {
      dropMcpOf(userId);
    },

    async revokeMcpToken(tokenHash, clientId) {
      const id = mcpTokens.get(tokenHash)?.connectionId;
      if (id !== undefined && mcpConns.get(id)?.clientId === clientId) dropMcpConnection(id);
    },

    async pruneMcp() {
      for (const [h, c] of mcpCodes) if (c.expiresAt <= now()) mcpCodes.delete(h);
      for (const [h, t] of mcpTokens) if (t.expiresAt <= now()) mcpTokens.delete(h);
      const held = new Set([...mcpTokens.values()].map((t) => t.connectionId));
      let removed = 0;
      for (const id of [...mcpConns.keys()]) if (!held.has(id)) { mcpConns.delete(id); removed++; }
      return removed;
    },

    async deleteMealForUndo(userId, mealId, undo) {
      const m = meals.get(mealId);
      if (!m || m.user_id !== userId) return false;
      const kept = (photos.get(mealId) ?? []).map(({ userId: _, ...p }) => p);
      const copy = clone(m);
      await this.deleteMeal(userId, mealId);
      mealUndos.set(undo.id, {
        userId, connectionId: undo.connectionId, mealId, expiresAt: undo.expiresAt,
        before: copy, afterVersion: null, version: versions.get(mealId) ?? 0, photos: kept,
      });
      return true;
    },

    async mealUndo(userId, connectionId, undoId) {
      const u = mealUndos.get(undoId);
      if (!u || u.userId !== userId || u.connectionId !== connectionId || u.expiresAt <= now()) return null;
      return { before: scored(clone(u.before)), afterVersion: u.afterVersion, expiresAt: u.expiresAt };
    },

    async restoreDeletedMeal(userId, connectionId, undoId, verdicts) {
      const u = mealUndos.get(undoId);
      if (!u || u.userId !== userId || u.connectionId !== connectionId || u.expiresAt <= now()) return null;
      if (u.afterVersion !== null || meals.has(u.mealId)) return null;
      meals.set(u.mealId, { ...clone(u.before), verdicts });
      versions.set(u.mealId, u.version + 1);
      if (u.photos.length > 0) photos.set(u.mealId, u.photos.map((p) => ({ ...p, userId })));
      mealUndos.delete(undoId);
      return scored(clone(meals.get(u.mealId)!));
    },

    async pruneMealUndo() {
      let gone = 0;
      for (const [id, u] of mealUndos) if (u.expiresAt <= now()) { mealUndos.delete(id); gone++; }
      return gone;
    },

    async putEmailCode(email, codeHash, expiresAt, limits) {
      const at = now();
      // The same single-read arithmetic as the Postgres statement: count the hour's sends, then
      // admit or refuse. Refused sends leave the live code untouched — the resend that was too
      // soon does not kill the code a person is still holding.
      for (const [id, c] of emailCodes) if (at - c.createdAt > 24 * 60 * 60 * 1000) emailCodes.delete(id);
      const sent = [...emailCodes.values()].filter((c) => c.email === email && at - c.createdAt < 60 * 60 * 1000);
      const last = sent.reduce((m, c) => Math.max(m, c.createdAt), 0);
      const day = [...emailCodes.values()].filter((c) => c.email === email);
      if (limits.perDay > 0 && day.length >= limits.perDay) {
        const first = day.reduce((m, c) => Math.min(m, c.createdAt), Number.MAX_SAFE_INTEGER);
        return Math.max(1, Math.ceil((first + 24 * 60 * 60 * 1000 - at) / 1000));
      }
      if (limits.perHour > 0 && sent.length >= limits.perHour) {
        const first = sent.reduce((m, c) => Math.min(m, c.createdAt), Number.MAX_SAFE_INTEGER);
        return Math.max(1, Math.ceil((first + 60 * 60 * 1000 - at) / 1000));
      }
      if (last > 0 && at - last < limits.resendSec * 1000) {
        return Math.max(1, Math.ceil((last + limits.resendSec * 1000 - at) / 1000));
      }
      for (const c of emailCodes.values()) {
        if (c.email === email && c.usedAt === null) c.usedAt = at;
      }
      emailCodes.set(crypto.randomUUID(), { email, codeHash, createdAt: at, expiresAt, attempts: 0, usedAt: null });
      return null;
    },

    async spendEmailCode(email, codeHash, maxAttempts) {
      const row = [...emailCodes.values()]
        .filter((c) => c.email === email && c.usedAt === null && c.expiresAt > now())
        .sort((a, b) => b.createdAt - a.createdAt)[0];
      if (row === undefined || row.attempts >= maxAttempts) return "dead";
      // The attempt is claimed BEFORE the compare, as store.pg.ts does, so a correct code costs one
      // too and `restoreEmailCode` gives back exactly that.
      row.attempts += 1;
      if (!timingSafeEqual(row.codeHash, codeHash)) {
        if (row.attempts >= maxAttempts) row.usedAt = now();
        return "wrong";
      }
      row.usedAt = now();
      return "ok";
    },

    async unsendEmailCode(email, codeHash) {
      const row = [...emailCodes.entries()]
        .find(([, c]) => c.email === email && c.codeHash === codeHash && c.usedAt === null);
      if (row === undefined) return;
      emailCodes.delete(row[0]);
      // The supersede stamped its victims with the send's own instant, as Postgres's now() does.
      for (const c of emailCodes.values()) {
        if (c.email === email && c.usedAt === row[1].createdAt && c.expiresAt > now()) c.usedAt = null;
      }
    },

    async restoreEmailCode(email, codeHash) {
      const row = [...emailCodes.values()]
        .filter((c) => c.email === email && c.codeHash === codeHash && c.usedAt !== null && c.expiresAt > now())
        .sort((a, b) => b.usedAt! - a.usedAt!)[0];
      if (row === undefined) return;
      row.usedAt = null;
      row.attempts = Math.max(0, row.attempts - 1);
    },

    async appendChat(userId, lines, opts) {
      const ts = new Date(now()).toISOString();
      for (const line of lines) pushChatLine(userId, line, ++chatSeq, ts);
      if (lines.length > 0) dropReplacedFailedLine(userId, opts?.replaceFailedLineId);
    },

    async chatBefore(userId, before, limit) {
      // seq is the order, not insertion order: a held answer is written later into positions
      // reserved before the messages that came meanwhile.
      return chat
        .filter((m) => m.userId === userId && (before === null || m.seq < before))
        .sort((a, b) => b.seq - a.seq)
        .slice(0, limit)
        .map((m) => {
          const copy = clone(m);
          const quoted = m.replyTo ? chat.find((q) => q.userId === userId && q.id === m.replyTo) : undefined;
          if (quoted !== undefined) copy.quote = { lineId: quoted.id, role: quoted.role, text: quoted.text ?? "" };
          const held = [...heldMessages.values()].find((h) => h.userId === userId && h.lineSeq === m.seq);
          if (held !== undefined) {
            copy.heldState = held.state;
            copy.heldCapturedAt = held.capturedAt;
            copy.heldFocusMealId = held.focusMealId;
            copy.heldFocusMealNote = held.focusMealNote;
          }
          return copy;
        });
    },

    async countUserChat(userId) {
      return chat.filter((m) => m.userId === userId).length;
    },

    async getLine(userId, lineId) {
      const m = chat.find((l) => l.id === lineId);
      return m && m.userId === userId ? clone(m) : null;
    },
    async photoLineFor(userId, mealId) {
      for (let i = chat.length - 1; i >= 0; i--) {
        const m = chat[i]!;
        if (m.userId === userId && m.kind === "photo" && m.mealId === mealId) return clone(m);
      }
      return null;
    },
    async carrierLineFor(userId, mealId) {
      for (let i = chat.length - 1; i >= 0; i--) {
        const m = chat[i]!;
        if (m.userId !== userId || m.role !== "user") continue;
        if ((m.kind === "photo" && m.mealId === mealId) || (m.kind === "text" && m.pendingId === mealId)) {
          return clone(m);
        }
      }
      return null;
    },
    async deleteLine(userId, lineId) {
      const i = chat.findIndex((l) => l.id === lineId && l.userId === userId);
      if (i === -1) return false;
      dropLineAt(userId, i);
      return true;
    },
    async holdMessage(userId, input: NewHeldMessage) {
      const key = heldKey(userId, input.clientId);
      const existing = heldMessages.get(key);
      if (existing !== undefined) return heldCopy(existing);
      const active = [...heldMessages.values()].filter((h) => h.userId === userId && (h.state === "held" || h.state === "released"));
      if (active.length >= input.maxActive) return "cap" as const;
      const ts = new Date(now()).toISOString();
      const lineSeq = ++chatSeq;
      pushChatLine(userId, { role: "user", kind: "text", text: input.text, clientId: input.clientId, replyTo: input.replyTo ?? null }, lineSeq, ts);
      const answerSeqs = Array.from({ length: HELD_ANSWER_SEQ_RESERVE }, () => ++chatSeq);
      const row: HeldMessage = {
        userId, clientId: input.clientId, text: input.text,
        focusMealId: input.focusMealId ?? null, focusMealNote: input.focusMealNote === true,
        capturedAt: input.capturedAt ?? null, timezone: input.timezone ?? null,
        lineSeq, answerSeqs, state: "held", createdAt: now(), releasedAt: null, settledAt: null,
      };
      heldMessages.set(key, row);
      dropReplacedFailedLine(userId, input.replacesLineId);
      return heldCopy(row);
    },

    async getHeldMessage(userId, clientId) {
      const row = heldMessages.get(heldKey(userId, clientId));
      return row === undefined ? null : heldCopy(row);
    },

    async activeHeldMessages(userId) {
      return [...heldMessages.values()]
        .filter((h) => h.userId === userId && (h.state === "held" || h.state === "released"))
        .sort((a, b) => a.lineSeq - b.lineSeq)
        .map(heldCopy);
    },

    async accessibleHeldAccounts(at) {
      const ids = new Set<string>();
      for (const h of heldMessages.values()) {
        if (h.state !== "held" && h.state !== "released") continue;
        const record = storedEntitlement(h.userId);
        const free = referralBonusEnd(bonusUntil.get(h.userId) ?? null, bankedDays.get(h.userId) ?? 0, record?.expiresAt);
        if (entitlementLive(record, at, free)) ids.add(h.userId);
      }
      return [...ids].sort();
    },

    async releaseNextHeldMessage(userId) {
      const mine = [...heldMessages.values()].filter((h) => h.userId === userId);
      if (mine.some((h) => h.state === "released")) return "busy" as const;
      const next = mine.filter((h) => h.state === "held").sort((a, b) => a.lineSeq - b.lineSeq)[0];
      if (next === undefined) return null;
      if (!HELD_MESSAGE_TRANSITIONS.held.includes("released")) return null;
      next.state = "released";
      next.releasedAt = now();
      return heldCopy(next);
    },

    async settleHeldMessage(userId, clientId, state) {
      const row = heldMessages.get(heldKey(userId, clientId));
      if (row === undefined || row.state !== "released" || !HELD_MESSAGE_TRANSITIONS.released.includes(state)) return false;
      row.state = state;
      row.settledAt = now();
      row.text = "";
      return true;
    },

    async removeHeldMessage(userId, clientId) {
      const row = heldMessages.get(heldKey(userId, clientId));
      if (row === undefined || (row.state !== "held" && row.state !== "released") || !HELD_MESSAGE_TRANSITIONS[row.state].includes("removed")) return false;
      row.state = "removed";
      row.settledAt = now();
      row.text = "";
      return true;
    },

    async writeHeldAnswer(userId, clientId, patch: HeldLinePatch, lines) {
      const row = heldMessages.get(heldKey(userId, clientId));
      if (row === undefined || row.state !== "released") return false;
      if (!HELD_MESSAGE_TRANSITIONS.released.includes("answered")) return false;
      if (lines.length > row.answerSeqs.length) throw new Error("held answer has more lines than its reserved positions");
      const own = chat.find((m) => m.userId === userId && m.seq === row.lineSeq && m.clientId === clientId);
      if (own === undefined) return false;
      own.pendingId = patch.pendingId;
      own.mealId = patch.mealId;
      own.intent = patch.intent;
      own.analysisId = patch.analysisId;
      const ts = new Date(now()).toISOString();
      lines.forEach((line, i) => pushChatLine(userId, line, row.answerSeqs[i]!, ts));
      row.state = "answered";
      row.settledAt = now();
      row.text = "";
      return true;
    },

    async deleteMealLines(userId, mealId) {
      let n = 0;
      for (let i = chat.length - 1; i >= 0; i--) {
        const m = chat[i]!;
        if (m.userId === userId && m.kind !== "photo" && m.mealId === mealId) { chat.splice(i, 1); n++; }
      }
      return n;
    },
    async deleteMealComments(userId, mealId) {
      const mine = chat.filter((m) => m.userId === userId);
      const untagged = (m: ChatMessage) => m.role === "assistant" && m.kind === "text" && m.mealId === null;
      const doomed = new Set<string>();
      mine.forEach((m, i) => {
        if (m.role === "assistant" && m.kind === "text" && m.mealId === mealId) { doomed.add(m.id); return; }
        // Legacy rows (before #1752) carry no meal id: they belong to the card they directly follow.
        if (!untagged(m)) return;
        let j = i - 1;
        while (j >= 0 && untagged(mine[j]!)) j--;
        if (j >= 0 && mine[j]!.kind === "meal" && mine[j]!.mealId === mealId) doomed.add(m.id);
      });
      for (let i = chat.length - 1; i >= 0; i--) if (doomed.has(chat[i]!.id)) chat.splice(i, 1);
      return doomed.size;
    },
    async updateLineText(userId, lineId, text) {
      const m = chat.find((l) => l.id === lineId && l.userId === userId);
      if (!m) return false;
      m.text = text;
      return true;
    },

    async countUserPhotos(userId, date) {
      return analyses.filter((a) => a.userId === userId && a.date === date && a.scope === "photo").length;
    },

    async countUserAnalyses(userId) {
      return analyses.filter((a) => a.userId === userId).length;
    },

    async getFreeAnalyses(userId) {
      return freeAnalyses.get(userId) ?? null;
    },

    async setFreeAnalyses(userId, n) {
      if (!users.has(userId)) return false;
      if (n === null) freeAnalyses.delete(userId); else freeAnalyses.set(userId, n);
      return true;
    },

    async recordAnalysis(userId, date, scope) {
      const id = String(++analysisSeq);
      analyses.push({ id, userId, date, scope, costUsd: null, unpricedCalls: 0 });
      return id;
    },

    async recordLlmCall(userId, call) {
      if (!users.has(userId)) return false;
      llmCalls.push({ id: String(++llmCallSeq), userId, ...call, createdAt: now() });
      return true;
    },

    async llmCalls(userId) {
      return llmCalls.filter((c) => c.userId === userId)
        .map(({ userId: _u, ...c }) => c);
    },

    async addCost(userId, analysisId, usd) {
      const a = analyses.find((x) => x.id === analysisId && x.userId === userId);
      if (!a) return false;
      if (usd === null) a.unpricedCalls++;
      else a.costUsd = (a.costUsd ?? 0) + usd;
      return true;
    },

    async recordTiming(userId, analysisId, timing) {
      const a = analyses.find((x) => x.id === analysisId && x.userId === userId);
      if (!a) return false;
      a.msQueue = timing.queue;
      a.msFirstItem = timing.firstItem;
      a.msTotal = timing.total;
      a.msGround = timing.ground ?? null;
      return true;
    },

    async analysisCosts(userId, analysisIds) {
      return analyses
        .filter((a) => a.userId === userId && analysisIds.includes(a.id))
        .map((a) => ({ id: a.id, costUsd: a.costUsd, unpricedCalls: a.unpricedCalls }));
    },

    async undoAnalysis(userId, analysisId) {
      const i = analyses.findIndex((a) => a.id === analysisId && a.userId === userId);
      if (i < 0) return false;
      analyses.splice(i, 1);
      // `on delete set null` in Postgres: the call happened whether or not it stayed billed.
      for (const c of llmCalls) if (c.analysisId === analysisId) c.analysisId = null;
      for (const r of recognitions) if (r.analysisId === analysisId) r.analysisId = null;
      return true;
    },

    async recordRecognition(userId, rec) {
      if (!users.has(userId)) return false;
      // A recognition belongs to a charge this account was billed, or it is not written — the same
      // scope the `where exists` clause gives the Postgres insert.
      if (!analyses.some((a) => a.id === rec.analysisId && a.userId === userId)) return false;
      // ONE ROW PER ANALYSIS: a retried job re-reads under the charge it kept, and its second
      // answer replaces the first — the newest resolved read is the one the meal was made from.
      const existing = recognitions.find((x) => x.analysisId === rec.analysisId);
      if (existing) Object.assign(existing, { ...rec, createdAt: now() });
      else recognitions.push({ id: String(++recognitionSeq), userId, ...rec, mealId: null, createdAt: now() });
      return true;
    },

    async attachRecognitionMeal(userId, analysisId, mealId) {
      const r = recognitions.find((x) => x.userId === userId && x.analysisId === analysisId);
      const m = meals.get(mealId);
      // Scoped on both ends, as the update's `exists` is in Postgres: another account's analysis
      // id or meal id links nothing.
      if (!r || !m || m.user_id !== userId) return false;
      r.mealId = mealId;
      return true;
    },

    async adminRecognitions(filter) {
      return recognitions
        .filter((r) => {
          // The meal's photo_compression: no meal means no coefficient, like the join's null.
          const comp = r.mealId === null ? null : meals.get(r.mealId)?.photo_compression ?? null;
          return (filter.from === undefined || r.createdAt >= filter.from.getTime())
            && (filter.to === undefined || r.createdAt <= filter.to.getTime())
            // A free-text match, like the `position(...) > 0` in Postgres: a piece of the served id.
            && (filter.model === undefined || (r.model ?? "").includes(filter.model))
            && (filter.compressionMin === undefined || (comp !== null && comp >= filter.compressionMin))
            && (filter.compressionMax === undefined || (comp !== null && comp <= filter.compressionMax));
        })
        .sort((a, b) => b.createdAt - a.createdAt || Number(b.id) - Number(a.id))
        .slice(0, Math.max(1, Math.min(1000, Math.floor(filter.limit ?? 200))))
        .map((r) => recognitionRow(r, meals, false));
    },

    async adminRecognition(id) {
      const r = recognitions.find((x) => x.id === id);
      return r === undefined ? null : { ...recognitionRow(r, meals, true), raw: r.raw, items: clone(r.items) } as AdminRecognition;
    },

    async claimTurn(userId, clientId) {
      const k = `${userId}\n${clientId}`;
      if (turns.has(k)) return false;
      turns.set(k, { userId, clientId, outcome: null, claimedAt: now() });
      return true;
    },

    async getTurn(userId, clientId) {
      const t = turns.get(`${userId}\n${clientId}`);
      return t ? { outcome: t.outcome === null ? null : clone(t.outcome), claimedAt: t.claimedAt } : null;
    },

    async settleTurn(userId, clientId, outcome) {
      const t = turns.get(`${userId}\n${clientId}`);
      if (t) t.outcome = clone(outcome);
    },

    async enqueueJob(userId, input) {
      const k = `${userId}\n${input.clientId}`;
      if (turns.has(k)) return false;
      turns.set(k, { userId, clientId: input.clientId, outcome: null, claimedAt: now() });
      jobs.set(k, {
        userId, clientId: input.clientId, kind: input.kind, requestVersion: input.requestVersion, request: clone(input.request),
        state: "queued", attempts: 0, step: input.step, items: [], leaseOwner: null, leaseUntil: null, mealId: null, analysisId: null,
        removedAt: null, followedUntil: null, pushedAt: null, createdAt: now(), updatedAt: now(), outcome: null,
        photos: input.photos.map((p) => ({ mime: p.mime, bytes: new Uint8Array(p.bytes) })),
        ...(input.group !== undefined ? { group: input.group } : {}),
      });
      notifyEnqueued();
      return true;
    },

    async getJob(userId, clientId) {
      const j = jobs.get(`${userId}\n${clientId}`);
      return j ? asRecord(j) : null;
    },

    async listJobs(userId, opts) {
      const bar = opts.cursor ? opts.cursor.indexOf("|") : -1;
      const [cu, cc] = bar > 0 ? [opts.cursor!.slice(0, bar), opts.cursor!.slice(bar + 1)] : [null, null];
      const after = cu === null ? Infinity : Date.parse(cu);
      const all = [...jobs.values()]
        .filter((j) => j.userId === userId
          && (opts.state === "all" || (opts.state === "active") === (j.state !== "settled"))
          && (opts.since === null || j.updatedAt > opts.since)
          && (cu === null || j.updatedAt < after || (j.updatedAt === after && j.clientId < cc!)))
        .sort((a, b) => b.updatedAt - a.updatedAt || (a.clientId < b.clientId ? 1 : -1));
      const page = all.slice(0, opts.limit).map(asRecord);
      const last = page[page.length - 1];
      return { jobs: page, cursor: all.length > opts.limit && last ? `${new Date(last.updatedAt).toISOString()}|${last.clientId}` : null };
    },

    async jobPhotos(userId, clientId) {
      return (jobs.get(`${userId}\n${clientId}`)?.photos ?? []).map((p) => ({ mime: p.mime, bytes: new Uint8Array(p.bytes) }));
    },

    async jobProgress(userId, clientId, owner, step, items) {
      const j = jobs.get(`${userId}\n${clientId}`);
      if (!j || j.leaseOwner !== owner || j.state !== "running") return false;
      j.step = step; j.items = clone(items); j.updatedAt = now();
      notifyJob(userId, clientId);
      return true;
    },

    async followJob(userId, clientId, until) {
      const j = jobs.get(`${userId}\n${clientId}`);
      if (j) j.followedUntil = until;
    },

    async removeJob(userId, clientId) {
      const j = jobs.get(`${userId}\n${clientId}`);
      if (!j || j.state === "settled") return false;
      j.removedAt = now(); j.updatedAt = now();
      notifyJob(userId, clientId);
      return true;
    },

    async settleJob(userId, clientId, owner, outcome) {
      const j = jobs.get(`${userId}\n${clientId}`);
      if (!j || j.leaseOwner !== owner || j.state !== "running") return false;
      settle(j, outcome);
      return true;
    },

    async claimPush(userId, clientId) {
      const j = jobs.get(`${userId}\n${clientId}`);
      if (!j || j.pushedAt !== null || j.removedAt !== null || (j.followedUntil !== null && j.followedUntil >= now())) return false;
      j.pushedAt = now();
      return true;
    },

    async chargeAnalysis(userId, date, scope, opts = {}) {
      const j = opts.job && jobs.get(`${userId}\n${opts.job.clientId}`);
      if (opts.job && (!j || j.leaseOwner !== opts.job.owner || j.state !== "running" || j.removedAt !== null)) return "lost";
      if (j?.analysisId !== null && j?.analysisId !== undefined
        && analyses.some((a) => a.id === j.analysisId && a.userId === userId)) {
        return { analysisId: j.analysisId, fresh: false };
      }
      if (opts.limit) {
        const max = opts.limit.over === "day" ? opts.limit.max
          : Math.max(freeAnalyses.get(userId) ?? 0, opts.limit.floor);
        const n = opts.limit.over === "day"
          ? analyses.filter((a) => a.userId === userId && a.date === date && a.scope === scope).length
          : analyses.filter((a) => a.userId === userId).length;
        if (n >= max) return "cap";
      }
      const id = String(++analysisSeq);
      analyses.push({ id, userId, date, scope, costUsd: null, unpricedCalls: 0 });
      if (j) j.analysisId = id;
      return { analysisId: id, fresh: true };
    },

    async landJobMeal(userId, clientId, owner, meal) {
      const j = jobs.get(`${userId}\n${clientId}`);
      if (!j || j.leaseOwner !== owner || j.state !== "running" || j.mealId !== null || meals.has(meal.id)) return false;
      j.mealId = meal.id; j.updatedAt = now();
      meals.set(meal.id, clone({ ...meal, question: meal.question ?? null, photo_compression: meal.photo_compression ?? null, photo_max_edge: meal.photo_max_edge ?? null }));
      const list = j.photos.map((p, position) => ({ userId, position, mime: p.mime, bytes: p.bytes }));
      j.photos = [];
      if (list.length > 0) photos.set(meal.id, list);
      meals.set(meal.id, { ...meals.get(meal.id)!, photos: list.length });
      return true;
    },

    async bindJobMeal(userId, clientId, owner, mealId) {
      const j = jobs.get(`${userId}\n${clientId}`);
      if (!j || j.leaseOwner !== owner || j.state !== "running") return false;
      j.mealId = mealId; j.updatedAt = now();
      notifyJob(userId, clientId);
      return true;
    },

    async releaseJobs(owner) {
      let n = 0;
      for (const j of jobs.values()) {
        if (j.leaseOwner !== owner || j.state !== "running") continue;
        j.state = "queued"; j.leaseOwner = null; j.leaseUntil = null; j.updatedAt = now(); n++;
      }
      if (n > 0) notifyEnqueued();
      return n;
    },

    async claimJob(owner, registry, leaseMs) {
      const j = [...jobs.values()]
        .filter((x) => {
          const r = registry.find((r) => r.kind === x.kind && x.requestVersion <= r.version);
          if (!r || !(x.state === "queued" || (x.state === "running" && x.leaseUntil! < now() && x.attempts < 2))) return false;
          return !(r.grouped && x.group !== undefined
            && [...jobs.values()].some((o) => o.state === "running" && o.kind === x.kind && o.group === x.group));
        })
        .sort((a, b) => a.createdAt - b.createdAt)[0];
      if (!j) return null;
      j.state = "running"; j.leaseOwner = owner; j.leaseUntil = now() + leaseMs; j.attempts++; j.updatedAt = now();
      return asRecord(j);
    },

    async heartbeatJobs(owner, leaseMs) {
      let n = 0;
      for (const j of jobs.values()) if (j.leaseOwner === owner && j.state === "running") { j.leaseUntil = now() + leaseMs; n++; }
      return n;
    },

    async expireJobs(createdBefore, outcome) {
      const out: { userId: string; clientId: string }[] = [];
      for (const j of jobs.values()) {
        if (j.state === "settled" || !(j.state === "queued" || j.leaseUntil! < now())) continue;
        if (!(j.createdAt < createdBefore || (j.state === "running" && j.attempts >= 2))) continue;
        settle(j, outcome);
        out.push({ userId: j.userId, clientId: j.clientId });
      }
      return out;
    },

    async forgetJobs(before) {
      let n = 0;
      for (const [k, j] of jobs) {
        if (j.state === "settled" && j.updatedAt < before) { jobs.delete(k); n++; }
        else if (j.createdAt < before) j.photos = [];
      }
      return n;
    },

    async forgetTurnOutcomes(before) {
      let n = 0;
      for (const t of turns.values()) {
        if (t.outcome !== null && t.claimedAt < before) { t.outcome = null; n++; }
      }
      return n;
    },

    async putHealthDays(userId, days, workoutDays) {
      let written = 0;
      for (const day of days) {
        const key = `${userId}\n${day.date}`;
        const previous = healthDays.get(key);
        const next = { ...clone(day), userId };
        if (previous && healthWorkoutSynced.has(key)) next.workouts = previous.workouts;
        healthDays.set(key, next);
        written++;
      }

      if (workoutDays !== undefined) {
        const affected = new Set<string>();
        for (const list of workoutDays) {
          const incoming = new Set(list.items.map((w) => w.id));
          for (const [key, row] of [...healthWorkouts]) {
            if (row.userId === userId && row.date === list.date && !incoming.has(row.id)) healthWorkouts.delete(key);
          }
          for (const item of list.items) {
            const key = `${userId}\n${item.id}`;
            const previous = healthWorkouts.get(key);
            if (previous && previous.date !== list.date) affected.add(previous.date);
            healthWorkouts.set(key, { ...clone(item), date: list.date, userId });
          }
          affected.add(list.date);
        }
        for (const date of affected) {
          const count = [...healthWorkouts.values()].filter((w) => w.userId === userId && w.date === date).length;
          const key = `${userId}\n${date}`;
          const existing = healthDays.get(key);
          if (!existing && count === 0) continue;
          healthWorkoutSynced.add(key);
          healthDays.set(key, { ...(existing ?? emptyHealthDay(date)), userId, workouts: count });
        }
      }
      return written;
    },

    async healthDaysSince(userId, since) {
      return [...healthDays.values()]
        .filter((d) => d.userId === userId && d.date >= since)
        .sort((a, b) => b.date.localeCompare(a.date))
        .map(({ userId: _u, ...day }) => clone(day as HealthDay));
    },

    async healthWorkoutsForDate(userId, date) {
      return [...healthWorkouts.values()]
        .filter((w) => w.userId === userId && w.date === date)
        .sort((a, b) => b.start.localeCompare(a.start))
        .map(({ userId: _u, ...w }) => clone(w));
    },

    async healthWorkoutsSince(userId, since) {
      return [...healthWorkouts.values()]
        .filter((w) => w.userId === userId && w.date >= since)
        .sort((a, b) => b.start.localeCompare(a.start))
        .map(({ userId: _u, ...w }) => clone(w));
    },

    async pruneHealthDaysBefore(before) {
      // Across every account, like the statement it stands in for — see the port.
      let gone = 0;
      for (const [key, day] of healthDays) {
        if (day.date < before) { healthDays.delete(key); gone++; }
      }
      for (const [key, workout] of healthWorkouts) {
        if (workout.date < before) healthWorkouts.delete(key);
      }
      for (const key of [...healthWorkoutSynced]) {
        if (key.slice(key.indexOf("\n") + 1) < before) healthWorkoutSynced.delete(key);
      }
      return gone;
    },

    async deleteUser(userId) {
      eraseUser(userId);
    },

    async pruneAbandonedAccounts(before) {
      // Collect first, erase after: `eraseUser` deletes from `createdAt` under the iteration.
      const gone: string[] = [];
      for (const [userId, at] of createdAt) {
        if (at >= before) continue;
        // Any entitlement event disqualifies, live or lapsed — the purchase history is what a
        // legacy anonymous account's next renewal would come back to.
        if (entitlements.has(userId)) continue;
        // `device` is the exception for the port's reason — it is the credential being swept.
        if (identities.some((i) => i.userId === userId && i.provider !== "device")) continue;
        if ([...meals.values()].some((m) => m.user_id === userId)) continue;
        if ([...tokens.values()].some((t) => t.userId === userId && t.lastUsedAt >= before)) continue;
        // Any funnel row at all disqualifies — #3357, the port has the argument.
        if ([...onboardingEvents.values()].some((e) => e.userId === userId)) continue;
        gone.push(userId);
      }
      for (const userId of gone) eraseUser(userId);
      return gone.length;
    },

    // One store IS the cluster: there is no second connection to contest the lock with, so this
    // process leads from the first ask. Two stores in one process are two universes, not two
    // replicas — the contract suite constructs them per case.
    async tryLeadership() {
      return true;
    },
    async releaseLeadership() {},

    async onJobNotify(handlers) {
      const l = { ...handlers };
      listeners.add(l);
      return async () => { listeners.delete(l); };
    },

    async close() {
      listeners.clear();
    },
  };

  Object.assign(store, {
    [SEED_CLOCKLESS_FREE_DAYS]: (userId: string, state: { bonusUntil: string | null; bankedDays: number }) => {
      if (!users.has(userId)) throw new Error("seedClocklessFreeDays: no such user");
      entitlements.delete(userId);
      bankedDays.set(userId, state.bankedDays);
      if (state.bonusUntil === null) bonusUntil.delete(userId);
      else bonusUntil.set(userId, state.bonusUntil);
    },
  });
  return store;
}
