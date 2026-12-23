// Analytics parity (ieat-app#3196): the context every event carries on every sink, and the catalog
// of every product event, so the app and the web register the same super properties and emit the
// same names. Keys are snake_case because they are PostHog property names as they stand.

import type { AppId } from "./brand.ts";
import type { DistributionChannel } from "./contract.ts";
import type { Lang } from "./types.ts";

export const ANALYTICS_SURFACES = ["app", "web"] as const;
export type AnalyticsSurface = (typeof ANALYTICS_SURFACES)[number];

/** What the server can say about an account — sent in `ProfileResponse.analytics`, stamped on its rows. */
export const ANALYTICS_SERVER_KEYS = [
  "content_version", "lang", "country", "experiment_id", "arm", "template",
  "acq_source", "acq_campaign", "acq_adgroup", "acq_keyword", "referrer",
] as const;

/** What only the client knows about itself; the server reads five from request headers and `surface` from the route. */
export const ANALYTICS_CLIENT_KEYS = [
  "surface", "brand", "app_version", "build", "ota_update_id", "channel", "paywall_offering",
] as const;

export const ANALYTICS_CONTEXT_KEYS = [...ANALYTICS_CLIENT_KEYS, ...ANALYTICS_SERVER_KEYS] as const;
export type AnalyticsContextKey = (typeof ANALYTICS_CONTEXT_KEYS)[number];

/** Null wherever the value is unknown — a property that is present and null, never absent. */
export interface AnalyticsContext {
  surface: AnalyticsSurface;
  brand: AppId;
  app_version: string | null;
  build: string | null;
  ota_update_id: string | null;
  channel: DistributionChannel | null;
  paywall_offering: string | null;
  /** The onboarding copy revision this account was last served; before any serving, its arm's, else the live one. */
  content_version: number | null;
  lang: Lang | null;
  country: string | null;
  experiment_id: string | null;
  /** The assigned variant's content version, as text — the id the admin's arms carry. With `experiment_id`, null unless the copy last served is that variant's. */
  arm: string | null;
  /** The served templates, `key@version` comma-joined in slot order; on a funnel row, that row's own one. Null when none. */
  template: string | null;
  acq_source: string | null;
  acq_campaign: string | null;
  acq_adgroup: string | null;
  acq_keyword: string | null;
  /** The referral code this account joined with, or null. */
  referrer: string | null;
}

// The interface and the key list are one set: a key added to either and not the other fails here.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const _exact: Same<keyof AnalyticsContext, AnalyticsContextKey> = true;
void _exact;

/**
 * The one `acq_source` rule: a paid campaign outranks a referral, a referral outranks Apple's
 * "organic". Both stores' funnel filter and dimension compute the same in their own terms.
 */
export function effectiveAcqSource(acquired: string | null, referred: boolean): string | null {
  return acquired !== null && acquired !== "organic" ? acquired : referred ? "referral" : acquired;
}

export type AnalyticsServerContext = Pick<AnalyticsContext, (typeof ANALYTICS_SERVER_KEYS)[number]>;

/** The context columns on `onboarding_events`, stamped by the server at record time. `paywall_offering`
 * is the one the server cannot know — like `template` it arrives on the row itself, client-reported. */
export const ONBOARDING_EVENT_CONTEXT_KEYS = [
  "surface", "brand", "app_version", "build", "ota_update_id", "channel",
  "lang", "country", "experiment_id", "arm", "template", "paywall_offering",
] as const;
export type OnboardingEventContext = Pick<AnalyticsContext, (typeof ONBOARDING_EVENT_CONTEXT_KEYS)[number]>;

/**
 * Context keys an event stamps ITSELF at emit time, overriding the super property with the value
 * true of that one event (ieat-app#3401): every `paywall_*` and `onboarding_*` event carries the
 * served experiment's `experiment_id` and `arm` and the `paywall_offering` actually shown, because
 * a super property registered once cannot say which offering a later sheet drew. `onboarding_step`
 * also stamps the copy and template on screen. A key not listed here may never appear in an event's
 * own props — `surface` on the focus events once replaced "app" with "home".
 */
