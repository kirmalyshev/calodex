// The HTTP contract, imported by BOTH the server that implements it and the client that calls it.
//
// This is the reason the repo is a monorepo. In two repos the contract is a document that goes
// stale; here, renaming a field breaks `bun run typecheck` in the app and the backend in the same
// command. Nothing in this file may import from `backend` or `src/mobile`.

import type {
  ActivityLevel, Barrier, CountedBefore, DailyTotals, DayTotals, Goal, Lang, MealItem,
  MealRecord, Pace, Profile, Sex, Situation, Struggle, StreakGoal, Units,
} from "./types.ts";
import { FOCUS_MINUTES } from "./types.ts";
import type { Diet } from "./targets.ts";
import type { MedicalOptionId } from "./restrictions.ts";
import type { FirstVerdictArm, OnboardingContent, WelcomePlateAsset, WelcomeImageKey, OnboardingEvent } from "./onboarding.ts";
import type { ServedScreens } from "./screen-template.ts";
import type { ExampleTable, ServedExample } from "./onboarding-example.ts";
import type { AnalyticsServerContext } from "./analytics.ts";
import type { TargetBasis } from "./targets.ts";
import type { ChatSpeaker, ConfirmMealResult, HandleTextResult, LogPhotoResult, MealChanged, MealProposed, MealRedated, MealUpdated, Refusal, TargetGone } from "./results.ts";
import type { HealthDay, HealthWorkoutDay, MealFingerprint } from "./health.ts";
import type { BmiRange } from "./scores.ts";
import { WEIGHT_RANGES, type ChartDay, type WeightRange } from "./ui/charts.ts";
import type { Entitlement } from "./entitlement.ts";
import { isMealReminders, type MealReminders } from "./meal-reminders.ts";
import type { ExitOfferSwitches, PaywallPromo, WebPaywall } from "./paywall.ts";
import type { ScriptedLineId } from "./chat.ts";
import type { ChatPromptId } from "./onboarding-chat.ts";
import type { DayCalories } from "./budget.ts";
import type { FoodTargets } from "./types.ts";
import type { MicroGoals } from "./micro-goals.ts";
import type { StreakMark, StreakRead } from "./dates.ts";
import { SNAPSHOT_MICROS, type FoodAttribution, type FoodRef, type OffProduct } from "./foods.ts";

/** Bumped when a change is not backwards compatible. Shipped apps outlive the server they were built against. */
export const API_VERSION = "v1";

/**
 * Refusals map to status codes ONCE, here, so the server's encoder and the client's decoder cannot
 * disagree. `not-onboarded` is 403 rather than 401 on purpose: the caller authenticated fine, they
 * simply have no profile yet, and a 401 sends a well-behaved client into a token-refresh loop it
 * can never win.
 */
export const REFUSAL_STATUS = {
  "not-onboarded": 403,
  /**
   * Legacy refusal, kept for shipped clients and surfaces that still require an identity. The
   * current engine judges an anonymous account by the paywall instead. 403 for the same reason
   * `not-onboarded` is: the caller authenticated fine.
   */
  "identity-required": 403,
  "not-food": 422,
  "cap-exceeded": 429,
  "subscription-required": 402,
  "analysis-failed": 502,
  /**
   * The provider's own account refused (401/402 — out of credit, a dead key, ieat-app#3435).
   * 503 says it plainly: OUR service is unavailable, try later — the honest state the generic
   * `analysis-failed` could not draw. The charge is refunded and the operator is alerted.
   */
  "provider-down": 503,
  "unsupported-image": 415,
  /** A label scan that read no label (ieat-app#2087): refused unbilled, the same 422 as `not-food`. */
  "unreadable-label": 422,
  "no-photo": 404,
  /**
   * The meal's numbers changed under a write that was computed from an older read (ieat-app#2695): a
   * chat correction or a photo re-read (refused on the first conflict), or an unpinned manual edit
   * that lost three races. Nothing was overwritten. 409, and the app and the Telegram catalog word
   * it as "that meal just changed, look again" (the web chat page shows its try-again notice); the
   * retry reads the new numbers. A billed turn that ends here stays charged: the model call had run.
   */
  "meal-changed": 409,
  /**
   * Email sign-in (#569): the code typed did not match the live one, and it may be tried again —
   * five wrong tries burn it, which is when `code-dead` takes over. 401 like `sign-in-failed`,
   * because a wrong credential is not a malformed request.
   */
  "code-wrong": 401,
  /**
   * The code can never match again: expired (ten minutes), already used, burnt by five wrong
   * tries, superseded by a newer send — or never sent. One answer for all of them, 410 because
   * the resource is gone rather than the guess wrong.
   */
  "code-dead": 410,
  /**
   * Refer a friend (#899): the code matches no account. Nothing stored; the field keeps what was
   * pasted, so a typo is one fix. Also the answer to input that is not a code at all.
   */
  "referral-unknown": 422,
  /** The code is this account's own. Refused, nothing stored, no week. */
  "referral-own": 422,
  /** This account already joined with a code. The first one stands; this grants nothing. */
  "referral-already": 409,
  /**
   * This account has already bought eait — a paid period or the lifetime unlock, live or not; a
   * free trial that never converted does not count. A referral is for somebody who has not paid
   * yet, so nothing is stored and nobody's week moves.
   */
  "referral-paid": 409,
  /** A promo code (S4, #3695): the code matches nothing, or is not a code at all. Nothing stored. */
  "promo-unknown": 422,
  /** The code's end date has passed. Nothing stored. */
  "promo-expired": 410,
  /** The code's redemption cap is spent. Nothing stored. */
  "promo-exhausted": 409,
  /** This account already redeemed a free code: one per account, ever. Nothing stored. */
  "promo-already": 409,
  /**
   * The share card (ieat-app#3876) in a locale whose script the renderer cannot shape — the Indic
   * scripts and Arabic. The card simply does not exist for them (text share is theirs), so 422 in
   * the shape of every other "this input cannot be processed" refusal. Shaping is ieat-app#3884.
   */
  "card-language-unsupported": 422,
  /**
   * The share card's bounded render queue is full. 429 like every other transient service
   * allowance: nothing about the meal is wrong, nothing was stored or charged, and a retry later
   * is the honest answer. This is a refusal rather than `rate-limited` because the bound is the
   * renderer's concurrency budget, not the caller's address allowance.
   */
  "card-render-busy": 429,
} as const;
export type RefusalKind = keyof typeof REFUSAL_STATUS;

/** Every `Refusal` member has a status: a kind added to `Refusal` and not to the map fails here, not as a 500 at runtime. */
export type RefusalHasStatus = Refusal["kind"] extends RefusalKind ? true : never;
const _refusalHasStatus: RefusalHasStatus = true;
void _refusalHasStatus;

/**
 * A streamed route's LAST line when the server itself failed mid-turn (#514): the JSON path's 500
 * `internal`, in-band because the 200 went out with the first byte. The photo route writes it, and
 * so does the text turn since it streams too (#508).
 *
 * NOT A REFUSAL, AND NOT `analysis-failed`. The throw can come after the meal was inserted, so
 * nobody knows whether it was logged, and every client words it that way: "try again" would pay
 * for the meal twice and log it twice. A stream that closes with no last line is the same unknown.
 * `analysis-failed` stays what the engine returns and nothing else.
 */
export const OUTCOME_UNKNOWN = "outcome-unknown";
/**
 * Why a QUEUED job ended unknown (ieat-app#2187). Additive: a build that reads only `kind` is unchanged.
 * `timeout` outran its budget, `error` threw, `worker-lost` died with a note that is never re-run,
 * `expired` was never claimed. The wording is the client's.
 */
export type FailWhy = "timeout" | "error" | "worker-lost" | "expired";
/**
 * `text` is a failed NOTE's own words, handed back so the client can restore the composer.
 * `mealId` (ieat-app#2674) is the meal a PHOTO job wrote before it ended unknown: set only on a job snapshot, by
 * the job's own record, so a client resolves the row by job id and never by matching the day's meals. Absent when the job wrote none, and on an older server.
 */
export type OutcomeUnknown = { kind: typeof OUTCOME_UNKNOWN; why?: FailWhy; text?: string; mealId?: string };

/**
 * The server's effective limits, as told to the client.
 *
 * These are ENV-CONFIGURED on the server (`EAIT__BACKEND__MAX_UPLOAD_MB`, `EAIT__BACKEND__MAX_PHOTOS_PER_MEAL`) and therefore
 * differ between environments — which is exactly why they are sent rather than compiled into the
 * app. A limit the server enforces and the client separately hardcodes is two numbers that must
 * agree, and the failure when they stop agreeing is a user picking four photos and being refused
 * by a server that allows two.
 *
 * The constants below are the DEFAULTS and the fallback for a client that has not loaded a profile
 * yet. They are not the authority; the server is.
 */
export interface Limits {
  maxUploadBytes: number;
  maxPhotosPerMeal: number;
  /**
   * The longest typed message or caption this server takes, as `text.length` counts it (UTF-16
   * code units); longer is a 400. Absent from an older server: the client then checks nothing
   * before a send and shows the refusal.
   */
  maxTextChars?: number;
  /**
   * Photos an ENTITLED account may have analyzed today; zero means no daily cap on this server.
   * Without an entitlement the number is moot — `subscriptionRequired` is the whole story — and it is sent
   * unconditionally because the app must never work it out: the server decides the tier.
   */
  dailyPhotoCap: number;
  /**
   * Whether this account is refused a meal until it subscribes. True for every account with no
   * live entitlement on an instance that runs the paywall once any free analyses (`freeAnalysesLeft`)
   * are spent. The app reads it beside `entitlement.active` to put the ask where the camera and the
   * composer were — but the refusal is the authority, and the sheet is only its rendering.
   */
  subscriptionRequired: boolean;
  /**
   * Free analyses this unentitled account still has left before the paywall refuses (#3942):
   * `max(0, effective - spent)`, where `effective` is the largest of any admin grant, T1's arm,
   * and `EAIT__BACKEND__FREE_ANALYSES`. Zero when entitled, when the paywall is off, or once
   * spent. Computed server-side; never a client counter.
   */
  freeAnalysesLeft: number;
  /**
   * Typed messages this server holds unanswered for an account without access
   * (`EAIT__BACKEND__HELD_MESSAGES_CAP`). The next one is refused like a message without
   * `holdUnpaid` and nothing is stored.
   */
  heldMessagesCap: number;
  /**
   * Legacy sign-in flag, kept because shipped builds still read it. Sign-in is optional now, so
   * the current server always sends false: no account owes an identity, whatever it has bought.
   */
  identityOwed: boolean;
  /**
   * How many days back the diary can be asked about, counting today.
   *
   * IT BOUNDS THE MARKS, NOT THE DAYS. The date picker draws a month at a time and marks the days
   * that have meals on them; the marks come from `GET /v1/diary/week`, which refuses a window
   * wider than this. `GET /v1/diary/day` refuses nothing — it validates the shape of a date and
   * no more — so a day outside this window is still perfectly viewable, and the picker still
   * offers it. What the picker cannot do out there is say whether it has meals on it.
   *
   * Sent rather than compiled in, because that boundary is where the app is most tempted to
   * invent: a month drawn with no dots is indistinguishable from a month nobody ate in, and
   * neither the label nor the footer may claim the second when it only knows the first.
   */
  diaryWindowDays: number;
  /**
   * The server's budget for ONE model call, in ms — `EAIT__BACKEND__LLM_TIMEOUT_MS` as this server
   * is actually running it.
   *
   * SENT, BECAUSE IT IS ENV-CONFIGURED. It differs between environments and production sets it
   * explicitly, so an app that computed its wait from a number compiled into its binary is the
   * second copy this interface exists to abolish — and the failure is silent in the worst
   * direction: the phone abandons a turn the server is still running and still billing, with no
   * error on either side.
   *
   * THE PER-CALL NUMBER RATHER THAN A WAIT, because how many budgets a turn spends depends on the
   * ROUTE and only the client knows which one it is about to call. `clientModelTimeoutMs` turns it
   * into a wait with `PHOTO_MODEL_CALLS` or `TEXT_MODEL_CALLS`; `DEFAULT_MODEL_TIMEOUT_MS` is the
   * fallback for a client with no profile yet, exactly as `maxPhotosPerMeal` is.
   */
  modelCallTimeoutMs: number;
  /**
   * Whether this server signs in by email (#569). False when it has no mailer (no Resend key):
   * the routes answer 404 and the client draws no "Continue with email". Sent, never compiled in,
   * because whether a key is configured is a fact about the environment, not the build.
   */
  emailSignIn: boolean;
  /**
   * The JPEG quality of the copy the model reads (ieat-app#3421), from
   * `PHOTO_COMPRESSION_MIN` through `PHOTO_COMPRESSION_MAX` — ONE coefficient, set by the admin and
   * applied by the server (#4309). Clients keep their own copy at `PHOTO_KEEP_QUALITY`; builds from
   * before #4309 still encode at this one.
   */
  photoCompression: number;
  /**
   * The longest edge, in px, of the copy the model reads (ieat-app#3421), from
   * `PHOTO_MAX_EDGE_MIN` through `PHOTO_MAX_EDGE_MAX`. The second knob beside `photoCompression`,
   * with the same readers.
   */
  photoMaxEdge: number;
}

/** Fallback only — see `Limits`. Total upload size, above which a large POST is a DoS. */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
/** Fallback only — see `Limits`. Several angles of ONE plate, one analysis, one billed call. */
export const MAX_PHOTOS_PER_MEAL = 4;
/**
 * The default for `Limits.photoCompression`: the quality every client encoded at before the
 * coefficient existed, so the admin's untouched setting compresses exactly as much as it always
 * did (ieat-app#3421).
 */
export const PHOTO_COMPRESSION_DEFAULT = 0.8;
/** The default for `Limits.photoMaxEdge`. */
export const PHOTO_MAX_EDGE_DEFAULT = 768;
/**
 * What a client keeps of a photo (#4309): the user's own copy, in original quality. The model reads a
 * smaller copy the SERVER makes (`photoMaxEdge`, `photoCompression`). 4032 px is a 12 MP frame, which
 * leaves `MAX_PHOTOS_PER_MEAL` of them under `MAX_UPLOAD_BYTES`; the re-encode also drops EXIF.
 */
export const PHOTO_KEEP_MAX_EDGE = 4032;
export const PHOTO_KEEP_QUALITY = 0.9;
/** One kept frame's byte budget: `MAX_PHOTOS_PER_MEAL` of them fit `MAX_UPLOAD_BYTES`. A client steps the quality down to meet it. */
export const PHOTO_KEEP_MAX_BYTES = 4_500_000;
/** What one of `count` frames may weigh under the server's `Limits.maxUploadBytes`, with 5% left for the form around them. */
export const photoByteBudget = (maxUploadBytes: number, count: number): number =>
  Math.min(PHOTO_KEEP_MAX_BYTES, Math.floor((maxUploadBytes * 0.95) / Math.max(1, count)));
/** The largest longest-edge the admin may set. */
export const PHOTO_MAX_EDGE_MAX = 2048;
/** The smallest longest-edge the admin may set. */
export const PHOTO_MAX_EDGE_MIN = 512;
/** The widest the admin may open the coefficient: lossless JPEG. */
export const PHOTO_COMPRESSION_MAX = 1;
/** The smallest the admin may set the coefficient: below this a photo degrades past what the model can read. */
export const PHOTO_COMPRESSION_MIN = 0.1;
/**
 * How far back this product looks, in days: five years.
 *
 * ONE NUMBER, FOUR JOBS, and they must agree. It is how old a health row may be and still be
 * stored (`engine/health.ts`), the widest trend a client may read back, how far the phone's FIRST
 * sync reaches into the health store (`lib/health/index.ts`), and — below — how far the diary's
 * per-day totals can be asked for, because the health screen draws intake on the same axis as
 * energy burned and two series with two horizons is a chart whose left half is silent about food.
 *
 * THE FIRST JOB IS TWO BOUNDS, not one. `recordHealthDays` refuses a day older than this on the way
 * IN, and `pruneAgedHealthDays` deletes a stored day once it ages past it — at startup and once a
 * day. Only the ingest bound existed until #562, so "still be stored" was true of what the product
 * would serve and false of what the database held: a day accepted five years ago simply stayed.
 *
 * Five years rather than the two it used to be because the screen has a year view now, and a year
 * view over two years is two points. It is also what bounds rows per user: accounts are free and
 * the health route is not billed, so without a window a client could write four hundred distinct
 * dates per request, spanning centuries, for as long as it cared to. The `(user_id, date)` key
 * stops one date being stored twice; it does nothing about a client that simply never repeats one.
 */
export const HEALTH_RETENTION_DAYS = 5 * 365 + 1;

/**
 * How far back the diary answers for. THE AUTHORITY, imported by the route that enforces it and
 * sent to the app in `Limits.diaryWindowDays` — one number, not a matched pair. Tied to the
 * health horizon for the reason given there.
 *
 * DEPRECATED (#103) with the `days`-window read it bounds — see {@link ROUTES.week}. The range
 * read's bound is {@link DIARY_RANGE_MAX_DAYS}, a contract constant rather than a sent limit for
 * the same reason `MAX_HEALTH_DAYS_PER_BATCH` is one: it is not env-configured, so the shared
 * package is already the single authority on both sides.
 */
export const DIARY_WINDOW_DAYS = HEALTH_RETENTION_DAYS;

