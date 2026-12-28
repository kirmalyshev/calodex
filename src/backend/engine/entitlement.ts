// The paid tier: what an account is entitled to, and how a store event becomes that.
//
// ONE RULE ABOVE THE OTHERS: the paid daily photo cap is decided HERE, by `dailyPhotoCap`, and
// nowhere else. Two things need it — `checkCaps`, which refuses the request, and the profile's `limits`,
// which tells the app what to show — and two independently-written copies of one number is the
// failure this repo already documented for upload limits: the app says twelve photos left and the
// server refuses at three, and the user meets that as a refusal after they have chosen a photo.
//
// The webhook is the only way anything in here becomes true. There is no route by which a client
// can grant itself an entitlement, and there must never be one: the app's copy of its own
// subscription comes from the purchases SDK and is a rendering hint, not a credential.

import {
  DIARY_WINDOW_DAYS, KCAL_PER_KG, entitlementActive, entitlementLive, explainTargets, forgivingStreak, localDate,
  referralBonusEnd,
  trialDaysLeft, windowStart, type AdminWindowEcho, type DistributionChannel, type Entitlement,
  type Goal, type Lang,
} from "@eait/shared";
import type { Config } from "../config.ts";
import type { AdminUserRow, EntitlementPatch, StoredEntitlement } from "../store.ts";
import type { EngineDeps } from "./deps.ts";
import { switchOn } from "./switches.ts";
import { adminWindowEcho } from "./admin.ts";
import { isStoreReviewer } from "./email.ts";
import { subscriptionSource } from "@eait/shared";
import { referralRewardDays } from "./referral.ts";
import { releaseHeldMessagesAfterAccess } from "./held-release.ts";

/**
 * The photos-per-day allowance of an ENTITLED account, resolved in one place.
 *
 * There is no unentitled allowance to resolve: without an entitlement the account has what the
 * admin granted it or T1's arm allows it (`freeAnalysesFor`, none by default — ieat-app#2364) and
 * nothing per day.
 */
export function dailyPhotoCap(config: Config): number {
  return config.paidDailyPhotoCap;
}

/**
 * The floor under an unentitled account's admin grant: the larger of the instance's configured
 * `EAIT__BACKEND__FREE_ANALYSES` (#3942) and T1's `own-meal` arm (ieat-app#3165), never summed.
 * Passed to `store.chargeAnalysis` as its lifetime `floor` so the guarded write enforces the exact
 * same rule under lock that `freeAnalysesFor` reports.
 */
export async function freeAnalysesFloor(deps: EngineDeps, userId: string): Promise<number> {
  return Math.max(deps.config.freeAnalyses, await firstVerdictAllowance(deps, userId));
}

/**
 * The analyses THIS account may run before an entitlement is required — the largest of:
 *   1. an admin grant on the account (`getFreeAnalyses`),
 *   2. T1's `own-meal` arm (`firstVerdictAllowance`, 1),
 *   3. the instance config `EAIT__BACKEND__FREE_ANALYSES` (#3942, default 0).
 * Larger of the three, never summed. `checkCaps` refuses with it, `limitsOf` reports the remainder,
 * and `chargeLimit` enforces `freeAnalysesFloor` as its `floor`.
 */
export async function freeAnalysesFor(deps: EngineDeps, userId: string): Promise<number> {
  const [granted, floor] = await Promise.all([deps.store.getFreeAnalyses(userId), freeAnalysesFloor(deps, userId)]);
  return Math.max(granted ?? 0, floor);
}

/**
 * Remaining free analyses for an unentitled account (`max(0, effective - spent)`), 0 when the
 * paywall is off or once spent (#3942). Computed from the same `freeAnalysesFor` and
 * `countUserAnalyses` that `userCap` and `unpaidRefused` read.
 */
export async function freeAnalysesRemaining(deps: EngineDeps, userId: string): Promise<number> {
  if (!deps.config.paywall) return 0;
  const [effective, spent] = await Promise.all([freeAnalysesFor(deps, userId), deps.store.countUserAnalyses(userId)]);
  return Math.max(0, effective - spent);
}

