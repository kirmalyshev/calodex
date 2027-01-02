// The persistence port.
//
// The engine depends on THIS interface, never on Postgres. Two implementations exist: `store.pg.ts`
// is what runs, `store.memory.ts` is what the tests run against. That is not test convenience for
// its own sake — it means the engine's rules (cap enforcement, user scoping, verdict gating) are
// covered by `bun test` with no database running, so they get tested on every commit instead of
// only when someone remembers to start docker.
//
// ONE INVARIANT ABOVE ALL: every read and every write is scoped by `userId`, and `userId` arrives
// as an ARGUMENT resolved from credentials — never from a request body, a model output, or a tool
// call. There is no method here that can reach a row without being told whose it is.

import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import type { ChatQuote, AppId, DistributionChannel, PushPlatform, CampaignStatus, CampaignTemplateKey, PushKind, Segment, PushOpenAction, SendKind, SendLogState } from "@eait/shared";
import type { PromptSource } from "./llm/prompt.ts";
import type {
  DayTotals, ExampleTable, HealthDay, HealthWorkoutDay, Lang, MealAnalysis, MealMirrorRow, MealRecord, NotificationCopy, NotificationCopySet,
  StoredHealthWorkout,
  OnboardingContent, OnboardingContentSet,
  OnboardingEvent, OnboardingEventContext, OnboardingPlace, FirstVerdictArm, Profile, Provider, ChatEvent, ChatSpeaker, PushTemplateRow } from "@eait/shared";
import type { FoodRef, MealReminders, OffProduct, SavedMeal } from "@eait/shared";
import type { ArmScreens, FunnelDimensions, FunnelFilters, MealItem, ScreenTemplate, ScreenTemplateDraft, TemplateSlot } from "@eait/shared";
import type { RouteResult } from "./llm/port.ts";
import { ONBOARDING_EVENT_CONTEXT_KEYS, entitlementActive, referralBonusEnd } from "@eait/shared";

/**
 * The turn's cutoff, when a call is part of one — carried as async context because adding it to
 * ninety-nine method signatures would be a seam everyone routes around. `engine/turns.ts` sets it
 * for the length of an attempt; `store.pg.ts` reads it to refuse a body whose caller already gave
 * up and to set `statement_timeout` from the bound — Postgres's own kill on a wedged statement,
 * the release a pooled connection held by one cannot get from a promise race (#276). The memory
 * store has no pool to leak and reads nothing.
 */
export interface NewJob {
  clientId: string;
  kind: string;
  requestVersion: number;
  request: object;
  /** The step a queued job shows before a worker reports one. */
  step: number;
  photos: { mime: string; bytes: Uint8Array }[];
  /**
   * When set, jobs of the same kind sharing it claim one at a time (#1347): the meal an update
   * job corrects, so a second change waits instead of racing the first. Absent = never grouped.
   */
  group?: string;
}
/**
 * The allowance a `chargeAnalysis` write enforces, resolved by the engine per request:
 * `day` is this scope's rows on the charge's `date` (the paid daily photo cap); `lifetime` is every
 * analyses row the account holds against `free_analyses`, which the write reads off the account row
 * it has locked — the number and the count are decided inside the same transaction. `floor` is the
 * least the engine allows whatever that column says (T1's `own-meal` arm, ieat-app#3165; 0 is none): the
 * write enforces the larger of the two, so a grant edited mid-charge is still read under the lock.
 */
export type SpendLimit = { over: "day"; max: number } | { over: "lifetime"; floor: number };
/** `chargeAnalysis`'s answer: the charge's id and whether this call took it, `"cap"` on the limit, `"lost"` on a gone lease or a removed job. */
export type ChargeOutcome = { analysisId: string; fresh: boolean } | "cap" | "lost";

export interface JobRecord {
  userId: string;
  clientId: string;
  kind: string;
  requestVersion: number;
  request: object;
  state: "queued" | "running" | "settled";
  attempts: number;
  step: number;
  items: object[];
  leaseOwner: string | null;
  leaseUntil: number | null;
  mealId: string | null;
  analysisId: string | null;
  removedAt: number | null;
  followedUntil: number | null;
  pushedAt: number | null;
  createdAt: number;
  updatedAt: number;
  /** The turn's answer; null until settled, and again once the day's forgetting has run. */
  outcome: object | null;
}

/** One account the push tick visits. */
export interface PushAudienceRow {
  userId: string;
  timezone: string | null;
  /**
   * When the account was made and when it finished onboarding (ISO), for the day-1/3/7 schedule.
   * Days are counted from `onboardedAt` when it exists and from `createdAt` until then, so an
   * account that onboards on day 2 restarts the 1/3/7 count from there. Before onboarding it can
   * get up to three `onboarding-start` pushes (counted from creation), after it up to three
   * `onboarding-photo` pushes; only the photo ones stop at the first meal. So the ceiling is SIX
   * (four when it onboards on day 2). Kept as is: Kirill ruled on 2026-11-09, with that ceiling
   * in front of him, that the stamp is not moved to avoid it (ieat-app#2696).
   */
  createdAt: string;
  onboardedAt: string | null;
  /**
   * When the account's earliest device registered (ISO) — the moment it joined the audience at
   * all. The tick reads it beside `onboardedAt`: a catch-up window exists for a tick that was
   * late, and an account that became reachable (or finished onboarding) only after today's line
   * was never due (ieat-app#3399).
   */
  deviceAt: string;
}

/** A message about to be sent to ONE device. `id` is the `sendId` the push `data` carries. */
export interface NewSend {
  id: string;
  kind: SendKind;
  ref: string | null;
  templateKey: string;
  lang: string;
  variant: string | null;
  token: string;
  state: SendLogState;
  /** The text as SENT (#844), so a later template edit cannot rewrite history. Optional so a caller that predates #844 still compiles; omitted is stored null (as are rows from before the column). */
  title?: string | null;
  body?: string | null;
}

export interface SendPatch {
  state: SendLogState;
  ticketId?: string | null;
  receiptError?: string | null;
  /** Stamp `receipt_at`: this patch is the receipt's answer. */
  receipt?: boolean;
}

export interface SendLogRow extends NewSend {
  title: string | null;
  body: string | null;
  userId: string;
  ticketId: string | null;
  receiptError: string | null;
  createdAt: string;
  receiptAt: string | null;
  /** When the phone's notification extension reported the push on the device; null until it does. */
  deliveredAt: string | null;
}