export const ANALYTICS_EVENT_OVERRIDES = {
  onboarding_step: ["content_version", "experiment_id", "arm", "template", "paywall_offering"],
  onboarding_plan_completed: ["experiment_id", "arm", "paywall_offering"],
  paywall_opened: ["experiment_id", "arm", "paywall_offering"],
  paywall_plan_selected: ["experiment_id", "arm", "paywall_offering"],
  paywall_purchase_started: ["experiment_id", "arm", "paywall_offering"],
  paywall_offer_step: ["experiment_id", "arm", "paywall_offering"],
  paywall_dismissed: ["experiment_id", "arm", "paywall_offering"],
} as const satisfies Partial<Record<AnalyticsEventName, readonly AnalyticsContextKey[]>>;

/**
 * The three props every `paywall_*`/`onboarding_*` event stamps (ieat-app#3401): the arm the server
 * assigned — read off what it served, never re-picked by the client — and the offering the paywall
 * drew. Present and null when unknown, so a null never reads as an old build.
 */
export function assignmentProps(
  assignment: { experiment_id: string; arm: string } | null | undefined,
  offering: string | null,
): { experiment_id: string | null; arm: string | null; paywall_offering: string | null } {
  return {
    experiment_id: assignment?.experiment_id ?? null,
    arm: assignment?.arm ?? null,
    paywall_offering: offering,
  };
}

export interface AnalyticsEventSpec {
  /** Where a client emits the event. */
  surfaces: readonly AnalyticsSurface[];
  /** Emitted by the server alone, from a delivery no client sees; `surfaces` is then empty. */
  server?: true;
  /** The event's own props; the context rides every event already and is never listed here. */
  props: readonly string[];
}

const BOTH = ["app", "web"] as const;
const APP = ["app"] as const;

/**
 * One RevenueCat webhook delivery, as `subscription_<type lowercased>`. A refund is a cancellation
 * whose `cancel_reason` is `CUSTOMER_SUPPORT`; a trial conversion is a renewal with
 * `is_trial_conversion`. A type not listed below is logged in `revenuecat_events` and sent nowhere.
 * `price_usd` is RevenueCat's USD `price`; `price` is what was paid, in `currency`.
 */
const SUBSCRIPTION = {
  surfaces: [],
  server: true,
  props: [
    "product_id", "period_type", "presented_offering_id", "price_usd", "price", "currency", "store", "country_code", "environment",
    "is_trial_conversion", "cancel_reason",
  ],
} as const;

/**
 * Every product event by name. This catalog is the source: every client's captures and the
 * server's `track` calls conform to it. The funnel is `onboarding_events` (`ONBOARDING_ACTIONS`),
 * whose PostHog twin is `onboarding_step`. On the web, `onboarding_step`, `onboarding_plan_completed`,
 * `signup_completed` and `signin_completed` are sent by the server, from /start.
 */