/**
 * The widest span `GET /v1/diary/days` answers, in calendar days. Thirty-one is a month: the
 * picker's grid and the week strip ask for the days they draw and no more, and a cap is what
 * keeps a dense per-day answer from becoming the whole diary in one response.
 */
export const DIARY_RANGE_MAX_DAYS = 31;

/**
 * The most meal ids `GET /v1/diary/meal-dates` answers in one call — a mirror's reconciliation
 * batch (#1543). A contract constant like {@link DIARY_RANGE_MAX_DAYS}: not env-configured, so the
 * shared package is already the single authority on both sides.
 */
export const MEAL_DATES_MAX_IDS = 50;

/**
 * What the liveness probe answers.
 *
 * DECLARED HERE BECAUSE A SHELL SCRIPT PARSES IT. `scripts/screenshots.sh` reads `demo` to decide
 * whether it may take the App Store frames that reach the analyzer: the canned one writes "Demo
 * analyzer — these numbers are canned" into the meal card, and that sentence then lives in a
 * picture no test can read (#66). For a fortnight the only statement of this shape anywhere was a
 * `case` in that script.
 *
 * `demo` is read off the LLM ports rather than off config — see the note at the route.
 */
export interface LivenessResponse {
  ok: true;
  demo: boolean;
}

/** `GET /v1/meals/:id/card?format=&name=` — the two rendered card shapes (ieat-app#3876). `name=1` opts the dish name onto the image (#3989); absent or `0` leaves it off. */
export const MEAL_CARD_FORMATS = ["story", "post"] as const;
export type MealCardFormat = (typeof MEAL_CARD_FORMATS)[number];
export const isMealCardFormat = (v: unknown): v is MealCardFormat =>
  typeof v === "string" && (MEAL_CARD_FORMATS as readonly string[]).includes(v);

/** The portions basis a share card renders (ieat-app#3877). Absent on the query means `portion`. */
export const MEAL_CARD_BASES = ["portion", "whole", "per100g"] as const;
export type MealCardBasis = (typeof MEAL_CARD_BASES)[number];
export const isMealCardBasis = (v: unknown): v is MealCardBasis =>
  typeof v === "string" && (MEAL_CARD_BASES as readonly string[]).includes(v);

/** The dish-name switch on a share card. Absent means off; on the query only `0` and `1` are valid. */
export const MEAL_CARD_NAME_FLAGS = ["0", "1"] as const;
export type MealCardNameFlag = (typeof MEAL_CARD_NAME_FLAGS)[number];
export const isMealCardNameFlag = (v: unknown): v is MealCardNameFlag =>
  typeof v === "string" && (MEAL_CARD_NAME_FLAGS as readonly string[]).includes(v);

/** What a share-sheet user can strip or add (q168). Frame and kcal are ON unless sent as `0`; `text` replaces the dish name as the headline. */
export interface MealCardOptions { frame?: boolean | undefined; kcal?: boolean | undefined; text?: string | undefined }
/** The custom headline's cap, in characters. The server refuses longer; clients clamp. */
export const MEAL_CARD_TEXT_MAX = 80;
/** A custom text as a card draws it: whitespace collapsed, trimmed; empty means none. */
export const cleanMealCardText = (v: string): string =>
  v.replaceAll(/[\uD800-\uDFFF﷐-﷯￾￿]/gu, "").replaceAll(/[\p{Cc}\s]+/gu, " ").trim();
/** What a reader calls one character: marks, joiners, skin tones and flag pairs stay with their base.
 * A regex because Hermes has no `Intl.Segmenter`. */
export const graphemes = (v: string): string[] =>
  v.match(/[\u{1F1E6}-\u{1F1FF}]{2}|[^](?:‍[^]|[\p{M}‌\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}])*/gu) ?? [];
/** At most {@link MEAL_CARD_TEXT_MAX} code points — the server's own count — cut between graphemes. */
const clampMealCardText = (v: string): string => {
  let out = "";
  let used = 0;
  for (const g of graphemes(v)) {
    used += [...g].length;
    if (used > MEAL_CARD_TEXT_MAX) break;
    out += g;
  }
  return out.trim();
};

/** The one query shape both share-sheet clients send. `portion` is the route's default and stays absent; the dish name is opt-in, so `name=0` is never emitted; frame and kcal are opt-out, so only `frame=0` / `kcal=0` are. */
export const mealCardQuery = (format: MealCardFormat, basis?: MealCardBasis, name?: boolean, opts: MealCardOptions = {}): `format=${string}` => {
  const text = opts.text === undefined ? "" : clampMealCardText(cleanMealCardText(opts.text));
  return `format=${format}${basis !== undefined && basis !== "portion" ? `&basis=${basis}` : ""}${name ? "&name=1" : ""}${opts.frame === false ? "&frame=0" : ""}${opts.kcal === false ? "&kcal=0" : ""}${text ? `&text=${encodeURIComponent(text)}` : ""}`;
};

export const ROUTES = {
  /** Liveness, unauthenticated. Answers {@link LivenessResponse}. */
  health: "/health",
  authDevice: "/v1/auth/device",
  authApple: "/v1/auth/apple",
  /**
   * GET, unauthenticated — Android's Sign in with Apple, which has no native sheet and so runs
   * Apple's WEB flow against the Services ID (ieat-app#2428). Takes `scheme`, `state` and `nonce`
   * (the SHA-256 hex of the app's raw nonce) and answers a 303 to Apple. 404 where Apple web
   * sign-in is not configured, 400 on anything malformed — so a bare GET is how the app asks
   * whether to draw the button at all.
   */
  authAppleAndroid: "/v1/auth/apple/android",
  /**
   * POST — Apple's `form_post` return for {@link ROUTES.authAppleAndroid}, bounced as a 303 to
   * `<scheme>://apple-return?state=…&id_token=…` (or `&error=…`) — or, once this host certifies an
   * App Link, to {@link ROUTES.authAppleAndroidApp} instead, the hop being the server's choice
   * alone (ieat-app#2434). The app then posts that token to {@link ROUTES.authApple} with its raw
   * nonce; nothing is verified or minted here.
   */
  authAppleAndroidReturn: "/v1/auth/apple/android/return",
  /**
   * GET — the Android App Link the return above uses once it can be VERIFIED (ieat-app#2434),
   * replacing a custom scheme any installed app may claim. Reached without delivery — the link
   * unverified, the app not installed — it answers a page whose link a person taps to take the
   * same verified URL into the app; it never redirects into a scheme, which is exactly the case
   * where only a foreign claimant would receive the token.
   */
  authAppleAndroidApp: "/v1/auth/apple/android/app",
  /**
   * GET — Android's `assetlinks.json`, the document an App Link is verified against
   * (ieat-app#2434). It names the app's package and its signing certificates, both from
   * `EAIT__BACKEND__ANDROID_*` config; unconfigured is a 404, not an empty document, because a
   * served-but-empty one would still answer a client asking whether this host takes App Links.
   */
  assetlinks: "/.well-known/assetlinks.json",
  authGoogle: "/v1/auth/google",
  /**
   * POST — send a six-digit sign-in code to `email` (#569). Answers 204 whether or not the
   * address has an account, so the route cannot enumerate one; a malformed address is a 400 and
   * a spent send allowance a 429.
   */
  authEmailCode: "/v1/auth/email/code",
  /**
   * POST — trade `email` + the six-digit `code` for {@link AuthProviderResponse}, the same shape
   * Apple and Google return. `code-wrong` is 401, `code-dead` 410, the sign-in allowance 429.
   * Optionally authenticated, like the other two providers: a bearer links the identity to the
   * caller's account.
   */
  authEmailVerify: "/v1/auth/email/verify",
  /** Drops the caller's own token. Sign-out, not account deletion. */
  authSignOut: "/v1/auth/signout",
  /**
   * POST, under a bearer — drops EVERY token of the caller's account (#247).
   *
   * The answer for a lost phone, or a browser signed in on a machine somebody no longer has.
   *
   * It signs the CALLING device out too, which is correct and has to be said on the button: there
   * is no way to end every other session without ending this one, because nothing about a token
   * says which device is holding it.
   */
  authSignOutEverywhere: "/v1/auth/signout/all",
  /**
   * POST, under a bearer — mints a short-lived code that links a TELEGRAM account to the caller's
   * own account: the bot spends it with `/start <code>`. Answers {@link PairCodeResponse}.
   *
   * The account it names is the caller's, resolved from the token like every other route here; the
   * body is not read at all.
   */
  authPair: "/v1/auth/pair",
  /** The identities linked to this account, so settings can show what is connected. */
  identities: "/v1/auth/identities",
  /**
   * DELETE, under the bearer — unlink one provider from the caller's own account (#246).
   *
   * The provider is in the PATH and the subject is never in the request: the server resolves it
   * from the caller's own identities, so a body naming somebody else's link names nothing.
   *
   * REMOVING THE LAST WAY IN ERASES THE ACCOUNT, atomically, and the answer says which happened —
   * see {@link UnlinkResponse}. `device` is refused: it is the anonymous credential the install
   * was born with rather than something a person linked, and dropping it would let a signed-out
   * session be locked out of an account that still exists.
   */
  identity: (provider: Provider) => `/v1/auth/identities/${encodeURIComponent(provider)}`,
  /**
   * GET — the AI assistants this account is connected to over MCP, and the address to add in one
   * (`docs/mcp.md`). Answers {@link ConnectionsResponse}; 404 while the `mcp.server` switch is off,
   * which is how a client asks whether to draw the row.
   */
  connections: "/v1/connections",
  /** DELETE — disconnect one assistant. Its tokens stop working on their next use. 404 for an unknown id. */
  connection: (id: string) => `/v1/connections/${encodeURIComponent(id)}`,
  profile: "/v1/profile",
  /** GET — the onboarding copy this server is currently serving. Editable in the admin. */
  onboarding: "/v1/onboarding",
  /** POST — a batch of onboarding funnel events. Fire-and-forget from the app's point of view. */
  onboardingEvents: "/v1/onboarding/events",
  /**
   * GET — one image a screen template shows (ieat-app#3167). Public and immutable:
   * content-addressed, global, never a user's data, so a client may cache it forever.
   */
  onboardingAsset: (sha256: string) => `/v1/onboarding/assets/${encodeURIComponent(sha256)}`,
  /**
   * POST, multipart: `photo` (one to `maxPhotosPerMeal` angles of one meal), `caption`, and the two
   * fields every billed turn carries — `clientId` and `capturedAt`, as {@link MessageRequest} says.
   * `label=1` says the photo is a nutrition-facts label (ieat-app#2087): its printed numbers are
   * read, not a plate estimated. Absent, the analyzer decides, and a meal read from a label says so
   * in {@link MealRecord.label} either way.
   */
  photo: "/v1/meals/photo",
  /**
   * POST, multipart like `photo`, `clientId` REQUIRED (the `idempotency-key` header or the field):
   * it is the job's id. Answers 202 {@link PhotoQueuedResponse} once the upload is in; the analysis
   * runs to the end server-side whether or not the client stays (ieat-app#1318).
   */
  photoQueue: "/v1/meals/photo/queue",
  /**
   * GET — the job as a {@link PhotoJob}; with `accept: NDJSON` one snapshot per change, the settled
   * one last. DELETE — remove it: a running job's meal is dropped when it lands, a logged one's now.
   */
  photoJob: (id: string) => `/v1/meals/photo/queue/${encodeURIComponent(id)}`,
  /**
   * GET `?state=active|settled|all&since=<ISO 8601>&cursor=<opaque>` (default `active`) — every job
   * of the caller as a {@link JobsResponse}, each entry the same snapshot {@link ROUTES.photoJob}
   * gives for it. Polling is the design: `since` returns what changed after it (ieat-app#1400).
   */
  jobs: "/v1/jobs",
  /**
   * POST, JSON {@link MealUpdateRequest} with `clientId` REQUIRED (the `idempotency-key` header or
   * the field): the job's id, followed and removed on {@link ROUTES.photoJob} like a photo's.
   * Answers 202 {@link PhotoQueuedResponse}, or {@link HeldMessageResponse} when `holdUnpaid` held it; the change runs on server-side.
   */
  mealUpdateQueue: "/v1/meals/update/queue",
  /**
   * POST — one turn; with `accept: NDJSON` it STREAMS (#508): a blank keepalive line while the model
   * is silent, {@link PhotoProgress} lines while the analysis behind the router produces items
   * (#70), then the {@link MessageResponse} as the last line, refusals and `target-gone` included.
   * GET `?before=<seq>&limit=N` — the thread, newest page first.
   */
  messages: "/v1/messages",
  /** POST — the user's own words and Calodex's SCRIPTED lines by id. See `AppendLinesRequest`. */
  messagesLines: "/v1/messages/lines",
  /**
   * DELETE — the caller's own line, by id (#608). A photo line is its meal: the meal, its photos
   * and every card for it go with the line; a text line goes alone. PATCH — multipart like
   * `ROUTES.photo` (`text`, zero or more `photo` angles to ADD), streams `PhotoProgress` lines,
   * then `EditLineLast`: the analyzer re-reads every photo with the new text as the caption, the
   * meal and the line's text change IN PLACE, and no thread line is written. Photo lines only; a
   * text line is `bad-request`.
   */
  message: (id: string) => `/v1/messages/${encodeURIComponent(id)}`,
  /**
   * POST — register this device's Expo push token. DELETE — drop it. See `PushTokenRequest`.
   *
   * The token is how the 20:30 line reaches a phone at all, and it is the only thing about a
   * device this server keeps. Erased with the account, like everything else that names one.
   */
  pushToken: "/v1/push/token",
  /**
   * POST — this device opened a push. See `PushOpenRequest`. Recorded once per (account, send);
   * an id that is not this account's is a no-op that answers the same.
   */
  pushOpen: "/v1/push/open",
  /** POST — the notification extension reports a push arrived. See `PushDeliveredRequest`. */
  pushDelivered: "/v1/push/delivered",
  /**
   * POST — this install's Apple AdServices attribution token (ieat-app#3196). See
   * `AttributionRequest`. The server asks Apple and keeps the answer on the account; the reply says
   * only whether that is done.
   */
  attribution: "/v1/attribution",
  /**
   * GET, admin bearer — aggregate offer-code redemption stats ({@link PromoStatsResponse}).
   * Operator-only, but named here because the fleet's promo CLI is a client of it.
   */
  adminPromoStats: "/admin/api/promo-stats",
  /**
   * GET/POST, admin bearer — list and create the server-side campaign promo codes
   * ({@link AdminPromoCodesResponse}, {@link AdminPromoCreateRequest}). Web-checkout codes only:
   * iOS offer codes live in App Store Connect, not here.
   */
  adminPromoCodes: "/admin/api/promo-codes",
  /** Every GitHub sponsor and the code each got (calodex_app#4521). */
  adminSponsors: "/admin/api/sponsors",
  /**
   * GET/PUT, admin bearer — the example meal table (#4021, {@link AdminOnboardingExamplesResponse},
   * {@link AdminOnboardingExamplesRequest}). One global row; the save runs `validateExampleTable`.
   */
  adminOnboardingExamples: "/admin/api/onboarding-examples",
  /** POST, admin bearer — disable one campaign promo code in place. */
  adminPromoCodeDisable: (code: string) => `/admin/api/promo-codes/${encodeURIComponent(code)}/disable`,
  /**
   * GET — the tips-and-offers consent (`PushConsentResponse`); POST — set it (`PushConsentRequest`).
   * Offers default OFF; `notifications` (default ON) silences every push for the account.
   */
  pushConsent: "/v1/push/consent",
  /**
   * PATCH — the manual edit path. See `EditMealRequest`.
   *
   * DELETE — the meal itself (#61): the meal, its photos and every card for it, and the user line
   * that carried it — the photo line, or the typed line whose confirmed proposal became it. The
   * same semantics as `DELETE` on `ROUTES.message` for the caller who holds a meal id and no line
   * id, and the same answer: {@link DeleteLineResponse}. Scoped like everything here — another
   * account's id is `target-gone` (409), never a 404 and never a row.
   */
  meal: (id: string) => `/v1/meals/${encodeURIComponent(id)}`,
  /** One stored photo of one of the caller's meals, by position. Bytes with their mime; 404 otherwise. */
  mealPhoto: (id: string, n: number) => `/v1/meals/${encodeURIComponent(id)}/photos/${n}`,
  /**
   * GET — the share card of one of the caller's meals as a PNG. `format` is REQUIRED because the
   * two aspect ratios are different crops, not a default and a variant; another account's meal is 404.
   */
  mealCard: (id: string) => `/v1/meals/${encodeURIComponent(id)}/card`,
  /**
   * POST — another angle of a meal already logged (#304). Multipart, `photo` fields, like
   * `ROUTES.photo`. STORED, NOT ANALYZED, and therefore not charged and behind no cap: the meal's
   * numbers do not move. Making them move is `mealReanalyze`, which is charged and is the user's
   * own deliberate tap. Same path as `mealPhoto` one segment shorter — that reads a photo by
   * position, this adds to the collection.
   *
   * `clientId` is OPTIONAL (the `idempotency-key` header or the field, kirmalyshev-org/calodex_app#5893):
   * the answer is only the count, so losing it is indistinguishable from a failure, and a client
   * that keeps one can send again without landing the same photos twice. Carried, the turn is
   * answered once per key, refusals included; absent, the request behaves as it always has.
   */
  mealPhotos: (id: string) => `/v1/meals/${encodeURIComponent(id)}/photos`,
  /** Run the analyzer again over the stored photos. Charged like a photo. */
  mealReanalyze: (id: string) => `/v1/meals/${encodeURIComponent(id)}/reanalyze`,
  /**
   * POST — move the meal back `dayOffset` days ({@link RedateMealRequest}), the menu's "Move to
   * yesterday" as `1`. The same re-date the chat path runs — one engine function, unbilled,
   * bounded by the chat re-date's own `MAX_DAY_OFFSET` — and the same answer: `MealRedated | TargetGone`.
   */
  mealRedate: (id: string) => `/v1/meals/${encodeURIComponent(id)}/redate`,
  /**
   * POST — record the phone break taken after this meal ({@link FocusMealRequest}; ieat-app#2129).
   * Answers the meal, or 404 when it is not the caller's. Free for every user: no entitlement, no cap.
   */
  mealFocus: (id: string) => `/v1/meals/${encodeURIComponent(id)}/focus`,
  /**
   * GET — the caller's saved meals, newest first. POST `{ mealId }` ({@link SaveMealRequest}) —
   * bookmark a meal already logged by this account as a named composition, idempotent per source
   * meal. Both unbilled.
   */
  savedMeals: "/v1/saved-meals",
  /** DELETE — remove one saved meal. Meals already logged from it are untouched. */
  savedMeal: (id: string) => `/v1/saved-meals/${encodeURIComponent(id)}`,
  /**
   * POST `{ dayOffset, clientId }` ({@link SavedMealLogRequest}) — log the saved composition as a NEW meal on
   * today minus `dayOffset` (the day open on Home), unbilled. Answers `MealLogged | TargetGone`.
   */
  savedMealLog: (id: string) => `/v1/saved-meals/${encodeURIComponent(id)}/log`,
  pendingConfirm: (id: string) => `/v1/meals/pending/${encodeURIComponent(id)}/confirm`,
  pendingCancel: (id: string) => `/v1/meals/pending/${encodeURIComponent(id)}/cancel`,
  /** GET — the caller's live proposals, oldest first (#530): a page that lost its card reads them back. */
  pending: "/v1/meals/pending",
  day: "/v1/diary/day",
  /**
   * DEPRECATED (#103), still served. The App Store binary in the field calls it for the picker's
   * marks and the health screen's intake series, and that binary outlives this deploy. New work
   * asks {@link ROUTES.days}, which answers a `from`/`to` range with a streak attached.
   */
  week: "/v1/diary/week",
  /**
   * GET `?from=YYYY-MM-DD&to=YYYY-MM-DD` — every calendar day of the range, at most
   * {@link DIARY_RANGE_MAX_DAYS} of them, plus the logged-day streak. Future days inside the
   * span come back as empty rows, because the week strip draws the days after today too.
   * Answers {@link DaysResponse}.
   */
  days: "/v1/diary/days",
  /**
   * GET — the caller's meal fingerprints over the eight calendar days ending on the server's
   * account-zoned today. Every day is an explicit key, empty days included. Answers
   * {@link DiaryFingerprintsResponse}.
   */
  diaryFingerprints: "/v1/diary/fingerprints",
  /**
   * GET `?ids=<uuid>,<uuid>,…` — which day each asked meal sits on NOW, for a mirror reconciling
   * its copy (#1543): {@link DiaryFingerprintsResponse}'s eight days cannot tell a moved meal from
   * a deleted one, and this can. `dates` carries every asked id as an explicit key, `null` for one
   * the caller does not hold. At most {@link MEAL_DATES_MAX_IDS} ids. Answers {@link MealDatesResponse}.
   */
  mealDates: "/v1/diary/meal-dates",
  /**
   * GET `?week=0..3` — the Monday-to-Sunday week that many weeks back (0 = this one): the daily
   * average over the days that have meals, those days' macros, and Apple Health's burned beside
   * what was eaten (#893). Every figure is the server's. Answers {@link AverageResponse}.
   */
  average: "/v1/diary/average",
  /**
   * GET `?range=` — one of `WEIGHT_RANGES`; absent or `90D` defaults to it. The range's start
   * date is computed server-side, in the account's timezone: no client does that arithmetic.
   * Answers {@link WeightsResponse}.
   */
  weights: "/v1/weights",
  /**
   * PATCH `/v1/weights/{YYYY-MM-DD}` `{ kg }` (a {@link WeightEditRequest}) corrects the day's OWN
   * weigh-in; DELETE removes it. Both answer {@link WeightsResponse} for `?range=all`'s shape
   * (the history list redraws from it). A day that holds no manual weigh-in — an Apple Health
   * reading, or nothing — answers 404 `not-found`: imported weigh-ins are read-only (ieat-app#891).
   */
  weightDay: (date: string) => `/v1/weights/${date}`,
  /**
   * GET — the badge wall and the streak, server-computed. 404 while `Config.milestonesEnabled`
   * is off. Answers {@link MilestonesResponse}.
   */
  milestones: "/v1/milestones",
  /** POST `{ ids }` — marks earned badges seen, so they leave `unseen`. Answers {@link MilestonesResponse}. */
  milestonesSeen: "/v1/milestones/seen",
  /**
   * POST {@link ReferralRedeemRequest} — apply a friend's code, once per account, ever. Answers
   * the {@link ProfileResponse} with the week already live; `referral-unknown`/`-own` 422,
   * `referral-already`/`-paid` 409. The referrer's own week is never granted here: only the purchase
   * webhook grants it, at the friend's first paid period.
   */
  referralRedeem: "/v1/referral/redeem",
  /**
   * POST {@link PromoRedeemRequest} — redeem a campaign code (S4, #3695). A FREE code grants its days
   * through `bonus_until`, once per account; a DISCOUNT code grants nothing and answers the percent
   * and the RevenueCat discount code the web checkout carries as `?discount_code=`; a TRIAL code writes
   * the same once-per-account redemption but grants nothing, and the web checkout follows its own
   * RevenueCat purchase link. Answers {@link PromoRedeemResponse};
   * `promo-unknown` 422, `promo-expired` 410, `promo-exhausted`/`promo-already` 409.
   */
  promoRedeem: "/v1/promo/redeem",
  /** POST {@link ReferralSharedRequest} — count one share of the caller's link. Answers 204. */
  referralShared: "/v1/referral/shared",
  account: "/v1/account",

  // Note the distinction from `health` above, which is the LIVENESS probe the deploy watches.
  // These two are the user's health metrics, and they are authenticated and versioned.
  /** GET `?days=N` — the health trend this account has stored. Daily aggregates plus each day's workout count. */
  healthTrend: "/v1/health",
  /** POST — daily health aggregates and, when the phone can read them, their workout lists. Upserted. */
  healthDays: "/v1/health/days",
  /** GET `?days=N` — the account's stored workout lists, newest first. Answers {@link HealthWorkoutsResponse}. */
  healthWorkouts: "/v1/health/workouts",

  /**
   * GET `?q=` — the generic-food catalog (`food_ref`), matched by name in any language the source
   * carries. `limit` is bounded server-side at {@link FOOD_SEARCH_MAX_LIMIT}; the answer carries
   * the citations the sources of the returned rows owe.
   * Answers {@link FoodSearchResponse}.
   */
  foods: "/v1/foods",
  /**
   * POST JSON {@link FoodLogRequest} — log one catalog row as a meal (one tap in the app's food
   * search). Nothing is estimated and no model runs: the numbers are `grams × per-100 g` of the
   * row, read server-side. Never spends the free sample, but once it is spent and nothing is entitled it refuses `subscription-required` (402) like a photo. Answers a {@link MealLogged}; `not-onboarded` is a refusal, and a catalog id that is not there (or a row too incomplete to log) is 404 `{ error: "unknown-food" }`.
   */
  foodLog: "/v1/foods/log",
  /**
   * POST JSON {@link NumbersLogRequest} — log a meal from typed numbers (the app's "Numbers" tile
   * and the search screen's "Enter numbers" row, #2088). No model runs and the free sample is not
   * spent, but the paywall holds exactly as for {@link foodLog} (`checkFreeLog`). The numbers are
   * the user's own; the verdicts are computed server-side and never accepted. Lands on today minus
   * `dayOffset` (the day open on Home). Answers a {@link MealLogged}; a field out of bounds is 400
   * `{ error: "bad-numbers" }`.
   */
  numbersLog: "/v1/meals/numbers",
  /**
   * GET — the barcoded product the catalog knows (`off_product`), or `product: null` on a miss.
   * A miss is an ordinary answer, not an error: the scan flow's next step is reading the label.
   * Answers {@link ProductResponse}.
   */
  product: (barcode: string) => `/v1/products/${encodeURIComponent(barcode)}`,

  /**
   * The browser onboarding, and the ONE route here that is not part of the JSON API.
   *
   * It is a page, not an endpoint: server-rendered HTML with no JavaScript, and the app never
   * fetches it. It is in this table so that the one spelling of the path is imported by the module
   * that serves it rather than written as a literal in each (#408).
   */
  webStart: "/start",
} as const;

