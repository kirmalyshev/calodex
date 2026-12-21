// The RevenueCat webhook. The ONLY way an account becomes paid.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// FOUR RULES, ALL OF THEM SECURITY
//
//  1. OFF BY DEFAULT. No `EAIT__BACKEND__REVENUECAT_WEBHOOK_TOKEN` and this path answers 404 — not
//     403, because "there is a purchase webhook here" is information. Same shape as /admin.
//  2. ITS OWN CREDENTIAL, checked BEFORE the body is read. A user's bearer token is worthless
//     here and this token is worthless on the user API. What is behind it is the ability to write
//     "has paid" onto any account whose id you can name, and account ids are given to clients.
//  3. CONSTANT-TIME COMPARISON, for the same reason the admin token gets one.
//  4. NO USER ID FROM A REQUEST — except this one, which is the whole point of the route and is
//     therefore the one place it must be argued for. See `parseRevenueCatEvent`.
//
// It answers 200 to everything it is willing to read, including events it deliberately ignores. A
// non-2xx makes RevenueCat retry, and retrying an event that was correctly ignored means being
// told the same irrelevant thing all day.
// ─────────────────────────────────────────────────────────────────────────────────────────────

import {
  applyRevenueCatEvent, applyRevenueCatTransfer, logRevenueCatEvent, type EngineDeps, type RevenueCatEvent, type RevenueCatTransfer,
} from "../engine/index.ts";
import { forwardWebPurchase, WEB_BILLING_STORE } from "../engine/appsflyer-web.ts";
import type { RevenueCatEventRow } from "../store.ts";
import { timingSafeEqual } from "../auth/timingsafe.ts";

/** How long the misconfiguration warning stays quiet after a delivery matched. */
const QUIET_AFTER_MATCH_MS = 60 * 60 * 1000;

export const REVENUECAT_WEBHOOK_PATH = "/v1/revenuecat/webhook";

/**
 * The largest delivery this route will read.
 *
 * RevenueCat's payloads are a few kilobytes. The credential is checked before the body is touched,
 * so this is not the thing standing between the server and a flood — it is the bound that stops a
 * caller who HAS the credential, or a provider having a very bad day, from handing this process an
 * unbounded allocation.
 */
const MAX_BODY_BYTES = 64 * 1024;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Our account ids are `crypto.randomUUID()`. Anything else was never issued by this server. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Epoch milliseconds a `Date` can actually represent — ±100,000,000 days from the epoch.
 *
 * `Number.isFinite` is not enough. `1e20` is finite, and `new Date(1e20).toISOString()` THROWS a
 * RangeError — which from inside the handler is a 500, and a 500 is what makes RevenueCat retry.
 * So one malformed field would become a delivery redelivered forever, each time producing a stack
 * trace and never producing an entitlement.
 */
const MAX_EPOCH_MS = 8.64e15;
const epochMs = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= MAX_EPOCH_MS ? v : null;

/** The `event` object of a delivery, or null if the body is not shaped like one. */
const eventOf = (body: unknown): Record<string, unknown> | null => {
  if (typeof body !== "object" || body === null) return null;
  const event = (body as { event?: unknown }).event;
  if (typeof event !== "object" || event === null) return null;
  return event as Record<string, unknown>;
};

/** The ids in one `transferred_*` array that this server issued. Others are counted, never printed. */
function accounts(v: unknown): string {
  const all = Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  const ours = all.filter((x) => UUID.test(x));
  const other = all.length - ours.length;
  return [...ours, ...(other > 0 ? [`${other} not ours`] : [])].join(", ") || "none";
}

/**
 * A TRANSFER (#687), narrowed to our own ids, or null if this delivery is not one. It carries no
 * `app_user_id`, so it is read here rather than by `parseRevenueCatEvent`. Both arrays are plural;
 * an id RevenueCat minted (`$RCAnonymousID:…`) never names a row of ours and is dropped.
 */
export function parseRevenueCatTransfer(body: unknown): RevenueCatTransfer | null {
  const e = eventOf(body);
  if (e === null || e.type !== "TRANSFER") return null;
  const eventTimestampMs = epochMs(e.event_timestamp_ms);
  if (eventTimestampMs === null) return null;
  const ours = (v: unknown) => Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && UUID.test(x)) : [];
  return {
    from: ours(e.transferred_from), to: ours(e.transferred_to), eventTimestampMs, sandbox: e.environment === "SANDBOX",
  };
}