/**
 * The analyses T1 allows this account (ieat-app#3165): ONE when any arm it HOLDS is `own-meal`,
 * none otherwise. Held = its stored assignment in a running experiment whose arms carry one, in
 * whichever language the client asked for it — `GET /v1/onboarding` assigns by `?lang=` before the
 * profile's, so an account can hold arms in two languages and the profile's is not the key. Never
 * recomputed, and read here rather than through `assignVariant`, which may WRITE one: a cap check
 * must never enrol anybody. An arm held by an account that later asks from a client that cannot
 * render it (`servedRaw` serves that client the live flow) still counts: assignment needs a
 * capable client, so that takes a second device or a downgrade. A stopped experiment, or the
 * experiments switch off, grants nothing more. The experiment and assignment reads throw on a store
 * failure, like `getFreeAnalyses`; the switch is read through `switchOn`, whose rule is
 * that a switch never fails a meal, so a failed switch read is logged and means no arm.
 */
export async function firstVerdictAllowance(deps: EngineDeps, userId: string): Promise<number> {
  if (!(await switchOn(deps, "onboarding.experiments"))) return 0;
  // ponytail: lists every experiment per cap check — a handful of rows; a store method keyed on
  // the user's assignments when the table grows.
  const armed = (await deps.store.listOnboardingExperiments())
    .filter((e) => e.status === "running" && e.variants.some((v) => v.firstVerdict === "own-meal"));
  for (const experiment of armed) {
    const row = await deps.store.onboardingAssignment(userId, experiment.id);
    if (row && experiment.variants.find((v) => v.content.version === row.variant_id)?.firstVerdict === "own-meal") return 1;
  }
  return 0;
}

/** One account's sample, as the admin sees it. */
export interface UserCap {
  /** The analyses the admin granted this account, or null when none was. */
  freeAnalyses: number | null;
  effective: number;
  spent: number;
}

/** Null when there is no such account. */
export async function userCap(deps: EngineDeps, userId: string): Promise<UserCap | null> {
  if (!(await deps.store.getProfile(userId))) return null;
  const [own, effective, spent] = await Promise.all([
    deps.store.getFreeAnalyses(userId), freeAnalysesFor(deps, userId), deps.store.countUserAnalyses(userId),
  ]);
  return { freeAnalyses: own, effective, spent };
}

/** Null when there is no such account. `n` null takes the grant away. */
export async function setUserCap(deps: EngineDeps, userId: string, n: number | null): Promise<UserCap | null> {
  return (await deps.store.setFreeAnalyses(userId, n)) ? userCap(deps, userId) : null;
}

/**
 * One row of the admin's account list (#374) — the store's row with the two questions answered
 * that only this layer may answer.
 *
 * `entitled` is `entitlementLive` and nothing else, for the reason at the top of this file: the
 * panel must not be a second opinion about what "paid" means, or it will eventually disagree with
 * the refusal. `effective` is the admin's grant (`own ?? 0`); one account's `userCap` adds T1's
 * arm (ieat-app#3165), which a list of every account does not read per row.
 */
export interface AdminUser extends AdminUserRow {
  entitled: boolean;
  effective: number;
}

export interface AdminUsers {
  users: AdminUser[];
  nextCursor: string | null;
  /** The window this was read over (ieat-app#2776) — empty instants when it was not ranged. */
  range: AdminWindowEcho;
}

/**
 * The accounts, newest first. READ-ONLY, and the one place the store's unscoped read is called.
 *
 * `today` comes from the instance's own timezone rather than from the caller: an admin in another
 * country asking "how many analyses today" means this server's day, which is the day the cap is
 * counted against.
 */
export async function adminUsers(
  deps: EngineDeps,
  query: { q?: string; limit: number; cursor?: string; from?: Date | null; to?: Date | null; days?: number; channel?: DistributionChannel | "unknown" },
): Promise<AdminUsers> {
  const page = await deps.store.adminListUsers({
    ...query, today: localDate(deps.config.timezone),
  });
  const now = Date.now();
  return {
    users: page.rows.map((row) => ({
      ...row,
      entitled: entitlementLive(row.entitlement, now, referralBonusOf(row.entitlement, row.bonusUntil, row.bankedDays, now).end),
      effective: Math.max(row.freeAnalyses ?? 0, deps.config.freeAnalyses),
    })),
    nextCursor: page.nextCursor,
    range: adminWindowEcho(query),
  };
}

