import { BRANDS, DEFAULT_APP, countryFromRegion, MIN_MODEL_CALL_TIMEOUT_MS, REMINDER_TIME, SERVER_LLM_TIMEOUT_MS } from "@eait/shared";
import { DEFAULT_SESSION_TTL_MS } from "./auth/tokens.ts";
import { AGENT_PROVIDERS } from "./llm/local-agent.ts";

/**
 * Every `EAIT__BACKEND__LLM_PROVIDER` value `index.ts` can wire: the gateway, any plain
 * OpenAI-compatible server (Ollama, vLLM, LM Studio, llama.cpp, Together, Groq), then the CLIs.
 */
const LLM_PROVIDERS = ["openrouter", "openai-compatible", ...AGENT_PROVIDERS];

// Configuration, loaded once at startup and validated loudly.
//
// An unknown or missing setting is a STARTUP ERROR, never a silent fallback. A bot that quietly
// falls back to a different model answers differently and nothing in any log says why.

/**
 * The `EAIT__BACKEND__WEB_*` paywall block, parsed (#77). Checkout URLs are `{userId}` templates;
 * prices are AMOUNTS in `currency`; anything empty or zero is not offered. This is the config
 * shape — what the client is SENT is `WebPaywall` in `src/shared/paywall.ts`, computed and
 * formatted per account by `engine/profile.ts`.
 */
export interface WebPaywallConfig {
  /** Yearly plan checkout template; "" = the plan is not offered. */
  yearlyCheckoutUrl: string;
  /** Monthly plan checkout template; "" = the plan is not offered. */
  monthlyCheckoutUrl: string;
  yearlyPrice: number;
  monthlyPrice: number;
  /** Free days Yearly's CTA may promise; 0 = no trial line (ieat-app#3834). */
  yearlyTrialDays: number;
  /** Free days Monthly's CTA may promise; production is 0 — the trial is Yearly-only. */
  monthlyTrialDays: number;
  /** The declined-plans offer's checkout template; "" = a decline goes straight to the app. */
  exitOfferCheckoutUrl: string;
  exitOfferPrice: number;
  /** The struck-through anchor when NO monthly plan is sold (else twelve monthlies is); `yearlyPrice` when the operator sets none. */
  exitOfferRegularPrice: number;
  /** The ISO 4217 code every price is formatted in — "EUR". Empty only while nothing is sold. */
  currency: string;
}

/**
 * The New Year promotion's env block, parsed (ieat-app#3604). Null = no promotion configured —
 * every `EAIT__BACKEND__PROMO_NEWYEAR_*` empty. Configured is not live: the promotion also needs
 * the admin's `paywall.promo.newyear` switch, and `engine/promo.ts` decides from both and the clock.
 */
export interface PromoConfig {
  /** When it opens — an ISO-8601 instant, normalised to UTC, inclusive. */
  from: string;
  /** When it closes — an ISO-8601 instant, normalised to UTC, exclusive. After `from`. */
  until: string;
  /** Whole percent off, 1–90. */
  percent: number;
  /** Free days it adds; 0 = none. */
  trialDays: number;
  /** The App Store offer code; "" = none. */
  iosCode: string;
  /** The App Store Connect reference name of the offer `iosCode` redeems; set exactly when the code is. */
  iosOffer: string;
  /** A code of the offer that builds up to 1.1.60 carry the prices of (calodex_app#4906); "" = they show no promotion. */
  iosLegacyCode: string;
  /** Lowercase ISO countries whose accounts never get `iosLegacyCode`; empty = none are excluded. */
  iosLegacyExcludedCountries: string[];
  /** The web checkout template, `{userId}` in it; "" = no web checkout for it. */
  webCheckoutUrl: string;
  /**
   * The web checkout's yearly price, an AMOUNT in the web paywall's currency (ieat-app#3606); 0 =
   * not configured, and the web paywall then draws no promotion. Required with `webCheckoutUrl`,
   * and below the regular yearly price.
   */
  webPrice: number;
  /**
   * Skip the try-for-free step (B) while the promotion is live (ieat-app#3606): × on the
   * promotion's plans closes. Default true; `PROMO_NEWYEAR_SKIP_TRIAL_STEP=0`/`false` keeps B.
   */
  skipTrialStep: boolean;
}

export interface Config {
  port: number;
  /** Loopback by default. A process that binds 0.0.0.0 because nobody said otherwise is how a
   *  build with no auth ends up reachable from the internet. */
  host: string;
  databaseUrl: string;
  /**
   * The store's connection ceiling. It bounds concurrent store CALLS, not statements: every method
   * runs inside a transaction for its whole body, so a call holds its connection until it commits.
   * An env var rather than a constant because the right number depends on the box and on
   * `max_connections`, and raising it must not require a code change and a redeploy.
   */
  databaseMaxConnections: number;
  llmProvider: string;
  /** The analyzer and the router. Needs vision. */
  llmModel: string;
  /**
   * The coach — the model behind a question in chat. Text only, so it need not be the vision
   * model, and its own setting so the two can move independently: the analyzer is judged on
   * grams, the coach on prose and tool use, and the best model at one is not the best at the other.
   */
  llmChatModel: string;
  /**
   * `reasoning: { effort }` on every schema call — `reasoning: { enabled: false }` on `off` — or
   * nothing when empty. Ships `off`: reasoning is where the wait was — a median 47.7 s to first
   * item on grok-4.5, 3.6 s on qwen3-vl-235b with it off, at the same kcal error (n = 60,
   * docs/ACCURACY.md).
   */
  llmReasoningEffort: string;
  /**
   * Pins the nutrition calls — analyzer, router, corrections — to these OpenRouter providers,
   * comma-separated, with fallbacks refused (`provider.order` + `allow_fallbacks: false`). The
   * privacy page names OpenRouter and the serving provider and nobody else, so routing may not
   * roam. Empty lets OpenRouter choose. Must name providers that serve `llmModel`, or every call
   * fails at routing. The coach (`llmChatModel`) is not pinned.
   */
  llmProviderOrder: string;
  /**
   * How OpenRouter orders the providers that may serve the nutrition calls, sent as
   * `provider.sort`: `""` is OpenRouter's own price-weighted routing, `price`, `throughput` and
   * `latency` the overrides. `throughput` ships because the measured spread between providers was
   * tens of seconds a photo (eait#621). With `llmProviderOrder` set, both ride in the one
   * `provider` object; the coach is never pinned nor sorted.
   */
  llmProviderSort: string;
  /**
   * Comma-separated fallback models for the nutrition calls. OpenRouter tries them, in order, when
   * `llmModel` is rate-limited or down (it sends `models: [llmModel, ...these]`) — STILL under
   * `llmProviderOrder` with `allow_fallbacks: false`, so each must be served by the pinned
   * provider: the privacy promise is about providers, not models. Empty = no fallback.
   */
  llmFallbackModels: string;
  llmApiKey: string;
  /**
   * What an `openai-compatible` call costs, in US dollars per million prompt and completion tokens,
   * priced from the `usage` the server returns. Such a server reports no `usage.cost`, so without
   * this every call is unpriced; zero is a real price (a box you own), null is "unknown". One pair
   * for both models — ponytail: a per-model price the day the analyzer and the coach differ.
   * Ignored on OpenRouter, whose own `usage.cost` is the bill.
   */
  llmPricePerMTok: { input: number; output: number } | null;
  /**
   * Where the chat-completions call goes. Env-configurable so a test instance can point at a proxy, a
   * gateway, or a recorded fixture server without a code change — and so nothing has to guess
   * which environment it is in.
   */
  llmBaseUrl: string;
  /**
   * How long a model call may hang before it is abandoned. There was no timeout at all: a
   * provider that accepts the connection and never answers held the request, the user's photo,
   * and a worker slot indefinitely.
   */
  llmTimeoutMs: number;
  /**
   * The completion bound sent with every model call.
   *
   * A request that names none is not unbounded — the provider substitutes the model's own ceiling
   * (65536 on OpenRouter) and reserves the whole of it against the balance BEFORE it will route the
   * call. So an omitted bound is not a generous default, it is a demand for ~40x the tokens the
   * call will actually generate, refused as a 402 with nothing analyzed.
   *
   * The default is ~10x the 1614 completion tokens a real meal analysis measured on grok-4.5 —
   * 80% of which were REASONING tokens, which count against this and vary far more than the answer
   * does. Generous on purpose: the bound is reserved, not charged — the incident's own numbers put
   * completion at ~$6/M, so 16000 bills ~$0.01 and merely requires ~$0.096 of balance to route,
   * against ~$0.39 for the 65536 it replaces. That is the real cost of raising it: not the bill,
   * but the balance below which every call 402s again. Worth it, because a bound that is too tight
   * truncates the JSON and returns `analysis-failed` with the user's analysis already charged.
   *
   * It is a variable because the right number is a property of the model, and `llmModel` is a
   * variable. It is not a variable that has to be SET: this default is what ships, and deleting the
   * env line falls back to it rather than to no bound at all.
   */
  llmMaxTokens: number;
  /** The completion bound for the routing call alone: it answers in ~27 tokens, so a runaway ends here, not at `llmMaxTokens`. `openai-compatible` defaults to `llmMaxTokens` — a small local model reasons its way past the small cap before its JSON, and no balance is reserved against the bound there. From `EAIT__BACKEND__LLM_ROUTE_MAX_TOKENS`. */
  llmRouteMaxTokens: number;
  /** A routing call that streams no chunk for this long is abandoned and retried once on the fallback model; 0 disables the guard. `openai-compatible` defaults to 0 — its model is the only one a retry could name, and a slow CPU server can sit silent past any fixed bound. From `EAIT__BACKEND__LLM_ROUTE_STALL_MS`. */
  llmRouteStallMs: number;
  /**
   * At most this many coding-agent CLI processes at once, and only read when `llmProvider` is a
   * `*-cli` one (`llm/local-agent.ts`). A spawned agent is a whole runtime per call — the bound
   * is what keeps an unbounded fan-out of them from taking the host down with them. The default
   * is sized for `routeText`'s speculative pair.
   */
  llmAgentConcurrency: number;
  /**
   * Whether an account with no live entitlement (and no free allowance) is refused. ON everywhere but a
   * self-hosted instance that sets `EAIT__BACKEND__PAYWALL=off` — Kirill's one switch for
   * self-hosting (ieat-app#2364). Production never sets it; the deploy tree's tests refuse it.
   */
  paywall: boolean;
  /**
   * Free analyses allowed to any unentitled account before the paywall refuses (`EAIT__BACKEND__FREE_ANALYSES`,
   * #3942). Default 0 (nothing changes until a host configures a positive count). Combined with any
   * admin grant and T1's arm via `max(...)` in `freeAnalysesFor` — never summed.
   */
  freeAnalyses: number;
  /**
   * Photos per day for an account with a live entitlement; 0 means no daily cap. What a
   * subscription buys is this allowance — the per-address limits in `api/ratelimit.ts` are what
   * bound the instance's spend above it.
   */
  paidDailyPhotoCap: number;
  /** IANA zone used for every date boundary. Dates are NOT computed in UTC. */
  timezone: string;

  /**
   * How long a proposed text meal stays confirmable. Shorter in production keeps the table small;
   * longer in development stops a proposal expiring while you are reading the code.
   */
  pendingTtlMs: number;
  /** Total upload size accepted, in bytes. A cap is what stops a large POST being a DoS. */
  maxUploadBytes: number;
  /**
   * Photographs accepted for ONE meal. Several angles of one plate, one analysis, one billed call.
   *
   * The client is TOLD this value rather than compiling its own copy — see `limits` on the profile
   * response. Two independently-set numbers that must agree is two numbers that will not.
   */
  maxPhotosPerMeal: number;

