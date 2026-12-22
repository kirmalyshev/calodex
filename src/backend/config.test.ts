// Configuration is only useful if it is actually read.
//
// Every value here exists because it differs between development and production. A setting that
// silently ignores its variable is worse than a hardcoded constant: the constant is at least
// honest about not being configurable, while this looks configured and is not.

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { PKCS8_BEGIN, PKCS8_END, applePrivateKeyFromEnv, configDefaults, demoConfig, loadConfig, redact } from "./config.ts";

/**
 * EVERY variable `loadConfig` reads, cleared before AND after each test.
 *
 * Before, not only after, and that is the whole point: bun loads the repo's `.env` into the test
 * process, and `make env` now writes one in every worktree. Clearing afterwards left the FIRST test
 * running against whatever the developer happened to have configured — so "refuses to start without
 * EAIT__BACKEND__DATABASE_URL" passed on a clean machine and failed on any machine set up to actually run the
 * server. A test whose result depends on an untracked file is not a test.
 *
 * The list is a superset on purpose: a variable added to `loadConfig` and forgotten here can only
 * make a test read the ambient environment again.
 */
const VARS = [
  "EAIT__BACKEND__LLM_REASONING_EFFORT", "EAIT__BACKEND__LLM_PROVIDER_SORT", "EAIT__BACKEND__LLM_PROVIDER_ORDER",
  "EAIT__BACKEND__DATABASE_URL", "EAIT__BACKEND__LLM_API_KEY", "EAIT__BACKEND__LLM_BASE_URL", "EAIT__BACKEND__LLM_TIMEOUT_MS", "EAIT__BACKEND__LLM_MODEL", "EAIT__BACKEND__LLM_PROVIDER",
  "EAIT__BACKEND__LLM_MAX_TOKENS", "EAIT__BACKEND__LLM_CHAT_MODEL", "EAIT__BACKEND__LLM_ROUTE_STALL_MS", "EAIT__BACKEND__LLM_ROUTE_MAX_TOKENS",
  "EAIT__BACKEND__LLM_INPUT_PRICE_PER_MTOK", "EAIT__BACKEND__LLM_OUTPUT_PRICE_PER_MTOK",
  "EAIT__BACKEND__PENDING_TTL_MINUTES", "EAIT__BACKEND__MAX_UPLOAD_MB", "EAIT__BACKEND__MAX_PHOTOS_PER_MEAL", "EAIT__BACKEND__PORT", "EAIT__BACKEND__HOST", "EAIT__BACKEND__TZ_NAME",
  "EAIT__BACKEND__FREE_ANALYSES", "EAIT__BACKEND__PAYWALL", "EAIT__BACKEND__APPLE_AUDIENCES", "EAIT__BACKEND__GOOGLE_AUDIENCES",
  "EAIT__BACKEND__SESSION_TTL_DAYS", "EAIT__BACKEND__ABANDONED_ACCOUNT_IDLE_DAYS", "EAIT__BACKEND__AUTH_RATE_LIMIT_PER_HOUR", "EAIT__BACKEND__ANALYSIS_RATE_LIMIT_PER_DAY",
  "EAIT__BACKEND__LINES_RATE_LIMIT_PER_HOUR",
  "EAIT__BACKEND__ADMIN_TOKEN", "EAIT__BACKEND__ADMIN_BOOTSTRAP_USER_ID",
  "EAIT__BACKEND__PUBLIC_API_URL", "EAIT__BACKEND__PUBLIC_WEB_URL", "EAIT__BACKEND__PUBLIC_WEB_ALIASES",
  "EAIT__BACKEND__LANDING_URL", "EAIT__BACKEND__TERMS_URL",
  "EAIT__BACKEND__PAID_DAILY_PHOTO_CAP", "EAIT__BACKEND__REVENUECAT_WEBHOOK_TOKEN", "EAIT__BACKEND__REVENUECAT_ACCEPT_SANDBOX",
  "EAIT__BACKEND__REVENUECAT_ENTITLEMENT_ID", "EAIT__BACKEND__USER_DAILY_PHOTO_CAP",
  "EAIT__BACKEND__REFERRAL_FRIEND_DAYS", "EAIT__BACKEND__REFERRAL_REWARD_DAYS", "EAIT__BACKEND__APP_STORE_URL",
  "EAIT__BACKEND__PUSH_ENABLED", "EAIT__BACKEND__EXPO_PUSH_ACCESS_TOKEN", "EAIT__BACKEND__WEB_PUSH_VAPID_PUBLIC_KEY", "EAIT__BACKEND__WEB_PUSH_VAPID_PRIVATE_KEY", "EAIT__BACKEND__WEB_PUSH_SUBJECT", "EAIT__BACKEND__PUSH_TIMEOUT_MS", "EAIT__BACKEND__SHUTDOWN_DRAIN_MS", "EAIT__BACKEND__SHUTDOWN_SETTLE_MS",
  "EAIT__BACKEND__JOB_CONCURRENCY", "EAIT__BACKEND__JOB_MAX_QUEUED_MS",
  "EAIT__BACKEND__EVENING_LINE_TIME",
  "EAIT__BACKEND__GOOGLE_WEB_CLIENT_ID", "EAIT__BACKEND__GOOGLE_WEB_CLIENT_SECRET", "EAIT__BACKEND__WEB_CHECKOUT_URL",
  "EAIT__BACKEND__WEB_CHECKOUT_YEARLY_URL", "EAIT__BACKEND__WEB_CHECKOUT_MONTHLY_URL",
  "EAIT__BACKEND__WEB_PRICE_YEARLY", "EAIT__BACKEND__WEB_PRICE_MONTHLY",
  "EAIT__BACKEND__WEB_TRIAL_DAYS", "EAIT__BACKEND__WEB_TRIAL_DAYS_YEARLY", "EAIT__BACKEND__WEB_TRIAL_DAYS_MONTHLY",
  "EAIT__BACKEND__WEB_EXIT_OFFER_URL", "EAIT__BACKEND__WEB_EXIT_OFFER_PRICE",
  "EAIT__BACKEND__WEB_EXIT_OFFER_REGULAR_PRICE", "EAIT__BACKEND__WEB_CURRENCY",
  "EAIT__BACKEND__PROMO_NEWYEAR_FROM", "EAIT__BACKEND__PROMO_NEWYEAR_UNTIL", "EAIT__BACKEND__PROMO_NEWYEAR_PERCENT",
  "EAIT__BACKEND__PROMO_NEWYEAR_TRIAL_DAYS", "EAIT__BACKEND__PROMO_NEWYEAR_IOS_CODE", "EAIT__BACKEND__PROMO_NEWYEAR_IOS_OFFER", "EAIT__BACKEND__PROMO_NEWYEAR_IOS_LEGACY_CODE",
  "EAIT__BACKEND__PROMO_NEWYEAR_IOS_LEGACY_EXCLUDED_COUNTRIES", "EAIT__BACKEND__WEB_CHECKOUT_NEWYEAR_URL",
  "EAIT__BACKEND__WEB_PRICE_NEWYEAR", "EAIT__BACKEND__PROMO_NEWYEAR_SKIP_TRIAL_STEP",
  "EAIT__BACKEND__APPLE_SERVICE_ID", "EAIT__BACKEND__APPLE_TEAM_ID", "EAIT__BACKEND__APPLE_KEY_ID",
  "EAIT__BACKEND__APPLE_PRIVATE_KEY",
  "EAIT__BACKEND__TELEGRAM_BOT_TOKEN",
  "EAIT__BACKEND__FOODDB_READ_KEY", "EAIT__BACKEND__FOODDB_URL",
  "EAIT__BACKEND__FOODDB_TIMEOUT_MS", "EAIT__BACKEND__FOODDB_MISS_TTL_MS",
  "EAIT__BACKEND__DONATE_KOFI_URL", "EAIT__BACKEND__DONATE_BMC_URL", "EAIT__BACKEND__DONATE_GITHUB_URL",
  "EAIT__BACKEND__MAIL_PROVIDER", "EAIT__BACKEND__RESEND_API_KEY", "EAIT__BACKEND__MAIL_FROM", "EAIT__BACKEND__ALERT_EMAIL",
  "EAIT__BACKEND__EMAIL_CODES_PER_HOUR", "EAIT__BACKEND__EMAIL_CODES_PER_DAY",
  "EAIT__BACKEND__STORE_REVIEW_EMAIL", "EAIT__BACKEND__STORE_REVIEW_CODE",
  "EAIT__BACKEND__POSTHOG_KEY", "EAIT__BACKEND__POSTHOG_HOST",
  "EAIT__BACKEND__APPSFLYER_WEB_S2S_TOKEN", "EAIT__BACKEND__APPSFLYER_WEB_APP_ID",
] as const;

/** A syntactically real PKCS#8 PEM. Nothing here signs with it — `web-oauth.test.ts` does that. */
const P8 = `${PKCS8_BEGIN}\nMIGHAgEAMBMGByqGSM49\n${PKCS8_END}`;
const APPLE_WEB = {
  EAIT__BACKEND__APPLE_AUDIENCES: "com.eait.fit.ios, fit.eait.web",
  EAIT__BACKEND__APPLE_SERVICE_ID: "fit.eait.web",
  EAIT__BACKEND__APPLE_TEAM_ID: "TEAM123456",
  EAIT__BACKEND__APPLE_KEY_ID: "KEY1234567",
  EAIT__BACKEND__APPLE_PRIVATE_KEY: P8,
};

/** The two without defaults. Set for every test so `loadConfig` gets past its required checks. */
function withRequired(extra: Record<string, string> = {}) {
  process.env.EAIT__BACKEND__DATABASE_URL = "postgres://u:p@localhost:5432/db";
  process.env.EAIT__BACKEND__LLM_API_KEY = "test-key-not-real";
  for (const [k, v] of Object.entries(extra)) process.env[k] = v;
}

const clear = () => {
  for (const v of VARS) delete process.env[v];
};

beforeEach(clear);
afterEach(clear);