/**
 * One account's summary for the admin's detail pane. `targets` is `explainTargets` — the very call
 * `profileView` makes — and `paceKgPerWeek` is the pace the target actually carries (signed, after
 * both guards), read off `basis.appliedDeltaKcal`. `streakDays` is `forgivingStreak` over the same
 * window and floor `engine/diary.ts` uses, so it is the streak Home shows. Null when there is no such account.
 */
export interface AdminUserSummary extends AdminUserRow {
  lang: Lang;
  /** The IANA zone the phone last reported, or null while the app has never sent one. */
  timezone: string | null;
  targets: { kcal: number; goal: Goal; paceKgPerWeek: number } | null;
  entitled: boolean;
  streakDays: number;
}

export async function adminUserSummary(deps: EngineDeps, userId: string): Promise<AdminUserSummary | null> {
  // An exact id through the list's own index seek: the prefix match on a whole id is that one row.
  const row = (await deps.store.adminListUsers({
    q: userId, limit: 1, today: localDate(deps.config.timezone),
  })).rows.find((r) => r.userId === userId);
  const profile = row && await deps.store.getProfile(userId);
  if (!row || !profile) return null;
  const today = localDate(deps.config.timezone);
  const [timezone, totals] = await Promise.all([
    deps.store.timezoneOf(userId), deps.store.totalsSince(userId, windowStart(today, DIARY_WINDOW_DAYS)),
  ]);
  const { targets, basis } = explainTargets(profile);
  return {
    ...row,
    lang: profile.lang,
    timezone,
    targets: row.onboardedAt === null ? null : {
      kcal: targets.kcal,
      goal: profile.goal ?? "maintain",
      paceKgPerWeek: Math.round((basis.appliedDeltaKcal * 7 / KCAL_PER_KG) * 100) / 100,
    },
    entitled: entitlementLive(row.entitlement, Date.now(), referralBonusOf(row.entitlement, row.bonusUntil, row.bankedDays, Date.now()).end),
    streakDays: forgivingStreak(new Map(totals.filter((r) => r.date <= today).map((r) => [r.date, r.kcal])), today, basis.floorKcal).streak,
  };
}

/**
 * THE referral bonus of one account (#899), and the one place it is composed: the effective end
 * every reader of "paid" hands `entitlementLive` (`referralBonusEnd` over the dated week, the bank
 * and the subscription's end), and the bank as the Profile shows it — the days waiting behind a
 * live subscription, 0 when none is live (they are already running then) or for a lifetime holder.
 * Pure over what was read, so the admin's rows, which carry all three, call it too.
 */
export function referralBonusOf(
  stored: StoredEntitlement | null, bonusUntil: string | null, bankedDays: number, now: number,
): { end: string | null; bankedShown: number } {
  const paying = stored !== null && stored.lifetimeProductId === null && entitlementActive(stored.expiresAt, now);
  return { end: referralBonusEnd(bonusUntil, bankedDays, stored?.expiresAt), bankedShown: paying ? bankedDays : 0 };
}

/** `referralBonusOf` for one account, read from the store, with the record it was read against. */
export async function readReferralBonus(deps: EngineDeps, userId: string, now = Date.now()) {
  const [stored, dated, banked] = await Promise.all([
    deps.store.getEntitlement(userId), deps.store.bonusUntil(userId), deps.store.bankedDays(userId),
  ]);
  return { stored, ...referralBonusOf(stored, dated, banked, now) };
}

async function isStoreReviewAccount(deps: EngineDeps, userId: string): Promise<boolean> {
  if (!isStoreReviewer(deps.config, deps.config.storeReviewEmail)) return false;
  return (await deps.store.identitySubject(userId, "email")) === deps.config.storeReviewEmail;
}