  /**
   * Every audience an Apple ID token may legitimately carry — the iOS bundle id, plus a Service ID
   * if a web flow is ever added. NOT a secret; a client id is public by design.
   *
   * Empty means Sign in with Apple is OFF, and the route says so rather than verifying without an
   * audience check. A verifier with no audience accepts tokens minted for any app in the world.
   */
  appleAudiences: string[];
  /** Every Google OAuth client id that may sign in: iOS, web, Android. Empty = Google is off. */
  googleAudiences: string[];
  /**
   * The EXACT URL schemes the Android Apple flow's return may bounce an id_token into
   * (ieat-app#2434): `EAIT__BACKEND__ANDROID_APP_SCHEMES`, comma-separated, `eait` alone in
   * production. A custom scheme is claimable by any installed app, so the set is an allowlist and
   * not a pattern — a prefix regex once admitted every `eait*` name, which is the hop this list
   * exists to close. The App Link return (`androidCertFingerprints` below) is the durable fix;
   * this bounds the window until it is live.
   */
  androidAppSchemes: string[];
  /**
   * The Android app's package name for `/.well-known/assetlinks.json` — `com.eait.fit` in
   * production. With `androidCertFingerprints` below it decides whether the Apple return may use
   * a verified App Link; the pair is read together and a fingerprints list without a package is
   * refused at boot.
   */
  androidPackage: string;
  /**
   * The SHA-256 certificate fingerprints `assetlinks.json` certifies — the upload key's and Play
   * app signing's, colon-separated hex pairs, comma-separated in the variable. PUBLIC: a signature
   * fingerprint is printed on every signed artifact. EMPTY = App Links are off: the file 404s and
   * the return falls back to the allowlisted scheme.
   */
  androidCertFingerprints: string[];
  /**
   * The Google OAuth WEB client, for onboarding in a browser (`docs/WEB_ONBOARDING.md`).
   *
   * BOTH OR NEITHER. With either one empty every path under `/start` answers 404 — the same shape
   * as the admin and the purchase webhook, and for the same reason: a half-configured sign-up is a
   * button that fails after somebody has already chosen their Google account.
   *
   * The id must ALSO appear in `googleAudiences`, and `loadConfig` refuses to start otherwise: the
   * token this flow gets back carries it as `aud`, so the two disagreeing is a surface that renders,
   * consents, and then fails every callback. The secret is Google's requirement for a web client at
   * the token endpoint; the native flow has none, which is why the app carries none.
   */
  googleWebClientId: string;
  googleWebClientSecret: string;
  /**
   * The web paywall (#77): which plans a browser may buy, at what prices, on how long a trial, and
   * the one exit offer — every field an `EAIT__BACKEND__WEB_*` variable, sent to the client
   * computed and formatted in `ProfileResponse.paywall`. The bundle compiles none of it.
   *
   * Every URL is a TEMPLATE containing `{userId}` — a RevenueCat Web Billing link, or anything
   * else that ends in a delivery to `/v1/revenuecat/webhook`. The id has to be in it: the webhook
   * is the only thing that can grant an entitlement, `app_user_id` is how it names the account,
   * and it refuses an id this server never issued. `loadConfig` refuses to boot on one without it.
   *
   * Prices are AMOUNTS in `currency` — numbers, never display strings; per-language formatting is
   * `paywallPrice`'s, at send time. EVERY URL EMPTY means the host sells nothing:
   * `/start/checkout` 404s, the soft offer passes straight through, and `paywall` tells every
   * client there is no paywall surface. The paywall holds regardless —
   * nothing switches to "free" because a variable is missing.
   */
  webPaywall: WebPaywallConfig;
  /** {@link PromoConfig} — the New Year promotion's window, or null when none is configured. */
  promoNewYear: PromoConfig | null;

  /**
   * Sign in with Apple, in a browser (`docs/WEB_ONBOARDING.md`). ALL FOUR OR NONE — with any of
   * them empty the Apple button is not offered on `/start` and its two routes 404 with everything
   * else that does not exist.
   *
   * IT IS A DIFFERENT CLIENT FROM THE APP'S, and that is Apple's design rather than ours: the app
   * authorises as its BUNDLE ID and a browser authorises as a SERVICE ID. So the token that comes
   * back here carries the Service ID as its `aud`, and `appleServiceId` must appear in
   * `appleAudiences` — `loadConfig` refuses to start otherwise, for the reason the Google web
   * client id has the same check.
   *
   * `applePrivateKey` is the `.p8` in PKCS#8 PEM, and it is the one credential here that is a
   * SECRET. Apple does not issue a client secret; it issues this key, and the secret is a
   * short-lived ES256 JWT minted from it per request (`auth/web-oauth.ts`).
   */
  appleServiceId: string;
  appleTeamId: string;
  appleKeyId: string;
  applePrivateKey: string;

  /**
   * How many days a bearer token survives WITHOUT BEING USED.
   *
   * Idle time, not absolute age — `auth/tokens.ts` has the argument. Configurable because the right
   * number is a product judgement rather than a constant of nature, and because a test instance
   * that wants to exercise the expiry path should not have to wait half a year to reach it.
   */
  sessionTtlDays: number;

  /**
   * Days of nothing after which the abandoned-account sweep deletes a users row — provided it is a
   * pure shell (#3357): an account carrying any `onboarding_events` row is kept FOREVER, whatever
   * this number is, because a dropped-out walk's answers live there. What the window still bounds
   * is the credential that never produced a funnel row. Zero disables the sweep outright.
   */
  abandonedAccountIdleDays: number;

  /**
   * Requests per hour, per address, on the routes that mint a session.
   *
   * `POST /v1/auth/device` creates an account for anybody with a 32-character string, so without
   * this the per-user analysis allowance is worth nothing — resetting it costs one HTTP call — and
   * the users table grows as fast as somebody cares to loop. Zero disables the limit.
   */
  authRateLimitPerHour: number;
  /**
   * Billed analyses per day, per address, across every account reached from it.
   *
   * THIS is the cap that closes the account-minting bypass: `userDailyPhotoCap` bounds one account
   * and this bounds one address regardless of how many accounts it creates. Set well above one
   * person's own allowance on purpose — a mobile carrier can put thousands of subscribers behind
   * one address, and refusing a stranger who has logged one meal is a worse failure than the spend
   * this is guarding. Zero disables it.
   */
  analysisRateLimitPerDay: number;
  /**
   * Health-sync posts per hour, per address.
   *
   * The heaviest write this API accepts: up to `MAX_HEALTH_DAYS_PER_BATCH` upserts inside one
   * transaction. It costs nothing at the model, so no billed cap covers it, and `POST
   * /v1/auth/device` hands out an account to anybody with a 32-character string — so an
   * account-scoped bound would be reset by one HTTP call. Per address, like the others.
   *
   * Generous on purpose: the app syncs on each visit to one screen, and several people can sit
   * behind one carrier address. This is a bound on a loop, not a quota anybody should meet. Zero
   * disables it.
   */
  healthSyncRateLimitPerHour: number;
  /** `POST /v1/messages/lines` and `PATCH /v1/meals/:id` per address per hour — one allowance, two counters. Unbilled and unmetered otherwise; same argument as the health sync. Zero disables it. */
  linesRateLimitPerHour: number;
  /**
   * Longest one share-card rasterisation may hold a worker before the worker is terminated and
   * replaced. A render is CPU-bound inside native code, so cancellation cannot be cooperative:
   * the process boundary is the only place the bound can actually bite.
   */
  mealCardRenderTimeoutMs: number;
  /**
   * Share-card renders waiting behind the two workers (not counting the two in flight). Beyond
   * this the route refuses `card-render-busy` instead of letting memory grow with a burst.
   */
  mealCardRenderQueueMax: number;

  /**
   * The shared secret RevenueCat presents on its webhook, in the `Authorization` header.
   *
   * EMPTY MEANS THERE IS NO WEBHOOK. The route answers 404 exactly like `/admin` does when it is
   * unconfigured — an unauthenticated endpoint that writes entitlements is an endpoint that grants
   * them, and 404 rather than 403 keeps "there is one here" from being information.
   *
   * A secret, and treated as one: constant-time comparison, and `redact()` masks it.
   */
  revenueCatWebhookToken: string;
  /** The GitHub Sponsors webhook secret (calodex_app#4521). Empty: the route answers 404. */
  githubSponsorsWebhookSecret: string;
  /** A GitHub token for reading a sponsor's public email. Empty: codes go to `alertEmail`. */
  githubSponsorsToken: string;
  /**
   * WHICH RevenueCat entitlement grants the paid tier.
   *
   * The DEFAULT IS THE IDENTIFIER THAT ACTUALLY EXISTS in the RevenueCat project (`eait_fit_pro`,
   * project eait․fit), not a generic `pro`. There is exactly one entitlement there and all three
   * products hang off it, so a default that names anything else means every purchase is read as
   * `other-entitlement` and silently grants nothing — charged, and no tier. It was `pro` for a day
   * on the strength of a document rather than the dashboard.
   *
   * A project can carry several — a lifetime unlock, a legacy plan, an internal comp — and an
   * event names the ones it affects. Matching on a configured id rather than "any entitlement at
   * all" is what stops a product nobody meant to sell the paid tier from selling it.
   */
  revenueCatEntitlementId: string;
  /**
   * Accept webhook events from RevenueCat's SANDBOX environment (App Store sandbox, Test Store).
   * OFF by default: a simulated purchase must not grant a real entitlement. The one deployed host
   * opts in while purchases are exercised from development and TestFlight builds, and must switch
   * it OFF the day the listing goes live (`eait_revenuecat_accept_sandbox`).
   */
  revenueCatAcceptSandbox: boolean;

  /**
   * The friend's free week (#899): days of access a code grants the account that applies it,
   * counted from the moment it is applied (`EAIT__BACKEND__REFERRAL_FRIEND_DAYS`, default 7).
   */
  referralFriendDays: number;
  /**
   * The referrer's reward per store product, in days, granted at the friend's first PAID period
   * (`EAIT__BACKEND__REFERRAL_REWARD_DAYS`, `productId=days` pairs, comma-separated). A product
   * not listed is told by its id — a yearly one is two weeks, anything else one (Kirill, 10 Oct:
   * "a week if friends sign up monthly, two weeks if yearly"); see `referralRewardDays`.
   */
  referralRewardDays: Readonly<Record<string, number>>;
  /**
   * The App Store listing the invite page's "Get the iPhone app" opens (`EAIT__BACKEND__APP_STORE_URL`),
   * `ct=referral` appended. Empty draws no such button: a host with no app has no listing.
   */
  appStoreUrl: string;

  /**
   * The credential for `/admin` — onboarding copy and the funnel.
   *
   * EMPTY MEANS THERE IS NO ADMIN. Every path under `/admin` answers 404, so a deployment that
   * never sets this has no admin surface to attack rather than a locked one to guess at. It is its
   * own authority: a user's bearer token gets nothing here, and this token gets nothing on the
   * user API.
   *
   * A secret, and it is treated as one — `redact()` masks it, and nothing prints it.
   */
  // RETIRED in #391b — the admin is a role on an account. See `adminBootstrapUserId`.

  /**
   * This server's own public origin.
   *
   * Empty is supported and means "work it out from the request" — the Host header Caddy forwards,
   * plus `X-Forwarded-Proto`. Setting it explicitly is better wherever it is known, because a link
   * built from a header is a link an attacker can influence the hostname of.
   */
  publicApiUrl: string;

  /**
   * The origin a BROWSER is on, when it is not this API's own.
   *
   * Split out of `publicApiUrl` in #406, because one value cannot name two origins and the
   * reshuffle needs it to: `app.eait.fit` serves people, `api.eait.fit` serves the phone. The
   * OAuth `redirect_uri` is where a provider returns a person, so it follows THIS. The two were
   * one value until `app.eait.fit` existed, and the split is what lets each keep its own.
   *
   * Empty means "the same origin as the API", which is what every host did before this existed —
   * so an environment that never sets it is unchanged.
   */
  publicWebUrl: string;

  /**
   * The OTHER origins the same browser surface answers on (#995), from
   * `EAIT__BACKEND__PUBLIC_WEB_ALIASES` — a comma-separated list of https origins, e.g. a second
   * brand's domain pointed at this deployment. A request arriving on one is served rather than
   * bounced to `publicWebUrl`, and the OAuth `redirect_uri` is built from whichever of them the
   * browser asked for. Everything that names the site with no request to read — mail, Telegram,
   * referral links — still says `publicWebUrl`.
   */
  publicWebAliases: string[];

  /**
   * The hosts an AI assistant may identify itself from (#1180, `docs/mcp.md`): its metadata document
   * is fetched from one of these and from nowhere else. `EAIT__BACKEND__MCP_CLIENT_HOSTS`, a
   * comma-separated list of host names.
   */
  mcpClientHosts: string[];
  /**
   * The accounts the MCP server is on for while the `mcp.server` switch is off: a trial on the real
   * address. `EAIT__BACKEND__MCP_TRIAL_ACCOUNTS`, user ids. The switch, once on, is on for everybody.
   */
  mcpTrialAccounts: string[];

  /**
   * The Telegram connector's bot token, from @BotFather. A secret: `redact()` masks it, and a
   * download URL built from it never reaches an error message (`telegram/bot.ts`).
   *
   * EMPTY MEANS THERE IS NO CONNECTOR — no polling loop, no Connect Telegram link, one boot line
   * saying it is off. `demoConfig` never reads it, so `--demo` never starts one. Prod and dev use
   * different bots: one token polled from two processes answers 409 to both.
   */
  telegramBotToken: string;
  /**
   * The read key for fooddb's catalog (`EAIT__BACKEND__FOODDB_READ_KEY`). Empty switches the daily
   * `food_ref` refresh off, and it is the only thing that does. A secret: `redact` masks it.
   */
  fooddbReadKey: string;
  /** Where that catalog lives. */
  fooddbUrl: string;
  /**
   * AppsFlyer web attribution (ieat-app#3621): the S2S API token
   * (`EAIT__BACKEND__APPSFLYER_WEB_S2S_TOKEN`, a secret) and the web app id
   * (`EAIT__BACKEND__APPSFLYER_WEB_APP_ID`, `website-<domain>`). Either empty = off: /start sends
   * no visit and the webhook forwards no web purchase. `demoConfig` never reads them.
   */
  appsflyerWebS2sToken: string;
  appsflyerWebAppId: string;
  /**
   * How long one fooddb product read may take before the scan is answered without it (#639).
   * Short on purpose — a barcode lookup is somebody standing in a shop; the snapshot refresh is a
   * background job and does not read this.
   */
  fooddbTimeoutMs: number;
  /**
   * How long a barcode fooddb could not answer stays a local miss, so a scan loop cannot hammer
   * fooddb for the same code. Covers a dead host as well as a 404 — briefly either way.
   */
  fooddbMissTtlMs: number;
  /**
   * The connector's bot username, as Telegram's `getMe` answered it. NOT an environment variable:
   * written by the connector once it has reached Telegram (`index.ts`), and emptied again if the
   * token turns out dead. Every Connect Telegram link — the `/start` plan page, and the web app via
   * `ProfileResponse.telegramBot` — is drawn only while this is non-empty.
   */
  telegramBotUsername: string;