describe("loadConfig", () => {
  it("refuses to start without the two settings that have no safe default", () => {
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__DATABASE_URL/);
    process.env.EAIT__BACKEND__DATABASE_URL = "postgres://u:p@localhost:5432/db";
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__LLM_API_KEY/);
  });

  it("reads the reasoning effort, off by default since the analyzer stopped reasoning", () => {
    const d = configDefaults();
    expect(d.llmReasoningEffort).toBe("off");
    withRequired({ EAIT__BACKEND__LLM_REASONING_EFFORT: "low" });
    const c = loadConfig();
    expect(c.llmReasoningEffort).toBe("low");
  });

  it("prefers parasail for the nutrition calls by default — the provider SLUG, not the name — and lets env override or roam", () => {
    expect(configDefaults().llmProviderOrder).toBe("parasail,deepinfra");
    withRequired({ EAIT__BACKEND__LLM_PROVIDER_ORDER: "alibaba,novita" });
    expect(loadConfig().llmProviderOrder).toBe("alibaba,novita");
    withRequired({ EAIT__BACKEND__LLM_PROVIDER_ORDER: "" });
    expect(loadConfig().llmProviderOrder).toBe("");
  });

  it("derives the pin from the model when the variable is unset: an openai/* model pins openai, anything else deepinfra (#4813)", () => {
    withRequired({ EAIT__BACKEND__LLM_MODEL: "openai/gpt-6.2-sol" });
    expect(loadConfig().llmProviderOrder).toBe("openai");
    withRequired({ EAIT__BACKEND__LLM_MODEL: "qwen/qwen3-vl-235b-a22b-instruct" });
    expect(loadConfig().llmProviderOrder).toBe("deepinfra");
  });

  it("refuses an explicit pin that does not serve an openai/* model, naming both variables (#4813)", () => {
    withRequired({ EAIT__BACKEND__LLM_MODEL: "openai/gpt-6.2-sol", EAIT__BACKEND__LLM_PROVIDER_ORDER: "deepinfra" });
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__LLM_PROVIDER_ORDER/);
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__LLM_MODEL/);
  });

  it("an explicitly empty pin is the escape and is allowed for an openai/* model (#4813)", () => {
    withRequired({ EAIT__BACKEND__LLM_MODEL: "openai/gpt-6.2-sol", EAIT__BACKEND__LLM_PROVIDER_ORDER: "" });
    expect(loadConfig().llmProviderOrder).toBe("");
  });

  it("sorts unpinned provider routing by throughput by default, and refuses a value OpenRouter does not take", () => {
    expect(configDefaults().llmProviderSort).toBe("throughput");
    withRequired({ EAIT__BACKEND__LLM_PROVIDER_SORT: "latency" });
    expect(loadConfig().llmProviderSort).toBe("latency");
    withRequired({ EAIT__BACKEND__LLM_PROVIDER_SORT: "" });
    expect(loadConfig().llmProviderSort).toBe("");
    withRequired({ EAIT__BACKEND__LLM_PROVIDER_SORT: "cheapest" });
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__LLM_PROVIDER_SORT/);
  });

  it("accepts openai-compatible with no key, but never without its own models and base URL", () => {
    process.env.EAIT__BACKEND__DATABASE_URL = "postgres://u:p@localhost:5432/db";
    process.env.EAIT__BACKEND__LLM_PROVIDER = "openai-compatible";
    // The compiled-in model ids are OpenRouter's, which no self-hosted server has.
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__LLM_MODEL/);
    process.env.EAIT__BACKEND__LLM_MODEL = "qwen2.5vl:3b";
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__LLM_CHAT_MODEL/);
    process.env.EAIT__BACKEND__LLM_CHAT_MODEL = "qwen3:8b";
    // Unset, the default base URL is OpenRouter's — a server the operator did not name.
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__LLM_BASE_URL/);
    process.env.EAIT__BACKEND__LLM_BASE_URL = "http://localhost:11434/v1/chat/completions";
    const c = loadConfig();
    expect(c.llmProvider).toBe("openai-compatible");
    expect(c.llmApiKey).toBe("");
    expect(c.llmBaseUrl).toBe("http://localhost:11434/v1/chat/completions");
    expect(c.llmModel).toBe("qwen2.5vl:3b");
    expect(c.llmChatModel).toBe("qwen3:8b");
    expect(c.llmPricePerMTok).toBeNull();
    // The routing guards are OpenRouter's: here the operator's model is the only one a retry
    // could name, a CPU-hosted model can be silent past 15 s to its first chunk, and the small
    // cap is the reservation's, not this server's (calodex#1207) — unless the variables say else.
    expect(c.llmRouteStallMs).toBe(0);
    expect(c.llmRouteMaxTokens).toBe(c.llmMaxTokens);
    process.env.EAIT__BACKEND__LLM_ROUTE_STALL_MS = "60000";
    process.env.EAIT__BACKEND__LLM_ROUTE_MAX_TOKENS = "800";
    const armed = loadConfig();
    expect(armed.llmRouteStallMs).toBe(60_000);
    expect(armed.llmRouteMaxTokens).toBe(800);
  });

  it("defaults the routing guards to OpenRouter's: 15 s stall, 400-token cap", () => {
    withRequired();
    const c = loadConfig();
    expect(c.llmRouteStallMs).toBe(15_000);
    expect(c.llmRouteMaxTokens).toBe(400);
  });

  it("reads a self-hosted price per million tokens, both halves or neither", () => {
    withRequired({ EAIT__BACKEND__LLM_INPUT_PRICE_PER_MTOK: "0.2", EAIT__BACKEND__LLM_OUTPUT_PRICE_PER_MTOK: "0.6" });
    expect(loadConfig().llmPricePerMTok).toEqual({ input: 0.2, output: 0.6 });
    // Zero is a price: a box you own costs nothing per call, and that is not the same as unknown.
    withRequired({ EAIT__BACKEND__LLM_INPUT_PRICE_PER_MTOK: "0", EAIT__BACKEND__LLM_OUTPUT_PRICE_PER_MTOK: "0" });
    expect(loadConfig().llmPricePerMTok).toEqual({ input: 0, output: 0 });
    withRequired({ EAIT__BACKEND__LLM_INPUT_PRICE_PER_MTOK: "0.2", EAIT__BACKEND__LLM_OUTPUT_PRICE_PER_MTOK: "" });
    expect(() => loadConfig()).toThrow(/PRICE_PER_MTOK/);
    withRequired({ EAIT__BACKEND__LLM_INPUT_PRICE_PER_MTOK: "-1", EAIT__BACKEND__LLM_OUTPUT_PRICE_PER_MTOK: "0.6" });
    expect(() => loadConfig()).toThrow(/PRICE_PER_MTOK/);
    withRequired({ EAIT__BACKEND__LLM_INPUT_PRICE_PER_MTOK: "cheap", EAIT__BACKEND__LLM_OUTPUT_PRICE_PER_MTOK: "0.6" });
    expect(() => loadConfig()).toThrow(/PRICE_PER_MTOK/);
  });

  it("reads the abandoned-account idle window, where zero is a real value (#3357)", () => {
    expect(configDefaults().abandonedAccountIdleDays).toBe(30);
    withRequired({ EAIT__BACKEND__ABANDONED_ACCOUNT_IDLE_DAYS: "7" });
    expect(loadConfig().abandonedAccountIdleDays).toBe(7);
    // Zero disables the sweep outright — `int` admits it and `index.ts` guards on it.
    withRequired({ EAIT__BACKEND__ABANDONED_ACCOUNT_IDLE_DAYS: "0" });
    expect(loadConfig().abandonedAccountIdleDays).toBe(0);
    withRequired({ EAIT__BACKEND__ABANDONED_ACCOUNT_IDLE_DAYS: "-1" });
    expect(() => loadConfig()).toThrow(/ABANDONED_ACCOUNT_IDLE_DAYS/);
  });

  it("refuses a reasoning effort the provider would 400 on every charged call", () => {
    withRequired({ EAIT__BACKEND__LLM_REASONING_EFFORT: "lo" });
    expect(() => loadConfig()).toThrow(/LLM_REASONING_EFFORT/);
  });

  it("falls back to the shared defaults when nothing else is set", () => {
    withRequired();
    const c = loadConfig();
    const d = configDefaults();
    expect(c.pendingTtlMs).toBe(d.pendingTtlMs);
    expect(c.maxUploadBytes).toBe(d.maxUploadBytes);
    expect(c.maxPhotosPerMeal).toBe(d.maxPhotosPerMeal);
    expect(c.llmBaseUrl).toBe(d.llmBaseUrl);
    expect(c.llmTimeoutMs).toBe(d.llmTimeoutMs);
    expect(c.llmMaxTokens).toBe(d.llmMaxTokens);
  });

  it("reads every environment-specific knob from the environment", () => {
    withRequired({
      EAIT__BACKEND__LLM_BASE_URL: "https://gateway.internal/v1/chat/completions",
      EAIT__BACKEND__LLM_TIMEOUT_MS: "45000",
      EAIT__BACKEND__LLM_MAX_TOKENS: "12345",
      EAIT__BACKEND__PENDING_TTL_MINUTES: "5",
      EAIT__BACKEND__MAX_UPLOAD_MB: "8",
      EAIT__BACKEND__MAX_PHOTOS_PER_MEAL: "2",
      EAIT__BACKEND__TZ_NAME: "America/New_York",
      EAIT__BACKEND__PORT: "9999",
      EAIT__BACKEND__HOST: "0.0.0.0",
    });
    const c = loadConfig();
    expect(c.llmBaseUrl).toBe("https://gateway.internal/v1/chat/completions");
    expect(c.llmTimeoutMs).toBe(45_000);
    expect(c.llmMaxTokens).toBe(12345);
    expect(c.pendingTtlMs).toBe(5 * 60 * 1000);
    expect(c.maxUploadBytes).toBe(8 * 1024 * 1024);
    expect(c.maxPhotosPerMeal).toBe(2);
    expect(c.timezone).toBe("America/New_York");
    expect(c.port).toBe(9999);
    expect(c.host).toBe("0.0.0.0");
  });

  // The Support link (#200): three operator URLs, all empty by default, each read from its own
  // variable — the host that sets none draws no row, and a set one must be a real http(s) URL
  // rather than text a client would drop into an anchor.
  it("reads the donation links — empty is off, each from its own variable", () => {
    withRequired({
      EAIT__BACKEND__DONATE_KOFI_URL: "https://ko-fi.com/kirmalyshev",
      EAIT__BACKEND__DONATE_BMC_URL: "https://buymeacoffee.com/kirmalyshev",
      EAIT__BACKEND__DONATE_GITHUB_URL: "https://github.com/sponsors/kirmalyshev",
    });
    const c = loadConfig();
    expect(c.donateKofiUrl).toBe("https://ko-fi.com/kirmalyshev");
    expect(c.donateBmcUrl).toBe("https://buymeacoffee.com/kirmalyshev");
    expect(c.donateGithubUrl).toBe("https://github.com/sponsors/kirmalyshev");
  });

  it("defaults every donation link to off", () => {
    withRequired();
    const c = loadConfig();
    expect(c.donateKofiUrl).toBe("");
    expect(c.donateBmcUrl).toBe("");
    expect(c.donateGithubUrl).toBe("");
  });

  it("refuses a donation link that is not an http(s) URL", () => {
    withRequired({ EAIT__BACKEND__DONATE_KOFI_URL: "ko-fi.com/kirmalyshev" });
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__DONATE_KOFI_URL/);
  });

  // Zero is the local idiom for "no limit" — the caps and the rate limits in this same file all
  // document it that way. It cannot mean that here: `max_tokens: 0` is a bound OF zero, so every
  // call returns nothing and the whole app is down with no startup error to explain it.
  it("refuses a completion bound of zero, which the neighbouring settings would read as 'off'", () => {
    withRequired({ EAIT__BACKEND__LLM_MAX_TOKENS: "0" });
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__LLM_MAX_TOKENS/);
  });

  // 1614 is what one real meal analysis measured, reasoning included. A bound under that does not
  // fail some calls, it fails EVERY call — and now terminally, since truncation stopped being
  // retried. So the floor has to sit above the measurement, not merely above zero.
  it("refuses a completion bound under what a measured analysis needs", () => {
    withRequired({ EAIT__BACKEND__LLM_MAX_TOKENS: "1200" });
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__LLM_MAX_TOKENS/);
  });

  // Same shape, one variable over, and now user-visible: the per-call budget is SENT to the phone
  // (`Limits.modelCallTimeoutMs`), so a zero here makes every client's wait the transfer margin
  // alone while this server keeps running the call and keeps paying for it — silently, on both
  // sides. Zero is "no limit" for every cap in this file and cannot mean it for a budget.
  it("refuses a model-call budget of zero, which the neighbouring settings would read as 'off'", () => {
    withRequired({ EAIT__BACKEND__LLM_TIMEOUT_MS: "0" });
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__LLM_TIMEOUT_MS/);
  });

  // Above anything real, not merely above nothing: a photo analysis measured a median 37 s to
  // its first visible token.
  it("refuses a model-call budget under what a measured analysis needs", () => {
    withRequired({ EAIT__BACKEND__LLM_TIMEOUT_MS: "5000" });
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__LLM_TIMEOUT_MS/);
  });

  it("rejects a nonsense number rather than coercing it", () => {
    withRequired({ EAIT__BACKEND__MAX_UPLOAD_MB: "twenty" });
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__MAX_UPLOAD_MB/);
  });

  it("refuses a photo limit below one, which would accept no photo at all", () => {
    withRequired({ EAIT__BACKEND__MAX_PHOTOS_PER_MEAL: "0" });
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__MAX_PHOTOS_PER_MEAL/);
  });

  it("splits audience lists and drops the empties", () => {
    withRequired({ EAIT__BACKEND__APPLE_AUDIENCES: "com.eait.fit.ios, com.eait.fit.ios.dev ,", EAIT__BACKEND__GOOGLE_AUDIENCES: "" });
    const c = loadConfig();
    expect(c.appleAudiences).toEqual(["com.eait.fit.ios", "com.eait.fit.ios.dev"]);
    // Empty means the provider is OFF, and its route refuses rather than verifying without an
    // audience check. It must never become `[""]`, which would be an audience nothing matches.
    expect(c.googleAudiences).toEqual([]);
  });

  // The other hosts the SAME web surface answers on (#995): one name is the primary, the rest
  // are aliases — a comma-separated list of https origins, because the redirect_uri a provider is
  // told about is built from whichever of them served the request.
  it("reads the web aliases, each an https origin, empty by default", () => {
    withRequired();
    expect(loadConfig().publicWebAliases).toEqual([]);
    // Canonical origins come back: the consent check string-compares this value against a request's
    // Origin header, which a browser always sends normalized.
    withRequired({ EAIT__BACKEND__PUBLIC_WEB_ALIASES: " https://APP.calodex.app:443/ , https://calodex.example " });
    expect(loadConfig().publicWebAliases).toEqual(["https://app.calodex.app", "https://calodex.example"]);
  });

  it("refuses an alias that is not an https origin, at boot rather than per request", () => {
    for (const bad of ["http://app.calodex.app", "app.calodex.app", "https://app.calodex.app/start", "https://a.example/?x=1", "https://a.example/#f"]) {
      withRequired({ EAIT__BACKEND__PUBLIC_WEB_ALIASES: bad });
      expect(() => loadConfig()).toThrow(/EAIT__BACKEND__PUBLIC_WEB_ALIASES/);
    }
  });
});

