// Where an account came from, and the RevenueCat event log (ieat-app#3196). Analytics only:
// nothing here decides access, and nothing here is sent to a client.

import type { RevenueCatEventRow } from "../store.ts";
import type { AdServicesAnswer } from "../adservices.ts";
import { ANALYTICS_EVENTS, type AnalyticsEventName, type AttributionStatus } from "@eait/shared";
import { setPersonAcquisition, track } from "./analytics.ts";
import { survivorOf } from "./entitlement.ts";
import type { EngineDeps } from "./deps.ts";

type SubscriptionEvent = Extract<AnalyticsEventName, `subscription_${string}`>;

/** RevenueCat types logged in `revenuecat_events` and sent nowhere: no owner, or no subscription. */
export const UNTRACKED_REVENUECAT_TYPES: readonly string[] = ["TRANSFER", "TEST", "INVOICE_ISSUANCE"];

/** RevenueCat's type as a server event, or null; `SUBSCRIPTION_PAUSED` is `subscription_paused`, not doubled. */
export function subscriptionEvent(type: string): SubscriptionEvent | null {
  const name = `subscription_${type.toLowerCase().replace(/^subscription_/, "")}`;
  return Object.hasOwn(ANALYTICS_EVENTS, name) && "server" in ANALYTICS_EVENTS[name as AnalyticsEventName]
    ? name as SubscriptionEvent : null;
}

const warnedTypes = new Set<string>();

/**
 * Log one RevenueCat delivery and, when it carries RevenueCat's acquisition attributes and names
 * one of our accounts, copy them onto it. The store keeps Apple's own AdServices answer over them.
 * A FIRST delivery naming an account is also one `subscription_<type>` analytics event; a retried
 * one is not, because the event id is already logged. An id a sign-in merged away is resolved to
 * the account that survived it first, as the entitlement is. Answers whether this was that first
 * delivery (the row was new).
 */
export async function logRevenueCatEvent(
  deps: EngineDeps, row: RevenueCatEventRow,
  lifecycle: { is_trial_conversion: boolean | null; cancel_reason: string | null } = { is_trial_conversion: null, cancel_reason: null },
): Promise<boolean> {
  if (row.userId !== null) row = { ...row, userId: await survivorOf(deps, row.userId) };
  const fresh = await deps.store.recordRevenueCatEvent(row);
  if (row.userId !== null && row.acquisition !== null) {
    const id = row.id;
    await deps.store.putAcquisition(row.userId, { ...row.acquisition, via: "revenuecat" }).catch((e: unknown) => {
      const { name, code } = (e ?? {}) as { name?: unknown; code?: unknown };
      console.warn(`[eait] revenuecat: acquisition write failed, event ${id}: ${String(name ?? "error")} ${String(code ?? "-")}`);
    });
  }
  const event = subscriptionEvent(row.type);
  if (event === null && !UNTRACKED_REVENUECAT_TYPES.includes(row.type) && !warnedTypes.has(row.type)) {
    warnedTypes.add(row.type);
    console.warn(`[eait] revenuecat: type ${row.type} maps to no analytics event`);
  }
  if (fresh && row.userId !== null && event !== null) {
    await track(deps, row.userId, event, {
      product_id: row.productId, period_type: row.periodType, presented_offering_id: row.presentedOfferingId,
      price_usd: row.price, price: row.priceInPurchasedCurrency, currency: row.currency, store: row.store, country_code: row.countryCode,
      environment: row.environment, ...lifecycle,
    }, null, row.type === "INITIAL_PURCHASE" ? row.presentedOfferingId : null);
  }
  return fresh;
}

/** Apple says an AdServices token answers for 24 h; after that the retry loop expires it. */
const ADSERVICES_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
/** The client owns the first minute (5/15/45 s); the server's first re-ask is after it. */
const FIRST_SERVER_REASK_MS = 60_000;
/** Delays after each unsuccessful server re-ask, in order; the last one repeats until expiry. */
const SERVER_REASK_BACKOFF_MS = [5 * 60_000, 15 * 60_000, 60 * 60_000, 4 * 60 * 60_000, 8 * 60 * 60_000];
/** A claimed row whose worker dies becomes due again after this lease. */
const REASK_CLAIM_MS = 2 * 60_000;
const REASK_BATCH = 10;