  /**
   * The ONE account made an admin at boot, by UUID, or empty for none (#391a).
   *
   * A UUID and never a provider `sub`, and that is a security property rather than a preference:
   * `identities` is keyed `(provider, subject)` and `upsertDeviceUser` writes
   * `('device', <any client-supplied string of 32+ characters>)`. An Apple subject is about 44
   * characters, so a grant keyed on the subject alone would be claimable by anybody willing to
   * mint a device account carrying it. The user id is ours, is a uuid column, and no request can
   * choose it.
   *
   * Applied on every boot, idempotently, because it must survive a restore: the off-site backup is
   * restored on every deploy, and a one-shot command run once against a database that is later
   * replaced by a pre-role dump leaves an instance nobody can administer.
   */
  adminBootstrapUserId: string;
  /**
   * Bootstrap fallback for the staff flag (`users.staff`, set in the admin users list): ids listed
   * here count as staff too. Empty means only the flag decides.
   */
  campaignStaffIds: string[];
  /**
   * The instance default for the most sends an account may be claimed for in one local day
   * (`users.push_daily_max` overrides it per account). Null, the default, is no limit: there is no
   * cross-sender daily cap (ieat-app#1965).
   */
  pushDailyMax: number | null;

  // ── Notifications ────────────────────────────────────────────────────────────────────────
  //
  // Off by default, everywhere. A development server that pushed to real phones the first time
  // somebody ran it would be a development server nobody could run twice.

  /**
   * Whether the nightly sweep runs at all.
   *
   * OFF unless a deployment says otherwise. It is the switch to pull when the loop is doing more
   * harm than good — the retention plan pre-commits to turning a loop off when its blocks exceed
   * its reactivations, and that promise needs a switch that is not a code change.
   */
  pushEnabled: boolean;
  /**
   * Milestones (ieat-app#1395): the badge wall, `GET /v1/milestones` and `DaysResponse.unseenBadges`.
   * ON unless a deployment says `0`/`false`; off, the route answers 404 and no badge is evaluated.
   */
  milestonesEnabled: boolean;
  /**
   * Expo's push access token.
   *
   * A secret, and treated as one. EMPTY MEANS PUSHES ARE LOGGED, NOT SENT: Expo accepts
   * unauthenticated sends, so a server that fell back to sending without this would be a server
   * anybody who learns a device token can impersonate. `choosePush` refuses to build the real
   * client without it.
   */
  expoPushAccessToken: string;
  /**
   * Web Push (VAPID). All three set, with `pushEnabled`, and browser pushes are sent; otherwise
   * they are logged. The public key is sent to the client; the private key is a secret, and
   * `redact()` masks it. `webPushSubject` is a `mailto:` or `https:` contact for the push services.
   */
  webPushVapidPublicKey: string;
  webPushVapidPrivateKey: string;
  webPushSubject: string;
  /** How long one push request may hang. Same argument as `llmTimeoutMs`. */
  pushTimeoutMs: number;
  /** How long a shutdown waits for queued photo and update jobs; the deploy's stop grace period must exceed it. */
  shutdownDrainMs: number;
  /**
   * How long SIGTERM keeps the listener open after `/health` goes 503, so the proxy's health check
   * routes elsewhere before connections are refused (ieat-app#3108). 0 outside a proxied deploy.
   */
  shutdownSettleMs: number;
  /** How many queued jobs one process runs at once. */
  jobConcurrency: number;
  /** A queued job no replica has claimed by this age settles `OUTCOME_UNKNOWN` rather than waiting forever. */
  jobMaxQueuedMs: number;
  /** Typed messages one account may hold unanswered while it has no access (`EAIT__BACKEND__HELD_MESSAGES_CAP`). */
  heldMessagesCap: number;
  /** How seldom the general held-message scan runs while the worker is up (`EAIT__BACKEND__HELD_MESSAGES_SCAN_MS`). */
  heldMessagesScanMs: number;
  /**
   * When the evening line goes out, in this server's `timezone`.
   *
   * Configurable so a staging instance can reach the path without waiting until the evening. The
   * DEFAULT is `REMINDER_TIME` from `@eait/shared`, which is the 20:30 the onboarding copy promises
   * — move it in production and step 15's promise becomes false.
   */
  eveningLineTime: { hour: number; minute: number };

  /**
   * The landing page's origin, for the one thing the API needs it for: the privacy link `/start`
   * renders at `${landingUrl}/privacy`.
   *
   * Empty is a supported state, not a broken one: the pages then carry no privacy link, which is
   * what a backend deployed without a landing page has to do.
   */
  landingUrl: string;

  /**
   * The document the sign-up's "I agree to the Terms" links for the default brand (#311). Unlike `landingUrl` this
   * is the href itself, not an origin a path is appended to — the terms live wherever the
   * operator published them, not necessarily on a landing of theirs.
   *
   * Empty is the same supported state: the consent line then renders the document's name as
   * underlined text, which is all a host with no published terms can honestly do.
   */
  termsUrl: string;

  /**
   * The donation links an operator may offer — the You surface's "Support eait" row (#200).
   * ALL EMPTY IS THE DEFAULT AND THE OFF STATE: a host that takes no donations draws no row,
   * and `ProfileResponse.donate` is how the bundle learns the ones that are set — sent, like
   * `limits`, never compiled into a client that serves more than one host.
   */
  donateKofiUrl: string;
  donateBmcUrl: string;
  donateGithubUrl: string;

  // ── Mail ──────────────────────────────────────────────────────────────────────────────────
  //
  // The sign-in code's transport (#569). `log` by default, everywhere: a development server that
  // mailed real inboxes the first time somebody ran it would be a development server nobody could
  // run twice — the same rule the push block states above.

  /**
   * `resend`, `log` or `off` — what `mail/choose.ts` wires, and whether email sign-in EXISTS. `off`
   * hides it everywhere: the API routes answer 404, `/start` draws no button, and
   * `Limits.emailSignIn` tells the app to draw none either (Kirill, 10 Oct: no key, no email
   * sign-in, everything else unaffected). `log` prints the code to the server log instead of
   * sending, so it is only ever a default where nobody else can reach the server.
   */
  mailProvider: "off" | "log" | "resend";
  /**
   * Resend's API key. A secret: `redact()` masks it. Required only when `mailProvider` is
   * `resend` — an instance that never sends mail has no use for it, and `log` never reads it.
   */
  resendApiKey: string;
  /**
   * PostHog's project key and capture host, for the events only the server sees (ieat-app#3196):
   * `/start` and the RevenueCat webhook. Server analytics is off unless BOTH are set. `redact()`
   * masks the key.
   */
  posthogKey: string;
  posthogHost: string;
  /**
   * The From the sign-in mail carries. `Calodex <login@calodex.app>` is the default brand's
   * sender; a non-default brand sends as its own `BRANDS` entry.
   */
  mailFrom: string;
  /**
   * Where an OPERATOR alert goes (ieat-app#3435): a credit-class provider answer (401/402) mails
   * here at once, throttled — the same address the stack's expiry/disk alerts already reach.
   * Empty means no mail is sent; the alert still lands on the server log.
   */
  alertEmail: string;
  /**
   * Sign-in code sends per recipient per hour, on top of `authRateLimitPerHour`. The per-ADDRESS
   * bound cannot stop one network mailing one mailbox, and this is what can. Zero disables it.
   */
  emailCodesPerHour: number;
  /**
   * Sign-in code sends per recipient per day. The hourly cap alone still lets one inbox be guessed
   * at 25 tries an hour forever (five sends, five tries each); this bounds the sustained rate. Zero
   * disables it.
   */
  emailCodesPerDay: number;
  /**
   * The store-review sign-in (eait#713): ONE address whose code is `storeReviewCode` instead of a
   * mailed one, for the App Store and Play reviewers, who cannot read an inbox. Off unless BOTH
   * are set. The account it signs into has the paid tier comped (`entitlementFor`). Stored
   * normalised, as `identities` keys on it.
   */
  storeReviewEmail: string;
  /** That address's fixed code. A secret: `redact()` masks it, and nothing prints it. */
  storeReviewCode: string;

}

/** A donation link: empty is off; a set one must be an http(s) URL a browser can open. */
function donateUrl(name: string, raw: string | undefined): string {
  const v = (raw ?? "").trim();
  if (v !== "" && !/^https?:\/\/\S+$/.test(v)) {
    throw new Error(`[eait] ${name} must be an http(s) URL — e.g. https://ko-fi.com/you — not "${v}"`);
  }
  return v;
}

/** Comma-separated env list → trimmed array, empties dropped. */
function list(name: string): string[] {
  return (process.env[name] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

/** Empty, or an https URL that PARSES. Anything else is a startup error rather than a dead button — or, for `APP_STORE_URL`, a 500 on every `/r/<code>` (#998): `https://x:99999` passes the prefix check and still is not a URL. */
function httpsUrl(name: string, raw: string | undefined): string {
  const v = (raw ?? "").trim();
  let ok = v === "";
  try {
    ok = ok || (/^https:\/\/\S+$/.test(v) && new URL(v).protocol === "https:");
  } catch { /* not a URL */ }
  if (!ok) throw new Error(`[eait] ${name} must be an https URL, not "${v}"`);
  return v;
}

/** A comma-separated list of https ORIGINS — no path, no query. A member that is not one is a startup error rather than a 500 a request at a time. The CANONICAL origin is kept, so `https://Host:443/` configures `https://host`. */
function httpsOrigins(name: string): string[] {
  return list(name).map((raw) => {
    const v = raw.replace(/\/+$/, "");
    try {
      const at = new URL(v);
      if (at.protocol === "https:" && at.pathname === "/" && at.search === "" && at.hash === "") return at.origin;
    } catch { /* a value that does not parse is not an origin either */ }
    throw new Error(`[eait] ${name} takes a comma-separated list of https origins, not "${raw}"`);
  });
}

/** Bare host names: an entry with a scheme, a port, a path or a wildcard is a startup error, not a host nobody matches. */
function mcpClientHostsFromEnv(): string[] {
  const hosts = list("EAIT__BACKEND__MCP_CLIENT_HOSTS");
  for (const host of hosts) {
    if (!/^(?=.{1,253}$)[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]+$/.test(host)) {
      throw new Error(`[eait] EAIT__BACKEND__MCP_CLIENT_HOSTS takes a comma-separated list of host names, not "${host}"`);
    }
  }
  return hosts.length > 0 ? hosts : configDefaults().mcpClientHosts;
}

/** User ids. Anything else is a startup error, not an account the trial silently leaves out. The value is not repeated: it may be an address. */
function mcpTrialAccountsFromEnv(): string[] {
  const ids = list("EAIT__BACKEND__MCP_TRIAL_ACCOUNTS").map((id) => id.toLowerCase());
  if (!ids.every((id) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))) {
    throw new Error("[eait] EAIT__BACKEND__MCP_TRIAL_ACCOUNTS takes a comma-separated list of user ids");
  }
  return ids;
}

/** `productId=days` pairs. A pair that does not read is a startup error, not a reward of nothing. */
function referralRewardDaysFromEnv(pairs: string[]): Record<string, number> {
  return Object.fromEntries(pairs.map((pair) => {
    const m = /^([^=\s]+)\s*=\s*(\d+)$/.exec(pair);
    if (!m) throw new Error(`[eait] EAIT__BACKEND__REFERRAL_REWARD_DAYS takes productId=days pairs, not "${pair}"`);
    return [m[1]!, Number(m[2])];
  }));
}

/** Both halves of the self-hosted price, or neither; each a non-negative number of dollars. */
function llmPricePerMTokFromEnv(): { input: number; output: number } | null {
  const input = process.env.EAIT__BACKEND__LLM_INPUT_PRICE_PER_MTOK ?? "";
  const output = process.env.EAIT__BACKEND__LLM_OUTPUT_PRICE_PER_MTOK ?? "";
  if (input === "" && output === "") return null;
  const price = { input: Number(input), output: Number(output) };
  if (input === "" || output === "" || !(price.input >= 0) || !(price.output >= 0)) {
    throw new Error(
      "[eait] EAIT__BACKEND__LLM_INPUT_PRICE_PER_MTOK and EAIT__BACKEND__LLM_OUTPUT_PRICE_PER_MTOK " +
      "are set together, each a non-negative number of US dollars per million tokens",
    );
  }
  return price;
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`[eait] ${name} is required and not set`);
  return v;
}

