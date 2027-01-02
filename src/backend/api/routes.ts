// HTTP over the engine.
//
// Every handler is the same three steps: authenticate to a userId, call ONE engine function, encode
// the result. There is no product logic here, and a reviewer should be able to confirm that by
// noting this file never imports the store and never touches a meal row directly.
//
// FOUR RULES THIS LAYER ENFORCES:
//  - `userId` NEVER comes from the request body. It is resolved from credentials and passed to the
//    engine as an argument. `focusMealId` and `mealId` may come from the request, and that is safe
//    only because every engine read is user-scoped — asserted by test, not assumed.
//  - Errors are logged, never returned. An error string from deep in the stack can carry a query, a
//    path, or a model's echo of the user's medical free text. The client gets `{"error":"internal"}`.
//  - Uploads stay in memory and are bounded. No disk write, no staging directory.
//  - Refusal→status mapping is imported from the shared contract, so the client's decoder and this
//    encoder cannot drift.

import {
  IDEMPOTENCY_KEY, type SavedMealLogRequest, MAX_CLIENT_ID, MAX_USER_LINE, NDJSON, OUTCOME_UNKNOWN, isMealCardBasis, isMealCardNameFlag, cleanMealCardText, MEAL_CARD_TEXT_MAX, isMealCardFormat, PHOTO_COMPRESSION_MAX, PHOTO_COMPRESSION_MIN, PHOTO_MAX_EDGE_MAX, PHOTO_MAX_EDGE_MIN, RATE_LIMITED, REFUSAL_STATUS, ROUTES, type JobsFilter, isEditMealRequest, isFocusMealRequest, isMealUpdateRequest, isRedateMealRequest, isSaveMealRequest, parseNumbersLogRequest,
  type AuthDeviceRequest, type AuthDeviceResponse, type AuthEmailCodeRequest, type AuthEmailVerifyRequest, type AuthProviderRequest,
  type AppendLinesRequest, type AppendLinesResponse, type AuthProviderResponse, type IdentitiesResponse, type Lang, type RedateMealResponse, type SaveMealResponse, type SavedMealsResponse,
  type UnlinkResponse,
  type MessageRequest, type OnboardingContentResponse, type OnboardingEventsRequest,
  type AttachPhotosResponse, type DeleteLineResponse, type OnboardingEventsResponse, type PatchProfileRequest, isRefusal,
  type HealthDaysRequest, type HealthDaysResponse, type HealthResponse, type HealthWorkoutsResponse, type LivenessResponse,
  HEALTH_RETENTION_DAYS, MAX_HEALTH_DAYS_PER_BATCH, isPushConsentRequest, isAttributionRequest, ATTRIBUTION_STATUS, type AttributionResponse, isPushDeliveredRequest, isPushOpenRequest, isPushTokenRequest, pushTokenFrom, isTimezone, type PushTokenResponse,
  type PairCodeResponse, type PendingMealsResponse,
  AVERAGE_WEEKS_BACK, type AverageResponse, DIARY_RANGE_MAX_DAYS, isAcceptableWeightKg, isWeightRange, WEIGHT_RANGES, type DaysResponse, type DiaryFingerprintsResponse, MEAL_DATES_MAX_IDS, type MealDatesResponse, type WeightEditRequest, type WeightsResponse, type MilestonesResponse, type MilestonesSeenRequest,
  MAX_FOOD_QUERY, FOOD_LOG_MAX_GRAMS, normalizeBarcode, type FoodSearchResponse, type ProductResponse,
  type PromoRedeemRequest, type ReferralRedeemRequest, type ReferralSharedRequest,
} from "@eait/shared";
import { APP_HEADER, CHANNEL_HEADER, TIMEZONE_HEADER, acceptLang, acceptLanguageTags, regionOfTag, narrowLang, knownApp, parseChannel } from "@eait/shared";
import { appLinkLanding, html } from "../web/page.ts";
import { AuthError, type Verifier } from "../auth/verify.ts";
import { emailSignInEnabled } from "../mail/choose.ts";
import { ONBOARDING_ORDER_VERSION, isCalendarDate } from "@eait/shared";
import type { Store } from "../store.ts";
import { iconAsset } from "../icon.ts";
import {
  forAccount,
  MAX_WINDOW_DAYS, appendLines, cancelPendingMeal, connections, disconnect, mcpEnabledFor, logFoodMeal, logNumbersMeal, chatHistory, confirmPendingMeal, day, days, average, deleteLine, deleteMealById, editLine,
  editMeal, handleText, holdUnpaidText,
  healthTrend, healthWorkouts, identitiesFor, logPhotoMeal, mintPairingCode, serveOnboarding, servedExample, templateAsset, patchProfile, pendingMeals, profileView, welcomeHeroFor, diaryFingerprints, mealDates,
  sendEmailCode, unlinkIdentity, verifyEmailCode,
  EMAIL_ADDRESS, normalizeEmail,
  changeWeighIn, recordHealthDays, recordOnboardingEvents, signInWithProvider, week, weights, milestones, markSeen, type EngineDeps,
  attachPhotos, attributeInstall, recordPushOpen, recordPushDelivered, pushConsent, setPushConsent,
  mealCard, reanalyzeMeal, redateMeal, focusMeal, logSavedMeal, saveMealFromLog, followPhotoJob, listJobs, photoJob, queuePhoto, queueMealUpdate, removePhotoJob,
  foodSearch, productByBarcode, redeemPromo, redeemReferral, shareReferral,
} from "../engine/index.ts";
import { analyticsRequestOf } from "../engine/analytics.ts";
import { adminRoutes } from "./admin.ts";
import { webProviders, type WebProvider, type WebSignInProvider } from "../auth/web-oauth.ts";
import { isStartPath, startRoutes } from "../web/start.ts";
import { isMcpPath, mcpRoutes } from "./mcp.ts";
import { mcpClients, type McpClients } from "../mcp/clients.ts";
import { inviteRoute, isInvitePath } from "../web/invite.ts";
import { REVENUECAT_WEBHOOK_PATH, createRevenueCatWebhook } from "./revenuecat.ts";
import { GITHUB_SPONSORS_PATH, handleGithubSponsors } from "./sponsors.ts";
import { APPLE_NOTIFICATIONS_PATH, appleNotifications } from "./apple-notifications.ts";
import { analysisGate, clientAddress, rateLimiter } from "./ratelimit.ts";

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A refusal, encoded once. `scope` rides along for `cap-exceeded` so the app can word it right. */
function refusal(r: { kind: string; scope?: string }): Response {
  const status = REFUSAL_STATUS[r.kind as keyof typeof REFUSAL_STATUS] ?? 500;
  return json({ error: r.kind, ...(r.scope ? { scope: r.scope } : {}) }, status);
}

/** Narrow a client-supplied locale to a supported language. One copy, in `@eait/shared`. */
const toLang = narrowLang;

/**
 * The part of Bun's server this file needs: the socket peer, for a request that arrived without an
 * `X-Forwarded-For`. Declared structurally rather than imported so the router stays constructible
 * in a test with no server at all.
 */
export interface PeerSource {
  requestIP(req: Request): { address: string } | null;
}

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

/** What a test replaces. Everything else this router needs, it builds from `deps.config`. */
export interface RouterOptions {
  /** How an AI assistant's metadata document is read (#1180). A test names its own. */
  mcpClients?: McpClients;

  /**
   * The web onboarding's sign-in providers. See `auth/web-oauth.ts`; a test replaces them so
   * `/start` can be driven end to end without Apple or Google being reachable.
   */
  webProviders?: Partial<Record<WebProvider, WebSignInProvider>>;
  /**
   * How often a streamed route writes a blank line while the model is silent. A test shortens it;
   * nothing else sets it. See `STREAM_KEEPALIVE_MS`.
   */
  streamKeepaliveMs?: number;
  /**
   * While it answers true the process is shutting down: `/health` goes 503 so the proxy stops
   * sending traffic here while in-flight work drains. Unset means never draining.
   */
  draining?: () => boolean;
}

/**
 * THE MODEL IS SILENT FOR TENS OF SECONDS, AND AN IDLE CONNECTION IS ONE SOMETHING WILL CALL DEAD.
 * A photo analysis can reason for 10–40 s with nothing on the wire, and a routed text
 * turn with the coach behind it can be as quiet. iOS gives up on a request idle for 60 s. Measured
 * 2026-09-05: the phone reported "the analysis didn't come back" at 12 s while the server, whose
 * `line()` swallows a gone reader, went on to log the meal — a charged turn the user was told
 * failed. A blank line every few seconds is nothing to the client (`splitLines` drops empty lines)
 * and keeps every hop between here and the phone from calling the stream dead.
 *
 * BUN'S OWN IDLE CUT IS NOT WHAT THIS RESTS ON. On Bun 1.4.0 its 10 s cut took a bodiless GET (at
 * 12 s) and left a POST whose body had been read alone (delivered at 20 s; measured 2026-09-10,
 * #508). That is one version's behaviour, not a promise, so both billed routes stream anyway: for
 * the phone's 60 s, and for the Bun upgrade that changes it.
 */
export const STREAM_KEEPALIVE_MS = 5_000;

const CONNECTION_PATH = /^\/v1\/connections\/([^/]+)$/;
const CARD_PATH = /^\/v1\/meals\/([^/]+)\/card$/;
const REANALYZE_PATH = /^\/v1\/meals\/([^/]+)\/reanalyze$/;
const REDATE_PATH = /^\/v1\/meals\/([^/]+)\/redate$/;
const FOCUS_PATH = /^\/v1\/meals\/([^/]+)\/focus$/;
const SAVED_LOG_PATH = /^\/v1\/saved-meals\/([^/]+)\/log$/;
const SAVED_PATH = /^\/v1\/saved-meals\/([^/]+)$/;
/** `POST /v1/meals/:id/photos` — one segment shorter than the GET that reads one by position. */
const ATTACH_PATH = /^\/v1\/meals\/([^/]+)\/photos$/;
/** `DELETE` / `PATCH /v1/messages/:id` (#608). `/v1/messages/lines` is a POST and never reaches this. */
const MESSAGE_PATH = /^\/v1\/messages\/([^/]+)$/;
/** `GET` / `DELETE /v1/meals/photo/queue/:id` (ieat-app#1318). */
/** What `listJobs` hands out as `cursor`: an ISO instant, a bar, the job id. */
const JOBS_CURSOR = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z\|.+$/s;
const PHOTO_JOB_PATH = /^\/v1\/meals\/photo\/queue\/([^/]+)$/;

/** A client-minted `state` or hashed `nonce` for the Android Apple flow. */
const OAUTH_TOKEN = /^[A-Za-z0-9_-]{16,128}$/;

// A client-supplied meal id. The store drops anything that is not one — which would answer
// "deleted" for a typo — so the boundary refuses it instead (meal-dates, #1543).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Apple's form POST is a few hundred bytes plus an id_token; the same ceiling `/start` gives its own. */
const APPLE_RETURN_MAX_BYTES = 8 * 1024;
/**
 * The token that marks a return bound for the verified App Link rather than a custom scheme
 * (ieat-app#2434). It rides where the scheme did in `<token>.<state>` and cannot collide with one:
 * `https://apple-return` would be a URL to a host that does not exist, so no real scheme is named
 * `https`, and a deployment that allowed one loses nothing it could have used.
 */
const APP_LINK = "https";

/**
 * `<token>.<state>` off Apple's return, both halves re-validated — the poster is anybody. `allowed`
 * is the configured scheme set plus {@link APP_LINK} while this host certifies one; a token outside
 * it is never turned into a redirect target.
 */
function appleReturnState(raw: string | null, allowed: ReadonlySet<string>): { scheme: string; state: string } | null {
  const dot = raw?.indexOf(".") ?? -1;
  if (raw == null || dot < 0) return null;
  const scheme = raw.slice(0, dot);
  const state = raw.slice(dot + 1);
  return allowed.has(scheme) && OAUTH_TOKEN.test(state) ? { scheme, state } : null;
}