const writeAttribution = async (deps: EngineDeps, userId: string, a: Extract<AdServicesAnswer, { kind: "attribution" }>): Promise<void> => {
  await deps.store.putAcquisition(userId, a.attributed
    ? { source: "apple_search_ads", campaign: a.campaignId, adGroup: a.adGroupId, keyword: a.keywordId, via: "adservices" }
    : { source: "organic", campaign: null, adGroup: null, keyword: null, via: "adservices" });
  await setPersonAcquisition(deps, userId);
};

/**
 * Resolve this install's AdServices token against Apple and store the answer on the account, over
 * any RevenueCat copy. Once Apple's own answer is stored, Apple is not asked again. A `pending` or
 * `unavailable` answer keeps the token server-side for at most 24 h so the retry loop below can
 * finish what a closed app could not; it is never logged, and the terminal transition erases it.
 * `userId` is the caller's, from credentials.
 */
export async function attributeInstall(deps: EngineDeps, userId: string, token: string): Promise<AttributionStatus> {
  if ((await deps.store.acquisitionOf(userId))?.via === "adservices") return "resolved";
  if (!deps.adServices) return "unavailable";
  const a = await deps.adServices(token);
  if (a.kind === "attribution") {
    await writeAttribution(deps, userId, a);
    await deps.store.settlePendingAttributionByToken(userId, token, "resolved");
    return "resolved";
  }
  if (a.kind === "invalid") {
    await deps.store.settlePendingAttributionByToken(userId, token, "invalid");
    return "invalid";
  }
  if (a.kind === "pending" || a.kind === "unavailable") {
    const now = Date.now();
    await deps.store.putPendingAttribution(userId, token, now + FIRST_SERVER_REASK_MS, now + ADSERVICES_TOKEN_TTL_MS);
  }
  return a.kind;
}

export interface ReaskPendingAttributionsResult {
  claimed: number;
  resolved: number;
  invalid: number;
  expired: number;
  retried: number;
}

/**
 * One pass of the server-side retry loop. The leader calls it once a minute; each row is claimed
 * in the store before Apple is asked, so a failover or an overlapping tick cannot write over a
 * newer attempt. A token whose account already carries Apple's answer is cleared without a call.
 */
export async function reaskPendingAttributions(deps: EngineDeps, now = Date.now()): Promise<ReaskPendingAttributionsResult> {
  const out: ReaskPendingAttributionsResult = { claimed: 0, resolved: 0, invalid: 0, expired: 0, retried: 0 };
  if (!deps.adServices) return out;
  const rows = await deps.store.claimPendingAttributions(now, now + REASK_CLAIM_MS, REASK_BATCH);
  out.claimed = rows.length;
  for (const row of rows) {
    if (row.claimId === null) continue;
    const already = (await deps.store.acquisitionOf(row.userId))?.via === "adservices";
    if (already) {
      if (await deps.store.settlePendingAttribution(row.userId, row.id, row.claimId, "resolved")) out.resolved++;
      continue;
    }
    if (row.expiresAt <= now || row.token === null) {
      if (await deps.store.settlePendingAttribution(row.userId, row.id, row.claimId, "expired")) out.expired++;
      continue;
    }
    const a = await deps.adServices(row.token);
    if (a.kind === "attribution") {
      await writeAttribution(deps, row.userId, a);
      if (await deps.store.settlePendingAttribution(row.userId, row.id, row.claimId, "resolved")) out.resolved++;
    } else if (a.kind === "invalid") {
      if (await deps.store.settlePendingAttribution(row.userId, row.id, row.claimId, "invalid")) out.invalid++;
    } else {
      const delay = SERVER_REASK_BACKOFF_MS[Math.min(row.attempts, SERVER_REASK_BACKOFF_MS.length - 1)]!;
      const nextAttemptAt = Math.min(now + delay, row.expiresAt);
      if (await deps.store.reschedulePendingAttribution(row.userId, row.id, row.claimId, nextAttemptAt)) out.retried++;
    }
  }
  return out;
}