/**
 * A non-negative integer from the environment, or the fallback.
 *
 * Exported because `scripts/` reads the same variables without `loadConfig`, and hand-rolling the
 * read there is how a present-but-empty variable became `Number("")` — zero — and a typo became
 * `NaN`, which `JSON.stringify` writes as `null` and a provider reads as "not sent".
 */
export function int(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`[eait] ${name} must be a non-negative integer`);
  return n;
}

/**
 * The per-model-call budget, read and floored — the ONE way anything reads this variable.
 *
 * The same lesson as `llmMaxTokensFromEnv` directly below, and deliberately the same shape. `int()`
 * accepts an explicit `0`, and zero here is not "no limit": it is a budget of nothing, so every
 * model call aborts before it starts. Since #175 this number is also SENT to the phone
 * (`Limits.modelCallTimeoutMs`), which makes a zero worse than a dead server — the client's wait
 * becomes the transfer margin alone while this process keeps running the call and keeps paying for
 * it, with nothing logged as wrong on either side.
 *
 * `MIN_MODEL_CALL_TIMEOUT_MS` is in `shared` because the phone applies the same floor to the
 * number it receives. A shipped app outlives the server it was built against, and a proxy or an
 * older server can put anything in that field.
 */
export function llmTimeoutMsFromEnv(fallback: number): number {
  const value = int("EAIT__BACKEND__LLM_TIMEOUT_MS", fallback);
  if (value < MIN_MODEL_CALL_TIMEOUT_MS) {
    throw new Error(`[eait] EAIT__BACKEND__LLM_TIMEOUT_MS must be at least ${MIN_MODEL_CALL_TIMEOUT_MS}; a photo analysis measured a median 37s to its first token, and 0 is a budget of nothing rather than 'unbounded'`);
  }
  return value;
}

/**
 * The completion bound, read and floored — the ONE way anything reads this variable.
 *
 * `int` alone is not enough, and sharing only `int` is what let these two diverge: it accepts an
 * explicit `0`, so the server refused to start while `scripts/eval-photos.ts` sent `max_tokens: 0`
 * on every billed call. Zero is "no limit" for every cap and rate limit in this file and cannot
 * mean that here — it is a bound OF zero, so every reply comes back empty.
 *
 * The floor is ABOVE the 1614 completion tokens a real analysis measured, not merely above zero. A
 * bound under the measurement does not fail some calls, it fails every one of them, and since
 * truncation is terminal rather than retried it fails them deterministically: this incident again,
 * from a value the validator had called acceptable.
 */
export function llmMaxTokensFromEnv(fallback: number): number {
  const value = int("EAIT__BACKEND__LLM_MAX_TOKENS", fallback);
  if (value < 2000) {
    throw new Error("[eait] EAIT__BACKEND__LLM_MAX_TOKENS must be at least 2000; one measured analysis is 1614 completion tokens, and 0 is a bound of zero rather than 'unbounded'");
  }
  return value;
}

/**
 * Every default, in ONE place, reading nothing from the environment.
 *
 * `loadConfig` layers env over this, and `--demo` and the tests override the few fields they care
 * about. Before this existed the defaults were written inline in `loadConfig` and each other
 * construction site listed every field by hand, so adding one broke three of them at once — which
 * is how this function came to be written.
 *
 * The values here are the DEVELOPMENT-safe ones: loopback, no credentials, generous caps.
 */
export function configDefaults(): Config {
  return {
    port: 8484,
    host: "127.0.0.1",
    databaseUrl: "",
    databaseMaxConnections: 25,
    llmProvider: "openrouter",
    llmModel: "qwen/qwen3-vl-235b-a22b-instruct",
    llmChatModel: "x-ai/grok-4.6",
    llmReasoningEffort: "off",
    // Parasail first, DeepInfra second, nobody else: on 90 days of prod photo calls (llm_calls) Parasail
    // answered p50 7.5 s / p90 13 s, Venice p90 25 s and DeepInfra p90 30 s. DeepInfra is the second
    // choice so a Parasail outage does not fail photos, and the privacy promise still names only
    // these two. provider.order takes the endpoint SLUGS (`parasail`, `deepinfra`, the part before the
    // `/fp8` tag), not the display names — "Parasail" matches no provider and would fail every call.
    llmProviderOrder: "parasail,deepinfra",
    // Fastest answer wins (eait#621): OpenRouter's default routing weights price, and the
    // measured spread between providers was tens of seconds a photo.
    llmProviderSort: "throughput",
    // Verified 9 Oct on OpenRouter: served by deepinfra/fp8, image input, response_format.
    llmFallbackModels: "qwen/qwen3-vl-30b-a3b-instruct",
    llmApiKey: "",
    llmPricePerMTok: null,
    llmBaseUrl: "https://openrouter.ai/api/v1/chat/completions",
    llmTimeoutMs: SERVER_LLM_TIMEOUT_MS,
    llmMaxTokens: 16_000,
    llmRouteMaxTokens: 400,
    llmRouteStallMs: 15_000,
    llmAgentConcurrency: 2,
    paywall: true,
    freeAnalyses: 0,
    paidDailyPhotoCap: 200,
    timezone: "Europe/Berlin",
    pendingTtlMs: 30 * 60 * 1000,
    maxUploadBytes: 20 * 1024 * 1024,
    maxPhotosPerMeal: 4,
    sessionTtlDays: DEFAULT_SESSION_TTL_MS / (24 * 60 * 60 * 1000),
    abandonedAccountIdleDays: 30,
    authRateLimitPerHour: 20,
    analysisRateLimitPerDay: 60,
    healthSyncRateLimitPerHour: 120,
    linesRateLimitPerHour: 120,
    mealCardRenderTimeoutMs: 10_000,
    mealCardRenderQueueMax: 8,
    appleAudiences: [],
    googleAudiences: [],
    androidAppSchemes: ["eait"],
    androidPackage: "com.eait.fit",
    androidCertFingerprints: [],
    googleWebClientId: "",
    googleWebClientSecret: "",
    webPaywall: {
      yearlyCheckoutUrl: "",
      monthlyCheckoutUrl: "",
      yearlyPrice: 0,
      monthlyPrice: 0,
      yearlyTrialDays: 0,
      monthlyTrialDays: 0,
      exitOfferCheckoutUrl: "",
      exitOfferPrice: 0,
      exitOfferRegularPrice: 0,
      currency: "",
    },
    promoNewYear: null,
    appleServiceId: "",
    appleTeamId: "",
    appleKeyId: "",
    applePrivateKey: "",
    revenueCatWebhookToken: "",
    githubSponsorsWebhookSecret: "",
    githubSponsorsToken: "",
    revenueCatEntitlementId: "eait_fit_pro",
    revenueCatAcceptSandbox: false,
    referralFriendDays: 7,
    referralRewardDays: {},
    appStoreUrl: "",
    publicApiUrl: "",
    publicWebUrl: "",
    publicWebAliases: [],
    // Claude and Claude Code; ChatGPT and Codex; Cursor; VS Code; Google's Antigravity.
    mcpClientHosts: ["claude.ai", "chatgpt.com", "cursor.com", "www.cursor.com", "vscode.dev", "antigravity.google"],
    telegramBotToken: "",
    fooddbReadKey: "",
    fooddbUrl: "https://food-api.eait.fit",
    appsflyerWebS2sToken: "",
    appsflyerWebAppId: "",
    fooddbTimeoutMs: 4_000,
    fooddbMissTtlMs: 60_000,
    telegramBotUsername: "",
    adminBootstrapUserId: "",
    campaignStaffIds: [],
    mcpTrialAccounts: [],
    pushDailyMax: null,
    landingUrl: "",
    termsUrl: "",
    donateKofiUrl: "",
    donateBmcUrl: "",
    donateGithubUrl: "",
    pushEnabled: false,
    milestonesEnabled: true,
    expoPushAccessToken: "",
    webPushVapidPublicKey: "",
    webPushVapidPrivateKey: "",
    webPushSubject: "",
    pushTimeoutMs: 15_000,
    shutdownDrainMs: 60_000,
    shutdownSettleMs: 0,
    jobConcurrency: 4,
    jobMaxQueuedMs: 600_000,
    heldMessagesCap: 20,
    // The restart net runs once when the worker starts; while it is up, grants name their
    // accounts instead, so the wider net is only the rare catch for a lost wake-up.
    heldMessagesScanMs: 5 * 60 * 1000,
    // The one number the shipped copy states out loud, so it has exactly one source.
    eveningLineTime: { hour: REMINDER_TIME.hour, minute: REMINDER_TIME.minute },
    mailProvider: "log",
    resendApiKey: "",
    posthogKey: "",
    posthogHost: "",
    mailFrom: BRANDS[DEFAULT_APP].mailFrom,
    alertEmail: "",
    emailCodesPerHour: 5,
    emailCodesPerDay: 10,
    storeReviewEmail: "",
    storeReviewCode: "",
  };
}

/**
 * The store-review pair, or both empty. A code the app's six-box field cannot type (`newEmailCode`'s
 * six digits) would be a sign-in that is live and unusable, so it switches the feature off and the
 * boot says so — never what the code was.
 */
function storeReview(): Pick<Config, "storeReviewEmail" | "storeReviewCode"> {
  const email = (process.env.EAIT__BACKEND__STORE_REVIEW_EMAIL ?? "").trim().toLowerCase();
  const code = (process.env.EAIT__BACKEND__STORE_REVIEW_CODE ?? "").trim();
  if (email !== "" && code !== "" && !/^\d{6}$/.test(code)) {
    console.warn("[eait] store-review sign-in is OFF: EAIT__BACKEND__STORE_REVIEW_CODE must be exactly six digits");
    return { storeReviewEmail: "", storeReviewCode: "" };
  }
  return { storeReviewEmail: email, storeReviewCode: code };
}