/** This account's paid tier, in the shape the profile response carries. */
export async function entitlementFor(deps: EngineDeps, userId: string): Promise<Entitlement> {
  const now = Date.now();
  const { stored, end: bonusUntil } = await readReferralBonus(deps, userId, now);
  // THE DATE IS ONLY SENT WHEN IT IS THE GRANT KEEPING THEM IN. `expiresAt` is the subscription's
  // end and is never cleared, so a lifetime holder whose monthly lapsed still has a past date on
  // the record — and reporting it raw made the settings screen say "Active until 3 January" beside
  // a "Manage subscription" button opening a Customer Center with no subscription in it. The three
  // states `Entitlement` documents are the three the app is allowed to see.
  // The store-review account (eait#713) is comped here, the one place the tier is decided, so the
  // caps and the profile both see it. Asked only when nothing paid is live, and only when it is on.
  const active = entitlementLive(stored, now, bonusUntil) || await isStoreReviewAccount(deps, userId);
  const entitlement = {
    active,
    expiresAt: entitlementActive(stored?.expiresAt, now) ? stored?.expiresAt ?? null : null,
    // The trial is a property of the SUBSCRIPTION period, so it is only claimed while that period
    // is live — and never for a lifetime holder, whose reminders would announce a charge that will
    // not happen.
    trial: stored?.trial === true && stored?.lifetimeProductId === null &&
      entitlementActive(stored?.expiresAt, now),
    // Bought once and nothing live now: the app asks to RESUBSCRIBE. The record's existence is what
    // means "has bought something" (`entitlement_event_at`), so this is exact rather than a guess.
    lapsed: !!stored && !active,
  };
  return {
    ...entitlement,
    // The trial's "day n" is `len − daysLeft`, `len` read where the truth lives (the store's intro
    // period on the phone, the plan's `trialDays` on the web) — the server sends the days LEFT off the
    // same expiry the ends-tomorrow reminder counts from, so the row and the reminder agree.
    trialDaysLeft: trialDaysLeft(entitlement, deps.config.timezone, now),
    // The subscription's product id, while a subscription grant is live — the ends-tomorrow card
    // names ITS renewal price off the store catalog, and a lifetime id here would be a lie about
    // what renews.
    productId: entitlementActive(stored?.expiresAt, now) ? stored?.productId ?? null : null,
    source: entitlementActive(stored?.expiresAt, now) ? subscriptionSource(stored?.store) : null,
    // The referral week (#899), by the same rule as `expiresAt`: only while it is the grant keeping
    // them in. Beside a live subscription or a lifetime it would describe a grant not in force.
    // `lapsed` above stays "bought something": a friend whose free week ended never paid.
    bonusUntil: active && !entitlementLive(stored, now, null) ? bonusUntil : null,
  };
}

/**
 * Whether an AI assistant may work with this account (#1180): SUBSCRIBERS ONLY, reading included.
 * "Subscriber" is the app's own word for it (`entitlementFor`), so a trial and an earned week count,
 * and analyses an admin granted do not. A server that sells nothing (`config.paywall` off) asks nobody.
 * Asked on every call, so access ends and comes back with the subscription and nothing is reconnected.
 */
export async function assistantsAllowed(deps: EngineDeps, userId: string): Promise<boolean> {
  return !deps.config.paywall || (await entitlementFor(deps, userId)).active;
}

/**
 * Whether a PURCHASE keeps this account in the paid tier right now (#1375): a live store
 * subscription — the trial included — or the lifetime unlock, answered from the stored record by
 * `userId` and nothing else. This is the answer the per-address analysis limit asks, read per
 * request so a lapse takes effect on the next one.
 *
 * `entitlementFor(...).active` is NOT this answer and must never be asked here. `entitlementLive`
 * counts a third grant beside the record — `bonus_until`, days GIVEN rather than bought (the
 * referral week, a promo or sponsor code, days banked behind a lapsed subscription) — and the
 * store-review comp lives in `entitlementFor` alone. Either being active must not exempt an
 * account: a minted account holding a gifted week would walk around the limit, and the limit is
 * what makes minting worthless.
 */
export async function purchasedLive(deps: EngineDeps, userId: string): Promise<boolean> {
  return entitlementLive(await deps.store.getEntitlement(userId), Date.now(), null);
}

/**
 * The fields this server reads out of a RevenueCat webhook delivery.
 *
 * A SUBSET, deliberately. The payload carries price, currency, country, store, offer codes and the
 * rest of a purchase, and none of it is asked for: what is not extracted cannot be stored, and a
 * table holding what somebody paid and where they live is a table with a different legal weight
 * from one holding an expiry date.
 */