// ── Auth ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Device-token authentication.
 *
 * eait's API ships with `resolveUserId` deliberately unwired — it returns null so every route
 * answers 401, "deliberately useless rather than deliberately open", and its AGENTS.md says wiring
 * a real scheme "is its own decision and its own doc". This is that decision.
 *
 * A client generates a random device id once, keeps it in the Keychain (`expo-secure-store`), and
 * trades it for a bearer token. Nothing is asked of the user on this path — no address, no
 * password, no card (signing in DOES take an address; this is the path that does not) — which is
 * not laziness: the largest
 * complaint cluster against the incumbent, by a factor of four, is the card-first trial (238
 * reviews). Nothing to cancel is a product property, and it starts here.
 */
export interface AuthDeviceRequest {
  /** Opaque, client-generated, ≥32 chars. The server never derives meaning from it. */
  deviceId: string;
  /** BCP-47-ish; the server narrows it to a supported `Lang` and falls back to `en`. */
  locale?: string;
}
export interface AuthDeviceResponse {
  token: string;
  userId: string;
  /** True the first time this device id was seen — the app routes to onboarding on true. */
  created: boolean;
}

/**
 * Where an identity came from. `device` is the anonymous one every install starts with.
 *
 * `telegram` is a numeric Telegram user id, as a string, attached by spending a pairing code in the
 * bot (`linkTelegram`). It is a second transport onto an account made elsewhere, never a sign-in.
 *
 * `email` is the address itself, trimmed and lowercased, proven by a six-digit code sent to it
 * (#569). It is NEVER joined to an `identities.email` elsewhere: an address that also sits on an
 * Apple or Google identity is a separate account — Apple private relay makes the match unreliable,
 * and a merge would hand that account to whoever controls the inbox.
 */
export const PROVIDERS = ["device", "apple", "google", "telegram", "email"] as const;
export type Provider = (typeof PROVIDERS)[number];

/**
 * Does this provider put somebody INTO an account?
 *
 * `device`, `apple`, `google` and `email` each mint a session: the anonymous credential the install
 * was born with, and the three verified ones. `telegram` does not and must never — it is a
 * transport onto an account made elsewhere (#205), and the bot issues no token.
 *
 * ONE PREDICATE, HERE, because two rules older than `telegram` decide things by counting identity
 * rows: an account dies when its last way in is removed (`Store.removeIdentity`), and an account is
 * anonymous until a real one is linked (`isAnonymous`). Counted provider-blind, a telegram row made
 * both wrong at once — it kept alive an account nobody could ever sign into again, and it stopped
 * the first sign-in from merging. Anything that reads `identities` to decide who can reach an
 * account asks this.
 */
export const signsIn = (provider: string): boolean =>
  provider === "device" || provider === "apple" || provider === "google" || provider === "email";

/**
 * A provider's brand name, for the rows that say who somebody signed in with. Brand names are not
 * translated — "Apple" is "Apple" in all eight languages — so this is a record, not a `Localized`
 * table. One copy for every surface: the web You screen and the phone's account board were each
 * carrying their own.
 */
export const PROVIDER_NAME: Record<string, string> = { apple: "Apple", google: "Google", email: "Email" };

/**
 * Sign in with Apple / Google.
 *
 * The client sends the provider's ID TOKEN. The server verifies its signature against the
 * provider's JWKS and reads the subject out of the verified claims — it never accepts a
 * client-asserted user id, because a client-asserted identity is not an identity.
 *
 * If the request carries a bearer token, this LINKS the identity to that account instead of
 * creating a new one. That is what lets a user try the app anonymously and keep their meals when
 * they sign in — and it is the fix for the anonymous account's real weakness, which is that losing
 * the device loses everything.
 */
export interface AuthProviderRequest {
  /** The provider's ID token (JWT). Verified server-side. */
  idToken: string;
  /**
   * The raw nonce the client generated for this sign-in, if it used one.
   *
   * Apple puts the SHA-256 of the nonce in the token for native sign-in, so the server compares
   * against both the raw value and its hash. Replay protection is worth the extra field.
   */
  nonce?: string;
  /**
   * BCP-47-ish, narrowed server-side to a supported `Lang`, falling back to `en`.
   *
   * Read ONLY when this sign-in creates the account — a client on a fresh install that signs in
   * before it mints a device session. Every other outcome leaves `users.lang` exactly as it is,
   * because by then it is the user's own setting rather than a guess about their phone.
   */
  locale?: string;
  /**
   * The consent the sign-up screen collects (Kirill's decision, S8). `terms` is the required
   * box — the server refuses the call when it is absent or not `true` — and `marketing` is the
   * optional one. They land on the account as `terms_accepted_at` / `marketing_consent_at`
   * (a timestamp; null means never given). EU consent needs the date, which is why a boolean
   * is not what is stored.
   */
  terms: boolean;
  marketing?: boolean;
}

/**
 * Ask for a six-digit sign-in code by email (#569). The answer is 204 either way — an account
 * exists or not, the mail went out or the send was refused by one of the send caps — so the route
 * tells nobody which addresses are accounts. A malformed address is the only 400.
 *
 * `locale` is the language the mail is written in, narrowed server-side like everywhere else.
 */
export interface AuthEmailCodeRequest {
  email: string;
  locale?: string;
}

/**
 * The code half of email sign-in. `terms` is the required consent box, exactly as on
 * {@link AuthProviderRequest} — the server refuses without it. `locale` is read only when this
 * sign-in creates the account, the same rule as the OAuth providers'.
 */
export interface AuthEmailVerifyRequest {
  /** The address the code was sent to — the identity's subject, trimmed and lowercased. */
  email: string;
  /** The six digits the mail carried. */
  code: string;
  locale?: string;
  terms: boolean;
  marketing?: boolean;
}

/** What happened to the account when an identity was presented. */
export type LinkOutcome =
  /** No account existed for this identity, and no anonymous session was supplied — a new one. */
  | "created"
  /** The identity was attached to the caller's existing (anonymous) account. Nothing moved. */
  | "linked"
  /** The identity already had an account; the caller's anonymous data was moved into it. */
  | "merged"
  /** The identity already had an account and the caller already had a real one. Just signed in. */
  | "switched"
  /** The identity was already on this account. A no-op sign-in. */
  | "already";

export interface AuthProviderResponse {
  token: string;
  userId: string;
  outcome: LinkOutcome;
  /** True when the account still needs onboarding — the app routes on this, not on `outcome`. */
  onboarded: boolean;
  /** Meals moved from the anonymous account on a `merged` outcome. Shown to the user. */
  mergedMeals?: number;
}

export interface IdentitiesResponse {
  identities: { provider: Provider; linkedAt: string }[];
}

/** One assistant connected to the account. */
export interface McpConnection {
  id: string;
  /** The name in the assistant's own metadata document, e.g. "Claude". */
  name: string;
  /** The host that vouches for that name, e.g. "claude.ai". */
  host: string;
  connectedAt: string;
  /** To the hour: when the assistant last asked for something. */
  lastUsedAt: string;
}

export interface ConnectionsResponse {
  /** The address a person adds in their assistant, or null when that needs a subscription they do not have. */
  url: string | null;
  connections: McpConnection[];
}

/**
 * What an unlink did.
 *
 * `deleted` is the whole reason this is not a bare 204. `Store.removeIdentity` erases the account
 * when the identity it removed was the last one — the check and the delete are one statement, so
 * nothing can interleave — and the app has to know whether the session it is holding still names
 * anything. The remaining identities come back too, so settings re-renders from the server's answer
 * rather than from what it assumed happened.
 */
export interface UnlinkResponse {
  identities: { provider: Provider; linkedAt: string }[];
  deleted: boolean;
}

/**
 * A Telegram link code, and when it stops working.
 *
 * `expiresAt` IS SENT rather than compiled into both sides. The TTL is a limit the server enforces
 * — a use after it is refused there — and a client that carried its own copy of the number
 * would eventually disagree with the one doing the refusing, which the user meets as a code that
 * looks live and is not.
 */
/**
 * What `POST /v1/meals/:id/photos` answers: the meal, and how many photos it now holds.
 *
 * `photos` is the COUNT the server ended up with, not the number sent — the app renders the strip
 * from it (`PhotoStrip`), and a client that added its own upload to its own stale count would draw
 * a frame for a photo that is not there.
 */
export interface AttachPhotosResponse {
  mealId: string;
  photos: number;
}

export interface PairCodeResponse {
  /** Eight Crockford base32 symbols. Shown to a person, typed by a person; case is not significant. */
  code: string;
  /** ISO 8601. */
  expiresAt: string;
}