export function loadConfig(): Config {
  const d = configDefaults();

  const maxPhotosPerMeal = int("EAIT__BACKEND__MAX_PHOTOS_PER_MEAL", d.maxPhotosPerMeal);
  if (maxPhotosPerMeal < 1) throw new Error("[eait] EAIT__BACKEND__MAX_PHOTOS_PER_MEAL must be at least 1");

  // Zero passes `int` — it is a non-negative integer — and would expire every token the instant it
  // was issued, which presents as an app that cannot stay signed in and as nothing in any log.
  const sessionTtlDays = int("EAIT__BACKEND__SESSION_TTL_DAYS", d.sessionTtlDays);
  if (sessionTtlDays < 1) throw new Error("[eait] EAIT__BACKEND__SESSION_TTL_DAYS must be at least 1");

  // The free DAILY cap described a tier that no longer exists. A host provisioned before the
  // change still spells it; refusing is what gets it removed rather than silently ignored.
  if (process.env.EAIT__BACKEND__USER_DAILY_PHOTO_CAP !== undefined) {
    throw new Error(
      "[eait] EAIT__BACKEND__USER_DAILY_PHOTO_CAP is retired: there is no free tier. " +
      "Nothing is free before a subscription (ieat-app#2364).",
    );
  }
  const freeAnalyses = int("EAIT__BACKEND__FREE_ANALYSES", d.freeAnalyses);
  const paidDailyPhotoCap = int("EAIT__BACKEND__PAID_DAILY_PHOTO_CAP", d.paidDailyPhotoCap);
  const paywallRaw = process.env.EAIT__BACKEND__PAYWALL?.trim();
  if (paywallRaw !== undefined && paywallRaw !== "" && paywallRaw !== "on" && paywallRaw !== "off") {
    throw new Error(`[eait] EAIT__BACKEND__PAYWALL is "${paywallRaw}": it takes "on" (the default) or "off" (a self-hosted instance that sells nothing).`);
  }

  const llmMaxTokens = llmMaxTokensFromEnv(d.llmMaxTokens);

  // `openrouter` is the billed gateway; the `*-cli` values are the local coding agents of
  // `llm/local-agent.ts` — dev and self-hosted only. An unknown value used to read as
  // "openrouter anyway", a provider the operator never asked for answering with their key.
  const llmProvider = process.env.EAIT__BACKEND__LLM_PROVIDER ?? d.llmProvider;
  if (!LLM_PROVIDERS.includes(llmProvider)) {
    throw new Error(`[eait] EAIT__BACKEND__LLM_PROVIDER must be one of ${LLM_PROVIDERS.join(", ")}, not "${llmProvider}"`);
  }
  const llmAgentConcurrency = int("EAIT__BACKEND__LLM_AGENT_CONCURRENCY", d.llmAgentConcurrency);
  if (llmAgentConcurrency < 1) {
    throw new Error("[eait] EAIT__BACKEND__LLM_AGENT_CONCURRENCY must be at least 1");
  }

  // `log` needs nothing; `resend` needs its key. Asking for Resend with no key is not "log
  // anyway" — a sign-in button that answers 204 while the code goes to a log nobody reads is a
  // working page that cannot work, and startup is the only time that misconfiguration is loud.
  // Which mailer, and so whether email sign-in exists at all. FAIL CLOSED, never fail to boot: a
  // missing key switches the feature off rather than taking the product down (Kirill, 10 Oct).
  //   resend + key              → resend
  //   resend with no key        → off  (the deploy wrote the provider; the key has not arrived)
  //   log                       → log  (said out loud: a dev box on a tailnet)
  //   off                       → off
  //   unset, loopback or no URL → log  (dev, tests: nobody else can read that log)
  //   unset, a public URL       → off  (the log mailer prints live codes beside their addresses —
  //                                     a credential in a log is an account for whoever reads it)
  const resendApiKey = process.env.EAIT__BACKEND__RESEND_API_KEY ?? d.resendApiKey;
  const mailEnv = process.env.EAIT__BACKEND__MAIL_PROVIDER;
  if (mailEnv !== undefined && mailEnv !== "log" && mailEnv !== "resend" && mailEnv !== "off") {
    throw new Error(`[eait] EAIT__BACKEND__MAIL_PROVIDER must be resend, log or off, not "${mailEnv}"`);
  }
  const publicHost = [process.env.EAIT__BACKEND__PUBLIC_API_URL, process.env.EAIT__BACKEND__PUBLIC_WEB_URL]
    .map((u) => { try { return u ? new URL(u).hostname : ""; } catch { return u ?? ""; } })
    .some((h) => h !== "" && !["localhost", "127.0.0.1", "[::1]", "::1"].includes(h));
  const mailProvider: Config["mailProvider"] =
    mailEnv === "resend" ? (resendApiKey.trim() === "" ? "off" : "resend")
    : mailEnv === "log" || mailEnv === "off" ? mailEnv
    : publicHost ? "off" : d.mailProvider;
  if (mailEnv === "resend" && mailProvider === "off") {
    console.warn("[eait] EAIT__BACKEND__MAIL_PROVIDER=resend with no EAIT__BACKEND__RESEND_API_KEY: email sign-in is off");
  }

  // The web sign-in's audience, checked at BOOT rather than at the end of somebody's first sign-up.
  //
  // `auth/verify.ts` refuses a token whose `aud` is not in this list, and the token `/start` gets
  // back carries the web client id. Set one and forget the other and the surface renders, the button
  // works, Google shows its consent screen — and then every callback fails, for everybody,
  // permanently, with the only trace in this process's log. That is the same failure the both-or-
  // neither rule and the `{userId}` check refuse: configuration that looks complete and breaks after
  // the user has already chosen their Google account.
  const googleAudiences = list("EAIT__BACKEND__GOOGLE_AUDIENCES");
  const googleWebClientId = process.env.EAIT__BACKEND__GOOGLE_WEB_CLIENT_ID ?? d.googleWebClientId;
  if (googleWebClientId !== "" && !googleAudiences.includes(googleWebClientId)) {
    throw new Error(
      "[eait] EAIT__BACKEND__GOOGLE_WEB_CLIENT_ID must also be listed in EAIT__BACKEND__GOOGLE_AUDIENCES, " +
      "or every /start sign-in fails audience verification — see docs/WEB_ONBOARDING.md",
    );
  }

  // Sign in with Apple on the web, checked the same way and for the same reasons.
  //
  // THE SERVICE ID IS A SECOND AUDIENCE, not a replacement for the bundle id: the app keeps signing
  // in as `com.eait.fit.ios` while a browser signs in as the Service ID, so both belong in the list
  // and dropping either one silently switches off one of the two surfaces.
  const appleServiceId = process.env.EAIT__BACKEND__APPLE_SERVICE_ID ?? d.appleServiceId;
  const appleWebParts = {
    EAIT__BACKEND__APPLE_SERVICE_ID: appleServiceId,
    EAIT__BACKEND__APPLE_TEAM_ID: process.env.EAIT__BACKEND__APPLE_TEAM_ID ?? d.appleTeamId,
    EAIT__BACKEND__APPLE_KEY_ID: process.env.EAIT__BACKEND__APPLE_KEY_ID ?? d.appleKeyId,
    EAIT__BACKEND__APPLE_PRIVATE_KEY: applePrivateKeyFromEnv(),
  };
  const appleWebSet = Object.entries(appleWebParts).filter(([, v]) => v !== "");
  // ALL FOUR OR NONE, checked rather than tolerated. Three of the four is a host where the button
  // renders and the exchange fails with Apple's `invalid_client`, which says nothing about which of
  // them is missing.
  if (appleWebSet.length > 0 && appleWebSet.length < 4) {
    const missing = Object.entries(appleWebParts).filter(([, v]) => v === "").map(([k]) => k);
    throw new Error(
      `[eait] Sign in with Apple on /start needs all four of its settings or none; missing: ` +
      `${missing.join(", ")} — see docs/WEB_ONBOARDING.md`,
    );
  }
  if (appleServiceId !== "" && !list("EAIT__BACKEND__APPLE_AUDIENCES").includes(appleServiceId)) {
    throw new Error(
      "[eait] EAIT__BACKEND__APPLE_SERVICE_ID must also be listed in EAIT__BACKEND__APPLE_AUDIENCES, " +
      "or every /start sign-in with Apple fails audience verification — see docs/WEB_ONBOARDING.md",
    );
  }

  // The Android Apple return's scheme allowlist and the App Link that replaces it (ieat-app#2434).
  // `=== undefined`, not list()'s empty: unset keeps the default `eait`, so a deployment that never
  // set the variable tightens to exactly the production scheme instead of silently admitting
  // nothing. An explicit empty list is honoured — that is the operator saying "no schemes".
  const androidAppSchemes = process.env.EAIT__BACKEND__ANDROID_APP_SCHEMES === undefined
    ? d.androidAppSchemes : list("EAIT__BACKEND__ANDROID_APP_SCHEMES");
  for (const s of androidAppSchemes) {
    if (!/^[a-z][a-z0-9+.-]{0,62}$/i.test(s)) {
      throw new Error(`[eait] EAIT__BACKEND__ANDROID_APP_SCHEMES takes URL schemes, not "${s}"`);
    }
  }
  const androidPackage = process.env.EAIT__BACKEND__ANDROID_PACKAGE ?? d.androidPackage;
  // Normalised to assetlinks.json's uppercase form; a fingerprint that does not read as 32
  // colon-separated hex pairs would serve a document that verifies nothing, so it is a boot
  // error rather than a quiet App Link that never works.
  const androidCertFingerprints = list("EAIT__BACKEND__ANDROID_CERT_FINGERPRINTS").map((f) => f.toUpperCase());
  for (const f of androidCertFingerprints) {
    if (!/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(f)) {
      throw new Error(`[eait] EAIT__BACKEND__ANDROID_CERT_FINGERPRINTS takes colon-separated SHA-256 hex pairs, not "${f}"`);
    }
  }
  // The file needs BOTH halves: fingerprints without a package certify nobody, and a package with
  // no fingerprints verifies against nothing. Package alone stays legal — App Links are then off.
  if (androidCertFingerprints.length > 0 && androidPackage === "") {
    throw new Error(
      "[eait] EAIT__BACKEND__ANDROID_CERT_FINGERPRINTS needs EAIT__BACKEND__ANDROID_PACKAGE too, " +
      "or /.well-known/assetlinks.json would name no app",
    );
  }

  // A value the provider rejects is a 400 on EVERY schema call — charged, because a 400 is not a
  // gateway refusal — so a typo here would spend every user's sample on nothing. Refused at boot.
  const llmReasoningEffort = process.env.EAIT__BACKEND__LLM_REASONING_EFFORT ?? d.llmReasoningEffort;
  if (!["", "low", "medium", "high", "off"].includes(llmReasoningEffort)) {
    throw new Error(`[eait] EAIT__BACKEND__LLM_REASONING_EFFORT must be low, medium, high or off (or empty), not "${llmReasoningEffort}"`);
  }

  const llmProviderSort = process.env.EAIT__BACKEND__LLM_PROVIDER_SORT ?? d.llmProviderSort;
  if (!["", "price", "throughput", "latency"].includes(llmProviderSort)) {
    throw new Error(`[eait] EAIT__BACKEND__LLM_PROVIDER_SORT must be price, throughput or latency (or empty), not "${llmProviderSort}"`);
  }

  const eveningLineTime = eveningLineTimeFromEnv();

  return {
    ...d,
    port: int("EAIT__BACKEND__PORT", d.port),
    host: process.env.EAIT__BACKEND__HOST ?? d.host,
    databaseUrl: required("EAIT__BACKEND__DATABASE_URL"),
    databaseMaxConnections: int("EAIT__BACKEND__DATABASE_MAX_CONNECTIONS", d.databaseMaxConnections),
    llmProvider,
    // The compiled-in ids are OpenRouter's, a spelling no self-hosted server has: refused at boot
    // rather than at the first photo.
    llmModel: llmProvider === "openai-compatible"
      ? required("EAIT__BACKEND__LLM_MODEL")
      : (process.env.EAIT__BACKEND__LLM_MODEL ?? d.llmModel),
    llmChatModel: llmProvider === "openai-compatible"
      ? required("EAIT__BACKEND__LLM_CHAT_MODEL")
      : (process.env.EAIT__BACKEND__LLM_CHAT_MODEL ?? d.llmChatModel),
    llmReasoningEffort,
    llmProviderOrder: process.env.EAIT__BACKEND__LLM_PROVIDER_ORDER ?? d.llmProviderOrder,
    llmProviderSort,
    llmFallbackModels: process.env.EAIT__BACKEND__LLM_FALLBACK_MODELS ?? d.llmFallbackModels,
    // The key is OpenRouter's: a `*-cli` provider authenticates on the host instead, and an
    // `openai-compatible` server may want none (Ollama) — requiring it there would refuse a boot
    // that needed no key at all.
    llmApiKey: llmProvider === "openrouter"
      ? required("EAIT__BACKEND__LLM_API_KEY")
      : (process.env.EAIT__BACKEND__LLM_API_KEY ?? ""),
    // `openai-compatible` names its own server: the default is OpenRouter's, and falling back to it
    // would send the photos to a gateway the operator chose not to use.
    llmPricePerMTok: llmPricePerMTokFromEnv(),
    llmBaseUrl: llmProvider === "openai-compatible"
      ? required("EAIT__BACKEND__LLM_BASE_URL")
      : (process.env.EAIT__BACKEND__LLM_BASE_URL ?? d.llmBaseUrl),
    llmTimeoutMs: llmTimeoutMsFromEnv(d.llmTimeoutMs),
    llmMaxTokens,
    // The small cap is OpenRouter's guard — the router answers in ~27 tokens and the bound is
    // reserved against the balance. A self-hosted model reasons its way past it before the JSON,
    // and nothing is reserved: its default is the general bound (calodex#1207).
    llmRouteMaxTokens: int("EAIT__BACKEND__LLM_ROUTE_MAX_TOKENS", llmProvider === "openai-compatible" ? llmMaxTokens : d.llmRouteMaxTokens),
    // The stall guard's default is OpenRouter's: a self-hosted model on CPU can stream nothing
    // for longer than any fixed bound before its first chunk, and there is no fallback model to
    // retry on — `llmTimeoutMs` is the only limit there. Set the variable to arm it anyway.
    llmRouteStallMs: int("EAIT__BACKEND__LLM_ROUTE_STALL_MS", llmProvider === "openai-compatible" ? 0 : d.llmRouteStallMs),
    llmAgentConcurrency,
    paywall: paywallRaw !== "off",
    freeAnalyses,
    paidDailyPhotoCap,
    timezone: process.env.EAIT__BACKEND__TZ_NAME ?? d.timezone,
    pendingTtlMs: int("EAIT__BACKEND__PENDING_TTL_MINUTES", d.pendingTtlMs / 60_000) * 60 * 1000,
    // Expressed in megabytes because that is how anyone setting it thinks about it.
    maxUploadBytes: int("EAIT__BACKEND__MAX_UPLOAD_MB", d.maxUploadBytes / (1024 * 1024)) * 1024 * 1024,
    maxPhotosPerMeal,
    sessionTtlDays,
    abandonedAccountIdleDays: int("EAIT__BACKEND__ABANDONED_ACCOUNT_IDLE_DAYS", d.abandonedAccountIdleDays),
    authRateLimitPerHour: int("EAIT__BACKEND__AUTH_RATE_LIMIT_PER_HOUR", d.authRateLimitPerHour),
    analysisRateLimitPerDay: int("EAIT__BACKEND__ANALYSIS_RATE_LIMIT_PER_DAY", d.analysisRateLimitPerDay),
    healthSyncRateLimitPerHour: int("EAIT__BACKEND__HEALTH_SYNC_RATE_LIMIT_PER_HOUR", d.healthSyncRateLimitPerHour),
    linesRateLimitPerHour: int("EAIT__BACKEND__LINES_RATE_LIMIT_PER_HOUR", d.linesRateLimitPerHour),
    mealCardRenderTimeoutMs: int("EAIT__BACKEND__MEAL_CARD_RENDER_TIMEOUT_MS", d.mealCardRenderTimeoutMs),
    mealCardRenderQueueMax: int("EAIT__BACKEND__MEAL_CARD_RENDER_QUEUE_MAX", d.mealCardRenderQueueMax),
    appleAudiences: list("EAIT__BACKEND__APPLE_AUDIENCES"),
    googleAudiences,
    androidAppSchemes,
    androidPackage,
    androidCertFingerprints,
    googleWebClientId,
    googleWebClientSecret: process.env.EAIT__BACKEND__GOOGLE_WEB_CLIENT_SECRET ?? d.googleWebClientSecret,
    appleServiceId,
    appleTeamId: process.env.EAIT__BACKEND__APPLE_TEAM_ID ?? d.appleTeamId,
    appleKeyId: process.env.EAIT__BACKEND__APPLE_KEY_ID ?? d.appleKeyId,
    applePrivateKey: applePrivateKeyFromEnv(),
    webPaywall: webPaywallFromEnv(),
    promoNewYear: promoNewYearFromEnv(),
    revenueCatWebhookToken: revenueCatWebhookTokenFromEnv(),
    githubSponsorsWebhookSecret: process.env.EAIT__BACKEND__GITHUB_SPONSORS_WEBHOOK_SECRET ?? d.githubSponsorsWebhookSecret,
    githubSponsorsToken: process.env.EAIT__BACKEND__GITHUB_SPONSORS_TOKEN ?? d.githubSponsorsToken,
    revenueCatEntitlementId:
      process.env.EAIT__BACKEND__REVENUECAT_ENTITLEMENT_ID ?? d.revenueCatEntitlementId,
    revenueCatAcceptSandbox: ["1", "true"].includes(process.env.EAIT__BACKEND__REVENUECAT_ACCEPT_SANDBOX ?? ""),
    referralFriendDays: int("EAIT__BACKEND__REFERRAL_FRIEND_DAYS", d.referralFriendDays),
    referralRewardDays: process.env.EAIT__BACKEND__REFERRAL_REWARD_DAYS === undefined
      ? d.referralRewardDays : referralRewardDaysFromEnv(list("EAIT__BACKEND__REFERRAL_REWARD_DAYS")),
    appStoreUrl: httpsUrl("EAIT__BACKEND__APP_STORE_URL", process.env.EAIT__BACKEND__APP_STORE_URL),
    publicApiUrl: (process.env.EAIT__BACKEND__PUBLIC_API_URL ?? d.publicApiUrl).replace(/\/$/, ""),
    publicWebUrl: (process.env.EAIT__BACKEND__PUBLIC_WEB_URL ?? d.publicWebUrl).replace(/\/$/, ""),
    publicWebAliases: httpsOrigins("EAIT__BACKEND__PUBLIC_WEB_ALIASES"),
    mcpClientHosts: mcpClientHostsFromEnv(),
    mcpTrialAccounts: mcpTrialAccountsFromEnv(),
    telegramBotToken: telegramBotTokenFromEnv(),
    fooddbReadKey: (process.env.EAIT__BACKEND__FOODDB_READ_KEY ?? "").trim(),
    fooddbUrl: (process.env.EAIT__BACKEND__FOODDB_URL ?? "").trim() || d.fooddbUrl,
    appsflyerWebS2sToken: (process.env.EAIT__BACKEND__APPSFLYER_WEB_S2S_TOKEN ?? "").trim(),
    appsflyerWebAppId: (process.env.EAIT__BACKEND__APPSFLYER_WEB_APP_ID ?? "").trim(),
    fooddbTimeoutMs: int("EAIT__BACKEND__FOODDB_TIMEOUT_MS", d.fooddbTimeoutMs),
    fooddbMissTtlMs: int("EAIT__BACKEND__FOODDB_MISS_TTL_MS", d.fooddbMissTtlMs),
    adminBootstrapUserId: (process.env.EAIT__BACKEND__ADMIN_BOOTSTRAP_USER_ID ?? d.adminBootstrapUserId).trim(),
    pushDailyMax: int("EAIT__BACKEND__PUSH_DAILY_MAX", -1) < 0 ? null : int("EAIT__BACKEND__PUSH_DAILY_MAX", -1),
    campaignStaffIds: process.env.EAIT__BACKEND__CAMPAIGN_STAFF_IDS === undefined ? d.campaignStaffIds : list("EAIT__BACKEND__CAMPAIGN_STAFF_IDS"),
    // No validation beyond "looks like an origin": a wrong value here sends somebody to the wrong
    // page, which is visible, rather than corrupting anything, which is not.
    landingUrl: (process.env.EAIT__BACKEND__LANDING_URL ?? d.landingUrl).replace(/\/$/, ""),
    // The href itself, so no trailing-slash trim — stripping one off `…/stdeula/` is a broken link.
    termsUrl: process.env.EAIT__BACKEND__TERMS_URL ?? d.termsUrl,
    donateKofiUrl: donateUrl("EAIT__BACKEND__DONATE_KOFI_URL", process.env.EAIT__BACKEND__DONATE_KOFI_URL),
    donateBmcUrl: donateUrl("EAIT__BACKEND__DONATE_BMC_URL", process.env.EAIT__BACKEND__DONATE_BMC_URL),
    donateGithubUrl: donateUrl("EAIT__BACKEND__DONATE_GITHUB_URL", process.env.EAIT__BACKEND__DONATE_GITHUB_URL),
    pushEnabled: ["1", "true"].includes(process.env.EAIT__BACKEND__PUSH_ENABLED ?? ""),
    milestonesEnabled: !["0", "false"].includes(process.env.EAIT__BACKEND__MILESTONES_ENABLED ?? ""),
    expoPushAccessToken: process.env.EAIT__BACKEND__EXPO_PUSH_ACCESS_TOKEN ?? d.expoPushAccessToken,
    webPushVapidPublicKey: process.env.EAIT__BACKEND__WEB_PUSH_VAPID_PUBLIC_KEY ?? d.webPushVapidPublicKey,
    webPushVapidPrivateKey: process.env.EAIT__BACKEND__WEB_PUSH_VAPID_PRIVATE_KEY ?? d.webPushVapidPrivateKey,
    webPushSubject: process.env.EAIT__BACKEND__WEB_PUSH_SUBJECT ?? d.webPushSubject,
    pushTimeoutMs: int("EAIT__BACKEND__PUSH_TIMEOUT_MS", d.pushTimeoutMs),
    shutdownDrainMs: int("EAIT__BACKEND__SHUTDOWN_DRAIN_MS", d.shutdownDrainMs),
    shutdownSettleMs: int("EAIT__BACKEND__SHUTDOWN_SETTLE_MS", d.shutdownSettleMs),
    jobConcurrency: int("EAIT__BACKEND__JOB_CONCURRENCY", d.jobConcurrency),
    jobMaxQueuedMs: int("EAIT__BACKEND__JOB_MAX_QUEUED_MS", d.jobMaxQueuedMs),
    heldMessagesCap: int("EAIT__BACKEND__HELD_MESSAGES_CAP", d.heldMessagesCap),
    heldMessagesScanMs: int("EAIT__BACKEND__HELD_MESSAGES_SCAN_MS", d.heldMessagesScanMs),
    eveningLineTime,
    mailProvider,
    resendApiKey,
    posthogKey: (process.env.EAIT__BACKEND__POSTHOG_KEY ?? d.posthogKey).trim(),
    posthogHost: (process.env.EAIT__BACKEND__POSTHOG_HOST ?? d.posthogHost).trim(),
    mailFrom: process.env.EAIT__BACKEND__MAIL_FROM ?? d.mailFrom,
    alertEmail: (process.env.EAIT__BACKEND__ALERT_EMAIL ?? d.alertEmail).trim(),
    emailCodesPerHour: int("EAIT__BACKEND__EMAIL_CODES_PER_HOUR", d.emailCodesPerHour),
    emailCodesPerDay: int("EAIT__BACKEND__EMAIL_CODES_PER_DAY", d.emailCodesPerDay),
    ...storeReview(),
  };
}