describe("redact", () => {
  it("keeps the key and the database password out of a printable config", () => {
    withRequired();
    const printed = JSON.stringify(redact(loadConfig()));
    expect(printed).not.toContain("test-key-not-real");
    expect(printed).not.toContain(":p@");
    expect(printed).toContain("***");
  });

  it("keeps the Google web client secret out of it too", () => {
    withRequired({
      EAIT__BACKEND__GOOGLE_AUDIENCES: "web.apps.googleusercontent.com",
      EAIT__BACKEND__GOOGLE_WEB_CLIENT_ID: "web.apps.googleusercontent.com",
      EAIT__BACKEND__GOOGLE_WEB_CLIENT_SECRET: "GOCSPX-not-a-real-secret",
    });
    const printed = JSON.stringify(redact(loadConfig()));
    expect(printed).not.toContain("GOCSPX-not-a-real-secret");
    // The id is not a secret and is worth reading in a boot log — it says which client /start uses.
    expect(printed).toContain("web.apps.googleusercontent.com");
  });

  it("keeps the store-review code out of it, normalising the address it is for", () => {
    withRequired({ EAIT__BACKEND__STORE_REVIEW_EMAIL: " Review@EAIT.fit ", EAIT__BACKEND__STORE_REVIEW_CODE: "987654" });
    const config = loadConfig();
    expect(config.storeReviewEmail).toBe("review@eait.fit");
    expect(JSON.stringify(redact(config))).not.toContain("987654");
  });

  it("switches the store-review sign-in off when the code is not six digits the app can type", () => {
    for (const code of ["12345", "1234567", "abcdef", "12 456"]) {
      withRequired({ EAIT__BACKEND__STORE_REVIEW_EMAIL: "review@eait.fit", EAIT__BACKEND__STORE_REVIEW_CODE: code });
      const config = loadConfig();
      expect([config.storeReviewEmail, config.storeReviewCode]).toEqual(["", ""]);
    }
  });
});