// ── Profile ──────────────────────────────────────────────────────────────────────────────────

/**
 * The donation links a host may offer (#200) — the You surface's "Support eait" row.
 *
 * SENT, NEVER COMPILED, for the reason `limits` is: the same bundle serves self-hosted
 * instances that take no donations, so the operator's `EAIT__BACKEND__DONATE_*_URL` variables
 * are the only source. Each is null while its variable is unset; ALL THREE null is the off
 * state and a client draws no row.
 */
export interface DonateLinks {
  github: string | null;
  kofi: string | null;
  buyMeACoffee: string | null;
}

/** Profile plus everything derived from it, so the app never recomputes targets locally. */
export interface ProfileResponse {
  /**
   * The uploaded welcome plate for the request's country (`Accept-Language`), on `GET /v1/profile`
   * only, absent for the bundled one (#4321). The browser paywall draws it, as `/start` does.
   */
  welcomePlate?: WelcomePlateAsset;
  /** The bundled hero this reader's country draws, when it is not the default. An upload wins over it. */
  welcomeImage?: WelcomeImageKey;
  profile: Profile;
  targets: FoodTargets;
  /** The resolved fibre/sugar/sodium goals (#914), kidney cap applied: what the profile editor shows. */
  microGoals: MicroGoals;
  /** Why the targets are what they are. `basis.floorApplied` MUST be surfaced to the user. */
  basis: TargetBasis;
  /**
   * The account's age in whole years, computed HERE from `birth_year` in this server's
   * timezone — `ageFrom`, the same arithmetic the target model consumes.
   *
   * SENT, NEVER COMPUTED BY THE CLIENT: `birth_year` is a year, not a birthday, so "current
   * year minus it" is already an approximation — having the server answer it keeps every
   * surface on the same approximation instead of each client subtracting in its own zone
   * and disagreeing by one around the new year (#97 review). `null` when the profile holds
   * no usable birth year; a client prints nothing then, not a guess.
   */
  age: number | null;
  /** Null until onboarding completes. */
  onboarded: boolean;
  /**
   * Whether this account holds the admin role (#391b).
   *
   * A BOOLEAN, and deliberately not the role itself: what a client needs is "may I offer the admin
   * section", and a role string invites a client to reason about roles it was never told the rules
   * for. It is also why `role` is not on `Profile` — a field there would be writable by `PATCH` in
   * one store implementation and refused in the other.
   *
   * ADVISORY, NEVER AN AUTHORITY. This decides whether a link is drawn. Every path under `/admin`
   * checks the role again, server-side, on every request; a client that set this to true itself
   * would gain a menu entry and nothing behind it.
   */
  isAdmin: boolean;
  /**
   * Whether this is a staff / test account — the same decision the campaign segments use
   * (`isStaffAccount`: the DB flag, or the env bootstrap list). ADVISORY: the app tags its analytics
   * person with it so staff are filterable out of the paywall funnel (ieat-app#3162). It gates nothing.
   */
  isStaff: boolean;
  /**
   * What this server will actually accept. Carried here because the profile is fetched at boot and
   * on every refresh, so the app learns the limits of the environment it is talking to instead of
   * assuming the ones it was compiled with.
   */
  limits: Limits;
  /**
   * The IANA zone this server computes calendar dates in.
   *
   * Sent for the same reason `limits` is: it is server configuration the client must agree with
   * rather than assume. The app aggregates health samples into days BEFORE sending them, and if it
   * used the device's zone while the server dated meals in this one, a day's food and that same
   * day's health would describe two different twenty-four-hour windows — on one screen, invisibly,
   * and only for people who travel.
   */
  timezone: string;
  /**
   * The paid tier, as the SERVER sees it.
   *
   * The store told RevenueCat, RevenueCat told this server by webhook, and this is the answer. The
   * app has its own copy from the purchases SDK and must not branch on it for anything the server
   * enforces: the two disagree for a few seconds after every purchase, and only one of them is the
   * one refusing requests. `limits.dailyPhotoCap` above is already computed from this.
   */
  entitlement: Entitlement;
  /**
   * The username of this server's Telegram bot, for a Connect Telegram link, or null.
   *
   * NULL WHILE THE CONNECTOR IS OFF — no token, `--demo`, a dead token, or Telegram not reached yet —
   * and a client draws no link then. The link is `https://t.me/<this>?start=<code>`, with a code from
   * {@link ROUTES.authPair} minted at the moment of the tap: a code shown in advance would die on the
   * screen in five minutes.
   */
  telegramBot: string | null;
  /**
   * Whether health sync is actually arriving: any `HealthDay` row stored in the last seven days,
   * computed here so the You surface's "connected" is a fact and not a flag a client can set
   * (#97). The phone backfills weight history on connect, so a fresh sync counts from day one.
   */
  healthConnected: boolean;
  /**
   * The web paywall, computed from this server's `EAIT__BACKEND__WEB_*` block (#77).
   *
   * SENT, NEVER COMPILED, for the same reason `limits` is: the web app can be self-hosted, so the
   * plans, prices and exit offer are the operator's variables, and this is how the bundle learns
   * them — already formatted in the account's language and with `{userId}` already filled into
   * every checkout link from this account's own id, because the RevenueCat webhook grants the
   * purchase to `app_user_id` and nothing else.
   *
   * Plans and `exitOffer` are null where the operator configured no checkout. ALL NULL means the
   * host sells nothing: no paywall surface at all, whatever `entitlement` and `limits` say about
   * this account. A server that predates this field sends no `paywall` — a client reads that as
   * absent too, exactly as it does `entitlement`.
   */
  paywall: WebPaywall;
  /**
   * The admin's exit-offer switches, per platform (ieat-app#3155) — `paywall.exit-offer.ios` and
   * `paywall.exit-offer.web` in the admin's switches, read on every response so a flip needs no
   * deploy.
   *
   * BOTH DEFAULT OFF, and a client draws the decline → offer only when its platform's flag is on
   * AND the offer itself exists: on the web that is `paywall.exitOffer` non-null (already gated
   * by `web` here), on the phone RevenueCat's `exit_offer` offering answering packages. A server
   * that predates the field sends none — read that as off, which is the default anyway.
   */
  exitOfferEnabled: ExitOfferSwitches;
  /**
   * The live promotion (ieat-app#3604), or null — the `paywall.promo.newyear` admin switch on AND
   * this server's clock inside the operator's `EAIT__BACKEND__PROMO_NEWYEAR_*` window, read on
   * every response so a flip or the window's end lands on the next fetch, no deploy.
   *
   * DEFAULT NULL: the switch ships off and nothing is configured. WHILE IT IS LIVE THE EXIT OFFER
   * IS NOT: `exitOfferEnabled` answers false on both platforms (the stored switches are not
   * written) and `paywall.exitOffer` is null, so a decline never meets a second discount. The web keeps
   * its exit offer while the promotion has no web checkout (calodex_app#4906). A server that predates the field sends none — read that as null.
   */
  promo: PaywallPromo | null;
  /**
   * The coach's name in the account's language — `THREAD_COPY`'s `coach.name` — sent here because
   * the browser bundle cannot import the Lingui table that copy lives in (#92 review): Lingui words
   * reach a client only server-sent. Surfaces fill their `{coach}` placeholders with it. A server
   * that predates the field sends none, and a client falls back to the copy's own name.
   */
  coachName: string;
  /**
   * Whether this account has ever logged a meal — any date, not just inside the diary window
   * (#92 review). The first-meal surfaces (Home's free-meal flow, the log's first verdict) read
   * it as the ONE "nothing logged yet" answer, so two clients can never disagree about which
   * meal was first, and neither repeats the `/v1/diary/week` probe it replaced. The other
   * conditions of that gate — `onboarded`, `entitlement`, `limits.subscriptionRequired` — are already on
   * this response.
   */
  hasLoggedMeal: boolean;
  /**
   * The voice-input field read by app JS from before ieat-app#4033, which has no
   * on-device-or-nothing refusal. It must never be true again; the server always sends false.
   * A client that reads it draws no mic.
   */
  voiceInputEnabled: boolean;
  /**
   * `voice.input` for clients that enforce on-device recognition (the per-language probe plus
   * the ieat-app#4033 refusal), read on every response like `exitOfferEnabled`. A server that
   * predates the field sends none, which a client reads as off, the default anyway.
   */
  voiceInputOnDevice: boolean;
  /** {@link DonateLinks} — the operator's donation URLs, every one null when none are set. */
  donate: DonateLinks;
  /** {@link ReferralView} — this account's link and what it has done (#899). */
  referral: ReferralView;
  /**
   * What the server knows for the analytics context (ieat-app#3196), registered as super properties
   * by the app and the web alike. Labels events, gates nothing. Null when it could not be read: keep
   * what was registered before rather than clearing it.
   */
  analytics: AnalyticsServerContext | null;
}

/**
 * Refer a friend, as the Profile card shows it (#899). COUNTS, NEVER PEOPLE: the referrer is not
 * told who joined, and nothing here could tell them.
 */
export interface ReferralView {
  /** `<origin>/r/<code>` — the account's own link, made with the account and never changed. */
  link: string;
  /** This account joined with a friend's code. */
  applied: boolean;
  /** Accounts that joined with this one's link. */
  joined: number;
  /** Of those, the ones whose first payment earned this account its reward. */
  subscribed: number;
  /** Weeks those rewards added: one per monthly friend, two per yearly one. */
  weeksEarned: number;
  /**
   * Whole days of free time BANKED past a live subscription's end (Kirill, 10 Oct): a referrer's
   * rewards, an invited friend's week redeemed during one, and free-code days queue after the
   * period paid for and are used only if it stops — "N free weeks banked, used if you stop".
   * 0 with no live subscription (the days are then in use, and `Entitlement.bonusUntil` says until
   * when), for a lifetime holder (nothing to stop), and when nothing is banked.
   */
  bankedDays: number;
}

/** `POST /v1/referral/redeem`. `code` is the pasted link or the typed code — `normalizeReferralCode` reads either. */
export interface ReferralRedeemRequest {
  code: string;
}

/** `POST /v1/promo/redeem`. `code` is what the person typed; the server trims and upper-cases it. */
export interface PromoRedeemRequest {
  code: string;
}

/** The answer to a redeemed code: `free` already live in `profile`; `discount` and `trial` are applied at checkout as `?code=`. */
export interface PromoRedeemResponse {
  kind: "free" | "discount" | "trial";
  /** The normalised code — what `/start/checkout?code=` takes for a `discount` or `trial`. */
  code: string;
  /** Percent off, for a `discount`; null otherwise. */
  percent: number | null;
  /**
   * For a `discount`: the RevenueCat Web Billing discount code, which the web app appends to its
   * checkout link as `?discount_code=` (the server-rendered `/start` flow resolves `code` itself).
   */
  discountCode: string | null;
  /** The trial's length in days, for a `trial`; null otherwise. */
  trialDays: number | null;
  profile: ProfileResponse;
}

/** `POST /v1/referral/shared`. `via` is the channel's short label — `messages`, `whatsapp`, `copy` — 1–32 of `a-z0-9_.-`. */
export interface ReferralSharedRequest {
  via: string;
}

/**
 * The only profile fields the SYSTEM may fill on a user's behalf (`PatchProfileRequest.filled`).
 * Anything else a request writes is an answer, so `filled` is refused beside it.
 */
export const FILLABLE_FIELDS = ["country"] as const;

/**
 * A partial profile update. Every field optional; absent means "leave alone", explicit `null` means
 * "clear". Onboarding is just a sequence of these — the server derives the next step from which
 * fields are still null rather than trusting a client-side step counter, so a user who kills the
 * app mid-flow resumes where they actually are.
 */
export interface PatchProfileRequest {
  /**
   * True when the SYSTEM, not the user, is writing the fields in this request (the boot-time device
   * country). They are recorded in `Profile.filled_fields` and do not count as answers. Only the
   * `FILLABLE_FIELDS` may be written this way, and never over a field the user already answered.
   * Absent or false is a user write, which removes the fields it carries from that list.
   */
  filled?: boolean;
  lang?: Lang;
  goal?: Goal | null;
  sex?: Sex | null;
  birth_year?: number | null;
  /**
   * The age typed in onboarding. The server derives `birth_year` from it with ITS clock — a device
   * sitting across a UTC year boundary derived a year off by one and got a legitimate
   * sixteen-year-old refused. Never null: clearing the field goes through `birth_year: null`.
   */
  age?: number;
  height_cm?: number | null;
  weight_kg?: number | null;
  target_weight_kg?: number | null;
  activity?: ActivityLevel | null;
  pace?: Pace | null;
  /** The cm|ft,in / kg|lb toggle. Stored metric regardless; this is the display preference. */
  units?: Units | null;
  /**
   * The "what's been hard" picks — stored, so `null` = not asked and `[]` = asked, nothing
   * picked. Resume reads that difference; a client sending `null` clears it back to unasked.
   */
  struggles?: Struggle[] | null;
  /** The "counted calories before" pick — `null` clears it back to unasked. */
  counted_before?: CountedBefore | null;
  /**
   * The "what gets in the way" picks — same stored semantics as `struggles`: `null` = not asked,
   * `[]` = asked, nothing picked.
   */
  barriers?: Barrier[] | null;
  /** The "when is it hardest" picks — `null` = not asked, `[]` = asked, nothing picked. */
  situations?: Situation[] | null;
  /** The streak length aimed for; `null` clears it back to unasked. */
  streak_goal_days?: StreakGoal | null;
  /** Fibre/sugar/sodium goals (#914); `null` clears one back to its default. Whole numbers, 1..`MICRO_GOAL_MAX`. */
  fiber_goal_g?: number | null;
  sugar_goal_g?: number | null;
  sodium_goal_mg?: number | null;
  /** Show the Badge Unlocked moment. Default true. */
  milestone_celebrations?: boolean;
  /** Show the streak chip on Home. Default true. */
  streak_on_home?: boolean;
  /** Add the day's extra burn to that day's goal (#911). Default true. */
  addback_burned?: boolean;
  /** Roll over yesterday's unspent calories, up to 200 (#912). Default true. */
  addback_rollover?: boolean;
  /** Offer a phone break after a logged meal (ieat-app#2129). Default true. */
  meal_focus_offer?: boolean;
  country?: string | null;
  restrictions?: string[];
  /**
   * WRITE-ONLY views of `restrictions` (onboarding v2). `diet` names every selected diet —
   * `balanced` stores no tag — and `medical` names declared conditions, `[]` meaning none. The
   * server merges each over the matching subset of `restrictions` and leaves every other entry
   * alone, so a client never composes the array. Sending `restrictions` TOGETHER with either of
   * these is refused as ambiguous: two spellings of the same column.
   */
  /** A string from an older client is accepted; new clients send the selected set. */
  diet?: Diet | Diet[] | null;
  medical?: MedicalOptionId[] | null;
  medical_limitations?: string | null;
  food_allergies?: string | null;
  product_limitations?: string | null;
  /** Set true exactly once, by the last onboarding screen, after consent. */
  complete_onboarding?: boolean;
}

/**
 * A rejected profile patch. 422, and the app re-asks the question rather than clicking past it.
 * `target-weight-below-healthy-bmi` is the anorexia guard in `targets.ts`; it is a refusal, not a
 * warning, because a warning is a thing the users it exists for will click past.
 */
export interface ProfileRejected {
  error: "invalid-profile";
  field: keyof PatchProfileRequest;
  /** `target-against-goal`: gaining to a weight at or under today's, or losing to one at or over it. The words are `checkDirection`'s. */
  reason: "target-weight-below-healthy-bmi" | "target-against-goal" | "age-below-minimum" | "out-of-range";
  /** Present for `target-weight-below-healthy-bmi` — what the app shows as the lowest it accepts. */
  minHealthyKg?: number;
}

// ── Onboarding ───────────────────────────────────────────────────────────────────────────────

/**
 * The onboarding copy, as this server currently has it.
 *
 * The app ships with `DEFAULT_ONBOARDING_CONTENT` compiled in and renders from that immediately,
 * then replaces it when this arrives. So the fetch is an ENHANCEMENT, never a gate: an onboarding
 * that waits for the network is an onboarding that shows a spinner as its first screen.
 */
export interface OnboardingContentResponse {
  content: OnboardingContent;
  /**
   * Which language this revision is in (#358).
   *
   * SENT rather than assumed, and it is the same rule `Limits` follows: the client asked with
   * `?lang=` or let the account answer, and only the server knows which it used. A client that
   * assumed its own guess came back would cache German copy under `it` the first time a code it
   * sent was one this server does not carry.
   */
  lang: Lang;
  /**
   * The experiment arm's order of the span from the welcome to the sign-up (#2788), absent for the
   * default. The contract: a server sends it only to a client that declared `?order=` at or above
   * `ONBOARDING_ORDER_VERSION`, and enrols an older client in no experiment with an ordered arm.
   * Typed as strings because it is NOT yet trusted: a client hands it to `promptsFor`, which runs
   * `servedOrder`, so an order it cannot validate is the default, never a broken walk.
   */
  order?: readonly string[];
  /**
   * The experiment arm's first verdict (ieat-app#3165, `FIRST_VERDICT_ARMS`), absent for the live
   * flow. Sent only to a client that declared `?verdict=` at or above `FIRST_VERDICT_VERSION`; the
   * server enrols no other client in an experiment whose arms carry one. `own-meal` lets an account
   * with no analyses yet through for one, so the client reads `limits.subscriptionRequired` — the
   * paywall's answer, never the arm — to decide whether the sheet comes before the first meal.
   */
  firstVerdict?: FirstVerdictArm;
  /**
   * The arm's template screens, one per slot whose local-hour window holds now (ieat-app#3167),
   * absent for none. Sent only to a client that declared `?renderer=` at or above what the
   * templates need. Strings are already in `lang`. A client that cannot validate a screen skips
   * that slot and walks the compiled beat.
   */
  screens?: ServedScreens;
  /**
   * The experiment and arm this answer's copy is (ieat-app#3196), for the client's analytics super
   * properties; null when it served the live flow, including an arm held but not drawable here.
   */
  experiment?: { id: string; arm: string } | null;
  /**
   * The `example` beat's meal (#4021), resolved for `?country=` (else `?region=`) and `lang`: the
   * country's row or the default, every word in `lang`. Optional only because an older server
   * omits it; the client then draws the seed it compiles in (`DEFAULT_EXAMPLE_TABLE`).
   */
  example?: ServedExample;
}