export interface RevenueCatEvent {
  /** OUR user id. The app calls `Purchases.logIn(userId)`, so this is the account it names. */
  appUserId: string;
  /**
   * RevenueCat's event type, verbatim, or "" when the delivery omitted it.
   *
   * Read for exactly one reason: an event with NO EXPIRY can be a lifetime purchase (grant it
   * forever) or a billing issue (change nothing), and the expiry alone cannot tell those apart.
   * Never matched exhaustively — RevenueCat adds types, and an unknown one must fall through to
   * "change nothing" rather than to an exception.
   */
  type: string;
  /** Every entitlement this event touches. Only the configured one grants the tier. */
  entitlementIds: string[];
  /** When the entitlement lapses, in epoch ms. Null on an event that grants nothing. */
  expirationAtMs: number | null;
  productId: string;
  /**
   * From `period_type`: this period is a free trial rather than a paid one.
   *
   * Extracted, where the rest of the payload deliberately is not, because it is the only signal
   * that separates a trial ending from a subscription renewing — and the two trial reminders are
   * addressed at one of those and would be a lie about the other.
   */
  trial: boolean;
  /** RevenueCat's `store`: where the purchase was made and so where it is cancelled. */
  store?: string | null;
  /** When the STORE generated the event. The ordering key — see `Store.putEntitlement`. */
  eventTimestampMs: number;
  /** From `environment`: an App Store sandbox or Test Store purchase, not a real one. */
  sandbox: boolean;
  /**
   * The store's `transaction_id`, or "" when the delivery has none. Read for the referral reward
   * alone (#899): the grant records the transaction that earned it, so only that transaction's
   * refund can take it back.
   */
  transactionId: string;
  /**
   * The store's `original_transaction_id`: the subscription itself, stable across its renewals and
   * across every account it is restored to — so one Apple subscription earns a referral at most
   * once, whichever account it lands on (#899). "" when the delivery has none.
   */
  originalTransactionId: string;
  /**
   * `purchased_at_ms`: when the paid period this event describes BEGAN, or null when absent. The
   * referral's guards compare a period's start with the moment the code applied and order periods
   * by it — the event's own stamp is when RevenueCat said so, which can be much later.
   */
  purchasedAtMs: number | null;
  /**
   * A CANCELLATION whose `cancel_reason` is CUSTOMER_SUPPORT — a refund. RevenueCat sends it only
   * when the LATEST period is refunded; a refund of an earlier one is never delivered, so a reward
   * whose period was not the latest when refunded cannot be taken back (the accepted ceiling).
   */
  refund: boolean;
}

export type ApplyOutcome =
  /** Written. */
  | { applied: true }
  /** Read and deliberately ignored; `reason` is for the log, never for the caller's status code. */
  | { applied: false; reason: "other-entitlement" | "no-expiry" | "not-applied" | "sandbox" };

/**
 * The one-time purchase. A non-consumable has no period, so this is the event that arrives with
 * `expiration_at_ms: null` and MEANS something — everything else with a null expiry does not.
 */
const PERPETUAL_GRANT = "NON_RENEWING_PURCHASE";

/**
 * Events that END a purchase. A refund of a one-time purchase arrives as `CANCELLATION`, and
 * without this the lifetime unlock would be the one thing in this system nothing could take back:
 * refunded at Apple, still paid here, forever.
 */
const REVOCATIONS = new Set(["CANCELLATION", "EXPIRATION"]);

/**
 * Fold one webhook delivery into this account's entitlement.
 *
 * Every refusal below is a 200 to RevenueCat, not an error. A webhook that answers with a failure
 * gets retried, and retrying an event that was correctly ignored just means being told the same
 * irrelevant thing all day. The only 4xx this flow has is a bad credential, and that is decided
 * before anything here runs.
 *
 * `parseRevenueCatEvent` has already checked the shape. What is left here is meaning.
 */