// ── Onboarding in a browser ──────────────────────────────────────────────────────────────────
//
// Both refusals below have the same shape and the same reason: a `/start` that renders, consents
// and then fails is worse than one that answers 404, and neither failure is visible from outside.
describe("the web onboarding", () => {
  it("refuses a web client id that is not in the audience list", () => {
    withRequired({
      EAIT__BACKEND__GOOGLE_AUDIENCES: "ios.apps.googleusercontent.com",
      EAIT__BACKEND__GOOGLE_WEB_CLIENT_ID: "web.apps.googleusercontent.com",
      EAIT__BACKEND__GOOGLE_WEB_CLIENT_SECRET: "s",
    });
    expect(() => loadConfig()).toThrow(/GOOGLE_AUDIENCES/);
  });

  it("accepts one that is, and stays off when no id is set at all", () => {
    withRequired({
      EAIT__BACKEND__GOOGLE_AUDIENCES: "ios.apps.googleusercontent.com, web.apps.googleusercontent.com",
      EAIT__BACKEND__GOOGLE_WEB_CLIENT_ID: "web.apps.googleusercontent.com",
    });
    expect(loadConfig().googleWebClientId).toBe("web.apps.googleusercontent.com");
    withRequired({ EAIT__BACKEND__GOOGLE_AUDIENCES: "" });
    delete process.env.EAIT__BACKEND__GOOGLE_WEB_CLIENT_ID;
    expect(loadConfig().googleWebClientId).toBe("");
  });

  // Sign in with Apple in a browser is a SECOND CLIENT — a Service ID, not the bundle id — so it
  // has its own audience, its own key, and its own version of every way to configure it half-way.
  it("accepts the four Apple web settings together", () => {
    withRequired(APPLE_WEB);
    const c = loadConfig();
    expect(c.appleServiceId).toBe("fit.eait.web");
    expect(c.appleTeamId).toBe("TEAM123456");
    expect(c.appleKeyId).toBe("KEY1234567");
    expect(c.applePrivateKey).toContain("BEGIN PRIVATE KEY");
    // The bundle id is still in the list. The app signs in as that and a browser as the Service ID;
    // dropping either silently switches off one of the two surfaces.
    expect(c.appleAudiences).toContain("com.eait.fit.ios");
  });

  it("refuses three of the four, naming the one that is missing", () => {
    const { EAIT__BACKEND__APPLE_KEY_ID: _omitted, ...three } = APPLE_WEB;
    withRequired(three);
    expect(() => loadConfig()).toThrow(/APPLE_KEY_ID/);
  });

  it("refuses a Service ID that is not in the Apple audience list", () => {
    withRequired({ ...APPLE_WEB, EAIT__BACKEND__APPLE_AUDIENCES: "com.eait.fit.ios" });
    expect(() => loadConfig()).toThrow(/APPLE_AUDIENCES/);
  });

  it("refuses a private key that is not a PKCS#8 PEM, at boot rather than mid-callback", () => {
    withRequired({ ...APPLE_WEB, EAIT__BACKEND__APPLE_PRIVATE_KEY: "MIGHAgEAMBMGByqGSM49" });
    expect(() => loadConfig()).toThrow(/PKCS#8/);
  });

  it("puts the newlines back into a key written on one line", () => {
    // Which is how it has to travel: a `.env` file, a compose `environment:` block and an ansible
    // template have three different answers to a literal newline in a value, and one answer to
    // `\n`.
    withRequired({
      ...APPLE_WEB,
      EAIT__BACKEND__APPLE_PRIVATE_KEY: P8.replace(/\n/g, "\\n"),
    });
    expect(loadConfig().applePrivateKey).toBe(P8);
  });

  it("keeps the Apple private key out of a printed config", () => {
    withRequired(APPLE_WEB);
    const printed = JSON.stringify(redact(loadConfig()));
    expect(printed).not.toContain("MIGHAgEAMBMGByqGSM49");
    // The Service ID, the team and the key id are not secrets and say which client /start uses.
    expect(printed).toContain("fit.eait.web");
    expect(printed).toContain("KEY1234567");
  });

  it("stays off when none of the four is set, which is every host that has not created one", () => {
    withRequired();
    const c = loadConfig();
    expect(c.appleServiceId).toBe("");
    expect(c.applePrivateKey).toBe("");
  });

  it("refuses a checkout link with no {userId} in it", () => {
    withRequired({ EAIT__BACKEND__WEB_CHECKOUT_URL: "https://pay.rev.cat/eait" });
    expect(() => loadConfig()).toThrow(/\{userId\}/);
  });

  // The web paywall's plans and exit offer are the operator's (#77): a self-hosted instance may
  // sell nothing at all, and "nothing" is every URL empty.
  describe("the web paywall", () => {
    const SELLS = {
      EAIT__BACKEND__WEB_CHECKOUT_YEARLY_URL: "https://pay.rev.cat/y/{userId}",
      EAIT__BACKEND__WEB_PRICE_YEARLY: "39.99",
      EAIT__BACKEND__WEB_CURRENCY: "EUR",
    };

    it("sells nothing by default — no plans, no exit offer, no trial line", () => {
      withRequired();
      const w = loadConfig().webPaywall;
      expect(w).toEqual({
        yearlyCheckoutUrl: "", monthlyCheckoutUrl: "",
        yearlyPrice: 0, monthlyPrice: 0, yearlyTrialDays: 0, monthlyTrialDays: 0,
        exitOfferCheckoutUrl: "", exitOfferPrice: 0, exitOfferRegularPrice: 0,
        currency: "",
      });
    });

    it("reads both plans, the prices and the exit offer", () => {
      withRequired({
        ...SELLS,
        EAIT__BACKEND__WEB_CHECKOUT_MONTHLY_URL: "https://pay.rev.cat/m/{userId}",
        EAIT__BACKEND__WEB_PRICE_MONTHLY: "4.99",
        EAIT__BACKEND__WEB_TRIAL_DAYS_YEARLY: "7",
        EAIT__BACKEND__WEB_TRIAL_DAYS_MONTHLY: "0",
        EAIT__BACKEND__WEB_EXIT_OFFER_URL: "https://pay.rev.cat/u/{userId}",
        EAIT__BACKEND__WEB_EXIT_OFFER_PRICE: "23.99",
      });
      expect(loadConfig().webPaywall).toEqual({
        yearlyCheckoutUrl: "https://pay.rev.cat/y/{userId}",
        monthlyCheckoutUrl: "https://pay.rev.cat/m/{userId}",
        yearlyPrice: 39.99,
        monthlyPrice: 4.99,
        yearlyTrialDays: 7,
        monthlyTrialDays: 0,
        exitOfferCheckoutUrl: "https://pay.rev.cat/u/{userId}",
        exitOfferPrice: 23.99,
        // The struck-through anchor defaults to the regular yearly price.
        exitOfferRegularPrice: 39.99,
        currency: "EUR",
      });
    });

    it("keeps the retired one-plan trial variable as Yearly's fallback for one release, with the named key winning", () => {
      withRequired({ ...SELLS, EAIT__BACKEND__WEB_TRIAL_DAYS: "7" });
      expect(loadConfig().webPaywall.yearlyTrialDays).toBe(7);
      expect(loadConfig().webPaywall.monthlyTrialDays).toBe(0);
      withRequired({ ...SELLS, EAIT__BACKEND__WEB_TRIAL_DAYS: "7", EAIT__BACKEND__WEB_TRIAL_DAYS_YEARLY: "3" });
      expect(loadConfig().webPaywall.yearlyTrialDays).toBe(3);
    });

    it("refuses an exit offer that does not undercut the regular price — there is no offer to show", () => {
      withRequired({ ...SELLS,
        EAIT__BACKEND__WEB_EXIT_OFFER_URL: "https://pay.rev.cat/u/{userId}",
        EAIT__BACKEND__WEB_EXIT_OFFER_PRICE: "39.99" });
      expect(() => loadConfig()).toThrow(/WEB_EXIT_OFFER_PRICE/);
      clear();
      withRequired({ ...SELLS,
        EAIT__BACKEND__WEB_EXIT_OFFER_URL: "https://pay.rev.cat/u/{userId}",
        EAIT__BACKEND__WEB_EXIT_OFFER_PRICE: "44.99" });
      expect(() => loadConfig()).toThrow(/WEB_EXIT_OFFER_PRICE/);
    });

    it("measures 'undercut' against twelve monthlies when a monthly plan is sold (#3442)", () => {
      withRequired({ ...SELLS,
        EAIT__BACKEND__WEB_CHECKOUT_MONTHLY_URL: "https://pay.rev.cat/m/{userId}",
        EAIT__BACKEND__WEB_PRICE_MONTHLY: "4.99",
        EAIT__BACKEND__WEB_EXIT_OFFER_URL: "https://pay.rev.cat/u/{userId}",
        EAIT__BACKEND__WEB_EXIT_OFFER_PRICE: "44.99" });
      expect(loadConfig().webPaywall.exitOfferPrice).toBe(44.99);
      clear();
      withRequired({ ...SELLS,
        EAIT__BACKEND__WEB_CHECKOUT_MONTHLY_URL: "https://pay.rev.cat/m/{userId}",
        EAIT__BACKEND__WEB_PRICE_MONTHLY: "4.99",
        EAIT__BACKEND__WEB_EXIT_OFFER_URL: "https://pay.rev.cat/u/{userId}",
        EAIT__BACKEND__WEB_EXIT_OFFER_PRICE: "59.88" });
      expect(() => loadConfig()).toThrow(/WEB_EXIT_OFFER_PRICE/);
    });

    it("lets the exit offer's anchor be set apart from the yearly price", () => {
      withRequired({
        ...SELLS,
        EAIT__BACKEND__WEB_EXIT_OFFER_URL: "https://pay.rev.cat/u/{userId}",
        EAIT__BACKEND__WEB_EXIT_OFFER_PRICE: "23.99",
        EAIT__BACKEND__WEB_EXIT_OFFER_REGULAR_PRICE: "59.99",
      });
      expect(loadConfig().webPaywall.exitOfferRegularPrice).toBe(59.99);
    });

    it("refuses EVERY checkout template that cannot name the account, whichever plan it prices", () => {
      for (const v of [
        "EAIT__BACKEND__WEB_CHECKOUT_YEARLY_URL", "EAIT__BACKEND__WEB_CHECKOUT_MONTHLY_URL",
        "EAIT__BACKEND__WEB_EXIT_OFFER_URL", "EAIT__BACKEND__WEB_CHECKOUT_URL",
      ]) {
        withRequired({ [v]: "https://pay.rev.cat/eait" });
        expect(() => loadConfig()).toThrow(new RegExp(v));
        clear();
      }
    });

    it("refuses a checkout that cannot name its price, and a price that is not one", () => {
      withRequired({ EAIT__BACKEND__WEB_CHECKOUT_YEARLY_URL: "https://pay.rev.cat/y/{userId}", EAIT__BACKEND__WEB_CURRENCY: "EUR" });
      expect(() => loadConfig()).toThrow(/WEB_PRICE_YEARLY/);
      withRequired({ ...SELLS, EAIT__BACKEND__WEB_PRICE_YEARLY: "cheap" });
      expect(() => loadConfig()).toThrow(/WEB_PRICE_YEARLY/);
    });

    it("refuses to sell anything in a currency it cannot format", () => {
      withRequired({ ...SELLS, EAIT__BACKEND__WEB_CURRENCY: "" });
      expect(() => loadConfig()).toThrow(/WEB_CURRENCY/);
      clear();
      withRequired({ ...SELLS, EAIT__BACKEND__WEB_CURRENCY: "EURO" });
      expect(() => loadConfig()).toThrow(/WEB_CURRENCY/);
      // …but a host that sells nothing needs no currency at all.
      clear();
      withRequired({ EAIT__BACKEND__WEB_CURRENCY: "EURO" });
      expect(() => loadConfig()).not.toThrow();
    });

    it("still honours the pre-plans variable as the yearly checkout, for one release", () => {
      withRequired({ ...SELLS, EAIT__BACKEND__WEB_CHECKOUT_URL: "https://pay.rev.cat/old/{userId}" });
      delete process.env.EAIT__BACKEND__WEB_CHECKOUT_YEARLY_URL;
      expect(loadConfig().webPaywall.yearlyCheckoutUrl).toBe("https://pay.rev.cat/old/{userId}");
      // The named key wins when a deploy sets both mid-upgrade.
      withRequired({ ...SELLS, EAIT__BACKEND__WEB_CHECKOUT_URL: "https://pay.rev.cat/old/{userId}" });
      expect(loadConfig().webPaywall.yearlyCheckoutUrl).toBe("https://pay.rev.cat/y/{userId}");
    });
  });
});

// The New Year promotion window (ieat-app#3604): the operator's dates, percent and codes, all
// empty = no promotion. Half a promotion is refused at boot, like half a web paywall.
describe("the New Year promotion", () => {
  const WINDOW = {
    EAIT__BACKEND__PROMO_NEWYEAR_FROM: "2026-12-26T00:00:00Z",
    EAIT__BACKEND__PROMO_NEWYEAR_UNTIL: "2027-01-08T00:00:00+01:00",
    EAIT__BACKEND__PROMO_NEWYEAR_PERCENT: "40",
  };

  it("is off by default", () => {
    withRequired();
    expect(loadConfig().promoNewYear).toBeNull();
    expect(configDefaults().promoNewYear).toBeNull();
  });

  it("is still off when only the trial is set — the env files ship TRIAL_DAYS=0", () => {
    withRequired({ EAIT__BACKEND__PROMO_NEWYEAR_TRIAL_DAYS: "0" });
    expect(loadConfig().promoNewYear).toBeNull();
  });

  it("reads the window, the percent, the trial, the iOS code and the web checkout", () => {
    withRequired({ ...WINDOW,
      EAIT__BACKEND__PROMO_NEWYEAR_TRIAL_DAYS: "7",
      EAIT__BACKEND__PROMO_NEWYEAR_IOS_CODE: "NEWYEAR",
      EAIT__BACKEND__PROMO_NEWYEAR_IOS_OFFER: " newyear-v2 ",
      EAIT__BACKEND__WEB_CHECKOUT_YEARLY_URL: "https://pay.rev.cat/y/{userId}",
      EAIT__BACKEND__WEB_PRICE_YEARLY: "39.99",
      EAIT__BACKEND__WEB_CURRENCY: "EUR",
      EAIT__BACKEND__WEB_CHECKOUT_NEWYEAR_URL: "https://pay.rev.cat/ny/{userId}",
      EAIT__BACKEND__WEB_PRICE_NEWYEAR: "23.99" });
    expect(loadConfig().promoNewYear).toEqual({
      from: "2026-12-26T00:00:00.000Z",
      until: "2027-01-07T23:00:00.000Z",
      percent: 40,
      trialDays: 7,
      iosCode: "NEWYEAR",
      iosOffer: "newyear-v2",
      iosLegacyCode: "",
      iosLegacyExcludedCountries: ["my"],
      webCheckoutUrl: "https://pay.rev.cat/ny/{userId}",
      webPrice: 23.99,
      skipTrialStep: true,
    });
  });

  it("defaults the trial to none and the codes to empty", () => {
    withRequired(WINDOW);
    expect(loadConfig().promoNewYear).toMatchObject({ trialDays: 0, iosCode: "", iosOffer: "", webCheckoutUrl: "", webPrice: 0 });
  });

  // ieat-app#3606: the web paywall draws the promotion's yearly price, so a web checkout for it
  // without that price is a card with a hole in it — refused like a plan without its price.
  const SELLS_YEARLY = {
    EAIT__BACKEND__WEB_CHECKOUT_YEARLY_URL: "https://pay.rev.cat/y/{userId}",
    EAIT__BACKEND__WEB_PRICE_YEARLY: "39.99",
    EAIT__BACKEND__WEB_CURRENCY: "EUR",
  };
  const NY_CHECKOUT = { EAIT__BACKEND__WEB_CHECKOUT_NEWYEAR_URL: "https://pay.rev.cat/ny/{userId}" };

  it("reads the web promotion's price", () => {
    withRequired({ ...WINDOW, ...SELLS_YEARLY, ...NY_CHECKOUT, EAIT__BACKEND__WEB_PRICE_NEWYEAR: "23.99" });
    expect(loadConfig().promoNewYear?.webPrice).toBe(23.99);
    expect(demoConfig().promoNewYear?.webPrice).toBe(23.99);
  });

  it("refuses a web checkout for the promotion without its price, or a price that is not one", () => {
    withRequired({ ...WINDOW, ...SELLS_YEARLY, ...NY_CHECKOUT });
    expect(() => loadConfig()).toThrow(/WEB_PRICE_NEWYEAR/);
    clear();
    withRequired({ ...WINDOW, ...SELLS_YEARLY, ...NY_CHECKOUT, EAIT__BACKEND__WEB_PRICE_NEWYEAR: "cheap" });
    expect(() => loadConfig()).toThrow(/WEB_PRICE_NEWYEAR/);
  });

  it("refuses a promotion price that does not undercut the regular yearly price", () => {
    for (const p of ["39.99", "44.99"]) {
      withRequired({ ...WINDOW, ...SELLS_YEARLY, ...NY_CHECKOUT, EAIT__BACKEND__WEB_PRICE_NEWYEAR: p });
      expect(() => loadConfig()).toThrow(/WEB_PRICE_NEWYEAR/);
      clear();
    }
    // …and with no yearly plan sold there is nothing for it to undercut.
    withRequired({ ...WINDOW, ...NY_CHECKOUT, EAIT__BACKEND__WEB_PRICE_NEWYEAR: "23.99" });
    expect(() => loadConfig()).toThrow(/WEB_PRICE_NEWYEAR/);
  });

  it("refuses a band that promises more than the price gives — PERCENT off yearly, in whole cents", () => {
    // 39.99 at −40% is 23.994: 23.99 keeps the promise, 24.00 breaks it by a fraction of a cent.
    withRequired({ ...WINDOW, ...SELLS_YEARLY, ...NY_CHECKOUT, EAIT__BACKEND__WEB_PRICE_NEWYEAR: "24.00" });
    expect(() => loadConfig()).toThrow(/WEB_PRICE_NEWYEAR.*PROMO_NEWYEAR_PERCENT|PROMO_NEWYEAR_PERCENT.*WEB_PRICE_NEWYEAR/);
    clear();
    withRequired({ ...WINDOW, ...SELLS_YEARLY, ...NY_CHECKOUT, EAIT__BACKEND__PROMO_NEWYEAR_PERCENT: "50", EAIT__BACKEND__WEB_PRICE_NEWYEAR: "23.99" });
    expect(() => loadConfig()).toThrow(/WEB_PRICE_NEWYEAR.*PROMO_NEWYEAR_PERCENT|PROMO_NEWYEAR_PERCENT.*WEB_PRICE_NEWYEAR/);
    clear();
    // A price deeper than the band is fine: the band never overstates.
    withRequired({ ...WINDOW, ...SELLS_YEARLY, ...NY_CHECKOUT, EAIT__BACKEND__WEB_PRICE_NEWYEAR: "19.99" });
    expect(loadConfig().promoNewYear?.webPrice).toBe(19.99);
  });

  // The try-for-free step during the promotion (ieat-app#3606): skipped unless the operator says not.
  it("skips the try-for-free step by default, and keeps it on 0 or false", () => {
    withRequired(WINDOW);
    expect(loadConfig().promoNewYear?.skipTrialStep).toBe(true);
    for (const v of ["0", "false"]) {
      clear();
      withRequired({ ...WINDOW, EAIT__BACKEND__PROMO_NEWYEAR_SKIP_TRIAL_STEP: v });
      expect(loadConfig().promoNewYear?.skipTrialStep).toBe(false);
      expect(demoConfig().promoNewYear?.skipTrialStep).toBe(false);
    }
  });

  it("does not count the trial-step flag as a promotion setting — the env files ship it", () => {
    for (const v of ["1", "0"]) {
      withRequired({ EAIT__BACKEND__PROMO_NEWYEAR_SKIP_TRIAL_STEP: v });
      expect(loadConfig().promoNewYear).toBeNull();
      clear();
    }
  });

  it("counts the promotion price as a promotion setting", () => {
    withRequired({ EAIT__BACKEND__WEB_PRICE_NEWYEAR: "23.99" });
    expect(() => loadConfig()).toThrow(/PROMO_NEWYEAR_FROM/);
  });

  it("refuses an iOS code without the offer its prices belong to, and an offer without a code", () => {
    withRequired({ ...WINDOW, EAIT__BACKEND__PROMO_NEWYEAR_IOS_CODE: "NEWYEAR" });
    expect(() => loadConfig()).toThrow(/PROMO_NEWYEAR_IOS_OFFER/);
    clear();
    withRequired({ ...WINDOW, EAIT__BACKEND__PROMO_NEWYEAR_IOS_OFFER: "newyear-v2" });
    expect(() => loadConfig()).toThrow(/PROMO_NEWYEAR_IOS_CODE/);
  });

  it("excludes Malaysia from the older builds' code unless the list says otherwise; `none` excludes nobody", () => {
    const read = (v?: string) => {
      clear();
      withRequired({ ...WINDOW, EAIT__BACKEND__PROMO_NEWYEAR_IOS_LEGACY_CODE: "OLDCODE", ...(v === undefined ? {} : { EAIT__BACKEND__PROMO_NEWYEAR_IOS_LEGACY_EXCLUDED_COUNTRIES: v }) });
      return loadConfig().promoNewYear;
    };
    expect(read()).toMatchObject({ iosLegacyCode: "OLDCODE", iosLegacyExcludedCountries: ["my"] });
    expect(read("")?.iosLegacyExcludedCountries).toEqual(["my"]);
    expect(read("MY, br")?.iosLegacyExcludedCountries).toEqual(["my", "br"]);
    expect(read("none")?.iosLegacyExcludedCountries).toEqual([]);
    for (const bad of ["MYS", "none,my", "Malaysia", "other"]) expect(() => read(bad)).toThrow(/EXCLUDED_COUNTRIES/);
  });

  it("refuses one code for both offers: a code belongs to one offer, and the older builds' price is the other's", () => {
    withRequired({ ...WINDOW, EAIT__BACKEND__PROMO_NEWYEAR_IOS_CODE: "NEWYEAR", EAIT__BACKEND__PROMO_NEWYEAR_IOS_OFFER: "newyear-v2", EAIT__BACKEND__PROMO_NEWYEAR_IOS_LEGACY_CODE: "newyear" });
    expect(() => loadConfig()).toThrow(/IOS_LEGACY_CODE/);
  });

  it("does not count the excluded countries as a promotion setting, and refuses the older builds' code without a window", () => {
    withRequired({ EAIT__BACKEND__PROMO_NEWYEAR_IOS_LEGACY_EXCLUDED_COUNTRIES: "MY" });
    expect(loadConfig().promoNewYear).toBeNull();
    clear();
    withRequired({ EAIT__BACKEND__PROMO_NEWYEAR_IOS_LEGACY_CODE: "OLDCODE" });
    expect(() => loadConfig()).toThrow(/PROMO_NEWYEAR_FROM/);
  });

  it("refuses half a window", () => {
    withRequired({ ...WINDOW, EAIT__BACKEND__PROMO_NEWYEAR_UNTIL: "" });
    expect(() => loadConfig()).toThrow(/PROMO_NEWYEAR/);
    clear();
    withRequired({ ...WINDOW, EAIT__BACKEND__PROMO_NEWYEAR_FROM: "" });
    expect(() => loadConfig()).toThrow(/PROMO_NEWYEAR/);
  });

  it("refuses any promotion setting without a window", () => {
    for (const [k, v] of [
      ["EAIT__BACKEND__PROMO_NEWYEAR_PERCENT", "40"],
      ["EAIT__BACKEND__PROMO_NEWYEAR_TRIAL_DAYS", "7"],
      ["EAIT__BACKEND__PROMO_NEWYEAR_IOS_CODE", "NEWYEAR"],
      ["EAIT__BACKEND__PROMO_NEWYEAR_IOS_OFFER", "newyear-v2"],
      ["EAIT__BACKEND__WEB_CHECKOUT_NEWYEAR_URL", "https://pay.rev.cat/ny/{userId}"],
    ] as const) {
      withRequired({ [k]: v });
      expect(() => loadConfig()).toThrow(/PROMO_NEWYEAR_FROM/);
      clear();
    }
  });

  it("refuses a window that ends before it begins, or an instant with no zone", () => {
    withRequired({ ...WINDOW, EAIT__BACKEND__PROMO_NEWYEAR_UNTIL: "2026-12-26T00:00:00Z" });
    expect(() => loadConfig()).toThrow(/PROMO_NEWYEAR_UNTIL/);
    clear();
    withRequired({ ...WINDOW, EAIT__BACKEND__PROMO_NEWYEAR_FROM: "2026-12-26" });
    expect(() => loadConfig()).toThrow(/PROMO_NEWYEAR_FROM/);
    clear();
    withRequired({ ...WINDOW, EAIT__BACKEND__PROMO_NEWYEAR_UNTIL: "soon" });
    expect(() => loadConfig()).toThrow(/PROMO_NEWYEAR_UNTIL/);
  });

  it("refuses a window with no percent, or one outside 1–90", () => {
    for (const p of ["", "0", "91", "12.5", "forty"]) {
      withRequired({ ...WINDOW, EAIT__BACKEND__PROMO_NEWYEAR_PERCENT: p });
      expect(() => loadConfig()).toThrow(/PROMO_NEWYEAR_PERCENT/);
      clear();
    }
    withRequired({ ...WINDOW, EAIT__BACKEND__PROMO_NEWYEAR_PERCENT: "90" });
    expect(loadConfig().promoNewYear?.percent).toBe(90);
  });

  it("refuses a web checkout that cannot name the account", () => {
    withRequired({ ...WINDOW, EAIT__BACKEND__WEB_CHECKOUT_NEWYEAR_URL: "https://pay.rev.cat/ny" });
    expect(() => loadConfig()).toThrow(/WEB_CHECKOUT_NEWYEAR_URL/);
  });

  it("is read by the demo too", () => {
    withRequired(WINDOW);
    expect(demoConfig().promoNewYear?.percent).toBe(40);
  });
});

// ── The paid tier ────────────────────────────────────────────────────────────────────────────
//
// Everything here is off or free by default. A server that was never told about RevenueCat has no
// webhook, grants nobody anything, and gives every account the free cap — which is exactly what
// every deployment did before any of this existed.
describe("the paid tier", () => {
  it("is dormant by default: no webhook, sandbox refused", () => {
    withRequired();
    const c = loadConfig();
    expect(c.revenueCatWebhookToken).toBe("");
    expect(c.revenueCatAcceptSandbox).toBe(false);
  });

  it("reads the paid cap and the sandbox switch", () => {
    withRequired({
      EAIT__BACKEND__PAID_DAILY_PHOTO_CAP: "99",
      EAIT__BACKEND__REVENUECAT_ACCEPT_SANDBOX: "1",
    });
    const c = loadConfig();
    expect(c.paidDailyPhotoCap).toBe(99);
    expect(c.revenueCatAcceptSandbox).toBe(true);
  });

  // #899: a friend's week and the referrer's reward per product. Unset is a week for the friend
  // and no per-product override — the engine then tells a yearly product by its name.
  it("reads the referral weeks, and refuses a reward entry it cannot read", () => {
    withRequired();
    expect(loadConfig()).toMatchObject({ referralFriendDays: 7, referralRewardDays: {} });
    withRequired({
      EAIT__BACKEND__REFERRAL_FRIEND_DAYS: "10",
      EAIT__BACKEND__REFERRAL_REWARD_DAYS: " com.example.annual = 14 , com.example.month=7 ",
    });
    expect(loadConfig()).toMatchObject({
      referralFriendDays: 10, referralRewardDays: { "com.example.annual": 14, "com.example.month": 7 },
    });
    withRequired({ EAIT__BACKEND__REFERRAL_REWARD_DAYS: "yearly" });
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__REFERRAL_REWARD_DAYS/);
    withRequired({ EAIT__BACKEND__REFERRAL_REWARD_DAYS: "yearly=-1" });
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__REFERRAL_REWARD_DAYS/);
  });

  it("takes an https App Store link or none", () => {
    withRequired();
    expect(loadConfig().appStoreUrl).toBe("");
    withRequired({ EAIT__BACKEND__APP_STORE_URL: "https://apps.apple.com/app/id0000000000" });
    expect(loadConfig().appStoreUrl).toBe("https://apps.apple.com/app/id0000000000");
    withRequired({ EAIT__BACKEND__APP_STORE_URL: "javascript:alert(1)" });
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__APP_STORE_URL/);
    // #998: the invite page parses this URL per request — a value that passes the prefix check but
    // does not parse is a startup error, not a 500 a request at a time.
    withRequired({ EAIT__BACKEND__APP_STORE_URL: "https://x:99999" });
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__APP_STORE_URL/);
    withRequired({ EAIT__BACKEND__APP_STORE_URL: "https://#" });
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__APP_STORE_URL/);
  });

  // The old per-day free cap described a tier that no longer exists. Setting it must be a startup
  // error, not a silently ignored variable on a host provisioned before the rename.
  it("refuses the retired free daily cap", () => {
    withRequired({ EAIT__BACKEND__USER_DAILY_PHOTO_CAP: "20" });
    expect(() => loadConfig()).toThrow(/USER_DAILY_PHOTO_CAP/);
  });

  // ieat-app#2364: there is no free sample; a host still setting it is told so rather than ignored.
  // Kirill (ieat-app#2364): self-hosting gets ONE switch; production never sets it.
  it("runs the paywall unless a self-hoster switches it off, and refuses anything else", () => {
    withRequired();
    expect(loadConfig().paywall).toBe(true);
    withRequired({ EAIT__BACKEND__PAYWALL: "off" });
    expect(loadConfig().paywall).toBe(false);
    withRequired({ EAIT__BACKEND__PAYWALL: "on" });
    expect(loadConfig().paywall).toBe(true);
    withRequired({ EAIT__BACKEND__PAYWALL: "false" });
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__PAYWALL/);
  });

  it("reads EAIT__BACKEND__FREE_ANALYSES (default 0) and refuses invalid values (#3942)", () => {
    withRequired();
    expect(loadConfig().freeAnalyses).toBe(0);
    withRequired({ EAIT__BACKEND__FREE_ANALYSES: "3" });
    expect(loadConfig().freeAnalyses).toBe(3);
    withRequired({ EAIT__BACKEND__FREE_ANALYSES: "0" });
    expect(loadConfig().freeAnalyses).toBe(0);
    withRequired({ EAIT__BACKEND__FREE_ANALYSES: "-1" });
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__FREE_ANALYSES/);
    withRequired({ EAIT__BACKEND__FREE_ANALYSES: "abc" });
    expect(() => loadConfig()).toThrow(/EAIT__BACKEND__FREE_ANALYSES/);
  });

  it("names which entitlement grants the tier, defaulting to pro", () => {
    withRequired();
    expect(loadConfig().revenueCatEntitlementId).toBe("eait_fit_pro");
    withRequired({ EAIT__BACKEND__REVENUECAT_ENTITLEMENT_ID: "lifetime" });
    expect(loadConfig().revenueCatEntitlementId).toBe("lifetime");
  });

  // Set-and-weak is the dangerous state: it looks protected and is not, and what is behind it is
  // the ability to mark any account paid.
  it("refuses a webhook token too short to be one", () => {
    withRequired({ EAIT__BACKEND__REVENUECAT_WEBHOOK_TOKEN: "short" });
    expect(() => loadConfig()).toThrow(/REVENUECAT_WEBHOOK_TOKEN/);
  });

  // RevenueCat sends it verbatim as an Authorization header. A space makes it a header the server
  // parses differently from the one the dashboard shows, and every delivery 404s.
  it("refuses a webhook token with whitespace in it", () => {
    withRequired({ EAIT__BACKEND__REVENUECAT_WEBHOOK_TOKEN: "a".repeat(12) + " " + "b".repeat(12) });
    expect(() => loadConfig()).toThrow(/whitespace/);
  });

  it("accepts a long one", () => {
    withRequired({ EAIT__BACKEND__REVENUECAT_WEBHOOK_TOKEN: "z".repeat(40) });
    expect(loadConfig().revenueCatWebhookToken).toBe("z".repeat(40));
  });

  it("never prints the webhook token", () => {
    withRequired({ EAIT__BACKEND__REVENUECAT_WEBHOOK_TOKEN: "z".repeat(40) });
    const shown = JSON.stringify(redact(loadConfig()));
    expect(shown).not.toContain("z".repeat(40));
    expect(shown).toContain("***");
  });
});