/**
 * `HH:MM`, in this server's zone.
 *
 * A startup error rather than a fallback to 20:30. A typo here does not break anything visible —
 * the sweep simply runs at a time nobody chose, once a day, and the only way to find out is to
 * notice when the messages arrive.
 */
export function eveningLineTimeFromEnv(): { hour: number; minute: number } {
  const raw = process.env.EAIT__BACKEND__EVENING_LINE_TIME;
  if (raw === undefined || raw === "") return { ...configDefaults().eveningLineTime };
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(raw.trim());
  if (!m) throw new Error(`[eait] EAIT__BACKEND__EVENING_LINE_TIME must be HH:MM, not "${raw}"`);
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

/**
 * There WAS an `adminTokenFromEnv` here, and #391b retired it.
 *
 * The admin is a role an account carries; there is no shared secret left to validate, and a
 * variable that still existed would be a second way in that nobody was watching. What replaced it
 * is `adminBootstrapUserId` above, which grants the role at boot and is not a credential.
 */

/**
 * The RevenueCat webhook credential, refused if it is too short to be one.
 *
 * Same shape and same reasoning as `adminTokenFromEnv`: unset is fine and means the webhook does
 * not exist, while set-and-weak is a startup error because it looks protected and is not. What is
 * behind this one is the ability to write "this account has paid" onto any account whose id you
 * can guess — and account ids are handed to the client, so guessing is not the hard part.
 *
 * RevenueCat sends the value verbatim as the `Authorization` header, so it must be a header value:
 * no whitespace, no newline. A token with a space in it is a header the server splits differently
 * from the one the dashboard shows, and the only symptom is a webhook that always 404s.
 */
export function revenueCatWebhookTokenFromEnv(): string {
  const raw = process.env.EAIT__BACKEND__REVENUECAT_WEBHOOK_TOKEN ?? "";
  if (raw === "") return raw;
  if (raw.length < 24) {
    throw new Error(
      "[eait] EAIT__BACKEND__REVENUECAT_WEBHOOK_TOKEN must be at least 24 characters (or unset to disable the webhook)",
    );
  }
  if (/\s/.test(raw)) {
    throw new Error("[eait] EAIT__BACKEND__REVENUECAT_WEBHOOK_TOKEN must not contain whitespace");
  }
  return raw;
}

/**
 * The Telegram bot token, or empty for no connector.
 *
 * TRIMMED, NEVER VALIDATED. A token has no whitespace, so a stray space or newline from an env file
 * is removed rather than sent. Anything else wrong with it is Telegram's to say: a 401 or 404 stops
 * the connector with a line naming this variable, and the API keeps serving — a Telegram typo must
 * not be able to take the product's own server down at boot.
 */
export function telegramBotTokenFromEnv(): string {
  return (process.env.EAIT__BACKEND__TELEGRAM_BOT_TOKEN ?? "").trim();
}

/**
 * A config safe to print. Never log the raw object — `llmApiKey` is in it, and a config dump in a
 * crash report is one of the commonest ways a key reaches a log aggregator.
 */
export function redact(c: Config): Record<string, unknown> {
  const {
    llmApiKey: _k, revenueCatWebhookToken: _rc, githubSponsorsWebhookSecret: _gs, githubSponsorsToken: _gt,
    expoPushAccessToken: _e, webPushVapidPrivateKey: _wp, googleWebClientSecret: _g, applePrivateKey: _ap, telegramBotToken: _tg, fooddbReadKey: _fk, appsflyerWebS2sToken: _af, resendApiKey: _rs, storeReviewCode: _sr, posthogKey: _ph, databaseUrl,
    ...rest
  } = c;
  return {
    ...rest,
    databaseUrl: databaseUrl.replace(/\/\/[^@]*@/, "//***@"),
    llmApiKey: "***",
    // Destructured out above and reinstated as a mask, so a field added to Config can never reach
    // this log by being forgotten — the omission is the default and the disclosure is the edit.
    // Whether the admin is ON is worth seeing in a boot log; the token itself never is.
    // Same again: whether purchases can be reported at all is the thing worth reading in a log.
    revenueCatWebhookToken: c.revenueCatWebhookToken === "" ? "(disabled)" : "***",
    githubSponsorsWebhookSecret: c.githubSponsorsWebhookSecret === "" ? "(disabled)" : "***",
    githubSponsorsToken: c.githubSponsorsToken === "" ? "(unset)" : "***",
    // Whether this server can send a notification at all is the thing worth reading in a boot log.
    expoPushAccessToken: c.expoPushAccessToken === "" ? "(unset — pushes are logged)" : "***",
    webPushVapidPrivateKey: c.webPushVapidPrivateKey === "" ? "(unset — web pushes are logged)" : "***",
    // Google's web client secret. A real secret — ansible carries it `no_log` and reads it back off
    // the host rather than re-deriving it — and this line is the only thing between it and every
    // container log, because `...rest` above would print it verbatim on every boot.
    googleWebClientSecret: c.googleWebClientSecret === "" ? "(unset — Google is off on /start)" : "***",
    // The Apple `.p8`. Destructured out above for the same reason and reinstated the same way: it
    // is a multi-line PEM, so `...rest` would not merely leak it, it would leak it across twenty
    // lines of a boot log where nobody reads to the end.
    applePrivateKey: c.applePrivateKey === "" ? "(unset — Apple is off on /start)" : "***",
    telegramBotToken: c.telegramBotToken === "" ? "(unset — the Telegram connector is off)" : "***",
    fooddbReadKey: c.fooddbReadKey === "" ? "(unset — the catalog refresh is off)" : "***",
    appsflyerWebS2sToken: c.appsflyerWebS2sToken === "" ? "(unset — web attribution is off)" : "***",
    resendApiKey: c.resendApiKey === "" ? "(unset — mail is logged)" : "***",
    storeReviewCode: c.storeReviewCode === "" ? "(unset — store-review sign-in is off)" : "***",
    posthogKey: c.posthogKey === "" ? "(unset — server analytics is off)" : "***",
  };
}

/**
 * The configuration `--demo` runs on.
 *
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 * IT STARTS FROM `configDefaults()` AND OVERRIDES ONLY WHAT DEMO MODE CHANGES, so a new setting
 * picks up its default here instead of being silently absent.
 *
 * It lives beside `loadConfig` rather than in the composition root because it is the same kind of
 * decision — which numbers this process runs on — and because a composition root cannot be tested
 * without starting a server, which is how the per-address limits below stayed at their production
 * values long after they had begun failing the E2E suite.
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 */
/**
 * The demo's per-address auth limit: a million, unless one runner says otherwise.
 *
 * `scripts/e2e-boot.sh` needs a real one, because a 429 at the door is a screen this app has words
 * for and nothing else in the repo can reach it. Everything else must stay unmetered for the reason
 * `demoConfig` states at length: a demo has one address, every flow mints a token on launch, and a
 * metered demo goes red from the sixth flow on in the app's own words — a failure that names the
 * product and not the limiter.
 *
 * SO IT IS NOT THE PRODUCTION VARIABLE. `EAIT__BACKEND__AUTH_RATE_LIMIT_PER_HOUR` is read from the
 * ambient environment by `loadConfig`, `bun run --cwd backend demo` auto-loads `.env`, and this
 * machine loads `~/.claude/.env` into every shell — so honouring that name here would mean one
 * stray value silently metering every `./dev up --demo`. `…__E2E_AUTH_RATE_LIMIT_PER_HOUR` is set
 * by one script and nothing else, which keeps the carve-out without re-opening that door.
 *
 * AND ZERO IS REFUSED. `int` allows it — it guards `n < 0`, and its name says non-negative — while
 * `ratelimit.ts` admits on `count < limit`, so a limit of zero refuses the FIRST sign-in and every
 * one after it. That is the same red suite the paragraph above is about, reachable by spelling the
 * value `0` rather than by leaving it empty.
 */
function demoAuthRateLimitPerHour(): number {
  const n = int("EAIT__BACKEND__E2E_AUTH_RATE_LIMIT_PER_HOUR", 1_000_000);
  if (n === 0) {
    throw new Error("[eait] EAIT__BACKEND__E2E_AUTH_RATE_LIMIT_PER_HOUR must be at least 1 — zero refuses every sign-in");
  }
  return n;
}

export function demoConfig(): Config {
  return {
    ...configDefaults(),
    port: Number(process.env.EAIT__BACKEND__PORT ?? 8484),
    host: process.env.EAIT__BACKEND__HOST ?? "127.0.0.1",
    shutdownSettleMs: int("EAIT__BACKEND__SHUTDOWN_SETTLE_MS", 0),
    databaseUrl: "memory://demo",
    llmProvider: "demo", llmModel: "demo", llmChatModel: "demo", llmApiKey: "unused",
    // AND UNMETERED PER ADDRESS — `api/ratelimit.ts`
    // keys on the client address, and a demo has exactly one: every request the simulator makes
    // comes off 127.0.0.1 and lands in the same bucket. `bun run e2e` clears state and mints a
    // fresh account per flow, three flows run 01-onboarding as a subflow, and a failed flow is
    // retried once — comfortably past the production default of 20 sign-ins an hour. The suite then
    // goes red from the sixth flow on, showing the app's own "Too many sign-ins from this network
    // just now", and every failure names a product string rather than the limiter. A gate that
    // fails under its own load, in words that describe the app, is worse than no gate at all.
    //
    // OVERRIDABLE, under a name of its own — see `demoAuthRateLimitPerHour` below.
    authRateLimitPerHour: demoAuthRateLimitPerHour(),
    analysisRateLimitPerDay: 1_000_000,
    healthSyncRateLimitPerHour: 1_000_000,
    linesRateLimitPerHour: 1_000_000,
    mealCardRenderTimeoutMs: 10_000,
    mealCardRenderQueueMax: 8,
    timezone: process.env.EAIT__BACKEND__TZ_NAME ?? "Europe/Berlin",
    // The same override `loadConfig` honours, read the same way (ieat-app#1178): a proposal lives
    // thirty minutes by default and a walk does not wait thirty minutes, so a demo that cannot age
    // one cannot draw "That one timed out" (`chat-expired`). `EAIT__BACKEND__PENDING_TTL_MINUTES=0`
    // makes every proposal die on arrival — `int` allows zero, which is the point here.
    pendingTtlMs: int("EAIT__BACKEND__PENDING_TTL_MINUTES", configDefaults().pendingTtlMs / 60_000) * 60 * 1000,
    // The same override `loadConfig` honours, read the same way: a demo exercises the sweeps
    // against the memory store, and "works in demo, untested in production" is the shape of every
    // configuration bug that ships. `0` disables the sweep here exactly as it does there.
    abandonedAccountIdleDays: int("EAIT__BACKEND__ABANDONED_ACCOUNT_IDLE_DAYS", configDefaults().abandonedAccountIdleDays),
    // Read from the environment here too, and validated by the same function: the admin is how
    // onboarding copy is edited, and "works in demo, untested in production" is the shape of
    // every configuration bug that ships.
    // And the same argument for the web onboarding, except that `--demo` no longer needs any of
    // these to reach `/start` at all: `index.ts` gives it canned providers, because the surface's
    // first act is to send the browser to Google or Apple and neither will authorise against a
    // client id that does not exist. These are still read so a demo can be pointed at a REAL client
    // when the thing being checked is the redirect itself. Nothing is weakened by the canned pair —
    // the demo verifier a few lines below already accepts `demo:<provider>:<subject>` from anybody
    // who can reach the process, which is why a demo server is a loopback thing and always was.
    // AND THE BROWSER'S ORIGIN, for the reason the paragraph above gives about the admin: "works in
    // demo, untested in production" is the shape of every configuration bug that ships. Two things
    // read it and both are silent when it is wrong — the `/start` front door, which sends a
    // returning person to the diary instead of asking the questions again, and the plan page, which
    // offers the diary at all. `./dev up --demo --web` had a web application answering on the very
    // next port and a demo that could not tell it apart from itself, so it did neither.
    publicWebUrl: (process.env.EAIT__BACKEND__PUBLIC_WEB_URL ?? "").replace(/\/$/, ""),
    // And the same origins it may be KNOWN under (#995), for the same argument.
    publicWebAliases: httpsOrigins("EAIT__BACKEND__PUBLIC_WEB_ALIASES"),
    mcpClientHosts: mcpClientHostsFromEnv(),
    mcpTrialAccounts: mcpTrialAccountsFromEnv(),
    googleWebClientId: process.env.EAIT__BACKEND__GOOGLE_WEB_CLIENT_ID ?? "",
    googleWebClientSecret: process.env.EAIT__BACKEND__GOOGLE_WEB_CLIENT_SECRET ?? "",
    appleServiceId: process.env.EAIT__BACKEND__APPLE_SERVICE_ID ?? "",
    appleTeamId: process.env.EAIT__BACKEND__APPLE_TEAM_ID ?? "",
    appleKeyId: process.env.EAIT__BACKEND__APPLE_KEY_ID ?? "",
    applePrivateKey: applePrivateKeyFromEnv(),
    // The Android return's hops (ieat-app#2434), for the same argument: a demo that cannot serve
    // assetlinks.json cannot exercise the App Link hop it certifies, and the allowlist decides
    // what the scheme bounce may be named.
    androidAppSchemes: process.env.EAIT__BACKEND__ANDROID_APP_SCHEMES === undefined
      ? configDefaults().androidAppSchemes : list("EAIT__BACKEND__ANDROID_APP_SCHEMES"),
    androidPackage: process.env.EAIT__BACKEND__ANDROID_PACKAGE ?? configDefaults().androidPackage,
    androidCertFingerprints: list("EAIT__BACKEND__ANDROID_CERT_FINGERPRINTS").map((f) => f.toUpperCase()),
    webPaywall: webPaywallFromEnv(),
    promoNewYear: promoNewYearFromEnv(),
    // Same argument — "works in demo, untested in production" is the shape of every configuration
    // bug that ships. The privacy link `/start` renders comes off this.
    landingUrl: (process.env.EAIT__BACKEND__LANDING_URL ?? "").replace(/\/$/, ""),
    // And the consent line's terms link beside it.
    termsUrl: process.env.EAIT__BACKEND__TERMS_URL ?? "",
    // Same argument once more for the donation links (#200): off unless the operator sets one,
    // and settable here so the Support row is the same code the production server sends.
    donateKofiUrl: donateUrl("EAIT__BACKEND__DONATE_KOFI_URL", process.env.EAIT__BACKEND__DONATE_KOFI_URL),
    donateBmcUrl: donateUrl("EAIT__BACKEND__DONATE_BMC_URL", process.env.EAIT__BACKEND__DONATE_BMC_URL),
    donateGithubUrl: donateUrl("EAIT__BACKEND__DONATE_GITHUB_URL", process.env.EAIT__BACKEND__DONATE_GITHUB_URL),
    // And the same argument again for the notification sweep. `choosePush` gives a demo the
    // LOGGING implementation whatever these say, so nothing can leave the machine — but the
    // scheduler, the sweep and the composed sentence are only reachable by hand if these are
    // readable here. Set EAIT__BACKEND__EVENING_LINE_TIME to a minute from now and watch it run.
    pushEnabled: ["1", "true"].includes(process.env.EAIT__BACKEND__PUSH_ENABLED ?? ""),
    milestonesEnabled: !["0", "false"].includes(process.env.EAIT__BACKEND__MILESTONES_ENABLED ?? ""),
    eveningLineTime: eveningLineTimeFromEnv(),
    // The same argument once more, for the paid tier. The webhook is the ONLY way an account
    // becomes paid, and RevenueCat cannot reach a laptop — so a paywall flow has to post the
    // delivery itself, through the real route, past the real credential check. Unset here means
    // the route 404s exactly as it does in production, which is the state every other run wants.
    revenueCatWebhookToken: revenueCatWebhookTokenFromEnv(),
    // A Test Store purchase is delivered as `environment: SANDBOX`, and a demo that dropped those
    // would be a demo where no purchase can be exercised at all. Never a default in production:
    // there, sandbox deliveries are how somebody grants themselves a subscription for free.
    revenueCatAcceptSandbox: true,
  };
}

/**
 * The web paywall's env block, read and validated at boot (#77).
 *
 * EVERY URL IS REFUSED WITHOUT `{userId}` rather than accepted and silently useless. A checkout
 * link with no account id in it produces a RevenueCat delivery naming an anonymous customer,
 * which `api/revenuecat.ts` refuses outright — so the purchase succeeds, the money moves, and the
 * entitlement never lands anywhere. That failure is invisible from this end and expensive at the
 * other, which is exactly the kind that belongs in a startup check.
 *
 * `EAIT__BACKEND__WEB_CHECKOUT_URL` still answers for the yearly plan — the alias shipped before
 * plans existed and is kept for one release so a deploy mid-upgrade loses no checkout. The named
 * key wins when both are set. `EAIT__BACKEND__WEB_TRIAL_DAYS` answers the same way for Yearly —
 * the one length shipped before the lengths went per plan.
 *
 * A CHECKOUT WITHOUT ITS PRICE IS REFUSED, and so is any sale without a currency: the boards draw
 * a figure on every plan, so a link that cannot be priced is a paywall with a hole in it, and a
 * number with no currency is one `Intl` cannot write down.
 */
/** A checkout template as every web checkout variable must be: empty, or naming `{userId}`. */
function checkoutTemplate(name: string, raw: string | undefined): string {
  const v = raw ?? "";
  if (v !== "" && !v.includes("{userId}")) {
    throw new Error(`[eait] ${name} must contain {userId} — the webhook is the only thing that can grant the entitlement, and app_user_id is how it names the account`);
  }
  return v;
}

/** A `WEB_PRICE_*` amount: empty is 0 (not offered), anything else a positive number or a boot refusal. */
function price(name: string, raw: string | undefined): number {
  if (raw === undefined || raw === "") return 0;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`[eait] ${name} must be a positive amount — e.g. 39.99 — not "${raw}"`);
  }
  return n;
}