/**
 * A TRANSFER named for the log, or null if this delivery is not one. The accounts are what a person
 * repairing a stranded entitlement by hand needs (#682); ours are the only ids printed.
 */
export function describeTransfer(body: unknown): string | null {
  const e = eventOf(body);
  if (e === null || e.type !== "TRANSFER") return null;
  return `from ${accounts(e.transferred_from)} to ${accounts(e.transferred_to)}`;
}

/**
 * A delivery, narrowed to the six fields this server acts on, or null if it is not one.
 *
 * THE `app_user_id` QUESTION. Every other route in this API resolves a user from credentials and
 * would be broken by taking one from a body. This one takes it from the body because that is
 * literally what the message is: a third party reporting a purchase made by an account it names.
 * What makes it safe is not the shape of the id, it is the shared secret checked before this
 * function runs — and the fact that the worst a valid-but-wrong id can do is fail to match a row.
 * `putEntitlement` never creates a user.
 *
 * The id must still LOOK like one of ours. RevenueCat has ids of its own for a device that never
 * identified itself (`$RCAnonymousID:…`), and those reach a uuid column as a cast error, which is
 * a 500 and a retry, forever, for a delivery that was always going to be ignored.
 *
 * `entitlement_ids` is the current field and `entitlement_id` the deprecated singular; both are
 * still sent, depending on the event. Reading only the plural would silently drop purchases.
 */
export function parseRevenueCatEvent(body: unknown): RevenueCatEvent | null {
  const e = eventOf(body);
  if (e === null) return null;

  const appUserId = e.app_user_id;
  if (typeof appUserId !== "string" || !UUID.test(appUserId)) return null;

  // The store's own clock, and the ordering key for everything downstream. A delivery without one
  // cannot be ordered against what is already stored, so it is not a delivery this server can act
  // on at all.
  const eventTimestampMs = epochMs(e.event_timestamp_ms);
  if (eventTimestampMs === null) return null;

  // ABSENT AND NONSENSE ARE NOT THE SAME FIELD. Absent is meaningful — it is what a non-consumable
  // sends, and it is how the lifetime unlock is recognised. A value that is present but cannot be a
  // date is a provider bug, and reading it as absent would turn it into a lifetime grant, or into
  // the refund of one. Refuse the delivery instead: it answers 200 and is logged as unreadable,
  // which is the same treatment every other malformed field gets.
  if (e.expiration_at_ms !== undefined && e.expiration_at_ms !== null && epochMs(e.expiration_at_ms) === null) {
    return null;
  }

  const ids = Array.isArray(e.entitlement_ids)
    ? e.entitlement_ids.filter((x): x is string => typeof x === "string")
    : typeof e.entitlement_id === "string" ? [e.entitlement_id] : [];

  return {
    appUserId,
    // Absent is a valid parse, not a refusal: the type only ever decides what a NO-EXPIRY event
    // means, and "" falls through to changing nothing, which is the safe reading of a delivery
    // this server does not recognise.
    type: typeof e.type === "string" ? e.type : "",
    entitlementIds: ids,
    expirationAtMs: epochMs(e.expiration_at_ms),
    productId: typeof e.product_id === "string" ? e.product_id : "",
    // TRIAL is the free trial; NORMAL is a paid period, and INTRO/PROMOTIONAL are discounted paid
    // ones. Only the first is what step 15 sold and what the two reminders are addressed at.
    trial: e.period_type === "TRIAL",
    // Which store sold it: a person who paid on the web cannot cancel in the App Store (calodex_app#4899).
    store: text(e.store),
    eventTimestampMs,
    sandbox: e.environment === "SANDBOX",
    // #899, and the only two more: which store transaction this is, and whether a cancellation is
    // a REFUND (RevenueCat's CUSTOMER_SUPPORT reason — "will not renew" is UNSUBSCRIBE). The
    // referral reward is tied to the one transaction that earned it, and taken back only by its
    // refund. Not the price, not the reason text, not anything else about the purchase.
    transactionId: typeof e.transaction_id === "string" ? e.transaction_id : "",
    // The SUBSCRIPTION's id, the same on every renewal and on every account it is restored to —
    // Apple's original_transaction_id as RevenueCat passes it. One subscription earns one referral.
    originalTransactionId: typeof e.original_transaction_id === "string" ? e.original_transaction_id : "",
    refund: e.type === "CANCELLATION" && e.cancel_reason === "CUSTOMER_SUPPORT",
    // When the period began — compared with when the friend's code applied.
    purchasedAtMs: epochMs(e.purchased_at_ms),
  };
}