// ── Notifications ────────────────────────────────────────────────────────────────────────────
//
// Off by default and silent by default. A server that was never told about Expo sends nothing, and
// one that was told to send without a credential still sends nothing — Expo accepts unauthenticated
// pushes, and the fallback must not be to make one.
describe("notifications", () => {
  it("is off, unauthenticated and at 20:30 by default", () => {
    withRequired();
    const c = loadConfig();
    expect(c.pushEnabled).toBe(false);
    expect(c.expoPushAccessToken).toBe("");
    expect(c.eveningLineTime).toEqual({ hour: 20, minute: 30 });
  });

  it("reads the switch, the credential and the time", () => {
    withRequired({
      EAIT__BACKEND__PUSH_ENABLED: "true",
      EAIT__BACKEND__EXPO_PUSH_ACCESS_TOKEN: "expo-token-not-real",
      EAIT__BACKEND__EVENING_LINE_TIME: "21:05",
      EAIT__BACKEND__PUSH_TIMEOUT_MS: "5000",
    });
    const c = loadConfig();
    expect(c.pushEnabled).toBe(true);
    expect(c.expoPushAccessToken).toBe("expo-token-not-real");
    expect(c.eveningLineTime).toEqual({ hour: 21, minute: 5 });
    expect(c.pushTimeoutMs).toBe(5000);
  });

  it("refuses a time that is not HH:MM rather than falling back to 20:30", () => {
    for (const bad of ["2030", "24:00", "8:5", "20:60", "twenty thirty"]) {
      withRequired({ EAIT__BACKEND__EVENING_LINE_TIME: bad });
      expect(() => loadConfig()).toThrow(/EVENING_LINE_TIME/);
    }
  });

  it("keeps the Expo credential out of a printable config", () => {
    withRequired({ EAIT__BACKEND__EXPO_PUSH_ACCESS_TOKEN: "expo-token-not-real" });
    const printed = JSON.stringify(redact(loadConfig()));
    expect(printed).not.toContain("expo-token-not-real");
    expect(printed).toContain("***");
  });
});