export const ANALYTICS_EVENTS = {
  // Onboarding
  onboarding_step: { surfaces: BOTH, props: ["place", "action", "ms", "field"] },
  onboarding_plan_completed: { surfaces: BOTH, props: [] },
  first_verdict_shown: { surfaces: APP, props: [] },
  health_connect_result: { surfaces: APP, props: ["connected"] },
  // Accounts
  signup_completed: { surfaces: BOTH, props: ["provider", "after_onboarding"] },
  signin_completed: { surfaces: BOTH, props: ["provider", "outcome"] },
  // The email screen's Send, answered (calodex_app#3943): sent, or why not — the HTTP status
  // (0 = no answer), and the wait a 429 named. No address. A user who leaves without either is
  // the `$screen` trail with neither between `email` and the next screen.
  email_code_sent: { surfaces: APP, props: [] },
  email_code_failed: { surfaces: APP, props: ["status", "retry_after_s"] },
  signed_out: { surfaces: BOTH, props: ["everywhere"] },
  account_deleted: { surfaces: BOTH, props: [] },
  profile_edited: { surfaces: BOTH, props: ["fields", "units", "lang_set"] },
  session_revoked: { surfaces: BOTH, props: [] },
  session_owner_unreadable: { surfaces: APP, props: [] },
  land_account_mismatch: { surfaces: APP, props: [] },
  teardown_step_failed: { surfaces: APP, props: ["step", "error"] },
  catch_up_persist_failed: { surfaces: APP, props: ["kind"] },
  // Logging food
  meal_photo_queued: { surfaces: BOTH, props: ["is_first_meal", "has_caption"] },
  meal_logged: { surfaces: BOTH, props: ["requires_follow_up", "is_first_meal", "free_analyses_left"] },
  meal_photo_failed: { surfaces: BOTH, props: ["result", "tries"] },
  meal_update_submitted: { surfaces: BOTH, props: ["update_kind", "has_meal_context", "submitted_from_chat"] },
  meal_edited: { surfaces: BOTH, props: ["items_edited"] },
  meal_deleted: { surfaces: BOTH, props: ["result"] },
  chat_message_sent: { surfaces: BOTH, props: ["has_focus_meal", "is_retry"] },
  chat_outbox_action: { surfaces: BOTH, props: ["action"] },
  // Meal focus (Screen Time — the phone alone)
  meal_focus_setting_changed: { surfaces: APP, props: ["offer", "minutes"] },
  meal_focus_offered: { surfaces: APP, props: ["focus_surface"] },
  meal_focus_declined: { surfaces: APP, props: ["focus_surface"] },
  meal_focus_started: { surfaces: APP, props: ["focus_surface", "minutes"] },
  meal_focus_apps_chosen: { surfaces: APP, props: ["apps", "categories", "sites", "first"] },
  meal_focus_ended: { surfaces: APP, props: ["reason", "minutes", "minutes_elapsed", "shield_views"] },
  screen_time_permission_result: { surfaces: APP, props: ["status"] },
  // Paying
  paywall_opened: { surfaces: BOTH, props: ["blocked", "source", "free_analyses_left"] },
  paywall_plan_selected: { surfaces: BOTH, props: ["plan", "trial_shown", "storefront"] },
  paywall_purchase_started: { surfaces: BOTH, props: ["plan", "trial_shown", "storefront"] },
  // `reason` is set only on `step: "skipped"`, the iOS sheet's decline that drew no offer (calodex_app#3911);
  // the phone sends it null on its other steps, the web not at all.
  paywall_offer_step: { surfaces: BOTH, props: ["step", "reason"] },
  paywall_dismissed: { surfaces: BOTH, props: ["result", "blocked"] },
  subscription_purchase_completed: { surfaces: APP, props: ["plan_type"] },
  // `answer_seconds` is the tap → Apple's answer; `underlying_*` is the store's own error
  // (userInfo.storeError: domain/code/message), the text also from underlyingErrorMessage (calodex_app#5151).
  subscription_purchase_failed: {
    surfaces: APP,
    props: ["reason", "code", "readable_code", "answer_seconds", "underlying_domain", "underlying_code", "underlying_message"],
  },
  purchases_restored: { surfaces: APP, props: ["active"] },
  // The subscription lifecycle, from RevenueCat's webhook
  subscription_initial_purchase: SUBSCRIPTION,
  subscription_renewal: SUBSCRIPTION,
  subscription_product_change: SUBSCRIPTION,
  subscription_cancellation: SUBSCRIPTION,
  subscription_uncancellation: SUBSCRIPTION,
  subscription_billing_issue: SUBSCRIPTION,
  subscription_expiration: SUBSCRIPTION,
  subscription_non_renewing_purchase: SUBSCRIPTION,
  subscription_paused: SUBSCRIPTION,
  subscription_extended: SUBSCRIPTION,
  subscription_temporary_entitlement_grant: SUBSCRIPTION,
  subscription_refund_reversed: SUBSCRIPTION,
  // Coming back
  notification_permission_result: { surfaces: BOTH, props: ["granted", "can_ask_again"] },
  push_opened: { surfaces: BOTH, props: ["reply"] },
  milestone_shared: { surfaces: BOTH, props: [] },
  meal_shared: { surfaces: BOTH, props: [] },
  referral_shared: { surfaces: BOTH, props: ["via"] },
  review_prompt: { surfaces: APP, props: ["result"] },
} as const satisfies Record<string, AnalyticsEventSpec>;

export type AnalyticsEventName = keyof typeof ANALYTICS_EVENTS;

/** `/start` runs before the web client has anybody to be: the server sends these, with surface `web`. */
export const SERVER_SENT_WEB_EVENTS: readonly AnalyticsEventName[] = [
  "onboarding_step", "onboarding_plan_completed", "signup_completed", "signin_completed",
];