export async function applyRevenueCatEvent(
  deps: EngineDeps,
  event: RevenueCatEvent,
): Promise<ApplyOutcome> {
  // An event about some other entitlement is not an event about the paid tier. A project can carry
  // a lifetime unlock or an internal comp alongside it, and treating "any entitlement at all" as
  // this one would sell the tier to whoever holds any of them.
  if (!event.entitlementIds.includes(deps.config.revenueCatEntitlementId)) {
    return { applied: false, reason: "other-entitlement" };
  }

  // A simulated purchase grants nothing real. The deployed host opts in only while purchases are
  // exercised from development and TestFlight builds (`eait_revenuecat_accept_sandbox`), and must
  // opt out the day the listing goes live.
  if (event.sandbox && !deps.config.revenueCatAcceptSandbox) return { applied: false, reason: "sandbox" };

  const patch = patchFor(event);
  if (patch === IGNORE) return { applied: false, reason: "no-expiry" };

  // `not-applied` covers BOTH of the store's refusals — an id we never issued, and an event older
  // than the one already applied — and does not pretend to tell them apart: the write is one
  // statement whose WHERE clause carries both conditions, and splitting the reason would mean a
  // second query asking a question nothing acts on. Both are ordinary, and both answer 200.
  const eventAt = new Date(event.eventTimestampMs).toISOString();
  const write = (userId: string) =>
    deps.store.putEntitlement(userId, { ...patch, productId: event.productId, eventAt, sandbox: event.sandbox, store: event.store ?? null });
  // A SIGN-IN MAY HAVE MERGED THIS ACCOUNT AWAY (#2694). RevenueCat keeps the anonymous id it was
  // configured with, so every later delivery names a deleted row. Resolved only after the write
  // missed, so a merge that commits while this delivery waits on the row's lock lands here too.
  let userId = event.appUserId;
  let written = await write(userId);
  if (!written) {
    const survivor = await survivorOf(deps, userId);
    if (survivor !== userId) {
      userId = survivor;
      written = await write(userId);
    }
  }
  const referrer = await referralReward(deps, { ...event, appUserId: userId }, eventAt);
  await releaseHeldMessagesAfterAccess(deps, userId, ...(referrer === null ? [] : [referrer]));
  return written ? { applied: true } : { applied: false, reason: "not-applied" };
}

/**
 * The account `userId` lives on now: itself, or the survivor a sign-in merged it into (#3201).
 * Logged as the id pair only, never the payload.
 */
export async function survivorOf(deps: Pick<EngineDeps, "store">, userId: string): Promise<string> {
  const survivor = await deps.store.mergedInto(userId);
  if (survivor === null) return userId;
  console.log(`[eait] revenuecat: ${userId} was merged into ${survivor}, delivery resolved to it`);
  return survivor;
}

/** A TRANSFER (#687): RevenueCat moved one app user id's purchases onto another. Our ids only. */
export interface RevenueCatTransfer {
  from: string[];
  to: string[];
  eventTimestampMs: number;
  sandbox: boolean;
}

/**
 * Move the grant this server recorded for the source onto the destination. The payload names no
 * product and no expiry, but the app configures the SDK with OUR id before any purchase, so the
 * purchase being moved arrived as an ordinary event and is already on the source's record.
 *
 * KNOWN CEILING: a TRANSFER delivered before the purchase it moves finds nothing to move, and a
 * purchase this server never recorded (another store account) is not here at all. And a refund or
 * CANCELLATION generated before the transfer but delivered after it names the source, which the
 * transfer fenced, so the destination keeps a refunded grant. All three need RevenueCat's REST API
 * (#687, option A).
 */
export async function applyRevenueCatTransfer(deps: EngineDeps, t: RevenueCatTransfer): Promise<ApplyOutcome> {
  if (t.sandbox && !deps.config.revenueCatAcceptSandbox) return { applied: false, reason: "sandbox" };
  const named = t.to[0];
  if (named === undefined) return { applied: false, reason: "not-applied" };
  // A device still configured with the anonymous id restores to an account a sign-in merged away
  // (#3201): resolve the DESTINATION. Never the source: `moveEntitlement` moves a record whole, and
  // the survivor's record also holds purchases of its own that the anonymous receipt never had.
  const into = await survivorOf(deps, named);
  const eventAt = new Date(t.eventTimestampMs).toISOString();
  let moved = false;
  for (const from of t.from) moved = (await deps.store.moveEntitlement(from, into, eventAt)) || moved;
  await releaseHeldMessagesAfterAccess(deps, into);
  return moved ? { applied: true } : { applied: false, reason: "not-applied" };
}

/** The deliveries that mean money changed hands for a subscription period. */
const PAYMENTS = new Set(["INITIAL_PURCHASE", "RENEWAL"]);