// ─────────────────────────────────────────────────────────────────────────────────────────────
// A DEMO HAS EXACTLY ONE ADDRESS, SO A PER-ADDRESS LIMIT THERE REFUSES THE TEST SUITE.
//
// `api/ratelimit.ts` bounds the billed routes and the account-minting route per address, because
// `POST /v1/auth/device` mints an account for anybody with a 32-character string. That is the right
// control on a public instance and it is meaningless on a local demo, where every request comes off
// 127.0.0.1 — one bucket for the whole simulator.
//
// `bun run e2e` clears state and mints a fresh account per flow, three flows run 01-onboarding as a
// subflow, and a failed flow is retried once — so a single suite spends well past the production
// default of 20 sign-ins an hour. What the developer then sees is the app's own "Too many sign-ins
// from this network just now", six flows red, and every message naming an app string. A gate that
// fails on its own load, in words that describe the product, is worse than no gate.
// ─────────────────────────────────────────────────────────────────────────────────────────────
describe("demo mode", () => {
  it("does not rate-limit by address, because a demo is one address", () => {
    const d = demoConfig();
    // A full suite is ~15 mints and a few hundred requests; these have to be out of reach of any
    // number of local runs, not merely larger than one.
    expect(d.authRateLimitPerHour).toBeGreaterThanOrEqual(100_000);
    expect(d.linesRateLimitPerHour).toBeGreaterThanOrEqual(100_000);
    expect(d.healthSyncRateLimitPerHour).toBeGreaterThanOrEqual(100_000);
    expect(d.analysisRateLimitPerDay).toBeGreaterThanOrEqual(100_000);
  });

  it("knows the browser's origin, which is a different application on a different port", () => {
    // `./dev up --demo --web` runs the web application beside this backend, and `worktree.sh`
    // derives both ports. A demo that ignored this variable answered `/start` itself and offered no
    // diary on the plan page — a stack that looked configured and sent nobody anywhere.
    const before = process.env.EAIT__BACKEND__PUBLIC_WEB_URL;
    try {
      process.env.EAIT__BACKEND__PUBLIC_WEB_URL = "http://127.0.0.1:8798/";
      // The trailing slash goes, exactly as `loadConfig` drops it — this value is concatenated with
      // a pathname, and two slashes there is a redirect to a URL no route matches.
      expect(demoConfig().publicWebUrl).toBe("http://127.0.0.1:8798");
      delete process.env.EAIT__BACKEND__PUBLIC_WEB_URL;
      expect(demoConfig().publicWebUrl).toBe("");
      // And the aliases with it (#995): a demo drops the read and `--demo` silently loses them.
      process.env.EAIT__BACKEND__PUBLIC_WEB_ALIASES = "https://app.calodex.app";
      expect(demoConfig().publicWebAliases).toEqual(["https://app.calodex.app"]);
      delete process.env.EAIT__BACKEND__PUBLIC_WEB_ALIASES;
      expect(demoConfig().publicWebAliases).toEqual([]);
    } finally {
      if (before === undefined) delete process.env.EAIT__BACKEND__PUBLIC_WEB_URL;
      else process.env.EAIT__BACKEND__PUBLIC_WEB_URL = before;
    }
  });

  it("still starts from the shared defaults, so a new setting is present rather than absent", () => {
    const d = demoConfig();
    expect(d.databaseUrl).toBe("memory://demo");
    expect(d.llmProvider).toBe("demo");
    expect(d.maxPhotosPerMeal).toBe(configDefaults().maxPhotosPerMeal);
  });

  // THE ONE RUNNER THAT NEEDS THE PRODUCTION BEHAVIOUR. `scripts/e2e-boot.sh` sets the limit to 1 because nothing else in this repo can
  // produce a 429 at the door: the suite's other flows each mint a token on launch and would all
  // meet it first. Unset is still a million, so the paragraph above stays true of every other run.
  it("takes the auth limit from its own variable, and refuses the values that mean 'refuse everyone'", () => {
    const NAME = "EAIT__BACKEND__E2E_AUTH_RATE_LIMIT_PER_HOUR";
    const before = process.env[NAME];
    const beforeProd = process.env.EAIT__BACKEND__AUTH_RATE_LIMIT_PER_HOUR;
    try {
      process.env[NAME] = "1";
      expect(demoConfig().authRateLimitPerHour).toBe(1);
      delete process.env[NAME];
      expect(demoConfig().authRateLimitPerHour).toBeGreaterThanOrEqual(100_000);

      // THE PRODUCTION NAME IS NOT READ HERE, and that is the invariant rather than a detail: it
      // arrives from `.env` and from this machine's shell, so honouring it would mean one stray
      // value metering every `./dev up --demo`.
      process.env.EAIT__BACKEND__AUTH_RATE_LIMIT_PER_HOUR = "3";
      expect(demoConfig().authRateLimitPerHour).toBeGreaterThanOrEqual(100_000);
      delete process.env.EAIT__BACKEND__AUTH_RATE_LIMIT_PER_HOUR;

      // ZERO, WHICH `int` ACCEPTS. `ratelimit.ts` admits on `count < limit`, so zero refuses the
      // first sign-in and every one after it — the red suite this whole carve-out is careful about,
      // reachable by spelling the value rather than by leaving it empty.
      process.env[NAME] = "0";
      expect(() => demoConfig()).toThrow(/E2E_AUTH_RATE_LIMIT_PER_HOUR/);
      // THE TWO CASES THAT TELL THE IMPLEMENTATIONS APART, and the reason this test is worth
      // having: a valid number and an unset variable both pass under `Number(env ?? default)` as
      // well as under `int`, so without these the test cannot see the bug. An empty variable there
      // is `Number("")` — zero — and a limit of zero refuses every sign-in, which fails the whole
      // suite at the door in the app's own words. A typo is NaN and does the same.
      process.env[NAME] = "";
      expect(demoConfig().authRateLimitPerHour).toBeGreaterThanOrEqual(100_000);
      // NAMED IN THE MATCHER, like every other throw assertion in this file. A bare `toThrow()`
      // passes on any error, and `demoConfig` reads four other variables that throw on malformed
      // values — with `bun test` auto-loading `.env`, a machine carrying one bad value would make
      // this green even if `int` were dropped altogether.
      process.env[NAME] = "twenty";
      expect(() => demoConfig()).toThrow(/E2E_AUTH_RATE_LIMIT_PER_HOUR/);
    } finally {
      if (before === undefined) delete process.env[NAME];
      else process.env[NAME] = before;
      if (beforeProd === undefined) delete process.env.EAIT__BACKEND__AUTH_RATE_LIMIT_PER_HOUR;
      else process.env.EAIT__BACKEND__AUTH_RATE_LIMIT_PER_HOUR = beforeProd;
    }
  });

  it("leaves the production defaults alone", () => {
    const p = configDefaults();
    expect(p.authRateLimitPerHour).toBe(20);
    expect(p.linesRateLimitPerHour).toBe(120);
  });
});