export function createRouter(
  deps: EngineDeps,
  store: Store,
  verifier: Verifier,
  options: RouterOptions = {},
) {
  const handleRevenueCat = createRevenueCatWebhook();
  const providers = options.webProviders ?? webProviders(deps.config);
  /** Whether a browser can sign in on this host at all: a provider, or a code by email. */
  const canSignIn = Object.keys(providers).length > 0 || emailSignInEnabled(deps.config);
  /** An unbilled allowance counted per account, for what arrives from an assistant's shared addresses (#1180). */
  const perAccount = (bucket: string, id: string): number | null => deps.config.linesRateLimitPerHour <= 0 ? null
    : limiter.check(`${bucket}:${id}`, { limit: deps.config.linesRateLimitPerHour, windowMs: HOUR });
  const clients = options.mcpClients ?? mcpClients(deps.config);
  // The Android Apple return's two hops (ieat-app#2434): the allowlisted schemes, and the App Link
  // marker while this host certifies one — package AND fingerprints, because assetlinks.json needs
  // both to say anything.
  const appLinkReady = deps.config.androidPackage !== "" && deps.config.androidCertFingerprints.length > 0;
  const returnSchemes = new Set(deps.config.androidAppSchemes);
  if (appLinkReady) returnSchemes.add(APP_LINK);
  const bearer = (req: Request): string | null => {
    const header = req.headers.get("authorization");
    return header?.startsWith("Bearer ") ? header.slice(7) : null;
  };

  // ── Per-address limits ──────────────────────────────────────────────────────────────────────
  //
  // One limiter per router, so a test gets a clean one and the process gets exactly one.
  //
  // These are NOT the spend caps. `engine/caps.ts` bounds what one ACCOUNT may spend, and it was
  // correct while being trivially bypassable: `POST /v1/auth/device` mints an account for
  // anybody, so resetting a per-user allowance costs one HTTP call and the minting IS the attack —
  // it spends the instance's money one fresh account at a time. A per-address limit on the billed
  // routes is what makes the per-account one mean something, and what bounds the instance's spend.
  const limiter = rateLimiter();

  /** Zero means the limit is off — an escape hatch that has to be explicit rather than implied. */
  const limit = (
    req: Request,
    peer: PeerSource | undefined,
    bucket: string,
    perWindow: number,
    windowMs: number,
  ): number | null => {
    if (perWindow <= 0) return null;
    const address = clientAddress(req, peer?.requestIP(req)?.address);
    // The bucket is part of the key, so an hour of sign-ins and a day of analyses are counted
    // separately for the same address rather than sharing one allowance.
    return limiter.check(`${bucket}:${address}`, { limit: perWindow, windowMs });
  };

  /** The photo routes' upload guards, before and after the body is buffered. A Response is a refusal. */
  const readPhotoForm = async (req: Request) => {
    // Checked BEFORE parsing. `req.formData()` buffers the whole body into memory, so a size
    // check after it has run protects nothing — the allocation it was meant to prevent has
    // already happened. `maxRequestBodySize` on the server is the real backstop (a client can
    // lie about Content-Length); this is the early, cheap, honest-client rejection.
    //
    // ABSENT IS REFUSED, NOT READ AS ZERO. `Number(null)` is 0, so a `Transfer-Encoding:
    // chunked` body with no length passed this guard and went straight into `formData()` —
    // exactly the buffering above (#208). The same call `web/start.ts` already makes on the
    // Apple callback, and 411 rather than 413 because the size is unknown rather than known
    // to be too big: a 413 in a log would read as a user's photo being oversized.
    const length = req.headers.get("content-length");
    const declared = length === null ? NaN : Number(length);
    if (!Number.isFinite(declared)) return json({ error: "length required" }, 411);
    if (declared > deps.config.maxUploadBytes) return json({ error: "too large" }, 413);

    const form = await req.formData();
    // flatMap rather than a filter predicate: it narrows the element type without asserting
    // one, so a string-valued "photo" field is simply dropped as the malformed input it is.
    const files = form.getAll("photo").flatMap((f) => (typeof f === "string" ? [] : [f]));
    if (files.length === 0) return json({ error: "no photo" }, 400);
    if (files.length > deps.config.maxPhotosPerMeal) return json({ error: "too many photos" }, 400);
    const uploadBytes = files.reduce((n, f) => n + f.size, 0);
    if (uploadBytes > deps.config.maxUploadBytes) return json({ error: "too large" }, 413);
    console.log(`[eait] photo upload: ${files.length} file(s), ${uploadBytes} B`);
    return { form, files };
  };

  const tooManyRequests = (retryAfter: number, body: Record<string, unknown>): Response =>
    new Response(JSON.stringify(body), {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": String(retryAfter) },
    });

  /**
   * A billed turn's two client fields (#708): its id, which makes a re-sent request a replay of the
   * first, and when it happened. An over-long id is dropped rather than refused — the turn goes
   * through, only without the replay guarantee — and a capture time is the engine's to judge.
   */
  const turnKey = (req: Request): string | undefined => {
    const key = req.headers.get(IDEMPOTENCY_KEY);
    return key !== null && key !== "" && key.length <= MAX_CLIENT_ID ? key : undefined;
  };
  const turnFields = (clientId: unknown, capturedAt: unknown): { clientId?: string; capturedAt?: string } => ({
    ...(typeof clientId === "string" && clientId !== "" && clientId.length <= MAX_CLIENT_ID ? { clientId } : {}),
    ...(typeof capturedAt === "string" ? { capturedAt } : {}),
  });

  /** `label=1|true` on the photo form: the capture is a nutrition-facts label; `0|false`: read it as a plate, never as a label (ieat-app#2087). */
  const labelFields = (v: unknown): { label?: boolean } =>
    v === "1" || v === "true" ? { label: true } : v === "0" || v === "false" ? { label: false } : {};

  /**
   * `compression` on a photo form (ieat-app#3421): the quality the client encoded the bytes at,
   * the same `Limits.photoCompression` the server sent it. A number inside the range is recorded
   * on the meal; anything else — absent, not a number, out of range — is recorded as NONE rather
   * than refused, because the photo is still a photo and the field is a measurement of it.
   */
  // A client that resized past the model's range keeps its own copy (#4309): neither coefficient describes
  // what the model read, so neither is recorded and the engine's model copy is the only record.
  const compressionField = (v: unknown, edge: unknown): { compression?: number } => {
    if (Number(edge) > PHOTO_MAX_EDGE_MAX) return {};
    const n = typeof v === "string" ? Number(v) : NaN;
    return Number.isFinite(n) && n >= PHOTO_COMPRESSION_MIN && n <= PHOTO_COMPRESSION_MAX ? { compression: n } : {};
  };
  /** `maxEdge` on a photo form (ieat-app#3421): the longest edge in px the client resized to; recorded or NONE, like `compression`. */
  const maxEdgeField = (v: unknown): { maxEdge?: number } => {
    const n = typeof v === "string" ? Number(v) : NaN;
    return Number.isFinite(n) && n >= PHOTO_MAX_EDGE_MIN && n <= PHOTO_MAX_EDGE_MAX ? { maxEdge: n } : {};
  };

  const wantsStream = (req: Request): boolean => (req.headers.get("accept") ?? "").includes(NDJSON);

  /**
   * A billed turn as a STREAM: `200` at once, a blank line every `STREAM_KEEPALIVE_MS` while the
   * model is silent, and the result as the LAST line — refusals included, because the status went
   * out with the first byte. `run` may write lines of its own before it returns (the photo route's
   * items); the text route writes none (#508). ONE of these for both routes, because the
   * idle connection it exists for is the same for both.
   */
  const stream = (req: Request, pathname: string, run: (line: (e: unknown) => void) => Promise<unknown>): Response => {
    const encoder = new TextEncoder();
    const keepaliveMs = options.streamKeepaliveMs ?? STREAM_KEEPALIVE_MS;
    const body = new ReadableStream<Uint8Array>({
      async start(ctrl) {
        // THE READER CAN BE GONE BEFORE THE TURN IS — the phone timed out or lost the network —
        // and Bun then throws on every enqueue. A throw here would surface inside the analyzer's
        // delta loop and abandon a call already charged, so a line nobody can read is dropped and
        // the turn finishes regardless: leaving the screen mid-stream still logs the meal, as it
        // did before the routes streamed.
        const line = (e: unknown) => {
          try { ctrl.enqueue(encoder.encode(JSON.stringify(e) + "\n")); } catch { /* reader gone */ }
        };
        const blank = () => {
          try { ctrl.enqueue(encoder.encode("\n")); } catch { /* reader gone */ }
        };
        // AT ONCE: a proxy holds the headers until the first byte (Caddy does), and those headers are
        // the client's word that the server has the turn. Every client's splitter skips a blank line.
        blank();
        const keepalive = setInterval(blank, keepaliveMs);
        try {
          line(await run(line));
        } catch (e) {
          // The JSON path's 500, in-band: logged, never worded to the client. Never
          // `analysis-failed` either: the throw can come after the meal was inserted (#514).
          console.error(`[eait] api ${req.method} ${pathname} failed mid-stream: ${(e as Error)?.message ?? e}`);
          line({ kind: OUTCOME_UNKNOWN });
        } finally {
          clearInterval(keepalive);
          try { ctrl.close(); } catch { /* the reader's cancel closed it first */ }
        }
      },
    });
    return new Response(body, { status: 200, headers: { "content-type": NDJSON, "cache-control": "no-store" } });
  };

  /**
   * This server's public origin, for links that must not take a caller's word for their host.
   *
   * `publicApiUrl` when it is set, because a link built from a request header is a link whose
   * hostname a client can influence. Falling back to the request
   * is what keeps development, where nobody sets it, from needing a second variable: Caddy forwards
   * the original Host, and `X-Forwarded-Proto` is how the https gets back on a request that reached
   * this process over plain HTTP on the internal network.
   */
  const publicOrigin = (req: Request): string => {
    if (deps.config.publicApiUrl) return deps.config.publicApiUrl;
    const here = new URL(req.url);
    const proto = req.headers.get("x-forwarded-proto") ?? here.protocol.replace(":", "");
    return `${proto}://${here.host}`;
  };

  /**
   * The CONFIGURED web origins this surface answers on, keyed by host and built ONCE: the primary
   * (`EAIT__BACKEND__PUBLIC_WEB_URL`) plus its aliases
   * (`EAIT__BACKEND__PUBLIC_WEB_ALIASES`, #995 — a second domain pointing at the same deployment,
   * served in place rather than bounced to the canonical name). A configured value that does not
   * parse is a boot error here, not a 500 a request at a time. Configuration, never the header:
   * a host nobody listed maps to nothing.
   */
  const webOrigins = new Map<string, string>(
    [deps.config.publicWebUrl, ...deps.config.publicWebAliases]
      .filter((origin) => origin !== "")
      .map((origin) => [new URL(origin).host, origin] as const),
  );
  const webOriginFor = (host: string): string | undefined => webOrigins.get(host);

  /**
   * The origin a PERSON is on, which is not the same question (#406).
   *
   * `publicOrigin` above answers "where is this API".
   * This answers "where is the browser", and it is what an OAuth `redirect_uri` is built from —
   * because that is where the provider sends the person back to. The two were one value until
   * `app.eait.fit` existed, and flipping that one value would have moved the confirmation links
   * with the sign-in. On a listed alias it is the ALIAS (#995): the provider returns the person
   * to the host they left from, and the consent check accepts what that host's page posts.
   *
   * Falls back to the API's origin, so a host that never sets `EAIT__BACKEND__PUBLIC_WEB_URL`
   * behaves exactly as it did before the split.
   */
  const webOrigin = (req: Request): string =>
    webOriginFor(new URL(req.url).host) ?? (deps.config.publicWebUrl || publicOrigin(req));

  /** The one origin the MCP server is named by, whichever host or alias a request arrived on (#1180). */
  const mcpIssuer = (req: Request): string => deps.config.publicWebUrl || publicOrigin(req);

  /** The ONLY path from a request to a userId. */
  async function resolveUserId(req: Request): Promise<string | null> {
    const token = bearer(req);
    return token === null ? null : store.userIdForToken(token);
  }

  return async function handle(req: Request, peer?: PeerSource): Promise<Response> {
    const url = new URL(req.url);

    // ── `/api` COMES OFF HERE, NOT AT THE EDGE (#393) ─────────────────────────────────────────
    //
    // The web app calls `/api/v1/...` because that is what its own origin serves. A Caddy
    // `handle_path` strips the prefix in production — and DEVELOPMENT HAS NO CADDY: `./dev up`
    // runs this process directly, so every call the bundle made answered 404. Driving real Chrome
    // is what found it; the container proved the deployed shape and nothing proved the shape
    // everybody actually runs.
    //
    // ONE ROUTE TABLE. This is a rename of the incoming path before dispatch, not a second set of
    // routes: `/api/v1/profile` and `/v1/profile` reach the same handler, and
    // `shared/contract.ts` stays the only place an endpoint is named. Caddy still strips it at
    // the edge, which is now belt and braces rather than the only mechanism.
    //
    // THE MACHINE PATHS ARE NOT REACHABLE THIS WAY. RevenueCat and Apple post to the API's own
    // name on their own credentials; a webhook answering under two spellings is a webhook nobody
    // can name from the path alone, which is the whole point of the split.
    const prefixed = url.pathname.startsWith("/api/");
    const pathname = prefixed ? url.pathname.slice("/api".length) : url.pathname;
    if (prefixed && (pathname === REVENUECAT_WEBHOOK_PATH || pathname === APPLE_NOTIFICATIONS_PATH || pathname === GITHUB_SPONSORS_PATH || isMcpPath(pathname))) {
      return json({ error: "not found" }, 404);
    }

    // Unauthenticated, deliberately: a liveness probe that requires a session cannot tell a dead
    // process from an expired token.
    //
    // `demo` IS FOR THE SCREENSHOT WALK, and it is the only thing outside this process that can
    // tell the two analyzers apart before a frame is taken. The canned one writes "Demo analyzer —
    // these numbers are canned" INTO the meal card, so a store screenshot shot against it carries
    // that sentence in the picture, where no test and no claims gate can read it — which is #66,
    // and which sat on the App Store listing for a fortnight. `scripts/screenshots.sh` reads this
    // and refuses to take the analyzer frames when it is true. A boolean rather than the provider
    // name: which vendor answers is nobody's business on an unauthenticated probe, and canned-or-
    // not is the whole of what a caller can act on.
    //
    // READ OFF THE PORTS, NOT OFF THE CONFIG. `config.llmProvider` is written by `demoConfig()` and
    // by `EAIT__BACKEND__LLM_PROVIDER`, and read by nothing: `index.ts` chooses the ports from
    // `process.argv` alone. Setting that variable would have made this answer `demo:true` while the
    // real, billed analyzer served every request — and the walk would then refuse frames it could
    // have taken honestly. `llm.canned` is set by `demoPorts()` and cannot disagree with itself.
    // A draining process answers 503 with the same body: the proxy reads the status, everything
    // else reads the shape — and `demo` must still be honest for the screenshot walk either way.
    if (pathname === ROUTES.health) return json(
      { ok: true, demo: deps.llm.canned === true } satisfies LivenessResponse,
      options.draining?.() === true ? 503 : 200,
    );

    // A screen template's image (ieat-app#3167). Unauthenticated: content-addressed and global — the
    // sha256 is the whole name, nothing in it is anybody's — so the app's image cache fetches it
    // like any static file, and it never changes.
    const assetMatch = /^\/v1\/onboarding\/assets\/([0-9a-f]{64})$/.exec(pathname);
    if (req.method === "GET" && pathname.startsWith("/v1/onboarding/assets/")) {
      const asset = assetMatch ? await templateAsset(deps, assetMatch[1]!) : null;
      if (!asset) return json({ error: "not-found" }, 404);
      return new Response(asset.bytes, {
        headers: { "content-type": asset.mime, "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff" },
      });
    }

    // The mark every head links (calodex#1255). Unauthenticated like the assets above: a tab bar
    // and Add to Home Screen fetch it with no session — and a 401 here is exactly what the heads'
    // old `data:,` icon existed to suppress.
    if (req.method === "GET" && (pathname === "/icon.svg" || pathname === "/apple-touch-icon.png" || pathname === "/favicon.ico")) {
      const icon = await iconAsset(pathname);
      if (icon) return new Response(icon.body, {
        headers: { "content-type": icon.mime, "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff" },
      });
    }

    // Android's domain-verification document (ieat-app#2434), served by the backend rather than at
    // the edge so a self-hosted install answers it too. Unauthenticated: the OS fetches it during
    // install and on every verification pass. The fingerprints are not a secret — a signing
    // certificate's SHA-256 is printed on every artifact it signs. Unconfigured is a 404, not an
    // empty array: the file is also the app's probe for "this host returns through an App Link".
    if (pathname === ROUTES.assetlinks) {
      if (!appLinkReady) return json({ error: "not found" }, 404);
      return Response.json([{
        relation: ["delegate_permission/common.handle_all_urls"],
        target: {
          namespace: "android_app",
          package_name: deps.config.androidPackage,
          sha256_cert_fingerprints: deps.config.androidCertFingerprints,
        },
      }]);
    }

    try {
      // The admin, on a ROLE the account carries (#391b).
      //
      // THIS USED TO BE HANDLED BEFORE `resolveUserId`, DELIBERATELY, so that a user's bearer could
      // never be an admin credential. The inversion is the whole of #391b: there is one authority
      // now, and what separates an admin from everybody else is `users.role`. The identity is
      // resolved by the SAME function every other route uses — there is no second path from a
      // request to a userId in this process, and adding one is how the two would drift apart.
      //
      // `adminRoutes` answers 404 to an ordinary account and to an instance where nobody holds the
      // role at all, so this line hands it the identity and decides nothing itself.
      if (pathname === "/admin" || pathname.startsWith("/admin/")) {
        return await adminRoutes(req, url, deps, await resolveUserId(req));
      }

      // THE BROWSER SURFACE HAS A HOST OF ITS OWN, AND THIS NAME KEEPS ANSWERING ANYWAY (#392).
      //
      // 301, permanently, rather than removing the route — because `PAIR_ADDRESS` in the app's
      // Settings screen is built from the compiled-in API URL and printed to the user as the
      // address to type ("open api.eait.fit/start and type a pairing code"). Every build already on
      // a phone says that, and a binary cannot be told otherwise; `shared/contract.ts` states
      // the rule this obeys — shipped apps outlive the server. So this name answers /start forever,
      // with a redirect, and the app's own copy stops being a lie the day it is wrong.
      //
      // GET AND HEAD ONLY. A 301 turns a POST into a GET in every browser, and Apple returns from
      // Sign in with Apple by POSTing its form to the Return URL registered with Apple. Moving that
      // would drop the body and lose the sign-in — so whichever host a provider was told about
      // keeps handling its own callback, and only navigations move.
      //
      // Inert until `EAIT__BACKEND__PUBLIC_WEB_URL` names a different host, which is every
      // deployment that has not moved its browser surface. A LISTED ALIAS is served, not moved
      // (#995): `webOriginFor` names every host this surface is configured to answer on.
      if ((req.method === "GET" || req.method === "HEAD") && isStartPath(pathname)) {
        const web = deps.config.publicWebUrl;
        if (web && !webOriginFor(url.host)) {
          return Response.redirect(`${web}${pathname}${url.search}`, 301);
        }
      }

      // A friend's invite link (#899): no account, no cookie, before any user is resolved.
      if (isInvitePath(pathname)) {
        return await inviteRoute(req, url, deps, canSignIn,
          // Unbilled, so the allowance the other unbilled writes take, in its own bucket.
          () => limit(req, peer, "invite", deps.config.linesRateLimitPerHour, HOUR) === null);
      }

      // The MCP server, on credentials of its own and before any user is resolved: an app session
      // is not a token there, and its token is not a session here (#1180).
      if (isMcpPath(pathname)) {
        return await mcpRoutes(req, pathname, {
          deps, issuer: mcpIssuer(req), hasSignIn: canSignIn,
          limitCalls: (id) => perAccount("mcp", id),
          limitBilled: (id) => deps.config.analysisRateLimitPerDay <= 0
            || limiter.check(`mcp-analysis:${id}`, { limit: deps.config.analysisRateLimitPerDay, windowMs: DAY }) === null,
        });
      }

      // Onboarding in a browser, on ITS OWN session cookie and before any user is resolved.
      //
      // The cookie is read inside that module and nowhere else, which is the point: `resolveUserId`
      // below stays bearer-only, because an API that accepts a cookie is an API another origin can
      // post to on a signed-in browser. Off entirely unless at least one web provider is
      // configured — Apple, Google, or both.
      if (isStartPath(pathname)) {
        return await startRoutes(req, url, {
          deps, store, verifier, providers, origin: webOrigin(req),
          mcp: { issuer: mcpIssuer(req), clients, limit: (id) => perAccount("connect", id) },
          // The socket peer, for the AppsFlyer visit's address when no proxy named one (ieat-app#3621).
          peerAddress: peer?.requestIP(req)?.address ?? null,
          // WHETHER THERE IS A DIARY TO SEND ANYBODY TO, and this process no longer holds the
          // answer in its own filesystem. Until #423 it did: the shell and the bundle were served
          // from here, so "is there a web app" was "is there a file". The web application is its
          // own container on its own port now, and the honest signal left is the one variable that
          // already means "a browser origin exists" — `roles/eait_app` asserts that
          // `eait_public_web_url` and `eait_app_domain` move together, and that hostname is where
          // the web container is. One value rather than two that must agree.
          hasWebApp: deps.config.publicWebUrl !== "",
          // The SAME per-address allowance the sign-in routes below take, handed in rather than
          // taken here: that module spends it on the OAuth callback and — under S8 — on the sessionless first answer that mints the session account.
          limitAuth: () => limit(req, peer, "auth", deps.config.authRateLimitPerHour, HOUR),
          // A referral or promo code is guessed against the whole table, but not by signing in:
          // the same allowance shape as `/v1/referral/redeem`, in the API route's own bucket, so
          // a shared address's sign-ins cannot cost a friend their credit.
          limitReferral: () => limit(req, peer, "referral", deps.config.authRateLimitPerHour, HOUR),
          // And the BILLED allowance, for the chat turns that surface takes — the one gate every
          // road asks, so a paid account is exempt here exactly as on the routes below. The page's
          // request carries no zone, so the account's own is read the way `forAccount` reads it —
          // the stored one — for the counter's day.
          limitAnalysis: async (userId, typed) =>
            analysisGate(await forAccount(deps, userId), limiter, req, peer?.requestIP(req)?.address, userId, typed),
        });
      }

      // The purchase webhook, on ITS OWN credential and before any user is resolved.
      //
      // Same authority argument as the admin above: RevenueCat is a third party reporting what the
      // App Store told it, not a signed-in user, and the two must not be confusable. Unset token =
      // the path answers 404 and no account can ever become paid.
      // GitHub's own signature is the credential (calodex_app#4521).
      if (pathname === GITHUB_SPONSORS_PATH) return await handleGithubSponsors(req, deps);

      if (pathname === REVENUECAT_WEBHOOK_PATH) {
        return await handleRevenueCat(req, deps);
      }

      // Apple's server-to-server notifications, on the SIGNATURE as their credential and before
      // any user is resolved.
      //
      // Same authority argument again: Apple is reporting that a person withdrew consent, not
      // asking as one of our users, and a bearer token buys nothing here. Off entirely unless
      // `EAIT__BACKEND__APPLE_AUDIENCES` is set — with no audience there is nothing to verify a
      // token against, and verifying without one would accept any Apple developer's notifications.
      if (pathname === APPLE_NOTIFICATIONS_PATH) {
        return await appleNotifications(req, deps, verifier);
      }

      // ── Sign in with Apple on Android (ieat-app#2428) ─────────────────────────────────────
      //
      // Android has no native Apple sheet, so the app runs Apple's WEB flow on the Services ID
      // `/start` already uses. Apple wants an https return URL and — because we ask for `email` —
      // `form_post`, which no app can receive; these two routes are only that hop. NOTHING IS
      // VERIFIED OR MINTED HERE: the app posts the id_token to `ROUTES.authApple` with its raw
      // nonce, and `verify` checks signature, `aud` and nonce there as it does for every token.
      //
      // The return token rides in `state` and is re-validated on the way back, because the return
      // route takes a cross-site POST from anybody: a token read off that form unchecked would
      // hand an id_token to whatever URL the poster named. The set it is checked against is
      // CONFIGURED, not a pattern — a prefix once admitted every `eait*` name, and a custom scheme
      // is claimable by any installed app (ieat-app#2434). Origin is the API's (`publicOrigin`),
      // not the browser's — these are /v1 routes, and the return URL registered with Apple names
      // this host.
      if (pathname === ROUTES.authAppleAndroid || pathname === ROUTES.authAppleAndroidReturn
        || pathname === ROUTES.authAppleAndroidApp) {
        const apple = providers.apple;
        if (!apple) return json({ error: "not found" }, 404);
        if (req.method === "GET" && pathname === ROUTES.authAppleAndroid) {
          const scheme = url.searchParams.get("scheme") ?? "";
          const state = url.searchParams.get("state") ?? "";
          const nonce = url.searchParams.get("nonce") ?? "";
          // The hop is the SERVER'S choice, never the caller's: while this host certifies an App
          // Link the return uses it unconditionally, because honouring an opt-in would let a
          // kickoff that simply omits the flag name a custom scheme — the interception this whole
          // change exists to close. The allowlisted scheme is validated either way: it is the
          // fallback a host without App Links still takes, and a kickoff naming none of this
          // host's builds was never honest.
          if (!deps.config.androidAppSchemes.includes(scheme) || !OAUTH_TOKEN.test(state)
            || !OAUTH_TOKEN.test(nonce)) {
            return json({ error: "bad request" }, 400);
          }
          const token = appLinkReady ? APP_LINK : scheme;
          const to = new URL(apple.authorizeEndpoint, publicOrigin(req));
          to.search = new URLSearchParams({
            client_id: apple.clientId,
            redirect_uri: `${publicOrigin(req)}${ROUTES.authAppleAndroidReturn}`,
            // The id_token comes back in the form itself; the code is never exchanged.
            response_type: "code id_token",
            response_mode: "form_post",
            scope: "openid email",
            state: `${token}.${state}`,
            nonce,
          }).toString();
          return new Response(null, { status: 303, headers: { location: to.toString() } });
        }
        if (req.method === "GET" && pathname === ROUTES.authAppleAndroidApp) {
          // The App Link's landing, reached only when Android did NOT deliver it into the app —
          // the link unverified, or no install. NEVER a redirect into a custom scheme: that is
          // exactly the case where a foreign app claiming `eait` is the only receiver. What a
          // person gets instead is this page and a link THEY tap — a user gesture is what hands a
          // verified App Link to the app — plus the way to install when nothing answers. The page
          // is a real one: the kit, the languages, the CSP `html()` gives every page of this
          // origin's, because anything a user reads is user-facing however short the path to it.
          if (!appLinkReady) return json({ error: "not found" }, 404);
          const state = url.searchParams.get("state") ?? "";
          if (!OAUTH_TOKEN.test(state)) return json({ error: "not found" }, 404);
          const idToken = url.searchParams.get("id_token");
          const back = new URLSearchParams(idToken
            ? { state, id_token: idToken }
            : { state, error: url.searchParams.get("error") ?? "no-token" });
          const href = `${publicOrigin(req)}${ROUTES.authAppleAndroidApp}?${back.toString()}`;
          return html(appLinkLanding(href, acceptLang(req.headers.get("accept-language"))));
        }
        if (req.method === "POST" && pathname === ROUTES.authAppleAndroidReturn) {
          // Size and type checked BEFORE `formData()` buffers the body, as `/start`'s Apple bridge
          // does: an unauthenticated cross-site POST must stay cheap to refuse.
          const declared = Number(req.headers.get("content-length") ?? NaN);
          if (!Number.isFinite(declared) || declared > APPLE_RETURN_MAX_BYTES
              || !(req.headers.get("content-type") ?? "").startsWith("application/x-www-form-urlencoded")) {
            return json({ error: "bad request" }, 400);
          }
          const form = await req.formData().catch(() => null);
          const field = (k: string): string | null => {
            const v = form?.get(k);
            return typeof v === "string" && v !== "" ? v : null;
          };
          const parsed = appleReturnState(field("state"), returnSchemes);
          if (!parsed) return json({ error: "bad request" }, 400);
          const idToken = field("id_token");
          const back = new URLSearchParams(idToken
            ? { state: parsed.state, id_token: idToken }
            : { state: parsed.state, error: field("error") ?? "no-token" });
          // The App Link names THIS host, never the poster's: `https` in the token means the
          // verified link on our own origin, so the redirect still cannot be aimed at a third
          // party. `location` holds the id_token; the edge keeps it out of the access log.
          const target = parsed.scheme === APP_LINK
            ? `${publicOrigin(req)}${ROUTES.authAppleAndroidApp}?${back.toString()}`
            : `${parsed.scheme}://apple-return?${back.toString()}`;
          return new Response(null, {
            status: 303,
            headers: { location: target },
          });
        }
        return json({ error: "not found" }, 404);
      }

      // ── The routes that mint a session ────────────────────────────────────────────────────
      //
      // All three are unauthenticated by necessity — this is where a token comes from — and all
      // three are therefore rate-limited by address before anything else happens. Device auth is
      // the one that matters: it creates an ACCOUNT, so without a limit here the per-user analysis
      // allowance is worth exactly one extra HTTP call to reset, and the users table grows as fast
      // as somebody cares to loop.
      if (req.method === "POST"
        && (pathname === ROUTES.authDevice || pathname === ROUTES.authApple
          || pathname === ROUTES.authGoogle || pathname === ROUTES.authEmailCode
          || pathname === ROUTES.authEmailVerify)) {
        const wait = limit(req, peer, "auth", deps.config.authRateLimitPerHour, HOUR);
        if (wait !== null) {
          // A distinct error from `cap-exceeded`: nothing has been spent, and the app words the two
          // differently — one is "your day is used up", this one is "slow down".
          return tooManyRequests(wait, { error: RATE_LIMITED });
        }
      }

      if (req.method === "POST" && pathname === ROUTES.authDevice) {
        const body = await req.json() as AuthDeviceRequest;
        // Length is a real check, not decoration: a short device id is guessable, and guessing one
        // is impersonating its owner.
        if (typeof body.deviceId !== "string" || body.deviceId.length < 32) {
          return json({ error: "deviceId must be at least 32 characters" }, 400);
        }
        const { userId, created } = await store.upsertDeviceUser(body.deviceId, toLang(body.locale));
        const token = await store.issueToken(userId);
        return json({ token, userId, created } satisfies AuthDeviceResponse);
      }

      // Sign in with Apple / Google.
      //
      // OPTIONALLY authenticated, and that is the whole feature: a bearer token here means "link
      // this identity to the account I am already using" rather than "create a new one", which is
      // what lets someone onboard anonymously and keep the answers they gave.
      if (req.method === "POST" && (pathname === ROUTES.authApple || pathname === ROUTES.authGoogle)) {
        const provider = pathname === ROUTES.authApple ? "apple" : "google";
        const body = await req.json() as AuthProviderRequest;
        if (typeof body.idToken !== "string" || !body.idToken) {
          return json({ error: "idToken required" }, 400);
        }
        // The consent is required (S8) — refused here, before `verify` spends a JWKS fetch, and
        // 400 rather than an AuthError 401 so a client can tell "consent missing" from "bad token".
        if (body.terms !== true) {
          return json({ error: "terms-required" }, 400);
        }
        const current = await resolveUserId(req);
        try {
          const result = await signInWithProvider(
            deps, verifier, provider, body.idToken,
            typeof body.nonce === "string" ? body.nonce : undefined,
            current,
            // The same field `POST /v1/auth/device` takes, for the same reason and with the same
            // narrowing. A client that mints its device account first never reaches the branch
            // this feeds — `current` is set, so the identity is LINKED to an account that already
            // has a language — but one that signs in on a fresh install does, and an omitted
            // locale is `en` rather than a refusal.
            toLang(body.locale),
            { terms: true, marketing: body.marketing === true },
          );
          return json(result satisfies AuthProviderResponse);
        } catch (e) {
          if (e instanceof AuthError) {
            // The reason is logged, never returned — it can quote the token.
            console.error(`[eait] ${provider} sign-in rejected: ${e.reason}`);
            return json({ error: "sign-in-failed" }, 401);
          }
          throw e;
        }
      }

      // Sign in with email (#569), the send half. 204 ALWAYS — the same answer whether the address
      // has an account, the mail went out, or nothing did — so the route is not an oracle for
      // which addresses are accounts. The send caps answer 429 instead: they refuse by time, not
      // by identity.
      if (req.method === "POST" && pathname === ROUTES.authEmailCode) {
        if (!emailSignInEnabled(deps.config)) return json({ error: "not found" }, 404);
        const body = await req.json() as AuthEmailCodeRequest;
        const email = typeof body.email === "string" ? normalizeEmail(body.email) : "";
        if (!EMAIL_ADDRESS.test(email)) return json({ error: "email invalid" }, 400);
        const wait = await sendEmailCode(deps, email, toLang(body.locale));
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        return new Response(null, { status: 204 });
      }

      // And the spend half. OPTIONALLY authenticated for the same reason the OAuth routes are:
      // a bearer means "link this identity to the account I am already using".
      if (req.method === "POST" && pathname === ROUTES.authEmailVerify) {
        if (!emailSignInEnabled(deps.config)) return json({ error: "not found" }, 404);
        const body = await req.json() as AuthEmailVerifyRequest;
        const email = typeof body.email === "string" ? normalizeEmail(body.email) : "";
        if (!EMAIL_ADDRESS.test(email)) return json({ error: "email invalid" }, 400);
        if (typeof body.code !== "string" || body.code.trim() === "") {
          return json({ error: "code required" }, 400);
        }
        // The terms box is required — refused before the code is spent, so a missing tick cannot
        // consume the code a person is still typing.
        if (body.terms !== true) return json({ error: "terms-required" }, 400);
        const current = await resolveUserId(req);
        const result = await verifyEmailCode(
          deps, email, body.code, current, toLang(body.locale),
          { terms: true, marketing: body.marketing === true },
        );
        if ("kind" in result) {
          return result.kind === "rate-limited" ? tooManyRequests(result.wait, { error: RATE_LIMITED }) : refusal(result);
        }
        return json(result satisfies AuthProviderResponse);
      }

      const userId = await resolveUserId(req);
      if (userId === null) return json({ error: "unauthenticated" }, 401);
      // From here on the account's day is its own: `own`, never `deps` (a test reads this file for it).
      const own = await forAccount(deps, userId, {
        zone: req.headers.get(TIMEZONE_HEADER), by: req.headers.get(APP_HEADER) === null ? "web" : "app",
      });

      // ── The billed routes, bounded by ADDRESS as well as by account ───────────────────────
      //
      // Checked here, after authentication and before any handler, because it applies to every
      // route that calls the model and none of them should be able to forget it.
      //
      // This is the cap that closes the bypass. A per-account allowance is only a limit while
      // accounts are scarce, and they are not: the route above hands one to anybody. Counting per
      // address instead means minting a hundred accounts buys nothing. `analysisGate` decides it,
      // ONCE for every road (#1375): an account a purchase keeps in the paid tier is exempt — no
      // counter on a photo road, its own per-account-per-day counter on a typed turn — and a
      // refusal from it names its scope.
      //
      // Reported as `cap-exceeded` rather than as a bare 429, so it travels the refusal path the app
      // already renders — `scope: "address"` worded as what it is, because saying "your daily
      // allowance is spent" to somebody on a carrier network who has logged one meal would be a lie.
      if (req.method === "POST" && (pathname === ROUTES.photo || pathname === ROUTES.photoQueue || pathname === ROUTES.messages || REANALYZE_PATH.test(pathname))
        || (req.method === "PATCH" && MESSAGE_PATH.test(pathname))) {
        // A RE-SENT TURN IS NOT COUNTED (#708): it is answered from the claim and calls no model, and
        // one refused here is asked again by its client under a NEW id — a second meal. Only on the
        // two routes that run under `once`, only for a key this account has already claimed, and it
        // is the key the handler then runs under. A re-analysis or an edit runs the model every time,
        // so a claimed key there buys nothing.
        const key = req.method === "POST" && (pathname === ROUTES.photo || pathname === ROUTES.photoQueue || pathname === ROUTES.messages) ? turnKey(req) : undefined;
        const replay = key !== undefined && ((await store.getTurn(userId, key)) !== null || (await store.getHeldMessage(userId, key)) !== null);
        // A chat send and a message edit are TYPED turns; every other road here is a photo one.
        // A scope-"user" refusal answers through `refusal` — the engine's own `cap-exceeded` sends
        // no Retry-After, so this one does not either.
        const gate = replay ? null
          : await analysisGate(own, limiter, req, peer?.requestIP(req)?.address, userId, pathname === ROUTES.messages || req.method === "PATCH");
        if (gate !== null) {
          return gate.scope === "user"
            ? refusal({ kind: "cap-exceeded", scope: "user" })
            : tooManyRequests(gate.retryAfter, { error: "cap-exceeded", scope: "address" });
        }
      }

      // Sign OUT — drops this token only. Not account deletion; the data is untouched, and every
      // other device stays signed in.
      if (req.method === "POST" && pathname === ROUTES.authSignOut) {
        const token = bearer(req);
        if (token) await store.revokeToken(token);
        return json({ signedOut: true });
      }

      // Sign out EVERYWHERE (#247) — every token of this account, this device's included.
      //
      // The answer for a lost phone, and for a browser signed in on a machine somebody no longer
      // has: there was no way to end a session until this.
      //
      // NOT ACCOUNT DELETION. The data is untouched; signing in again gets all of it back. It is
      // also NOT a session list — `tokens` holds `created_at` and `last_used_at` and nothing that
      // names a device, so "end that one" is not a question this schema can answer. That is the
      // bigger ticket this one deliberately is not.
      if (req.method === "POST" && pathname === ROUTES.authSignOutEverywhere) {
        await store.revokeTokensFor(userId);
        await store.revokeMcpConnections(userId);
        return json({ signedOut: true });
      }

      if (pathname === ROUTES.connections || CONNECTION_PATH.test(pathname)) {
        if (!canSignIn || !(await mcpEnabledFor(own, userId))) return json({ error: "not found" }, 404);
        const match = CONNECTION_PATH.exec(pathname);
        const id = match === null ? null : decodeURIComponent(match[1]!);
        if (req.method === "GET" && id === null) return json(await connections(own, userId, mcpIssuer(req)));
        if (req.method === "DELETE" && id !== null) {
          const left = await disconnect(own, userId, id, mcpIssuer(req));
          return left === null ? json({ error: "not found" }, 404) : json(left);
        }
      }

      if (req.method === "GET" && pathname === ROUTES.identities) {
        return json({ identities: await identitiesFor(own, userId) } satisfies IdentitiesResponse);
      }

      // Unlink one provider from THIS account (#246).
      //
      // The provider is in the PATH and the subject is never read from the request — the engine
      // resolves it from the caller's own identities, so a crafted body names nothing. There is a
      // test that says so.
      //
      // REMOVING THE LAST WAY IN ERASES THE ACCOUNT, atomically, inside `Store.removeIdentity`. The
      // answer says which happened, because a phone holding a session for an account that no longer
      // exists should learn it from this response rather than from its next 401.
      if (req.method === "DELETE" && pathname.startsWith(`${ROUTES.identities}/`)) {
        const provider = decodeURIComponent(pathname.slice(ROUTES.identities.length + 1));
        const result = await unlinkIdentity(own, userId, provider);
        if (!result.ok) {
          // 404 for both: "there is no such provider" and "you have not linked it" are the same
          // thing to a caller, and telling them apart is an oracle for nothing useful.
          return json({ error: result.reason }, 404);
        }
        return json({
          identities: result.identities, deleted: result.deleted,
        } satisfies UnlinkResponse);
      }

      // Pair a browser with THIS account. Issue #209.
      //
      // Under the bearer like every route below it, and the body is not read at all: the account
      // this mints for is the one `resolveUserId` returned, and a request naming somebody else
      // names nothing. There is a test with a crafted body that says so.
      //
      // ON THE SESSION-MINTING ALLOWANCE, not the billed one. What comes out of here is redeemable
      // for a session, so it belongs in the same bucket as the three routes that mint one directly
      // — and this is the only one of the four that is reached with a credential already in hand,
      // which is why the check is here rather than in the block above.
      if (req.method === "POST" && pathname === ROUTES.authPair) {
        const wait = limit(req, peer, "auth", own.config.authRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        return json(await mintPairingCode(own, userId) satisfies PairCodeResponse);
      }

      // ── Profile ───────────────────────────────────────────────────────────────────────────
      if (pathname === ROUTES.profile) {
        if (req.method === "GET") {
          // The distribution channel (ieat-app#2899), for the admin's tester read and nothing
          // else. Best-effort: a failed write is logged and never fails the read; an unrecognised
          // value is a newer or foreign client and is dropped — logged, never quoted.
          const sent = req.headers.get(CHANNEL_HEADER);
          const channel = parseChannel(sent);
          if (channel !== null) {
            await store.setChannel(userId, channel).catch((e: unknown) => console.error(
              `[eait] profile: channel write failed: ${(e as Error | null)?.name ?? "error"} ${(e as { code?: string } | null)?.code ?? ""}`));
          } else if (sent !== null) console.log("[eait] profile: ignored an unknown channel");
          const view = await profileView(own, userId);
          if (!view) return json({ error: "not-onboarded" }, 403);
          // The welcome's signals, so the paywall draws the welcome's plate. The web app sends none:
          // it walks an order and no first verdict, as `/start` declares.
          const hero = await welcomeHeroFor(own, userId, view.profile.lang, {
            region: url.searchParams.get("region") ?? regionOfTag(acceptLanguageTags(req.headers.get("accept-language"))[0] ?? "") ?? null,
            orderVersion: url.searchParams.has("order") ? orderVersionOf(url) : ONBOARDING_ORDER_VERSION,
            verdictVersion: versionOf(url, "verdict"),
          });
          return json({ ...view, ...(hero.plate ? { welcomePlate: hero.plate } : {}), ...(hero.image ? { welcomeImage: hero.image } : {}) });
        }
        if (req.method === "PATCH") {
          const body = await req.json() as PatchProfileRequest;
          const out = await patchProfile(own, userId, body);
          if (out === null) return json({ error: "not-onboarded" }, 403);
          // 422, and the app re-asks the question. A rejected target weight is the anorexia guard;
          // it must not be expressible as a warning the user can dismiss.
          return out.ok ? json(out.view) : json(out.rejected, 422);
        }
      }

      // ── Onboarding ────────────────────────────────────────────────────────────────────────
      //
      // `?lang=` FIRST, THE ACCOUNT'S LANGUAGE SECOND (#358). The picker writes the account's
      // language through `PATCH /v1/profile` and a client re-fetches this to redraw — but a client
      // that has just switched, or one drawing onboarding before it has a profile worth reading,
      // knows its own answer sooner than the round trip does. An unknown code is English rather
      // than an error: this response is an ENHANCEMENT over compiled-in copy and must never be the
      // thing that stops onboarding.
      if (req.method === "GET" && pathname === ROUTES.onboarding) {
        const asked = url.searchParams.get("lang");
        const lang = asked !== null
          ? toLang(asked)
          : (await own.store.getProfile(userId))?.lang ?? "en";
        // `?tz=` (IANA) and `?region=` (the device's locale region) are the experiment signals
        // (ieat-app#2669): a request without them is still answered — missing means "not
        // eligible", never an error. `?order=` is the order capability (ieat-app#2788),
        // `orderVersionOf`. `?verdict=` is the first-verdict capability (ieat-app#3165).
        const served = await serveOnboarding(own, userId, {
          lang, surface: "app",
          region: url.searchParams.get("region"),
          tz: url.searchParams.get("tz"),
          orderVersion: orderVersionOf(url),
          renderer: rendererOf(url),
          verdictVersion: versionOf(url, "verdict"),
        });
        // The example meal's row (#4021): `?country=`, else the device region, else the default.
        const example = await servedExample(own, [url.searchParams.get("country"), url.searchParams.get("region")], lang);
        return json({
          content: served.content,
          lang,
          example,
          ...(served.order ? { order: served.order } : {}),
          ...(served.screens ? { screens: served.screens } : {}),
          ...(served.firstVerdict ? { firstVerdict: served.firstVerdict } : {}),
          experiment: served.experiment ?? null,
        } satisfies OnboardingContentResponse);
      }

      // Funnel events. Authenticated, because they are stored against the caller's account and
      // erased with it — but deliberately forgiving about their contents: the engine drops what it
      // does not recognise rather than 400ing, since a rejected batch means an app that retries
      // forever and a funnel that is missing exactly the users on bad connections.
      if (req.method === "POST" && pathname === ROUTES.onboardingEvents) {
        const body = await req.json() as OnboardingEventsRequest;
        const accepted = await recordOnboardingEvents(own, userId, body?.events, analyticsRequestOf(req.headers, "app"));
        return json({ accepted } satisfies OnboardingEventsResponse);
      }

      // ── Photo ─────────────────────────────────────────────────────────────────────────────
      if (req.method === "POST" && pathname === ROUTES.photo) {
        // Receipt, not `capturedAt`: a kept turn's capture is hours old and would inflate the queue p95 (#220).
        const receivedAt = Date.now();
        const upload = await readPhotoForm(req);
        if (upload instanceof Response) return upload;
        const { form, files } = upload;
        const caption = form.get("caption");
        // A caption is a line in the thread; the shared cap the app applies is enforced here.
        if (typeof caption === "string" && caption.length > MAX_USER_LINE) return json({ error: "caption too long" }, 400);

        const input = {
          // Several files are ANGLES OF ONE MEAL, not several meals. Thunks, so nothing is read
          // until the engine has passed the caps.
          images: files.map((f) => async () => new Uint8Array(await f.arrayBuffer())),
          receivedAt,
          ...(typeof caption === "string" && caption ? { caption } : {}),
          ...labelFields(form.get("label")),
          ...compressionField(form.get("compression"), form.get("maxEdge")),
          ...maxEdgeField(form.get("maxEdge")),
          ...turnFields(turnKey(req) ?? form.get("clientId"), form.get("capturedAt")),
        };
        // THE STREAM. One JSON object per line — each item as the analyzer closes it
        // — and the result LAST, refusals included, because the 200 has gone out with the first
        // byte. Everything refused above this point is still an HTTP status: nothing has been
        // written yet. Without the header this is the JSON route it always was.
        if (wantsStream(req)) return stream(req, pathname, (line) => logPhotoMeal(own, userId, input, line));
        const result = await logPhotoMeal(own, userId, input);
        return isRefusal(result) ? refusal(result) : json(result);
      }

      // ── The photo queue (ieat-app#1318) ─────────────────────────────────────────────────────
      if (req.method === "POST" && pathname === ROUTES.photoQueue) {
        const receivedAt = Date.now();
        const upload = await readPhotoForm(req);
        if (upload instanceof Response) return upload;
        const { form, files } = upload;
        const caption = form.get("caption");
        if (typeof caption === "string" && caption.length > MAX_USER_LINE) return json({ error: "caption too long" }, 400);
        const fields = turnFields(turnKey(req) ?? form.get("clientId"), form.get("capturedAt"));
        if (fields.clientId === undefined) return json({ error: "clientId required" }, 400);
        return json(await queuePhoto(own, userId, {
          images: files.map((f) => async () => new Uint8Array(await f.arrayBuffer())),
          receivedAt,
          ...(typeof caption === "string" && caption ? { caption } : {}),
          ...labelFields(form.get("label")),
          ...compressionField(form.get("compression"), form.get("maxEdge")),
          ...maxEdgeField(form.get("maxEdge")),
          ...fields, clientId: fields.clientId,
        }), 202);
      }
      // A meal update as a job (ieat-app#1347): the same job ids, the same state route.
      if (req.method === "POST" && pathname === ROUTES.mealUpdateQueue) {
        const body: unknown = await req.json().catch(() => null);
        if (!isMealUpdateRequest(body)) return json({ error: "bad-update" }, 400);
        const fields = turnFields(turnKey(req) ?? body.clientId, body.capturedAt);
        if (fields.clientId === undefined) return json({ error: "clientId required" }, 400);
        // An ingredient edit is unbilled like its PATCH; the model-bound kinds take the analysis allowance — `reread`
        // as a photo road, `note` as a typed turn — through the one gate, a replay excepted.
        const replay = (await store.getTurn(userId, fields.clientId)) !== null || (await store.getHeldMessage(userId, fields.clientId)) !== null;
        if (!replay) {
          if (body.kind === "ingredients") {
            const wait = limit(req, peer, "meal-edit", own.config.linesRateLimitPerHour, HOUR);
            if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
          } else {
            const gate = await analysisGate(own, limiter, req, peer?.requestIP(req)?.address, userId, body.kind === "note");
            if (gate !== null) {
              return gate.scope === "user"
                ? refusal({ kind: "cap-exceeded", scope: "user" })
                : tooManyRequests(gate.retryAfter, { error: "cap-exceeded", scope: "address" });
            }
          }
        }
        if (body.kind === "note") {
          const held = await holdUnpaidText(own, userId, {
            text: body.text, clientId: fields.clientId,
            ...(fields.capturedAt !== undefined ? { capturedAt: fields.capturedAt } : {}),
            ...("mealId" in body ? { focusMealId: body.mealId, focusMealNote: true } : {}),
            ...(typeof body.replyToLineId === "string" ? { replyToLineId: body.replyToLineId } : {}),
          }, body.holdUnpaid === true);
          if (held !== null) return held.kind === "held" ? json(held, 202) : refusal(held);
        }
        return json(await queueMealUpdate(own, userId, { ...body, ...fields, clientId: fields.clientId }), 202);
      }
      if (req.method === "GET" && pathname === ROUTES.jobs) {
        const state = url.searchParams.get("state") ?? "active";
        const sinceRaw = url.searchParams.get("since");
        const since = sinceRaw === null ? null : Date.parse(sinceRaw);
        const cursor = url.searchParams.get("cursor");
        if (!["active", "settled", "all"].includes(state) || Number.isNaN(since) || (cursor !== null && !JOBS_CURSOR.test(cursor))) {
          return json({ error: "bad-request" }, 400);
        }
        return json(await listJobs(own, userId, { state: state as JobsFilter, since, cursor }));
      }
      const jobMatch = PHOTO_JOB_PATH.exec(pathname);
      if (jobMatch && (req.method === "GET" || req.method === "DELETE")) {
        const jobId = decodeURIComponent(jobMatch[1]!);
        // A remove may precede its job (the upload is still streaming): it is remembered, never a 404 (#2684).
        if (req.method === "DELETE") return json(await removePhotoJob(own, userId, jobId));
        const job = await photoJob(own, userId, jobId);
        if (!job) return json({ error: "not found" }, 404);
        if (wantsStream(req)) return stream(req, pathname, (line) => followPhotoJob(own, userId, jobId, line, req.signal));
        return json(job);
      }

      // ── Push tokens ───────────────────────────────────────────────────────────────────────
      //
      // No engine call, deliberately: this is the same shape as sign-out and account deletion —
      // credentials in, one store write, no product decision. Putting it behind an engine function
      // would be a function that forwards its arguments.
      //
      // The register is idempotent because the app re-registers on every launch: a token changes on
      // reinstall, on a restore from backup, and whenever Apple reissues one.
      if (pathname === ROUTES.pushToken && (req.method === "POST" || req.method === "DELETE")) {
        // Unbilled and unmetered otherwise, so the same per-address bound the other unbilled writes
        // take — its own counter at the `/lines` allowance, exactly as the meal editor has. An
        // account-scoped bound would be worth nothing: `POST /v1/auth/device` mints an account for
        // anybody with a 32-character string. And `isPushToken` checks a SHAPE, so a caller can
        // invent as many valid-looking tokens as it likes, each one a row that lives until the
        // account is deleted.
        const wait = limit(req, peer, "push-token", own.config.linesRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        const body = await req.json().catch(() => null);
        if (req.method === "POST") {
          if (!isPushTokenRequest(body)) return json({ error: "push token required" }, 400);
          const header = req.headers.get(APP_HEADER);
          const app = knownApp(header);
          if (header !== null && app === null) return json({ error: "unknown app" }, 400);
          await store.putPushToken(userId, pushTokenFrom(body.platform, body.token)!, body.platform, app ?? undefined);
          if (isTimezone(body.timezone)) await store.setTimezone(userId, body.timezone, body.platform === "web" ? "web" : "app");
          // Counted, never quoted: the value is the caller's and the log is nobody's business.
          else if (body.timezone !== undefined) console.log("[eait] push token: ignored a timezone this runtime cannot date with");
          return json({ registered: true } satisfies PushTokenResponse);
        }
        const raw = (body as { token?: unknown } | null)?.token;
        const token = pushTokenFrom("ios", raw) ?? pushTokenFrom("web", raw);
        if (token === null) return json({ error: "push token required" }, 400);
        // The answer is the STATE, not whether this call changed it. Turning notifications off on a
        // device whose token has already moved to another account must still read as "off here".
        await store.dropPushToken(userId, token);
        return json({ registered: false } satisfies PushTokenResponse);
      }

      // The phone reporting that a push it received was opened (#1759). One engine call; whose send
      // the id is gets decided by the store, and the answer is the same whatever it decided.
      if (pathname === ROUTES.pushOpen && req.method === "POST") {
        // Unbilled, so the per-address bound the other unbilled writes take. A real phone sends one
        // per tap; the `/lines` allowance is far above that.
        const wait = limit(req, peer, "push-open", own.config.linesRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        const body = await req.json().catch(() => null);
        if (!isPushOpenRequest(body)) return json({ error: "send id required" }, 400);
        return json(await recordPushOpen(own, userId, body));
      }

      // This install's AdServices token (ieat-app#3196). One engine call; it reaches Apple, so it
      // takes the unbilled per-address bound. The answer names a status, never the attribution.
      if (pathname === ROUTES.attribution && req.method === "POST") {
        const wait = limit(req, peer, "attribution", own.config.linesRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        const body = await req.json().catch(() => null);
        if (!isAttributionRequest(body)) return json({ error: "token required" }, 400);
        const status = await attributeInstall(own, userId, body.token);
        return json({ status } satisfies AttributionResponse, ATTRIBUTION_STATUS[status]);
      }

      // The notification extension's beacon (ieat-app#1763): same bound, same indistinguishable answer.
      if (pathname === ROUTES.pushDelivered && req.method === "POST") {
        const wait = limit(req, peer, "push-delivered", own.config.linesRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        const body = await req.json().catch(() => null);
        if (!isPushDeliveredRequest(body)) return json({ error: "send id required" }, 400);
        return json(await recordPushDelivered(own, userId, body));
      }

      if (pathname === ROUTES.pushConsent && (req.method === "GET" || req.method === "POST")) {
        if (req.method === "GET") return json(await pushConsent(own, userId));
        const wait = limit(req, peer, "push-consent", own.config.linesRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        const body = await req.json().catch(() => null);
        if (!isPushConsentRequest(body)) return json({ error: "offers, notifications (boolean) or mealReminders required" }, 400);
        return json(await setPushConsent(own, userId, body));
      }

      // ── Chat ──────────────────────────────────────────────────────────────────────────────
      if (req.method === "GET" && pathname === ROUTES.messages) {
        const before = Number(url.searchParams.get("before"));
        const pageLimit = Number(url.searchParams.get("limit"));
        return json(await chatHistory(own, userId, {
          before: Number.isInteger(before) && before > 0 ? before : null,
          ...(Number.isInteger(pageLimit) && pageLimit > 0 ? { limit: pageLimit } : {}),
        }));
      }
      // The app's own lines: the user's words and Calodex's scripted lines by id. All-or-nothing, and
      // a rejected batch is a 400 rather than a partial thread.
      if (req.method === "POST" && pathname === ROUTES.messagesLines) {
        // Unbilled, so no cap reaches it; per address, like the health sync, and BEFORE the body.
        const wait = limit(req, peer, "lines", own.config.linesRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        const body = await req.json() as AppendLinesRequest;
        if (!Array.isArray(body?.lines)) return json({ error: "lines required" }, 400);
        // `?order=` — the SAME value the client sent `GET /v1/onboarding`: the thread quotes the ask
        // line a client with it was shown, so a different one quotes a line the screen did not show.
        const out = await appendLines(own, userId, body.lines, { orderVersion: orderVersionOf(url), verdictVersion: versionOf(url, "verdict") });
        if (body.lines.length > 0 && out.appended === 0) return json({ error: out.reason ?? "bad-line" }, 400);
        return json(out satisfies AppendLinesResponse);
      }
      if (req.method === "POST" && pathname === ROUTES.messages) {
        const body = await req.json() as MessageRequest;
        if (typeof body.text !== "string" || !body.text.trim()) {
          return json({ error: "text required" }, 400);
        }
        // A turn is a line in the thread; the shared cap the composer applies is enforced here.
        if (body.text.length > MAX_USER_LINE) return json({ error: "text too long" }, 400);
        const input = {
          text: body.text,
          ...(typeof body.focusMealId === "string" ? { focusMealId: body.focusMealId } : {}),
          ...(typeof body.focusMealId === "string" && body.focusMealNote === true ? { focusMealNote: true as const } : {}),
          ...(typeof body.replacesLineId === "string" ? { replacesLineId: body.replacesLineId } : {}),
          ...(typeof body.replyToLineId === "string" ? { replyToLineId: body.replyToLineId } : {}),
          ...turnFields(turnKey(req) ?? body.clientId, body.capturedAt),
        };
        const held = await holdUnpaidText(own, userId, input, body.holdUnpaid === true);
        if (held !== null) {
          if (held.kind !== "held") return refusal(held);
          return wantsStream(req) ? stream(req, pathname, async () => held) : json(held);
        }
        // THE STREAM, when asked (#508). A routed turn with the coach behind it can be silent for
        // longer than iOS keeps an idle request open (60 s), and it is billed either way: cut off
        // there, the phone reports a failure for a turn the server went on running. `target-gone`
        // and the refusals arrive as the last line, like everything else once the 200 has gone out.
        // Without the header this is the JSON route it always was, for every app already shipped.
        if (wantsStream(req)) return stream(req, pathname, (line) => handleText(own, userId, input, line));
        const result = await handleText(own, userId, input);
        if (result.kind === "target-gone") return json({ error: "target-gone", on: result.on }, 409);
        return isRefusal(result) ? refusal(result) : json(result);
      }

      // ── Manual edit ───────────────────────────────────────────────────────────────────────
      const photoMatch = /^\/v1\/meals\/([^/]+)\/photos\/(\d{1,2})$/.exec(pathname);
      if (req.method === "GET" && photoMatch) {
        const p = await own.store.getPhoto(userId, decodeURIComponent(photoMatch[1]!), Number(photoMatch[2]));
        if (!p) return json({ error: "not found" }, 404);
        return new Response(p.bytes, {
          headers: {
            "content-type": p.mime,
            "content-length": String(p.bytes.byteLength),
            "cache-control": "private, max-age=31536000, immutable",
          },
        });
      }

      // ANOTHER ANGLE OF A LOGGED MEAL (#304). Multipart like `ROUTES.photo` and guarded the same
      // way — the length header first, because `formData()` buffers the whole body — but nothing
      // downstream is charged: it stores bytes and never asks the analyzer, so there is no cap to
      // check and no sample to spend. `MAX_PHOTOS_PER_MEAL` is counted by the ENGINE, against what
      // the meal already holds, which is a number only the server has.
      const attachMatch = ATTACH_PATH.exec(pathname);
      if (req.method === "POST" && attachMatch) {
        const length = req.headers.get("content-length");
        const declared = length === null ? NaN : Number(length);
        if (!Number.isFinite(declared)) return json({ error: "length required" }, 411);
        if (declared > own.config.maxUploadBytes) return json({ error: "too large" }, 413);

        const form = await req.formData();
        const files = form.getAll("photo").flatMap((f) => (typeof f === "string" ? [] : [f]));
        if (files.length === 0) return json({ error: "no photo" }, 400);
        if (files.reduce((n, f) => n + f.size, 0) > own.config.maxUploadBytes) return json({ error: "too large" }, 413);

        const images = await Promise.all(files.map(async (f) => new Uint8Array(await f.arrayBuffer())));
        const { compression } = compressionField(form.get("compression"), form.get("maxEdge"));
        const { maxEdge } = maxEdgeField(form.get("maxEdge"));
        // The repeat key is OPTIONAL here, unlike the queue routes': shipped iPhone builds send
        // none and behave as today. A client that carries one (the header or the field, as on the
        // other two) is answered once per key — the upload's answer is the count, and losing it is
        // indistinguishable from a failure (#5893).
        const key = turnKey(req) ?? form.get("clientId");
        const result = await attachPhotos(own, userId, decodeURIComponent(attachMatch[1]!), images, compression, maxEdge,
          typeof key === "string" && key !== "" && key.length <= MAX_CLIENT_ID ? key : undefined);
        if (result.kind === "target-gone") return json({ error: "target-gone", on: result.on }, 409);
        // Not a refusal kind: nothing was refused about the ACCOUNT, and the app knows the limit
        // (`limits.maxPhotosPerMeal`) and the meal's own count, so it should never reach this.
        if (result.kind === "too-many") return json({ error: "too-many-photos", limit: result.limit }, 400);
        if (isRefusal(result)) return refusal(result);
        return json({ mealId: result.mealId, photos: result.photos } satisfies AttachPhotosResponse);
      }

      const cardMatch = CARD_PATH.exec(pathname);
      if (req.method === "GET" && cardMatch) {
        // Rasterising is the most expensive thing a GET can do here, so the route holds its own
        // counter like the editor's, per address, before any rendering happens.
        const wait = limit(req, peer, "meal-card", own.config.linesRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        const format = url.searchParams.get("format");
        if (!isMealCardFormat(format)) return json({ error: "bad-format" }, 400);
        const basis = url.searchParams.get("basis") ?? "portion";
        if (!isMealCardBasis(basis)) return json({ error: "bad-basis" }, 400);
        const name = url.searchParams.get("name");
        if (name !== null && !isMealCardNameFlag(name)) return json({ error: "bad-name" }, 400);
        const frame = url.searchParams.get("frame");
        if (frame !== null && !isMealCardNameFlag(frame)) return json({ error: "bad-frame" }, 400);
        const kcal = url.searchParams.get("kcal");
        if (kcal !== null && !isMealCardNameFlag(kcal)) return json({ error: "bad-kcal" }, 400);
        const rawText = url.searchParams.get("text");
        const text = rawText === null ? "" : cleanMealCardText(rawText);
        if (rawText !== null && [...text].length > MEAL_CARD_TEXT_MAX) return json({ error: "bad-text" }, 400);
        const card = await mealCard(own, userId, decodeURIComponent(cardMatch[1]!), format, basis, name === "1", {
          ...(frame === "0" ? { frame: false } : {}), ...(kcal === "0" ? { kcal: false } : {}), ...(text ? { text } : {}),
        });
        if (!card) return json({ error: "not found" }, 404);
        if ("kind" in card && card.kind === "bad-basis") return json({ error: "bad-basis" }, 400);
        if ("kind" in card) return refusal(card);
        return new Response(Buffer.from(card.bytes), {
          headers: {
            "content-type": card.mime,
            "content-length": String(card.bytes.byteLength),
            "cache-control": "private, no-store",
          },
        });
      }

      const reanalyzeMatch = REANALYZE_PATH.exec(pathname);
      if (req.method === "POST" && reanalyzeMatch) {
        const result = await reanalyzeMeal(own, userId, decodeURIComponent(reanalyzeMatch[1]!));
        if (result.kind === "target-gone") return json({ error: "target-gone", on: result.on }, 409);
        return isRefusal(result) ? refusal(result) : json(result);
      }

      const redateMatch = REDATE_PATH.exec(pathname);
      if (req.method === "POST" && redateMatch) {
        // Unbilled — the menu's "Move to yesterday" — but it writes the thread's card, so per
        // address it holds its own counter like the editor and the delete beside it.
        const wait = limit(req, peer, "meal-redate", own.config.linesRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        const body: unknown = await req.json();
        if (!isRedateMealRequest(body)) return json({ error: "bad-edit" }, 400);
        const result = await redateMeal(own, userId, decodeURIComponent(redateMatch[1]!), body.dayOffset, { thread: true });
        return result.kind === "target-gone"
          ? json({ error: "target-gone", on: result.on }, 409)
          : json(result satisfies RedateMealResponse);
      }

      const focusMatch = FOCUS_PATH.exec(pathname);
      if (req.method === "POST" && focusMatch) {
        const wait = limit(req, peer, "meal-focus", own.config.linesRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        const body: unknown = await req.json();
        if (!isFocusMealRequest(body)) return json({ error: "bad-focus" }, 400);
        const meal = await focusMeal(own, userId, decodeURIComponent(focusMatch[1]!), { minutes: body.minutes, completed: body.completed });
        return meal ? json(meal) : json({ error: "not found" }, 404);
      }
      if (pathname === "/v1/saved-meals" && req.method === "GET") {
        return json({ meals: await own.store.listSavedMeals(userId) } satisfies SavedMealsResponse);
      }
      if (pathname === "/v1/saved-meals" && req.method === "POST") {
        // Unbilled, reads one of the caller's own meals: its own counter, like the editor's.
        const wait = limit(req, peer, "saved-meal", own.config.linesRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        const body: unknown = await req.json();
        if (!isSaveMealRequest(body)) return json({ error: "bad-request" }, 400);
        const result = await saveMealFromLog(own, userId, body.mealId);
        if (result.kind === "target-gone") return json({ error: "target-gone", on: result.on }, 409);
        if (result.kind === "full") return json({ error: "saved-meals-full", limit: result.limit }, 409);
        return json({ meal: result.meal } satisfies SaveMealResponse);
      }
      const savedLogMatch = SAVED_LOG_PATH.exec(pathname);
      if (req.method === "POST" && savedLogMatch) {
        const wait = limit(req, peer, "saved-meal-log", own.config.linesRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        const body: unknown = await req.json();
        if (!isRedateMealRequest(body)) return json({ error: "bad-request" }, 400);
        const { clientId } = turnFields(turnKey(req) ?? (body as SavedMealLogRequest).clientId, undefined);
        const result = await logSavedMeal(own, userId, decodeURIComponent(savedLogMatch[1]!), body.dayOffset, clientId);
        if (result.kind === "target-gone") return json({ error: "target-gone", on: result.on }, 409);
        return isRefusal(result) ? refusal(result) : json(result);
      }
      const savedMatch = SAVED_PATH.exec(pathname);
      if (req.method === "DELETE" && savedMatch) {
        const gone = await own.store.deleteSavedMeal(userId, decodeURIComponent(savedMatch[1]!));
        return gone ? json({ ok: true }) : json({ error: "target-gone", on: "saved-meal" }, 409);
      }

      const mealMatch = /^\/v1\/meals\/([^/]+)$/.exec(pathname);
      if (req.method === "DELETE" && mealMatch) {
        // The meal screen's delete (#61): the line's semantics under the meal's id. Unbilled,
        // writes the thread — per address, its own counter, like the message delete beside it.
        const wait = limit(req, peer, "meal-delete", own.config.linesRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        const result = await deleteMealById(own, userId, decodeURIComponent(mealMatch[1]!));
        if (result.kind === "target-gone") return json({ error: "target-gone", on: result.on }, 409);
        return json(result satisfies DeleteLineResponse);
      }
      if (req.method === "PATCH" && mealMatch) {
        // Unbilled and behind no cap, but it writes the thread: per address, the same allowance as
        // `/lines` but its own counter, so an onboarding's burst of lines cannot spend the editor's.
        const wait = limit(req, peer, "meal-edit", own.config.linesRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        const body: unknown = await req.json();
        if (!isEditMealRequest(body)) return json({ error: "bad-edit" }, 400);
        if (body.swap !== undefined && (await own.store.foodById(body.swap.ref)) === null) return json({ error: "unknown-food" }, 404);
        const result = await editMeal(own, userId, decodeURIComponent(mealMatch[1]!), body);
        if (result.kind === "target-gone") return json({ error: "target-gone", on: result.on }, 409);
        return isRefusal(result) ? refusal(result) : json(result);
      }

      const messageMatch = MESSAGE_PATH.exec(pathname);
      if (req.method === "DELETE" && messageMatch) {
        // Unbilled, writes the thread: per address, its own counter, like the meal editor's.
        const wait = limit(req, peer, "message-delete", own.config.linesRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        const result = await deleteLine(own, userId, decodeURIComponent(messageMatch[1]!));
        if (result.kind === "target-gone") return json({ error: "target-gone", on: result.on }, 409);
        if (result.kind === "bad-request") return json({ error: "bad-request" }, 400);
        return json(result satisfies DeleteLineResponse);
      }
      if (req.method === "PATCH" && messageMatch) {
        // The photo route's guards, for the photo route's body: a length before `formData()`
        // buffers it, the cap on the bytes, the cap on the words. The per-address analysis limiter
        // above already covers PATCH on this path — it calls the model too.
        const length = req.headers.get("content-length");
        const declared = length === null ? NaN : Number(length);
        if (!Number.isFinite(declared)) return json({ error: "length required" }, 411);
        if (declared > own.config.maxUploadBytes) return json({ error: "too large" }, 413);
        const form = await req.formData();
        const files = form.getAll("photo").flatMap((f) => (typeof f === "string" ? [] : [f]));
        if (files.reduce((n, f) => n + f.size, 0) > own.config.maxUploadBytes) return json({ error: "too large" }, 413);
        const text = form.get("text");
        if (typeof text === "string" && text.length > MAX_USER_LINE) return json({ error: "text too long" }, 400);
        const input = { text: typeof text === "string" ? text : "", images: files.map((f) => async () => new Uint8Array(await f.arrayBuffer())), ...compressionField(form.get("compression"), form.get("maxEdge")), ...maxEdgeField(form.get("maxEdge")) };
        const id = decodeURIComponent(messageMatch[1]!);
        if (wantsStream(req)) return stream(req, pathname, (line) => editLine(own, userId, id, input, line));
        const result = await editLine(own, userId, id, input);
        if (result.kind === "target-gone") return json({ error: "target-gone", on: result.on }, 409);
        if (result.kind === "bad-request") return json({ error: "bad-request" }, 400);
        if (result.kind === "too-many") return json({ error: "too-many-photos", limit: result.limit }, 400);
        return isRefusal(result) ? refusal(result) : json(result);
      }

      // ── Pending text meals ────────────────────────────────────────────────────────────────
      // The caller's live proposals (#530), for a page that lost its card. A read: nothing charged.
      if (req.method === "GET" && pathname === ROUTES.pending) {
        return json({ proposals: await pendingMeals(own, userId) } satisfies PendingMealsResponse);
      }
      const pending = /^\/v1\/meals\/pending\/([^/]+)\/(confirm|cancel)$/.exec(pathname);
      if (req.method === "POST" && pending) {
        const id = decodeURIComponent(pending[1]!);
        if (pending[2] === "cancel") {
          const res = await cancelPendingMeal(own, userId, id);
          return res.kind === "expired" ? json({ error: "expired" }, 410) : json(res);
        }
        const res = await confirmPendingMeal(own, userId, id);
        if (res.kind === "expired") return json({ error: "expired" }, 410);
        return isRefusal(res) ? refusal(res) : json(res);
      }

      // ── The food catalog ──────────────────────────────────────────────────────────────────
      //
      // Global reference data — the rows belong to nobody; the bearer is only the door every
      // route here stands behind. The one `userId` below buys a `country` preference hint for
      // the fooddb read-through, nothing scoped. Unbilled, so per-address bounded like the
      // other unbilled surfaces.
      if (req.method === "GET" && pathname === ROUTES.foods) {
        const wait = limit(req, peer, "food-search", own.config.linesRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        // An absent or empty `q` is a client bug, not an empty answer: it would be a scan with no
        // predicate, and nothing should silently answer it.
        const q = url.searchParams.get("q");
        if (q === null || q.trim() === "") return json({ error: "q required" }, 400);
        if (q.length > MAX_FOOD_QUERY) return json({ error: "q too long" }, 400);
        const askLimit = Number(url.searchParams.get("limit"));
        return json(await foodSearch(own, userId, q, Number.isInteger(askLimit) && askLimit > 0 ? askLimit : undefined) satisfies FoodSearchResponse);
      }
      if (req.method === "POST" && pathname === ROUTES.foodLog) {
        // A write, so it is per-ADDRESS bounded like the unbilled meal edit; it calls no model.
        const wait = limit(req, peer, "meal-edit", own.config.linesRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
        const ref = body?.ref;
        const grams = body?.grams;
        if (typeof ref !== "string" || ref === "" || ref.length > MAX_FOOD_QUERY) return json({ error: "bad-food" }, 400);
        if (grams !== undefined && (typeof grams !== "number" || !Number.isFinite(grams) || grams <= 0 || grams > FOOD_LOG_MAX_GRAMS)) {
          return json({ error: "bad-food" }, 400);
        }
        const fields = turnFields(turnKey(req) ?? body?.clientId, body?.capturedAt);
        const res = await logFoodMeal(own, userId, { ref, grams, ...fields });
        if (res.kind === "unknown-food") return json({ error: "unknown-food" }, 404);
        return res.kind === "logged" ? json(res) : refusal(res);
      }
      if (req.method === "POST" && pathname === ROUTES.numbersLog) {
        // Unbilled and model-free, like the catalog log: the editor's per-address counter.
        const wait = limit(req, peer, "meal-edit", own.config.linesRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
        const parsed = parseNumbersLogRequest(body === null ? null : { ...body, clientId: turnKey(req) ?? body.clientId });
        if (parsed === null) return json({ error: "bad-numbers" }, 400);
        const res = await logNumbersMeal(own, userId, parsed);
        return res.kind === "logged" ? json(res) : refusal(res);
      }
      const productMatch = /^\/v1\/products\/([^/]+)$/.exec(pathname);
      if (req.method === "GET" && productMatch) {
        const wait = limit(req, peer, "food-product", own.config.linesRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        const barcode = normalizeBarcode(decodeURIComponent(productMatch[1]!));
        if (barcode === null) return json({ error: "bad-barcode" }, 400);
        // userId goes in for the profile's `country` — the preference hint fooddb ranks records
        // by — not to scope anything: the catalog stays global.
        return json(await productByBarcode(own, userId, barcode) satisfies ProductResponse);
      }

      // ── Diary ─────────────────────────────────────────────────────────────────────────────
      if (req.method === "GET" && pathname === ROUTES.day) {
        // Validated rather than passed through: an unparseable date matches no rows, so the client
        // would get a cheerful empty day for what is actually a typo, and never learn otherwise.
        const date = url.searchParams.get("date");
        if (date !== null && !isCalendarDate(date)) {
          return json({ error: "date must be YYYY-MM-DD" }, 400);
        }
        const view = await day(own, userId, date ?? undefined);
        return view ? json(view) : json({ error: "not-onboarded" }, 403);
      }

      if (req.method === "GET" && pathname === ROUTES.week) {
        const days = Number(url.searchParams.get("days") ?? 7);
        if (!Number.isInteger(days) || days < 1 || days > MAX_WINDOW_DAYS) {
          return json({ error: `days must be an integer in [1, ${MAX_WINDOW_DAYS}]` }, 400);
        }
        const totals = await week(own, userId, days);
        return totals ? json({ days: totals }) : json({ error: "not-onboarded" }, 403);
      }

      if (req.method === "GET" && pathname === ROUTES.days) {
        // Both ends required and calendar-real: a missing or misspelt one answers as a wrong-but-
        // plausible window otherwise, which is how a client comes to draw "nothing logged" over a
        // typo. The span is calendar days — strings, not hours, so no zone question enters it.
        const from = url.searchParams.get("from");
        const to = url.searchParams.get("to");
        if (from === null || to === null || !isCalendarDate(from) || !isCalendarDate(to)) {
          return json({ error: "from and to must be YYYY-MM-DD" }, 400);
        }
        const spanDays = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
        if (spanDays < 1 || spanDays > DIARY_RANGE_MAX_DAYS) {
          return json({ error: `the range is at most ${DIARY_RANGE_MAX_DAYS} days` }, 400);
        }
        const out = await days(own, userId, from, to);
        return out ? json(out satisfies DaysResponse) : json({ error: "not-onboarded" }, 403);
      }

      if (req.method === "GET" && pathname === ROUTES.diaryFingerprints) {
        const out = await diaryFingerprints(own, userId);
        return out ? json(out satisfies DiaryFingerprintsResponse) : json({ error: "not-onboarded" }, 403);
      }

      if (req.method === "GET" && pathname === ROUTES.mealDates) {
        // Every asked id is validated, never dropped: a malformed one would come back `null`,
        // which reads as "deleted" — the one answer a typo must never produce (#1543). A second
        // `ids=` parameter is refused outright: silently taking the first loses the rest.
        const params = url.searchParams.getAll("ids");
        const ids = params.length === 1 ? params[0]!.split(",") : [];
        if (ids.length === 0 || ids.length > MEAL_DATES_MAX_IDS || ids.some((id) => !UUID.test(id))) {
          return json({ error: `ids must be a comma-separated list of 1 to ${MEAL_DATES_MAX_IDS} uuids` }, 400);
        }
        const out = await mealDates(own, userId, ids);
        return out ? json(out satisfies MealDatesResponse) : json({ error: "not-onboarded" }, 403);
      }

      if (req.method === "GET" && pathname === ROUTES.average) {
        const week = Number(url.searchParams.get("week") ?? 0);
        if (!Number.isInteger(week) || week < 0 || week > AVERAGE_WEEKS_BACK) {
          return json({ error: `week must be an integer in [0, ${AVERAGE_WEEKS_BACK}]` }, 400);
        }
        const out = await average(own, userId, week);
        return out ? json(out satisfies AverageResponse) : json({ error: "not-onboarded" }, 403);
      }

      if (req.method === "GET" && pathname === ROUTES.weights) {
        const range = url.searchParams.get("range") ?? "90D";
        if (!isWeightRange(range)) {
          return json({ error: `range must be one of ${WEIGHT_RANGES.join(", ")}` }, 400);
        }
        const out = await weights(own, userId, range);
        return out ? json(out satisfies WeightsResponse) : json({ error: "not-onboarded" }, 403);
      }

      // A weigh-in of the user's own, corrected or removed (ieat-app#891). Apple Health's are
      // read-only: a day with no manual row is 404, whoever else holds a reading for it.
      const weighInMatch = /^\/v1\/weights\/(\d{4}-\d{2}-\d{2})$/.exec(pathname);
      if (weighInMatch && (req.method === "PATCH" || req.method === "DELETE")) {
        let kg: number | null = null;
        if (req.method === "PATCH") {
          const body = await req.json().catch(() => null) as Partial<WeightEditRequest> | null;
          if (typeof body?.kg !== "number" || !isAcceptableWeightKg(body.kg)) return json({ error: "kg must be a plausible body weight" }, 400);
          kg = body.kg;
        }
        if (!(await changeWeighIn(own, userId, weighInMatch[1]!, kg))) return json({ error: "not-found" }, 404);
        const out = await weights(own, userId, "all");
        return out ? json(out satisfies WeightsResponse) : json({ error: "not-onboarded" }, 403);
      }

      if (pathname === ROUTES.milestones || pathname === ROUTES.milestonesSeen) {
        // The flag is the whole feature: off, the route does not exist.
        if (!own.config.milestonesEnabled) return json({ error: "not-found" }, 404);
        if (req.method === "GET" && pathname === ROUTES.milestones) {
          const out = await milestones(own, userId);
          return out ? json(out satisfies MilestonesResponse) : json({ error: "not-onboarded" }, 403);
        }
        if (req.method === "POST" && pathname === ROUTES.milestonesSeen) {
          const body = await req.json() as MilestonesSeenRequest;
          if (!Array.isArray(body?.ids) || body.ids.some((id) => typeof id !== "string")) {
            return json({ error: "ids must be an array of strings" }, 400);
          }
          const out = await markSeen(own, userId, body.ids);
          return out ? json(out satisfies MilestonesResponse) : json({ error: "not-onboarded" }, 403);
        }
      }

      // ── Refer a friend (#899) ─────────────────────────────────────────────────────────────
      //
      // Neither route grants the REFERRER anything: that week comes only from the purchase webhook.
      // Redeeming is guessing a code against the whole table, so it takes the referral allowance per
      // address — the same shape of request as sign-in, counted apart so one cannot exhaust the other.
      if (req.method === "POST" && pathname === ROUTES.referralRedeem) {
        const wait = limit(req, peer, "referral", own.config.authRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        const body = await req.json().catch(() => null) as Partial<ReferralRedeemRequest> | null;
        const out = await redeemReferral(own, userId, body?.code);
        return "kind" in out ? refusal(out) : json(out);
      }
      // A campaign code (S4, #3695) is guessed against the whole table like a referral code, so it shares that allowance.
      if (req.method === "POST" && pathname === ROUTES.promoRedeem) {
        const wait = limit(req, peer, "referral", own.config.authRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        const body = await req.json().catch(() => null) as Partial<PromoRedeemRequest> | null;
        const out = await redeemPromo(own, userId, body?.code);
        // The account was deleted — not merged — under an authenticated request (#1342): the
        // session is dead, so the answer is the same one `resolveUserId` gives it.
        if (out === null) return json({ error: "unauthenticated" }, 401);
        return out.kind.startsWith("promo-") ? refusal(out) : json(out);
      }
      if (req.method === "POST" && pathname === ROUTES.referralShared) {
        const wait = limit(req, peer, "referral-shared", own.config.linesRateLimitPerHour, HOUR);
        if (wait !== null) return tooManyRequests(wait, { error: RATE_LIMITED });
        const body = await req.json().catch(() => null) as Partial<ReferralSharedRequest> | null;
        if (!await shareReferral(own, userId, body?.via)) return json({ error: "via must be a short label" }, 400);
        return new Response(null, { status: 204 });
      }

      // ── Health ────────────────────────────────────────────────────────────────────────────
      //
      // DAILY AGGREGATES, plus the day's workout list — the one sample-shaped exception, never a
      // per-second series. The phone reduces its health store before sending anything, so what
      // arrives here is what this product uses. The engine validates every value again: the client
      // aggregating is a convenience, not a reason to trust the result.
      if (req.method === "POST" && pathname === ROUTES.healthDays) {
        // The heaviest write here: up to `MAX_HEALTH_DAYS_PER_BATCH` upserts in one transaction.
        // No model is called, so none of the billed caps cover it — and an account-scoped bound
        // would be worth nothing anyway, because `POST /v1/auth/device` mints a fresh account for
        // anybody with a 32-character string. Per address, like the other three.
        const wait = limit(req, peer, "health", own.config.healthSyncRateLimitPerHour, HOUR);
        if (wait !== null) {
          // `rate-limited`, the same code the other per-address limiter uses, and NOT a sentence.
          // The client switches on this string (`ApiError.isRefusal`) to tell a refusal the server
          // meant from a request that never arrived; an unrecognised code is shown to the user as
          // "couldn't reach eait". Not `cap-exceeded` either: nothing has been spent here.
          return tooManyRequests(wait, { error: RATE_LIMITED });
        }

        const body = await req.json() as HealthDaysRequest;
        const days = Array.isArray(body?.days) ? body.days : [];
        const workouts = Array.isArray(body?.workouts) ? body.workouts : undefined;
        if (days.length > MAX_HEALTH_DAYS_PER_BATCH || (workouts?.length ?? 0) > MAX_HEALTH_DAYS_PER_BATCH) {
          return json({ error: `at most ${MAX_HEALTH_DAYS_PER_BATCH} days per request` }, 400);
        }
        const out = await recordHealthDays(own, userId, days, body?.weightMeasuredAt, workouts);
        return out ? json(out satisfies HealthDaysResponse) : json({ error: "not-onboarded" }, 403);
      }

      if (req.method === "GET" && pathname === ROUTES.healthTrend) {
        const days = Number(url.searchParams.get("days") ?? 30);
        if (!Number.isInteger(days) || days < 1 || days > HEALTH_RETENTION_DAYS) {
          return json({ error: `days must be an integer in [1, ${HEALTH_RETENTION_DAYS}]` }, 400);
        }
        const out = await healthTrend(own, userId, days);
        return out ? json(out satisfies HealthResponse) : json({ error: "not-onboarded" }, 403);
      }

      if (req.method === "GET" && pathname === ROUTES.healthWorkouts) {
        const days = Number(url.searchParams.get("days") ?? 30);
        if (!Number.isInteger(days) || days < 1 || days > HEALTH_RETENTION_DAYS) {
          return json({ error: `days must be an integer in [1, ${HEALTH_RETENTION_DAYS}]` }, 400);
        }
        const out = await healthWorkouts(own, userId, days);
        return out ? json(out satisfies HealthWorkoutsResponse) : json({ error: "not-onboarded" }, 403);
      }

      // ── Erasure ───────────────────────────────────────────────────────────────────────────
      if (req.method === "DELETE" && pathname === ROUTES.account) {
        // Real deletion, not a flag. Health-related restrictions are special-category data and the
        // basis for holding them is consent, which has to be withdrawable in fact and not in prose.
        await store.deleteUser(userId);
        return json({ deleted: true });
      }

      return json({ error: "not found" }, 404);
    } catch (e) {
      console.error(`[eait] api ${req.method} ${pathname} failed: ${(e as Error)?.message ?? e}`);
      return json({ error: "internal" }, 500);
    }
  };
}

/** The template renderer a client declared with `?renderer=` (ieat-app#3167): absent or not a number is 0. */
function rendererOf(url: URL): number {
  const n = Number(url.searchParams.get("renderer") ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** The order capability a client declared with `?order=` (ieat-app#2788): absent or not a number is 0. */
function orderVersionOf(url: URL): number {
  return versionOf(url, "order");
}

/** A capability a client declared as `?<param>=<version>`: absent or not a number is 0. */
function versionOf(url: URL, param: string): number {
  const n = Number(url.searchParams.get(param) ?? 0);
  return Number.isFinite(n) ? n : 0;
}