/** A manual push campaign (ieat-app#1761). `segment` is the allowlisted predicate set, never SQL. */
export interface CampaignRow {
  id: string;
  name: string;
  templateKey: CampaignTemplateKey;
  segment: Segment;
  status: CampaignStatus;
  /** `HH:MM`, the account's own local time. */
  localSendTime: string;
  rolloutPct: number;
  promotional: boolean;
  /** 1-4 copy variants. Fixed once the campaign leaves draft: changing it would reassign accounts. */
  variants: number;
  /** 0-10. Fixed once the campaign leaves draft, for the same reason. */
  holdoutPct: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export type CampaignPatch = Partial<Pick<CampaignRow,
  "name" | "templateKey" | "segment" | "status" | "localSendTime" | "rolloutPct" | "promotional" | "variants" | "holdoutPct">>;

/** One arm of a campaign, or the holdout (`group: "holdout"`), counted in ACCOUNTS. */
export interface CampaignGroupStat {
  group: string;
  users: number;
  /** Accounts that opened what they were sent. Always 0 for the holdout: nothing was sent. */
  opened: number;
  /** Accounts that logged a meal within 24 h of the send (of the would-have-sent, for the holdout). */
  converted: number;
}

/**
 * What a campaign's `send_log` rows say. Test sends, dry rows and held-out rows are counted apart from
 * real sends. `sent`/`accepted`/`dead`/`opened` count rows (one per device); `groups` counts accounts.
 */
export interface CampaignReport {
  sent: number;
  accepted: number;
  dead: number;
  dry: number;
  opened: number;
  test: number;
  /** Accounts held out. */
  held: number;
  groups: CampaignGroupStat[];
}

/** One day of one template's life, for the admin's push view (#1759). */
export interface PushStatRow {
  /** `YYYY-MM-DD` in the zone the caller named. */
  day: string;
  kind: SendKind;
  templateKey: string;
  /** Every message handed to the sender, whatever became of it. */
  sent: number;
  /** Expo took it (`accepted`), Apple did (`delivered-to-apns`), or no receipt ever came (`expired`) — never `dead`. */
  accepted: number;
  dead: number;
  /** Sends the phone reported opened. */
  opened: number;
  /** Sends the phone's notification extension reported on the device (ieat-app#1763). */
  delivered: number;
  /** Sends followed by a meal logged by the same account within 24 h. Independent of `opened`. */
  converted: number;
}

export interface StoreDeadline {
  /** Fires when the turn's bound passes; `reason` is the `TurnOverran` the request settled on. */
  readonly signal: AbortSignal;
  /** The bound itself, epoch ms — what a turn-scoped `statement_timeout` is set from, so a wedged
   *  statement dies with the turn rather than holding its pooled connection past it. */
  readonly at: number;
}

export const storeDeadline = new AsyncLocalStorage<StoreDeadline>();

/** A text meal awaiting confirmation. Not in the diary yet, and expires. */
export interface PendingMeal {
  id: string;
  userId: string;
  analysis: MealAnalysis;
  date: string;
  expiresAt: number;
  /** When the words that produced a HELD offer were typed; confirm dates that meal by it. Absent on an ordinary offer, which confirmation times. */
  capturedAt?: string;
  /** The held message whose answer produced the offer. Such offers name their own message and are not swept by another one. */
  heldClientId?: string | null;
}

/** The columns a profile patch may touch. Mirrors `PatchProfileRequest` minus the control flags. */
/** One earned badge. */
export interface MilestoneRow { badge_id: string; earned_at: string; seen_at: string | null }
/** A meal and the instant it was logged, which is not the instant it was eaten. */
export interface MilestoneMealRow { meal: MealRecord; createdAt: string }

export type ProfilePatch = Partial<Omit<Profile, "user_id">>;

/**
 * What is stored about an account's paid tier: the two grants, kept apart.
 *
 * A customer can hold BOTH — a subscription with a period, and the lifetime unlock with none —
 * because every product grants the same entitlement. One field cannot carry both: it did once, and
 * refunding a lifetime then revoked a monthly plan that was still paid for.
 *
 * Turn this into a yes/no with `entitlementLive` from `@eait/shared` and with nothing else.
 * `entitlementActive` answers only the subscription half, and a lifetime holder reads as unentitled
 * through it — which is exactly the mistake the Postgres reader made in its first version.
 *
 * `productId` decides nothing and is kept anyway, because the first support question about a charge
 * is "what did they actually buy" and the alternative is asking the person to read it off their
 * Apple receipt. `eventAt` is the instant the STORE generated the event, never the instant we
 * received it: it is what makes out-of-order delivery safe. See `putEntitlement`.
 */
export interface StoredEntitlement {
  /** When the SUBSCRIPTION lapses. Null when this account has never held one. */
  expiresAt: string | null;
  /** The product that bought the perpetual unlock, or null if there is none. */
  lifetimeProductId: string | null;
  /** The product named by the most recently APPLIED delivery, in arrival order. Decides nothing. */
  productId: string;
  /** When the store generated that event — the ordering key. */
  eventAt: string;
  /** Whether the current subscription period is a free trial. Absent on rows written before the
   *  field existed; both implementations read that back as false. See `EntitlementPatch.trial`. */
  trial?: boolean;
  /** The most recently applied grant came from RevenueCat's SANDBOX (TestFlight, Test Store), ieat-app#2899.
   *  Present only when true — both implementations leave it off otherwise. Decides nothing but the admin's tester read. */
  sandbox?: boolean;
  /** RevenueCat's `store` for the current SUBSCRIPTION, verbatim (`APP_STORE`, `RC_BILLING`). Absent when unknown. */
  store?: string | null;
}

/**
 * Where an account came from (ieat-app#3196). `via` is who said so: `adservices` is Apple's own
 * answer to the app's attribution token (`source` is `apple_search_ads` or `organic`, the rest
 * Apple's numeric ids); `revenuecat` is RevenueCat's copy of the same, from a webhook's subscriber
 * attributes (`source` its `$mediaSource`, normalised; the rest may be names). Apple's wins.
 */
export interface Acquisition {
  source: string;
  campaign: string | null;
  adGroup: string | null;
  keyword: string | null;
  via: "adservices" | "revenuecat";
}

/** The states one held AdServices token moves through. Terminal rows keep no token. */
export type PendingAttributionStatus = "pending" | "resolved" | "invalid" | "expired";
/** The one transition table every writer checks; `pending → pending` is a claim or a backoff reschedule. */
export const PENDING_ATTRIBUTION_TRANSITIONS: Record<PendingAttributionStatus, readonly PendingAttributionStatus[]> = {
  pending: ["pending", "resolved", "invalid", "expired"],
  resolved: [],
  invalid: [],
  expired: [],
};

/**
 * One AdServices token held for the server's retry loop. The raw token exists only while `status`
 * is `pending`; a terminal transition nulls it. Times are epoch ms. `claimId` fences the retry
 * attempt in flight, so a late answer from an older claim cannot move a newer one.
 */
export interface PendingAttribution {
  id: string;
  userId: string;
  status: PendingAttributionStatus;
  token: string | null;
  attempts: number;
  nextAttemptAt: number;
  expiresAt: number;
  claimId: string | null;
}

/**
 * The row id for one install token. Deterministic so the client's retry of the same token is the
 * same row rather than a queue of duplicates; a uuid-shaped sha256 because the token itself can be
 * longer than a Postgres btree key. The token is the whole key: one install's token survives an
 * account merge as the same row.
 */
export function pendingAttributionId(token: string): string {
  const hex = createHash("sha256").update(`eait-adservices\0${token}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/** One RevenueCat webhook delivery, as logged. `price` is RevenueCat's, in USD. */
export interface RevenueCatEventRow {
  /** RevenueCat's event id — the idempotency key. */
  id: string;
  /** Ours, or null when the delivery names no account of ours (a TRANSFER, an anonymous id). */
  userId: string | null;
  type: string;
  productId: string | null;
  periodType: string | null;
  presentedOfferingId: string | null;
  price: number | null;
  currency: string | null;
  priceInPurchasedCurrency: number | null;
  store: string | null;
  countryCode: string | null;
  environment: string | null;
  eventAt: string;
  /** RevenueCat's `offer_code` — the promotion code the purchase redeemed (ieat-app#3604); null when none. */
  offerCode: string | null;
  /** The `$mediaSource`/`$campaign`/`$adGroup`/`$keyword` subscriber attributes, when sent. */
  acquisition: Omit<Acquisition, "via"> | null;
}

/**
 * One redeemed account inside one offer code's trailing-window cohort. Internal to the backend:
 * the admin response aggregates these rows and never serializes `userId`.
 */
export interface PromoStatsAccountRow {
  offerCode: string;
  userId: string;
  firstSeenAt: string;
  lastSeenAt: string;
  paid: boolean;
}

/**
 * One event's effect: set the subscription's end, or set/clear the lifetime unlock, never both.
 *
 * Undefined means LEAVE ALONE, and that is the whole point. A monthly renewal says nothing about a
 * lifetime unlock and must not touch it; a lifetime refund says nothing about a subscription that
 * is still running and must not end it.
 */
export interface EntitlementPatch {
  /** The subscription's new end. Undefined leaves the stored one untouched. */
  expiresAt?: string;
  /**
   * The product granting the perpetual unlock, or null to clear it. Undefined leaves it untouched.
   *
   * Clearing is CONDITIONAL on the stored unlock having come from this same product, checked inside
   * the write — a subscription's cancellation must not revoke a lifetime somebody bought.
   */
  lifetimeProductId?: string | null;
  productId: string;
  eventAt: string;
  /**
   * Whether the period this event describes is a FREE TRIAL (RevenueCat's `period_type`).
   *
   * Kept because nothing else can reconstruct it. An expiry three days out and an expiry a year out
   * are the same shape, so the day before a yearly renewal is indistinguishable from the day before
   * a trial ends — and the trial reminder would fire before every renewal, telling somebody
   * who pays that "the free trial ends" and that stopping now costs nothing.
   *
   * Optional so a row written before this existed reads as `false`: a reminder that does not arrive
   * is a smaller failure than a wrong one that does.
   */
  trial?: boolean;
  /** The event came from RevenueCat's SANDBOX environment. Written on every applied patch, so it
   *  describes the most recently applied grant. Absent reads as false. */
  sandbox?: boolean;
  /** Which store sold the subscription this event describes. Written with the expiry only. */
  store?: string | null;
}

/**
 * One account's referral standing (#899), RAW: the engine turns `code` into a link and the days
 * into weeks. Counts only — never who joined, which is the promise the Profile card makes.
 */
export interface ReferralRow {
  /** This account's own code, made with the account and never changed. */
  code: string;
  /** This account joined with somebody's code. */
  applied: boolean;
  /** That code — the referrer's own, never their id (ieat-app#3196) — or null. */
  referredBy: string | null;
  /** Accounts that joined with this one's code. */
  joined: number;
  /** Of the friends, the ones whose first paid period has granted this account its reward. */
  subscribed: number;
  /** The days those rewards added, summed. */
  daysEarned: number;
  /** Times this account shared its link, any channel. */
  shares: number;
}

/**
 * What applying a code did. Only `ok` wrote anything. `paid`: the account has bought something —
 * a subscription period that was paid for, or the lifetime unlock, live or not. A free trial that
 * never converted is not a purchase and does not refuse: the trial is the product's own offer, and
 * the friend has still paid nothing a referral could be claimed against.
 */
export type RedeemOutcome = "ok" | "unknown" | "own" | "already" | "paid";

/**
 * A campaign code (S4, #3695), made server-side — by `eait-promo` later, by `putPromoCode` now. `free`
 * grants `days` through `bonus_until`; `discount` names the RevenueCat Web Billing discount code
 * (`discountCode`) the checkout URL carries and the `percent` it is worth; `trial` names the RevenueCat
 * Web Billing purchase link (`checkoutUrl`) whose own trial is `days` long. `expiresAt`/`maxRedemptions`
 * null = no end / no cap. `redeemed` counts free and trial redemptions only: a discount is applied at checkout, not here.
 */
export interface PromoCode {
  code: string;
  kind: "free" | "discount" | "trial";
  days: number | null;
  discountCode: string | null;
  percent: number | null;
  checkoutUrl: string | null;
  expiresAt: string | null;
  maxRedemptions: number | null;
  redeemed: number;
}

/** What redeeming a free code did. Only `ok` wrote anything. */
/** A GitHub sponsor's code (calodex_app#4521). `days` is the kind: 60 or 365. */
export interface SponsorCode {
  sponsorId: string;
  login: string;
  days: number;
  code: string;
  /** The address the code was mailed to (the sponsor, or the operator); null until a send worked. */
  sentTo: string | null;
  issuedAt: string;
  redeemedAt: string | null;
}

export type PromoRedeemOutcome = "ok" | "expired" | "exhausted" | "already" | "gone";

/** Why redeeming a friend's link refused — every refusal, counted for the admin. */
export type ReferralRefusal = Exclude<RedeemOutcome, "ok">;

/**
 * The admin's Referrals view over a window (#899): counts, never accounts. Days are calendar days
 * in the zone asked for, newest first, and only days with something on them.
 */
export interface ReferralStats {
  days: { day: string; shared: number; opened: number; joined: number; paid: number }[];
  /** Shares by channel label, most first. */
  via: { via: string; shares: number }[];
  refusals: Record<ReferralRefusal, number>;
  /** Accounts that shared in the window, and of those the ones a friend joined through in it. */
  sharers: number;
  sharersJoined: number;
  /** Rewards granted in the window, by size: a yearly friend's is two weeks or more. */
  paidMonthly: number;
  paidYearly: number;
  daysGranted: number;
}

export type { PushPlatform };

/** One device this account can be reached on. */
export interface PushToken {
  token: string;
  platform: PushPlatform;
  /** Which brand's app registered this token (the last registration wins). Stored and returned; nothing reads it when a push is composed yet. Rows older than the column read as `eait`. */
  app: AppId;
}

/** A line to append to the thread. The shapes are the wire's (`ChatEntry`), minus what the store assigns. */
/** What the router decided a user's words were — the branch the turn took (#486). */
export type ChatIntent = RouteResult["intent"];

export type ChatAppend =
  /**
   * `mealId` on a text line: the meal it is about (a correction and its change line), so deleting the meal takes it too (#1227).
   * `replyTo`: the id of the quoted line, already checked to be this account's.
   */
  | { role: "user"; kind: "text"; text: string; replyTo?: string | null; clientId?: string | null; pendingId?: string | null; intent?: ChatIntent | null; analysisId?: string | null; mealId?: string | null }
  /** No bytes, ever. `text` is the caption, if there was one; `mealId` the meal it logged, so the bubble can show it. */
  | { role: "user"; kind: "photo"; text: string | null; mealId?: string | null; analysisId?: string | null }
  | { role: "assistant"; kind: "text"; text: string; speaker?: ChatSpeaker | null; model?: string | null; mealId?: string | null }
  | { role: "assistant"; kind: "meal"; mealId: string; event: ChatEvent; speaker?: ChatSpeaker | null };

/** A stored line. `seq` is the paging cursor: monotonic per STORE, never reused — so its gaps reflect every account's writes, and it is on the wire as an opaque cursor, not as a count. */
export interface ChatMessage {
  id: string;
  userId: string;
  seq: number;
  ts: string;
  role: "user" | "assistant";
  kind: "text" | "photo" | "meal";
  text: string | null;
  mealId: string | null;
  event: ChatEvent | null;
  /** The phone's id for the turn, on a user text line; null otherwise. */
  clientId: string | null;
  /** On a reply: the id of the quoted line, which may since have gone. */
  replyTo?: string | null;
  /** On the user line of a proposal: the proposal's id, which is the meal's id once confirmed. */
  pendingId: string | null;
  /** On an assistant text line: who said it. Null is the app's own voice — every line from before the coach existed. */
  speaker: ChatSpeaker | null;
  /** On a user text line the router read: what it decided the words were. Null anywhere else, and before #486. */
  intent: ChatIntent | null;
  /** On an assistant text line a model wrote: which model. Null is code — a scripted line — or before #486. */
  model: string | null;
  /** On the user line that opened a charged turn: the analysis that paid for it. Null anywhere else, and before #525. */
  analysisId: string | null;
  /**
   * On a user text line that is or was held: where its answer stands. `held` and `released` both
   * read as waiting; absent on every line that was never held. The three fields under it are the
   * held row's send context, carried so a failed line can be sent again exactly as it first ran.
   */
  heldState?: HeldMessageState;
  heldCapturedAt?: string | null;
  heldFocusMealId?: string | null;
  heldFocusMealNote?: boolean;
  /** On a reply: the quoted line as it reads now. Filled by `chatBefore` alone; absent once that line is gone. */
  quote?: ChatQuote;
}

/** Positions reserved behind a held user line for the answer its release writes. Covers every answer shape the text turn writes today, with headroom. */
export const HELD_ANSWER_SEQ_RESERVE = 8;

export type HeldMessageState = "held" | "released" | "answered" | "failed" | "removed";
/** The ONE table of legal moves. Terminal states have no outgoing edge. */
export const HELD_MESSAGE_TRANSITIONS: Readonly<Record<HeldMessageState, readonly HeldMessageState[]>> = {
  held: ["released", "removed"],
  released: ["answered", "failed", "removed"],
  answered: [],
  failed: [],
  removed: [],
};

/** A typed message accepted before access, with the thread position reserved for its answer. */
export interface HeldMessage {
  userId: string;
  clientId: string;
  /** Empty once the row settles or its line is gone; the id is enough to recognise a replay. */
  text: string;
  focusMealId: string | null;
  /** True when the words were typed in that meal's correction box rather than chat. */
  focusMealNote: boolean;
  capturedAt: string | null;
  /** The zone the sending request resolved, so a later answer dates the words where they were typed. */
  timezone: string | null;
  /** The user line already in the thread. */
  lineSeq: number;
  /** Sequence values consumed at hold time and kept for assistant lines of this answer. */
  answerSeqs: number[];
  state: HeldMessageState;
  createdAt: number;
  releasedAt: number | null;
  settledAt: number | null;
}

export interface NewHeldMessage {
  clientId: string;
  text: string;
  focusMealId?: string | null;
  focusMealNote?: boolean;
  capturedAt?: string | null;
  timezone?: string | null;
  /** Counted over `held` and `released` rows: the unanswered backlog, not a lifetime total. */
  maxActive: number;
  /** A failed held line this new line replaces, deleted in the same write when the row is inserted. */
  replacesLineId?: string;
  /** As on `ChatAppend`: kept on the user line this hold writes. */
  replyTo?: string | null;
}

/** The fields a completed turn writes back onto the user line it already stored. */
export interface HeldLinePatch {
  pendingId: string | null;
  mealId: string | null;
  intent: ChatIntent | null;
  analysisId: string | null;
}

/**
 * What an edit may change on a stored meal.
 *
 * `verdicts` is here because the ENGINE recomputes it on every write — no caller supplies one.
 * `date` is here for the re-date path ONLY; `EditMealRequest` deliberately has no date field, so a
 * manual edit cannot reach it and the "a meal moves days only by asking" rule holds by typing
 * rather than by convention. `question` is here so the write that answers it is the write that
 * clears it: one question per meal, asked once, and never two statements that can disagree.
 */
/** A stored meal and the version it was read at. */
export type VersionedMeal = MealRecord & { version: number };

export type MealPatch = Partial<
  Pick<MealRecord,
    "items" | "kcal" | "protein_g" | "carbs_g" | "fat_g" | "satfat_g" | "fiber_g" | "sugar_g" |
    "sodium_mg" | "verdicts" | "notes" | "corrected" | "date" | "question" | "model" | "confidence" | "focus" | "label" | "portions">
>;

/** What a copy kept for undo is filed under. */
export interface UndoTicket {
  id: string;
  connectionId: string;
  expiresAt: number;
}
export interface MealUndo {
  expiresAt: number;
  /** The meal as it was. */
  before: MealRecord;
  /** The version the correction left the meal at, or null when the change was a deletion. */
  afterVersion: number | null;
}

/** One stored photo of a meal. `position` is its order on the plate, 0-based, as uploaded. */
export interface StoredPhoto {
  position: number;
  mime: string;
  bytes: Uint8Array;
}

/**
 * One PROVIDER CALL's metrics — never its content (#602).
 *
 * Written once per HTTP call the LLM ports make, charged or not: `analysisId` is the analysis the
 * call was billed to, or null when the call belonged to no charged turn. `kind` is the engine's
 * name for the call — `photo`, `reread`, `route`, `text_meal`, `correction`, `coach` —
 * and `status` how it ended: `ok`, `http_<n>`, `timeout`, `aborted` (the turn's own cutoff), a
 * transport `error`, `unused` (a speculative call the router did not take), `schema_retry` (a reply that failed validation and was retried), `parse_error`
 * (the same on the last attempt) or `truncated`. `modelServed`, `provider`, `generationId` and the
 * token counts come off the provider's response — nulls when the call ended without one —
 * and `fallbackUsed` is `modelServed !== modelRequested`, read off the response rather than asked.
 */
export interface LlmCall {
  analysisId: string | null;
  kind: string;
  modelRequested: string;
  modelServed: string | null;
  provider: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  reasoningTokens: number | null;
  costUsd: number | null;
  msFirstByte: number | null;
  msFirstItem: number | null;
  msTotal: number;
  status: string;
  attempt: number;
  fallbackUsed: boolean;
  generationId: string | null;
  images: number;
  imageBytes: number;
  /** The provider's own error body on a call it refused — truncated and scrubbed (ieat-app#3435). */
  errorBody: string | null;
}

export type StoredLlmCall = LlmCall & { id: string; createdAt: number };

/**
 * The recognizer's own answer, kept per analysis (ieat-app#3422).
 *
 * `llm_calls` is metrics and never content; this row IS the content — the model's output before
 * schema parsing and catalog matching, with the prompt key and revision it answered and the model
 * that served them. `items`/`kcal` are the PREPARED analysis (post-matching, pre-edit) so the
 * admin's review can sit "what the plate looked like" beside "what the model said" without
 * re-parsing the raw text. `raw` is null only on a port that cannot hand the text over.
 * `analysisId` links the charge the turn was billed to; `mealId` is written when the meal lands
 * (`attachRecognitionMeal`) and stays null on a read that logged none.
 */
export interface RecognitionWrite {
  analysisId: string;
  model: string | null;
  promptKey: string;
  promptVersion: number | null;
  raw: string | null;
  items: MealItem[];
  kcal: number;
}

/** The meal a recognition made, as it stands NOW: `corrected` and `items` are "any user edit afterwards". */
export interface AdminRecognitionMeal {
  date: string; kcal: number; corrected: boolean; items: MealItem[]; photos: number;
}

/** The admin's review row — the recognition plus the meal it made, as the meal stands NOW. */
export interface AdminRecognitionRow {
  id: string;
  userId: string;
  /** Null after `undoAnalysis` — the link drops, the row stays, like `llm_calls`. */
  analysisId: string | null;
  mealId: string | null;
  model: string | null;
  promptKey: string;
  promptVersion: number | null;
  kcal: number | null;
  createdAt: string;
  meal: AdminRecognitionMeal | null;
}

/**
 * The list read carries no content — neither the answer nor the meal's items; a review opens the
 * detail for that. The detail adds the raw answer and the parsed items AND the meal's items.
 */
export type AdminRecognitionListRow = Omit<AdminRecognitionRow, "meal"> & {
  meal: Omit<AdminRecognitionMeal, "items"> | null;
};
export type AdminRecognition = AdminRecognitionRow & { raw: string | null; items: MealItem[] };

/**
 * The admin's recognitions filter (ieat-app#3422); `from`/`to` bound `created_at`. `compressionMin`/
 * `compressionMax` bound the meal's `photo_compression` (ieat-app#3421) — a read that logged no
 * meal, or a meal that predates the column, carries no coefficient and never matches them.
 */
export interface RecognitionFilter {
  from?: Date;
  to?: Date;
  model?: string;
  compressionMin?: number;
  compressionMax?: number;
  limit?: number;
}

/**
 * One measurement of how this person's portions differ from the model's first read.
 *
 * `name_en` is the item's canonical English name, or its display name when it carried none — the
 * same key `buildRepertoire` groups by, so the two priors talk about the same foods.
 */
export interface PortionCorrection {
  name_en: string;
  grams_before: number;
  grams_after: number;
}

/**
 * One revision of one system prompt.
 *
 * `key` is a `PromptKey` (`llm/prompt.ts`) and is typed as a plain string here on purpose: this
 * port stores rows and does not decide which prompts exist. The code's set is `PROMPT_KEYS`, the
 * database's is the `llm_prompts` check constraint, and a test compares the two.
 */
/**
 * The admin's on/off switches. Written out in the `admin_switches` check constraint BY HAND, so
 * `switches.schema.test.ts` can catch the two drifting. What a key with no stored row MEANS is
 * per key — `SWITCH_DEFAULT` in `engine/switches.ts` — because `prompt.photo-lean` ships off
 * where the grounding switches shipped on.
 */
export const SWITCH_KEYS = [
  "grounding.photo", "grounding.text", "prompt.photo-lean", "onboarding.experiments",
  // The exit offer, one per platform it can surface on (ieat-app#3155).
  "paywall.exit-offer.ios", "paywall.exit-offer.web",
  // Voice input in the chat composer, both clients behind the one flag (ieat-app#3494).
  "voice.input",
  // The New Year promotion's kill switch (ieat-app#3604): live only while on AND inside its dates.
  "paywall.promo.newyear",
  // The MCP server (#1180): off, every path of it answers 404 and no token it issued works.
  "mcp.server",
] as const;
export type SwitchKey = (typeof SWITCH_KEYS)[number];

/** What a person allowed one assistant to do (#1180). `clientId` is the URL of its metadata document. */
export interface McpGrant {
  clientId: string;
  clientName: string;
}

/** An authorization code's record: the grant, and what the token request must match. */
export interface McpCode extends McpGrant {
  redirectUri: string;
  /** PKCE S256: base64url(sha256(verifier)). */
  challenge: string;
  /** Epoch ms. */
  expiresAt: number;
}

/** One access and one refresh token, hashed, each with its expiry in epoch ms. */
export interface McpTokenPair {
  accessHash: string;
  accessExpiresAt: number;
  refreshHash: string;
  refreshExpiresAt: number;
}

export interface McpAccess {
  userId: string;
  connectionId: string;
  clientId: string;
}

export interface McpConnectionRow extends McpGrant {
  id: string;
  createdAt: number;
  lastUsedAt: number;
}

/** How stale a connection's `last_used_at` may get before a call writes it forward. */
export const MCP_USED_REFRESH_MS = 60 * 60 * 1000;

/**
 * The admin's numeric knobs — the counterpart of SWITCH_KEYS, in `admin_values` because a
 * coefficient is not a switch. `photo.compression` (ieat-app#3421) is the JPEG quality every
 * client encodes a sent photo at; the profile sends the newest row's value, the compiled
 * `PHOTO_COMPRESSION_DEFAULT` when no row exists.
 */
export const VALUE_KEYS = ["photo.compression", "photo.max_edge_px"] as const;
export type AdminValueKey = (typeof VALUE_KEYS)[number];

/** One set of one admin value: the append-only row, `set_at` an ISO string on both stores. */
export interface AdminValueSet {
  key: AdminValueKey;
  value: number;
  set_by: string;
  set_at: string;
}

/** One flip of one switch: the append-only row, `set_at` an ISO string on both stores. */
export interface SwitchFlip {
  key: SwitchKey;
  enabled: boolean;
  set_by: string;
  set_at: string;
}

export interface PromptRevision {
  key: string;
  /**
   * Monotonic per key, assigned by the store. Revision 1 is the SHIPPED text, which every store
   * comes up holding — an admin's first edit is 2.
   */
  version: number;
  text: string;
  /**
   * Who wrote it: `shipped` for the constant in `llm/prompt.ts`, `admin` for a person.
   *
   * It is what lets `syncShippedPrompts` carry a changed constant into a store that already has
   * rows WITHOUT reverting somebody's edit. Without the column the two cases are indistinguishable
   * and a deploy would have to choose between never updating a prompt and always overwriting one.
   */
  source: PromptSource;
  /** When this revision went live. The other half of "what were we sending on the 3rd". */
  updated_at: string;
}

/** What those corrections add up to for one food. */
export interface PortionPrior {
  name: string;
  /** Median `grams_after / grams_before`: 1.4 means this person's portion runs 40% over the read. */
  ratio: number;
  /** How many corrections it was computed from. The list is ordered by this, most corrected first. */
  n: number;
}

/** Defaults for `portionPriors`, applied in `portionPriorsFrom` so both stores mean the same thing. */
export const PORTION_PRIOR_MIN_COUNT = 3;
export const PORTION_PRIOR_LIMIT = 10;
/**
 * How many corrections either store reads back before computing the prior, most recent first.
 *
 * A bound rather than the whole table, because this read is on the path of every billed photo and
 * the table only ever grows. Recency is the right thing to drop, too: a portion habit from a year
 * ago is not evidence about the plate in front of the camera today.
 */
export const PORTION_PRIOR_ROWS = 500;

/**
 * The prior, computed from raw rows — in TypeScript, for BOTH implementations.
 *
 * A median Postgres interpolates (`percentile_cont`) and a median a hand-written reducer picks are
 * two different numbers on every even-sized sample, and this one changes the grams the model
 * answers with. So neither store computes it: they fetch rows and call this. Same reason
 * `aggregateFunnel` exists, and the funnel's median is where that lesson was learned.
 */
export function portionPriorsFrom(
  rows: readonly PortionCorrection[],
  minCount = PORTION_PRIOR_MIN_COUNT,
  limit = PORTION_PRIOR_LIMIT,
): PortionPrior[] {
  const byName = new Map<string, number[]>();
  for (const r of rows) {
    const ratios = byName.get(r.name_en) ?? [];
    ratios.push(r.grams_after / r.grams_before);
    byName.set(r.name_en, ratios);
  }
  const out: PortionPrior[] = [];
  for (const [name, ratios] of byName) {
    if (ratios.length < minCount) continue;
    ratios.sort((a, b) => a - b);
    const mid = ratios.length >> 1;
    out.push({
      name,
      ratio: ratios.length % 2 === 1 ? ratios[mid]! : (ratios[mid - 1]! + ratios[mid]!) / 2,
      n: ratios.length,
    });
  }
  // The name settles ties, so the two stores answer in one order whatever order their rows arrive in.
  return out.sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)).slice(0, limit);
}

/**
 * The onboarding funnel, aggregated by the store.
 *
 * Aggregated THERE rather than here because the raw table is one row per screen per user and the
 * admin wants seven numbers. Pulling a million rows into the process to count them is how an admin
 * page becomes the reason the server fell over.
 */
export interface FunnelAggregate {
  /** Distinct onboarding runs in the window. */
  sessions: number;
  /** Runs that reached the end. */
  completed: number;
  /**
   * Conversion to paid (#812) — the funnel's last step, read off the SERVER's entitlement
   * record (`users.entitlement_*`), never off a client event. A run counts as converted when
   * its account's earliest recorded grant event came at or after the run's first event: a
   * record older than that describes a payment this run did not cause.
   */
  paid: {
    /** Runs in the window whose account went on to hold an entitlement record — counted per RUN, so an account that onboarded twice converts twice. */
    converted: number;
    /** Of `converted`: runs that viewed the paywall (ieat-app#3339). */
    viaPaywall: number;
    /** Of `converted`: the CURRENT period is a free trial and no lifetime unlock is held. An OVERLAY — a trialing monthly run counts here AND in `products`. */
    trial: number;
    /** The products the converted hold — `lifetime_product_id`, else `product_id`, per run. Sums to `converted`. */
    products: { productId: string; lifetime: boolean; n: number }[];
    /**
     * Median ms from a converted run's first event to the earliest instant either grant
     * clock holds (`least(expires_event_at, lifetime_event_at)`). Each grant's clock keeps
     * its LATEST event, so for a renewal the figure is measured to that renewal — the first
     * entitlement is only exactly the first when nothing newer overwrote it. Null when
     * nothing converted.
     */
    medianMs: number | null;
  };
  rows: {
    place: string;
    /** Every time the screen was shown — a person who went back and returned counts twice. */
    views: number;
    /** Distinct runs that saw the screen at least once: what a funnel step counts. */
    people: number;
    answers: number;
    backs: number;
    rejects: number;
    /** Median time on screen before an answer, in ms. Null when nothing was answered. */
    medianMs: number | null;
  }[];
  /**
   * Per place in `ONBOARDING_PLACES`, EVERY place whether or not anyone saw it: the distinct runs that saw
   * it or any later one (ieat-app#3339). A screen nobody saw still has people who went past it.
   */
  reached: Record<string, number>;
  /** The earliest paywall view ever recorded (ISO), over every window and filter; null when none. */
  paywallSince: string | null;
  /** Every value in the window over the same population, NOT narrowed by the filters. */
  dimensions: FunnelDimensions;
  /** Per `app_version`, the distinct builds over the same population as `dimensions`. Sorted. */
  builds: Record<string, string[]>;
}

// ── The per-account funnel (#812) ────────────────────────────────────────────────────────────

/**
 * One stored onboarding event, as the admin's per-account timeline reads it.
 * `value` stays enumerated: the column stores nothing else by design — numeric answers
 * live in the profile the write produced, not here.
 */
export interface AdminOnboardingEvent {
  sessionId: string;
  place: string;
  action: string;
  /** ms on screen before the event, where the client sent one. */
  ms: number | null;
  field: string | null;
  /** The enumerated choice an `answer` recorded, or null. */
  value: string | null;
  /** The app content revision the event was stamped with — the run header's "content vN". */
  contentVersion: number;
  /** Client clock, ISO — when the screen was seen, not when the batch arrived. */
  at: string;
  /** What the server stamped at record time (ieat-app#3196); every key null on a row from before. */
  context: NullableEventContext;
}

/** `OnboardingEventContext` as a row holds it: a row recorded before the columns has none. */
export type NullableEventContext = { [K in keyof OnboardingEventContext]: OnboardingEventContext[K] | null };

export const NO_EVENT_CONTEXT: NullableEventContext = Object.fromEntries(
  ONBOARDING_EVENT_CONTEXT_KEYS.map((k) => [k, null]),
) as NullableEventContext;

/**
 * One account's onboarding flow as the admin's per-account funnel lists it (#812).
 * RAW, like `AdminUserRow`: whether the record is live, or the paywall stood in this
 * run's path, is the engine's call — made from `entitlement`, `entitledAt`, `sawPaywallAt`.
 */
export interface AdminOnboardingAccount {
  userId: string;
  lang: string;
  country: string | null;
  /** The account's earliest event stamp inside `range` — the start the row shows. Null when a named account sent nothing. */
  startedAt: string | null;
  /** The place of the account's latest event inside `range` — the last screen reached. Null like `startedAt`. */
  lastPlace: string | null;
  /** Distinct `session_id` inside `range` — a second run (a reinstall) counts its own. */
  sessions: number;
  /** A `complete` action exists inside `range` — onboarding finished. */
  completed: boolean;
  /** The earliest view's stamp inside `range` of a screen that presents the paywall (`summary`, `health`) or the sheet itself (`paywall`), or null. */
  sawPaywallAt: string | null;
  /**
   * The sheet's own answer (ieat-app#3136): the value of the newest `paywall` event that carries
   * one — `purchased` / `declined` / `failed` — or null before a build recorded the place. Lets
   * the row's last screen read "paywall · declined", not just "paywall".
   */
  paywallResult: string | null;
  /**
   * Whether the exit offer was shown in this window, read off two generations of evidence:
   * a `paywall_offer` event where the client names the interstitial, or a `paywall` row stamped
   * `paywall_offering = exit_offer` — what 1.1.52 already sends when the sheet closes there.
   */
  exitOfferSeen: boolean;
  /** The earliest stamp of either evidence shape above — the first exposure the purchase is ordered against. */
  exitOfferSeenAt: string | null;
  /**
   * The earliest RevenueCat INITIAL/NON_RENEWING purchase whose presented offering is `exit_offer`,
   * or null. RAW like `entitledAt`: whether it answers the exposure (it must not precede it) is
   * the engine's comparison, not the store's.
   */
  exitOfferBoughtAt: string | null;
  /**
   * `least(expires_event_at, lifetime_event_at)`: the earliest instant either grant clock
   * holds, carried so the engine can order it against `startedAt` and `sawPaywallAt` — the
   * same comparison `aggregateFunnel` makes for `paid.converted`; a change to the conversion
   * rule must move both. Each clock keeps its LATEST event, so for a renewal it is the
   * renewal's stamp (the caveat `FunnelAggregate.paid.medianMs` spells out).
   */
  entitledAt: string | null;
  /** The account's entitlement record, or null. `entitlementLive` reads whether it is live. */
  entitlement: StoredEntitlement | null;
  /**
   * `users.bonus_until` and `users.referral_banked_days` — the third input `entitlementLive`
   * takes, through `referralBonusOf`: a record that lapsed is still "live" while a dated
   * referral week or a banked bank carries the account, and the funnel's row has to know.
   */
  bonusUntil: string | null;
  bankedDays: number;
  /** `users.channel`: how the app last reported it was distributed, null before a build sent one (ieat-app#2899). */
  channel: DistributionChannel | null;
  /** Every stored event in `range`, oldest first — filled only when `userId` was named. */
  events?: AdminOnboardingEvent[];
}

export interface AdminOnboardingFlowQuery {
  /** Present → ONE account's flow, `events` filled; `cursor`/`limit`/`staffIds` are ignored then. Absent → every account, paged. */
  userId?: string;
  range: AdminRange;
  /** Accounts staff by config (`campaignStaffIds`), excluded from the list beside the flag. */
  staffIds?: string[];
  /** The last row of the previous page, opaque — keyset over (startedAt, userId), newest first. */
  cursor?: string;
  limit?: number;
  /**
   * List mode only: only accounts whose run LEFT at this place — their last screen is it and
   * no `complete` event closed the run. The funnel's "▼ N left" drill-down (#814); a value no
   * screen has is an empty page, not an error.
   */
  leftAt?: string;
  /** List mode only: keep TESTERS (`isTester`) in. Absent or false leaves them out, beside staff. */
  includeTesters?: boolean;
  /** List mode only: the funnel page's dimension narrowing, applied to the events before they aggregate. */
  filters?: FunnelFilters;
}

export interface AdminOnboardingPage {
  rows: AdminOnboardingAccount[];
  /** Present when another page exists behind these rows. */
  nextCursor: string | null;
}

// ── Onboarding experiments (ieat-app#2669) ─────────────────────────────────────────────────────

/** Where onboarding copy renders: the app, or the browser's /start. */
export type OnboardingSurface = "app" | "web";

/** The targeting rules an experiment row carries — every absent rule means "everyone". */
export interface OnboardingExperimentRules {
  /** ISO alpha-2 lowercase, the same codes `countryFromRegion` answers with. Empty/absent: any. */
  countries?: string[];
  /**
   * A `[from, to)` window in the user's LOCAL hour (0–23), which may wrap past midnight —
   * `[22, 6)` means ten at night to six in the morning. Present only with `surfaces: ["app"]`:
   * the web's first render has no `tz` to check it against.
   */
  hours?: [number, number];
  /** Which surfaces may enroll. Empty/absent: both. */
  surfaces?: OnboardingSurface[];
}

/**
 * One arm of an experiment, control included: a whole `OnboardingContent` revision, an integer
 * weight and — never on control — an order (ieat-app#2788). There is no separate variant id — the revision's `version` IS it, drawn from the same
 * counter `putOnboardingContent` uses, so the `content_version` every funnel event already carries
 * names the variant that produced it. Frozen once the experiment starts.
 */
export interface OnboardingVariant {
  /** True on exactly one arm — the clone of the copy that was live when the experiment was made. */
  control?: boolean;
  weight: number;
  content: OnboardingContent;
  /**
   * The order this arm walks the span from the welcome to the sign-up in (ieat-app#2788), absent for
   * the default. Validated by `validateOnboardingOrder` when it is SAVED and again at the start, so a
   * stored one is valid against the rules in force when its experiment started — a rule change
   * bumps `ONBOARDING_ORDER_VERSION`, which takes the old clients out; never on the control arm.
   */
  order?: readonly OnboardingPlace[];
  /**
   * What this arm shows before the plans sheet (ieat-app#3165, `FIRST_VERDICT_ARMS`), absent for the
   * live flow. `own-meal` is also an analysis `freeAnalysesFor` lets the account through for. Never
   * on the control arm, which is the live flow by definition.
   */
  firstVerdict?: FirstVerdictArm;
  /**
   * The template screens this arm shows, by slot (ieat-app#3167), absent for none. Validated by
   * `validateArmScreens` and against the stored templates when SAVED; a client below the highest
   * `renderer` they name is enrolled in no experiment holding them. Never on the control arm.
   */
  screens?: ArmScreens;
}

/** A stored template revision (ieat-app#3167): global, append-only, no `user_id`. */
export interface ScreenTemplateRecord extends ScreenTemplate {
  created_by: string;
  created_at: string;
}

export type OnboardingExperimentStatus = "draft" | "running" | "stopped";

export interface OnboardingExperiment {
  id: string;
  /** Exactly one — two concurrent experiments in a language would edit the same served object. */
  lang: Lang;
  status: OnboardingExperimentStatus;
  rules: OnboardingExperimentRules;
  variants: OnboardingVariant[];
  created_by: string;
  created_at: string;
  started_at: string | null;
  stopped_at: string | null;
  /** The optimistic-write revision: every draft update carries the value it read, and a second
   * writer between that read and the put gets false rather than silently winning the row. */
  revision: number;
}

/**
 * Who was enrolled in what — one row per (user, experiment), written on first eligibility and
 * never recomputed: the targeting inputs drift (local hour, region, a language switch), and a user
 * who opened onboarding at 23:00 keeps their variant at 09:00. `variant_id` is the assigned
 * revision's `version` — so a funnel join on `content_version` can say "assigned X, actually saw Y"
 * (the fell-back-to-compiled-copy count) rather than hiding it.
 */
export interface OnboardingAssignment {
  user_id: string;
  experiment_id: string;
  /** The assigned variant's content `version`. */
  variant_id: number;
  assigned_at: string;
}

/** One served template revision, by key and version. */
export interface TemplateRef { template: string; version: number }

/**
 * What `GET /v1/onboarding` served one account (ieat-app#3194): the content revision, the language,
 * the surface and, per slot, the template revision that replaced that beat (`{}` for none). A repeat
 * of the account's LATEST serving moves its `lastServedAt`; anything else is a new row, so A, B, A
 * reads as three servings.
 */
export interface OnboardingServed {
  contentVersion: number;
  lang: Lang;
  surface: OnboardingSurface;
  screens: Partial<Record<TemplateSlot, TemplateRef>>;
  /**
   * The experiment and arm this serving was (ieat-app#3401), as `GET /v1/onboarding` answered it —
   * stored so later events name the same assignment rather than re-deriving one from whatever
   * experiment happens to still be running. Null when the live flow was served.
   */
  experiment?: { id: string; arm: string } | null;
}
export interface OnboardingServedRecord extends Omit<OnboardingServed, "experiment"> {
  /** First served, ISO. */
  servedAt: string;
  lastServedAt: string;
  /** The served experiment's id, or null on a live-flow serving. */
  experimentId: string | null;
  /** The served arm's label — the variant's content version as text — or null. */
  arm: string | null;
}

/** One arm's numbers in an experiment's funnel, grouped by the assigned variant. */
/** One arm's count at one place (`onboardingExperimentPlaces`). `place` is raw event data. */
export interface OnboardingExperimentPlaceRow extends FunnelRowCounts {
  variant_id: number;
}
type FunnelRowCounts = FunnelAggregate["rows"][number];

export interface OnboardingExperimentFunnelRow {
  variant_id: number;
  /** Users holding this assignment — the intention-to-treat denominator. */
  assigned: number;
  /** Onboarding runs those users started. */
  sessions: number;
  /** Runs that reached the end. */
  completed: number;
  /** Users whose run completed — the intention-to-treat numerator, counted per assignment and
   *  not per session, so a restart cannot inflate it. */
  completed_users: number;
  /** Runs that rendered a different revision than assigned — the fell-back count. */
  fell_back: number;
  /** Assigned users whose earliest grant clock is at or after the assignment (ieat-app#3196). */
  paid: number;
  /** The run counts by the events' stamped surface; a row from before the column is `app`. */
  by_surface: Record<"app" | "web", ExperimentSurfaceCounts>;
}

export interface ExperimentSurfaceCounts {
  sessions: number;
  completed: number;
  completed_users: number;
  fell_back: number;
}

/**
 * What a store may be built with. Both implementations take the same options and mean the same
 * thing by them, because a lifetime that differs between them is a lifetime the tests do not cover.
 */
export interface StoreOptions {
  /**
   * How long a bearer token survives WITHOUT BEING USED. Defaults to `DEFAULT_SESSION_TTL_MS`.
   * See `auth/tokens.ts` for why it is idle time and not absolute age.
   */
  sessionTtlMs?: number;
  /**
   * The clock, injectable so a test can reach an expiry that is six months away in production.
   * Everything time-dependent in a store reads from here rather than calling `Date.now()` directly
   * — including the values it writes, so an injected clock governs both sides of a comparison.
   */
  now?: () => number;
  /**
   * Documents a row already holds, for a test that must start from what an OLDER SERVER wrote.
   *
   * MEMORY STORE ONLY, and deliberately typed `unknown`: the shapes it exists to reproduce are the
   * ones no current type describes — a bare `OnboardingContent` from before #358 gave the row a
   * language dimension, a `NotificationCopy` missing a message a later build added, a message a
   * NEWER build wrote that this one has never heard of. Those are exactly the rows whose handling
   * has to be tested, and none of them can be written through `putOnboardingContent` any more, now
   * that the store merges one language at a time instead of taking a document whole.
   *
   * It is not on the port and Postgres ignores it. Seeding a real database would be a migration
   * fixture, which is a different thing and belongs in a different test.
   */
  seed?: { onboardingContent?: unknown; notificationCopy?: unknown };
  /**
   * Upper bound on the connection pool, for the implementations that have one.
   *
   * Stated rather than inherited from the driver. Postgres refuses at `max_connections` (100 in the
   * shipped image) with "sorry, too many clients already", which arrives as a FATAL on a connection
   * the app was in the middle of using — so the failure is not "the pool is busy", it is requests
   * dying. A number here is one that can be reasoned about against that limit; a driver default is
   * one that changes when the driver does.
   */
  maxConnections?: number;
}

/**
 * What an account is allowed to be.
 *
 * SERVER STATE, and deliberately not in `shared`: the phone has no use for the word, and a
 * type both sides import is a type the client eventually sends. It is also deliberately NOT a
 * field on `Profile` — see `roleOf` below.
 */
export type Role = "user" | "admin";

/**
 * One account as the admin's list shows it (#374).
 *
 * RAW, and computing nothing. Whether an entitlement is LIVE is `entitlementLive`'s answer and the
 * engine's to ask — a store that decided it here would be a second definition of "paid", and the
 * panel and the refusal would eventually disagree about one account.
 */
export interface AdminUserRow {
  userId: string;
  createdAt: string;
  onboardedAt: string | null;
  /** Every provider linked to the account, oldest link first. `device` is an anonymous install. */
  providers: Provider[];
  /** The address the oldest identity carrying one vouches for, or null. */
  email: string | null;
  /** What the account has bought, or null. Read `entitlementLive` for whether it is live. */
  entitlement: StoredEntitlement | null;
  /** The referral week's end (`Store.bonusUntil`) and the days banked behind a subscription (`Store.bankedDays`) — `referralBonusEnd` makes them the third input `entitlementLive` takes. */
  bonusUntil: string | null;
  bankedDays: number;
  /** The analyses the admin granted this account, or null when none was. */
  freeAnalyses: number | null;
  /** Analyses of BOTH scopes on the day asked for. */
  analysesToday: number;
  /** Every analysis this account has ever spent. The number a grant is spent against. */
  spent: number;
  /** The most recent use of any of this account's sessions, or null if it has never held one. */
  lastSeen: string | null;
  /** `users.staff`. */
  staff: boolean;
  /** `users.push_daily_max`: the account's own bound on sends a local day, or null. */
  pushDailyMax: number | null;
  /** `users.push_offers_at` is set: the account may be sent promotional pushes. */
  pushOffers: boolean;
  /** `users.channel` — the latest channel the app reported — and `users.channel_first`, the first. Null before a build sent one. */
  channel: DistributionChannel | null;
  channelFirst: DistributionChannel | null;
}

/**
 * The admin date-range control, resolved (ieat-app#2776): two UTC instants, BOTH ends inclusive,
 * and either may be null — "unbounded on that end", which is what All time sends for both.
 * `?days=N` maps to `{from: now − N·24h, to: now}` at the route; a store never re-derives `days`
 * itself. A range where `from` is after `to` is a legal ask that reads as empty, never an error.
 */
export interface AdminRange {
  from: Date | null;
  to: Date | null;
}

/** What the admin's list was asked for. */
export interface AdminUserQuery {
  /**
   * An exact address or an id PREFIX. Anything else matches nothing.
   *
   * Never a substring and never a `LIKE '%…%'`: both are a scan of every account on the box that
   * serves the app, and the questions this exists for — "which account is this support email",
   * "is this the id in the crash report" — are both answered by an index seek.
   */
  q?: string;
  limit: number;
  /** The last row of the previous page, opaque. Keyset, never an offset — see the contract test. */
  cursor?: string;
  /** The instance's today, in its own timezone. Passed in, because a store has no calendar. */
  today: string;
  /** Sign-up bounds (#2776): `created_at` inside both, inclusive. Null or absent leaves an end open. */
  from?: Date | null;
  to?: Date | null;
  /** Only accounts whose latest `channel` is this one; `unknown` is "none reported". Absent: all. */
  channel?: DistributionChannel | "unknown";
}

export interface AdminUserPage {
  rows: AdminUserRow[];
  /** Null when this was the last page. */
  nextCursor: string | null;
}

/** Nothing may ask for a bigger page than this, whatever it passes. */
export const ADMIN_USER_PAGE_MAX = 200;

/**
 * THE tester definition (ieat-app#2899): an account whose app last reported a TestFlight or
 * development build, or whose latest grant came from RevenueCat's sandbox. The funnel and paid
 * conversion leave testers out by default; the experiment numbers always. Postgres holds the same predicate once, as the
 * generated column `users.tester`; the memory store calls this.
 */
export const isTester = (channel: DistributionChannel | null, sandbox: boolean): boolean =>
  channel === "testflight" || channel === "dev" || sandbox;

/**
 * The longest window the metrics may cover, whatever is asked for.
 *
 * Just over a year, so "the same week last year" is reachable and a runaway parameter is not a scan
 * of a table that only grows.
 */
export const ADMIN_METRICS_MAX_DAYS = 400;

export interface AdminMetricsQuery {
  /**
   * How many days back, ending today. Bounded by the caller AND by the implementation.
   * Read only when NEITHER of `from`/`to` is present — a `?days=N` still means the N instance-days
   * ending today, because every column this reports on IS a day (`analyses.date` carries no
   * instant). The range control's explicit window goes through `from`/`to` instead (#2776).
   */
  days?: number;
  /**
   * Instant bounds, both inclusive — each mapped to the instance-zone day it lands on BEFORE any
   * counting, so `to` covers its whole day and `from` covers all of its own. `to` null or absent
   * means today; `from` null means the maximum window. Present — even as nulls — is what says
   * "range mode"; with both absent this method reads `days` exactly as it always has.
   */
  from?: Date | null;
  to?: Date | null;
  /** The instance's today. A store has no calendar. */
  today: string;
  /** The instance's zone, for turning `users.created_at` into the same day `analyses.date` is. */
  timezone: string;
}

/** One day, on the instance's own calendar. */
export interface AdminDay {
  date: string;
  /** Accounts created that day — every account, including the anonymous ones a device auth mints. */
  signups: number;
  /** Accounts that FINISHED onboarding that day. A signup is not a user of anything yet. */
  activations: number;
  /** Analyses spent that day, both scopes — what the bill counts. */
  analyses: number;
  /**
   * What the provider said that day's analyses cost, in US dollars, or null when it priced none.
   * A FLOOR whenever `unpriced` is not zero. Never a local price table (#484).
   */
  costUsd: number | null;
  /** Analyses that day with a call the provider did not price — a timeout, an error, or before #484. */
  unpriced: number;
}

/**
 * How many accounts came back, and what "came back" is allowed to mean.
 *
 * IT MEANS "SPENT AN ANALYSIS", and that is narrower than opening the app. It is also the only
 * thing this database can answer historically: `tokens.last_used_at` is slid forward on every
 * request and keeps only the LAST one, so it cannot say what happened on somebody's second day.
 * `analyses` has a row per billed call with the day on it, which is a trace that survives.
 *
 * `eligible` is the accounts that COULD have come back — created inside the window and at least N
 * days ago. Reporting a rate without it would count yesterday's signups as people who did not
 * return, which drags every number down as the product grows.
 */
export interface AdminReturn {
  eligible: number;
  returned: number;
}

export interface AdminMetrics {
  days: AdminDay[];
  d1: AdminReturn;
  d7: AdminReturn;
  /**
   * How fast the photo turn answers, across the window: `queue` is receipt-to-analyzer-call,
   * `firstItem` is call-to-first-item (null on rows that never streamed one — the JSON path),
   * `total` is call-to-answer. `n` is rows carrying any timing at all; percentiles are null
   * when nothing in the window carries that leg.
   */
  latency: { n: number; queue: Percentiles; firstItem: Percentiles; total: Percentiles };
}

/** A pair of percentiles, or nulls when the window held nothing to order. */
export interface Percentiles { p50: number | null; p95: number | null }

export interface Store {
  // ── Identity ───────────────────────────────────────────────────────────────────────────────
  /** Find or create the user behind a device id. Returns whether the row was created. */
  upsertDeviceUser(deviceId: string, lang: Lang): Promise<{ userId: string; created: boolean }>;
  /** Create a bare account with no device — a user who signed in with Apple/Google on a fresh install. */
  createUser(lang: Lang): Promise<string>;
  /**
   * Mint a bearer token for a user, and return it.
   *
   * This is the ONLY moment the token exists in a readable form on this side of the wire. What the
   * store keeps is `hashToken()` of it — see `auth/tokens.ts` — so nothing that can read the
   * database, a dump, or a backup can present a token back.
   *
   * `ttlMs` is THIS token's idle lifetime, and it is stored on the row. Absent means the store's
   * own `sessionTtlMs`, which is what the phone gets. The browser's bearer passes
   * `BROWSER_SESSION_TTL_MS` (#407): it is re-minted from the session cookie on every page load,
   * so six idle months would be a credential nobody needs outliving the tab it was made for — and
   * it is minted on the origin that also serves the admin.
   *
   * `parentToken` is the session the new token is minted FROM — the `/start` cookie behind a
   * browser bearer. The store keeps `hashToken()` of it, never the token, and it is what "Sign
   * out of this browser" (calodex_app#5534) follows: the session ends, and every token minted from it
   * ends with it. Absent is a token that belongs to nobody else — a phone's, or the cookie's own.
   */
  issueToken(userId: string, ttlMs?: number, parentToken?: string): Promise<string>;
  /**
   * Resolve a bearer token to a user id, or null. The ONLY way a request becomes a userId.
   *
   * Null covers three cases the caller must NOT be able to tell apart: never issued, revoked, and
   * idle past its lifetime. All three mean "not authenticated", and a caller that could distinguish
   * them would be an oracle for which tokens have ever existed.
   *
   * A successful lookup slides the token's deadline forward, so a session in daily use never
   * expires and one on a phone nobody opens again does.
   */
  userIdForToken(token: string): Promise<string | null>;
  /** Drop one token. Sign-out — the account and its data are untouched. */
  revokeToken(token: string): Promise<void>;
  /**
   * Delete every token that is past its idle lifetime. Returns how many went.
   *
   * Called at startup and again whenever a token is issued, which is rare enough to be free and
   * frequent enough to keep the table bounded without a scheduler this process does not have.
   * Expired rows are already refused by `userIdForToken`; this is about not keeping a row that
   * names a user and a login time for years after it stopped meaning anything.
   */
  pruneExpiredTokens(): Promise<number>;

  // ── Federated identities ───────────────────────────────────────────────────────────────────
  /** The account behind a verified `(provider, subject)`, or null. */
  userIdForIdentity(provider: Provider, subject: string): Promise<string | null>;
  /**
   * The same row, plus WHEN it was linked.
   *
   * `linked_at` is what makes a revocation orderable. Apple's notifications carry no expiry and its
   * deliveries are not ordered, so the only thing separating "this user just revoked" from "this is
   * a copy of a message about a link that has since been replaced" is whether the event predates
   * the link it names. Same rule as `putEntitlement` and `weight_measured_at`: apply an event only
   * when it is newer than what is stored.
   */
  identityFor(
    provider: Provider,
    subject: string,
  ): Promise<{ userId: string; linkedAt: string; email: string | null } | null>;
  /** Attach a verified identity to an account. Unique on `(provider, subject)`. */
  addIdentity(userId: string, provider: Provider, subject: string): Promise<void>;
  /**
   * Attach an identity to `userId` EVEN IF another account holds it, and say which happened.
   *
   * `addIdentity` refuses that, deliberately: a verified subject arriving from a provider belongs
   * where it already is, and repointing it would hand one person another's diary. This is the one
   * identity that is not like that. A `telegram` link is made by spending a pairing code, so a
   * person can be talked into making one onto SOMEBODY ELSE'S account — and until they can move it
   * back, that stranger keeps receiving their photos. Moving needs both halves at once: control of
   * the Telegram account and a code minted inside an authenticated session of the account it moves
   * to. Only `linkTelegram` calls this.
   *
   * IT NEVER DELETES AN ACCOUNT, which is what separates it from `removeIdentity`. That one erases
   * an account when it takes its last way in, and here the account losing the identity is not the
   * one asking: an account can be Telegram-only (a web sign-up whose Apple identity was revoked),
   * and a stranger's move must not take its diary with it.
   *
   * ONE STEP, under the same lock `removeIdentity` takes, so a concurrent move or removal cannot
   * interleave between reading who holds it and writing who holds it now.
   */
  moveIdentity(userId: string, provider: Provider, subject: string): Promise<"linked" | "moved">;
  /**
   * Record the address the provider vouched for on an identity this account already holds.
   *
   * SEPARATE FROM `addIdentity` because the address does not arrive with the link. Apple sends one
   * only on the FIRST authorization ever, and every account that signed in before the scope was
   * requested is already linked — so the only chance to store theirs is a later sign-in, which
   * takes the `switched` or `already` path and adds no identity at all. Google sends one every
   * time, which is also how a changed address catches up.
   *
   * SCOPED BY `userId` like every other write here. The subject comes out of a verified token and
   * the account comes out of the session; a row whose account disagrees is somebody else's, and
   * this writes nothing to it. A subject that is not linked at all is likewise a no-op — this
   * never creates an identity.
   *
   * Never called with an absent address: a returning Apple user's token carries none, and writing
   * that over a stored one would erase the only thing this column is for.
   */
  setIdentityEmail(
    userId: string,
    provider: Provider,
    subject: string,
    email: string,
  ): Promise<void>;
  /**
   * Detach one identity from one account AND delete the account when that was the last way into
   * it — as one atomic step. Idempotent, and SCOPED BY `userId` like every other write here.
   *
   * A WAY IN IS `signsIn`, not any row at all. `telegram` mints no session, so an account left
   * holding only that one is an account no login path can reach and this path can no longer erase;
   * it is deleted here like any other last-identity removal, and the transport goes with it.
   *
   * The scope is not decoration. This is reached from Apple's server-to-server notification, where
   * the subject arrives in a signed message rather than from a session — the caller resolves the
   * account from that subject and passes both, so a row can only ever be removed by the account
   * that owns it.
   *
   * THE DELETION IS HERE RATHER THAN IN THE ENGINE because "is anything else still linked" is a
   * read, and a read followed by a separate delete is two deliveries away from erasing an account
   * somebody can still reach: one removes the Apple row, the other then sees a single remaining
   * row, assumes it is the one it came to remove, and deletes a user whose device identity was
   * working. Asked as one step, the condition is "no identities at all", which no interleaving can
   * make wrong.
   *
   * `not-found` means the row was already gone — a concurrent delivery got there first. Nothing is
   * deleted in that case, and that guard is load-bearing: an account can legitimately hold zero
   * identities for a moment, and a conditional delete that ran anyway would erase it.
   *
   * ONE STEP MEANS A LOCK, not just a transaction. Postgres runs this at READ COMMITTED, where
   * every statement takes a fresh snapshot, so two removals of DIFFERENT rows on one account each
   * see the other's row and neither deletes the account — leaving one with no identity at all,
   * which no login path can reach and no deletion path can erase. The implementation takes the
   * account row `for update` first, which serialises those and also blocks a sign-in linking a
   * second provider from landing inside. A contract test runs two removals at once; the memory
   * store passed it for free and Postgres did not.
   */
  removeIdentity(
    userId: string,
    provider: Provider,
    subject: string,
  ): Promise<"removed" | "account-deleted" | "not-found">;
  /**
   * End ONE browser session: the cookie's token, every bearer minted from it, and this account's
   * bearers that carry a browser lifetime with no parent — minted before the link existed, and
   * indistinguishable from one this browser owns. A bearer of another browser in that shape goes
   * with them: its tab re-mints from its own cookie on the next 401, writes included, so the cost
   * is one round trip — where keeping it would be a live credential the sign-out failed to end.
   *
   * The phone, the other browsers' sessions and every other account are untouched; "sign out
   * everywhere" is `revokeTokensFor`. Scoped by `userId` like every other write, and ending a
   * session that is already ended ends nothing more.
   */
  revokeBrowserSession(userId: string, token: string): Promise<void>;

  /**
   * Drop every token of one account. Sign-out on every device the person ever used.
   *
   * `revokeToken` ends one session because someone pressed a button in it. This ends all of them
   * because the account's right to be signed in has been withdrawn — which is what revoking Sign
   * in with Apple means, and Apple's own guidance for receiving that notification.
   */
  revokeTokensFor(userId: string): Promise<void>;
  /** What is linked to this account — for the settings screen, and for the merge guard. */
  listIdentities(userId: string): Promise<{ provider: Provider; linkedAt: string }[]>;
  /**
   * The SUBJECT this account holds at one provider, or null (#246).
   *
   * SEPARATE FROM `listIdentities` for the same reason `emailForUser` is: that one feeds
   * `/v1/auth/identities`, which the APP reads, and a subject added to it is a provider's opaque
   * account id shipped to a phone that has no use for one. This is read on the server only, by the
   * unlink route, and only so that `removeIdentity` can be handed a subject the SERVER resolved —
   * the alternative being a subject out of a request body, which is the one thing that route may
   * never do.
   */
  identitySubject(userId: string, provider: Provider): Promise<string | null>;
  /**
   * THE ONE READ IN THIS PORT THAT IS NOT SCOPED TO A USER (#374). The admin's list of accounts.
   *
   * `AGENTS.md`: every read is scoped by a `userId` resolved from credentials. This one is not, and
   * that is why it has a name of its own rather than a relaxed `WHERE` on something the product
   * already calls — the widening is visible in this interface, proven by its own contract tests,
   * and reachable only from `adminRoutes`, which answers 404 to an account without the role.
   *
   * READ-ONLY, newest first, bounded by `ADMIN_USER_PAGE_MAX` whatever is asked for.
   */
  adminListUsers(query: AdminUserQuery): Promise<AdminUserPage>;
  /**
   * The account's sign-in address, or null — the oldest identity that carries one.
   *
   * SEPARATE FROM `listIdentities` ON PURPOSE, and it must stay separate. That one feeds
   * `/v1/auth/identities`, which the APP reads: adding an `email` field to it would put the address
   * on a phone, and the settings screen ships a promise that the address runs the account and
   * nothing else. This is read on the server by two callers: `/start`, where only its ANSWER — a
   * two-letter country code the user is about to be shown as an option — leaves the process, and
   * the Telegram connector, which sends it MASKED to its first letter (`maskAddress`) so that a
   * person who connected the wrong account can see that it is the wrong one.
   */
  emailForUser(userId: string): Promise<string | null>;

  // ── Pairing codes ──────────────────────────────────────────────────────────────────────────
  //
  // A short-lived credential an authenticated app session mints so that a BROWSER can be handed an
  // ordinary session on the same account. It is not an identity and it never becomes one: nothing
  // here creates a user, links a provider, or merges anything.
  //
  // Stored as a HASH, for the reason `auth/tokens.ts` gives about tokens — the nightly dump leaves
  // this box, and a column holding the eight characters a person types would make that file a way
  // into every account that is pairing right now.

  /**
   * Hold `codeHash` for `userId` until `expiresAt` (epoch ms), replacing whatever that account had.
   *
   * ONE LIVE CODE PER ACCOUNT is the point of the replacement, not an optimisation: a person who
   * presses the button twice because the first code did not arrive should be left with exactly the
   * code in front of them, and the one they walked away from should stop working immediately.
   *
   * Sweeps every expired row on the way through — the lazy sweep `issueToken` does, and for the
   * same reason: minting is rare, and this process has no scheduler.
   */
  putPairingCode(userId: string, codeHash: string, expiresAt: number): Promise<void>;
  /**
   * Spend a code: delete the row and return the account it named, or null.
   *
   * ONE GUARDED DELETE, like `dropPending`. Reading the row and then deleting it would be two
   * statements a second redemption can interleave between, and the thing being handed out twice is
   * a session on somebody's account.
   *
   * Null covers three cases the caller must not be able to tell apart: never minted, already
   * spent, and expired. An expired row is DELETED as it is refused, so a clock that moves backwards
   * cannot make it live again.
   */
  claimPairingCode(codeHash: string): Promise<string | null>;

  // ── Connected assistants (#1180, docs/mcp.md) ────────────────────────────────────────────────
  //
  // Credentials of their OWN, never rows in `tokens`: an assistant's token must open nothing under
  // `/v1`, and an app session must open nothing at `/mcp`. Every secret crosses this port as its
  // `hashToken()` and is stored as nothing else.

  /** Keep one authorization code. Sweeps every expired one on the way, as `putPairingCode` does. */
  putMcpCode(userId: string, codeHash: string, code: McpCode): Promise<void>;
  /** Spend a code: one guarded delete, so one caller wins. Null for unknown, spent and expired alike. */
  spendMcpCode(codeHash: string): Promise<(McpCode & { userId: string }) | null>;
  /** Open a connection with its first pair of tokens. Returns its id. */
  openMcpConnection(userId: string, grant: McpGrant, tokens: McpTokenPair): Promise<string>;
  /**
   * Replace a refresh token. The presented one is marked spent, not deleted, so its reuse can be
   * recognised: within `graceMs` of being spent it is a client that lost the answer and is served;
   * after that it is a stolen copy, and the whole connection goes. Of the successors such a repeat
   * leaves, only one goes on: its first use spends the others. Null is a refusal.
   */
  refreshMcpConnection(
    refreshHash: string, clientId: string, tokens: McpTokenPair, graceMs: number,
  ): Promise<McpAccess | null>;
  /** Resolve an ACCESS token. The only way a request at `/mcp` becomes a userId. */
  mcpAccess(accessHash: string): Promise<McpAccess | null>;
  /** The account's connections that can still be used, newest first. */
  mcpConnections(userId: string): Promise<McpConnectionRow[]>;
  /** Scoped. False when the id is not one of this account's. */
  revokeMcpConnection(userId: string, connectionId: string): Promise<boolean>;
  /** Every connection of the account, for a sign-out everywhere. */
  revokeMcpConnections(userId: string): Promise<void>;
  /** End the connection a token of either kind belongs to, when `clientId` holds it. */
  revokeMcpToken(tokenHash: string, clientId: string): Promise<void>;
  /** Delete expired codes and tokens, and connections with no token left. Returns connections removed. */
  pruneMcp(): Promise<number>;

  // ── Undoing an assistant's change (#1180) ───────────────────────────────────────────────────
  //
  // A copy of one meal as it was, for a change made over MCP and for no other. It hangs off the
  // connection, so a disconnect and an account deletion take it with them, and `deleteMeal` (the
  // app's own delete) drops every copy of that meal: what a person deletes there is gone.
  /** Copy the meal and its photos, and delete it, as one write. False when there is no such meal. */
  deleteMealForUndo(userId: string, mealId: string, undo: UndoTicket): Promise<boolean>;
  /** The copy, while it is live and only for the connection that made the change. */
  mealUndo(userId: string, connectionId: string, undoId: string): Promise<MealUndo | null>;
  /**
   * Put a deleted meal back with its photos, and spend the copy, as one write. Its version is one past
   * the copy's: a phone that saw the meal before must read this one as newer. Null when the copy is
   * gone or a meal with that id exists.
   */
  restoreDeletedMeal(userId: string, connectionId: string, undoId: string, verdicts: MealRecord["verdicts"]): Promise<MealRecord | null>;
  /** Drop the copies past their time, whoever they belong to; how many went. */
  pruneMealUndo(): Promise<number>;

  // ── Email sign-in codes ──────────────────────────────────────────────────────────────────────
  //
  // The six-digit code that IS the `email` provider's credential (#569). Same rule as pairing
  // codes and tokens: the column is `code_hash` and there is no column holding the digits, so a
  // dump names the addresses codes were sent to without letting its reader spend one.
  //
  // Rows belong to NO account — an email row names an address, and the account is what a
  // successful spend resolves to — so the table carries no `user_id`, is not in `RLS_TABLES`, and
  // both methods are "unscoped". That is not a loosening of the per-user rule: there is nothing
  // per-user here to scope by.

  /**
   * Hold `codeHash` for `email` until `expiresAt` (epoch ms), superseding every live code the
   * address already had. Returns null on accept, or the seconds the caller should wait when the
   * send is refused.
   *
   * TWO REFUSALS, decided inside the statement and not by a read the caller did first — sends
   * racing the same address must not both slip under the cap: at most `limits.perHour` sends per
   * recipient inside the trailing hour (0 disables it), and none inside `limits.resendSec` of the
   * previous one.
   *
   * SPENT ROWS ARE KEPT — `used_at` marks the verified, the burnt and the superseded — because
   * the hour's sends are counted from them. Deleting on supersede would let a resend loop mail
   * one mailbox without bound, and forgetting a burn would let the attacker mint tries forever.
   */
  putEmailCode(
    email: string,
    codeHash: string,
    expiresAt: number,
    limits: { perHour: number; perDay: number; resendSec: number },
  ): Promise<number | null>;

  /**
   * Try `codeHash` against `email`'s live code. `"ok"` consumed it (single use), `"wrong"` did
   * not match — and the `maxAttempts`-th wrong burns the row with that attempt — `"dead"` means
   * no live row at all: expired, used, burnt, superseded, or never sent. One answer for all of
   * those is deliberate.
   *
   * The hash COMPARISON is the store's, through `auth/timingsafe.ts` — the presented hash is
   * never trusted into the WHERE clause's truth, only into the constant-time compare.
   */
  spendEmailCode(email: string, codeHash: string, maxAttempts: number): Promise<"ok" | "wrong" | "dead">;
  /**
   * Move everything owned by `fromUserId` onto `intoUserId`, then delete the empty account.
   * Returns the number of meals moved (photos move with their meals), `"gone"` when
   * `fromUserId` no longer exists (a parallel merge won, or an earlier attempt merged and then
   * failed after it), `"into-gone"` when `intoUserId` no longer exists — it was resolved before
   * the call and deleted in between, so the caller's answer for it is stale and it should
   * resolve again — or `"not-anonymous"` when it gained a sign-in identity since the caller's
   * check. On every refusal nothing is written. `overlay` is applied to `intoUserId` in the same
   * transaction, and only when the merge goes ahead.
   *
   * Called in exactly one situation: an ANONYMOUS session signs in with an identity that already
   * has an account. Merging two real accounts is a different problem and is not attempted — the
   * engine checks that first and the store re-checks it under the row lock.
   */
  mergeUsers(
    fromUserId: string, intoUserId: string, overlay?: ProfilePatch,
  ): Promise<number | "gone" | "into-gone" | "not-anonymous">;
  /**
   * Un-spend the code `spendEmailCode` just consumed, because the sign-in it was spent for failed
   * before it landed. Only a code that is used, unexpired, and whose hash matches; the attempt it
   * cost is given back. CALL IT ONLY AFTER `spendEmailCode` returned "ok" for the same hash: the
   * store cannot tell a spent code from one burnt by wrong guesses, and would revive either.
   */
  restoreEmailCode(email: string, codeHash: string): Promise<void>;
  /**
   * Take back the send `putEmailCode` just admitted, because its mail never left (calodex_app#3917).
   * The row goes, so it holds neither the resend window nor one of the hour's or the day's sends,
   * and the codes that send superseded come back: a code already delivered stays spendable. Only
   * the address's LIVE row with this hash is taken; a code spent, burnt or superseded since is not.
   * Deleting is safe here where it is not on supersede, because nothing reached the mailbox.
   */
  unsendEmailCode(email: string, codeHash: string): Promise<void>;

  // ── The role ───────────────────────────────────────────────────────────────────────────────
  //
  // #391a. The admin is becoming something an account carries rather than a shared secret typed
  // into a box, and these three are the whole of what the store knows about it.
  //
  // IT IS NOT PART OF `Profile`, and that is structural rather than stylistic. Postgres allowlists
  // the columns `patchProfile` may write; the memory store writes every key it is handed. A role
  // on the profile object would therefore be settable by a PATCH on one implementation and refused
  // on the other — a divergence in the one direction that matters. Keeping it out of `Profile`
  // means neither can write it, and a contract test says so.

  /** The account's role, or null if there is no such account. Never `undefined`. */
  roleOf(userId: string): Promise<Role | null>;
  /**
   * Grant or revoke, idempotently. `false` means there is no such account — nothing was created.
   *
   * A grant is an OUT-OF-BAND act: the caller is the boot-time bootstrap reading a UUID from
   * configuration, never a request. Nothing reachable from the network calls this.
   */
  setRole(userId: string, role: Role): Promise<boolean>;
  /**
   * Whether any admin exists at all.
   *
   * This is what lets the admin surface keep the property its shared-token version had: with
   * nobody holding the role, every path under it answers 404 rather than 403, because "there is an
   * admin and you cannot have it" is information. Deleting the last admin switches the surface off.
   */
  hasAdmin(): Promise<boolean>;
  /** Whether the account is staff (`users.staff`): a test send may reach it and `staffOnly` selects it. False for no such account. */
  isStaff(userId: string): Promise<boolean>;
  /** Set or clear the flag, idempotently. `false` means there is no such account. Admin surface only. */
  setStaff(userId: string, staff: boolean): Promise<boolean>;
  /** The profile languages of accounts flagged staff — a `staffOnly` campaign's copy owes these, and no more. */
  staffLangs(): Promise<string[]>;

  // ── Consent (S8) ───────────────────────────────────────────────────────────────────────────
  //
  // The sign-up screen's two boxes, stored as the dates they were ticked — EU consent needs the
  // date, so these are timestamps and null is "never given". NOT part of `Profile`, for the same
  // structural reason `role` is not: consent is not a plan input, and a `PATCH /v1/profile` must
  // not be able to write it. Postgres allowlists `PROFILE_COLUMNS`; the memory store checks the
  // same keys.

  /**
   * Record the consent a sign-up call carried.
   *
   * `terms` is the required consent; a call reaches this only having given it (the routes refuse
   * otherwise). `terms_accepted_at` is the FIRST acceptance and never moves — a later sign-in
   * carries the same consent again (continuing is the agreement now, ieat-app#2806), and a
   * re-agreement must not rewrite when they first agreed. `marketing` is the optional box and works one way only: a
   * tick sets `marketing_consent_at`, an unticked box leaves it alone — the absence of a tick on a
   * screen the box starts empty on is not a withdrawal, and a returning sign-in must not erase a
   * consent that already stands.
   */
  recordConsent(userId: string, consent: { terms: boolean; marketing: boolean }): Promise<void>;
  /**
   * Scoped. The "tips and offers" push opt-in: when it was turned on, or null (the default). Its own
   * column, deliberately NOT `marketing_consent_at`: that is the sign-up box, a different consent
   * with a different meaning, and neither may read or move the other.
   */
  pushOffersOf(userId: string): Promise<string | null>;
  /** Scoped. The account-wide notifications opt-out: when it was turned off, or null (allowed, the default). */
  pushOffOf(userId: string): Promise<string | null>;
  /** Scoped. Off stamps now unless already set; on clears it. */
  setPushOff(userId: string, off: boolean): Promise<void>;
  /** Scoped. On stamps now unless already set (the first moment stands); off clears it. */
  setPushOffers(userId: string, on: boolean): Promise<void>;
  /** Scoped. The per-meal reminder settings the account chose, or null while it never chose (the defaults apply). */
  mealRemindersOf(userId: string): Promise<MealReminders | null>;
  setMealReminders(userId: string, settings: MealReminders): Promise<void>;
  /** What is stored for the account, or null when there is no such account. For the audit surface and tests. */
  consentOf(userId: string): Promise<{ termsAcceptedAt: string | null; marketingConsentAt: string | null } | null>;

  // ── Profile ────────────────────────────────────────────────────────────────────────────────
  getProfile(userId: string): Promise<Profile | null>;
  patchProfile(userId: string, patch: ProfilePatch): Promise<Profile>;
  /**
   * Scoped. `restrictions` moves from exactly `from` to `to`; false when it is no longer `from`.
   * One column holds the diet and the medical answers, so a list composed from an older read must
   * not land over the other half (calodex_app#4899).
   */
  swapRestrictions(userId: string, from: readonly string[], to: readonly string[]): Promise<boolean>;

  // ── The paid tier ──────────────────────────────────────────────────────────────────────────
  //
  // Stored per user because that is what it is, and stored as the RESOLVED STATE rather than as a
  // log of store events. The question anything here ever asks is "is this account paid right now";
  // keeping the event history would be keeping a second, richer copy of something RevenueCat
  // already keeps properly, in a table nothing reads.
  //
  // It lives on the user row, so deleting an account deletes it with everything else. There is no
  // subscription row that outlives the person, which matters: the row would name an Apple
  // transaction belonging to somebody who asked to be erased.

  /** What this account has bought, or null when it has never bought anything. */
  getEntitlement(userId: string): Promise<StoredEntitlement | null>;
  /**
   * Record what a store event says, and answer whether it was applied.
   *
   * FALSE has two meanings and both are ordinary: there is no such user (RevenueCat can name an id
   * this server has never seen), or the stored state came from a LATER event than this one.
   *
   * Clearing the lifetime unlock carries one more condition, enforced in the same statement rather
   * than by the caller: it applies only when the stored unlock came from the SAME product. A
   * subscription's cancellation must not revoke something bought outright.
   *
   * That second guard is the important one. Webhook delivery is not ordered, so a cancellation
   * that was generated before a renewal can arrive after it, and applying it would revoke a
   * subscription somebody is paying for — silently, since nothing in the app says why. This is the
   * same rule `weight_measured_at` enforces for Apple Health: the newer MEASUREMENT wins, not the
   * later write.
   */
  putEntitlement(userId: string, patch: EntitlementPatch): Promise<boolean>;

  /**
   * A RevenueCat TRANSFER (#687): move the grants `fromUserId` holds onto `intoUserId` by
   * `planTransfer`, the one rule both stores apply. The source keeps its record (it did buy).
   * False, and nothing written, when either account does not exist or nothing moves. Never
   * creates a user.
   */
  moveEntitlement(fromUserId: string, intoUserId: string, eventAt: string): Promise<boolean>;

  // ── Acquisition and the RevenueCat event log (ieat-app#3196) ───────────────────────────────
  //
  // The paid tier above is resolved state; this is the history beside it, kept for analytics and
  // read by nothing that decides access. Both go with the account and move with a merge.

  /**
   * Append one RevenueCat delivery. Idempotent on the event id: true when written, false when the
   * id is already logged. `userId` is null, or names no account, for a delivery that is not about
   * one of ours — the row is still kept, owned by nobody. Never creates a user.
   */
  recordRevenueCatEvent(row: RevenueCatEventRow): Promise<boolean>;
  /** This account's logged deliveries, oldest event first. */
  revenueCatEventsOf(userId: string): Promise<RevenueCatEventRow[]>;
  /**
   * Promo-code conversion input, INTERNAL per (offer code, account) rather than an aggregate:
   * the engine — not a second store-side copy of the tier rule — decides which accounts are active.
   * `paid` is a priced RENEWAL or INITIAL_PURCHASE in the same RevenueCat environment at/after the
   * account's first event carrying that code. Only events in `environment` participate in the
   * cohort, the first-coded anchor and the payment proof.
   */
  promoStats(since: Date, environment: "PRODUCTION" | "SANDBOX"): Promise<PromoStatsAccountRow[]>;
  /** Where this account came from, or null when nothing has said. */
  acquisitionOf(userId: string): Promise<Acquisition | null>;
  /**
   * Record where this account came from. The guard is in the write: a stored AdServices answer is
   * never replaced, by anything; every other write replaces what is there. False when nothing was
   * written — that guard, or no such account.
   */
  putAcquisition(userId: string, acquisition: Acquisition): Promise<boolean>;

  /**
   * Hold this install's token for the server-side retry loop, pending until `expiresAt` (epoch ms;
   * Apple tokens live 24 h). The row id is `pendingAttributionId`, so sending the same token again
   * is idempotent. The token is never logged and is nulled by the terminal transition.
   */
  putPendingAttribution(userId: string, token: string, nextAttemptAt: number, expiresAt: number): Promise<void>;
  /** This account's held-token rows, oldest first. Internal retry state, never sent to a client. */
  pendingAttributionsOf(userId: string): Promise<PendingAttribution[]>;
  /**
   * Claim up to `limit` due pending rows across accounts for the retry loop: each gets a fresh
   * `claimId` and is not due again before `claimUntil` (epoch ms), which is also the lease after
   * which a crashed worker's row becomes claimable. Unscoped because the loop is cluster work;
   * it returns internal ids and tokens to the engine alone.
   */
  claimPendingAttributions(now: number, claimUntil: number, limit: number): Promise<PendingAttribution[]>;
  /**
   * Keep a still-pending claimed row for `nextAttemptAt`, incrementing its ask count and clearing
   * the claim. Guarded by `status = pending` and the claim id; false means another writer settled
   * or reclaimed it first.
   */
  reschedulePendingAttribution(userId: string, id: string, claimId: string, nextAttemptAt: number): Promise<boolean>;
  /**
   * Move a claimed row to `resolved`, `invalid` or `expired`, nulling the raw token in the same
   * guarded statement. The move must be listed in `PENDING_ATTRIBUTION_TRANSITIONS`; false is a
   * late or illegal write.
   */
  settlePendingAttribution(
    userId: string, id: string, claimId: string, outcome: Exclude<PendingAttributionStatus, "pending">,
  ): Promise<boolean>;
  /**
   * Settle the row for a token the server has just asked about in the requesting call itself, before
   * any retry-loop claim exists. Guarded by `status = pending`; false means the loop or another
   * request already moved it. The token is the lookup key and is never logged.
   */
  settlePendingAttributionByToken(
    userId: string, token: string, outcome: Exclude<PendingAttributionStatus, "pending">,
  ): Promise<boolean>;
  /**
   * The visitor's answer to the /start consent banner (ieat-app#3621), written when /start mints
   * this account, whenever its signed-in visitor answers or resets the banner, and at a sign-in (a
   * Decline always, an Accept only onto null): true accepted, false declined or withdrawn, null
   * never asked. In a merge a Decline on either side wins and a lone answer carries over. Not on `Profile`, so no PATCH
   * writes it. Read by the RevenueCat webhook before a web purchase is forwarded to AppsFlyer.
   */
  webAttributionConsentOf(userId: string): Promise<boolean | null>;
  setWebAttributionConsent(userId: string, consented: boolean): Promise<void>;
  /**
   * A sign-in's answer, in one guarded statement: a Decline is always written, an Accept only onto
   * an account that holds null. The value the account holds afterwards, or null for no such user.
   */
  adoptWebAttributionConsent(userId: string, accepted: boolean): Promise<boolean | null>;

  /**
   * The account a sign-in merged `userId` into, or null when it was never merged away (#2694).
   * RevenueCat keeps naming the anonymous id it was configured with, so every delivery after the
   * merge (a renewal, a cancellation, a late purchase) names an account that no longer exists.
   * Written by `mergeUsers`, forgotten when the survivor is erased.
   */
  mergedInto(userId: string): Promise<string | null>;

  // ── Referrals (#899) ───────────────────────────────────────────────────────────────────────
  //
  // `users.referral_code` (unique, made with the account), `users.referred_by` (set ONCE),
  // `users.bonus_until` (the referral week — a third grant beside the two above, granted by this
  // server rather than bought, which is why it is not on `StoredEntitlement`: that record's
  // existence means "bought something"). None of the three is on `Profile`, so no PATCH reaches them.

  /** The referral week's end, or null when there has never been one. Past dates are returned as they are. */
  bonusUntil(userId: string): Promise<string | null>;
  /**
   * `users.referral_banked_days`: free days waiting behind a live subscription rather than dated —
   * a paying referrer's reward, an invited friend's week redeemed during one, or a free code's
   * days. They run from the subscription's end (`referralBonusEnd`); a new period written after a
   * lapse (`putEntitlement`) leaves only what the lapse did not use — whole days of it, so a
   * part-day lapse spends nothing of that day. A merge or transfer that leaves the row without a
   * live period turns the unused bank into `bonus_until` instead, and so does a subscription end
   * written already over but later than the moment the bank started to run — in all three the bank
   * gets the clock it runs from rather than running twice. 0 when none.
   */
  bankedDays(userId: string): Promise<number>;
  /**
   * Apply somebody's code to this account and credit ITS week in the same transaction. The guarded
   * statement sets `referred_by` only while it is still null, so two racing redemptions apply one;
   * `freeDays` then decides whether the days wait in the bank behind a live period or extend
   * `bonus_until`. The other answers are read after the guarded write found nothing to do, and
   * wrote nothing. The same statement refuses an account that has ever paid (`paid`), and stamps
   * `referred_at` — what `grantReferralWeek` compares a payment's time against.
   */
  redeemReferral(userId: string, code: string, days: number): Promise<RedeemOutcome>;
  /** A campaign code by its (upper-case) text, or null. */
  promoCode(code: string): Promise<PromoCode | null>;
  /** Create or replace a campaign code; `redeemed` is kept on a replace. */
  putPromoCode(c: Omit<PromoCode, "redeemed">): Promise<void>;
  /**
   * Insert a campaign code without replacing one. False means the code already exists; unlike
   * `putPromoCode`, nothing about the existing row changes. Admin creation uses this so a repeated
   * or mistyped command cannot silently rewrite a live campaign's terms.
   */
  createPromoCode(c: Omit<PromoCode, "redeemed">): Promise<boolean>;
  /** Every campaign code, ordered by code, each with its current redemption count. */
  promoCodes(): Promise<PromoCode[]>;
  /**
   * End a campaign code now by moving its expiry to `nowMs`, and answer the row after the write
   * (with its redemption count). Null means no such code. Already-expired rows are still written
   * to now: disable is deliberately idempotent because the schema keeps no separate active flag.
   */
  disablePromoCode(code: string, nowMs: number): Promise<PromoCode | null>;
  /**
   * Redeem a FREE or TRIAL code for this account: one guarded write that checks the end date and the cap
   * and records the redemption (one campaign redemption per account, ever — the primary key). Only for
   * FREE it also credits the days, and `freeDays` decides whether they wait in the bank behind a live
   * period or extend `bonus_until`. Racing redemptions of the last slot apply one. A TRIAL redeems the
   * account for its checkout link but grants nothing here. "gone" names an account that is not there —
   * merged away or deleted (#1342); the engine follows `mergedInto` once before answering.
   */
  redeemPromoCampaign(userId: string, code: string, nowMs: number): Promise<PromoRedeemOutcome>;
  /**
   * Whether THIS account holds the redemption of `code` (calodex#993). A trial code's checkout link
   * is honoured only for an account that redeemed it — otherwise the cap in `promo_redemptions`
   * counted nothing, and anybody guessing the code could bypass it. At most one row exists per
   * account ever, so user and code together name it exactly.
   */
  hasPromoRedemption(userId: string, code: string): Promise<boolean>;
  /**
   * The referrer's reward for `referredId`'s first paid period: record the grant (once per friend,
   * ever — the insert is `on conflict do nothing`; only a payment at or after `referred_at`, compared
   * inside that insert) and, only if it inserted, credit the REFERRER's days to the bucket the rule
   * below names. False when nothing was granted: nobody referred this account, or its referrer was
   * already paid for it.
   *
   * THE EARLIEST PAID PERIOD DECIDES. Deliveries are not ordered: a paid event OLDER than the one
   * the grant was made from re-sizes it to its own length and transaction, moving the referrer's
   * week by the difference (never below now), in one guarded update — `event_at > eventAt`, not
   * revoked. That is a `true` too. And one store subscription (`originalTransactionId`, unique when
   * not "") earns one grant, whichever account it lands on.
   *
   * WHERE THE DAYS GO: to `referral_banked_days` when the referrer's subscription is live at the
   * grant, else to `bonus_until` from now. The grant records which, and every later move (re-size,
   * revoke, void) is made in that bucket.
   *
   * A PAYMENT FROM BEFORE `referred_at`, or after a refund of the friend arrived first, VOIDS the
   * friend for good: with no grant, a revoked row of 0 days takes the key; with one, it is revoked.
   * `eventAt` is when the paid PERIOD began (`purchased_at_ms`, else the event's own stamp).
   * `referredId` comes from a verified webhook delivery, never from a client.
   */
  grantReferralWeek(
    referredId: string, eventAt: string, days: number, transactionId: string, originalTransactionId: string,
  ): Promise<boolean>;
  /**
   * Take back the reward `referredId`'s payment earned, on that payment's refund: only when the
   * grant's transaction is `transactionId` (never ""), and only once. The referrer's `bonus_until`
   * loses the grant's days, never below now; the grant row stays, marked revoked, so the friend
   * can never earn it again. False when nothing was revoked.
   */
  revokeReferralWeek(referredId: string, transactionId: string): Promise<boolean>;
  /** Count one share of this account's link. `via` is a short label, already validated. */
  recordReferralShare(userId: string, via: string): Promise<void>;
  /** Count one open of the invite page for `code`. False when no account holds it — nothing counted. */
  recordReferralOpen(code: string): Promise<boolean>;
  /**
   * The sponsor's code of `days`: the one already issued, else `code`, stored. Null when they already
   * hold a longer one. A longer code voids their unredeemed shorter one.
   */
  issueSponsorCode(row: { sponsorId: string; login: string; days: number; code: string }): Promise<SponsorCode | null>;
  sponsorCodeSent(code: string, sentTo: string): Promise<void>;
  /** Every sponsor code, oldest first. */
  sponsorCodes(): Promise<SponsorCode[]>;
  /** Redeem once, crediting its days in the same step. `freeDays` decides whether they are banked or dated; `unknown` when no sponsor code is `code`. `gone` when the account's row is absent under the gate — merged away or deleted; the caller's engine follows the merge once. */
  redeemSponsorCode(userId: string, code: string, nowMs: number): Promise<"ok" | "already" | "unknown" | "gone">;
  /** Count one referral redemption refusal. Names no account: the reason and the instant. */
  recordReferralRefusal(reason: ReferralRefusal): Promise<void>;
  /** The admin's view inside `range` (#2776). Global, so unscoped; counts only. */
  referralStats(range: AdminRange, timezone: string): Promise<ReferralStats>;
  /** Null when there is no such account. Counts other accounts' rows, so it reads unscoped. */
  referralOf(userId: string): Promise<ReferralRow | null>;
  /** The account whose referral this account applied, or null. Keys only — the cross-account read a grant hook needs to wake the referrer. */
  referrerOf(userId: string): Promise<string | null>;

  // ── Push tokens ────────────────────────────────────────────────────────────────────────────
  //
  // One row per DEVICE, keyed on the token, because that is what an Expo push token is: an
  // installation, not an account. The same phone signing into a second account must MOVE the token
  // rather than gain a second row, or the evening sweep sends one person's day to the other's lock
  // screen — and the person who signed out has no way to notice.
  //
  // Erased with the account like everything else that names a device. A token this server keeps is
  // a message it will try to send.
  //
  // THE RESIDUAL RISK, STATED. Because the token is the key and the upsert moves it, ANY account
  // can claim ANY device by registering a token it has learned — and an Expo push token is not a
  // strong secret: it is handed to the client and routinely ends up in client logs and analytics
  // payloads. The victim silently stops receiving their own 20:30 line until their next launch, and
  // until then the claimer's numbers arrive on the victim's lock screen. It is accepted rather than
  // fixed because the move is what makes signing out and in on one device work, and nothing in the
  // request can tell the two apart. The real control is the app sending the value it last
  // registered and the server refusing a move whose predecessor does not match — a feature, not a
  // guard, and not in this change. The per-address rate limit on the route bounds the rate at which
  // guesses can be tried; it does not make a known token safe.

  /**
   * Register a device's push token for an account. Idempotent per token: the app re-registers on
   * every launch, because a token changes on reinstall, on a restore from backup, and whenever
   * Apple reissues one.
   */
  putPushToken(userId: string, token: string, platform: PushPlatform, app?: AppId): Promise<void>;
  /** Scoped. True when this call removed one of THIS account's tokens. */
  dropPushToken(userId: string, token: string): Promise<boolean>;
  /** Scoped. Every device this account can be reached on. */
  pushTokensFor(userId: string): Promise<PushToken[]>;
  /**
   * Every account with at least one device and the zone it dates its days in, for the per-minute
   * push tick. Reads across users, like `onboardingFunnel`. `timezone` is null until the app has
   * told us one; the caller then falls back to the instance zone.
   */
  pushAudience(): Promise<PushAudienceRow[]>;
  /** Scoped. The zone the app reported, or null. */
  timezoneOf(userId: string): Promise<string | null>;
  /** Scoped. Store the zone the app reported on open (already validated by the caller). */
  /** A browser's zone (`web`) never replaces one a phone reported: the pushes follow the phone. */
  setTimezone(userId: string, timezone: string, by?: "app" | "web"): Promise<void>;
  /** Scoped. Store the distribution channel the app reported (ieat-app#2899): the latest wins, the
   *  first is kept. A no-op write when it has not changed. */
  setChannel(userId: string, channel: DistributionChannel): Promise<void>;

  /**
   * Claim a send for this account on `localDate` (its own local day). The sender is keyed by what
   * it is: every scheduled kind (`trial`, `streak`, `evening`, `onboarding`) is the tick's ONE
   * scheduled message, and a `campaign` is keyed by its `ref` (`campaign id`, `admin:<id>`,
   * `admin-test`). First claim per (account, day, sender) wins; a second is `sender-taken`. There
   * is no cap ACROSS senders — the only bound is the account's `push_daily_max`, falling back to
   * `defaultMax` (null: none), counted over that day's claims in the same atomic step
   * (`account-cap`). A claim is not a send: a crash in the gap costs that sender's day.
   */
  claimPushSlot(
    userId: string, localDate: string, kind: PushKind, ref: string | null, defaultMax?: number | null,
  ): Promise<{ claimed: true } | { claimed: false; reason: "sender-taken" | "account-cap" }>;

  /**
   * Scoped. Whether `claimPushSlot` with the same arguments would win now. A READ: it claims
   * nothing (the campaign holdout asks it, so a control group never includes a day nobody would
   * have been sent on).
   */
  pushSlotFree(
    userId: string, localDate: string, kind: PushKind, ref: string | null, defaultMax?: number | null,
  ): Promise<boolean>;

  /** This account's own daily push bound, or null (take the instance default). Admin only. */
  getPushDailyMax(userId: string): Promise<number | null>;
  /** Set it, or clear it with null. False when there is no such user. */
  setPushDailyMax(userId: string, n: number | null): Promise<boolean>;

  /** Scoped. One row per message per device, written `queued` BEFORE the send so the id can ride in `data`. */
  createSend(userId: string, row: NewSend): Promise<void>;
  /** Scoped. Move a row on: the ticket result, then (with `receipt: true`) the receipt result. */
  settleSend(userId: string, id: string, patch: SendPatch): Promise<void>;
  /** Accepted rows whose receipt has not been read yet, oldest first, across users. */
  sendsAwaitingReceipt(limit: number): Promise<SendLogRow[]>;
  /**
   * Rows still `queued` from before `before`, across users: the process sending them died (a deploy)
   * between the row and its ticket. Whether they went out is unknown, so they end `expired`, reason
   * `interrupted`, and are never sent again. Returns how many.
   */
  expireStuckSends(before: number): Promise<number>;
  /** Scoped. This account's newest rows first. */
  sendLogFor(userId: string, limit: number): Promise<SendLogRow[]>;
  /** Admin, every account: the newest rows first (#844). Every row but dry and held-out ones (they carry no text and would fill the list), admin test sends included (`variant: "admin-test"`). The caller clamps `limit`. */
  recentSends(limit: number): Promise<SendLogRow[]>;
  /**
   * Scoped. The phone reports that `sendId` was opened. True when this call wrote the row; false
   * when the open was already recorded OR the send is not this account's (or does not exist) — the
   * caller cannot tell those apart, deliberately. Ownership is the `send_log` row itself, so an id
   * from another account matches nothing. One row per (account, send): the app may report twice.
   */
  recordPushOpen(userId: string, sendId: string, action: PushOpenAction): Promise<boolean>;
  /**
   * Scoped. The notification extension reports that `sendId` arrived on the device. Sets
   * `send_log.delivered_at` once and never touches `state`, so the receipt logic is unaffected.
   * True when this call wrote it; false for a repeat, another account's send or an unknown id.
   */
  recordPushDelivered(userId: string, sendId: string): Promise<boolean>;
  /**
   * Per day (in `timezone`), kind and template over `range` (#2776): sent, accepted, dead,
   * opened and converted. Reads across users — the admin's view of the campaign, never an account's.
   */
  pushOpenStats(range: AdminRange, timezone: string): Promise<PushStatRow[]>;

  // ── Campaigns (ieat-app#1761) ──────────────────────────────────────────────────────────────
  listCampaigns(): Promise<CampaignRow[]>;
  getCampaign(id: string): Promise<CampaignRow | null>;
  createCampaign(row: CampaignRow): Promise<void>;
  /** The updated row, or null when there is no such campaign, or, given `from`, when it has left that status since the caller read it. */
  updateCampaign(id: string, patch: CampaignPatch, from?: CampaignStatus): Promise<CampaignRow | null>;
  /**
   * `scheduled` -> `running`, guarded in the statement: true only when this call moved it. A
   * campaign killed or paused between the runner's read and this write stays so.
   */
  markCampaignRunning(id: string): Promise<boolean>;
  /** The global switch. Re-read by the runner before every account, so a flip stops a run mid-batch. */
  campaignsKilled(): Promise<boolean>;
  setCampaignsKilled(killed: boolean): Promise<void>;
  /** Scoped. Has this account already been handed this campaign? */
  hasCampaignSend(userId: string, campaignId: string): Promise<boolean>;
  /** Scoped. Record that this account is handed this campaign: true for exactly one caller. */
  claimCampaignSend(userId: string, campaignId: string): Promise<boolean>;
  /** The campaign's send log inside `range` (#2776). */
  campaignReport(campaignId: string, range: AdminRange): Promise<CampaignReport>;

  // ── Onboarding ─────────────────────────────────────────────────────────────────────────────
  /**
   * The admin-edited onboarding copy, PER LANGUAGE, or null when nothing has ever been saved.
   *
   * Null is a real answer, not an error: a fresh database has no row, and the engine answers with
   * the compiled-in copy rather than refusing. Seeding on boot would work too and is worse — it
   * makes "has an admin ever touched this?" unanswerable.
   *
   * STILL ONE ROW. What changed with #358 is the JSON in it: a map from `Lang` to a revision,
   * rather than one revision. A save in German cannot serve itself to an Italian, and a row written
   * before that branch is a bare `OnboardingContent` which `usableContentFor` reads as English —
   * which it was, because English was all there was. No column and no migration.
   */
  getOnboardingContent(): Promise<OnboardingContentSet | null>;
  /**
   * Write ONE language's revision, merging it into whatever the other seven hold.
   *
   * THE MERGE IS THE STORE'S, not the engine's, and that is the whole signature. The engine used to
   * read the set, spread its own language over it and write the lot back — which is safe exactly
   * while nobody else is saving. Two admins on two languages at once, and the second write carries a
   * snapshot taken before the first one landed: the first language silently reverts, the write
   * succeeds, and nothing anywhere says so. `AGENTS.md` states this by name — *state conditions live
   * in the store's own guarded statements, never in a read the engine did first*.
   *
   * `floorVersion` IS A FLOOR, NOT THE ANSWER. The version is one counter across all eight languages
   * (`saveOnboardingContent` in `engine/onboarding.ts` says why), so it has the same problem: computed from a
   * read, two concurrent saves get the same number, and two revisions with different words share one
   * funnel row. The store takes `greatest(floorVersion, highest stored + 1)` in the SAME statement
   * that writes, and RETURNS what it assigned — so the caller reports the number that is actually
   * in the row rather than the one it hoped for.
   */
  putOnboardingContent(lang: Lang, content: OnboardingContent, floorVersion: number): Promise<number>;

  // ── Notification copy ──────────────────────────────────────────────────────────────────────
  //
  // The same shape as the onboarding copy above, and for the same reason: the words are editable
  // in the admin, the shape is not, and null means "no admin has ever touched this" rather than
  // "broken". Its own row rather than a field on the onboarding content, because the two are edited
  // by different screens and a save of one must not be able to overwrite the other.

  /** The admin-edited notification copy, per language, or null when nothing has ever been saved. */
  getNotificationCopy(): Promise<NotificationCopySet | null>;
  /**
   * Write ONE language's copy, merging it into whatever the other seven hold.
   *
   * `putOnboardingContent` above carries the argument; it applies here unchanged, minus the version.
   */
  putNotificationCopy(lang: Lang, copy: NotificationCopy): Promise<void>;

  // ── The example meal (#4021) ───────────────────────────────────────────────────────────────
  //
  // One global row like the notification copy: the instance's table, nobody's data. Stored whole,
  // as validated (`validateExampleTable` runs in the engine before this); null when never saved.

  /** The admin-saved example meal table and its version, or null when nothing has ever been saved. */
  getOnboardingExamples(): Promise<{ table: ExampleTable; version: number } | null>;
  /**
   * Replace the whole table IF it is still at `expected` (0: never saved) — the guard is in the
   * statement, so two admins saving at once cannot silently carry each other away. The new version,
   * or null when another save landed first.
   */
  putOnboardingExamples(table: ExampleTable, expected: number): Promise<number | null>;

  // ── Push templates ─────────────────────────────────────────────────────────────────────────
  //
  // One row per (key, lang, variant) with a draft|reviewed status — the rules are
  // `shared/push-templates.ts`. Rows belong to nobody (the instance's copy), so like the
  // notification copy they take no `userId`.

  /** Every template row, any status. */
  listPushTemplates(): Promise<PushTemplateRow[]>;
  /**
   * Insert rows whose (key, lang, variant) is absent; leave the present ones alone. How the
   * shipped copy migrates in: idempotent and race-safe, and it can never overwrite an admin's edit.
   */
  seedPushTemplates(rows: PushTemplateRow[]): Promise<void>;
  /** Insert or replace one row, whole. The caller has validated it and set the review fields. */
  putPushTemplate(row: PushTemplateRow): Promise<void>;

  // ── The prompts the model is sent ───────────────────────────────────────────────────────────
  //
  // The same shape as the two above — editable words, a shape that is not, a compiled-in default
  // when nothing has been saved — with one difference: these are APPEND-ONLY. Onboarding copy is
  // pinned to one row because the thing an admin needs to undo a bad edit is the previous JSON and
  // the version number in the payload carries it. A prompt has no such payload and a worse failure
  // mode: it changes what a model was asked, silently, on every later analysis. So every revision
  // stays, `getPrompts` serves the newest, and `promptRevisions` is how "what were we sending in
  // August" is answered at all.
  //
  // GLOBAL, AND DELIBERATELY SO, in a port whose every other read and write is scoped to an
  // account. A prompt is not a user's data: it is the instruction this server sends on behalf of
  // all of them, written by the admin role and read by the LLM transport. No `userId` is taken by
  // any of the three, so there is no query here to widen past one — the failure the scoping rule
  // prevents cannot be written. A per-user prompt would be a different feature and would need it.

  /**
   * The live revision of every prompt.
   *
   * Normally six rows: every store comes up holding the shipped text (`syncShippedPrompts`, run by
   * `postgresStore` at boot and by `memoryStore` at construction), so the stored path is the one a
   * test and a deployment both exercise. An EMPTY list is still a legal answer and still means
   * "send the compiled-in prompts" rather than "broken" — a database that refused the sync is a
   * database this product keeps serving from.
   */
  getPrompts(): Promise<PromptRevision[]>;
  /**
   * Append a revision and return its version. Validated by the caller
   * (`validateStoredPrompt`) — the store writes what it is given, as it does for the copy above.
   * The version is assigned HERE rather than accepted, so two concurrent saves cannot share one.
   */
  putPrompt(key: string, text: string, source: PromptSource): Promise<number>;
  /** Every revision of one prompt, newest first. The audit trail, and the way back. */
  promptRevisions(key: string): Promise<PromptRevision[]>;

  // ── The admin switches (#563) ─────────────────────────────────────────────────────────────
  //
  // Append-only and GLOBAL, for `llm_prompts`'s reasons: no `userId` is taken, so there is no
  // query here to widen past one account. The current value is the newest row per key.

  /** The newest value of a switch, or null when nobody has ever set it (the caller applies the default). */
  switchEnabled(key: SwitchKey): Promise<boolean | null>;
  /** Append a flip. `adminId` is the resolved admin, never a request body's. */
  setSwitch(key: SwitchKey, enabled: boolean, adminId: string): Promise<void>;
  /** The newest `limit` flips across every key, newest first. */
  switchHistory(limit: number): Promise<SwitchFlip[]>;
  /** The newest value of an admin value, or null when nobody has ever set it (the caller applies the default). */
  adminValue(key: AdminValueKey): Promise<number | null>;
  /** Append a set. `adminId` is the resolved admin, never a request body's. */
  setAdminValue(key: AdminValueKey, value: number, adminId: string): Promise<void>;
  /** The newest `limit` sets across every key, newest first. */
  adminValueHistory(limit: number): Promise<AdminValueSet[]>;
  /**
   * Append funnel events, ignoring ids already stored. Returns how many were new.
   *
   * Idempotent on `event.id` because the app retries a batch it could not confirm, and a funnel
   * that double-counts a bad connection reports its best numbers for its worst users.
   */
  recordOnboardingEvents(userId: string, events: OnboardingEvent[], context?: OnboardingEventContext): Promise<number>;
  /** The funnel inside `range` (#2776), aggregated. Reads every user except staff-flagged ones (#2783) — this is the admin's view.
   * `staffIds` are accounts staff by config (`campaignStaffIds`), left out beside the flag.
   * TESTERS (`isTester`) are left out too unless `includeTesters` (ieat-app#2899). */
  onboardingFunnel(range: AdminRange, staffIds?: string[], includeTesters?: boolean, filters?: FunnelFilters): Promise<FunnelAggregate>;
  /**
   * The per-account funnel (#812). `userId` absent → every account that sent an onboarding
   * event inside `range`, newest first, keyset-paged — the same population as
   * `onboardingFunnel`, so staff-flagged accounts and config `staffIds` stay out. `userId`
   * present → ONE account, scoped by the argument, its `events` filled: the Accounts
   * detail's read, where a staff account is the admin's own choice and is answered too.
   *
   * UNSCOPED in SCOPE, like `onboardingFunnel` itself: this is the admin's read over every
   * account, and the `userId` argument narrows the same read rather than declaring a
   * different scope — the same shape `adminListUsers`' `q` takes.
   */
  adminOnboardingFlow(query: AdminOnboardingFlowQuery): Promise<AdminOnboardingPage>;
  /**
   * How many accounts finished onboarding in the last `hours` — the loader's "43 people are building
   * their plan with eait" (ieat-app#2050). A count over every user and nothing else: no id, no
   * answer, nothing a client could tell one person by.
   */
  countOnboardedSince(hours: number): Promise<number>;

  // ── Onboarding screen templates (ieat-app#3167) ─────────────────────────────────────────────
  //
  // Global content, like `onboarding_content`: no `user_id`, every method `unscoped` in SCOPE.
  // Templates are append-only revisions per key; assets are content-addressed by sha256.

  /** The LATEST revision of every template key, key order. */
  listScreenTemplates(): Promise<ScreenTemplateRecord[]>;
  /** One revision, or null. */
  screenTemplate(key: string, version: number): Promise<ScreenTemplateRecord | null>;
  /** Append the next revision of `key` (1 for a new key). Null when a concurrent put took that
   *  version first — the caller re-reads and retries; nothing is overwritten. */
  putScreenTemplate(key: string, draft: ScreenTemplateDraft, createdBy: string): Promise<ScreenTemplateRecord | null>;
  /** Store an uploaded image; a second upload of the same bytes is a no-op. */
  putTemplateAsset(sha256: string, mime: string, bytes: Uint8Array): Promise<void>;
  /** One asset's bytes, or null. */
  templateAsset(sha256: string): Promise<{ mime: string; bytes: Uint8Array } | null>;
  /** Which of `shas` are stored. */
  knownTemplateAssets(shas: readonly string[]): Promise<Set<string>>;

  // ── Onboarding experiments (ieat-app#2669) ──────────────────────────────────────────────────
  //
  // An experiment is one language's worth of alternative revisions, plus the rules that say who
  // sees them. The experiment row belongs to NOBODY — it is the admin's definition, like
  // `onboarding_content` beside it — so every method here but the two assignment ones is
  // `unscoped` in SCOPE. The ASSIGNMENT is one user's, which is why the table is in RLS_TABLES and
  // erased with the account, and why those two take a `userId` like the funnel's writer does.

  /** Every experiment, newest first. The admin's list. */
  listOnboardingExperiments(): Promise<OnboardingExperiment[]>;
  /** The one experiment currently running for a language, or null. At most one runs per lang —
   * `startOnboardingExperiment` is what keeps that true. */
  runningOnboardingExperiment(lang: Lang): Promise<OnboardingExperiment | null>;
  /**
   * Create an experiment, or update its rules and variants while it is still a draft.
   * Answers false when the row exists and is no longer a draft: a running variant is FROZEN, so
   * one version never holds two sets of words — the admin stops it and starts a new one.
   * `expectedRevision` is the optimistic-write check: a caller that read the row first puts back
   * against the revision it read, and a stale put loses rather than overwriting a newer draft.
   */
  putOnboardingExperiment(experiment: OnboardingExperiment, expectedRevision?: number): Promise<boolean>;
  /**
   * draft → running, in one guarded statement: refuses (false) unless the row is a draft AND no
   * other experiment is running for its language — v1 runs one experiment per language, because
   * two concurrent ones would edit the same served object and mix their effects.
   */
  startOnboardingExperiment(id: string): Promise<boolean>;
  /** running → stopped, the per-experiment kill switch. False when the row was not running. */
  stopOnboardingExperiment(id: string): Promise<boolean>;
  /** This user's stored assignment to an experiment, or null when never enrolled. */
  onboardingAssignment(userId: string, experimentId: string): Promise<OnboardingAssignment | null>;
  /**
   * Write the FIRST assignment and return what is actually stored. `assigned` is sticky — a second
   * call with a different `variantId` does NOT overwrite, it returns the earlier row, so two
   * concurrent first requests can never split one user across two variants.
   */
  putOnboardingAssignment(userId: string, experimentId: string, variantId: number): Promise<OnboardingAssignment>;
  /** Every assignment to one experiment — the results table's read, by assignment (intention to treat). */
  onboardingAssignments(experimentId: string): Promise<OnboardingAssignment[]>;
  /** Record one serving of `GET /v1/onboarding` (ieat-app#3194): moves the latest row's `lastServedAt` when it is identical, else a new row. */
  recordOnboardingServed(userId: string, served: OnboardingServed): Promise<void>;
  /** Every serving this account was recorded, oldest first. */
  onboardingServed(userId: string): Promise<OnboardingServedRecord[]>;
  /**
   * The per-variant funnel for one experiment: users, sessions and completions grouped by the
   * assigned variant, plus the sessions that rendered a DIFFERENT revision than assigned — the
   * fell-back-to-compiled-copy count, read as its own number rather than hidden in a rate.
   * `range` (#2776) NARROWS inside the experiment's own started→stopped window; it never widens
   * it — an assignment or an event outside the range is out, whatever the window's own bounds say.
   * A staff-flagged account's assignment is left out (#2783), so `assigned` is not every assignment row.
   * So is a tester's (`isTester`, ieat-app#2899), always.
   */
  onboardingExperimentFunnel(experimentId: string, range: AdminRange, staffIds?: string[]): Promise<OnboardingExperimentFunnelRow[]>;
  /**
   * The same population and window as `onboardingExperimentFunnel` — by assignment, from the
   * assignment to the stop, narrowed by `range`, staff out — but only the runs that RENDERED the
   * assigned arm (a fell-back run walked another order), counted per PLACE, one row per
   * `(variant_id, place)` that has an event (ieat-app#2788). The engine lays each arm's rows out in
   * that arm's own order; a place with no event has no row.
   */
  onboardingExperimentPlaces(experimentId: string, range: AdminRange, staffIds?: string[]): Promise<OnboardingExperimentPlaceRow[]>;
  /**
   * Take the next revision number off the shared counter WITHOUT installing copy — a variant's
   * version comes off the same counter the admin saves do, so a content_version always names ONE
   * set of words across live revisions and experiment arms. Same rule as `putOnboardingContent`:
   * the answer is the highest of the floor asked for and the counter's own next.
   */
  bumpOnboardingContentVersion(floorVersion: number): Promise<number>;
  /**
   * The numbers past the funnel (#377), over a window. Reads every user, staff included (unlike `onboardingFunnel`, #2783).
   *
   * THE SECOND UNSCOPED READ IN THIS PORT, and named like the first (`adminListUsers`) for the same
   * reason: an aggregate is still a query over other people's rows, so the widening is visible in
   * this interface and reachable only from `adminRoutes`.
   *
   * THE TIMEZONE IS AN ARGUMENT because the day is the PRODUCT's day. `analyses.date` is already a
   * calendar date in the instance's zone, and `users.created_at` is an instant — counting signups
   * by its UTC date and analyses by their local one would put the two on different calendars, and
   * the gap only shows up as a row that does not add up, hours either side of midnight.
   */
  adminMetrics(query: AdminMetricsQuery): Promise<AdminMetrics>;

  // ── The food catalog (`food_ref`, `off_product`) ─────────────────────────────────────────────
  //
  // GLOBAL, like the prompts above and for the same reason: a BLS oat or a jar of Nutella is not
  // anybody's data, so these methods take no `userId` and sit in `unscoped` in SCOPE. The tables
  // carry no `user_id`, so the row-level policies never see them at all.
  //
  // The WRITE side is the ingest: the bulk loaders in `scripts/` pour a source's rows through
  // `putFoodRefs`/`putOffProducts`, and the same two statements are what a future label-OCR
  // write-back calls with a batch of one — which is why `off_product` is keyed on the barcode
  // itself rather than a synthetic id.

  /**
   * The generic foods matching `query` in `name`, `name_de` or `name_en`, case-insensitive.
   * One query word keeps the substring match: closest match first (the name the needle lands
   * earliest in), then the shortest name, then alphabetical. Several words ask each to stand at a
   * word start inside ONE name, in any order — a substring of the whole query counts too — and
   * rank: a query word starting the name as a whole word, the whole phrase at the start among
   * those, every word held whole ahead of mere word starts, then the shorter name (calodex#1419).
   * A query without a letter or digit answers nothing. At most `limit`, which the engine clamps.
   *
   * `lang` is the account's language (calodex#1424 step 3): for a TRANSLATED_FOOD_LANGS one,
   * `names[lang]` is a fourth target and the only folded one — marks fold on both sides of ITS
   * compare (ё = е, á = a, ñ = n), needle included; the English targets compare as today — and
   * the shorter-name rung measures the name the answer SHOWS — `names[lang] ?? name`.
   * A translated language also WIDENS (calodex#1446): each query word may stand for its own
   * inflection stems and the small SEARCH_WORD_PAIRS list's targets, word-bounded on both
   * ends — and, for Spanish, a word's singular o/a swap joins when ANOTHER word of the
   * query fired a pair (calodex#1455). A row matching only through a widened form ranks
   * below every row the words reach as typed, and inside that second tier the name that
   * IS the widened query — smallest sum of match positions plus the name's own length
   * (calodex#1453) — leads.
   * Any other `lang` changes nothing: three targets, today's order.
   */
  searchFoods(query: string, limit: number, lang?: string): Promise<FoodRef[]>;
  /** One catalog row by its `<source>:<code>` id, or null. Global reference data, like the search. */
  foodById(id: string): Promise<FoodRef | null>;
  /**
   * The rows an analyzer's item could be grounded in: an English name carrying EVERY word, as a
   * whole word or its plural, and all four macros present. Shortest name first, so the generic
   * entry ("Apples, raw") comes before the composites that contain it. The ranking is the engine's
   * (`engine/ground.ts`); this returns the WHOLE pool — the scorer decides, nothing is evicted by
   * name length (#637). Answered from an in-memory index built at boot, not a table scan (#615).
   */
  foodCandidates(words: string[]): Promise<FoodRef[]>;
  /**
   * Rebuild the in-memory index `foodCandidates` answers from, from the table (#615). Called at
   * boot and after a snapshot load; rows written through `putFoodRefs` reach the index without
   * waiting for it. Returns the indexed row count and the build time.
   */
  refreshFoodIndex(): Promise<{ rows: number; ms: number }>;
  /** One barcoded product, or null — a miss is the common case and the label-read path's cue. */
  offProductByBarcode(barcode: string): Promise<OffProduct | null>;
  /**
   * Upsert generic foods by `id`. Returns the number of rows written — an ingest reports it,
   * and a test reads whether an upsert landed.
   */
  putFoodRefs(rows: FoodRef[]): Promise<number>;
  /**
   * Upsert products by `barcode`. Returns the number of rows written.
   *
   * One rule of precedence, stated HERE rather than by the callers: a `label-ocr` row is a phone's
   * read of the actual package, so a fetched row — a dump row or a fooddb read-through — may
   * overwrite it only when the fetched row carries a calorie figure: an empty record never
   * displaces a contributed one. A `label-ocr` row always lands.
   */
  putOffProducts(rows: OffProduct[]): Promise<number>;

  // ── Meals ──────────────────────────────────────────────────────────────────────────────────
  /** False when a meal with this id already exists — a confirm racing itself; the first one won. */
  insertMeal(record: MealRecord): Promise<boolean>;
  /** Scoped: another user's meal id resolves to null, not to their row. */
  getMeal(userId: string, mealId: string): Promise<MealRecord | null>;
  /** Scoped, several at once; ids that are not this user's are simply absent. Any order. */
  getMeals(userId: string, mealIds: string[]): Promise<MealRecord[]>;
  /** Scoped. Returns null when the row vanished between lookup and write (a delete race). */
  updateMeal(userId: string, mealId: string, patch: MealPatch): Promise<MealRecord | null>;
  /**
   * `getMeal` plus the row's `version`, which moves on every write that changes the numbers (an edit,
   * a re-read, a correction) and not on a redate, a focus or a label (#2695). Backend-only: the version
   * is a lock token, never part of the contract.
   */
  getMealVersioned(userId: string, mealId: string): Promise<VersionedMeal | null>;
  /**
   * `updateMeal` that lands only if the row is still at `version` — the one the caller read with
   * `getMealVersioned`. `"conflict"` means a write got in between: re-read and re-merge, never
   * overwrite. null is the vanished row, as in `updateMeal`.
   *
   * `undo` is a connected assistant's correction (#1180): the meal as it was is copied IN THE SAME
   * WRITE, so there is a copy exactly when the correction landed. A ticket already used throws.
   */
  updateMealIfVersion(userId: string, mealId: string, patch: MealPatch, version: number, undo?: UndoTicket): Promise<MealRecord | "conflict" | null>;
  /** The meal and its photos (#608). True when this call removed the caller's meal. */
  deleteMeal(userId: string, mealId: string): Promise<boolean>;
  /** With each meal's `version`: the phone's mirror into Apple Health orders two copies by it. */
  mealsForDate(userId: string, date: string): Promise<VersionedMeal[]>;
  /** The scalar fields a health mirror fingerprints, within `[from, to]`, ordered by date and id. */
  mealMirrorRows(userId: string, from: string, to: string): Promise<MealMirrorRow[]>;
  /**
   * The day each asked meal sits on, as `{id, date}` pairs (#1543) — scoped exactly like
   * `getMeals`: ids that are not this user's (or no meal's) are simply absent, and the caller
   * writes the `null`, never the store. Compared in lower case, as the uuid column does; ids that
   * are not uuids at all are dropped rather than matched. Any order.
   */
  mealDates(userId: string, mealIds: string[]): Promise<{ id: string; date: string }[]>;
  /**
   * The meals dated within `[from, to]`, both inclusive, NEWEST first, at most `limit`.
   *
   * The coach's window onto what was actually eaten — dishes, not sums — for "what did I have
   * last week that ran the sodium up". Bounded by the caller and by the store both: the bound
   * keeps the newest rows, because a question about lately is a question about the near end.
   */
  mealsSince(userId: string, from: string, to: string, limit: number): Promise<MealRecord[]>;

  // ── Photos ─────────────────────────────────────────────────────────────────────────────────
  /**
   * Keep a logged meal's photos, in upload order, and set `meals.photos` to the count. Writes
   * NOTHING when the meal is not the caller's. Idempotent per position.
   */
  putPhotos(userId: string, mealId: string, photos: { mime: string; bytes: Uint8Array }[]): Promise<void>;
  /**
   * Add more angles to a meal that already has some, AFTER the ones it holds. Returns the new
   * count; 0 when the meal is not the caller's, so nothing was written.
   *
   * Separate from `putPhotos` rather than a flag on it, because the two want opposite things and
   * one of them is load-bearing: the log path writes positions from 0 and must stay idempotent per
   * position, while appending is by definition not idempotent — calling it twice adds twice, which
   * is what a second photo of one plate means. Making `putPhotos` offset by the current count would
   * have given the log path the append behaviour too, silently.
   *
   * `compression` (ieat-app#3421) is the coefficient the appended angles were sent with; the row's
   * `photo_compression` moves to it — the LAST send's is what the stored bytes carry. Omitted,
   * `maxEdge` (ieat-app#3421) moves `photo_max_edge` the same way. Omitted,
   * the column is left alone (a re-analysis attaching stored bytes sent nothing new).
   */
  appendPhotos(userId: string, mealId: string, photos: { mime: string; bytes: Uint8Array }[], compression?: number, maxEdge?: number): Promise<number>;
  /** Scoped: another user's meal id is an empty list. Position ascending. */
  getPhotos(userId: string, mealId: string): Promise<StoredPhoto[]>;
  /** Scoped: null for another user's meal, and for a position that does not exist. */
  getPhoto(userId: string, mealId: string, position: number): Promise<StoredPhoto | null>;
  /**
   * Remove the day's MANUAL weight; false when the day held none (an imported reading is never
   * touched — Apple Health's weigh-ins are read-only, ieat-app#891). The engine
   * re-derives `profile.weight_kg` when the newest weigh-in goes (`changeWeighIn`).
   */
  deleteWeight(userId: string, date: string): Promise<boolean>;
  /** Most recent first, `since` inclusive. Feeds the week view and the chat router's context. */
  totalsSince(userId: string, since: string): Promise<DayTotals[]>;

  // ── The weigh-in log (`weights`) ─────────────────────────────────────────────────────────────
  //
  // What a user TYPED, one row per day — `health_days.weight_kg` is the imported half of the same
  // log, and the engine merges the two for the Progress chart. `PATCH /v1/profile`'s weight lands
  // here as well as on the profile: the goal bar's "start" is the first row this table saw.

  /**
   * The day's manual weight. Upserts `(user_id, date)`: the last write of a day wins, the same
   * rule `weight_measured_at` runs against imports — a same-day correction is a correction.
   */
  putWeight(userId: string, date: string, kg: number): Promise<void>;
  /** Most recent first, `since` inclusive — the manual rows only; the engine merges in health. */
  weightsSince(userId: string, since: string): Promise<{ date: string; kg: number }[]>;

  // ── Milestones (ieat-app#1395) ─────────────────────────────────────────────────────────────
  //
  // Badges are RECOMPUTED from the log after every meal and weight write; this table only
  // remembers what was earned and when, so an earned badge stays earned after the numbers move.

  /** Every meal of the account, oldest first, with the instant it was LOGGED (`created_at`; `ts` for rows from before the column). */
  milestoneMeals(userId: string): Promise<MilestoneMealRow[]>;
  /** The badges the account has earned. */
  getMilestones(userId: string): Promise<MilestoneRow[]>;
  /** Earn these ids at `at`. Already-earned ids are left exactly as they were. */
  earnMilestones(userId: string, ids: string[], at: string): Promise<void>;
  /** Mark earned ids seen at `at`. An id not earned, or already seen, is left alone. */
  seeMilestones(userId: string, ids: string[], at: string): Promise<void>;

  /** The local date the account's closed-day badge evaluation last ran for (#4591), null when never. */
  closedDayEvaluatedOn(userId: string): Promise<string | null>;
  /** Stamp that evaluation as run for `day`. The engine writes it AFTER evaluating, so a crash in
      the gap costs nothing — the next read evaluates again, and a concurrent read is a harmless
      recompute rather than a lost day: this stamp is a throttle, never a lock. */
  stampClosedDayEvaluated(userId: string, day: string): Promise<void>;

  // ── Portion corrections ────────────────────────────────────────────────────────────────────
  //
  // Every time a user changes an item's grams they are measuring the gap between their portion and
  // the model's first read of it. Kept as raw pairs rather than as a running ratio: the summary is
  // a median, and a median cannot be updated in place without keeping what it was computed from.

  /**
   * Record what an edit changed. Scoped, and never a reason for the edit to fail — the caller logs
   * a failure and carries on, because a lost measurement is worth less than the correction itself.
   */
  recordPortionCorrections(userId: string, rows: PortionCorrection[]): Promise<void>;

  /**
   * Saved meals (#907), scoped by `userId` like every other row. `saveMeal` is idempotent per
   * `source_meal_id`: a second save of the same meal answers the row already there. It does NOT
   * reference `meals` — deleting the source meal never touches a saved one, and deleting a saved
   * one never touches a meal logged from it.
   */
  saveMeal(userId: string, row: Omit<SavedMeal, "created_at">): Promise<SavedMeal>;
  /** Newest first. */
  listSavedMeals(userId: string): Promise<SavedMeal[]>;
  getSavedMeal(userId: string, id: string): Promise<SavedMeal | null>;
  /** True when a row of this account's went. Another account's id answers false. */
  deleteSavedMeal(userId: string, id: string): Promise<boolean>;
  /**
   * What this user's own corrections say about their portions, most corrected first.
   *
   * `minCount` is the evidence bar: below it a "prior" is one afternoon's typo fed back into every
   * later estimate. Both stores read raw rows and hand them to `portionPriorsFrom`, so the number
   * that reaches the prompt cannot depend on which implementation is running.
   */
  portionPriors(userId: string, minCount?: number, limit?: number): Promise<PortionPrior[]>;

  // ── The thread ─────────────────────────────────────────────────────────────────────────────
  /**
   * Append lines, in order, as ONE write. A photo bubble and its card are one moment; two writes
   * could leave the bubble without the card, or interleave with a chat turn from the same account.
   * `seq` and `ts` are the store's; the caller never orders the thread.
   */
  appendChat(userId: string, lines: ChatAppend[], opts?: { replaceFailedLineId?: string }): Promise<void>;
  /** Scoped. Newest first, `seq < before` (all when null), at most `limit`. */
  chatBefore(userId: string, before: number | null, limit: number): Promise<ChatMessage[]>;
  /** Lines this account has in the thread. `remember` and `appendLines` refuse past the bound. */
  countUserChat(userId: string): Promise<number>;
  /** One line by id, the caller's or null (#608): another account's id is indistinguishable from none. */
  getLine(userId: string, lineId: string): Promise<ChatMessage | null>;
  /** The caller's photo line for a meal, or null: where the caption an edit re-reads with lives. */
  photoLineFor(userId: string, mealId: string): Promise<ChatMessage | null>;
  /**
   * The caller's USER line that carried a meal (#61): the photo line whose `mealId` names it, or
   * the typed line whose `pendingId` does — a confirmed proposal is stored under the proposal's id.
   * What `DELETE /v1/meals/:id` removes with the meal. Null when no line of theirs carries it.
   */
  carrierLineFor(userId: string, mealId: string): Promise<ChatMessage | null>;
  /** True when this call removed the caller's line. A held message's words go with it, whatever state its answer is in. */
  deleteLine(userId: string, lineId: string): Promise<boolean>;

  // ── Held typed messages ─────────────────────────────────────────────────────────────────────
  //
  // A message the account typed before access. The user's line is already in the thread — the
  // person sent it — while the row here is the server's promise to answer it later. `lineSeq` and
  // `answerSeqs` are positions of `chat_messages`' own sequence, reserved in the same write, so the
  // answer can stand under its own message without a second ordering column.
  /**
   * Insert the user line and the held row as ONE write, capped over the active backlog. A repeat
   * of `clientId` answers the row already held and writes nothing again. `"cap"` writes nothing.
   */
  holdMessage(userId: string, input: NewHeldMessage): Promise<HeldMessage | "cap">;
  /** The caller's row under this client id, or null. */
  getHeldMessage(userId: string, clientId: string): Promise<HeldMessage | null>;
  /** The active backlog — states `held` and `released` — oldest first. */
  activeHeldMessages(userId: string): Promise<HeldMessage[]>;
  /** Accounts with any active row whose access is live, in one read. Unscoped by necessity: the scan does not know whom to scan before it reads this. */
  accessibleHeldAccounts(now: number): Promise<string[]>;
  /**
   * Move the oldest `held` row to `released`, but only while no row of this account is already
   * released. The write is guarded by the state it leaves, so two triggers cannot release two.
   */
  releaseNextHeldMessage(userId: string): Promise<HeldMessage | "busy" | null>;
  /** `released` → terminal, guarded. False for every other move. */
  settleHeldMessage(userId: string, clientId: string, state: "answered" | "failed"): Promise<boolean>;
  /** `held`/`released` → `removed`, guarded, with the words cleared: the person deleted the line. */
  removeHeldMessage(userId: string, clientId: string): Promise<boolean>;
  /**
   * Write a released turn's answer into its reserved thread positions, patch its existing user
   * line, and settle its row `released → answered`, as ONE write. True only when all three landed.
   */
  writeHeldAnswer(userId: string, clientId: string, patch: HeldLinePatch, lines: ChatAppend[]): Promise<boolean>;
  /** Every non-photo line naming the caller's meal — its cards and what was said about it; how many went. The engine cascades, not the schema, so the memory store cannot drift from Postgres. */
  deleteMealLines(userId: string, mealId: string): Promise<number>;
  /** The assistant's TEXT lines naming the caller's meal — the verdicts and change lines said about it; how many went. Its cards and the user's words stay (#1752). */
  deleteMealComments(userId: string, mealId: string): Promise<number>;
  /** True when the caller's line existed and now holds `text`. */
  updateLineText(userId: string, lineId: string, text: string | null): Promise<boolean>;

  // ── Pending text meals ─────────────────────────────────────────────────────────────────────
  putPending(pending: PendingMeal): Promise<void>;
  getPending(userId: string, pendingId: string): Promise<PendingMeal | null>;
  /**
   * The account's LIVE proposals, oldest first (#530): what a page that lost its card reads back.
   * Scoped by `user_id` like every read here, and never an expired row, which nobody may confirm.
   */
  pendingsFor(userId: string): Promise<PendingMeal[]>;
  /** True when this call removed a LIVE row. The drop is the CLAIM on a proposal: confirm and cancel both take it first, and whoever gets false lost the race — or found it expired, which nobody may claim. */
  dropPending(userId: string, pendingId: string): Promise<boolean>;
  /**
   * The confirm, in one transaction: the live proposal under `meal.id` goes, every other offer of the
   * account goes with it (#69), and the meal is written. Offers a held message made are the
   * exception: each belongs to its own message and survives for its own answer. False, and nothing
   * written, when no live proposal stood there — a cancel, an expiry or another confirm came first.
   * A throw leaves the proposal.
   */
  landPending(userId: string, meal: MealRecord): Promise<boolean>;
  /**
   * Rewrite a live proposal — a correction on an offer still standing amends it rather than
   * logging over it (#1117). Scoped like every write here, and live-only like `dropPending`:
   * a row that expired or was claimed between the read and this call is absent, and false is
   * the caller's cue to answer that race honestly.
   *
   * Writes `analysis` and `expiresAt` only: `pending.date` is ignored (see `setPendingDate`).
   */
  updatePending(userId: string, pending: PendingMeal): Promise<boolean>;
  /**
   * Move a live proposal to another day and touch nothing else (#2695): a column write, so a
   * redate cannot put back the analysis a turn read before an amend landed. Live-only, like
   * `updatePending`; false is the race answered honestly.
   */
  setPendingDate(userId: string, pendingId: string, date: string): Promise<boolean>;
  /**
   * Delete every proposal past its expiry. Returns how many went. A proposal nobody confirmed or
   * cancelled is never swept by a read (`getPending` only refuses an expired row); the rows are an
   * analysis and a date that stopped meaning anything. Swept at startup and with every new
   * proposal; there is no scheduler in this process.
   */
  pruneExpiredPendings(): Promise<number>;

  // ── Caps ───────────────────────────────────────────────────────────────────────────────────
  /**
   * PHOTO analyses this user has spent on `date` — text turns are excluded on purpose.
   *
   * The per-user cap is a photo allowance. If chat counted against it, asking "how much protein
   * have I had" would cost the user a meal they could have logged, which quietly teaches people
   * not to use the chat.
   */
  countUserPhotos(userId: string, date: string): Promise<number>;
  /**
   * Every analysis this account has been charged for and not refunded, photo or text, over its
   * lifetime — what an admin's grant (`getFreeAnalyses`) is spent against, both scopes, so a
   * sentence is not the free way around the ask. A row counts from the moment it is charged, so two
   * requests racing for a grant's last analysis cannot both pass. `mayAsk` reads it too.
   */
  countUserAnalyses(userId: string): Promise<number>;
  /**
   * The analyses the admin granted this account before an entitlement is required, or null when
   * none was (ieat-app#2364: no default sample). Written by the admin only — no client route to it.
   */
  getFreeAnalyses(userId: string): Promise<number | null>;
  /** Set this account's grant, or take it away with null. False when there is no such user. */
  setFreeAnalyses(userId: string, n: number | null): Promise<boolean>;
  /**
   * Recorded BEFORE the model is called: a failed call still costs money. Returns the row's id.
   *
   * THE RAW ROW, for fixtures — the engine never charges through here. A charged turn goes through
   * `chargeAnalysis`, which carries the cap and the job fence this method deliberately lacks.
   */
  recordAnalysis(userId: string, date: string, scope: "photo" | "text"): Promise<string>;
  /**
   * The turn's charge as ONE guarded write (ieat-app#2679).
   *
   * `limit` is the allowance the engine resolved for this account and scope, enforced inside the
   * write: the count and the insert share one transaction that holds the account row's lock, so two
   * turns racing for the last analysis cannot both pass — `countUserPhotos` ahead of it is the early
   * answer, this is the binding one. `"cap"` is the refusal; no `limit`, no count.
   *
   * `job` binds the charge to a queued job, fenced by the lease's owner like every job write —
   * `"lost"` is answered BEFORE anything is inserted, so a lost attempt orphans no charge. A job
   * already carrying a charge whose row is still live is handed that id back (`fresh: false`): a
   * retried attempt runs on its dead predecessor's charge rather than charging a second time. One
   * whose row was given back (`undoAnalysis`) is charged fresh and stamped again.
   */
  chargeAnalysis(
    userId: string, date: string, scope: "photo" | "text",
    opts?: { limit?: SpendLimit; job?: { clientId: string; owner: string } },
  ): Promise<ChargeOutcome>;
  /**
   * ONE ROW PER PROVIDER CALL — the call's metrics, never its content (#602). No prompt text, no
   * image bytes, no reply: `images` and `imageBytes` are counts and sums. Written after the call
   * the way `addCost` is — fire and forget — so a row that cannot land is a log line, never a
   * failed turn. Scoped `user_id = ?` like every write here; a row whose account went away mid-call
   * answers false.
   */
  recordLlmCall(userId: string, call: LlmCall): Promise<boolean>;
  /**
   * This account's own provider-call rows, oldest first. For the metrics reader and the tests —
   * no client route serves them. Scoped like the write.
   */
  llmCalls(userId: string): Promise<StoredLlmCall[]>;
  /**
   * Add what one model call cost to the analysis that paid for it, as the provider reported it —
   * or, given null, count a call it did not price. ADDED, because one charge pays for several calls
   * and they land in any order. Scoped `id = ? AND user_id = ?`; false when no such row is theirs.
   */
  addCost(userId: string, analysisId: string, usd: number | null): Promise<boolean>;
  /**
   * How long the turn behind this analysis took, written once when it settles. `queue` is receipt
   * (turn start) to the analyzer call; `firstItem` is call-to-first-item — null when the turn
   * never streamed one; `total` is call-to-answer. Scoped like `addCost`; false on no such row.
   */
  recordTiming(userId: string, analysisId: string, timing: { queue: number; firstItem: number | null; total: number; ground?: number | null }): Promise<boolean>;
  /**
   * What each of these analyses cost, for the admin's thread (#525). Scoped: only this account's
   * rows, and an id with no row — refunded, or not theirs — is simply absent, never a zero.
   */
  analysisCosts(userId: string, analysisIds: string[]): Promise<{ id: string; costUsd: number | null; unpricedCalls: number }[]>;
  /**
   * Give back the analysis a refused turn charged. True when that row was deleted, false when there
   * was nothing to give.
   *
   * The counterpart to charging before the call: a gateway refusal that generated nothing was
   * billed nothing, so the account keeps its analysis. Deletes the ONE row the turn charged, scoped
   * `id = ? AND user_id = ?` — never the newest of its day, which a concurrent turn on the same
   * scope may own, cost and all (#537).
   */
  undoAnalysis(userId: string, analysisId: string): Promise<boolean>;

  // ── The recognizer's raw answer (ieat-app#3422) ────────────────────────────────────────────

  /**
   * Store what the model actually said, per analysis. Written once the analyzer resolved — a read
   * the gates then refuse (`not-food`, `unreadable-label`, an empty estimate) is a row too: the
   * review exists precisely to see where the model was wrong. Scoped `user_id = ?` like every
   * write; false when the account or the analysis is not theirs.
   *
   * ONE ROW PER ANALYSIS. A queued-job retry re-records under the charge it kept, and its second
   * read REPLACES the first — the newest resolved answer is the one the meal was made from.
   */
  recordRecognition(userId: string, rec: RecognitionWrite): Promise<boolean>;
  /**
   * Point a recognition at the meal its turn logged, once that meal exists. Scoped on BOTH ids —
   * the row and the meal must be this account's — so holding somebody's analysis id links nothing.
   */
  attachRecognitionMeal(userId: string, analysisId: string, mealId: string): Promise<boolean>;
  /**
   * THE ADMIN'S REVIEW LIST (ieat-app#3422), newest first, bounded by `limit` (default 200).
   * Unscoped like every admin read; carries no raw text and no items — that is the detail read.
   */
  adminRecognitions(filter: RecognitionFilter): Promise<AdminRecognitionListRow[]>;
  /** One recognition with its raw answer and prepared items, plus the meal as it stands now. */
  adminRecognition(id: string): Promise<AdminRecognition | null>;

  // ── Turns (#708) ───────────────────────────────────────────────────────────────────────────
  //
  // A billed turn claimed by the client's id for it, BEFORE anything runs or is charged. A phone
  // that lost the answer re-sends the same id, and the claim is what stops that becoming a second
  // meal and a second charge. The claim and its check are one statement, so two copies of one
  // request arriving together cannot both run.
  /** True when this call made the claim; false when `(userId, clientId)` was already claimed. */
  claimTurn(userId: string, clientId: string): Promise<boolean>;
  /** The claim, its answer once settled (null while it runs), and when it was made. Null: never claimed. */
  getTurn(userId: string, clientId: string): Promise<{ outcome: object | null; claimedAt: number } | null>;
  /** Record what a claimed turn answered, for a replay to be answered with. */
  settleTurn(userId: string, clientId: string, outcome: object): Promise<void>;
  /**
   * Drop the answers of turns claimed before `before` (epoch ms), keeping the claims. The answer is
   * a copy of a result — a meal's analysis, a coach's sentence — and is only needed while a lost
   * answer may still be re-asked for. The claim stays, so a late replay is an unknown, never a rerun.
   */
  forgetTurnOutcomes(before: number): Promise<number>;

  // ── Durable jobs (#414) ───────────────────────────────────────────────────────────────────
  //
  // A queued request that outlives the process that accepted it. `turns` stays the answer; a job
  // row holds what is needed to RUN the turn and to SHOW it. Every write a worker makes carries its
  // `owner` and lands only while it still holds the lease (fencing), so two runners cannot both
  // land a result. Nothing calls these until the queue moves onto them.
  /**
   * One transaction: claim the turn, insert the job, store the photos unadopted. False, and nothing
   * written, when the turn was already claimed — the replay of a 202 already answered.
   */
  enqueueJob(userId: string, input: NewJob): Promise<boolean>;
  getJob(userId: string, clientId: string): Promise<JobRecord | null>;
  /** The caller's jobs, newest change first; `outcome` is the turn's answer once settled. */
  listJobs(userId: string, opts: { state: "active" | "settled" | "all"; since: number | null; cursor: string | null; limit: number }): Promise<{ jobs: JobRecord[]; cursor: string | null }>;
  /** The unadopted photos of a job, in order. */
  jobPhotos(userId: string, clientId: string): Promise<{ mime: string; bytes: Uint8Array }[]>;
  /** The worker's progress, fenced: false when `owner` no longer holds the lease. */
  jobProgress(userId: string, clientId: string, owner: string, step: number, items: object[]): Promise<boolean>;
  /** A follower's heartbeat: `followedUntil` moves to `until` (epoch ms). */
  followJob(userId: string, clientId: string, until: number): Promise<void>;
  /** Mark a job removed; false when it is not the caller's or already settled. */
  removeJob(userId: string, clientId: string): Promise<boolean>;
  /**
   * Settle under the lease: `turns.outcome` is written in the same transaction and the job's
   * unadopted photos go. False when `owner` no longer holds the lease.
   */
  settleJob(userId: string, clientId: string, owner: string, outcome: object): Promise<boolean>;
  /** The one push, claimed: true for exactly one caller, and only while nobody follows and the job is not removed. */
  claimPush(userId: string, clientId: string): Promise<boolean>;
  /**
   * One transaction, fenced: record `meal.id` on the job, insert the meal, and adopt the job's
   * unadopted photos. False, and nothing written, when `owner` no longer holds the lease or the job
   * already logged a meal.
   */
  landJobMeal(userId: string, clientId: string, owner: string, meal: MealRecord): Promise<boolean>;
  /**
   * The meal a chat-sent note job's router resolved (#1347), stamped on the job under the lease —
   * `landJobMeal`'s lighter sibling: the row already exists, nothing is inserted or adopted.
   * False when `owner` no longer holds the lease.
   */
  bindJobMeal(userId: string, clientId: string, owner: string, mealId: string): Promise<boolean>;
  /**
   * The next job this build can run — queued, or running with an expired lease and under two
   * attempts, whose kind is in `registry` at a `request_version` it reads — leased to `owner` for
   * `leaseMs`. Two concurrent claimers never get the same job, and a `grouped` entry's job with a
   * `group` waits while a running job shares it.
   */
  claimJob(owner: string, registry: { kind: string; version: number; grouped?: boolean }[], leaseMs: number): Promise<JobRecord | null>;
  /** Extend every lease `owner` holds; the number held. */
  heartbeatJobs(owner: string, leaseMs: number): Promise<number>;
  /** Shutdown: hand every job `owner` still runs back to the queue, so another replica claims it at once. */
  releaseJobs(owner: string): Promise<number>;
  /**
   * Settle with `outcome`, whoever holds it: a job nobody can run — created before `createdBefore`
   * and not held, or out of attempts with an expired lease. Returns the keys settled.
   */
  expireJobs(createdBefore: number, outcome: object): Promise<{ userId: string; clientId: string }[]>;
  /** The daily sweep: settled jobs last updated before `before`, and unadopted photos older than that. */
  forgetJobs(before: number): Promise<number>;
  /**
   * Job notifications for this replica: `job` when that job's row changed (progress, settle,
   * remove, expiry), `enqueued` when there may be a job to claim. Keys only, never content — a
   * reader re-reads through the scoped `getJob`. In Postgres it is `LISTEN eait_job` / `eait_jobs`
   * on one dedicated connection that reconnects by itself and can miss a notification while it
   * does, so every reader also polls. Resolves with the unsubscribe.
   */
  onJobNotify(handlers: { job: (userId: string, clientId: string) => void; enqueued: () => void }): Promise<() => Promise<void>>;

  // ── Health ─────────────────────────────────────────────────────────────────────────────────
  //
  // Daily aggregates read off the user's phone, plus each day's workout list — the one
  // sample-shaped exception, never a per-second series. Scoped like everything else: aggregates
  // are one row per `(user_id, date)`, workouts one per `(user_id, id)`.

  /**
   * Upsert a batch of days. Returns how many rows were written.
   *
   * Idempotent on `(user_id, date)` because the app re-reads a rolling window on every sync: health
   * data arrives late — a scale that syncs hours after the weigh-in, sleep written the following
   * morning, a watch backfilling a week — so a sync that only looked forward would miss all three.
   * Re-sending a day must correct it, not double it.
   *
   * A LATER read wins over an earlier one for the same day, wholesale. The phone aggregates from
   * the full window each time, so the newest batch is the most complete view of that day rather
   * than a delta to merge.
   *
   * `workouts` is the day's authoritative list when the phone read it. The field absent means the
   * lists are not part of this request at all; a date absent from it is likewise untouched. A date
   * present with an empty list deletes that day's workouts. Once a day has an authoritative list,
   * its aggregate `workouts` count is derived from that list — an aggregate-only later write must
   * not put the phone's raw count back over it.
   */
  putHealthDays(userId: string, days: HealthDay[], workouts?: readonly HealthWorkoutDay[]): Promise<number>;
  /** Scoped. `since` inclusive, most recent first — the same shape as `totalsSince`. */
  healthDaysSince(userId: string, since: string): Promise<HealthDay[]>;
  /** Scoped. One day's stored workout list, newest first. */
  healthWorkoutsForDate(userId: string, date: string): Promise<StoredHealthWorkout[]>;
  /** Scoped. `since` inclusive, newest first — every row carries the day its start was attributed to. */
  healthWorkoutsSince(userId: string, since: string): Promise<StoredHealthWorkout[]>;
  /**
   * Delete every health row dated before `before`, for EVERY account. Returns how many went.
   *
   * The one write in this port that is not scoped by `userId`, and it has to be: retention is a
   * property of the data, not of an account, so a sweep that needed a user id would keep the rows
   * of everybody who stopped opening the app — the accounts whose data is least defensible to hold.
   * It takes a DATE rather than a day count so the caller owns the boundary, which is the same
   * `windowStart(today, HEALTH_RETENTION_DAYS)` `recordHealthDays` refuses on ingest.
   *
   * Nothing served changes: every read is already inside that window. What changes is what is KEPT.
   * `HEALTH_RETENTION_DAYS` is documented as how old a row may be and still be stored, and until
   * this existed only the ingest bound enforced it — so an account open for six years held six
   * years of special-category data of which five were servable and the sixth was reachable by
   * nothing but a database dump (#562).
   */
  pruneHealthDaysBefore(before: string): Promise<number>;

  // ── Erasure ────────────────────────────────────────────────────────────────────────────────
  /**
   * Full account deletion. Everything, not a soft-delete flag.
   *
   * That INCLUDES the account's onboarding funnel rows, and the analytics cost of losing them is
   * accepted deliberately. Onboarding copy tells the user "deleting your account erases it" while
   * they are answering questions about their kidneys; keeping a per-user row of how they moved
   * through those questions would make that sentence false. The funnel is a tool, the promise is
   * not negotiable.
   */
  deleteUser(userId: string): Promise<void>;

  /**
   * Delete every account abandoned in the sense of #106 — no identity that reaches it, no meals,
   * and nothing used since `before` (epoch ms) — and say how many went.
   *
   * "Identity" is every provider but `device`: the install's own anonymous credential is the class
   * being swept, so it cannot be what keeps an account alive. Apple, Google and Telegram each
   * count — a row at one of them is a way back in, or a transport somebody is still listening on
   * even though `telegram` mints no session.
   *
   * The activity clock is `tokens.last_used_at`, the same `last_seen` the admin list shows: every
   * authenticated call slides it, so an anonymous account still opening the app is alive under
   * this test however empty of identities it is. An account holding no token at all is measured
   * from `created_at` — being younger than the window is itself a reason to leave it.
   *
   * Meals are the veto. One logged meal and the account is never touched — the legacy anonymous
   * phone accounts survive on this clause alone. So is any entitlement event, live or lapsed: a
   * purchaser's account is what the next renewal re-attaches to, and the sweep would otherwise
   * erase it between billings.
   *
   * So is ANY `onboarding_events` row (#3357): the answers of a dropped-out walk are kept forever,
   * and they ride in that table beside the profile they patched. The test is any event, not only
   * `answer` — a deleted account's events cascade with it, so exempting on `answer` alone would
   * still thin old funnel windows of their sessions. What the sweep removes is what is left: the
   * pure shell, a credential that never produced a funnel row — the install that died before its
   * first flush, or the `/start` mint whose fire-and-forget write never landed.
   *
   * Global like every sweep — "raw" in SCOPE, because each account's transaction takes a pool
   * connection of its own — and ONE transaction per account: the candidates are read first,
   * then each account's delete runs with the `deleteUser` lock prelude, the conditions still
   * evaluated inside the delete — an account that stops qualifying between the read and its turn
   * stays — so nothing interleaves between qualifying and going. An error on one account does not
   * stop the pass: it is skipped, the rest are swept, and the call reports how many failed, and
   * the first error — an account that fails every time must not shield the ones behind it.
   * Every account's dependents go with it by the cascade `deleteUser` relies on. Returns the
   * number really deleted.
   */
  pruneAbandonedAccounts(before: number): Promise<number>;

  /**
   * Cluster leadership for the work only one replica may do — the evening line, the sweeps, the
   * Telegram poll. True while this store holds the lock. In Postgres it is a session advisory
   * lock on a dedicated connection, so it is also released by `close()` and by the connection
   * dying — a crashed leader's successor is the next `tryLeadership()` anywhere to succeed.
   * Re-asking while held is the liveness check, not a second lock.
   */
  tryLeadership(): Promise<boolean>;
  /** Give the lock back early — a draining leader hands off rather than making the next one wait for a dead session. */
  releaseLeadership(): Promise<void>;

  close(): Promise<void>;
}

/** A blank profile for a freshly created user. Every answerable field starts null — onboarding is
 *  field-derived, so "never asked" must be distinguishable from "answered". */
/** An entitlement record with both grant clocks, as `moveEntitlement` reads it in either store. */
export interface ClockedEntitlement extends StoredEntitlement {
  expiresEventAt: string | null;
  lifetimeEventAt: string | null;
}

export interface FreeDaysState {
  subscriptionExpiresAt: string | null;
  bonusUntil: string | null;
  bankedDays: number;
}

/** Where the referral grants go with the free days: `stay` untouched, `to-bank` when a dated week moved into the bank, `to-date` when the bank folded back into a dated week. */
export type GrantsMove = "stay" | "to-bank" | "to-date";

export interface FreeDaysResult extends FreeDaysState {
  /** What the answer did to the grants — one value, so no caller re-derives it from before/after. */
  grants: GrantsMove;
}

export type FreeDaysAction =
  | { kind: "credit"; days: number; at: number }
  | { kind: "subscription"; expiresAt: string; at: number }
  | { kind: "transfer"; expiresAt: string | null; at: number }
  | { kind: "transfer-source"; at: number }
  | { kind: "merge"; other: FreeDaysState; expiresAt: string | null; at: number }
  | { kind: "reward-grant"; days: number; bucket: "bonus" | "banked"; at: number }
  | { kind: "reward-move"; bucket: "bonus" | "banked"; delta: number; at: number };

/**
 * The ONE rule both stores apply to free days: they never run inside a subscription period, paid
 * or trial. A credit while one is live waits in the bank. When a live period is written over a
 * dated week, the part still unused WHEN THE WRITE IS MADE moves to the same bank and the date is
 * cleared, so a redelivery cannot move it again. The period's own start is deliberately not the
 * measure: a notice arriving days late loses the overlap rather than inventing free time nobody
 * was given. Banked days are whole days while they wait behind a live period: spending floors
 * them, and banking an unused part rounds up. Pure, so the memory and Postgres stores cannot drift.
 *
 * A bank exists only beside a live period. When a merge or transfer leaves a row with none, the
 * unused part of its bank becomes a date instead: `referralBonusEnd` already says where that bank
 * runs out on its own clock, and the unused part is what remains after `now`, the subscription end
 * and any dated week. A bank whose subscription end is missing never started running — rows left
 * by the first transfers can still have that shape — so all of it is unused and none of it spends.
 * Because the answer is a date it keeps part days exactly and needs no lapse clock. A merge still
 * keeps only the later of two dated weeks; unused bank time is added after `now` or that date,
 * whichever is later. A lapsed period arriving by a transfer is not a clock of
 * the destination's, so it cannot move that access end. A live period written by merge or transfer
 * banks what remains of the one surviving date.
 *
 * Used free days are not given a second time (calodex#1347). A subscription write whose new end is
 * already over — and LATER than the moment the bank started to run, the later of the stored end
 * and any dated week — can no longer describe the bank: re-dating it would run the used part again.
 * So the bank's end stays where it was, and since a bank cannot exist under the new end's clock,
 * what it owes becomes a date — `referralBonusEnd` of the state before the write — with `grants:
 * "to-date"` so the grants bucket follows it. A date, not "subtract the whole days used": floor
 * gives up to a day back at every late notice, and ceil can cut access the person has right now.
 * Every other already-over case leaves the state as it was: a new end at or before the stored
 * one, a stored end that is missing (a bank that never started running), and a live period ended
 * early, whose bank runs from the new end as before.
 */
export function freeDays(state: FreeDaysState, action: FreeDaysAction): FreeDaysResult {
  const ms = (v: string | null | undefined): number => (v ? Date.parse(v) : NaN);
  const finite = (v: number): boolean => Number.isFinite(v);
  const spent = (s: FreeDaysState, at: number): FreeDaysState => {
    const subscription = ms(s.subscriptionExpiresAt);
    const bonus = ms(s.bonusUntil);
    const lapseAt = Math.max(finite(subscription) ? subscription : -Infinity, finite(bonus) ? bonus : -Infinity);
    // No subscription end means this bank's clock never started, whatever a legacy dated week says.
    if (s.bankedDays <= 0 || !finite(subscription) || lapseAt >= at) return s;
    return { ...s, bankedDays: Math.max(0, s.bankedDays - Math.floor((at - lapseAt) / 86_400_000)) };
  };
  const bankDated = (s: FreeDaysState, at: number): FreeDaysState => {
    const bonus = ms(s.bonusUntil);
    if (!finite(bonus) || bonus <= at) return s;
    return {
      ...s,
      bonusUntil: null,
      bankedDays: s.bankedDays + Math.ceil((bonus - at) / 86_400_000),
    };
  };
  /** `to-bank` exactly when `bankDated` moved a real date into the bank — a date that was ahead of `at`. */
  const toBank = (before: FreeDaysState, at: number): GrantsMove => {
    const bonus = ms(before.bonusUntil);
    return finite(bonus) && bonus > at ? "to-bank" : "stay";
  };
  /** The part of a row's bank still unused at `at`, in milliseconds, on the row's own clock. */
  const unusedBankMs = (s: FreeDaysState, at: number): number => {
    if (s.bankedDays <= 0) return 0;
    const subscription = ms(s.subscriptionExpiresAt);
    // A bank without the subscription end it waits behind never started running: the dated week
    // is free time of its own, not that clock. Legacy transfer rows can still hold this shape, and
    // every day in such a bank is unused no matter what `bonusUntil` says.
    if (!finite(subscription)) return s.bankedDays * 86_400_000;
    const end = ms(referralBonusEnd(s.bonusUntil, s.bankedDays, s.subscriptionExpiresAt));
    if (!finite(end)) return 0;
    const bonus = ms(s.bonusUntil);
    const started = Math.max(at, subscription, finite(bonus) ? bonus : -Infinity);
    return Math.max(0, end - started);
  };
  /** The row-end rule: no live period, so whatever the bank still owes becomes a date and the bank empties. */
  const endRow = (s: FreeDaysState, at: number): FreeDaysResult => {
    const unused = unusedBankMs(s, at);
    if (unused === 0) return { ...s, bankedDays: 0, grants: "stay" };
    const bonus = ms(s.bonusUntil);
    const base = Math.max(at, finite(bonus) ? bonus : -Infinity);
    return {
      ...s,
      bonusUntil: new Date(base + unused).toISOString(),
      bankedDays: 0,
      grants: "to-date",
    };
  };
  const laterDate = (a: string | null, b: string | null): string | null => {
    const ams = ms(a);
    const bms = ms(b);
    if (!finite(ams)) return b;
    if (!finite(bms) || ams >= bms) return a;
    return b;
  };

  if (action.kind === "credit") {
    if (entitlementActive(state.subscriptionExpiresAt, action.at)) {
      return { ...state, bankedDays: state.bankedDays + action.days, grants: "stay" };
    }
    const s = spent(state, action.at);
    const bonus = ms(s.bonusUntil);
    return {
      ...s,
      bonusUntil: new Date(Math.max(action.at, finite(bonus) ? bonus : 0) + action.days * 86_400_000).toISOString(),
      grants: "stay",
    };
  }

  if (action.kind === "merge") {
    if (!entitlementActive(action.expiresAt, action.at)) {
      const bonusUntil = laterDate(state.bonusUntil, action.other.bonusUntil);
      const unused = unusedBankMs(state, action.at) + unusedBankMs(action.other, action.at);
      if (unused === 0) return { ...state, bonusUntil, bankedDays: 0, grants: "stay" };
      const bonus = ms(bonusUntil);
      const base = Math.max(action.at, finite(bonus) ? bonus : -Infinity);
      return {
        ...state,
        bonusUntil: new Date(base + unused).toISOString(),
        bankedDays: 0,
        grants: "to-date",
      };
    }
    const here = spent(state, action.at);
    const there = spent(action.other, action.at);
    const merged = {
      ...state,
      bonusUntil: laterDate(here.bonusUntil, there.bonusUntil),
      bankedDays: here.bankedDays + there.bankedDays,
    };
    return { ...bankDated(merged, action.at), grants: toBank(merged, action.at) };
  }

  if (action.kind === "reward-grant") {
    // A referral week lands in the bucket the decider picked: 'banked' queues whole days behind the
    // live period; 'bonus' is a dated week that FOLDS whatever the bank still holds into the same
    // date — the bank runs out on its own clock (the later of the dated week and the subscription's
    // end, Postgres's `greatest` ignoring a null) — and `grants: "to-date"` flags the relabel so the
    // store can move the banked grants' bucket with it.
    if (action.bucket === "banked") {
      return { ...state, bankedDays: state.bankedDays + action.days, grants: "stay" };
    }
    const bonus = ms(state.bonusUntil);
    const expires = ms(state.subscriptionExpiresAt);
    const running = state.bankedDays > 0
      ? Math.max(finite(bonus) ? bonus : -Infinity, finite(expires) ? expires : -Infinity) + state.bankedDays * 86_400_000
      : -Infinity;
    return {
      ...state,
      bonusUntil: new Date(Math.max(action.at, finite(bonus) ? bonus : -Infinity, running) + action.days * 86_400_000).toISOString(),
      bankedDays: 0,
      grants: state.bankedDays > 0 ? "to-date" : "stay",
    };
  }

  if (action.kind === "reward-move") {
    // The grant's bucket moves by delta: the dated week never below now (an unset one stays unset),
    // the bank never below 0.
    if (action.bucket === "banked") {
      return { ...state, bankedDays: Math.max(0, state.bankedDays + action.delta), grants: "stay" };
    }
    const bonus = ms(state.bonusUntil);
    if (!finite(bonus)) return { ...state, grants: "stay" };
    return {
      ...state,
      bonusUntil: new Date(Math.max(action.at, bonus + action.delta * 86_400_000)).toISOString(),
      grants: "stay",
    };
  }

  if (action.kind === "transfer-source") return endRow(state, action.at);

  if (action.kind === "transfer") {
    if (!entitlementActive(action.expiresAt, action.at)) return endRow(state, action.at);
    const s = spent(state, action.at);
    return { ...bankDated(s, action.at), grants: toBank(s, action.at) };
  }

  if (!entitlementActive(action.expiresAt, action.at)) {
    const end = ms(state.subscriptionExpiresAt);
    const bonus = ms(state.bonusUntil);
    const ranFrom = Math.max(finite(end) ? end : -Infinity, finite(bonus) ? bonus : -Infinity);
    // The new end is later than the moment the bank started to run, so it cannot hold the bank's
    // clock: what the bank still owes becomes its own end, a date (#1347).
    if (state.bankedDays > 0 && finite(end) && ranFrom < ms(action.expiresAt)) {
      return {
        ...state,
        bonusUntil: referralBonusEnd(state.bonusUntil, state.bankedDays, state.subscriptionExpiresAt),
        bankedDays: 0,
        grants: "to-date",
      };
    }
    return { ...state, grants: "stay" };
  }
  const s = spent(state, action.at);
  return { ...bankDated(s, action.at), grants: toBank(s, action.at) };
}

/**
 * The state of a friend's row in `referral_grants`. `none` holds no row; `void` is the terminal
 * row a refund-before-payment or a pre-code payment leaves so nothing later earns; `live` earned
 * and may still be re-sized or revoked; `revoked` was a live grant taken back. Void and revoked are
 * both terminal — the distinction is how the row came to be, for readers of the transition table.
 */
export type ReferralGrantPhase = "none" | "void" | "live" | "revoked";

/** The only moves a grant row may make. Re-size is `live` to `live` — an event on the row, not a state. */
export const REFERRAL_GRANT_TRANSITIONS: Record<ReferralGrantPhase, readonly ReferralGrantPhase[]> = {
  none: ["void", "live"],
  void: [],
  live: ["revoked", "live"],
  revoked: [],
};

/** A `referral_grants` row as the decider needs it — `revokedAt` non-null covers both terminal shapes. */
export interface ReferralGrantRow {
  referrerId: string;
  eventAt: string;
  days: number;
  transactionId: string;
  originalTransactionId: string;
  revokedAt: string | null;
  bucket: "bonus" | "banked";
}

/**
 * What `decideReferralReward` needs to see — the stores fetch it under their locks and nothing
 * else decides. `friend.referredBy` and `grant.referrerId` are held separately ON PURPOSE: after a
 * merge they can differ (a friend merged into an account somebody else referred carries its grant
 * with its own referrer), and a new payment pays `friend.referredBy` while a revoke or re-size
 * moves the days of `grant.referrerId`. `referrer` maps EITHER account id to its free-day state.
 */
export interface ReferralRewardView {
  friend: { referredBy: string | null; referredAtMs: number | null } | null;
  grant: ReferralGrantRow | null;
  /** A `referral_refunds` row already stands for this store transaction. */
  refunded: boolean;
  /** A grant row already holds this subscription's `original_transaction_id`. */
  subscriptionTaken: boolean;
  referrer: Record<string, FreeDaysState>;
  now: number;
}

export type ReferralRewardEvent =
  | { kind: "payment"; eventAt: string; days: number; transactionId: string; originalTransactionId: string }
  | { kind: "refund"; transactionId: string };

export type ReferralGrantWrite =
  | { kind: "insert-void"; referrerId: string; eventAt: string; transactionId: string; revokedAt: string }
  | { kind: "insert-live"; referrerId: string; eventAt: string; days: number; transactionId: string; originalTransactionId: string; bucket: "bonus" | "banked" }
  | { kind: "resize"; days: number; eventAt: string; transactionId: string }
  | { kind: "revoke"; revokedAt: string };

export type ReferralRewardOutcome = "nothing" | "void-friend" | "revoke" | "grant" | "resize";

export interface ReferralRewardDecision {
  /** What the grant row does; `writes.refund` can accompany `nothing` — a mismatched refund still writes its row. */
  outcome: ReferralRewardOutcome;
  /** The port's boolean: a payment answers it for `grant`/`resize`, a refund for `revoke`. */
  applied: boolean;
  writes: {
    refund: { transactionId: string; at: string } | null;
    grant: ReferralGrantWrite | null;
    freeDays: { accountId: string; state: FreeDaysResult } | null;
    /** `freeDays`'s `grants === "to-date"` lifted out: the store relabels the folded banked grants 'bonus'. */
    relabelBanked: boolean;
  };
}

/** The phase a row sits in, `void` the terminal shape a zero-day revoked row holds. */
const referralGrantPhase = (grant: ReferralGrantRow | null): ReferralGrantPhase =>
  grant === null ? "none" : grant.revokedAt !== null ? (grant.days === 0 ? "void" : "revoked") : "live";

const PHASE_OF_WRITE: Record<ReferralGrantWrite["kind"], ReferralGrantPhase> = {
  "insert-void": "void",
  "insert-live": "live",
  resize: "live",
  revoke: "revoked",
};

/**
 * The ONE referral-reward decision both stores apply (#1381): a payment or a refund names a friend,
 * and this answers the grant row's move, where its days go, and the port's boolean. Pure, so the
 * memory and Postgres stores cannot drift; every timestamp written is `view.now`'s.
 *
 * The rule in one pass. A payment before the code applied is not a referral: a live grant it
 * contradicts is taken back (still answering false) and with none a void row takes the key so no
 * renewal earns. A payment on time earns once: refunded or already-paid subscriptions earn nothing,
 * a live grant re-sizes to an EARLIER period delivered late by the difference in its own bucket,
 * and a new grant pays `friend.referredBy` — banked behind a live period, dated week otherwise.
 * A refund writes its row whenever the friend is referred (a payment may still be on the way),
 * voids a friend that never earned, and revokes the live grant naming its own transaction.
 */
export function decideReferralReward(view: ReferralRewardView, event: ReferralRewardEvent): ReferralRewardDecision {
  const before = referralGrantPhase(view.grant);
  const decision = decideReferralRewardIn(view, event);
  const write = decision.writes.grant;
  if (write !== null && !REFERRAL_GRANT_TRANSITIONS[before].includes(PHASE_OF_WRITE[write.kind])) {
    throw new Error(`decideReferralReward: ${before} -> ${write.kind} is not a listed move`);
  }
  return decision;
}

function decideReferralRewardIn(view: ReferralRewardView, event: ReferralRewardEvent): ReferralRewardDecision {
  const isoNow = new Date(view.now).toISOString();
  const noWrites: ReferralRewardDecision["writes"] = { refund: null, grant: null, freeDays: null, relabelBanked: false };
  const nothing = (writes = noWrites): ReferralRewardDecision => ({ outcome: "nothing", applied: false, writes });
  const grant = view.grant;
  const phase = referralGrantPhase(grant);
  const liveGrant = phase === "live" ? grant : null;
  const referrerOf = (id: string): FreeDaysState => {
    const state = view.referrer[id];
    if (state === undefined) throw new Error(`decideReferralReward: the view lacks ${id}'s free-day state`);
    return state;
  };
  const moveDays = (g: ReferralGrantRow, delta: number): ReferralRewardDecision["writes"]["freeDays"] => ({
    accountId: g.referrerId,
    state: freeDays(referrerOf(g.referrerId), { kind: "reward-move", bucket: g.bucket, delta, at: view.now }),
  });

  if (event.kind === "refund") {
    if (event.transactionId === "") return nothing();
    const friend = view.friend;
    // The refund row and the void stand-in are for a referred account; the REVOKE is not gated on
    // `referred_by` — a friend merged into its own referrer carries a live grant while its
    // `referred_by` is null, and that refund still takes the grant back (calodex#1345).
    const referred = friend !== null && friend.referredBy !== null;
    const refund = referred ? { transactionId: event.transactionId, at: isoNow } : null;
    if (referred && phase === "none") {
      // Refunded before any payment was granted: the friend is void, and nothing later earns.
      return {
        outcome: "void-friend", applied: false,
        writes: { ...noWrites, refund,
          grant: { kind: "insert-void", referrerId: friend!.referredBy!, eventAt: isoNow, transactionId: event.transactionId, revokedAt: isoNow } },
      };
    }
    if (liveGrant !== null && liveGrant.transactionId === event.transactionId) {
      return {
        outcome: "revoke", applied: true,
        writes: { ...noWrites, refund,
          grant: { kind: "revoke", revokedAt: isoNow }, freeDays: moveDays(liveGrant, -liveGrant.days) },
      };
    }
    // A refund naming another transaction than the live grant's writes the refund row only.
    return nothing({ ...noWrites, refund });
  }

  const friend = view.friend;
  if (friend === null) return nothing();
  const atMs = Date.parse(event.eventAt);
  if (friend.referredAtMs === null) return nothing();
  if (friend.referredAtMs > atMs) {
    // PAID BEFORE THE CODE APPLIED, delivered late: not a referral at all. A grant already made is
    // taken back, from the bucket it went to — and still answers false; with none, a void row takes
    // the key so no renewal earns.
    if (liveGrant !== null) {
      return {
        outcome: "revoke", applied: false,
        writes: { ...noWrites, grant: { kind: "revoke", revokedAt: isoNow }, freeDays: moveDays(liveGrant, -liveGrant.days) },
      };
    }
    if (phase === "none" && friend.referredBy !== null) {
      return {
        outcome: "void-friend", applied: false,
        writes: { ...noWrites,
          grant: { kind: "insert-void", referrerId: friend.referredBy, eventAt: event.eventAt, transactionId: event.transactionId, revokedAt: isoNow } },
      };
    }
    return nothing();
  }
  if (phase === "none") {
    if (friend.referredBy === null) return nothing();
    if (view.refunded) return nothing();
    // '' is a delivery that named no subscription at all and so never collides.
    if (event.originalTransactionId !== "" && view.subscriptionTaken) return nothing();
    const referrer = view.referrer[friend.referredBy];
    if (referrer === undefined) return nothing();
    // WHERE IT GOES: a referrer paying for a live period banks the days behind it, any other gets a
    // dated week from now.
    const bucket = entitlementActive(referrer.subscriptionExpiresAt, view.now) ? "banked" as const : "bonus" as const;
    const state = freeDays(referrer, { kind: "reward-grant", days: event.days, bucket, at: view.now });
    return {
      outcome: "grant", applied: true,
      writes: { ...noWrites,
        grant: { kind: "insert-live", referrerId: friend.referredBy, eventAt: event.eventAt, days: event.days,
                 transactionId: event.transactionId, originalTransactionId: event.originalTransactionId, bucket },
        freeDays: { accountId: friend.referredBy, state }, relabelBanked: state.grants === "to-date" },
    };
  }
  if (liveGrant !== null) {
    if (view.refunded) return nothing();
    // An EARLIER paid period than the one granted from, delivered late, re-sizes it by the difference.
    if (Date.parse(liveGrant.eventAt) <= atMs) return nothing();
    return {
      outcome: "resize", applied: true,
      writes: { ...noWrites,
        grant: { kind: "resize", days: event.days, eventAt: event.eventAt, transactionId: event.transactionId },
        freeDays: moveDays(liveGrant, event.days - liveGrant.days) },
    };
  }
  return nothing();
}

/**
 * The ONE rule both stores apply to a TRANSFER (#687), pure so the two cannot drift. Per grant:
 * the source must HOLD it under a clock older than the transfer, and the destination takes it
 * unless it holds a LIVE grant of that kind that wins: for a subscription the later-ending one, for
 * a lifetime the newer clock. A lapsed grant never blocks a live one. A grant the destination does not take stays on the source. A grant that moves goes whole
 * (date, trial flag, product) and is stamped with the transfer clock on BOTH sides. That orders
 * A→B→A correctly and fences a delivery generated before the transfer off the source. Null when
 * nothing moves, which is what a duplicate delivery finds.
 */
export function planTransfer(
  from: ClockedEntitlement, into: ClockedEntitlement | null, at: string, now: number,
): { from: ClockedEntitlement; into: ClockedEntitlement } | null {
  const t = Date.parse(at);
  const before = (c: string | null) => c !== null && Date.parse(c) < t;
  const newer = (a: string | null, b: string | null) => a !== null && (b === null || Date.parse(a) > Date.parse(b));
  const stamp = (c: string | null | undefined) => (c != null && Date.parse(c) > t ? c : at);
  const subLive = into?.expiresAt != null && Date.parse(into.expiresAt) > now;
  // Two LIVE subscriptions: the later end wins, not the newer clock. A monthly bought last week must
  // not push out an annual that still runs for ten months.
  const takeSub = from.expiresAt !== null && before(from.expiresEventAt) &&
    (!subLive || Date.parse(from.expiresAt) > Date.parse(into!.expiresAt!));
  const takeLife = from.lifetimeProductId !== null && before(from.lifetimeEventAt) &&
    (into?.lifetimeProductId == null || newer(from.lifetimeEventAt, into.lifetimeEventAt));
  if (!takeSub && !takeLife) return null;
  const base: ClockedEntitlement = into ?? {
    expiresAt: null, expiresEventAt: null, trial: false, lifetimeProductId: null, lifetimeEventAt: null,
    productId: "", eventAt: at,
  };
  return {
    into: {
      ...base,
      ...(takeSub ? {
        expiresAt: from.expiresAt, expiresEventAt: stamp(into?.expiresEventAt), trial: from.trial === true,
        productId: from.productId, store: from.store ?? null,
      } : {}),
      ...(takeLife ? { lifetimeProductId: from.lifetimeProductId, lifetimeEventAt: stamp(into?.lifetimeEventAt) } : {}),
      eventAt: stamp(into?.eventAt),
      // Something moved, so the most recently applied grant on the destination is the source's.
      sandbox: from.sandbox === true,
    },
    from: {
      ...from,
      ...(takeSub ? { expiresAt: null, expiresEventAt: at, trial: false } : {}),
      ...(takeLife ? { lifetimeProductId: null, lifetimeEventAt: at } : {}),
      eventAt: stamp(from.eventAt),
    },
  };
}

/**
 * What the survivor of a merge holds, for both stores. The subscription follows `planTransfer`'s
 * rule: a live one beats a lapsed one, the later end wins between two live ones, and only between two
 * lapsed ones does the newer event. The unlock is one product, so its newer event is the truth,
 * a refund included. Clocks only move forward. Null when the merged-away account holds no record.
 */
export function mergeEntitlements(
  from: ClockedEntitlement | null, into: ClockedEntitlement | null, now: number,
): ClockedEntitlement | null {
  if (from === null) return into;
  if (into === null) return from;
  const ms = (v: string | null) => (v === null ? -Infinity : Date.parse(v));
  const later = (a: string | null, b: string | null) => (ms(a) > ms(b) ? a : b);
  const fromLive = ms(from.expiresAt) > now;
  const intoLive = ms(into.expiresAt) > now;
  const takeSub = fromLive || intoLive
    ? fromLive && (!intoLive || ms(from.expiresAt) > ms(into.expiresAt))
    : ms(from.expiresEventAt) > ms(into.expiresEventAt);
  const takeLife = ms(from.lifetimeEventAt) > ms(into.lifetimeEventAt);
  const sub = takeSub ? from : into;
  return {
    expiresAt: sub.expiresAt, expiresEventAt: later(from.expiresEventAt, into.expiresEventAt),
    trial: sub.trial === true, productId: sub.productId, store: sub.store ?? null,
    lifetimeProductId: (takeLife ? from : into).lifetimeProductId,
    lifetimeEventAt: later(from.lifetimeEventAt, into.lifetimeEventAt),
    eventAt: later(from.eventAt, into.eventAt)!,
    sandbox: (takeSub || takeLife ? from : into).sandbox === true,
  };
}

export function blankProfile(userId: string, lang: Lang): Profile {
  return {
    user_id: userId, lang, goal: null, sex: null, birth_year: null, height_cm: null,
    weight_kg: null, weight_measured_at: null, target_weight_kg: null, activity: null, pace: null,
    units: null, struggles: null, counted_before: null, barriers: null, situations: null, streak_goal_days: null, fiber_goal_g: null, sugar_goal_g: null, sodium_goal_mg: null, milestone_celebrations: true, streak_on_home: true, addback_burned: true, addback_rollover: true, meal_focus_offer: true, country: null,
    restrictions: [], medical_limitations: null, food_allergies: null, product_limitations: null,
    onboarded_at: null,
    filled_fields: [],
  };
}

/**
 * What one delivered purchase event does to an account: ONE pure decision for the subscription
 * clock and the lifetime clock, so `putEntitlement` in both stores only loads, asks and writes.
 * A patch speaks for exactly one grant's stream: a late renewal is stale only against other
 * subscription events, never against the unlock, and clearing the unlock is conditional on the
 * stored product being the one the event names — checked by the decision on the record the caller
 * read under the row's lock, never re-checked by the write.
 *
 * Answers a refusal or the full new record: for a subscription event `freeDays` carries the new
 * free-day state and where its grants go; a lifetime event does not touch them (`null`).
 */
export type PurchaseDecision =
  | { applied: false; reason: "stale" | "not-this-product" | "empty" }
  | { applied: true; record: ClockedEntitlement; freeDays: FreeDaysResult | null };

export function decidePurchase(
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
    return {
      applied: true,
      record: {
        expiresAt: patch.expiresAt, expiresEventAt: patch.eventAt,
        lifetimeProductId: record?.lifetimeProductId ?? null,
        lifetimeEventAt: record?.lifetimeEventAt ?? null,
        productId: patch.productId, eventAt,
        trial: patch.trial === true, store: patch.store ?? null, sandbox: patch.sandbox === true,
      },
      freeDays: freeDays(free, { kind: "subscription", expiresAt: patch.expiresAt, at: now }),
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

/**
 * What a transfer does to both accounts: `planTransfer` decides the records, and each side's
 * `freeDays` is null when its free days are not touched — the destination's only when its
 * resulting record carries a subscription end, live or not, the source's only when its own
 * period left, decided from the record BEFORE the transfer cleared it.
 */
export interface TransferDecision {
  from: { record: ClockedEntitlement; freeDays: FreeDaysResult | null };
  into: { record: ClockedEntitlement; freeDays: FreeDaysResult | null };
}

export function decideTransfer(
  from: ClockedEntitlement, into: ClockedEntitlement | null,
  fromFree: FreeDaysState, intoFree: FreeDaysState,
  eventAt: string, now: number,
): TransferDecision | null {
  const plan = planTransfer(from, into, eventAt, now);
  if (plan === null) return null;
  const intoDays = plan.into.expiresAt === null ? null
    : freeDays(intoFree, { kind: "transfer", expiresAt: plan.into.expiresAt, at: now });
  const fromDays = from.expiresAt === null || plan.from.expiresAt !== null ? null
    : freeDays({ ...fromFree, subscriptionExpiresAt: from.expiresAt }, { kind: "transfer-source", at: now });
  return {
    from: { record: plan.from, freeDays: fromDays },
    into: { record: plan.into, freeDays: intoDays },
  };
}