/** `GET /admin/api/onboarding-examples` — the stored table, or the seed when nothing is saved. */
export interface AdminOnboardingExamplesResponse {
  table: ExampleTable;
  /** The saved table's version (0: the seed, never saved); a PUT sends back the one it read. */
  version: number;
}

/**
 * `PUT /admin/api/onboarding-examples` — the whole table and the `version` it was read at. A
 * refusal is 422 `{ errors }`; 409 when another save landed since that read (nothing written).
 */
export interface AdminOnboardingExamplesRequest {
  table: ExampleTable;
  version: number;
}

/**
 * A batch of funnel events.
 *
 * Batched rather than sent per-event because onboarding is exactly when a user is least likely to
 * have a good connection — a fresh install, often on cellular, often walking. The app keeps its own
 * copy on disk and flushes what it can; the ids make a re-flush idempotent.
 */
export interface OnboardingEventsRequest {
  events: OnboardingEvent[];
}

export interface OnboardingEventsResponse {
  accepted: number;
}

/** Bounded so one client cannot post a million rows. The app flushes well under this. */
export const MAX_ONBOARDING_EVENTS_PER_BATCH = 100;

// ── Meals ────────────────────────────────────────────────────────────────────────────────────

/** How a meal card came to be in the thread. Wording only; the card reads the meal as it is now. */
export type ChatEvent = "logged" | "updated" | "redated";

/**
 * One line of the conversation, as the SERVER kept it.
 *
 * The thread is stored server-side and the Chat tab is its continuation, so a reinstall or a second
 * device opens on the same conversation. A photo is a bubble that names its meal — the bytes are
 * fetched through the scoped photo route and never carried in a line. A meal card carries the meal's
 * CURRENT record (or null once it is gone), never a copy taken at the time: a stored verdict
 * would describe numbers that have since changed. A proposal's words are in the thread when they are
 * said; its card only once confirmed. `seq` is an opaque cursor, monotonic across the whole store:
 * treat it as an ordering, never as a count of anything.
 */
export type ChatEntry =
  /**
   * `quote`: on a reply, the line it replies to; absent once that line is deleted.
   * `pendingId`: set when this turn proposed a meal; the confirmed meal carries the same id, so "was it logged" is "is there a card with it".
   * `held`: present only while the line is or was held without access — `waiting` until its answer
   * lands, `failed` when its turn ended without one. Absent on every ordinary message and once answered.
   */
  | {
    id: string; seq: number; ts: string; role: "user"; kind: "text"; text: string;
    clientId: string | null; pendingId: string | null; held?: "waiting" | "failed"; quote?: ChatQuote;
    /** This line changed nothing: no meal, no offer made, none corrected or moved. A client offers
        Edit only with it; a line the server cannot tell about has none. */
    editable?: true;
    /** On a held line waiting or failed: when the words were typed, and the meal they named. */
    capturedAt?: string; focusMealId?: string; focusMealNote?: true;
  }
  /** `mealId`: the meal the photo logged, so the bubble can fetch the picture; null on lines from before photos were kept. */
  | { id: string; seq: number; ts: string; role: "user"; kind: "photo"; text: string | null; mealId: string | null }
  /** `speaker`: who said it. Null is Calodex — onboarding's asks and scripted beats; `gabie` is an engine line, and the app draws her face on it (S9). */
  | { id: string; seq: number; ts: string; role: "assistant"; kind: "text"; text: string; speaker: ChatSpeaker | null }
  /** `mealId` outlives the meal: `meal` is null once it is deleted, and "was this proposal logged" reads the id. `speaker`: the engines' card is the coach's; a row from before the column reads null. */
  | { id: string; seq: number; ts: string; role: "assistant"; kind: "meal"; event: ChatEvent; mealId: string | null; meal: MealRecord | null; speaker: ChatSpeaker | null };

export interface ChatHistoryResponse {
  /** Oldest first within the page. */
  entries: ChatEntry[];
  /** Pass back as `before` for the next older page; null once the start of the thread is in hand. */
  before: number | null;
}

/**
 * `POST /v1/messages/lines`. What the APP may put in the thread without a model turn: the user's
 * own words (an onboarding answer, a choice) and Calodex's scripted lines BY ID — never assistant
 * prose from the client. All-or-nothing: one bad line and nothing is written.
 */
export interface AppendLinesRequest {
  lines: AppendLine[];
}
/** One batch's bound — an onboarding's worth of turns. Over it, the whole batch is refused. */
export const MAX_APPEND_LINES_PER_BATCH = 50;
/** One user line — an onboarding answer or a sentence at Calodex. The composer and the caption cap at it. */
export const MAX_USER_LINE = 500;
/** A profile free-text field (the medical free text, allergies, avoided products): prose, not a line. */
export const MAX_PROFILE_TEXT = 2000;
export type AppendLine =
  | { role: "user"; text: string }
  | { role: "assistant"; scripted: ScriptedLineId; params?: Record<string, string> }
  /**
   * One QUESTION from onboarding, by coordinate — never by text.
   *
   * The chat flow asks in the app and the words come from `GET /v1/onboarding`, so the phone is
   * repeating a sentence the server already served. It still may not SEND that sentence: the rule
   * is that a client names a line and the server owns the words, and a route that took onboarding
   * prose on trust would be a route that takes any prose on trust. So the phone names which prompt
   * and which of its bubbles, and the server looks the text up in its OWN copy — which also means
   * an admin edit lands in the thread rather than the string a stale app had cached.
   */
  | { role: "assistant"; ask: { prompt: ChatPromptId; line: number } };
export interface AppendLinesResponse {
  appended: number;
  /** Why nothing was appended: a line the client should fix, or a thread that is full and must stop. */
  reason?: "bad-line" | "thread-full";
}

/** The most of a quoted line a client and the model are given, in characters. */
export const MAX_QUOTE = 200;

/** A quoted line, cut at a character boundary. */
export function quoteText(text: string): string {
  const chars = [...text];
  return chars.length > MAX_QUOTE ? `${chars.slice(0, MAX_QUOTE - 1).join("")}…` : text;
}

/** What a reply shows of the line it replies to. */
export interface ChatQuote { lineId: string; role: "user" | "assistant"; text: string }

/** A client id on a turn: ≤ `MAX_CLIENT_ID` chars, echoed on the stored user line so the phone can tell its own bubble from a repeat of the same words. */
export const MAX_CLIENT_ID = 64;

/**
 * The header a billed turn's `clientId` ALSO travels in (#708), and the spelling the server reads
 * first. A header is there before the body is: the per-address limit runs before a multipart photo
 * is parsed, and a re-sent turn — which calls no model — must not spend or meet that limit. A
 * replay refused there is one its client would ask again under a new id, which is the second meal.
 */
export const IDEMPOTENCY_KEY = "idempotency-key";

/** `POST /v1/messages`. `focusMealId` names the meal — or the live proposal — a correction applies to. */
export interface MessageRequest {
  text: string;
  /**
   * The client's id for this turn, and THE TURN'S IDEMPOTENCY KEY (#708). A request carrying an id
   * this account has already sent is answered with what that turn answered — or waits for it while
   * it runs — and is never run again: no model call, no charge, no second meal. That is what lets a
   * client re-send a turn whose answer was lost. It follows that asking again ON PURPOSE (after a
   * refusal, after a failed analysis) takes a NEW id. Stored on the user line and returned in
   * `ChatEntry`. Also sent, as a form field, with a photo, and in {@link IDEMPOTENCY_KEY}, which wins.
   */
  clientId?: string;
  /**
   * When the turn happened, ISO 8601 — the photo taken, the words typed. A turn queued offline and
   * sent later is dated by it: the meal lands on the day it was eaten, and "yesterday" is read
   * against the day it was said. The caps and the charge are still the day it ARRIVES. Unreadable,
   * in the future or older than the diary reaches: now. Also sent, as a form field, with a photo.
   */
  capturedAt?: string;
  /**
   * Safe to accept from the client because every engine read is user-scoped: naming someone else's
   * meal resolves to nothing rather than to their row. Asserted by test in the backend.
   */
  focusMealId?: string;
  /**
   * True when these words were typed in that meal's own correction box. It changes the correction
   * prompt, so a resend of such a note must carry it; it counts only together with `focusMealId`.
   */
  focusMealNote?: true;
  /**
   * The failed held line this send stands in for. The server deletes that line only in the same
   * write that keeps this send's own words; a turn that keeps no line deletes nothing.
   */
  replacesLineId?: string;
  /**
   * The thread line these words reply to: a TEXT line of this account, the person's or the coach's.
   * The server keeps it with the line, gives it back as {@link ChatQuote} and hands it to the model.
   * An id it cannot quote (unknown, another account's, deleted, a photo, a meal card) is ignored and
   * the turn runs as a plain one. A reply to a meal is `focusMealId`, never this.
   */
  replyToLineId?: string;
  /**
   * Ask the server to hold the words when the account has no access, and answer them once it has.
   * Absent is the shipped behaviour: the same refusal as before, with nothing held.
   */
  holdUnpaid?: boolean;
}

/**
 * `PATCH /v1/meals/:id` — the manual edit. The other half of "you can edit the LLM's answer",
 * alongside the natural-language path through `/v1/messages`.
 *
 * The client sends the numbers it wants stored. It does NOT send `verdicts`, and the field does not
 * exist on this type: verdicts are recomputed server-side from the user's caps after every edit
 * (`verdictsFromTargets` → `visibleVerdicts`). A client that could set them could paint "good" over
 * a meal that blows a medical cap, and the person reading that card declared a medical restriction.
 */
export interface EditMealRequest {
  items?: MealItem[];
  /**
   * Change what item `index` IS to the catalog row `ref` (a `food_ref` id from `GET /v1/foods`), at
   * the item's own grams, with no model in between (ieat-app#2192). The server reads the row's
   * nutrition itself; a client cannot send a number the catalog does not carry. Applied after
   * `items`, to the index in the resulting list.
   */
  swap?: { index: number; ref: string; name?: string };
  /**
   * ONE item, at new `grams` or gone (`remove`), named as well as numbered (calodex_app#4899). The
   * server applies it to the plate as it stands, so an edit made over an older read cannot put a
   * whole old plate back over what the chat added meanwhile; an item that is no longer there answers
   * `meal-changed`. Sent ALONE. What the clients send; `items` stays for shipped builds.
   */
  item?: { index: number; name: string; grams: number } | { index: number; name: string; remove: true };
  kcal?: number;
  protein_g?: number;
  carbs_g?: number;
  fat_g?: number;
  satfat_g?: number;
  fiber_g?: number;
  sugar_g?: number;
  sodium_mg?: number;
  /**
   * How many servings of a label-scanned meal were eaten (ieat-app#2087), by halves up to
   * {@link MAX_LABEL_SERVINGS}. The server scales every item and total by `servings / stored` and
   * recomputes the verdicts; per-serving figures are `total / servings`, never sent. Refused on a
   * meal with no `label`, and sent ALONE — an edit that also carries items or totals is malformed.
   */
  servings?: number;
  /**
   * How many portions the recipe this meal came from makes (ieat-app#3877), a whole number up to
   * {@link MAX_MEAL_PORTIONS}. The server rescales the stored meal from its current portion count
   * to the new one — the diary always logs ONE portion — and recomputes the verdicts. Distinct
   * from `servings`: that is how many label servings were eaten, a multiplier; this is how many
   * portions a recipe is divided into, a divisor. Sent ALONE, like `servings`.
   */
  portions?: number;
}

/** The most servings a label meal may be logged as; a step is one half. */
export const MAX_LABEL_SERVINGS = 20;
/** The most portions one recipe may be divided into. */
export const MAX_MEAL_PORTIONS = 20;

const EDIT_NUMBERS = ["kcal", "protein_g", "carbs_g", "fat_g", "satfat_g", "fiber_g", "sugar_g", "sodium_mg"] as const;
const ITEM_NUMBERS = ["kcal", "protein_g", "carbs_g", "fat_g", "kcal_per_100g"] as const;
// `ref` and `food` are in the list because clients echo the items back: a meal card sends the
// server-emitted provenance untouched. The server discards a request's `food` on every write and
// re-derives both from the stored meal (#562), so a sent one only has to be small and shaped.
const ITEM_KEYS: ReadonlySet<string> = new Set(["name", "grams", "name_en", "role", "ref", "food", ...ITEM_NUMBERS]);
const PER100_KEYS = ["kcal", "protein_g", "carbs_g", "fat_g"] as const;
// Exported because the server writes `food` too: `foodSnapshot` (engine/ground.ts) clamps to these
// same bounds, so a row the catalog ever ships can never make a meal uneditable (#562).
export const MAX_SNAPSHOT_NAME = 200;
export const MAX_SNAPSHOT_ATTRIBUTIONS = 8;
export const MAX_SNAPSHOT_ATTRIBUTION = 500;
/** The shape a client echoes, not the truth: `editMeal` replaces this with the stored row's. */
const isFoodSnapshot = (v: unknown): boolean => {
  if (typeof v !== "object" || v === null) return false;
  const f = v as Record<string, unknown>;
  const p = f.per100;
  return typeof f.name === "string" && f.name.length <= MAX_SNAPSHOT_NAME
    && typeof f.source === "string" && f.source.length <= MAX_SNAPSHOT_NAME
    && typeof p === "object" && p !== null
    && PER100_KEYS.every((k) => amount((p as Record<string, unknown>)[k]))
    && SNAPSHOT_MICROS.every((k) => (p as Record<string, unknown>)[k] === undefined || amount((p as Record<string, unknown>)[k]))
    && Array.isArray(f.attribution) && f.attribution.length <= MAX_SNAPSHOT_ATTRIBUTIONS
    && f.attribution.every((a) => typeof a === "string" && a.length <= MAX_SNAPSHOT_ATTRIBUTION);
};
/** An edit's items are bounded like every other client string: their names reach every later prompt that day. */
export const MAX_MEAL_ITEMS = 50;
export const MAX_ITEM_NAME = 120;
/** A ceiling on any amount an edit carries: it ends up in a verdict and in a stored sentence. */
export const MAX_MEAL_AMOUNT = 1_000_000;
const amount = (v: unknown): boolean => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= MAX_MEAL_AMOUNT;

/** A body is a cast, not a validation: the numbers here end up in a verdict and in a stored sentence. */
export function isEditMealRequest(body: unknown): body is EditMealRequest {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return false;
  const b = body as Record<string, unknown>;
  for (const k of EDIT_NUMBERS) {
    const v = b[k];
    if (v !== undefined && !amount(v)) return false;
  }
  if (b.servings !== undefined) {
    const n = b.servings;
    if (typeof n !== "number" || !Number.isFinite(n) || n < 0.5 || n > MAX_LABEL_SERVINGS || (n * 2) % 1 !== 0) return false;
    if (Object.keys(b).some((k) => k !== "servings")) return false;
  }
  if (b.portions !== undefined) {
    const n = b.portions;
    if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > MAX_MEAL_PORTIONS) return false;
    if (Object.keys(b).some((k) => k !== "portions")) return false;
  }
  if (b.swap !== undefined) {
    const w = b.swap as Record<string, unknown> | null;
    if (typeof w !== "object" || w === null || Array.isArray(w)) return false;
    if (Object.keys(w).some((k) => k !== "index" && k !== "ref" && k !== "name")) return false;
    if (w.name !== undefined && (typeof w.name !== "string" || w.name.length > MAX_ITEM_NAME)) return false;
    if (!Number.isInteger(w.index) || (w.index as number) < 0 || (w.index as number) >= MAX_MEAL_ITEMS) return false;
    if (typeof w.ref !== "string" || w.ref.length === 0 || w.ref.length > MAX_ITEM_NAME) return false;
  }
  if (b.item !== undefined) {
    const w = b.item as Record<string, unknown> | null;
    if (typeof w !== "object" || w === null || Array.isArray(w) || Object.keys(b).some((k) => k !== "item")) return false;
    if (Object.keys(w).length !== 3 || typeof w.name !== "string" || w.name.length > MAX_ITEM_NAME) return false;
    if (!Number.isInteger(w.index) || (w.index as number) < 0 || (w.index as number) >= MAX_MEAL_ITEMS) return false;
    if (w.remove !== true && !(amount(w.grams) && "grams" in w)) return false;
  }
  if (b.items !== undefined) {
    if (!Array.isArray(b.items) || b.items.length > MAX_MEAL_ITEMS) return false;
    // Every item at 0g is no meal: it saved a 0kcal meal that still counted (ieat-app#1224).
    if (b.items.length > 0 && b.items.every((i) => (i as { grams?: unknown })?.grams === 0)) return false;
    for (const i of b.items as unknown[]) {
      if (typeof i !== "object" || i === null) return false;
      const item = i as Record<string, unknown>;
      // Stored as given, so an undeclared key would be a body of any size that passes every bound.
      if (Object.keys(item).some((k) => !ITEM_KEYS.has(k))) return false;
      if (typeof item.name !== "string" || item.name.length > MAX_ITEM_NAME || !amount(item.grams)) return false;
      if (item.name_en !== undefined && (typeof item.name_en !== "string" || item.name_en.length > MAX_ITEM_NAME)) return false;
      // Allowed through so an edit can KEEP the role the analyzer gave an item, checked against the
      // one value the type has rather than bounded as a string: it is stored as given, and a row
      // claiming a role nothing implements is a lie the repertoire and every later reader believe.
      if (item.role !== undefined && item.role !== "cooking-fat") return false;
      // Echoed provenance, bounded like every other client string; the server re-derives both.
      if (item.ref !== undefined && (typeof item.ref !== "string" || item.ref.length > MAX_ITEM_NAME)) return false;
      if (item.food !== undefined && !isFoodSnapshot(item.food)) return false;
      for (const k of ITEM_NUMBERS) if (item[k] !== undefined && !amount(item[k])) return false;
    }
  }
  return true;
}