describe("the Telegram connector's token", () => {
  // Shaped like a token and not one: this repository is public.
  const TOKEN = "123456789:not-a-real-token_not-a-real-token";

  it("is off unless set, and never reaches a printable config", () => {
    withRequired();
    expect(loadConfig().telegramBotToken).toBe("");
    expect(JSON.stringify(redact(loadConfig()))).toContain("telegramBotToken");

    withRequired({ EAIT__BACKEND__TELEGRAM_BOT_TOKEN: ` ${TOKEN}\n` });
    expect(loadConfig().telegramBotToken).toBe(TOKEN);
    const printed = JSON.stringify(redact(loadConfig()));
    expect(printed).not.toContain("not-a-real-token");
    expect(printed).not.toContain("123456789");
  });

  it("is never read under --demo, which never starts the connector", () => {
    process.env.EAIT__BACKEND__TELEGRAM_BOT_TOKEN = TOKEN;
    expect(demoConfig().telegramBotToken).toBe("");
  });

  it("does not take the bot's username from the environment: getMe is the only source", () => {
    withRequired({ EAIT__BACKEND__TELEGRAM_BOT_TOKEN: TOKEN });
    expect(loadConfig().telegramBotUsername).toBe("");
    expect(configDefaults().telegramBotUsername).toBe("");
  });
});