/** A bounded string field, or null. The log keeps short identifiers, never a free-text blob. */
const text = (v: unknown, max = 200): string | null => typeof v === "string" && v !== "" && v.length <= max ? v : null;
const num = (v: unknown): number | null => typeof v === "number" && Number.isFinite(v) ? v : null;

/** RevenueCat's `$mediaSource` as our `acq_source`: "Apple Search Ads" → "apple_search_ads". */
const sourceKey = (v: string): string => v.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

/**
 * A delivery as the event log keeps it (ieat-app#3196), or null when it carries no event id. Every
 * type is kept, including the ones the entitlement logic ignores and a TRANSFER (no owner). Of the
 * subscriber attributes, ONLY the four acquisition ones are read: the rest can carry an email.
 */
export function parseRevenueCatLog(body: unknown): RevenueCatEventRow | null {
  const e = eventOf(body);
  const id = text(e?.id);
  const at = epochMs(e?.event_timestamp_ms);
  if (e === null || id === null || at === null) return null;
  const attrs = (typeof e.subscriber_attributes === "object" && e.subscriber_attributes !== null
    ? e.subscriber_attributes : {}) as Record<string, unknown>;
  const attr = (k: string) => text((attrs[k] as { value?: unknown } | undefined)?.value);
  const media = attr("$mediaSource");
  const source = media === null ? "" : sourceKey(media);
  return {
    id,
    userId: typeof e.app_user_id === "string" && UUID.test(e.app_user_id) ? e.app_user_id : null,
    type: text(e.type) ?? "",
    productId: text(e.product_id),
    periodType: text(e.period_type),
    presentedOfferingId: text(e.presented_offering_id),
    price: num(e.price),
    currency: text(e.currency),
    priceInPurchasedCurrency: num(e.price_in_purchased_currency),
    store: text(e.store),
    countryCode: text(e.country_code),
    environment: text(e.environment),
    eventAt: new Date(at).toISOString(),
    offerCode: text(e.offer_code),
    acquisition: source === "" ? null : {
      source, campaign: attr("$campaign"), adGroup: attr("$adGroup"), keyword: attr("$keyword"),
    },
  };
}

/**
 * Handle one delivery.
 *
 * Nothing about the PURCHASE reaches a log line. The payload names what a person bought, and a log
 * aggregator is not where that belongs; what is logged is whether an entitlement changed, plus the
 * two account ids of a refused transfer, which name the accounts rather than the purchase.
 */
/**
 * Build the webhook handler.
 *
 * A FACTORY because of the one piece of state below. Per SERVER, not per process and not per
 * module: a fresh router gets a fresh answer to "has this server ever seen a purchase it
 * recognised", which is what the question means, and is also what stops one test's state from
 * deciding the next one's.
 */
export function createRevenueCatWebhook(): (req: Request, deps: EngineDeps) => Promise<Response> {
  /**
   * When the warning below goes quiet until.
   *
   * TIME-BOXED, NOT PERMANENT, and the difference is the whole point. A project is allowed more
   * than one entitlement — a legacy plan, an internal comp — so warning on every event for those
   * would turn a line meant to be rare into a standing false alarm. But a permanent latch blinds
   * the case the warning exists for: a rename in the RevenueCat dashboard, which somebody can do
   * without touching this repo, and which on a server that has already taken one successful
   * purchase would then produce total silence until the process restarted. An hour of quiet after
   * each match keeps the anti-spam property and still surfaces a rename within the hour.
   */
  let quietUntil = 0;
  return (req, deps) => revenueCatWebhook(req, deps, {
    matched: () => Date.now() < quietUntil,
    markMatched: () => { quietUntil = Date.now() + QUIET_AFTER_MATCH_MS; },
  });
}

/** The quiet period, injected so the handler itself stays a plain function of its inputs. */
interface MatchLatch {
  /** True while the warning is suppressed by a recent match. */
  matched(): boolean;
  markMatched(): void;
}