export type EditMealResponse = MealUpdated | TargetGone | MealChanged;

/**
 * `POST /v1/meals/:id/redate` — "Move to yesterday", as an offset: `1` is yesterday, `0` a no-op,
 * and the bound is the chat re-date's own (`MAX_DAY_OFFSET`), clamped in the engine rather
 * than refused — a hand-edited client that sends 40 gets the same answer the model's misparse gets.
 *
 * A date changes ONLY this way: `EditMealRequest` has no date field, so the manual editor cannot
 * reach it — the offset is resolved against the account's today on the server, never sent as a
 * `YYYY-MM-DD` a client could aim anywhere on the calendar.
 */
export interface RedateMealRequest {
  dayOffset: number;
}

export function isRedateMealRequest(body: unknown): body is RedateMealRequest {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return false;
  const b = body as Record<string, unknown>;
  return typeof b.dayOffset === "number" && Number.isFinite(b.dayOffset);
}

export type RedateMealResponse = MealRedated | TargetGone;

/** `POST /v1/meals/:id/focus` — a second write replaces the first. */
export interface FocusMealRequest {
  minutes: (typeof FOCUS_MINUTES)[number];
  completed: boolean;
}

export function isFocusMealRequest(body: unknown): body is FocusMealRequest {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return false;
  const b = body as Record<string, unknown>;
  return FOCUS_MINUTES.some((m) => m === b.minutes) && typeof b.completed === "boolean";
}

/**
 * A meal the account bookmarked to log again: a name and the composition in grams. The nutrient
 * totals are the SERVER's snapshot of the source meal at save time — never a client's claim — and
 * `verdicts` are deliberately absent: they are computed against the targets at the moment of every
 * re-log, never copied from the original.
 */
export interface SavedMeal {
  id: string;
  /** The meal it was bookmarked from — how a meal's menu knows it is already saved. May no longer exist. */
  source_meal_id: string;
  name: string;
  items: MealItem[];
  kcal: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  satfat_g: number;
  fiber_g: number;
  sugar_g: number;
  sodium_mg: number;
  created_at: string;
}

/** `POST /v1/saved-meals` — the meal to bookmark, by id; the server reads it scoped to the caller. */
export interface SaveMealRequest {
  mealId: string;
}

export function isSaveMealRequest(body: unknown): body is SaveMealRequest {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return false;
  const b = body as Record<string, unknown>;
  return typeof b.mealId === "string" && b.mealId.length > 0 && b.mealId.length <= 64;
}

export interface SavedMealsResponse {
  meals: SavedMeal[];
}

export interface SaveMealResponse {
  meal: SavedMeal;
}

/** The most saved meals one account may hold; the 101st save answers `saved-meals-full` (409). */
export const MAX_SAVED_MEALS = 100;

// ── Push ────────────────────────────────────────────────────────────────────────────────────

/**
 * One device's push token, as Expo's push service issues it (`ExponentPushToken[...]`).
 *
 * `POST` registers it and is idempotent per (user, token): the app re-registers on every launch
 * because a token is not stable — it changes on reinstall, on restore from a backup, and whenever
 * Apple decides to reissue one — so a register that duplicated rows would grow a table of devices
 * that answer `DeviceNotRegistered` forever. `DELETE` drops it, and is what the app calls when
 * somebody turns notifications off: a token the server keeps is a message it will try to send.
 *
 * `platform` is on the wire because the shape of this problem is per-platform and Android will not
 * be a different route. `web` carries a Web Push subscription (`webPushSubscription`) as the token.
 */
/** Where a push token was issued. `ios` and `android` carry an Expo token; `web` a Web Push subscription. */
export type PushPlatform = "ios" | "android" | "web";

/** The Android notification channel every push is sent on; the app creates it under this id. */
export const ANDROID_PUSH_CHANNEL = "default";

export interface PushTokenRequest {
  token: string;
  platform: PushPlatform;
  /**
   * The IANA zone the phone dates its days in (`Intl.DateTimeFormat().resolvedOptions().timeZone`),
   * sent on every launch. Optional on the wire and ignored when it is not a zone this server knows,
   * so an older build, or a runtime that reports nothing, still registers. The account's day follows
   * it; `TIMEZONE_HEADER` is the newer way to say the same on every request.
   */
  timezone?: string;
}

/**
 * The request header naming how this binary was distributed (ieat-app#2899), the sibling of
 * `APP_HEADER`. It exists because TestFlight and development installs were counted beside App
 * Store users in the admin's funnel and paid conversion — a sandbox purchase on a tester's phone
 * read as the first paid subscription. Absent means an older build; an unrecognised value (a newer or
 * foreign client) is dropped. Either way nothing is stored.
 * CLIENT-REPORTED, so it classifies accounts in the admin and gates nothing else, ever.
 */
export const CHANNEL_HEADER = "x-eait-channel";

/**
 * The IANA zone of the device making the request, on every request of the app and the web app
 * (calodex_app#4899). The account's day starts and ends by it: this request is answered in it, and the
 * server keeps it for what it sends on its own (a push, a queued photo). A value that is not a zone is
 * ignored, and absent (an older build) the zone last reported stands.
 */
export const TIMEZONE_HEADER = "x-eait-timezone";

export const DISTRIBUTION_CHANNELS = ["appstore", "testflight", "dev"] as const;
export type DistributionChannel = (typeof DISTRIBUTION_CHANNELS)[number];

/** The channel a header or column names, or null when it names none. */
export function parseChannel(v: unknown): DistributionChannel | null {
  return (DISTRIBUTION_CHANNELS as readonly unknown[]).includes(v) ? (v as DistributionChannel) : null;
}

/**
 * The binary's version, build number and OTA update id (ieat-app#3196), the siblings of
 * `CHANNEL_HEADER`. CLIENT-REPORTED, so they label analytics rows and gate nothing, ever. Absent on an
 * older build and on the web; a value `parseClientTag` refuses is dropped, never stored.
 */
export const VERSION_HEADER = "x-eait-version";
export const BUILD_HEADER = "x-eait-build";
export const UPDATE_HEADER = "x-eait-update";

/** A version, build or update id as a header carries it, or null: at most 64 of `[A-Za-z0-9._+-]`. */
export function parseClientTag(v: unknown): string | null {
  return typeof v === "string" && /^[A-Za-z0-9._+-]{1,64}$/.test(v) ? v : null;
}

/** A bound on a value that is stored per device and re-sent on every launch. Expo's are ~40 chars. */
export const MAX_PUSH_TOKEN = 200;

/**
 * Expo's own token shape, checked BEFORE anything is stored.
 *
 * Not a security boundary — the token is the caller's own — but a shape check is what stops the
 * table filling with strings that can never be delivered to, and what makes "this account has a
 * device" mean something when the evening sweep asks.
 */
export function isPushToken(v: unknown): v is string {
  return typeof v === "string" && v.length <= MAX_PUSH_TOKEN
    && /^Expo(?:nent)?PushToken\[[^\s\[\]]+\]$/.test(v);
}

/** A bound on a stored Web Push subscription (endpoint plus both keys, canonical JSON). */
export const MAX_WEB_PUSH_TOKEN = 1000;

/**
 * The push services a browser subscription may name. The server POSTs to the endpoint, so this
 * list is the SSRF guard: anything else is refused before it is stored, never fetched.
 */
const WEB_PUSH_HOSTS = ["fcm.googleapis.com", "web.push.apple.com", "push.services.mozilla.com"];
const WEB_PUSH_HOST_SUFFIXES = [".push.services.mozilla.com", ".notify.windows.com"];

const BASE64URL = /^[A-Za-z0-9_-]+={0,2}$/;

/**
 * The ONE parser for a Web Push subscription: a JSON string or object `{ endpoint, keys: { p256dh, auth } }`.
 * Returns the CANONICAL string (fixed key order, extras such as `expirationTime` dropped) or null.
 * The canonical string is what is stored and what a push is addressed to, so the same
 * subscription always maps to the same row.
 */
export function webPushSubscription(v: unknown): string | null {
  let o: unknown = v;
  if (typeof v === "string") {
    if (v.length > MAX_WEB_PUSH_TOKEN * 2) return null;
    try { o = JSON.parse(v); } catch { return null; }
  }
  if (typeof o !== "object" || o === null) return null;
  const { endpoint, keys } = o as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } | null };
  if (typeof endpoint !== "string" || typeof keys !== "object" || keys === null) return null;
  const { p256dh, auth } = keys;
  if (typeof p256dh !== "string" || typeof auth !== "string") return null;
  if (!BASE64URL.test(p256dh) || p256dh.length < 80 || p256dh.length > 100) return null;
  if (!BASE64URL.test(auth) || auth.length < 16 || auth.length > 32) return null;
  let u: URL;
  try { u = new URL(endpoint); } catch { return null; }
  if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || u.port !== "") return null;
  const host = u.hostname;
  if (!WEB_PUSH_HOSTS.includes(host) && !WEB_PUSH_HOST_SUFFIXES.some((s) => host.endsWith(s))) return null;
  const canonical = JSON.stringify({ endpoint: u.href, keys: { p256dh, auth } });
  return canonical.length <= MAX_WEB_PUSH_TOKEN ? canonical : null;
}

/** The token to store or drop for a push token field: the Expo token as sent, or the canonical web subscription. */
export function pushTokenFrom(platform: unknown, token: unknown): string | null {
  if (platform === "ios" || platform === "android") return isPushToken(token) ? token : null;
  return platform === "web" ? webPushSubscription(token) : null;
}

export function isPushTokenRequest(body: unknown): body is PushTokenRequest {
  if (typeof body !== "object" || body === null) return false;
  const b = body as Record<string, unknown>;
  return pushTokenFrom(b.platform, b.token) !== null;
}

/**
 * The phone reporting that a push it received was opened (#1759). `sendId` is the `send_log` id the
 * push `data` carried; `action` is how: the tap that opens the app, or the reply typed under the
 * 20:30 line. Absent means a tap.
 *
 * A SHAPE check only. Whether the id is this account's is decided against `send_log` on the server,
 * and the answer is the same either way, so a caller cannot probe for other accounts' ids.
 */
export const PUSH_OPEN_ACTIONS = ["tap", "reply"] as const;
export type PushOpenAction = (typeof PUSH_OPEN_ACTIONS)[number];

export interface PushOpenRequest {
  sendId: string;
  action?: PushOpenAction;
}

/** A bound on a value the phone echoes back. The ids are uuids; this is slack, not a format. */
export const MAX_PUSH_SEND_ID = 100;

export function isPushOpenRequest(body: unknown): body is PushOpenRequest {
  if (typeof body !== "object" || body === null) return false;
  const b = body as Record<string, unknown>;
  return typeof b.sendId === "string" && b.sendId.length > 0 && b.sendId.length <= MAX_PUSH_SEND_ID
    && (b.action === undefined || (PUSH_OPEN_ACTIONS as readonly unknown[]).includes(b.action));
}

/**
 * The screens a push tap may open (eait#531), carried as `data.route`. A closed list, never a path or
 * a URL: the sender can only name one of these and the app's open listener navigates only to a known
 * one, so a push cannot steer the app anywhere else.
 */
export const PUSH_ROUTES = ["home", "chat", "progress", "camera", "settings", "profile", "reminders", "subscription"] as const;
export type PushRoute = (typeof PUSH_ROUTES)[number];
export const isPushRoute = (v: unknown): v is PushRoute => (PUSH_ROUTES as readonly unknown[]).includes(v);

/** Most accounts one admin send may name. */
export const ADMIN_PUSH_MAX_RECIPIENTS = 50;

/** The open to report for a notification response, or null when the push carried no `sendId`. */
export function pushOpenFrom(data: unknown, reply: boolean): PushOpenRequest | null {
  const sendId = (data as { sendId?: unknown } | null | undefined)?.sendId;
  const body = { sendId, action: reply ? "reply" : "tap" };
  return isPushOpenRequest(body) ? body : null;
}

/**
 * The notification service extension reporting that a push reached the device (ieat-app#1763).
 * It carries no `action` and claims nothing: a beacon is not a message. `sendId` is the same
 * `send_log` id an open carries.
 */
export interface PushDeliveredRequest {
  sendId: string;
}

export function isPushDeliveredRequest(body: unknown): body is PushDeliveredRequest {
  if (typeof body !== "object" || body === null) return false;
  const id = (body as Record<string, unknown>).sendId;
  return typeof id === "string" && id.length > 0 && id.length <= MAX_PUSH_SEND_ID;
}

/** Always `{ ok: true }`: recorded, deduplicated and not-yours are indistinguishable on purpose. */
export interface PushOpenResponse {
  ok: true;
}

/** Same answer as an open, for the same reason. */
export type PushDeliveredResponse = PushOpenResponse;

export interface PushConsentRequest {
  offers?: boolean;
  /** The account-wide switch: false = no push of any kind. Default true. */
  notifications?: boolean;
  /** Per-meal reminders (#902): whole object, all three slots. They are LOCAL notifications on the iPhone. */
  mealReminders?: MealReminders;
}

/** `at` is when offers were turned on, or null while they are off. `notifications` is the account-wide switch. */
export interface PushConsentResponse {
  offers: boolean;
  at: string | null;
  notifications: boolean;
  /** The account's per-meal reminder settings; the defaults while it never chose. */
  mealReminders: MealReminders;
  /** The VAPID public key a browser subscribes with, or null when this server does not send Web Push. */
  webPushKey: string | null;
}

export function isPushConsentRequest(body: unknown): body is PushConsentRequest {
  if (typeof body !== "object" || body === null) return false;
  const { offers, notifications, mealReminders } = body as Record<string, unknown>;
  if (offers !== undefined && typeof offers !== "boolean") return false;
  if (notifications !== undefined && typeof notifications !== "boolean") return false;
  if (mealReminders !== undefined && !isMealReminders(mealReminders)) return false;
  return offers !== undefined || notifications !== undefined || mealReminders !== undefined;
}

/** What a register or an unregister answers. `registered` is the state AFTER the call. */
export interface PushTokenResponse {
  registered: boolean;
}

// ── Health ───────────────────────────────────────────────────────────────────────────────────

/**
 * A batch of daily health aggregates, read off the phone's health store.
 *
 * DAYS, plus their workout lists. The phone aggregates the metrics first (`aggregateDays` in
 * `health.ts`) and sends the result, so what crosses the wire and what is stored is the handful of
 * numbers this product uses rather than a per-second heart rate series it has no use for. The
 * workout list is the one sample-shaped exception. Special-category data that is not needed is
 * data whose only property is risk.
 *
 * Idempotent: a day already stored is overwritten, not duplicated. The app re-reads a rolling
 * window on every sync — health data arrives late, so a sync that only looks forward misses the
 * scale that synced hours after the weigh-in and the sleep written the next morning.
 */
export interface HealthDaysRequest {
  /** May be empty or absent when the request carries only the authoritative workout lists. */
  days?: HealthDay[];
  /**
   * The authoritative workout list per day, when this phone read workouts successfully.
   *
   * Absent, or a day missing here, means NOTHING about that day changes — the client may be an old
   * build, or Health may have refused the read. A day present with `items: []` is authoritative:
   * its stored workouts are deleted and its count becomes 0.
   */
  workouts?: HealthWorkoutDay[];
  /**
   * When the newest weight reading was TAKEN, as the phone read it off the sample.
   *
   * Optional, and the server derives a conservative value from the day's own date when it is
   * absent — never from its own clock, which would let a stale batch replayed later beat a
   * correction the user typed in the meantime. See `engine/health.ts`.
   */
  weightMeasuredAt?: string;
}

export interface HealthDaysResponse {
  /** How many days were stored. A day carrying nothing usable is dropped, not counted. */
  accepted: number;
  /**
   * The profile as it stands AFTER the batch, present only when a weight reading moved it.
   *
   * Returned rather than left for the client to re-fetch because a new weight means a new calorie
   * target, and the alternative is a screen showing the old plan until something else happens to
   * refresh it.
   */
  profile?: ProfileResponse;
}

export interface HealthResponse {
  /** Most recent first. */
  days: HealthDay[];
}