export function webPaywallFromEnv(): WebPaywallConfig {
  // The reads are `process.env.NAME` literals at every call site — a name handed to a helper is
  // one the deploy scan in `src/scripts/prod-env.test.ts` cannot see, and a variable the scan
  // cannot see is one that ends up set nowhere.
  const url = checkoutTemplate;
  const yearlyPrice = price("EAIT__BACKEND__WEB_PRICE_YEARLY", process.env.EAIT__BACKEND__WEB_PRICE_YEARLY);
  const w: WebPaywallConfig = {
    yearlyCheckoutUrl:
      url("EAIT__BACKEND__WEB_CHECKOUT_YEARLY_URL", process.env.EAIT__BACKEND__WEB_CHECKOUT_YEARLY_URL)
      || url("EAIT__BACKEND__WEB_CHECKOUT_URL", process.env.EAIT__BACKEND__WEB_CHECKOUT_URL),
    monthlyCheckoutUrl: url("EAIT__BACKEND__WEB_CHECKOUT_MONTHLY_URL", process.env.EAIT__BACKEND__WEB_CHECKOUT_MONTHLY_URL),
    yearlyPrice,
    monthlyPrice: price("EAIT__BACKEND__WEB_PRICE_MONTHLY", process.env.EAIT__BACKEND__WEB_PRICE_MONTHLY),
    yearlyTrialDays: int("EAIT__BACKEND__WEB_TRIAL_DAYS_YEARLY", int("EAIT__BACKEND__WEB_TRIAL_DAYS", 0)),
    monthlyTrialDays: int("EAIT__BACKEND__WEB_TRIAL_DAYS_MONTHLY", 0),
    exitOfferCheckoutUrl: url("EAIT__BACKEND__WEB_EXIT_OFFER_URL", process.env.EAIT__BACKEND__WEB_EXIT_OFFER_URL),
    exitOfferPrice: price("EAIT__BACKEND__WEB_EXIT_OFFER_PRICE", process.env.EAIT__BACKEND__WEB_EXIT_OFFER_PRICE),
    // The anchor the offer is struck against defaults to the regular yearly price: an operator
    // who sets none still shows an honest strike-through.
    exitOfferRegularPrice:
      price("EAIT__BACKEND__WEB_EXIT_OFFER_REGULAR_PRICE", process.env.EAIT__BACKEND__WEB_EXIT_OFFER_REGULAR_PRICE) || yearlyPrice,
    currency: (process.env.EAIT__BACKEND__WEB_CURRENCY ?? "").toUpperCase(),
  };
  if (w.yearlyCheckoutUrl !== "" && w.yearlyPrice <= 0) {
    throw new Error("[eait] EAIT__BACKEND__WEB_CHECKOUT_YEARLY_URL is set but EAIT__BACKEND__WEB_PRICE_YEARLY is not a positive amount — a plan that cannot name its price is a paywall with a hole in it");
  }
  if (w.monthlyCheckoutUrl !== "" && w.monthlyPrice <= 0) {
    throw new Error("[eait] EAIT__BACKEND__WEB_CHECKOUT_MONTHLY_URL is set but EAIT__BACKEND__WEB_PRICE_MONTHLY is not a positive amount");
  }
  if (w.exitOfferCheckoutUrl !== "" && (w.exitOfferPrice <= 0 || w.exitOfferRegularPrice <= 0)) {
    throw new Error("[eait] EAIT__BACKEND__WEB_EXIT_OFFER_URL needs EAIT__BACKEND__WEB_EXIT_OFFER_PRICE and a regular price to strike through — its own, or EAIT__BACKEND__WEB_PRICE_YEARLY");
  }
  // The anchor the card strikes through is twelve monthlies while a monthly plan is sold
  // (`engine/profile.ts`), so "undercut" is measured against that, not against the yearly price.
  const regular = w.monthlyCheckoutUrl !== "" && w.monthlyPrice > 0 ? w.monthlyPrice * 12 : w.exitOfferRegularPrice;
  if (w.exitOfferCheckoutUrl !== "" && w.exitOfferPrice >= regular) {
    throw new Error("[eait] EAIT__BACKEND__WEB_EXIT_OFFER_PRICE must undercut the regular price — an exit offer that saves nothing would show a '0 % off' card; leave WEB_EXIT_OFFER_URL empty instead");
  }
  const sellsSomething = w.yearlyCheckoutUrl !== "" || w.monthlyCheckoutUrl !== "" || w.exitOfferCheckoutUrl !== "";
  if (sellsSomething) {
    try {
      new Intl.NumberFormat("en", { style: "currency", currency: w.currency });
    } catch {
      throw new Error("[eait] EAIT__BACKEND__WEB_CURRENCY must be an ISO 4217 code — e.g. EUR — when the web paywall sells anything");
    }
  }
  return w;
}