export async function revenueCatWebhook(
  req: Request,
  deps: EngineDeps,
  latch: MatchLatch = { matched: () => false, markMatched: () => {} },
): Promise<Response> {
  const expected = deps.config.revenueCatWebhookToken;
  // Unset means the surface does not exist. 404, before anything else is considered.
  if (expected === "") return json({ error: "not found" }, 404);
  if (req.method !== "POST") return json({ error: "not found" }, 404);

  // BEFORE the body. An unauthenticated caller must not be able to make this process read
  // anything, and a header comparison costs nothing.
  const presented = req.headers.get("authorization") ?? "";
  if (!timingSafeEqual(presented, expected)) return json({ error: "unauthorized" }, 401);

  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return json({ error: "too large" }, 413);

  const body = await req.json().catch(() => null);
  // The log is analytics and must never cost anybody their purchase: a failed write is logged with
  // the delivery's id and type, so it can be replayed from RevenueCat, and the answer stays 200.
  const logged = parseRevenueCatLog(body);
  if (logged) {
    const e = eventOf(body);
    const lifecycle = {
      is_trial_conversion: typeof e?.is_trial_conversion === "boolean" ? e.is_trial_conversion : null,
      cancel_reason: text(e?.cancel_reason),
    };
    const fresh = await logRevenueCatEvent(deps, logged, lifecycle).catch((err: unknown) => {
      const { name, code } = (err ?? {}) as { name?: unknown; code?: unknown };
      // A web purchase whose log write failed is also not forwarded to AppsFlyer, and RevenueCat has its
      // 200, so it will not come back on its own: the line says to replay it.
      const unsent = logged.store === WEB_BILLING_STORE ? "; web attribution not sent, replay it from RevenueCat" : "";
      console.warn(`[eait] revenuecat: event log write failed, event ${logged.id} ${logged.type}: ${String(name ?? "error")} ${String(code ?? "-")}${unsent}`);
      return false;
    });
    // A web purchase reaches AppsFlyer from here, and only on the visitor's Accept (ieat-app#3621).
    // Only on the event's FIRST delivery, which the log decides: a redelivery is not a second
    // purchase, and a failed log write is not forwarded either, so its replay is the one sent.
    // Fire-and-forget: it never throws, and the answer below never waits on it.
    if (fresh) void forwardWebPurchase(deps, logged, lifecycle.is_trial_conversion);
  }
  const done = (body: { ok: true; applied: boolean }): Response => json(body);
  const transfer = parseRevenueCatTransfer(body);
  if (transfer) {
    const moved = await applyRevenueCatTransfer(deps, transfer);
    if (moved.applied) console.log("[eait] revenuecat: entitlement transferred");
    else console.warn(`[eait] revenuecat: a transfer moved no entitlement, ${describeTransfer(body)} (#687)`);
    return done({ ok: true, applied: moved.applied });
  }
  const event = parseRevenueCatEvent(body);
  // A delivery this server cannot read is still a delivery it should stop being sent. 200, because
  // a 400 buys retries of a message that will never parse any differently.
  if (!event) {
    console.warn("[eait] revenuecat: unreadable delivery ignored");
    return done({ ok: true, applied: false });
  }

  const outcome = await applyRevenueCatEvent(deps, event);
  if (outcome.applied) {
    console.log("[eait] revenuecat: entitlement updated");
    latch.markMatched();
  }
  // THE ONE REFUSAL THAT IS ALMOST NEVER ORDINARY.
  //
  // A LIVE event that granted entitlements, none of which is the one this server checks, is what a
  // wrong `EAIT__BACKEND__REVENUECAT_ENTITLEMENT_ID` looks like from in here — and it looks like it
  // on every single real purchase, while every customer is charged and gets nothing. It is also
  // what a rename in the RevenueCat dashboard looks like, which is a thing somebody can do without
  // touching this repo at all.
  //
  // Silence was the actual failure mode: the identifier was wrong for a day and nothing said so,
  // because an ignored event and a misconfigured one were the same non-event in the log. Found by
  // auditing the live dashboard by hand, which is not a control.
  //
  // Narrow on purpose. Events that grant NOTHING (a dashboard test ping, a transfer, an alias) are
  // silent, and so is anything from sandbox, or a staging server would warn all day. The payload
  // still reaches no log line: what is printed is our own configured identifier and the fact of a
  // mismatch, never what anybody bought.
  else if (
    outcome.reason === "other-entitlement" && !event.sandbox &&
    event.entitlementIds.length > 0 && !latch.matched()
  ) {
    console.warn(
      `[eait] revenuecat: a live purchase granted no entitlement this server knows — ` +
      `expected ${deps.config.revenueCatEntitlementId}. Check the RevenueCat dashboard.`,
    );
  }
  return done({ ok: true, applied: outcome.applied });
}