export interface HealthWorkoutsResponse {
  /** Most recent day first; each day's items newest first. */
  workouts: HealthWorkoutDay[];
}

/**
 * Bounded so one request cannot carry a decade. A rolling sync sends days; the first FULL sync of
 * a process sends `HEALTH_RETENTION_DAYS` of them and goes through `healthDayBatches` to fit.
 */
export const MAX_HEALTH_DAYS_PER_BATCH = 400;

/** `days` split into requests the route will accept, in order. Empty in, nothing out. */
export function healthDayBatches(days: readonly HealthDay[]): HealthDay[][] {
  const out: HealthDay[][] = [];
  for (let i = 0; i < days.length; i += MAX_HEALTH_DAYS_PER_BATCH) {
    out.push(days.slice(i, i + MAX_HEALTH_DAYS_PER_BATCH));
  }
  return out;
}

/**
 * Whether a sync that read from `oldest` had every day of that window stored. EVERY day, not any:
 * the midnight race drops one. A day before `oldest` is not counted — a sample overlapping the
 * window's first midnight dates there.
 *
 * AT LEAST the window, not exactly it (#558). A server whose clock has not yet passed the phone's
 * midnight keeps a day from before the phone's window if one is sent, and `accepted` then comes back
 * one higher. That server is BEHIND the phone, so it refused no day of the window for its age, and
 * reading the extra day as "not landed" would cost the user one more five-year read for nothing.
 */
export function healthSyncLanded(days: readonly HealthDay[], oldest: string, accepted: number): boolean {
  return accepted >= days.filter((d) => d.date >= oldest).length;
}

/**
 * The days a sync that read from `oldest` sends: none dated before it. A sample overlapping the
 * window's first midnight dates there by its start, carrying that sample alone, and the store
 * replaces a whole row, so sending it would wipe the day already stored.
 */
export function healthDaysFrom(days: readonly HealthDay[], oldest: string): HealthDay[] {
  return days.filter((d) => d.date >= oldest);
}

/**
 * The window the app re-reads on every sync. See `HealthDaysRequest` for why it looks backwards.
 *
 * The first FULL sync of a process (the Health screen's, never the launch sync's `rollingOnly`)
 * reads `HEALTH_RETENTION_DAYS` instead — the rolling window is the steady state and is
 * deliberately short, it exists to catch data that arrived late, not to move history. But a user
 * who connects Health today has years of it already, and a year view that fills in one day per
 * launch is a year view nobody will ever see filled.
 */
export const HEALTH_SYNC_LOOKBACK_DAYS = 7;

// ── Diary ────────────────────────────────────────────────────────────────────────────────────

export interface DayResponse {
  date: string;
  meals: MealRecord[];
  totals: DailyTotals;
  /** The day's targets; its kcal is `calories.target`. */
  targets: FoodTargets;
  /** The day's calories, the one calculation (`dayCalories`): eaten, target, left and over. */
  calories: DayCalories;
  /** Fibre/sugar/sodium goals the day's totals are read against (#914). Not verdicts. */
  goals: MicroGoals;
  /**
   * How `targets.kcal` was reached (#911, #912), for the goal sheet. `rollover` is what rolled in
   * from yesterday's unspent plan, 0 when the switch is off or yesterday had no logged meal. `burned` is 0 when the account has
   * the add-back off, Apple Health has no reading for the day, or there is no BMR to measure the
   * usual days against; `active` is null in the same cases but the last. Every number is
   * `dayCalories`'s own, never recomputed by a client.
   */
  goal: { plan: number; burned: number; rollover: number; active: number | null; usual: number | null; floor: number };
  /**
   * The day's health score — the kcal-weighted mean of the day's scored meals (`dayHealthScore`,
   * #118), computed here so Home's page 2 and the diary agree. `null` when no meal is scored.
   */
  healthScore: number | null;
  /**
   * The day's workout minutes in total, and the kind of its longest workout. Null when the day
   * has none. The calories of the workouts are never added: they are already inside active energy.
   */
  workouts: { minutes: number; kind: number } | null;
}

/** DEPRECATED with {@link ROUTES.week} (#103) — superseded by {@link DaysResponse}. */
export interface WeekResponse {
  days: IntakeDay[];
}

/** One logged day's totals with its calories against its own target. */
export interface IntakeDay extends DayTotals {
  calories: DayCalories;
}

/**
 * One calendar day of the range read — `ChartDay` (`ui/charts.ts`), so a row a client receives
 * goes straight into `dayTone`/`dayRing` with nothing re-derived.
 *
 * `when` is computed by the server in the account's timezone at request time: "past" day, the
 * "today" the strip raises, or a "future" day — which is why no client ever compares a row's
 * date with today. Future rows are EMPTY: `logged` false and every figure null, because a day
 * that has not happened is not a zero — nothing has been eaten yet, not nothing measured.
 * A past day with nothing logged is `logged` false with the figures at zero: it happened, and
 * that is a fact about it rather than an unknown.
 */
export interface DiaryDay extends ChartDay {
  /** YYYY-MM-DD in the account's timezone. */
  date: string;
  /** What was eaten, for shipped builds: `calories.eaten`, null on a future day. */
  kcal: number | null;
  /**
   * What the forgiving streak makes of this day (`forgivingStreak`); null for a future day and for
   * a past day before the account's first meal, which no streak has judged.
   */
  streak: StreakMark | null;
  /** The day has a meal and its kcal is below the account's floor — it earns nothing. */
  underFloor: boolean;
}

/** One calendar day of {@link AverageResponse}. A day with no meals carries nulls, never zeros. */
export interface AverageDay {
  date: string;
  when: "past" | "today" | "future";
  /** The day has meals. A day without them is a dotted base on the chart, not a 0 bar. */
  logged: boolean;
  kcal: number | null;
  protein_g: number | null;
  carbs_g: number | null;
  fat_g: number | null;
  /** At rest + Apple Health's active energy; null with no reading that day or no BMR to rest on. */
  burned: number | null;
}

/** `GET /v1/diary/average` — one week's daily average and energy (#893). */
export interface AverageResponse {
  /** Monday and Sunday of the week, YYYY-MM-DD in the account's timezone. */
  from: string;
  to: string;
  /** Weeks back from this one, 0..{@link AVERAGE_WEEKS_BACK}. */
  week: number;
  /** Seven days, Monday first. */
  days: AverageDay[];
  /** The plan the stacked bars are read against, sent once. */
  planKcal: number;
  /** Days with meals: the divisor of every average below. */
  daysLogged: number;
  /** Whole numbers, over the days with meals only; null when the week has none. */
  average: { kcal: number; protein_g: number; carbs_g: number; fat_g: number } | null;
  /**
   * Burned and eaten over the days that have BOTH meals and a burned figure, so the three agree.
   * `burned`/`difference` are null when no day qualifies (no Apple Health); `eaten` then falls back
   * to the average over every logged day. `difference` is eaten − burned: negative under burned.
   * Null when the week has no meals at all.
   */
  energy: { burned: number | null; eaten: number; difference: number | null } | null;
}

/** How many weeks back the Progress card's segments reach: this week and three before it. */
export const AVERAGE_WEEKS_BACK = 3;

/** `GET /v1/diary/days` — the strip, the Progress week, and the streak, in one answer. */
export interface DaysResponse {
  /** Every calendar day in `[from, to]`, oldest first — the order the strips and bars draw. */
  days: DiaryDay[];
  /**
   * The plan's calories: the line the week's bars are drawn against. A day is judged against its
   * own target, `days[].calories`.
   */
  targetKcal: number;
  /**
   * The forgiving streak (#574), counted backwards from today in the account's timezone. A day
   * counts when it has a meal AND reaches the account's calorie floor; one bent day (missed, or
   * under the floor) is forgiven and adds nothing, two in a row end the streak. Today stays
   * pending until it counts and never breaks it. Server-computed — a streak a client counted
   * itself is a streak that disagrees with the server's.
   */
  streak: number;
  /** The longest streak, the same rule over the diary window (`DIARY_WINDOW_DAYS`), not the account's whole history. */
  streakLongest: number;
  /** `bent` while a forgiven day sits in the last seven; `ended` at 0 after an earlier streak. */
  streakState: StreakRead["state"];
  /** The length the streak had when it ended (`streakState` `ended`), else 0 — the card's "ended at 12". */
  streakEndedAt: number;
  /** The account's calorie floor in kcal — sent, never recomputed: a day under it bends the streak. */
  floorKcal: number;
  /**
   * Badge ids earned and not yet seen, so a screen that already reads days can open Badge
   * Unlocked. Always empty while milestones are switched off.
   */
  unseenBadges: string[];
}

/** `GET /v1/diary/fingerprints` — eight explicit account-zoned days of meal fingerprints. */
export interface DiaryFingerprintsResponse {
  /** The server's today in the account's zone, also the newest key in `days`. */
  today: string;
  /** `YYYY-MM-DD` → that day's meals, oldest day first from `today - 7` through `today`. */
  days: Record<string, MealFingerprint[]>;
}

/**
 * `GET /v1/diary/meal-dates` — every asked id is an explicit key, spelled exactly as it was sent
 * (case included; the comparison lower-cases). `null` is "the caller holds no such meal": deleted,
 * or never this account's — the two are deliberately indistinguishable, as they are wherever meals
 * are scoped.
 */
export interface MealDatesResponse {
  /** Asked id → the meal's current `YYYY-MM-DD`, or `null`. */
  dates: Record<string, string | null>;
}

/** `GET /v1/milestones` — the wall. `badges` is every badge, in wall order. */
export interface MilestonesResponse {
  /** The current streak, as {@link DaysResponse.streak}. */
  streak: number;
  /** The longest streak this account has had. */
  streakLongest: number;
  badges: {
    id: string;
    earnedAt: string | null;
    /** The closed day a day-goal badge first completed on (#4591); absent on every other badge. */
    goalDate?: string;
  }[];
  /** Earned ids not yet marked seen, oldest first. */
  unseen: string[];
}

/** `POST /v1/milestones/seen`. Unknown and unearned ids are ignored. */
export interface MilestonesSeenRequest {
  ids: string[];
}

/** One logged bodyweight: `health` came off the phone's health store, `manual` the user typed it. */
export interface WeightEntry {
  /** YYYY-MM-DD in the account's timezone. */
  date: string;
  kg: number;
  /**
   * Where the reading came from. On a day both sources hold a value the manual entry wins — the
   * typed correction is the user's own word — so each date appears exactly once.
   */
  source: "health" | "manual";
}

/** `PATCH /v1/weights/{date}` — the corrected weight, kg, in the same 20–500 band `PATCH /v1/profile` takes. */
export interface WeightEditRequest {
  kg: number;
}

/**
 * Today's weight against the last weigh-in on or before N days ago, in kg and signed (negative =
 * lighter). `null` where the log holds no earlier weigh-in to compare with — drawn "—" — and for
 * `all`, against the first weigh-in ever. Numbers only: the client formats them.
 */
export interface WeightChanges {
  d3: number | null;
  d7: number | null;
  d14: number | null;
  d30: number | null;
  d90: number | null;
  all: number | null;
}

/** `GET /v1/weights` — the merged weigh-in log the Progress chart draws, and its goal arc. */
export interface WeightsResponse {
  /** Oldest first — chart order, `weightChart` reads the endpoints off the ends. */
  weights: WeightEntry[];
  /**
   * The newest weigh-in in the WHOLE log, whatever `range` left of it — Progress's current
   * figure and its none-in-range state ("weights exist, just not in this window") need a dated
   * entry the filtered `weights` can no longer name. `null` when nothing was ever logged.
   */
  latest: WeightEntry | null;
  /** The Weight changes table (ieat-app#891), off the whole log whatever `range` cut. */
  changes: WeightChanges;
  /**
   * The goal arc the Progress goal bar draws — start, current and target weights, the weeks and
   * rate `projectGoal` computed, and the localized month it lands in. Null when no honest
   * projection exists (no target, nothing weighed, a fallback band) — see {@link PlanProjection}.
   */
  projection: PlanProjection | null;
  /**
   * The latest weigh-in against the profile's height (`bmi`/`bmiRange`, #118) — the range is a
   * NEUTRAL id and its label is the numbers themselves, never a category word. `null` without a
   * height on the profile or a weigh-in to read.
   */
  bmi: { value: number; range: BmiRange } | null;
}

/**
 * The goal's arc for `WeightsResponse.projection` — where the plan started, where the last
 * weigh-in stands, and where it is heading, all computed server-side (`projectGoal`). `null`
 * carries the same honesty as the projection's own nulls: no plan, no current weight, a fallback
 * band, or a delta pointed away from the target each mean there is nothing to draw, and `null`
 * is what those answer rather than an invented figure.
 *
 * `startKg` is the weight the arc begins at — the earliest weigh-in logged on or after
 * onboarding (the row the onboarding `PATCH` writes), never a health backfill from before it;
 * with none that young it is the earliest logged weight at all, and with none at all it is
 * `currentKg`. When the newest weigh-in has drifted back past that start — further from the
 * target than the plan began — `startKg` is `currentKg` instead, so the headline, the "down"
 * figure and "to go" describe the one distance that is left (`ieat-app#1486`).
 * `month` is localized in the account's language; past `beyondHorizon` it is still
 * computed, and the client draws "over two years" instead.
 */
export interface PlanProjection {
  startKg: number;
  currentKg: number;
  targetKg: number;
  weeks: number;
  kgPerWeek: number;
  month: string;
  beyondHorizon: boolean;
}

/** The range vocabulary `GET /v1/weights` takes — re-exported so a validator imports one name. */
export const isWeightRange = (v: string): v is WeightRange =>
  (WEIGHT_RANGES as readonly string[]).includes(v);

/** Every error body the API can produce, other than the refusals above. */
export interface ErrorResponse {
  error: string;
  [k: string]: unknown;
}

// Response aliases, so a handler and a client method can be declared against the same name.
export type PhotoResponse = LogPhotoResult;

/**
 * The streamed shape of `POST /v1/meals/photo` and `POST /v1/messages` when `accept` includes it.
 *
 * BOTH BILLED TURNS STREAM (#508): a model can be silent for tens of seconds, iOS gives up on a
 * request idle for 60 s, and Bun's own idle cut is one version's behaviour rather than a promise
 * (`STREAM_KEEPALIVE_MS` in `api/routes.ts`). The answer is the LAST line; a blank line is a
 * keepalive. Without the header each route is the JSON route it always was, because an app already
 * on a phone never sends it.
 */
export const NDJSON = "application/x-ndjson";
/**
 * The server's budget for ONE model call — `EAIT__BACKEND__LLM_TIMEOUT_MS`'s DEFAULT, which
 * `config.ts` reads and `deploy/docker-compose.prod.yml` falls back to.
 *
 * It is the default and NOT the authority: production sets that variable explicitly, so the budget
 * the running server is actually using can only be known by asking it. That is what
 * `Limits.modelCallTimeoutMs` is for, and why a number compiled into a binary cannot be one.
 */
export const SERVER_LLM_TIMEOUT_MS = 90_000;

/**
 * The least a per-model-call budget can be and still describe a real call.
 *
 * ZERO IS THE ONE THAT GETS THROUGH. `int()` in `config.ts` accepts any non-negative integer, so
 * `EAIT__BACKEND__LLM_TIMEOUT_MS=0` started a server whose every model call aborts instantly — and
 * once that number is SENT to the phone it also makes every client wait the transfer margin alone.
 * Zero is "no limit" for every cap and rate limit in that file and cannot mean it here: it is a
 * budget of nothing. This codebase has paid for the same lesson one variable over —
 * `llmMaxTokensFromEnv` exists because `int()` accepted a bound of zero and `eval-photos.ts`
 * shipped `max_tokens: 0` on every billed call.
 *
 * Ten seconds is below anything real rather than merely above nothing: a photo analysis measured
 * a median 37 s to its first visible token (`docs/ACCURACY.md`, 2026-09-05).
 */
export const MIN_MODEL_CALL_TIMEOUT_MS = 10_000;

/**
 * The round trip the server's own timer does not cover: the upload of a photo on a mobile uplink,
 * the queue, and the stream framing either side of the model calls.
 */
const TRANSFER_MARGIN_MS = 20_000;

/**
 * The extra wait a send owes for the bytes it uploads (#4309): a kept photo is megabytes, and the fixed
 * margin above was sized for tens of kilobytes. 100 KB/s is a slow mobile uplink.
 */
export const uploadAllowanceMs = (bytes: number): number => Math.ceil(bytes / 100);

/**
 * How many per-call budgets one turn can spend, PER ROUTE.
 *
 * SINCE #153 A MODEL-CALLING FUNCTION BOUNDS ITSELF WITH ONE DEADLINE, not one per call. So these
 * count FUNCTIONS, not HTTP calls: `complete()` shares one deadline with its own schema retry, and
 * `routeText` shares one across the routing call and the focused analysis behind it.
 *
 * `POST /v1/meals/photo` and `POST /v1/meals/:id/reanalyze` are one `analyzePhoto`, so ONE.
 *
 * `POST /v1/messages` is `routeText`, and behind an `answer` intent also `coach` — which has
 * bounded its whole turn with one deadline since it was written. Two functions, two deadlines, so
 * TWO. A `meal`, `correction` or `redate` turn is one of them and could wait less; it is not worth
 * a third constant to say so, because the phone cannot know which intent it is about to get.
 *
 * ONE FACTOR FOR BOTH IS THE WRONG DEPTH IN BOTH DIRECTIONS, which is why there are two. Sized for
 * the photo route it abandons corrections the server is still paying for; sized for the text route
 * it leaves somebody watching "Analyzing…" on a stalled upload, on a screen whose only way out is
 * closing it.
 */