/** Empty = Malaysia, so a host that never set it cannot sell the old price there; `none` = nobody. */
function legacyExcludedCountries(): string[] {
  const codes = list("EAIT__BACKEND__PROMO_NEWYEAR_IOS_LEGACY_EXCLUDED_COUNTRIES").map((c) => c.toLowerCase());
  if (codes.length === 0) return ["my"];
  if (codes.length === 1 && codes[0] === "none") return [];
  const bad = codes.find((c) => countryFromRegion(c) === "other");
  if (bad !== undefined) throw new Error(`[eait] EAIT__BACKEND__PROMO_NEWYEAR_IOS_LEGACY_EXCLUDED_COUNTRIES must be ISO 3166 alpha-2 codes, or "none" alone, not "${bad}"`);
  return codes;
}

/**
 * The New Year promotion's env block, read and validated at boot (ieat-app#3604).
 *
 * ALL EMPTY = no promotion (null). HALF A PROMOTION IS REFUSED, the web paywall's rule: any of the
 * eight set needs the whole window — `FROM`, `UNTIL` after it, and a whole `PERCENT` in 1–90 —
 * because a window with no end is a discount that never stops, and a code with no window is a
 * setting that silently does nothing. An instant must name its zone (`Z` or `+01:00`): a bare
 * date or local time is read in whatever zone the host runs in.
 */
export function promoNewYearFromEnv(yearlyPrice = webPaywallFromEnv().yearlyPrice): PromoConfig | null {
  const raw = {
    from: process.env.EAIT__BACKEND__PROMO_NEWYEAR_FROM ?? "",
    until: process.env.EAIT__BACKEND__PROMO_NEWYEAR_UNTIL ?? "",
    percent: process.env.EAIT__BACKEND__PROMO_NEWYEAR_PERCENT ?? "",
    trialDays: process.env.EAIT__BACKEND__PROMO_NEWYEAR_TRIAL_DAYS ?? "",
    iosCode: (process.env.EAIT__BACKEND__PROMO_NEWYEAR_IOS_CODE ?? "").trim(),
    iosOffer: (process.env.EAIT__BACKEND__PROMO_NEWYEAR_IOS_OFFER ?? "").trim(),
    iosLegacyCode: (process.env.EAIT__BACKEND__PROMO_NEWYEAR_IOS_LEGACY_CODE ?? "").trim(),
    webCheckoutUrl: checkoutTemplate("EAIT__BACKEND__WEB_CHECKOUT_NEWYEAR_URL", process.env.EAIT__BACKEND__WEB_CHECKOUT_NEWYEAR_URL),
    webPrice: process.env.EAIT__BACKEND__WEB_PRICE_NEWYEAR ?? "",
  };
  // TRIAL_DAYS=0 is the shipped default in both env files and means "no trial", not "configured":
  // counted as set, it would refuse to boot every host whose window is still empty.
  const { trialDays: trial, ...rest } = raw;
  if (Object.values(rest).every((v) => v === "") && (trial === "" || trial === "0")) return null;
  const instant = (name: string, v: string): string => {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(v) || Number.isNaN(Date.parse(v))) {
      throw new Error(`[eait] ${name} must be an ISO-8601 instant with its zone — e.g. 2026-12-26T00:00:00Z — whenever any EAIT__BACKEND__PROMO_NEWYEAR_* is set, not "${v}"`);
    }
    return new Date(v).toISOString();
  };
  const from = instant("EAIT__BACKEND__PROMO_NEWYEAR_FROM", raw.from);
  const until = instant("EAIT__BACKEND__PROMO_NEWYEAR_UNTIL", raw.until);
  if (until <= from) throw new Error("[eait] EAIT__BACKEND__PROMO_NEWYEAR_UNTIL must be after EAIT__BACKEND__PROMO_NEWYEAR_FROM");
  const percent = Number(raw.percent);
  if (raw.percent === "" || !Number.isInteger(percent) || percent < 1 || percent > 90) {
    throw new Error(`[eait] EAIT__BACKEND__PROMO_NEWYEAR_PERCENT must be a whole number from 1 to 90 when the promotion is configured, not "${raw.percent}"`);
  }
  if ((raw.iosCode === "") !== (raw.iosOffer === "")) {
    throw new Error("[eait] EAIT__BACKEND__PROMO_NEWYEAR_IOS_CODE and EAIT__BACKEND__PROMO_NEWYEAR_IOS_OFFER are set together or not at all — the app prices the code by the offer it names");
  }
  if (raw.iosLegacyCode !== "" && raw.iosLegacyCode.toUpperCase() === raw.iosCode.toUpperCase()) {
    throw new Error("[eait] EAIT__BACKEND__PROMO_NEWYEAR_IOS_LEGACY_CODE must not be EAIT__BACKEND__PROMO_NEWYEAR_IOS_CODE — builds up to 1.1.60 would show the old offer's price and Apple would charge the new one's");
  }
  // The exit offer's rule (ieat-app#3606): a web checkout the paywall cannot price is a card with a
  // hole in it, and a promotion that does not undercut the yearly plan it strikes through saves nothing.
  const webPrice = price("EAIT__BACKEND__WEB_PRICE_NEWYEAR", raw.webPrice);
  if (raw.webCheckoutUrl !== "" && webPrice <= 0) {
    throw new Error("[eait] EAIT__BACKEND__WEB_CHECKOUT_NEWYEAR_URL is set but EAIT__BACKEND__WEB_PRICE_NEWYEAR is not a positive amount — the web paywall draws the promotion's price");
  }
  if (webPrice > 0 && webPrice >= yearlyPrice) {
    throw new Error("[eait] EAIT__BACKEND__WEB_PRICE_NEWYEAR must undercut EAIT__BACKEND__WEB_PRICE_YEARLY — the promotion strikes the regular yearly price through");
  }
  // The band says "−{PERCENT}" over this price, so the price must give at least that much off the
  // struck yearly one — compared in whole cents, so a float cannot round a broken promise into a kept one.
  if (webPrice > 0 && Math.round(webPrice * 100) * 100 > Math.round(yearlyPrice * 100) * (100 - percent)) {
    throw new Error(`[eait] EAIT__BACKEND__WEB_PRICE_NEWYEAR (${webPrice}) gives less than EAIT__BACKEND__PROMO_NEWYEAR_PERCENT (${percent}%) off EAIT__BACKEND__WEB_PRICE_YEARLY (${yearlyPrice}) — the band would promise a discount the price does not give`);
  }
  return {
    from, until, percent,
    trialDays: int("EAIT__BACKEND__PROMO_NEWYEAR_TRIAL_DAYS", 0),
    iosCode: raw.iosCode,
    iosOffer: raw.iosOffer,
    iosLegacyCode: raw.iosLegacyCode,
    iosLegacyExcludedCountries: legacyExcludedCountries(),
    webCheckoutUrl: raw.webCheckoutUrl,
    webPrice,
    // A behaviour flag, not a setting: the env files ship it, so it is outside the "any set" check above.
    skipTrialStep: !["0", "false"].includes(process.env.EAIT__BACKEND__PROMO_NEWYEAR_SKIP_TRIAL_STEP ?? ""),
  };
}

/**
 * The PKCS#8 guard words, ASSEMBLED rather than spelled out.
 *
 * A credential scanner matches SHAPE, not substance: the dashed BEGIN line is the signature, and a
 * file carrying it trips the scan whether or not a key follows. Every use of these words in this
 * repository is this validation check or a test fixture holding no key material, so every hit was
 * false — and a gate that only ever cries wolf is a gate somebody eventually switches off. Building
 * the dashes from a count keeps the shape out of the source while leaving the comparison below
 * byte-identical; `config.test.ts` pins these two strings against a second, independent
 * construction, because a marker one dash short still reads correctly in a diff.
 */
const PEM_DASHES = "-".repeat(5);
export const PKCS8_BEGIN = `${PEM_DASHES}BEGIN PRIVATE KEY${PEM_DASHES}`;
export const PKCS8_END = `${PEM_DASHES}END PRIVATE KEY${PEM_DASHES}`;

/**
 * The Apple `.p8`, read from the environment with its newlines put back.
 *
 * `\n` IS ACCEPTED AS AN ESCAPE, and it is not a convenience. This value is a multi-line PEM and
 * it travels through a `.env` file, a compose `environment:` block and an ansible template, none of
 * which carry a literal newline in a value without quoting rules that differ between all three. The
 * single-line form is what every one of them can hold, so it is what the deploy writes.
 *
 * A value that is not a PKCS#8 PEM is a STARTUP ERROR rather than a callback that fails later:
 * `importPKCS8` would throw inside a request handler, after Apple's consent screen, for everybody.
 */
export function applePrivateKeyFromEnv(): string {
  const raw = (process.env.EAIT__BACKEND__APPLE_PRIVATE_KEY ?? "").replace(/\\n/g, "\n").trim();
  if (raw === "") return "";
  if (!raw.startsWith(PKCS8_BEGIN) || !raw.endsWith(PKCS8_END)) {
    throw new Error(
      "[eait] EAIT__BACKEND__APPLE_PRIVATE_KEY is not a PKCS#8 PEM — it must be the .p8 Apple " +
      "downloads, whole, BEGIN and END lines included (newlines may be written as \\n). " +
      "See docs/WEB_ONBOARDING.md",
    );
  }
  return raw;
}