/**
 * The referrer's reward (#899), at the friend's first PAID period: a purchase or renewal of the
 * configured entitlement, with a period, not a trial, not sandbox — a simulated purchase may
 * be accepted to exercise the tier, but it earns nobody anything. The store makes it once per
 * friend, ever, so a renewal, a redelivery or a second plan grants nothing more.
 *
 * AND TAKES IT BACK on a refund of the very transaction that earned it — the store matches the
 * transaction id inside its own write, so a later renewal's refund, or a cancellation that only
 * stops the renewal, revokes nothing. A revoked grant stays, so that friend never earns it again.
 *
 * NOT GATED ON THE ENTITLEMENT WRITE. A paid period delivered after a newer event is refused there
 * as stale and is still a payment; and a delivery whose grant failed is retried by RevenueCat,
 * which only helps if the retry — refused as already applied — still reaches this.
 */
async function referralReward(deps: EngineDeps, event: RevenueCatEvent, eventAt: string): Promise<string | null> {
  const periodStart = event.purchasedAtMs === null ? eventAt : new Date(event.purchasedAtMs).toISOString();
  // Gated as the grant is: a simulated purchase earns nobody anything, and a simulated refund takes
  // nothing back — or a Test Store refund could void a real friend.
  if (event.sandbox) return null;
  if (event.refund) {
    await deps.store.revokeReferralWeek(event.appUserId, event.transactionId);
    return null;
  }
  if (!PAYMENTS.has(event.type) || event.expirationAtMs === null || event.trial) return null;
  await deps.store.grantReferralWeek(
    event.appUserId, periodStart, referralRewardDays(deps.config, event.productId), event.transactionId,
    event.originalTransactionId,
  );
  // Read the beneficiary whether this delivery wrote the reward or only repeated it. The repeat is
  // exactly what recovers a release the first delivery's committed grant never woke.
  return deps.store.referrerOf(event.appUserId);
}

/** This delivery changes neither grant. */
const IGNORE = Symbol("ignore");

/**
 * Which of the two grants this delivery speaks for, or IGNORE.
 *
 * READS NOTHING. Every condition that depends on what is already stored is a condition ON THE
 * WRITE, enforced inside the store's single statement. An earlier version read the current record
 * and decided here, which was wrong in a way that only ever showed up as money: two deliveries for
 * one account can be in flight at once, nothing wraps the read and the write in a transaction, and
 * the webhook answers 200 either way, so a decision made from a stale read is dropped permanently
 * rather than retried.
 *
 * The two grants are separate and each delivery touches exactly one:
 *
 *   an expiry in the payload   the SUBSCRIPTION's new end. Every subscription event, i.e. nearly
 *                              all of them. Says nothing about a lifetime unlock and leaves it be.
 *   NON_RENEWING_PURCHASE      the lifetime unlock, which has no period to report. Leaves any
 *                              subscription's end date exactly where it was.
 *   CANCELLATION/EXPIRATION    the unlock's refund, cleared only if the stored unlock came from
 *     with no expiry           this same product. On a running subscription that same event means
 *                              "will not renew", and the month already paid for is still owed.
 *   anything else with none    a transfer, a billing issue, a product change. Changes nothing.
 *
 * KNOWN AND ACCEPTED: a refund delivered BEFORE the purchase it refunds is dropped, because there
 * is no unlock recorded for it to clear. The alternative would be worse than it looks — a write
 * with nothing to anchor it still stamps the ordering key, so the purchase that followed would be
 * refused as the older event, permanently, and a paying customer would be locked out of the account
 * they had just bought.
 */
function patchFor(event: RevenueCatEvent): Pick<EntitlementPatch, "expiresAt" | "lifetimeProductId" | "trial"> | typeof IGNORE {
  if (event.expirationAtMs !== null) {
    // The period's flag travels WITH the period it describes: a RENEWAL reports NORMAL and clears a
    // trial that converted, a first purchase reports TRIAL and sets one — the ends-tomorrow
    // reminder keys off it (#1591), and leaving it at the parse would mean it never arrives.
    return { expiresAt: new Date(event.expirationAtMs).toISOString(), trial: event.trial };
  }
  // A perpetual grant that cannot name what was bought is not one. Its product id is what the
  // refund must later match, so storing "" would create an unlock that any product-less event could
  // clear — and one that nothing in a support conversation could identify.
  if (event.type === PERPETUAL_GRANT) {
    return event.productId === "" ? IGNORE : { lifetimeProductId: event.productId };
  }
  if (!REVOCATIONS.has(event.type)) return IGNORE;
  return { lifetimeProductId: null };
}