export const PHOTO_MODEL_CALLS = 1;
export const TEXT_MODEL_CALLS = 2;

/**
 * How long a client should wait on one model-bound request.
 *
 * The budgets THAT ROUTE can spend, plus the round trip the server's own timer does not cover.
 *
 * ONE FUNCTION, EVERY CALLER, AND THAT IS THE POINT. `limitsOf` sends the running server's per-call
 * budget and each caller applies its own route's count. The literal this replaced was 140_000 —
 * right for the 60 s server it was written against, short of the real worst case once the server
 * became 90 s, and nothing anywhere went red.
 */
export const clientModelTimeoutMs = (serverLlmTimeoutMs: number, calls: number): number =>
  calls * serverLlmTimeoutMs + TRANSFER_MARGIN_MS;

/**
 * The wait for a client that has no profile yet, and the number anything DRIVING the app reasons
 * from.
 *
 * IT IS HERE RATHER THAN IN THE CLIENT BECAUSE A HARNESS HAS TO KNOW IT TOO, and that is the whole
 * of why it moved. `device-walk.ts` gave up on a photo verdict after 90 s of its own while the app
 * was still streaming, so three times a slow analysis produced "the analysis never came back at
 * all" from a walk standing in front of an app that had refused nothing (#120). A harness may be
 * more patient than the app; it may never be less, and it cannot be either against a number it
 * cannot read.
 *
 * A FALLBACK, NOT THE RULE. The authority is `Limits.modelCallTimeoutMs`, which is the budget the
 * running server actually has; this is what the app uses before its first profile lands and
 * whenever the number on the wire is unusable, exactly as `maxPhotosPerMeal` works. In practice no
 * model-bound route is reachable before a profile has landed — onboarding comes first — so what
 * this number really sizes is the harness, which reads it for the photo route. Hence that count.
 */
export const DEFAULT_MODEL_TIMEOUT_MS = clientModelTimeoutMs(SERVER_LLM_TIMEOUT_MS, PHOTO_MODEL_CALLS);
/**
 * The stream's progress lines, each carrying its own words: `reading` fires first — "Reading the
 * plate…" in the account's language, so the client prints rather than composes it — then zero or
 * more `item` events, each with the weighing line alongside the row. Shared by the photo turn and
 * an edit (#608).
 */
export type PhotoProgress =
  | { kind: "reading"; line: string }
  | { kind: "item"; index: number; item: MealItem; line: string };
/**
 * One line of the photo stream. Progress, then `PhotoLast` as the LAST line — refusals included,
 * because the 200 went out with the first byte. An `item` with `index: 0` after others means the
 * analyzer started over (a schema retry).
 */
export type PhotoEvent = PhotoProgress | PhotoLast;
/** The stream's last line: the result, or the server's own failure mid-turn (`OUTCOME_UNKNOWN`). */
export type PhotoLast = LogPhotoResult | OutcomeUnknown;
/**
 * One line of the `POST /v1/messages` stream: the same progress shapes as the photo stream
 * (`reading` is never sent — a text turn has no plate to read), then the turn's result last.
 * The items arrive as the analysis behind the router closes them, which is the whole of why the
 * route streams them at all (#70).
 */
export type MessageEvent = PhotoProgress | MessageLast;
/** The messages stream's last line: the result, or the server's own failure mid-turn. */
export type MessageLast = HandleTextResult | HeldMessageResponse | { kind: typeof OUTCOME_UNKNOWN };

/** `POST /v1/meals/photo/queue`: the upload is in and the job runs on without the client. */
export interface PhotoQueuedResponse { kind: "queued"; jobId: string }
/** The queued row's step, the server's half: 1 is the client's own upload, so a job starts at 2. */
export type PhotoJobStep = 1 | 2 | 3 | 4;
/** What a queued meal update changes: an ingredient edit, a chat correction, or a re-read of the photo. */
export type MealUpdateKind = "ingredients" | "note" | "reread";
/** Steps the server counts per kind; a job's `step` runs 1 to its kind's count and never past it. */
export const MEAL_UPDATE_STEPS: Record<MealUpdateKind, number> = { ingredients: 2, note: 3, reread: 3 };
/** `POST /v1/meals/update/queue` (ieat-app#1347). `edit` is the same body `PATCH /v1/meals/:id` takes. */
export type MealUpdateBody =
  | { kind: "ingredients"; edit: EditMealRequest }
  /** `replyToLineId`: as on {@link MessageRequest}; a chat send goes this way too. */
  | { kind: "note"; text: string; replyToLineId?: string }
  | { kind: "reread" };
/**
 * A note with no `mealId` is a CHAT SEND (#1347): the job runs the same router `/v1/messages` does,
 * and the message decides itself — a correction of the meal it means updates that meal, anything
 * else is the proposal or the answer it would have been synchronously. The other kinds always
 * name their meal.
 */
export type MealUpdateRequest =
  | ({ mealId: string; clientId: string; capturedAt?: string } & (
    | { kind: "ingredients"; edit: EditMealRequest }
    | { kind: "note"; text: string; holdUnpaid?: boolean; replyToLineId?: string }
    | { kind: "reread" }
  ))
  | {
    kind: "note"; text: string; replyToLineId?: string; clientId: string; capturedAt?: string;
    /**
     * Ask the server to hold the words when the account has no access, and answer them once it has.
     * Absent is the shipped behaviour: the same refusal as before, with nothing held.
     */
    holdUnpaid?: boolean;
  };
/** Accepted for a later answer: the words are already in the thread, but no model has run for them. */
export interface HeldMessageResponse { kind: "held"; clientId: string }
/** `POST /v1/meals/update/queue` accepted the change: queued to run now, or held until access arrives. */
export type MealUpdateQueuedResponse = PhotoQueuedResponse | HeldMessageResponse;
/** A queued update's last line: what the same change answers when it is not queued. */
export type MealUpdateLast = HandleTextResult | OutcomeUnknown;

/** The body is a cast, not a validation: it ends in a stored sentence and a verdict. */
export function isMealUpdateRequest(body: unknown): body is MealUpdateRequest {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return false;
  const b = body as Record<string, unknown>;
  const mealOk = typeof b.mealId === "string" && b.mealId !== "" && b.mealId.length <= MAX_CLIENT_ID;
  if (b.kind === "note") return (b.mealId === undefined || mealOk) && typeof b.text === "string" && b.text.trim() !== "" && b.text.length <= MAX_USER_LINE;
  if (!mealOk) return false;
  return b.kind === "reread" || (b.kind === "ingredients" && isEditMealRequest(b.edit));
}

/**
 * A queued photo or meal update (ieat-app#1318, #1347): one job shape for both. `running` carries
 * the step, its words in the account's language, and the foods found so far (name and grams only,
 * like the pending card); an update adds `update` — its kind, its meal and how many steps it has.
 * A chat-sent note arrives with no meal: `update.mealId` is null until its router names one, and
 * stays null when the message settles as a proposal or an answer rather than a correction.
 * `settled` the turn's own last line; `removed` a job the caller removed.
 */
export type PhotoJob =
  | { kind: "running"; jobId: string; step: PhotoJobStep; line: string; items: MealItem[]; update?: { kind: MealUpdateKind; mealId: string | null; steps: number } }
  | { kind: "settled"; jobId: string; result: PhotoLast | MealUpdateLast }
  | { kind: "removed"; jobId: string };

/** A job's snapshot with its own result type: {@link PhotoJob} narrowed to one kind of request. */
export type JobState<R> = Extract<PhotoJob, { kind: "running" | "removed" }> | { kind: "settled"; jobId: string; result: R };
interface JobEnvelope { jobId: string; createdAt: string; updatedAt: string }
/**
 * One job in {@link JobsResponse}. The envelope is the same for every kind; `jobKind` types
 * `state.result`. A client that meets a `jobKind` it does not know shows a generic row from the
 * envelope alone, so a new kind of request never breaks a shipped build.
 */
export type JobEntry =
  | (JobEnvelope & { jobKind: "photo"; state: JobState<PhotoLast> })
  | (JobEnvelope & { jobKind: "meal-update"; state: JobState<MealUpdateLast> });
export type JobKind = JobEntry["jobKind"];
export type JobsFilter = "active" | "settled" | "all";
/** `cursor` is opaque; null when there is no further page. */
export interface JobsResponse { jobs: JobEntry[]; cursor: string | null }
/**
 * `PATCH /v1/messages/:id` (#608): the same progress, then one of these last. `bad-request` is a
 * line that cannot be edited (text, or not the caller's kind); `too-many` is the photo bound the
 * server counts against what is already stored.
 */
export type EditLineLast =
  | MealUpdated | TargetGone | Refusal
  | { kind: "bad-request" } | { kind: "too-many"; limit: number }
  | { kind: typeof OUTCOME_UNKNOWN };
/**
 * `DELETE /v1/messages/:id` and `DELETE /v1/meals/:id` (#61). `mealId`/`date` name the meal that
 * went with the line — or the meal that went — so the client can refresh that day; null when only
 * a line went, which a meal delete never answers.
 */
export interface DeleteLineResponse { kind: "deleted"; mealId: string | null; date: string | null }
export type MessageResponse = HandleTextResult | HeldMessageResponse;
export type PendingResponse = ConfirmMealResult | { kind: "cancelled" } | { kind: "expired" };
/** `GET /v1/meals/pending`: the caller's live proposals, oldest first, each as its turn sent it (#530). */
export interface PendingMealsResponse {
  proposals: MealProposed[];
}

// ── The food catalog ───────────────────────────────────────────────────────────────────────────

/**
 * `GET /v1/foods`: the generic foods whose names contain `q`, ranked closest-first, capped server-
 * side. `attributions` carries the citation each source in the result owes — the client renders
 * them rather than knowing which databases it searched.
 */
export interface FoodSearchResponse {
  foods: FoodRef[];
  attributions: FoodAttribution[];
  /** The account's language the search and fold were personalized by (calodex#1424/#1448). */
  lang: Lang;
}
/**
 * `GET /v1/products/:barcode`. `product` is null on a miss — an ordinary answer, since a miss is
 * where the label-read path begins — and `attribution` is null with it, so the two can never be
 * drawn apart.
 */
export interface ProductResponse {
  product: OffProduct | null;
  attribution: FoodAttribution | null;
}
/** Longest `q` the search accepts — a UUID-length term cannot match a name anyway. */
export const MAX_FOOD_QUERY = 200;

/**
 * `POST /v1/foods/log`. `ref` is a `food_ref` id from {@link FoodSearchResponse}; the kcal and
 * macros are NOT in the request — the server reads them off the row, so a client cannot log a
 * number the catalog does not carry. `grams` defaults to `FOOD_LOG_DEFAULT_GRAMS` (`foods.ts`).
 * `clientId` is the replay key, as for every logging turn; `capturedAt` dates the meal.
 */
export interface FoodLogRequest {
  ref: string;
  grams?: number;
  clientId?: string;
  capturedAt?: string;
}
/** Bounds on typed numbers (#2088). A bound the server enforces, so a form that checks them is a courtesy. */
export const NUMBERS_NAME_MAX = 80;
export const NUMBERS_MAX_KCAL = 5000;
export const NUMBERS_MAX_GRAMS = 500;
export const NUMBERS_MAX_SODIUM_MG = 20000;

/**
 * `POST /v1/saved-meals/:id/log`. `clientId` is the tap's own id, as {@link MessageRequest} has it: sent
 * again after a lost answer, the meal is logged once. Absent from builds before it.
 */
export interface SavedMealLogRequest extends RedateMealRequest {
  clientId?: string;
}

/**
 * `POST /v1/meals/numbers`. A meal typed by hand: the name and the four required numbers, then the
 * four optional ones. There is no `verdicts` and no `grams` — verdicts are computed, and a typed
 * meal is one portion. `dayOffset` is days before today in the server's zone, as for a saved-meal
 * re-log; `clientId` is the replay key.
 */
export interface NumbersLogRequest {
  name: string;
  kcal: number;
  protein_g: number;
  fat_g: number;
  carbs_g: number;
  satfat_g?: number;
  fiber_g?: number;
  sugar_g?: number;
  sodium_mg?: number;
  dayOffset?: number;
  clientId?: string;
}

/** The request narrowed, or null when any field is missing, not finite, negative or over its bound. */
export function parseNumbersLogRequest(body: unknown): NumbersLogRequest | null {
  if (typeof body !== "object" || body === null) return null;
  const b = body as Record<string, unknown>;
  const name = typeof b.name === "string" ? b.name.trim() : "";
  if (name === "" || name.length > NUMBERS_NAME_MAX) return null;
  const num = (v: unknown, max: number): number | null =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max ? v : null;
  const kcal = num(b.kcal, NUMBERS_MAX_KCAL);
  const protein_g = num(b.protein_g, NUMBERS_MAX_GRAMS);
  const fat_g = num(b.fat_g, NUMBERS_MAX_GRAMS);
  const carbs_g = num(b.carbs_g, NUMBERS_MAX_GRAMS);
  if (kcal === null || protein_g === null || fat_g === null || carbs_g === null) return null;
  const out: NumbersLogRequest = { name, kcal, protein_g, fat_g, carbs_g };
  for (const [k, max] of [["satfat_g", NUMBERS_MAX_GRAMS], ["fiber_g", NUMBERS_MAX_GRAMS], ["sugar_g", NUMBERS_MAX_GRAMS], ["sodium_mg", NUMBERS_MAX_SODIUM_MG]] as const) {
    if (b[k] === undefined || b[k] === null) continue;
    const v = num(b[k], max);
    if (v === null) return null;
    out[k] = v;
  }
  if (b.dayOffset !== undefined) {
    if (typeof b.dayOffset !== "number" || !Number.isInteger(b.dayOffset)) return null;
    out.dayOffset = b.dayOffset;
  }
  if (typeof b.clientId === "string" && b.clientId !== "") out.clientId = b.clientId;
  return out;
}
/** Page size when `limit` is absent. */
export const FOOD_SEARCH_LIMIT = 25;
/** The server never answers with more than this many rows, whatever the client asks for. */
export const FOOD_SEARCH_MAX_LIMIT = 50;

/**
 * The app's Apple AdServices token (ieat-app#3196), from `AAAttribution.attributionToken()`. The
 * server sends it to Apple and stores what Apple says on the caller's account; it is never logged
 * and never stored. A bound, not a format: Apple's tokens are a few hundred characters.
 */
export interface AttributionRequest {
  token: string;
}

export const MAX_ATTRIBUTION_TOKEN = 4096;

export function isAttributionRequest(body: unknown): body is AttributionRequest {
  if (typeof body !== "object" || body === null) return false;
  const t = (body as Record<string, unknown>).token;
  return typeof t === "string" && t.length > 0 && t.length <= MAX_ATTRIBUTION_TOKEN;
}

/**
 * What became of the token, and nothing about where the account came from. The HTTP status says the
 * same: `resolved` 200 (stored now or already; stop sending), `pending` 202 (Apple has no answer yet;
 * send the same token again in a few seconds), `invalid` 422 (Apple refused this token; get a new
 * one), `unavailable` 503 (Apple or the server could not answer; retry later).
 */
export const ATTRIBUTION_STATUS = { resolved: 200, pending: 202, invalid: 422, unavailable: 503 } as const;
export type AttributionStatus = keyof typeof ATTRIBUTION_STATUS;
export interface AttributionResponse {
  status: AttributionStatus;
}

/** One offer code's aggregate footprint. Counts only — never the accounts behind them. */
export interface PromoCodeStats {
  offerCode: string;
  /** Distinct accounts with a coded event in the window. */
  redeemed: number;
  /** Of those, entitled now by the engine's one `entitlementFor` rule — subscription, lifetime, referral bonus or an explicit comp. */
  active: number;
  /** Of those, with a priced RENEWAL or priced INITIAL_PURCHASE at/after their first coded event. */
  paid: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

/** `GET /admin/api/promo-stats`. `days` is the trailing 24-hour window the server read; `sandbox=1` reads RevenueCat's sandbox cohort instead of production. */
export interface PromoStatsResponse {
  days: number;
  codes: PromoCodeStats[];
}

/** The operator-facing state of one server-side campaign promo code (FREE, DISCOUNT or TRIAL). */
export type AdminPromoStatus = "live" | "expired" | "exhausted";
export interface AdminPromoCode {
  code: string;
  kind: "free" | "discount" | "trial";
  days: number | null;
  discountCode: string | null;
  percent: number | null;
  checkoutUrl: string | null;
  expiresAt: string | null;
  maxRedemptions: number | null;
  /** FREE/TRIAL redemptions written in `promo_redemptions`; always 0 for DISCOUNT, which writes none. */
  redeemed: number;
  status: AdminPromoStatus;
}

/** `POST /admin/api/promo-codes`. The kind decides which of the optional fields may be present. */
export interface AdminPromoCreateRequest {
  code: string;
  kind: "free" | "discount" | "trial";
  days?: number | null;
  discountCode?: string | null;
  percent?: number | null;
  checkoutUrl?: string | null;
  expiresAt?: string | null;
  maxRedemptions?: number | null;
}
export interface AdminPromoResponse { promo: AdminPromoCode }
export interface AdminPromoCodesResponse { promos: AdminPromoCode[] }