/**
 * The PKCS#8 guard words are ASSEMBLED, and this is what says assembling them changed nothing.
 *
 * `config.ts` builds them from a dash count so no file in this repository carries the dashed BEGIN
 * line a credential scanner matches on — every occurrence was a validation check or a fixture
 * holding no key material, and a gate that only ever cries wolf is a gate somebody switches off.
 * The risk that trade buys is a typo nobody sees: a marker one dash short still reads correctly in
 * a diff, and `applePrivateKeyFromEnv` would then accept keys production rejects and reject the
 * real `.p8` at boot. So the bytes are pinned against a SECOND, independent construction, and the
 * accept/reject table below is the comparison itself, exercised either side of every edge.
 */
describe("the PKCS#8 guard words", () => {
  // Built a different way on purpose: `String.fromCharCode(45)` is the hyphen, and a test that
  // re-used `config.ts`'s own `"-".repeat(5)` would agree with a four-dash typo.
  const dashes = String.fromCharCode(45, 45, 45, 45, 45);

  it("are the bytes a PKCS#8 PEM actually opens and closes with", () => {
    expect(PKCS8_BEGIN).toBe(`${dashes}BEGIN PRIVATE KEY${dashes}`);
    expect(PKCS8_END).toBe(`${dashes}END PRIVATE KEY${dashes}`);
  });

  describe("what applePrivateKeyFromEnv does with them", () => {
    const body = "\nMIGHAgEAMBMGByqGSM49\n";
    const set = (v: string | undefined) => {
      if (v === undefined) delete process.env.EAIT__BACKEND__APPLE_PRIVATE_KEY;
      else process.env.EAIT__BACKEND__APPLE_PRIVATE_KEY = v;
    };
    afterEach(() => set(undefined));

    const accepted: Array<[string, string]> = [
      ["a whole PEM", `${PKCS8_BEGIN}${body}${PKCS8_END}`],
      ["one written on a single line", `${PKCS8_BEGIN}${body}${PKCS8_END}`.replace(/\n/g, "\\n")],
      ["one padded with whitespace, which `.env` files add", `\n  ${PKCS8_BEGIN}${body}${PKCS8_END}\t\n`],
    ];
    for (const [what, value] of accepted) {
      it(`accepts ${what}`, () => {
        set(value);
        expect(applePrivateKeyFromEnv()).toBe(`${PKCS8_BEGIN}${body}${PKCS8_END}`);
      });
    }

    const refused: Array<[string, string]> = [
      ["the base64 alone", "MIGHAgEAMBMGByqGSM49"],
      ["a BEGIN line one dash short", `${dashes.slice(1)}BEGIN PRIVATE KEY${dashes}${body}${PKCS8_END}`],
      ["an END line one dash short", `${PKCS8_BEGIN}${body}${dashes}END PRIVATE KEY${dashes.slice(1)}`],
      ["the RSA-flavoured marker OpenSSL writes", `${dashes}BEGIN RSA PRIVATE KEY${dashes}${body}${dashes}END RSA PRIVATE KEY${dashes}`],
      ["a certificate, which is the other thing in that folder", `${dashes}BEGIN CERTIFICATE${dashes}${body}${dashes}END CERTIFICATE${dashes}`],
      ["a PEM with no END line", `${PKCS8_BEGIN}${body}`],
      ["a PEM with something after the END line", `${PKCS8_BEGIN}${body}${PKCS8_END} oops`],
      ["lowercase guard words", `${PKCS8_BEGIN}${body}${PKCS8_END}`.toLowerCase()],
    ];
    for (const [what, value] of refused) {
      it(`refuses ${what}, at boot rather than mid-callback`, () => {
        set(value);
        expect(() => applePrivateKeyFromEnv()).toThrow(/PKCS#8/);
      });
    }

    it("reads an unset or empty variable as off, which is every host with no Apple key", () => {
      set(undefined);
      expect(applePrivateKeyFromEnv()).toBe("");
      set("   \n ");
      expect(applePrivateKeyFromEnv()).toBe("");
    });
  });
});

describe("AppsFlyer web attribution (ieat-app#3621)", () => {
  // Shaped like a token and not one: this repository is public.
  const TOKEN = "afs2s_not-a-real-token";

  it("is off unless set, trimmed, and the token never reaches a printable config", () => {
    withRequired();
    expect(loadConfig().appsflyerWebS2sToken).toBe("");
    expect(loadConfig().appsflyerWebAppId).toBe("");
    withRequired({ EAIT__BACKEND__APPSFLYER_WEB_S2S_TOKEN: ` ${TOKEN}\n`, EAIT__BACKEND__APPSFLYER_WEB_APP_ID: " website-eait.fit " });
    expect(loadConfig().appsflyerWebS2sToken).toBe(TOKEN);
    expect(loadConfig().appsflyerWebAppId).toBe("website-eait.fit");
    expect(JSON.stringify(redact(loadConfig()))).toContain("appsflyerWebS2sToken");
    expect(JSON.stringify(redact(loadConfig()))).not.toContain("not-a-real-token");
  });

  it("is never read under --demo, which must not reach for a network", () => {
    process.env.EAIT__BACKEND__APPSFLYER_WEB_S2S_TOKEN = TOKEN;
    process.env.EAIT__BACKEND__APPSFLYER_WEB_APP_ID = "website-eait.fit";
    expect(demoConfig().appsflyerWebS2sToken).toBe("");
  });
});

describe("the fooddb read key", () => {
  // Shaped like a key and not one: this repository is public.
  const KEY = "fdb_not-a-real-key_not-a-real-key";

  it("is empty unless set, trimmed, and never reaches a printable config", () => {
    withRequired();
    expect(loadConfig().fooddbReadKey).toBe("");
    expect(loadConfig().fooddbUrl).toBe("https://food-api.eait.fit");
    expect(JSON.stringify(redact(loadConfig()))).toContain("fooddbReadKey");

    withRequired({ EAIT__BACKEND__FOODDB_READ_KEY: ` ${KEY}\n`, EAIT__BACKEND__FOODDB_URL: "https://f.test" });
    expect(loadConfig().fooddbReadKey).toBe(KEY);
    expect(loadConfig().fooddbUrl).toBe("https://f.test");
    expect(JSON.stringify(redact(loadConfig()))).not.toContain("not-a-real-key");
  });

  it("is never read under --demo, which must not reach for a network", () => {
    process.env.EAIT__BACKEND__FOODDB_READ_KEY = KEY;
    expect(demoConfig().fooddbReadKey).toBe("");
  });
});

describe("the sign-in mailer fails closed, and switches email sign-in off rather than the server (#569)", () => {
  it("is off on a public host when no provider is named — the log mailer would print codes", () => {
    withRequired({ EAIT__BACKEND__PUBLIC_API_URL: "https://api.eait.fit" });
    expect(loadConfig().mailProvider).toBe("off");
    clear();
    withRequired({ EAIT__BACKEND__PUBLIC_WEB_URL: "https://app.eait.fit/" });
    expect(loadConfig().mailProvider).toBe("off");
  });

  it("is off, not a boot failure, when resend is named and no key has arrived", () => {
    withRequired({ EAIT__BACKEND__PUBLIC_API_URL: "https://api.eait.fit", EAIT__BACKEND__MAIL_PROVIDER: "resend" });
    expect(loadConfig().mailProvider).toBe("off");
  });

  it("sends with resend once the key is there", () => {
    withRequired({ EAIT__BACKEND__PUBLIC_API_URL: "https://api.eait.fit", EAIT__BACKEND__MAIL_PROVIDER: "resend", EAIT__BACKEND__RESEND_API_KEY: "re_test_not_real" });
    expect(loadConfig().mailProvider).toBe("resend");
  });

  it("logs on loopback or with no public URL, and wherever log is named out loud", () => {
    withRequired();
    expect(loadConfig().mailProvider).toBe("log");
    withRequired({ EAIT__BACKEND__PUBLIC_API_URL: "http://127.0.0.1:8787", EAIT__BACKEND__PUBLIC_WEB_URL: "http://localhost:8788" });
    expect(loadConfig().mailProvider).toBe("log");
    clear();
    withRequired({ EAIT__BACKEND__PUBLIC_API_URL: "https://dev.tailnet.example", EAIT__BACKEND__MAIL_PROVIDER: "log" });
    expect(loadConfig().mailProvider).toBe("log");
  });

  it("refuses a provider it does not know", () => {
    withRequired({ EAIT__BACKEND__MAIL_PROVIDER: "smtp" });
    expect(() => loadConfig()).toThrow(/must be resend, log or off/);
  });
});

describe("server-side analytics (ieat-app#3196)", () => {
  beforeEach(clear);
  afterEach(clear);

  it("is unset by default, reads both variables, and never prints the key", () => {
    withRequired();
    expect(loadConfig()).toMatchObject({ posthogKey: "", posthogHost: "" });
    withRequired({ EAIT__BACKEND__POSTHOG_KEY: " phc_not_real ", EAIT__BACKEND__POSTHOG_HOST: "https://eu.i.posthog.com" });
    const c = loadConfig();
    expect(c).toMatchObject({ posthogKey: "phc_not_real", posthogHost: "https://eu.i.posthog.com" });
    expect(JSON.stringify(redact(c))).not.toContain("phc_not_real");
  });
});
