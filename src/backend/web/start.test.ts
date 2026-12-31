// Onboarding on the web, driven end to end with nothing but `Request` objects.
//
// The whole surface is server-rendered and same-origin, which is what makes this possible: there is
// no browser in these tests and there does not need to be one. What is faked is exactly one thing —
// Google's token endpoint — for the same reason the app's E2E flows fake the credential and nothing
// else. The verifier, the sign-in, the profile validation, the target arithmetic and the rendering
// are all the real ones.

import { prelimCards } from "./page/moment.ts";
import { frontDoor } from "./page/front-door.ts";
import { IMG_URL_DIR, say } from "./page/board.ts";
import { afterAll, afterEach, beforeEach, describe, expect, it, setSystemTime, spyOn } from "bun:test";
import { grantEveryAccount } from "../dev/grant.ts";
import { createHash } from "node:crypto";
import { dayMonthAt, FIRST_VERDICT_VERSION, ONBOARDING_ORDER_VERSION } from "@eait/shared";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AMBIGUOUS_AGE, COUNTRY_CODES, DEFAULT_EXAMPLE_TABLE, DEFAULT_ONBOARDING_CONTENT, EXAMPLE_SEED_PHOTOS, DEFAULT_ORDER, LANGS, LANGS_READY, LANG_LABEL, ONBOARDING_PLACES, ONBOARDING_STEPS, REMOVABLE_PLACES, UNDER_AGE_CARD, promptById, servedOrder, stepApplies, validateOnboardingOrder, type OnboardingPlace,
  UNDER_AGE_LINES, chatCopyFor, countryLabel, countryOptions, disabledScreens,
  explainTargets, lintCopy, localDate, MAX_USER_LINE, ROUTES, onboardingContentFor, planCopyFor, planJourney, fill,
  projectGoal, projectionMonth, resolveCountry, suggestionFirst, pacePreview,
  screenForStep, screenOptions,
  kcalNumbers, minHealthyWeightKg, paceRateLine, signupCopyFor, weightDisplay, weightToKg, wholeNumbers, welcomePlateAlt, WELCOME_PLATES, type Profile,
} from "@eait/shared";
import { PKCS8_BEGIN, PKCS8_END, configDefaults, type Config } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { memoryStore } from "../store.memory.ts";
import type { Store, StoreOptions } from "../store.ts";
import type { EngineDeps } from "../engine/index.ts";
import { REVENUECAT_WEBHOOK_PATH } from "../api/revenuecat.ts";
import { AuthError, type Verifier } from "../auth/verify.ts";
import { BROWSER_SESSION_TTL_MS } from "../auth/tokens.ts";
import { chatHistory, day, handleText, isAnonymous, linkTelegram, logNumbersMeal, saveOnboardingContent, addOnboardingVariant, createOnboardingExperiment, saveOnboardingVariant, saveOnboardingVariantOrder, saveOnboardingVariantFirstVerdict, saveSwitch, setOnboardingExperiment, startOnboardingExperiment } from "../engine/index.ts";
import { createRouter } from "../api/routes.ts";
import { fakeAnalytics } from "../analytics/fake.ts";
import { fakePush } from "../push/fake.ts";
import { logMail } from "../mail/log.ts";
import { escape } from "./page.ts";
import { chatScreenCopyFor } from "../../shared/app/chat-copy.ts";
import { pageCopyFor } from "./copy.ts";
import { MAX_DRAWN_VALUE, targetFloor } from "./page/question.ts";
import { createWebApp } from "../../frontend/server/index.ts";
import type { WebProvider, WebSignInProvider } from "../auth/web-oauth.ts";
const PAGE_COPY = pageCopyFor("en");

const WEB_CLIENT = "web.apps.googleusercontent.com";
const SERVICE_ID = "fit.eait.web";

/** Every nonce the verifier was handed, so a test can prove the one from the cookie arrived. */
let noncesSeen: (string | undefined)[] = [];

const testVerifier: Verifier = {
  async verify(provider, idToken, nonce) {
    noncesSeen.push(nonce);
    // `ok:<provider>:<subject>` or `ok:<provider>:<subject>:<email>`. The address is OPTIONAL
    // because absent is the normal case: Apple sends one on the first authorization for an app and
    // never again, so a fake that always supplied one would be a fake no returning user resembles.
    const [marker, p, subject, email] = idToken.split(":");
    if (marker !== "ok" || p !== provider || !subject) throw new AuthError("invalid");
    return { provider, subject, ...(email ? { email } : {}) };
  },
  async verifyAppleNotification() { throw new AuthError("not-in-these-tests"); },
};

/** The two token endpoints, and the only thing here that is not real. */
const fakeProvider = (name: WebProvider, clientId: string): WebSignInProvider => ({
  clientId,
  authorizeEndpoint: `https://${name}.example/authorize`,
  extraAuthorizeParams: name === "google" ? { prompt: "select_account" } : {},
  async exchange(code) {
    if (code === "bad-code") throw new Error("invalid_grant");
    return `ok:${name}:${code}`;
  },
});

const PROVIDERS: Partial<Record<WebProvider, WebSignInProvider>> = {
  apple: fakeProvider("apple", SERVICE_ID),
  google: fakeProvider("google", WEB_CLIENT),
};

// A paywall that sells a yearly plan. A checkout URL alone is a config `loadConfig` refuses —
// no price, no currency — so a hand-built Config carries all three.
const PAYWALL: Config["webPaywall"] = {
  yearlyCheckoutUrl: "https://pay.rev.cat/eait/{userId}",
  monthlyCheckoutUrl: "",
  yearlyPrice: 39.99,
  monthlyPrice: 0,
  yearlyTrialDays: 7,
  monthlyTrialDays: 0,
  exitOfferCheckoutUrl: "",
  exitOfferPrice: 0,
  exitOfferRegularPrice: 0,
  currency: "EUR",
};

const CONFIG: Config = {
  ...configDefaults(),
  port: 0, databaseUrl: "memory://test",
  llmProvider: "demo", llmModel: "demo", llmApiKey: "unused",
  // The chat suites log meals with nobody paying; the refusal test turns the paywall on.
  googleAudiences: [WEB_CLIENT],
  googleWebClientId: WEB_CLIENT,
  googleWebClientSecret: "web-secret",
  appleAudiences: [SERVICE_ID],
  appleServiceId: SERVICE_ID,
  appleTeamId: "TEAM123456",
  appleKeyId: "KEY1234567",
  applePrivateKey: `${PKCS8_BEGIN}\nunused-by-the-fake\n${PKCS8_END}`,
  publicApiUrl: "https://api.eait.fit",
};

let store: Store;
let deps: EngineDeps;
let sink: ReturnType<typeof fakeAnalytics>;
let handle: (req: Request) => Promise<Response>;

/**
 * ONE router per test, not one per request. `createRouter` holds the per-address rate limiter, so a
 * harness that rebuilt it on every call would hand every request a fresh allowance — a limiter that
 * is present, configured and untestable, which is the shape the real server never has.
 */
/**
 * WHAT "THIS DEPLOYMENT HAS A WEB APPLICATION" IS, NOW THAT THIS PROCESS DOES NOT SERVE IT.
 *
 * It used to be a bundle on disk, written by this file into a temporary directory and handed to the
 * router — because the backend served the page itself. #423 moved the web application into its own
 * container on its own port, so the signal is the variable that says a browser origin exists.
 *
 * THE VALUE IS THE HOST THESE TESTS REQUEST. `routes.ts` answers `/start` with a 301 when the
 * request arrives on a host that is not `publicWebUrl`, so naming `app.eait.fit` here would redirect
 * every request this file makes instead of serving it — a deployment that has not split its two
 * names is the honest way to say "there is a web app" without also saying "and you are on the wrong
 * host". The tests that mean the 301 set `publicWebUrl` themselves.
 */
const WEB_ORIGIN = "https://api.eait.fit";

function router(
  config: Config,
  providers = PROVIDERS,
  llm = demoPorts(),
  webApp = false,
  storeOpts: StoreOptions = {},
) {
  store = grantEveryAccount(memoryStore(storeOpts), 1_000_000);
  // Only when asked for: a test that sets `publicWebUrl` itself means what it set.
  const withWeb = webApp ? { ...config, publicWebUrl: WEB_ORIGIN } : config;
  sink = fakeAnalytics();
  deps = { store, config: withWeb, llm, push: fakePush(), mail: logMail(), analytics: sink };
  const handler = createRouter(deps, store, testVerifier, { webProviders: providers });
  handle = (req) => handler(req);
}

const get = (path: string, cookie?: string, headers: Record<string, string> = {}) =>
  handle(new Request(`https://api.eait.fit${path}`, {
    headers: { ...(cookie ? { cookie } : {}), ...headers },
  }));

const post = (
  path: string, form: Record<string, string | string[]>,
  cookie?: string, headers: Record<string, string> = {},
) => {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(form)) {
    for (const one of Array.isArray(v) ? v : [v]) body.append(k, one);
  }
  const encoded = body.toString();
  return handle(new Request(`https://api.eait.fit${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      // Sent explicitly because `new Request` does not populate it and a real client always does —
      // and the Apple callback bridge refuses a request that declares no length, since a body it
      // cannot size is a body it must not buffer.
      "content-length": String(new TextEncoder().encode(encoded).length),
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body: encoded,
  }));
};

/** The `name=value` of one Set-Cookie, for handing back on the next request. */
/** The account behind a `eait_web=<token>` cookie line, for a test that reads what a page wrote. */
async function webUser(sessionCookie: string): Promise<string> {
  const userId = await store.userIdForToken(sessionCookie.split("=")[1]!);
  if (!userId) throw new Error("that session has no account");
  return userId;
}

function cookieFrom(res: Response, name: string): string {
  const all = res.headers.getSetCookie();
  const line = all.find((c) => c.startsWith(`${name}=`));
  if (!line) throw new Error(`no ${name} cookie in ${JSON.stringify(all)}`);
  return line.split(";")[0]!;
}

/**
 * Sign in the way a browser would: POST the kickoff with the boxes ticked, follow to the
 * provider, come back with a code.
 *
 * `session` is the pre-account cookie (S8): when it is handed in, the kickoff and the callback
 * both carry it, which is what attaches the identity to the account the questions already ran
 * on rather than creating a second one.
 *
 * `accept` is the browser's `Accept-Language`, carried on BOTH legs because it is read at account
 * creation and nothing revisits it — that was the #358 bug, and a helper that dropped it here
 * could only ever test English.
 */
async function signIn(
  subject = "web-subject",
  name: WebProvider = "google",
  accept?: string,
  session?: string,
  marketing = false,
): Promise<string> {
  const headers = accept ? { "accept-language": accept } : {};
  const start = await post(
    `/start/auth/${name}`,
    marketing ? { terms: "yes", marketing: "yes" } : { terms: "yes" },
    session,
  );
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  const oauth = cookieFrom(start, "eait_oauth");
  const back = await get(
    `/start/auth/${name}/callback?code=${subject}&state=${encodeURIComponent(state)}`,
    session === undefined ? oauth : `${oauth}; ${session}`, headers);
  expect(back.status).toBe(303);
  return cookieFrom(back, "eait_web");
}

/**
 * Answer whatever question is open, until there are none left. Returns the session cookie —
 * which the FIRST answer may have just created: the questions run on the session account (S8),
 * so this works with none handed in and hands back the one it made.
 */
async function answerAll(
  session: string | undefined, answers: Record<string, string | string[]>, seen?: string[],
): Promise<string> {
  let cookie = session;
  // Follow the redirect like a browser: a POST can name a `?show=` card, and the `?asked=` marks
  // it appends are the walk's memory of the two views a mid-run GET cannot see (diet, medical) —
  // losing either stalls the walk on the same question for ever.
  let next = "/start/q";
  let leftTheWalk = false;
  for (let i = 0; i < 40 && !leftTheWalk; i++) {
    const page = await get(next, cookie);
    if (page.status === 303) {
      if (cookie === undefined) throw new Error("the questions never made an account");
      return cookie;
    }
    const html = await page.text();
    seen?.push(html);
    const id = html.match(/name="prompt" value="([a-z_]+)"/)?.[1];
    if (!id) {
      // An interstitial (`?show=baseline` / `?show=prelim`): its Continue is a link, not a form.
      const href = html.match(/<a[^>]*class="cta[^"]*"[^>]*href="([^"]+)"/)?.[1]
        ?? html.match(/<a[^>]*href="([^"]+)"[^>]*class="cta[^"]*"/)?.[1];
      if (href === undefined) throw new Error(`no prompt on the page: ${html.slice(0, 400)}`);
      next = href.replace(/&amp;/g, "&");
      continue;
    }
    const answer = answers[id];
    if (answer === undefined) throw new Error(`no answer supplied for ${id}`);
    // The POST goes to the form's own action: its `?asked=` params are how the walk steps past the
    // two answers a mid-run GET cannot see on the profile (diet-as-balanced, medical). A browser
    // posts where the form says; the `&amp;` decode is what its HTML parser would do.
    const action = html.match(/action="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&") ?? "/start/q";
    const res = await post(action, { prompt: id, answer }, cookie);
    expect(res.status).toBe(303);
    const set = res.headers.getSetCookie().find((c) => c.startsWith("eait_web="));
    if (set) cookie = set.split(";")[0]!;
    next = res.headers.get("location") ?? "/start/q";
    // The completing post leaves the walk — `/start/plan` — and what follows is not a question.
    leftTheWalk = !next.startsWith("/start/q");
  }
  if (!leftTheWalk) throw new Error("onboarding did not finish");
  if (cookie === undefined) throw new Error("the questions never made an account");
  return cookie;
}

/**
 * The S8 walk, end to end with NO sign-in first: the questions make the session account, the
 * plan's Continue lands on the sign-up screen, Apple or Google attaches to THAT account, and the
 * deferred country question is answered on its own screen after it.
 */
async function signedUp(
  subject = "web-subject",
  name: WebProvider = "google",
): Promise<{ session: string; userId: string }> {
  const session = await answerAll(undefined, ANSWERS);
  const signed = await signIn(subject, name, undefined, session);
  // The same account — the answers belong to it either way.
  const userId = await webUser(signed);
  const country = await post("/start/country", { answer: "de" }, signed);
  expect(country.status).toBe(303);
  return { session: signed, userId };
}

const ANSWERS: Record<string, string | string[]> = {
  goal: "lose",
  sex: "female",
  birth_year: "34",
  height_cm: "170",
  weight_kg: "80",
  activity: "few",
  target_weight_kg: "70",
  pace: "steady",
  counted_before: "stopped",
  barriers: ["too_long"],
  situations: ["evenings"],
  streak_goal_days: "14",
  diet: "mediterranean",
  medical: [],
};

beforeEach(() => {
  noncesSeen = [];
  router(CONFIG);
});

describe("the surface is off unless it is configured", () => {
  it("404s every path when there is no way to sign in: no provider and no mailer", async () => {
    router({ ...CONFIG, mailProvider: "off" }, {});
    for (const path of ["/start", "/start/q", "/start/plan", "/start/signup", "/start/auth/google", "/start/auth/apple"]) {
      expect((await get(path)).status).toBe(404);
    }
  });

  // calodex#1182: a fresh self-host has no OAuth client, and email alone is a way to sign in.
  it("serves the surface on email alone, and still no provider route", async () => {
    router(CONFIG, {});
    for (const path of ["/start", "/start/q", "/start/signup"]) {
      expect((await get(path)).status, path).toBe(200);
    }
    const page = await (await get("/start/signup")).text();
    expect(page).toContain('formaction="/start/email"');
    expect(page).not.toContain("/start/auth/");
    expect((await post("/start/email", { terms: "yes" })).headers.get("location")).toBe("/start/email/address");
    expect((await get("/start/auth/google")).status).toBe(404);
  });

  it("404s the routes of a provider this host does not offer, and only those", async () => {
    router(CONFIG, { google: PROVIDERS.google! });
    expect((await get("/start")).status).toBe(200);
    expect((await get("/start/auth/google")).status).toBe(303);
    // Not a redirect back to the front door: an unconfigured provider does not exist here, which
    // is the answer every other unconfigured surface on this server gives.
    expect((await get("/start/auth/apple")).status).toBe(404);
    expect((await post("/start/auth/apple", { terms: "yes" })).status).toBe(404);
    expect((await get("/start/auth/apple/callback?code=c&state=s")).status).toBe(404);
  });
});

describe("the front door", () => {
  it("keeps the four chips clear of each other inside the phone frame, in every language (#2532)", async () => {
    for (const lang of LANGS) {
      const res = await get("/start", undefined, { "accept-language": lang });
      const chips = [...(await res.text()).matchAll(/class="wchip" style="(left|right):[^;]*;top:(\d+(?:\.\d+)?)%/g)].map((m) => [m[1]!, Number(m[2])] as const);
      expect(chips, lang).toHaveLength(4);
      // The iOS board's own positions: chips clear each other on their OWN side of the photo —
      // 52px in a 560px hero is about 10%, and each side's pair is wider than that.
      for (const side of ["left", "right"] as const) {
        const tops = chips.filter(([s]) => s === side).map(([, t]) => t).sort((a, b) => a - b);
        expect(tops.length, `${lang} ${side}`).toBe(2);
        expect(tops[1]! - tops[0]!, `${lang} ${side}`).toBeGreaterThanOrEqual(10);
      }
    }
  });

  it("draws board 00: the demo in the phone frame, Start and an outlined account button", async () => {
    const html = await (await get("/start")).text();
    expect(html).toMatch(/\.ob \.wdemo \{[^}]*flex-direction: column;[^}]*width: 300px;/);
    expect(html).toMatch(/\.ob \.whero \{[^}]*width: 290px; aspect-ratio: 9 \/ 19\.5;[^}]*zoom: clamp\([^}]*border: 10px solid #111;/);
    // The arrow the phone draws is CSS ::after — the label pins the accessible name (#2565).
    expect(html).toContain(`<a class="cta p" href="/start/q" aria-label="${DEFAULT_ONBOARDING_CONTENT.welcome.cta}">${DEFAULT_ONBOARDING_CONTENT.welcome.cta}</a>`);
    expect(html).toContain(`<a class="cta s" href="/start/signup">${DEFAULT_ONBOARDING_CONTENT.welcome.signin}</a>`);
    expect(html).not.toContain(`class="wlink"`);
  });

  it("renders the welcome, and two doors: the questions and the sign-up", async () => {
    // S8: the front door is the onboarding's welcome, not a sign-in wall — the sign-up screen is
    // where the providers and the consent boxes live, one step in for somebody who needs them.
    const res = await get("/start");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain('href="/start/q"');
    expect(html).toContain('href="/start/signup"');
    expect(html).toContain(DEFAULT_ONBOARDING_CONTENT.welcome.cta);
    expect(html).toContain(DEFAULT_ONBOARDING_CONTENT.welcome.signin);
    expect(html).not.toContain("/start/auth/");
    expect(html).toContain("Calodex");
  });
});

describe("an ad's click params reach the first answer, with no cookie but the consent record (ieat-app#3621)", () => {
  // The consent banner's record (q93). Only an accepted one lets a visit leave.
  const CONSENTED = "eait_consent=accept";
  const AF: Config = { ...CONFIG, appsflyerWebS2sToken: "s2s-token", appsflyerWebAppId: "web-123" };
  let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">> | null = null;
  const stubFetch = (impl: () => Promise<Response> = async () => new Response(null, { status: 200 })) => {
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(impl as unknown as typeof fetch);
    return fetchSpy;
  };
  afterEach(() => { fetchSpy?.mockRestore(); fetchSpy = null; });

  it("the front door links the questions with the allow-listed params only", async () => {
    const html = await (await get("/start?utm_source=meta&gclid=G&email=x")).text();
    expect(html).toContain('href="/start/q?utm_source=meta&amp;gclid=G"');
    expect(html).not.toContain("email=x");
  });

  it("the front door without params links the questions unchanged", async () => {
    expect(await (await get("/start")).text()).toContain('href="/start/q"');
  });

  it("the pre-account question carries them as one hidden input, and a refused answer keeps it", async () => {
    const html = await (await get("/start/q?utm_source=meta")).text();
    expect(html).toContain('<input type="hidden" name="landing" value="utm_source=meta">');
    const retried = await post("/start/q", { prompt: "goal", landing: "utm_source=meta" });
    expect(retried.status).toBe(200);
    expect(await retried.text()).toContain('<input type="hidden" name="landing" value="utm_source=meta">');
  });

  it("the first answer sends ONE visit for the fresh account, and still answers 303 with the session", async () => {
    router(AF);
    const spy = stubFetch();
    const res = await post("/start/q", { prompt: "goal", answer: "lose", landing: "utm_source=meta&email=x" }, CONSENTED);
    expect(res.status).toBe(303);
    const userId = await webUser(cookieFrom(res, "eait_web"));
    expect(spy).toHaveBeenCalledTimes(1);
    const [target, init] = spy.mock.calls[0]! as unknown as [string, RequestInit];
    expect(target).toBe("https://events.appsflyer.com/v2.0/s2s/visits/app/web/web-123");
    const body = JSON.parse(String(init.body));
    expect(body.user_id.customer_user_id).toBe(userId);
    expect(body.event_url.endsWith("/start?utm_source=meta")).toBe(true);
  });

  it("sends nothing when attribution is not configured, or the landing is missing or empty", async () => {
    const spy = stubFetch();
    expect((await post("/start/q", { prompt: "goal", answer: "lose", landing: "utm_source=meta" }, CONSENTED)).status).toBe(303);
    router(AF);
    expect((await post("/start/q", { prompt: "goal", answer: "lose" }, CONSENTED)).status).toBe(303);
    expect((await post("/start/q", { prompt: "goal", answer: "lose", landing: "" }, CONSENTED)).status).toBe(303);
    expect(spy).not.toHaveBeenCalled();
  });

  it("sends nothing without the visitor's consent: none given, or declined (Kirill, q93)", async () => {
    router(AF);
    const spy = stubFetch();
    expect((await post("/start/q", { prompt: "goal", answer: "lose", landing: "utm_source=meta" })).status).toBe(303);
    expect((await post("/start/q", { prompt: "goal", answer: "lose", landing: "utm_source=meta" }, "eait_consent=decline")).status).toBe(303);
    expect(spy).not.toHaveBeenCalled();
  });

  it("still answers 303 with the session when the visit's fetch rejects", async () => {
    router(AF);
    stubFetch(async () => { throw new TypeError("network down"); });
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await post("/start/q", { prompt: "goal", answer: "lose", landing: "utm_source=meta" }, CONSENTED);
      expect(res.status).toBe(303);
      cookieFrom(res, "eait_web");
    } finally { error.mockRestore(); }
  });

  it("the minted account keeps the banner's answer: accept true, decline false, none nothing", async () => {
    const consentOf = async (cookie?: string) => {
      const res = await post("/start/q", { prompt: "goal", answer: "lose" }, cookie);
      expect(res.status).toBe(303);
      return store.webAttributionConsentOf(await webUser(cookieFrom(res, "eait_web")));
    };
    expect(await consentOf(CONSENTED)).toBe(true);
    expect(await consentOf("eait_consent=decline")).toBe(false);
    expect(await consentOf()).toBeNull();
  });

  it("sends nothing on a second answer, once the session exists", async () => {
    router(AF);
    const first = await post("/start/q", { prompt: "goal", answer: "lose" });
    const session = cookieFrom(first, "eait_web");
    const spy = stubFetch();
    const page = await (await get("/start/q", session)).text();
    const prompt = page.match(/name="prompt" value="([a-z_]+)"/)![1]!;
    await post("/start/q", { prompt, answer: "female", landing: "utm_source=meta" }, `${session}; ${CONSENTED}`);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("POST /start/consent keeps the banner's answer (ieat-app#3621)", () => {
  it("records an accept or a decline for a year and sends the visitor back where they were", async () => {
    for (const choice of ["accept", "decline"]) {
      const res = await post("/start/consent", { choice, back: "/start?utm_source=meta" });
      expect(res.status, choice).toBe(303);
      expect(res.headers.get("location"), choice).toBe("/start?utm_source=meta");
      const line = res.headers.getSetCookie().find((c) => c.startsWith("eait_consent="));
      expect(line, choice).toBe(`eait_consent=${choice}; Path=/start; HttpOnly; SameSite=Lax; Secure; Max-Age=31536000`);
    }
  });

  it("sends an unsafe or missing back to the front door, never off the site", async () => {
    for (const back of ["//evil.com", "https://evil.com", "/start/../x", "/\\evil.com", "/startle", "/chat", ""]) {
      const res = await post("/start/consent", { choice: "accept", back });
      expect(res.status, back).toBe(303);
      expect(res.headers.get("location"), back).toBe("/start");
    }
    const none = await post("/start/consent", { choice: "accept" });
    expect(none.headers.get("location")).toBe("/start");
  });

  it("records nothing for a choice that is neither", async () => {
    for (const choice of ["yes", "", "ACCEPT"]) {
      const res = await post("/start/consent", { choice, back: "/start/q" });
      expect(res.status, choice).toBe(303);
      expect(res.headers.getSetCookie().filter((c) => c.startsWith("eait_consent=")), choice).toEqual([]);
    }
    expect((await post("/start/consent", { back: "/start/q" })).headers.getSetCookie()).toEqual([]);
  });
});

describe("the consent banner on every /start page (ieat-app#3621, board ob-welcome-consent)", () => {
  const LEGAL: Config = { ...CONFIG, landingUrl: "https://eait.fit" };
  const AF: Config = { ...LEGAL, appsflyerWebS2sToken: "s2s-token", appsflyerWebAppId: "web-123" };
  let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">> | null = null;
  afterEach(() => { fetchSpy?.mockRestore(); fetchSpy = null; });
  const FORM = 'action="/start/consent"';
  /** The `back` field every one of the banner's forms carries. */
  const backOf = (html: string): string[] =>
    [...html.matchAll(/<input type="hidden" name="back" value="([^"]*)">/g)].map((m) => m[1]!.replaceAll("&amp;", "&"));

  it("shows the board's line, 'use' linked to the privacy policy's cookie section, Decline then Accept", async () => {
    router(LEGAL);
    const html = await (await get("/start?utm_source=meta&email=x")).text();
    expect(html).toContain('We <a href="https://eait.fit/privacy#cookies">use</a> cookies');
    const decline = html.indexOf('name="choice" value="decline"');
    const accept = html.indexOf('name="choice" value="accept"');
    expect(decline).toBeGreaterThan(-1);
    expect(accept).toBeGreaterThan(decline);
    expect(html.split(FORM)).toHaveLength(3);
    expect(html).toContain(">Decline</button>");
    expect(html).toContain(">Accept</button>");
    // The path and the allow-listed click params, nothing else the link carried.
    expect(backOf(html)).toEqual(["/start?utm_source=meta", "/start?utm_source=meta"]);
    expect(html).not.toContain("email=x");
  });

  it("has the linked verb exactly once in every language's sentence", () => {
    for (const lang of LANGS) {
      const copy = pageCopyFor(lang);
      expect(copy.cookieNotice.split("{link}"), lang).toHaveLength(2);
      expect(copy.cookieLink.trim(), lang).not.toBe("");
    }
  });

  it("draws the line with no link where no privacy policy is configured", async () => {
    const html = await (await get("/start")).text();
    expect(html).toContain("We use cookies");
    expect(html).not.toContain("#cookies");
  });

  it("is on the pre-account question and on a signed-in page too, carrying each page's own address", async () => {
    const q = await (await get("/start/q?utm_source=meta")).text();
    expect(backOf(q)).toEqual(["/start/q?utm_source=meta", "/start/q?utm_source=meta"]);
    const first = await post("/start/q", { prompt: "goal", answer: "lose" });
    const session = cookieFrom(first, "eait_web");
    const page = await (await get("/start/q", session)).text();
    expect(page).toContain(FORM);
    expect(backOf(page)).toEqual(["/start/q", "/start/q"]);
  });

  it("is gone once either answer is recorded", async () => {
    for (const choice of ["accept", "decline"]) {
      for (const path of ["/start", "/start/q", "/start/signup"]) {
        const html = await (await get(path, `eait_consent=${choice}`)).text();
        expect(html, `${choice} ${path}`).not.toContain(FORM);
        expect(html, `${choice} ${path}`).not.toContain('class="cbn"');
      }
    }
  });

  it("speaks the page's language", async () => {
    router(LEGAL);
    const de = pageCopyFor("de");
    const html = await (await get("/start", undefined, { "accept-language": "de" })).text();
    const [before, after] = de.cookieNotice.split("{link}");
    expect(html).toContain(`${escape(before!)}<a href="https://eait.fit/privacy#cookies">${escape(de.cookieLink)}</a>${escape(after!)}`);
    expect(html).toContain(`>${escape(de.cookieDecline)}</button>`);
    expect(html).toContain(`>${escape(de.cookieAccept)}</button>`);
    expect(html).not.toContain(">Decline</button>");
  });

  /** Accept (or Decline) on the front door, then the first answer, as a browser would. */
  const walk = async (choice: "accept" | "decline") => {
    router(AF);
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation((async () => new Response(null, { status: 200 })) as unknown as typeof fetch);
    const door = await (await get("/start?utm_source=meta")).text();
    const [back] = backOf(door);
    const answered = await post("/start/consent", { choice, back: back! });
    const consent = cookieFrom(answered, "eait_consent");
    const again = await (await get(answered.headers.get("location")!, consent)).text();
    expect(again).not.toContain(FORM);
    expect(again).toContain('href="/start/q?utm_source=meta"');
    const q = await (await get("/start/q?utm_source=meta", consent)).text();
    const landing = q.match(/<input type="hidden" name="landing" value="([^"]*)">/)![1]!.replaceAll("&amp;", "&");
    const res = await post("/start/q", { prompt: "goal", answer: "lose", landing }, consent);
    expect(res.status).toBe(303);
    return fetchSpy;
  };

  it("end to end: Accept on the front door, then the first answer sends the AppsFlyer visit", async () => {
    const spy = await walk("accept");
    expect(spy).toHaveBeenCalledTimes(1);
    const body = JSON.parse(String((spy.mock.calls[0]! as unknown as [string, RequestInit])[1].body));
    expect(body.event_url.endsWith("/start?utm_source=meta")).toBe(true);
  });

  it("end to end: Decline on the front door, and no visit leaves", async () => {
    expect(await walk("decline")).not.toHaveBeenCalled();
  });
});

describe("the consent answer reaches the account, and only from this site (ieat-app#3621)", () => {
  const RC = "rc-webhook-secret-token-long-enough";
  const AF: Config = { ...CONFIG, appsflyerWebS2sToken: "s2s-token", appsflyerWebAppId: "web-123", revenueCatWebhookToken: RC };
  let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">> | null = null;
  const stubFetch = (impl: () => Promise<Response> = async () => new Response(null, { status: 200 })) => {
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(impl as unknown as typeof fetch);
    return fetchSpy;
  };
  afterEach(() => { fetchSpy?.mockRestore(); fetchSpy = null; });
  /** A RevenueCat Billing trial start for `userId`, delivered to the webhook; resolves once the forward has run. */
  const webPurchase = async (userId: string) => {
    const res = await handle(new Request(`https://api.eait.fit${REVENUECAT_WEBHOOK_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: RC },
      body: JSON.stringify({ api_version: "1.0", event: {
        id: crypto.randomUUID(), type: "INITIAL_PURCHASE", app_user_id: userId, entitlement_ids: ["eait_fit_pro"],
        product_id: "yearly", period_type: "TRIAL", store: "RC_BILLING", environment: "PRODUCTION",
        expiration_at_ms: Date.now() + 86_400_000, event_timestamp_ms: Date.now(),
      } }),
    }));
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
  };
  const mint = async (cookie?: string, headers: Record<string, string> = {}) => {
    const res = await post("/start/q", { prompt: "goal", answer: "lose", landing: "utm_source=meta" }, cookie, headers);
    expect(res.status).toBe(303);
    const session = cookieFrom(res, "eait_web");
    return { session, userId: await webUser(session) };
  };

  it("a signed-in Decline after a minted Accept is the account's answer: a web purchase then sends nothing", async () => {
    router(AF);
    const spy = stubFetch();
    // The control: a minted Accept alone does reach AppsFlyer with the purchase.
    const control = await mint("eait_consent=accept");
    spy.mockClear();
    await webPurchase(control.userId);
    expect(spy).toHaveBeenCalledTimes(1);
    const { session, userId } = await mint("eait_consent=accept");
    expect(await store.webAttributionConsentOf(userId)).toBe(true);
    const res = await post("/start/consent", { choice: "decline", back: "/start/q" }, `${session}; eait_consent=accept`);
    expect(res.status).toBe(303);
    expect(await store.webAttributionConsentOf(userId)).toBe(false);
    spy.mockClear();
    await webPurchase(userId);
    expect(spy).not.toHaveBeenCalled();
  });

  it("a first answer with no consent, then Accept with the session, stores true", async () => {
    router(AF);
    const { session, userId } = await mint();
    expect(await store.webAttributionConsentOf(userId)).toBeNull();
    await post("/start/consent", { choice: "accept", back: "/start/q" }, session);
    expect(await store.webAttributionConsentOf(userId)).toBe(true);
  });

  it("a failed consent write at the mint still answers 303 with the session, logs the account, and sends no visit", async () => {
    router(AF);
    store.setWebAttributionConsent = async () => { throw Object.assign(new Error("db down"), { code: "57P01" }); };
    const spy = stubFetch();
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { userId } = await mint("eait_consent=accept");
      expect(spy).not.toHaveBeenCalled();
      expect(error.mock.calls.map((c) => String(c[0]))).toContain(`[eait] start: consent write failed, user ${userId}: Error 57P01`);
    } finally { error.mockRestore(); }
  });

  it("a sign-in carries this browser's answer onto the account it lands on: a newer Decline beats an older Accept", async () => {
    router(AF);
    const first = await signIn("consent-subject");
    const account = await webUser(first);
    await store.setWebAttributionConsent(account, true);
    // Another browser, which declined, signs into the same account.
    await signIn("consent-subject", "google", undefined, "eait_consent=decline");
    expect(await store.webAttributionConsentOf(account)).toBe(false);
    // And a browser that has not answered changes nothing.
    await store.setWebAttributionConsent(account, true);
    await signIn("consent-subject");
    expect(await store.webAttributionConsentOf(account)).toBe(true);
  });

  it("a sign-in never turns an account's Decline back into an Accept from an older browser's cookie", async () => {
    router(AF);
    const account = await webUser(await signIn("stale-subject"));
    await store.setWebAttributionConsent(account, false);
    await signIn("stale-subject", "google", undefined, "eait_consent=accept");
    expect(await store.webAttributionConsentOf(account)).toBe(false);
    // An account that never answered does take the browser's Accept.
    const fresh = await webUser(await signIn("unasked-subject"));
    await signIn("unasked-subject", "google", undefined, "eait_consent=accept");
    expect(await store.webAttributionConsentOf(fresh)).toBe(true);
  });

  /** The provider callback's own redirect, for a test that reads what it set. */
  const callback = async (subject: string, cookie: string) => {
    const start = await post("/start/auth/google", { terms: "yes" });
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const res = await get(
      `/start/auth/google/callback?code=${subject}&state=${encodeURIComponent(state)}`,
      `${cookieFrom(start, "eait_oauth")}; ${cookie}`);
    expect(res.status).toBe(303);
    return res;
  };
  const consentCookie = (res: Response) => res.headers.getSetCookie().find((c) => c.startsWith("eait_consent="));

  it("a sign-in's Accept onto an account holding a Decline sets the cookie to decline, so the browser agrees with the account", async () => {
    router(AF);
    const account = await webUser(await signIn("declined-subject"));
    await store.setWebAttributionConsent(account, false);
    const res = await callback("declined-subject", "eait_consent=accept");
    expect(await store.webAttributionConsentOf(account)).toBe(false);
    expect(consentCookie(res)).toBe("eait_consent=decline; Path=/start; HttpOnly; SameSite=Lax; Secure; Max-Age=31536000");
    // An account the Accept did land on leaves the browser's cookie alone.
    await signIn("accepted-subject");
    expect(consentCookie(await callback("accepted-subject", "eait_consent=accept"))).toBeUndefined();
  });

  it("a sign-in whose consent write throws clears the cookie and logs the account, so the banner asks again", async () => {
    router(AF);
    const account = await webUser(await signIn("throwing-subject"));
    store.adoptWebAttributionConsent = async () => { throw Object.assign(new Error("db down"), { code: "57P01" }); };
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await callback("throwing-subject", "eait_consent=accept");
      expect(consentCookie(res)).toBe("eait_consent=; Path=/start; HttpOnly; SameSite=Lax; Secure; Max-Age=0");
      expect(error.mock.calls.map((c) => String(c[0]))).toContain(`[eait] start: consent write failed, user ${account}: Error 57P01`);
    } finally { error.mockRestore(); }
  });

  it("an email-code sign-in keeps an account's Decline against a browser Accept, and sets the cookie to decline", async () => {
    router(AF);
    let code = "";
    deps.mail.sendSignInCode = async (_to, sent) => { code = sent; };
    const session = await signIn("email-declined-subject");
    const account = await webUser(session);
    await store.setWebAttributionConsent(account, false);
    const kickoff = await post("/start/email", { terms: "yes" }, session);
    const emailc = cookieFrom(kickoff, "eait_emailc");
    const sent = await post("/start/email/address", { email: "declined@example.com" }, `${session}; ${emailc}`);
    const res = await post("/start/email/code", { code },
      `${session}; ${emailc}; ${cookieFrom(sent, "eait_email")}; eait_consent=accept`);
    expect(res.status).toBe(303);
    expect(await webUser(cookieFrom(res, "eait_web"))).toBe(account);
    expect(await store.webAttributionConsentOf(account)).toBe(false);
    expect(consentCookie(res)).toBe("eait_consent=decline; Path=/start; HttpOnly; SameSite=Lax; Secure; Max-Age=31536000");
  });

  it("a banner answer whose account write fails sets no cookie, so the banner asks again", async () => {
    router(AF);
    const { session, userId } = await mint("eait_consent=accept");
    expect(await store.webAttributionConsentOf(userId)).toBe(true);
    store.setWebAttributionConsent = async () => { throw new Error("db down"); };
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await post("/start/consent", { choice: "decline", back: "/start/q" }, session);
      expect(res.status).toBe(303);
      expect(res.headers.getSetCookie().some((c) => c.startsWith("eait_consent="))).toBe(false);
      const reset = await get("/start/consent/reset", session);
      expect(reset.headers.getSetCookie().some((c) => c.startsWith("eait_consent="))).toBe(false);
    } finally { error.mockRestore(); }
  });

  it("a refused banner answer says why in the log, without the cookie's values", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await post("/start/consent", { choice: "accept", back: "/start" }, undefined, { origin: "https://evil.example" });
      expect(warn.mock.calls.map((c) => String(c[0])).some((l) => l.startsWith("[eait] start: consent answer refused"))).toBe(true);
    } finally { warn.mockRestore(); }
  });

  it("the visit carries the observed address: the last IPv4 hop, a whole IPv6 address, or no ip at all", async () => {
    router(AF);
    const ipOf = async (headers: Record<string, string>) => {
      const spy = stubFetch();
      await mint("eait_consent=accept", headers);
      const body = JSON.parse(String((spy.mock.calls[0]! as unknown as [string, RequestInit])[1].body));
      spy.mockRestore();
      return body;
    };
    expect((await ipOf({ "x-forwarded-for": "198.51.100.1, 203.0.113.7" })).ip).toBe("203.0.113.7");
    expect((await ipOf({ "x-forwarded-for": "2001:db8:1:2:3:4:5:6" })).ip).toBe("2001:db8:1:2:3:4:5:6");
    expect(await ipOf({})).not.toHaveProperty("ip");
  });

  it("refuses a cross-site answer: no cookie and no store write, back where it came from", async () => {
    router(AF);
    const { session, userId } = await mint("eait_consent=accept");
    for (const headers of [{ origin: "https://evil.example" }, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site" }]) {
      const res = await post("/start/consent", { choice: "decline", back: "/start/q" }, session, headers);
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe("/start/q");
      expect(res.headers.getSetCookie().filter((c) => c.startsWith("eait_consent="))).toEqual([]);
    }
    expect(await store.webAttributionConsentOf(userId)).toBe(true);
  });

  it("takes an answer from this origin, or a same-origin or direct fetch", async () => {
    for (const headers of [{ origin: "https://api.eait.fit" }, { "sec-fetch-site": "same-origin" }, { "sec-fetch-site": "none" }]) {
      const res = await post("/start/consent", { choice: "accept", back: "/start" }, undefined, headers);
      expect(res.headers.getSetCookie().filter((c) => c.startsWith("eait_consent=accept"))).toHaveLength(1);
    }
  });

  it("sends back only the allow-listed click params of back's query", async () => {
    const res = await post("/start/consent", { choice: "accept", back: "/start?email=x&utm_source=m" });
    expect(res.headers.get("location")).toBe("/start?utm_source=m");
  });

  it("the POSTed retry page's banner keeps the landing's click params", async () => {
    const res = await post("/start/q", { prompt: "goal", landing: "utm_source=meta&email=x" });
    expect(res.status).toBe(200);
    const backs = [...(await res.text()).matchAll(/<input type="hidden" name="back" value="([^"]*)">/g)].map((m) => m[1]);
    expect(backs).toEqual(["/start/q?utm_source=meta", "/start/q?utm_source=meta"]);
  });

  it("reserves the banner's space with a class the server writes, and only while it shows", async () => {
    const shown = await (await get("/start")).text();
    expect(shown).toContain('</head><body class="cbn-on"><main');
    expect(shown).not.toContain(":has(> .cbn)");
    expect(await (await get("/start", "eait_consent=accept")).text()).toContain("<body>");
  });

  it("owns its class names: the plan and country checkmarks (.ck) are never made a fixed bar", async () => {
    const shown = await (await get("/start")).text();
    expect(shown).toContain('<div class="cbn" role="region"');
    const css = shown.slice(shown.indexOf("<style>"), shown.indexOf("</style>"));
    expect(css).not.toMatch(/(^|[}\s])\.ck\s*\{[^}]*position:\s*fixed/);
  });

  it("draws Accept as the primary button and Decline outlined, the line centred (q97)", async () => {
    const shown = await (await get("/start")).text();
    const banner = shown.slice(shown.indexOf('<div class="cbn"'));
    expect(banner).toMatch(/<button type="submit">[^<]+<\/button><\/form><form[^>]*><input type="hidden" name="choice" value="accept">/);
    expect(banner).toMatch(/value="accept">.*?<button type="submit" class="primary">/);
    const css = shown.slice(shown.indexOf("<style>"), shown.indexOf("</style>"));
    expect(css).toMatch(/\.cbn p \{[^}]*text-align: center/);
  });

  it("reset clears the answer cookie and sends the visitor to /start, where the banner shows again", async () => {
    const res = await get("/start/consent/reset", "eait_consent=accept");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/start");
    expect(res.headers.getSetCookie()).toContain("eait_consent=; Path=/start; HttpOnly; SameSite=Lax; Secure; Max-Age=0");
    // The browser has dropped the cookie, so the next page asks again.
    expect(await (await get("/start")).text()).toContain('action="/start/consent"');
  });

  it("reset with a session that had Accepted withdraws it: a later web purchase sends nothing", async () => {
    router(AF);
    const spy = stubFetch();
    const { session, userId } = await mint("eait_consent=accept");
    const res = await get("/start/consent/reset", `${session}; eait_consent=accept`);
    expect(res.status).toBe(303);
    expect(await store.webAttributionConsentOf(userId)).toBe(false);
    spy.mockClear();
    await webPurchase(userId);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("the one control script", () => {
  // The inline script's source, cut by string search rather than a tag regex — a regex that
  // filters HTML is the pattern static analysis flags, so there is none here to flag.
  const inlineScript = (html: string): string => {
    const lower = html.toLowerCase();
    const open = lower.indexOf("<script");
    expect(open).toBeGreaterThanOrEqual(0);
    const start = lower.indexOf(">", open) + 1;
    const end = lower.indexOf("</script", start);
    return html.slice(start, end);
  };

  it("ships one first-party script, hashed into the policy", async () => {
    const res = await get("/start");
    const html = await res.text();
    const script = inlineScript(html);
    // The hash, not a nonce: the script never changes, so the policy can name it outright and the
    // page still allows no origin but its own.
    const hash = createHash("sha256").update(script).digest("base64");
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toContain(`script-src 'sha256-${hash}'`);
    // It is the progressive-enhancement controller: the drag controls' names and the
    // reduced-motion guard are its two signatures.
    expect(script).toContain("data-ctl");
    expect(script).toContain("prefers-reduced-motion");
    // The example photo's fallback is an enhancement in the same script; removal must fail here.
    expect(script).toContain("img[data-fallback]");
    expect(script).toContain("naturalWidth");
    // The welcome's recorded loop is same-origin media, and the CSP says so.
    expect(csp).toContain("media-src 'self'");
  });

  it("parses as JavaScript — a cooked escape in the template kills every page silently", async () => {
    // CONTROL_SCRIPT is a TEMPLATE LITERAL that emits JavaScript: `\p` inside it cooks to a
    // plain `p` and the country's accent-folding regex ships as `/p{M}/` — a SyntaxError that
    // disabled EVERY enhancement on every page and the suite only noticed because a live
    // filter stopped hiding rows. So the source text is compiled here, the same failure the
    // browser had.
    const res = await get("/start");
    const html = await res.text();
    const script = inlineScript(html);
    expect(() => new Function(script)).not.toThrow();
    // And the shared fold's mark sweep, with its Indic exception, survives to the wire.
    expect(script).toContain("\\p{M}");
    expect(script).toContain("charCodeAt");
  });
});

describe("the sign-up screen", () => {
  it("offers one button per provider, Apple first, inside the consent form", async () => {
    const html = await (await get("/start/signup")).text();
    expect(html).toContain("Continue with Apple");
    expect(html).toContain("Continue with Google");
    expect(html.indexOf("/start/auth/apple")).toBeLessThan(html.indexOf("/start/auth/google"));
    // The consent rides hidden in the form the buttons submit; the marketing box stays an opt-in
    // below the buttons (`form=` keeps it there, where the board draws it).
    expect(html).toContain('<input type="hidden" name="terms" value="yes">');
    expect(html).toContain('name="marketing"');
    expect(html).toContain('form="signup"');
    expect(html).toContain(signupCopyFor("en").signUpHeading);
  });

  it("is the board: no picture, the marks on the buttons, the box unticked", async () => {
    const html = await (await get("/start/signup")).text();
    expect(html).not.toContain('/start/assets/img/icon.webp');
    // Apple in black, Google secondary — the buttons carry the brands' own artwork.
    expect(html).toContain('class="cta apple"');
    expect(html.indexOf('cta apple')).toBeLessThan(html.indexOf('cta s"'));
    // The byline is a line, not a box — continuing IS the agreement — and the marketing box is
    // drawn but never ticked: marketing consent is a choice, not a default.
    expect(html).not.toContain('type="checkbox" name="terms"');
    expect(html.match(/name="marketing"[^>]*checked/g) ?? []).toHaveLength(0);
    // No pairing card: the board's two providers fill the page's one decision, and the email
    // pill is the third submit of the same form, never an href — a link to the POST-only
    // kickoff was a pill that reloaded this page (ieat-app#3417).
    expect(html).not.toContain('action="/start/pair"');
    expect(html).not.toContain('href="/start/email"');
  });

  it("posts the email pill to the kickoff, carrying the same consent as the providers", async () => {
    // The control is a submit of the signup form (ieat-app#3417): `formaction` names
    // /start/email and the hidden `terms` rides with it exactly as it does for Apple and
    // Google. A GET on that path is a 303 back here — only the POST is a kickoff.
    const html = await (await get("/start/signup")).text();
    expect(html).toContain('type="submit" formaction="/start/email"');
    const res = await post("/start/email", { terms: "yes", marketing: "yes" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/start/email/address");
    // `eait_emailc` is minted here and nowhere else — the consent record the address page
    // demands, "m" because the marketing box rode the same submit.
    const cookies = res.headers.getSetCookie().join(";");
    expect(cookies).toContain("eait_emailc=m");
    // Terms alone mints "t" — the marketing flag is what the box adds, nothing more.
    const plain = await post("/start/email", { terms: "yes" });
    expect(plain.headers.getSetCookie().join(";")).toContain("eait_emailc=t");
  });

  it("keeps the email kickoff a POST: a GET or a consent-less submit starts nothing", async () => {
    expect((await get("/start/email")).headers.get("location")).toBe("/start/signup");
    const res = await post("/start/email", {});
    expect(res.headers.get("location")).toBe("/start/signup?error=terms");
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("draws no email pill where the instance sends no mail", async () => {
    router({ ...CONFIG, mailProvider: "off" });
    const html = await (await get("/start/signup")).text();
    expect(html).not.toContain("Continue with email");
    // And the routes stay absent with it — a hand-built POST meets the same 404 the page hid.
    expect((await post("/start/email", { terms: "yes" })).status).toBe(404);
  });

  it("offers only what is configured", async () => {
    router(CONFIG, { apple: PROVIDERS.apple! });
    const html = await (await get("/start/signup")).text();
    expect(html).toContain("Continue with Apple");
    expect(html).not.toContain("Continue with Google");
    // The email pill is not a provider — it submits the /start/email code flow (#2565).
    expect(html).toContain('formaction="/start/email"');
  });
});

describe("signing in", () => {
  it.each(["apple", "google"] as const)(
    "sends the browser to %s asking for openid and nothing else",
    async (name) => {
      // A POST — the kickoff is a write, and the consent boxes are what it carries (S8).
      const res = await post(`/start/auth/${name}`, { terms: "yes" });
      expect(res.status).toBe(303);
      const to = new URL(res.headers.get("location")!);
      expect(to.origin + to.pathname).toBe(`https://${name}.example/authorize`);
      expect(to.searchParams.get("client_id")).toBe(name === "apple" ? SERVICE_ID : WEB_CLIENT);
      expect(to.searchParams.get("response_type")).toBe("code");
      // The whole of what is asked for. `email` since issue #95; `profile` still not, because a
      // name and a picture are two personal fields nothing in this product reads.
      expect(to.searchParams.get("scope")).toBe("openid email");
      expect(to.searchParams.get("redirect_uri"))
        .toBe(`https://api.eait.fit/start/auth/${name}/callback`);
      expect(to.searchParams.get("state")).toBeTruthy();
      expect(to.searchParams.get("nonce")).toBeTruthy();
    },
  );

  it("starts nothing on a GET — a kickoff without consent is no kickoff", async () => {
    const res = await get("/start/auth/google");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/start/signup");
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("sends a POST without the consent field back to the screen, starting nothing", async () => {
    const res = await post("/start/auth/google", {});
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/start/signup?error=terms");
    // No state cookie minted means no callback can ever complete — the defence is structural.
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("does not let a provider's own params overwrite the state or the scope", async () => {
    // The extras are spread FIRST for this reason. A provider that could overwrite `state` would
    // switch off the CSRF defence, and one that could overwrite `scope` would ask for whatever it
    // liked — both silently, in a URL nobody reads.
    router(CONFIG, {
      google: {
        ...PROVIDERS.google!,
        extraAuthorizeParams: { state: "attacker", scope: "openid email profile phone", nonce: "fixed" },
      },
    });
    const to = new URL(
      (await post("/start/auth/google", { terms: "yes" })).headers.get("location")!,
    );
    expect(to.searchParams.get("state")).not.toBe("attacker");
    expect(to.searchParams.get("nonce")).not.toBe("fixed");
    expect(to.searchParams.get("scope")).toBe("openid email");
  });

  /**
   * APPLE'S `form_post` IS WHY THIS EXISTS. Asking for the email scope obliges it, and a form POST
   * from appleid.apple.com is cross-site — so the `SameSite=Lax` state cookie is not sent with it,
   * and the CSRF check this whole surface is built on would have nothing to compare against.
   *
   * A Lax cookie IS sent on a cross-site top-level GET, which is what the bridge below turns that
   * POST into. The state check then runs exactly where it always did, on a request that has the
   * cookie, and nothing about the defence is weakened to `SameSite=None`.
   */
  describe("Apple's form_post callback", () => {
    it("bridges the POST to the GET that has the cookie, granting nothing on the way", async () => {
      const res = await post("/start/auth/apple/callback", { code: "c", state: "s" });
      expect(res.status).toBe(303);
      const to = new URL(res.headers.get("location")!, "https://api.eait.fit");
      expect(to.pathname).toBe("/start/auth/apple/callback");
      expect(to.searchParams.get("code")).toBe("c");
      expect(to.searchParams.get("state")).toBe("s");
      // It authenticates nobody: no session, and the oauth cookie is untouched.
      expect(res.headers.getSetCookie()).toEqual([]);
    });

    it("completes a sign-in that arrives as a POST, exactly as a GET one does", async () => {
      const start = await post("/start/auth/apple", { terms: "yes" });
      const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
      const oauth = cookieFrom(start, "eait_oauth");

      // Apple's POST carries no cookie — cross-site, Lax.
      const bridged = await post("/start/auth/apple/callback", { code: "posted", state });
      // The browser then follows it as a top-level GET, which does carry the cookie.
      const back = await handle(new Request(
        new URL(bridged.headers.get("location")!, "https://api.eait.fit").toString(),
        { headers: { cookie: oauth } },
      ));
      expect(back.status).toBe(303);
      expect(back.headers.get("location")).toBe("/start/q");
      expect(cookieFrom(back, "eait_web")).toBeTruthy();
    });

    it("still refuses a bridged callback whose state does not match the cookie", async () => {
      const start = await post("/start/auth/apple", { terms: "yes" });
      const oauth = cookieFrom(start, "eait_oauth");
      const bridged = await post("/start/auth/apple/callback", { code: "c", state: "forged" });
      const back = await handle(new Request(
        new URL(bridged.headers.get("location")!, "https://api.eait.fit").toString(),
        { headers: { cookie: oauth } },
      ));
      expect(back.headers.get("location")).toBe("/start/signup?error=1");
    });

    it("refuses an oversized body WITHOUT reading it", async () => {
      // The whole point of the guard: this route is unauthenticated, cross-site and deliberately
      // not rate limited, so a body it buffers before checking is free memory for a stranger.
      // The header is what is checked, so the request never has to carry the bytes to prove it.
      const res = await handle(new Request("https://api.eait.fit/start/auth/apple/callback", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "content-length": String(9 * 1024),
        },
        body: "code=c&state=s",
      }));
      expect(res.status).toBe(303);
      // No parameters carried, so the GET takes its own empty-code exit.
      expect(res.headers.get("location")).toBe("/start/auth/apple/callback");
    });

    it("refuses a body that is not a urlencoded form", async () => {
      const res = await handle(new Request("https://api.eait.fit/start/auth/apple/callback", {
        method: "POST",
        headers: { "content-type": "application/json", "content-length": "20" },
        body: JSON.stringify({ code: "c", state: "s" }),
      }));
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe("/start/auth/apple/callback");
    });

    it("refuses a request that declares no length at all", async () => {
      // A chunked body carries no `content-length`, and the size check has nothing to read. That
      // is the one shape that could slip past the guard and be buffered, so absent is refused
      // rather than treated as zero. Apple always sends the header.
      const res = await handle(new Request("https://api.eait.fit/start/auth/apple/callback", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
      }));
      expect(res.headers.get("location")).toBe("/start/auth/apple/callback");
    });

    it("404s the bridge on a host that does not offer that provider", async () => {
      router(CONFIG, { google: PROVIDERS.google! });
      expect((await post("/start/auth/apple/callback", { code: "c", state: "s" })).status)
        .toBe(404);
    });
  });

  it("writes the state cookie HttpOnly, Lax and Secure", async () => {
    const line = (await post("/start/auth/google", { terms: "yes" })).headers.getSetCookie()
      .find((c) => c.startsWith("eait_oauth="))!;
    expect(line).toContain("HttpOnly");
    expect(line).toContain("SameSite=Lax");
    expect(line).toContain("Secure");
  });

  it("refuses a callback whose state does not match the cookie", async () => {
    const start = await post("/start/auth/google", { terms: "yes" });
    const oauth = cookieFrom(start, "eait_oauth");
    const res = await get("/start/auth/google/callback?code=x&state=not-the-one", oauth);
    expect(res.headers.getSetCookie().some((c) => c.startsWith("eait_web="))).toBe(false);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toContain("/start/signup?error=");
  });

  it("refuses a callback with no cookie at all", async () => {
    const res = await get("/start/auth/google/callback?code=x&state=anything");
    expect(res.headers.getSetCookie().some((c) => c.startsWith("eait_web="))).toBe(false);
  });

  it("passes the nonce it generated to the verifier", async () => {
    const start = await post("/start/auth/google", { terms: "yes" });
    const nonce = new URL(start.headers.get("location")!).searchParams.get("nonce");
    await get(
      `/start/auth/google/callback?code=s&state=${encodeURIComponent(new URL(start.headers.get("location")!).searchParams.get("state")!)}`,
      cookieFrom(start, "eait_oauth"),
    );
    expect(noncesSeen).toEqual([nonce!]);
  });

  it("mints a session for a new identity and sends it to the questions", async () => {
    const start = await post("/start/auth/google", { terms: "yes" });
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const res = await get(
      `/start/auth/google/callback?code=web-subject&state=${encodeURIComponent(state)}`,
      cookieFrom(start, "eait_oauth"),
    );
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/start/q");
    const session = res.headers.getSetCookie().find((c) => c.startsWith("eait_web="))!;
    expect(session).toContain("HttpOnly");
    expect(session).toContain("SameSite=Lax");
    // The account it named is reachable with the same token the app would use.
    const token = session.split(";")[0]!.split("=")[1]!;
    expect(await store.userIdForToken(decodeURIComponent(token))).toBeTruthy();
  });

  /**
   * The callback is the fourth route on this server that mints a session, and the only one that
   * spends an outbound call to Google before anybody is authenticated. The three in `api/routes.ts`
   * are bounded per address; this proves this one is too, on the same allowance.
   */
  it("bounds the callback by address, on the same allowance the app's sign-in routes take", async () => {
    router({ ...CONFIG, authRateLimitPerHour: 1 });
    await signIn("first");
    const start = await post("/start/auth/google", { terms: "yes" });
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const res = await get(
      `/start/auth/google/callback?code=second&state=${encodeURIComponent(state)}`,
      cookieFrom(start, "eait_oauth"),
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBeTruthy();
    expect(res.headers.getSetCookie().some((c) => c.startsWith("eait_web="))).toBe(false);
  });

  it("does not spend that allowance on a callback that never passed the state check", async () => {
    router({ ...CONFIG, authRateLimitPerHour: 1 });
    // A scanner's request, and one address can be thousands of people behind carrier-grade NAT.
    expect((await get("/start/auth/google/callback?code=x&state=junk")).status).toBe(303);
    await signIn("still-allowed");
  });

  it("404s an unconfigured host however often it is asked, rather than 429ing it", async () => {
    router({ ...CONFIG, authRateLimitPerHour: 1 }, {});
    for (let i = 0; i < 3; i++) {
      expect((await get("/start/auth/google/callback?code=x&state=y")).status).toBe(404);
    }
  });

  it("will not spend a state minted for one provider at the other's callback", async () => {
    // The provider is in the cookie as well as in the path. Without that, a state issued on the way
    // to Google is a state Apple's callback would accept — a stranger's half-finished sign-in
    // completing against whichever provider they can produce a code for.
    const start = await post("/start/auth/google", { terms: "yes" });
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const res = await get(
      `/start/auth/apple/callback?code=whoever&state=${encodeURIComponent(state)}`,
      cookieFrom(start, "eait_oauth"),
    );
    expect(res.headers.getSetCookie().some((c) => c.startsWith("eait_web="))).toBe(false);
    expect(res.headers.get("location")).toContain("/start/signup?error=");
  });

  it("keeps the two providers' subjects apart, even when they are the same string", async () => {
    // One subject under two providers is two identities and so two accounts. It is the same rule
    // the E2E flows rely on, and it is what makes the wrong button in the app a real hazard rather
    // than a cosmetic one.
    const viaApple = await signIn("same-string", "apple");
    const viaGoogle = await signIn("same-string", "google");
    const a = await store.userIdForToken(viaApple.split("=")[1]!);
    const g = await store.userIdForToken(viaGoogle.split("=")[1]!);
    expect(a).toBeTruthy();
    expect(g).toBeTruthy();
    expect(a).not.toBe(g);
  });

  it("sends a failed exchange back to the front door without a session", async () => {
    const start = await post("/start/auth/google", { terms: "yes" });
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const res = await get(
      `/start/auth/google/callback?code=bad-code&state=${encodeURIComponent(state)}`,
      cookieFrom(start, "eait_oauth"),
    );
    expect(res.headers.getSetCookie().some((c) => c.startsWith("eait_web="))).toBe(false);
    expect(res.headers.get("location")).toContain("/start/signup?error=");
  });
});

describe("the questions", () => {
  it("opens to somebody with no session at all — the first answer is what makes the account", async () => {
    // S8: onboarding runs on the session account, which does not exist until an answer lands.
    const res = await get("/start/q");
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('name="prompt" value="goal"');
    // No cookie is minted by a page view — an account exists only once an answer landed.
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("is rate-limited like device sign-up — over the limit it is a 429 and no row", async () => {
    // The sessionless first answer mints an account, so it takes the same per-address allowance
    // the sign-in routes take: without it, this form is a `users` row per POST for a bot.
    router({ ...CONFIG, authRateLimitPerHour: 1 });
    // Spend the one allowance — a sign-in does it.
    await signIn("first");

    const res = await post("/start/q", { prompt: "goal", answer: "lose" });
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(0);
    // No cookie, and more to the point no NEW account — the charge stood between the answer and
    // the row it would have made; the one row is the sign-in that spent the allowance.
    expect(res.headers.getSetCookie().some((c) => c.startsWith("eait_web="))).toBe(false);
    const { rows } = await store.adminListUsers({ limit: 10, today: localDate(CONFIG.timezone) });
    expect(rows).toHaveLength(1);
  });

  it("makes the session account on the first answer, and hands back the cookie for it", async () => {
    const res = await post("/start/q", { prompt: "goal", answer: "lose" });
    expect(res.status).toBe(303);
    const cookie = cookieFrom(res, "eait_web");
    const userId = await webUser(cookie);
    // The answer is the account's already — nothing about it waits for sign-up (S8).
    expect((await store.getProfile(userId))!.goal).toBe("lose");
    // And the account carries no identity yet — the sign-up screen is where it gets one.
    expect((await store.listIdentities(userId)).map((i) => i.provider)).toEqual([]);
  });

  it("opens on the goal question, with the admin's words and every option", async () => {
    const session = await signIn();
    const html = await (await get("/start/q", session)).text();
    expect(html).toContain('name="prompt" value="goal"');
    for (const option of ["lose", "maintain", "gain"]) {
      expect(html).toContain(`value="${option}"`);
    }
  });

  it("walks the same order the app walks, and finishes", async () => {
    const session = await signIn();
    const asked: string[] = [];
    let next = "/start/q";
    for (let i = 0; i < 40; i++) {
      const page = await get(next, session);
      if (page.status === 303) break;
      const html = await page.text();
      const match = html.match(/name="prompt" value="([a-z_]+)"/);
      if (match === null) {
        // An interstitial (`?show=baseline` / `?show=prelim`): its Continue is a link, not a form.
        const href = html.match(/<a[^>]*class="cta[^"]*"[^>]*href="([^"]+)"/)?.[1]
          ?? html.match(/<a[^>]*href="([^"]+)"[^>]*class="cta[^"]*"/)?.[1];
        if (href === undefined) throw new Error("a page with neither a prompt nor a continue");
        next = href.replace(/&amp;/g, "&");
        continue;
      }
      const id = match[1]!;
      asked.push(id);
      const action = html.match(/action="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&") ?? "/start/q";
      const res = await post(action, { prompt: id, answer: ANSWERS[id]! }, session);
      // Follow the redirect like a browser — its `?asked=` marks are the walk's memory of diet
      // and medical, whose answers are not readable off the profile mid-run.
      next = res.headers.get("location") ?? "/start/q";
      // The completing post leaves the walk — `/start/plan` — and what follows is not a question.
      if (!next.startsWith("/start/q")) break;
    }
    // Country is NOT in the walk any more (S8): it waits for the sign-up and gets a screen of its
    // own after it, at `/start/country` — the tests for that screen are with it.
    expect(disabledScreens(DEFAULT_ONBOARDING_CONTENT)).toEqual([]);
    expect(asked).toEqual([
      "goal", "sex", "birth_year", "height_cm", "weight_kg",
      "activity", "target_weight_kg", "pace", "counted_before", "barriers", "situations",
      "diet", "medical",
    ]);
  });

  it("draws the three value beats in the app's order, with the app's words (#4021)", async () => {
    const session = await signIn();
    const shown: [string, string][] = [];
    let next = "/start/q";
    for (let i = 0; i < 40; i++) {
      const page = await get(next, session);
      if (page.status === 303) break;
      const html = await page.text();
      const match = html.match(/name="prompt" value="([a-z_]+)"/);
      if (match === null) {
        shown.push([new URL(next, "http://x").searchParams.get("show") ?? "", html]);
        next = (html.match(/<a[^>]*class="cta[^"]*"[^>]*href="([^"]+)"/)?.[1]
          ?? html.match(/<a[^>]*href="([^"]+)"[^>]*class="cta[^"]*"/)![1]!).replace(/&amp;/g, "&");
        continue;
      }
      const id = match[1]!;
      const action = html.match(/action="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&") ?? "/start/q";
      const res = await post(action, { prompt: id, answer: id === "barriers" ? ["invisible", "too_long"] : ANSWERS[id]! }, session);
      next = res.headers.get("location") ?? "/start/q";
      if (!next.startsWith("/start/q")) break;
    }
    expect(shown.map(([id]) => id)).toEqual(["baseline", "prelim", "snap", "made_for_you", "example"]);
    const beat = (id: string) => shown.find(([s]) => s === id)![1];
    const copy = chatCopyFor("en");
    expect(beat("snap")).toContain("Snap it, done");
    expect(beat("snap")).toContain(copy.snap.bullets[1]);
    // Its line reads counted_before: this walk answered "stopped", so it hears the by-hand line.
    expect(beat("snap")).toContain("No scales, no typing grams. Faster than counting by hand.");
    expect(beat("snap")).not.toContain("Point the camera at your plate.");
    expect(beat("snap")).toContain('src="/start/assets/img/grainbowl-sq.webp"');
    // Board 10c: no card, the photo 4:3 and rounded, ink text, tick bullets.
    expect(beat("snap")).toContain('<div class="vb-tpl">');
    expect(beat("snap")).toContain(".ob .vb-tpl img { display: block; width: 100%; aspect-ratio: 4 / 3; object-fit: cover; border-radius: 12px;");
    // Board 11d: two cards, in the barrier list's order, a tick and a hairline over the sentence,
    // the plan's kcal bold whole — figure and unit.
    const mfy = beat("made_for_you");
    expect(mfy.indexOf("It took too long")).toBeLessThan(mfy.indexOf("I couldn&#39;t see it working"));
    const profile = (await store.getProfile(await webUser(session)))!;
    expect(mfy).toContain(`<b>${explainTargets(profile).targets.kcal}kcal</b>`);
    expect(mfy).toContain('<div class="vb-now"><svg');
    expect(mfy).toContain("border-top: 1px solid var(--hair)");
    const example = beat("example");
    expect(example).toContain("What one photo gives you");
    expect(example).toContain("Salmon, rice, greens");
    expect(example).toContain("Saturated fat high");
    const photoUrl = `/api${ROUTES.onboardingAsset(DEFAULT_EXAMPLE_TABLE.default.photo)}`;
    expect(example).toContain(`src="${photoUrl}"`);
    expect(example).toContain(`data-fallback="${IMG_URL_DIR}/${EXAMPLE_SEED_PHOTOS[DEFAULT_EXAMPLE_TABLE.default.photo]}"`);
    // The URL the page emits is the one this same origin answers: `/api` is stripped inside the
    // router in development and at the edge in production, so this is the deployed path either way.
    const photoRes = await get(photoUrl);
    expect(photoRes.status).toBe(200);
    expect(photoRes.headers.get("content-type")).toBe("image/webp");
    // Board 11e: a 170px banner, the title and the kcal on one row, macro tiles, the note centred,
    // the flags in the warn tone's own tokens.
    expect(example).toContain('<div class="vb-t"><span>Salmon, rice, greens</span><b class="num">540 <small>kcal</small></b></div>');
    expect(example).toContain('<i>Protein<b class="num">34g</b></i>');
    expect(example).toContain(".ob .vb-ex img { display: block; width: 100%; height: 170px; object-fit: cover; }");
    expect(example).toContain(".ob .vb-ex .vb-xv span { font-size: 13px; font-weight: 600; color: var(--warn); background: var(--warn-tint);");
    expect(example).toContain('<p class="vb-exn">');
  });

  it("serves the example meal of the browser's country before the country is asked (#4021)", async () => {
    const session = await signIn();
    await answerAll(session, ANSWERS);
    const html = await (await get("/start/q?show=example", session, { "accept-language": "pt-BR,pt;q=0.9" })).text();
    expect(html).toContain("Prato feito");
    // The browser's whole Accept-Language, resolved as the country step resolves it: the first
    // language names Germany even though a later tag carries a region.
    const de = await (await get("/start/q?show=example", session, { "accept-language": "de,en-US;q=0.7" })).text();
    expect(de).toContain("Schnitzel");
    // An answered country outranks the browser.
    await store.patchProfile(await webUser(session), { country: "th" });
    const th = await (await get("/start/q?show=example", session, { "accept-language": "pt-BR,pt;q=0.9" })).text();
    expect(th).not.toContain("Prato feito");
    expect(th).toContain(`/api${ROUTES.onboardingAsset(DEFAULT_EXAMPLE_TABLE.th!.photo)}`);
    expect(th).toContain(`data-fallback="${IMG_URL_DIR}/${EXAMPLE_SEED_PHOTOS[DEFAULT_EXAMPLE_TABLE.th!.photo]}"`);
  });

  // ieat-app#2979: the beat after the open question was read from the walk built BEFORE the answer.
  // An answer that removes the next questions (maintain drops target and pace) left the beat after
  // them unshown — the app's `nextPlace` reads the walk the answer produced, and so does this.
  it("shows the beat after questions the answer just removed", async () => {
    const order = ["welcome", "sex", "age", "height", "weight", "activity", "baseline", "goal",
      "target", "pace", "prelim", "counted", "barrier", "situation", "diet", "medical", "summary"];
    const arm = structuredClone(DEFAULT_ONBOARDING_CONTENT);
    arm.version = 4343;
    const id = crypto.randomUUID();
    await store.putOnboardingExperiment({
      id, lang: "en", status: "draft", rules: {}, created_by: crypto.randomUUID(),
      created_at: new Date().toISOString(), started_at: null, stopped_at: null, revision: 1,
      variants: [
        { control: true, weight: 0, content: structuredClone(DEFAULT_ONBOARDING_CONTENT) },
        { weight: 1, content: arm, order: order as never },
      ],
    });
    await store.startOnboardingExperiment(id);
    await store.setSwitch("onboarding.experiments", true, crypto.randomUUID());

    const session = await signIn("trailing-beat");
    let next = "/start/q";
    let afterGoal: string | null = null;
    for (let i = 0; i < 30 && afterGoal === null; i++) {
      const page = await get(next, session);
      if (page.status === 303) break;
      const html = await page.text();
      const prompt = html.match(/name="prompt" value="([a-z_]+)"/)?.[1];
      if (prompt === undefined) {
        const href = html.match(/<a[^>]*class="cta[^"]*"[^>]*href="([^"]+)"/)?.[1]
          ?? html.match(/<a[^>]*href="([^"]+)"[^>]*class="cta[^"]*"/)?.[1];
        if (href === undefined) throw new Error("a page with neither a prompt nor a continue");
        next = href.replace(/&amp;/g, "&");
        continue;
      }
      const action = html.match(/action="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&") ?? "/start/q";
      const res = await post(action, { prompt, answer: prompt === "goal" ? "maintain" : ANSWERS[prompt]! }, session);
      next = res.headers.get("location") ?? "/start/q";
      if (prompt === "goal") afterGoal = next;
    }
    expect(afterGoal).toContain("show=prelim");
  });

  it("walks an experiment arm's order, without the beat it removed (ieat-app#2788)", async () => {
    const order = ["welcome", "goal", "counted", "barrier", "situation", "sex", "age", "height", "weight",
      "activity", "baseline", "target", "pace", "diet", "medical", "summary"];
    const arm = structuredClone(DEFAULT_ONBOARDING_CONTENT);
    arm.version = 4242;
    arm.screens.find((x) => x.id === "sex")!.asks.sex!.lines = ["The arm asks the sex question"];
    const id = crypto.randomUUID();
    await store.putOnboardingExperiment({
      id, lang: "en", status: "draft", rules: {}, created_by: crypto.randomUUID(),
      created_at: new Date().toISOString(), started_at: null, stopped_at: null, revision: 1,
      variants: [
        { control: true, weight: 0, content: structuredClone(DEFAULT_ONBOARDING_CONTENT) },
        { weight: 1, content: arm, order: order as never },
      ],
    });
    await store.startOnboardingExperiment(id);
    await store.setSwitch("onboarding.experiments", true, crypto.randomUUID());

    const session = await signIn("ordered-arm");
    const asked: string[] = [];
    const beats: string[] = [];
    let sexPage = "";
    let next = "/start/q";
    for (let i = 0; i < 40; i++) {
      const page = await get(next, session);
      if (page.status === 303) break;
      const html = await page.text();
      const match = html.match(/name="prompt" value="([a-z_]+)"/);
      if (match === null) {
        const href = html.match(/<a[^>]*class="cta[^"]*"[^>]*href="([^"]+)"/)?.[1]
          ?? html.match(/<a[^>]*href="([^"]+)"[^>]*class="cta[^"]*"/)?.[1];
        if (href === undefined) throw new Error("a page with neither a prompt nor a continue");
        beats.push(next);
        next = href.replace(/&amp;/g, "&");
        continue;
      }
      const prompt = match[1]!;
      asked.push(prompt);
      if (prompt === "sex") sexPage = html;
      const action = html.match(/action="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&") ?? "/start/q";
      const res = await post(action, { prompt, answer: ANSWERS[prompt]! }, session);
      next = res.headers.get("location") ?? "/start/q";
      if (!next.startsWith("/start/q")) break;
    }
    // The arm's words, its dash (15 segments without `prelim`: sex is the fifth) and its Back.
    expect(sexPage).toContain("The arm asks the sex question");
    expect(sexPage).toContain("--from:25%;--to:31.25%");
    expect(sexPage).toContain('href="/start/q?edit=situations"');
    expect(asked).toEqual([
      "goal", "counted_before", "barriers", "situations", "sex", "birth_year", "height_cm", "weight_kg",
      "activity", "target_weight_kg", "pace", "diet", "medical",
    ]);
    expect(beats.some((b) => b.includes("prelim"))).toBe(false);
    expect(beats.some((b) => b.includes("baseline"))).toBe(true);
  });

  it("re-asks a refused answer in the server's own words, and changes nothing", async () => {
    const session = await signIn();
    await post("/start/q", { prompt: "goal", answer: "lose" }, session);
    await post("/start/q", { prompt: "sex", answer: "female" }, session);
    await post("/start/q", { prompt: "birth_year", answer: "1990" }, session);
    await post("/start/q", { prompt: "height_cm", answer: "170" }, session);
    await post("/start/q", { prompt: "weight_kg", answer: "80" }, session);
    await post("/start/q", { prompt: "activity", answer: "few" }, session);
    // Below a healthy BMI for 170cm. This is the anorexia guard, and it is a refusal.
    const res = await post("/start/q", { prompt: "target_weight_kg", answer: "40" }, session);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('name="prompt" value="target_weight_kg"');
    expect(html.toLowerCase()).toContain("lowest");
    const userId = (await store.userIdForToken(session.split("=")[1]!))!;
    expect((await store.getProfile(userId))!.target_weight_kg).toBeNull();
  });

  it("refuses an answer for a question that is not the open one", async () => {
    const session = await signIn();
    const res = await post("/start/q", { prompt: "activity", answer: "few" }, session);
    expect(res.status).toBe(303);
    const userId = (await store.userIdForToken(session.split("=")[1]!))!;
    expect((await store.getProfile(userId))!.activity).toBeNull();
  });

});

describe("the plan reveal", () => {
  it("follows the last answer — the completing post lands on the plan", async () => {
    // Drive the walk by hand so the LAST post's redirect is the one asserted.
    let cookie = await signIn();
    let next = "/start/q";
    for (let i = 0; i < 40; i++) {
      const page = await get(next, cookie);
      if (page.status === 303) break;
      const html = await page.text();
      const match = html.match(/name="prompt" value="([a-z_]+)"/);
      if (match === null) {
        // An interstitial (`?show=baseline` / `?show=prelim`): its Continue is a link, not a form.
        const href = html.match(/<a[^>]*class="cta[^"]*"[^>]*href="([^"]+)"/)?.[1]
          ?? html.match(/<a[^>]*href="([^"]+)"[^>]*class="cta[^"]*"/)?.[1];
        if (href === undefined) throw new Error("a page with neither a prompt nor a continue");
        next = href.replace(/&amp;/g, "&");
        continue;
      }
      const id = match[1]!;
      const action = html.match(/action="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&") ?? "/start/q";
      const res = await post(action, { prompt: id, answer: ANSWERS[id]! }, cookie);
      expect(res.status).toBe(303);
      const set = res.headers.getSetCookie().find((c) => c.startsWith("eait_web="));
      if (set) cookie = set.split(";")[0]!;
      if (id === "medical") {
        // The patch that wrote `complete_onboarding` answers with the example meal (#4021), the one
        // beat after the last question; its Continue goes back into a finished walk: the plan.
        expect(res.headers.get("location")).toBe("/start/q?show=example&asked=diet&asked=medical");
        const beat = await (await get(res.headers.get("location")!, cookie)).text();
        const onward = beat.match(/<a[^>]*class="cta[^"]*"[^>]*href="([^"]+)"/)![1]!.replace(/&amp;/g, "&");
        expect((await get(onward, cookie)).headers.get("location")).toBe("/start/plan");
      }
      next = res.headers.get("location") ?? "/start/q";
      // The completing post leaves the walk — `/start/plan` — and what follows is not a question.
      if (!next.startsWith("/start/q")) break;
    }
    // …and a resume goes to the plan too.
    expect((await get("/start/q", cookie)).headers.get("location")).toBe("/start/plan");
  });
});

describe("the plan", () => {
  it("is where a finished profile lands, and it carries the target", async () => {
    const session = await signIn();
    await answerAll(session, ANSWERS);
    const q = await get("/start/q", session);
    expect(q.headers.get("location")).toBe("/start/plan");

    const html = await (await get("/start/plan", session)).text();
    const userId = (await store.userIdForToken(session.split("=")[1]!))!;
    const profile = (await store.getProfile(userId))!;
    expect(profile.onboarded_at).not.toBeNull();
    const { targets } = explainTargets(profile);
    // GROUPED THE READER'S WAY — "1,686" in English, "1.686" in German. Every figure this product
    // writes goes through `Intl` (`lang.ts`), and the plan card was the last one that did not.
    expect(html).toContain(kcalNumbers(profile.lang)(targets.kcal));
    // The plan's one way on is the anonymous tail: the offer, as the app's summary leads to its paywall.
    expect(html).toContain('href="/start/offer"');
  });

  it("serves the offer to the route that asks for it, only when one is configured", async () => {
    const session = await signIn();
    await answerAll(session, ANSWERS);
    expect(await (await get("/start/plan", session)).text()).not.toContain("pay.rev.cat");
    // Nothing configured is nothing to offer — the soft offer has no screen of its own either.
    expect((await get("/start/offer", session)).status).toBe(303);

    router({ ...CONFIG, webPaywall: PAYWALL });
    const second = await signIn();
    await answerAll(second, ANSWERS);
    const userId = (await store.userIdForToken(second.split("=")[1]!))!;
    // The plan page's one way on is the offer (#3906).
    const html = await (await get("/start/plan", second)).text();
    expect(html).toContain('href="/start/offer"');
    const offer = await (await get("/start/offer", second)).text();
    expect(offer).toContain('action="/start/checkout"');
    expect((await get("/start/checkout", second)).headers.get("location")).toBe(`https://pay.rev.cat/eait/${userId}`);
  });

  it("sends an unfinished profile back to the questions", async () => {
    const session = await signIn();
    const res = await get("/start/plan", session);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/start/q");
  });

  it("delivers the welcome's promise: the goal line, the estimate graph, the declared marker", async () => {
    // On a deployment WITH a web application — which is also where the language picker must be
    // gone, because the app's own settings carry it there.
    router({ ...CONFIG }, undefined, undefined, true);
    const session = await signIn();
    // High cholesterol declared: saturated fat is scored, and the plan says so with the same cap
    // the verdicts will be computed against — `targets`, not a figure typed into the page.
    await answerAll(session, { ...ANSWERS, medical: ["ldl"] });

    const html = await (await get("/start/plan", session)).text();
    const profile = (await store.getProfile(await webUser(session)))!;
    const { targets } = explainTargets(profile);
    const n = wholeNumbers("en");

    // The headline: the distance and the month `projectGoal` lands on.
    const projection = projectGoal(profile, explainTargets(profile).basis);
    expect(projection).not.toBeNull();
    expect(html).toContain(escape(fill(planCopyFor("en").goalLose, {
      kg: weightDisplay(profile.weight_kg! - profile.target_weight_kg!, null, "en"),
      month: projectionMonth(new Date(), projection!.weeks, "en"),
    })));

    // The curve, drawn: the shared journey path and the target pill.
    expect(html).toContain('class="pgraph"');
    expect(html).toContain(planJourney("lose", new Date(), projection!.weeks, "en", 4).linePath);
    expect(html).toContain(weightDisplay(profile.target_weight_kg!, null, "en"));

    // The figures are `explainTargets`' — a page that drifts fails on its own numbers.
    expect(html).toContain(`--to:${targets.kcal}`);
    expect(html).toContain(`${n(targets.protein_g)}g`);
    expect(html).toContain(`${n(targets.carbs_g)}g`);
    expect(html).toContain(`${n(targets.fat_g)}g`);
    // The declared cap is a column of its own — and ONLY because it was declared.
    expect(html).toContain(`≤ ${n(targets.satfat_g!)}g`);

    // The primary continues the anonymous walk: the offer is next, and sign-in stays optional.
    expect(html).toContain(pageCopyFor("en").continueLabel);
    expect(html).toContain('href="/start/offer"');
    expect(html).not.toContain('<select name="lang"');
  });

  it("keeps the language picker where there is no web application to hold it", async () => {
    // Then it is the only place to change it — removing it would strand the account's language.
    const session = await signIn();
    await answerAll(session, ANSWERS);
    const html = await (await get("/start/plan", session)).text();
    expect(html).toContain('<select name="lang"');
  });

  it("names no month for a maintain goal — there is nowhere to arrive", async () => {
    const session = await signIn();
    await answerAll(session, { ...ANSWERS, goal: "maintain" });
    const profile = (await store.getProfile(await webUser(session)))!;
    expect(projectGoal(profile, explainTargets(profile).basis)).toBeNull();
    const html = await (await get("/start/plan", session)).text();
    // No headline and no estimate graph: `projectGoal` refused, so the page has nothing to draw.
    expect(html).not.toContain('class="goal');
    expect(html).not.toContain('class="pgraph"');
    expect(html).not.toMatch(/(January|February|March|April|May|June|July|August|September|October|November|December) \d{4}/);
  });

  it("shows no saturated fat to somebody who never asked for it", async () => {
    const session = await signIn();
    await answerAll(session, ANSWERS); // restrictions: []
    const html = await (await get("/start/plan", session)).text();
    // The card is drawn BECAUSE the cap was declared — an undeclared profile meets neither the
    // label nor the icon.
    expect(html).not.toContain("Saturated fat");
    // The stylesheet knows the icon's class; the CARD is what must not be drawn.
    expect(html).not.toContain('<i class="ico i-satfat">');
    expect(html).not.toContain("Sodium");
  });

  it("renders the B2a 'How we got there' one-scale card from explainTargets with no retired Mifflin prose (#4213)", async () => {
    router({ ...CONFIG }, undefined, undefined, true);
    const session = await signIn();
    await answerAll(session, ANSWERS);
    const profile = (await store.getProfile(await webUser(session)))!;
    const { targets, basis } = explainTargets(profile);
    const html = await (await get("/start/plan", session)).text();

    // Always visible B2a card: no <details> fold, no Mifflin method paragraph, no separate bold srcr link.
    expect(html).not.toContain('<details class="howc"');
    expect(html).not.toContain("Mifflin");
    expect(html).not.toContain("How we calculate your plan");
    expect(html).not.toContain('class="srcr');

    // Every number comes straight from explainTargets.
    expect(html).toContain('class="card phc');
    expect(html).toContain("How we got there");
    expect(html).toContain(`You burn <b class="ph-ink"><span class="num">${basis.tdee}</span> kcal</b>`);
    expect(html).toContain(`Rest <b class="num ph-ink">${basis.bmr}</b>`);
    expect(html).toContain(`Activity <b class="num ph-acc">+${basis.activityDeltaKcal}</b>`);
    expect(html).toContain(`<b class="num">${targets.kcal}</b><span>kcal</span>`);
    expect(html).toContain(`−${Math.abs(basis.appliedDeltaKcal)}`);
    expect(html).toContain("/ week");
    // Quiet muted Sources row inside the card bottom (Apple 1.4.1).
    expect(html).toContain('class="ph-src-quiet" href="/#/sources"');
    expect(html).not.toContain("You eat");
    expect(html).not.toContain("Daily target");
  });

  it("omits the hatched gap and pace line on maintain, and shows surplus on gain (#4213)", async () => {
    router({ ...CONFIG }, undefined, undefined, true);
    const sMaintain = await signIn("maintain-b2a");
    await answerAll(sMaintain, { ...ANSWERS, goal: "maintain" });
    const htmlM = await (await get("/start/plan", sMaintain)).text();
    expect(htmlM).toContain('class="card phc');
    expect(htmlM).not.toContain('class="ph-gap-bar"');
    expect(htmlM).not.toContain('class="ph-pace-cap');

    const sGain = await signIn("gain-b2a");
    await answerAll(sGain, { ...ANSWERS, goal: "gain", target_weight_kg: "82" });
    const pGain = (await store.getProfile(await webUser(sGain)))!;
    const { basis: bGain } = explainTargets(pGain);
    const htmlG = await (await get("/start/plan", sGain)).text();
    expect(htmlG).toContain('class="card phc');
    expect(htmlG).not.toContain('class="ph-gap-bar"');
    expect(htmlG).toContain(`+${bGain.appliedDeltaKcal}`);
    expect(htmlG).toContain('class="ph-pace-cap ph-pace-gain"');
  });

});

describe("coming back", () => {
  it("takes a returning identity straight to the plan", async () => {
    const first = await signIn("returning");
    await answerAll(first, ANSWERS);
    // A second browser, the same Google account.
    const again = await signIn("returning");
    const res = await get("/start/q", again);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/start/plan");
  });
});

describe("the copy this surface writes", () => {
  /**
   * The claims gate, over OUR sentences and not the rendered page.
   *
   * The rendered page carries the admin's onboarding copy, which says "Lose weight" — the goal a
   * user picks, which `weight-promise` matches and cannot tell from a promise anybody made. Gating
   * the whole page would fail on words that have shipped inside the app, ungated, since the first
   * build. What is new here is this file's own public marketing copy, and that is what is gated.
   */
  it("passes the claims gate", () => {
    expect(lintCopy(
      // Strings only — `emailMinutes` is a CountForms leaf, and lintCopy takes a flat
      // `Record<string, string>`.
      Object.fromEntries(Object.entries({ ...PAGE_COPY }).filter((e): e is [string, string] => typeof e[1] === "string")),
    )).toEqual([]);
  });
});

describe("the cookie is this surface's alone", () => {
  /**
   * Security rule 2 of `web/start.ts`, asserted rather than trusted.
   *
   * It is the invariant most likely to be undone by a later "just read the cookie too" edit in
   * `resolveUserId`, and the cost of that edit is every authenticated route becoming postable from
   * another origin on a signed-in browser. Five lines is cheap insurance for it.
   */
  it("buys nothing on the API", async () => {
    const session = await signIn();
    const res = await handle(new Request("https://api.eait.fit/v1/profile", { headers: { cookie: session } }));
    expect(res.status).toBe(401);
    // And the same token in the header the API DOES read works, so this proves the cookie was
    // ignored rather than that the token was bad.
    const token = session.split("=")[1]!;
    const asBearer = await handle(new Request("https://api.eait.fit/v1/profile", {
      headers: { authorization: `Bearer ${token}` },
    }));
    expect(asBearer.status).toBe(200);
  });

  it("takes the FIRST of two cookies with the same name, not the last", async () => {
    const session = await signIn();
    // What a browser sends when something on the parent domain sets its own `eait_web`: ours is
    // more specific and comes first. Last-wins would hand the session to the other one.
    const shadowed = `${session}; eait_web=someone-elses-token`;
    const res = await get("/start/q", shadowed);
    expect(res.status).toBe(200);
  });

  it("survives a token that outlived its account", async () => {
    const session = await signIn();
    const userId = (await store.userIdForToken(session.split("=")[1]!))!;
    // Erasure racing this request: `deleteUser` revokes the tokens, but one already in a browser
    // still gets sent. A non-null assertion on the profile answered a JSON 500 on an HTML surface.
    await store.deleteUser(userId);
    const res = await get("/start/q", session);
    // A dead cookie on the pre-account surface is simply no cookie: the questions render, and no
    // profile lookup crashes into a JSON 500 on an HTML page.
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('name="prompt" value="goal"');
  });

  it("does not answer 500 to a cookie that is not valid percent-encoding", async () => {
    const res = await get("/start/q", "eait_web=%");
    // An unusable cookie is no session, and `/start/q` is the one route that needs none — the
    // questions render rather than a `decodeURIComponent` throw reaching the router's JSON 500.
    expect(res.status).toBe(200);
  });
});

describe("the numbers go through the shared checks, not this page's own", () => {
  /**
   * The one that would have shipped silently after the merge that made this question an age.
   *
   * The bubble asks how old you are; the column stores a year. `checkNumber` is the single place
   * those meet, and a web page calling `Number()` instead would have stored 34 as a birth year — a
   * person aged nearly two thousand, refused by the server with a sentence about the year, under a
   * bubble that asked for an age.
   */
  it("stores the year a typed age implies", async () => {
    const session = await signIn();
    await post("/start/q", { prompt: "goal", answer: "lose" }, session);
    await post("/start/q", { prompt: "sex", answer: "female" }, session);
    await post("/start/q", { prompt: "birth_year", answer: "34" }, session);
    const userId = (await store.userIdForToken(session.split("=")[1]!))!;
    expect((await store.getProfile(userId))!.birth_year).toBe(new Date().getUTCFullYear() - 34);
  });

  it("still takes a four-digit year, for copy that still asks for one", async () => {
    const session = await signIn();
    await post("/start/q", { prompt: "goal", answer: "lose" }, session);
    await post("/start/q", { prompt: "sex", answer: "female" }, session);
    await post("/start/q", { prompt: "birth_year", answer: "1990" }, session);
    const userId = (await store.userIdForToken(session.split("=")[1]!))!;
    expect((await store.getProfile(userId))!.birth_year).toBe(1990);
  });

  it("asks rather than guesses when two digits could be a year typed short", async () => {
    const session = await signIn();
    await post("/start/q", { prompt: "goal", answer: "lose" }, session);
    await post("/start/q", { prompt: "sex", answer: "female" }, session);
    // "90" is 1990 typed the short way, or somebody who is ninety. Guessing computes a stranger's
    // calorie target.
    const asked = await post("/start/q", { prompt: "birth_year", answer: "90" }, session);
    expect(asked.status).toBe(200);
    const html = await asked.text();
    expect(html).toContain(AMBIGUOUS_AGE("en", DEFAULT_ONBOARDING_CONTENT.refusals).line(90));
    expect(html).toContain('name="age" value="90"');
    const userId = (await store.userIdForToken(session.split("=")[1]!))!;
    expect((await store.getProfile(userId))!.birth_year).toBeNull();

    // The quick reply takes it as an age, and the SERVER does the subtraction.
    await post("/start/q", { prompt: "birth_year", age: "90" }, session);
    expect((await store.getProfile(userId))!.birth_year).toBe(new Date().getUTCFullYear() - 90);
  });

  it("refuses a height in the shared band, in the shared words", async () => {
    const session = await signIn();
    await post("/start/q", { prompt: "goal", answer: "lose" }, session);
    await post("/start/q", { prompt: "sex", answer: "female" }, session);
    await post("/start/q", { prompt: "birth_year", answer: "34" }, session);
    const res = await post("/start/q", { prompt: "height_cm", answer: "500" }, session);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("In centimetres");
    const userId = (await store.userIdForToken(session.split("=")[1]!))!;
    expect((await store.getProfile(userId))!.height_cm).toBeNull();
  });
});

// A refused number is shown back as typed (#53), and `?draft=` takes any positive number. A ruler is
// drawn from that value held under a ceiling no stored value reaches, so every answer a person can
// have — stored, or typed and refused — is drawn as it is.
describe("a number no person has is drawn at the ruler's ceiling", () => {
  const atHeight = async (subject: string) => {
    const session = await signIn(subject);
    await post("/start/q", { prompt: "goal", answer: "lose" }, session);
    await post("/start/q", { prompt: "sex", answer: "male" }, session);
    await post("/start/q", { prompt: "birth_year", answer: "34" }, session);
    return session;
  };

  it("draws a refused out-of-band height as typed, and stores nothing", async () => {
    const session = await atHeight("band-typed");
    const html = await (await post("/start/q", { prompt: "height_cm", answer: "500" }, session)).text();
    expect(html).toContain('data-val="500"');
    expect(html).toContain('value="500"');
    const userId = (await store.userIdForToken(session.split("=")[1]!))!;
    expect((await store.getProfile(userId))!.height_cm).toBeNull();
  });

  it(`clamps a height past every stored value to ${MAX_DRAWN_VALUE}`, async () => {
    const session = await atHeight("band-huge");
    const html = await (await post("/start/q", { prompt: "height_cm", answer: "1e17" }, session)).text();
    expect(html).toContain(`data-val="${MAX_DRAWN_VALUE}"`);
  });

  it(`clamps a ?draft= past every stored value to ${MAX_DRAWN_VALUE}`, async () => {
    const session = await atHeight("band-draft");
    const html = await (await get("/start/q?draft=1e17", session)).text();
    expect(html).toContain(`data-val="${MAX_DRAWN_VALUE}"`);
  });

  // The engine stores up to MAX_WEIGHT_KG, past this page's own band: clamping to the band would
  // draw 300 and post it over the 350 they have.
  it("draws a stored weight the page's band does not reach as it is", async () => {
    const session = await atHeight("band-stored");
    await post("/start/q", { prompt: "height_cm", answer: "180" }, session);
    const userId = (await store.userIdForToken(session.split("=")[1]!))!;
    await store.patchProfile(userId, { weight_kg: 350 });
    const html = await (await get("/start/q?edit=weight_kg", session)).text();
    expect(html).toContain('data-val="350"');
  });
});

// A refused answer is shown back as typed (#53). In imperial it was typed in pounds or inches, and the
// controls read the value they are handed as metric — 700 lb came back as 1543 lb, 100 in as 3′3″.
describe("a refused imperial answer is shown back in the unit it was typed in", () => {
  const imperialAt = async (subject: string, field: string) => {
    const session = await signIn(subject);
    await post("/start/q", { prompt: "goal", answer: "lose" }, session);
    await post("/start/q", { prompt: "sex", answer: "male" }, session);
    await post("/start/q", { prompt: "birth_year", answer: "34" }, session);
    if (field === "weight_kg") await post("/start/q", { prompt: "height_cm", answer: "180" }, session);
    await post("/start/q", { prompt: field, setunits: "imperial" }, session);
    return session;
  };

  it("weight: 700 lb is refused and shown back as 700 lb", async () => {
    const session = await imperialAt("imperial-weight", "weight_kg");
    const html = await (await post("/start/q", { prompt: "weight_kg", answer: "700" }, session)).text();
    expect(html).toContain('data-val="700"');
    expect(html).toContain('value="700"');
  });

  // No script: the ft/in fields are what was typed, and the hidden `answer` still holds the last
  // render's inches. What is shown back is the ft/in answer, read the one way `answerFor` reads it.
  it("height without the script: 9 ft 0 in is refused and shown back as 9 ft 0 in", async () => {
    const session = await imperialAt("imperial-ftin", "height_cm");
    const html = await (await post("/start/q",
      { prompt: "height_cm", answer: "69", answer_ft: "9", answer_in: "0" }, session)).text();
    expect(html).toContain('data-val="108"');
  });

  it("height: 100 in is refused and shown back as 100 in", async () => {
    const session = await imperialAt("imperial-height", "height_cm");
    const html = await (await post("/start/q", { prompt: "height_cm", answer: "100" }, session)).text();
    expect(html).toContain('data-val="100"');
  });
});

// ieat-app#2984: the age wheel is a slider, and a slider's value sits inside its own bounds — a refused
// "3" is shown back in the field, never as aria-valuenow="3" on a wheel that starts at 16.
describe("the age wheel as a slider", () => {
  it("keeps aria-valuenow inside the wheel when the typed age is refused", async () => {
    const session = await signIn("wheel-bounds");
    await post("/start/q", { prompt: "goal", answer: "lose" }, session);
    await post("/start/q", { prompt: "sex", answer: "male" }, session);
    const html = await (await post("/start/q", { prompt: "birth_year", answer: "3" }, session)).text();
    const now = Number(html.match(/class="wheel" role="slider"[^>]*aria-valuenow="(\d+)"/)?.[1]);
    const lo = Number(html.match(/class="wheel" role="slider"[^>]*aria-valuemin="(\d+)"/)?.[1]);
    const hi = Number(html.match(/class="wheel" role="slider"[^>]*aria-valuemax="(\d+)"/)?.[1]);
    expect(now).toBeGreaterThanOrEqual(lo);
    expect(now).toBeLessThanOrEqual(hi);
  });
});

describe("the under-sixteen stop", () => {
  const toAge = async (session: string, age: string) => {
    await post("/start/q", { prompt: "goal", answer: "lose" }, session);
    await post("/start/q", { prompt: "sex", answer: "female" }, session);
    return post("/start/q", { prompt: "birth_year", answer: age }, session);
  };

  it("offers the typo once rather than stopping on the first answer", async () => {
    const session = await signIn();
    const html = await (await toAge(session, "12")).text();
    expect(html).toContain(UNDER_AGE_LINES("en").ask);
    expect(html).toContain('name="confirm" value="under-age"');
    // Nothing written: the age was refused, not stored.
    const userId = (await store.userIdForToken(session.split("=")[1]!))!;
    expect((await store.getProfile(userId))!.birth_year).toBeNull();
  });

  it("DELETES the account when the age is confirmed, because the words promise it", async () => {
    const session = await signIn();
    await toAge(session, "12");
    const userId = (await store.userIdForToken(session.split("=")[1]!))!;
    const res = await post("/start/q", { prompt: "birth_year", confirm: "under-age" }, session);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(UNDER_AGE_CARD("en").title);
    expect(html).toContain(escape(UNDER_AGE_LINES("en").stopped[0]!));
    // "I'm deleting everything you told me" (#65) — so by the time the page renders, there is none.
    expect(await store.getProfile(userId)).toBeNull();
    expect(await store.userIdForToken(session.split("=")[1]!)).toBeNull();
    expect(res.headers.getSetCookie().some((c) => c.startsWith("eait_web=;"))).toBe(true);
  });
});

describe("a target that runs the wrong way", () => {
  const toTarget = async (session: string) => {
    for (const [prompt, answer] of [
      ["goal", "lose"], ["sex", "female"], ["birth_year", "34"],
      ["height_cm", "170"], ["weight_kg", "80"], ["activity", "few"],
    ] as const) {
      await post("/start/q", { prompt, answer }, session);
    }
  };

  it("is refused with the offer to switch the goal, and writes nothing", async () => {
    const session = await signIn();
    await toTarget(session);
    // Losing, to a number above the current weight. `explainTargets` would take it and produce a
    // plan that cannot arrive, with nothing on any screen to say so.
    const res = await post("/start/q", { prompt: "target_weight_kg", answer: "90" }, session);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("not a loss from here");
    expect(html).toContain('name="switch" value="gain"');
    const userId = (await store.userIdForToken(session.split("=")[1]!))!;
    expect((await store.getProfile(userId))!.target_weight_kg).toBeNull();
  });

  it("flips the goal and asks again in the words the app uses", async () => {
    const session = await signIn();
    await toTarget(session);
    await post("/start/q", { prompt: "target_weight_kg", answer: "90" }, session);
    const switched = await post("/start/q", { prompt: "target_weight_kg", switch: "gain" }, session);
    expect(switched.status).toBe(303);
    expect(switched.headers.get("location")).toBe("/start/q?switched=1");
    const userId = (await store.userIdForToken(session.split("=")[1]!))!;
    expect((await store.getProfile(userId))!.goal).toBe("gain");
    const again = await (await get("/start/q?switched=1", session)).text();
    expect(again).toContain("Switched — gaining it is");
    // And the number that was refused a moment ago is now the right direction.
    await post("/start/q", { prompt: "target_weight_kg", answer: "90" }, session);
    expect((await store.getProfile(userId))!.target_weight_kg).toBe(90);
  });

  // ieat-app#3035: the goal edited AFTER the target. The goal is the intent, so it wins and takes
  // the target it contradicts with it, and the walk asks the target again; before, a gain plan
  // shipped with the loss's 72 kg as its goal weight.
  it("a goal changed after the target clears a target the new goal contradicts, and asks again", async () => {
    const session = await signIn();
    await toTarget(session);
    await post("/start/q", { prompt: "target_weight_kg", answer: "72" }, session);
    const userId = (await store.userIdForToken(session.split("=")[1]!))!;
    expect((await store.getProfile(userId))!.target_weight_kg).toBe(72);
    await post("/start/q", { prompt: "goal", answer: "gain" }, session);
    const after = (await store.getProfile(userId))!;
    expect(after.goal).toBe("gain");
    expect(after.target_weight_kg).toBeNull();
    const next = await (await get("/start/q", session)).text();
    expect(next).toContain('name="prompt" value="target_weight_kg"');
  });

  // The same bug by the refusal's switch: a target already stored, edited to the wrong side, and the
  // goal switched from the refusal. The switch wrote the goal alone, so the old 72 stayed under gain.
  it("the refusal's switch, on an edited target, clears the old target and asks again", async () => {
    const session = await signIn();
    await toTarget(session);
    await post("/start/q", { prompt: "target_weight_kg", answer: "72" }, session);
    await post("/start/q?edit=target_weight_kg", { prompt: "target_weight_kg", answer: "90" }, session);
    const userId = (await store.userIdForToken(session.split("=")[1]!))!;
    expect((await store.getProfile(userId))!.target_weight_kg).toBe(72);
    await post("/start/q?edit=target_weight_kg", { prompt: "target_weight_kg", switch: "gain" }, session);
    const after = (await store.getProfile(userId))!;
    expect(after.goal).toBe("gain");
    expect(after.target_weight_kg).toBeNull();
    const next = await (await get("/start/q?switched=1", session)).text();
    expect(next).toContain('name="prompt" value="target_weight_kg"');
  });

  it("a goal changed after the target keeps a target the new goal still accepts", async () => {
    const session = await signIn();
    await toTarget(session);
    await post("/start/q", { prompt: "target_weight_kg", answer: "72" }, session);
    await post("/start/q", { prompt: "goal", answer: "lose" }, session);
    const userId = (await store.userIdForToken(session.split("=")[1]!))!;
    expect((await store.getProfile(userId))!.target_weight_kg).toBe(72);
  });
});

// ── The v5 walk (#42): reactions, the stepper, the moments, the soft offer ────────────────────
//
// Every answer gets Calodex's one line back, spoken above the next question; the four support beats
// are whole screens of their own; the target weight is a stepper that starts at the shared
// suggestion. None of it is JavaScript — the stepper's buttons are plain form submits, the
// moments are GET pages a POST redirects to.

/** Walk a session to the question named, one real POST at a time, and return its HTML. */
const walkTo = async (session: string, stopAt: string, over: Record<string, string | string[]> = {}): Promise<string> => {
  let next = "/start/q";
  for (let i = 0; i < 20; i++) {
    const page = await get(next, session);
    if (page.status === 303) throw new Error(`walk ended before ${stopAt}`);
    const html = await page.text();
    const m = html.match(/name="prompt" value="([a-z_]+)"/);
    if (m === null) {
      // An interstitial (`?show=baseline` / `?show=prelim`): its Continue is a link, not a form.
      const href = html.match(/<a[^>]*class="cta[^"]*"[^>]*href="([^"]+)"/)?.[1]
        ?? html.match(/<a[^>]*href="([^"]+)"[^>]*class="cta[^"]*"/)?.[1];
      if (href === undefined) throw new Error("a page with neither a prompt nor a continue");
      next = href.replace(/&amp;/g, "&");
      continue;
    }
    const id = m[1]!;
    if (id === stopAt) return html;
    const action = html.match(/action="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&") ?? "/start/q";
    const res = await post(action, { prompt: id, answer: { ...ANSWERS, ...over }[id]! }, session);
    next = res.headers.get("location") ?? "/start/q";
    if (res.status !== 303) throw new Error(`${id} refused: ${res.status}`);
  }
  throw new Error(`never reached ${stopAt}`);
};

describe("the v2 questions that write the new fields", () => {
  it("stores the barrier picks in list order, whatever order they were tapped", async () => {
    const session = await signIn();
    await walkTo(session, "barriers");
    const html = await (await get("/start/q", session)).text();
    expect(html).toContain('name="prompt" value="barriers"');
    // Board 11b: the question heads the page, "Pick all that fit" sits under it (#2513).
    expect(html).toContain(`<h1 class="q">What stopped you?</h1><p class="qsub">Pick all that fit</p>`);
    // The chips are the new vocabulary's, labelled from the content — none of the retired one.
    expect(html).toContain('value="too_long"');
    expect(html).not.toContain('value="binge"');
    const res = await post("/start/q", { prompt: "barriers", answer: ["forgot", "too_long"] }, session);
    expect(res.status).toBe(303);
    expect((await store.getProfile(await webUser(session)))!.barriers).toEqual(["too_long", "forgot"]);
  });

  it("sends the diet pick AS diet and lets the server write the tag", async () => {
    const session = await signIn();
    await walkTo(session, "diet");
    const res = await post("/start/q", { prompt: "diet", answer: "pescatarian" }, session);
    expect(res.status).toBe(303);
    expect((await store.getProfile(await webUser(session)))!.restrictions).toEqual(["pescatarian"]);
  });

  it("carries EVERY asked marker forward — a mid-walk write keeps the marks it was passed", async () => {
    const session = await signIn();
    // Posting the diet while `?asked=diet` still marks it: a `set` where the list needs an
    // `append` drops it, and the diet question comes back asking again.
    await walkTo(session, "diet");
    const res = await post("/start/q?asked=diet", { prompt: "diet", answer: ["pescatarian"] }, session);
    const loc = res.headers.get("location") ?? "";
    expect(loc).toContain("asked=diet");
    // `medical` is the last question, so its write completes the walk; the example meal follows it
    // (#4021) and keeps every mark.
    await walkTo(session, "medical");
    const done = await post("/start/q?asked=diet", { prompt: "medical", answer: ["none"] }, session);
    expect(done.headers.get("location")).toBe("/start/q?show=example&asked=diet&asked=medical");
  });

  it("writes medical [] for 'none', and keeps a picked diet", async () => {
    const session = await signIn();
    await walkTo(session, "medical");
    const res = await post("/start/q", { prompt: "medical", answer: ["none"] }, session);
    expect(res.status).toBe(303);
    // The diet tag survives the medical write — the two views share one column without touching
    // each other's subset.
    expect((await store.getProfile(await webUser(session)))!.restrictions).toEqual(["mediterranean"]);
  });

  it("a diet submitted with every box unticked is Balanced, not a missing answer", async () => {
    const session = await signIn("diet-none-ticked");
    await walkTo(session, "diet");
    const res = await post("/start/q", { prompt: "diet", answer: [] }, session);
    expect(res.status).toBe(303);
    expect(res.headers.get("location") ?? "").not.toContain("error");
    expect((await store.getProfile(await webUser(session)))!.restrictions).toEqual([]);
  });

  it("posts several diets, localized medical choices, and the own-condition row", async () => {
    const session = await signIn("diet-medical-set");
    await walkTo(session, "diet");
    // A browser without script keeps the pre-ticked Balanced beside the diets it adds.
    const diet = await post("/start/q", { prompt: "diet", answer: ["balanced", "pescatarian", "vegetarian"] }, session);
    expect(diet.status).toBe(303);
    await walkTo(session, "medical");
    const page = await get("/start/q", session);
    const html = await page.text();
    expect(html).toContain('name="medical_limitations"');
    expect(html).toMatch(/name="medical_limitations"[^>]*placeholder="Your own condition"/);
    const medical = await post("/start/q", { prompt: "medical", answer: ["med_bp", "med_joints"], medical_limitations: "Lactose intolerance" }, session);
    expect(medical.status).toBe(303);
    const p = (await store.getProfile(await webUser(session)))!;
    expect(p.restrictions).toEqual(["pescatarian", "vegetarian", "med_bp", "med_joints"]);
    expect(p.medical_limitations).toBe("Lactose intolerance");
  });

  it("finishes onboarding on the LAST question's patch — medical — and the plan's gate holds", async () => {
    const session = await signIn();
    await answerAll(session, ANSWERS);
    // Medical is the walk's last field prompt, so the profile is onboarded already — and the plan's
    // gate agrees, which is `full.onboarded` on the same `onboarded_at`.
    expect((await store.getProfile(await webUser(session)))!.onboarded_at).not.toBeNull();
    expect((await get("/start/q", session)).headers.get("location")).toBe("/start/plan");
  });
});

describe("the option grids", () => {
  it("stacks the activity tile: count, label, as board 08 at web widths", async () => {
    const page = await walkTo(await signIn(), "activity");
    expect(page).toMatch(/\.ob \.opts\.c4 \.opt \{[^}]*flex-direction: column;[^}]*padding: 18px;/);
    expect(page).toMatch(/\.ob \.opts\.c4 \.opt \.n \{[^}]*font-size: 17px;[^}]*font-weight: 700;/);
    expect(page).toMatch(/\.ob \.opts\.c4 \.opt \.ol \{[^}]*font-size: 13px;[^}]*font-weight: 400;/);
    // iOS's own row draws no ring on a single choice — the tint alone is the pick (#2565).
    expect(page).not.toContain(`<span class="box" aria-hidden="true"></span>`);
  });

  it("spaces options 16 apart and marks the multi lists with the iOS square box", async () => {
    const barriers = await walkTo(await signIn(), "barriers");
    expect(barriers).toContain(".ob .opts { display: flex; flex-direction: column; gap: 16px; }");
    // The barrier list, under its sub-line, sits 10 apart — the app's optsUnderSub.
    expect(barriers).toContain(".ob .opts.tight { gap: 10px; }");
    expect(barriers).toMatch(/\.ob \.opt \.box \{[^}]*width: 26px;[^}]*border-radius: 8px;/);
    for (const id of ["barriers", "situations", "medical"]) {
      expect(await walkTo(await signIn(`u-${id}`), id), id).toContain(`<span class="box" aria-hidden="true"></span>`);
    }
    // Diet is now a multi-select and uses the same checkbox as medical.
    expect(await walkTo(await signIn("u-diet"), "diet")).toContain(`<span class="box" aria-hidden="true"></span>`);
  });

  it("draws the boards' columns: four tiles for activity, two for the lists", async () => {
    expect(await walkTo(await signIn(), "activity")).toContain(`<div class="opts c4">`);
    expect(await walkTo(await signIn(), "barriers")).toContain(`<div class="opts c2 tight">`);
    for (const id of ["situations"]) {
      expect(await walkTo(await signIn(), id), id).toContain(`<div class="opts c2">`);
    }
    expect(await walkTo(await signIn(), "diet")).toContain(`<div class="opts diet">`);
    expect(await walkTo(await signIn(), "medical")).toContain(`<div class="opts medical">`);
  });
});

describe("the question heading's type", () => {
  // `.q` also names the page's column (`.wmain.q`), so the heading's 34px bold tight type reached
  // every line under it and the small lines read tighter than the boards.
  it("stays on the heading", async () => {
    const page = await walkTo(await signIn(), "activity");
    expect(page).toContain(".ob h1.q { font-size: 32px;");
    // What `.q` used to hand down by accident, the board asks of each by name — and the wheel's
    // centred row is iOS's regular-weight inset pill, not the old bold band.
    expect(page).toMatch(/\.ob \.wheel \.wr \{[^}]*font-weight: 600;/);
    expect(page).toMatch(/\.ob \.wheel \.wr\.on \{[^}]*font-weight: 400;/);
    expect(page).toMatch(/\.ob \.live \{[^}]*line-height: 1\.45;/);
    expect(page).toMatch(/\.ob \.seg \{[^}]*line-height: 1\.45;/);
    expect(page).not.toMatch(/\.ob \.q \{/);
  });
});

describe("the country grid", () => {
  it("lays the rows out in the board's three columns", async () => {
    const page = await walkTo(await signIn(), "activity");
    expect(page).toContain(".ob .cty .opts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); }");
  });
});

describe("the preliminary plan card", () => {
  it("colours a surplus as the accent and drops the burn row with no burn to show (#2512)", async () => {
    const session = await signIn();
    await answerAll(session, ANSWERS);
    const p = (await store.getProfile(await webUser(session)))!;
    const surplus = prelimCards({ ...p, goal: "gain", target_weight_kg: p.weight_kg! + 6 }, DEFAULT_ONBOARDING_CONTENT, "en");
    expect(surplus).toContain(`class="plg up"`);
    expect(surplus).toMatch(/You burn.*You eat/s);
    const flat = prelimCards({ ...p, height_cm: null }, DEFAULT_ONBOARDING_CONTENT, "en");
    expect(flat).not.toContain("You burn");
    expect(flat).not.toContain(`class="plg`);
    expect(flat.match(/class="card plc"/g)?.length).toBe(1);
  });
});

describe("the echoes under the numbers (#2514)", () => {
  it("names the resting burn on the activity question; the target and pace screens print no kcal (#3192)", async () => {
    const session = await signIn();
    const activity = await walkTo(session, "activity");
    expect(activity).toMatch(/<p class="qecho">At rest: \d+kcal a day<\/p>/);
    expect(activity).toContain(".ob .qecho { margin: -10px 0 0; font-size: 15px; color: var(--muted); }");
    const target = await walkTo(session, "target_weight_kg");
    // ieat-app#3192: the target question carries no burn line, and the pace question names the goal.
    expect(target).not.toContain(`class="qsub"`);
    expect(target).not.toMatch(/days burn/i);
    // Board 09 (calodex_app#4021): the delta carries no "Goal: lose N by <month>" line.
    expect(target).not.toContain("data-goals");
    expect(target).not.toMatch(/Goal: lose/);
    const pace = await walkTo(session, "pace");
    expect(pace).not.toMatch(/kcal a day/);
  });
});

describe("the pace question names the goal (#3192)", () => {
  for (const [goal, text] of [["lose", "How fast you want to lose weight"], ["gain", "How fast you want to gain weight"]] as const) {
    it(`${goal}: ${text}`, async () => {
      const session = await signIn();
      const pace = await walkTo(session, "pace", goal === "gain" ? { goal, target_weight_kg: "90" } : { goal });
      expect(pace).toContain(text);
    });
  }

  it("keeps the cap pill numberless and the computed rate in the no-script rows", async () => {
    const session = await signIn();
    const html = await walkTo(session, "pace");
    const profile = (await store.getProfile(await webUser(session)))!;
    expect(explainTargets({ ...profile, pace: "steady" }).basis.shareCapApplied).toBe(true);
    const capped = pacePreview(profile, "steady", new Date(), "en", DEFAULT_ONBOARDING_CONTENT)!;
    expect(capped.marker).toBe("cap");
    expect(capped.markerText).toBe("capped for you");
    expect(html).toContain(`<span class="note">${capped.markerText}</span>`);
    const steadyRow = html.match(/<label class="opt"><input type="radio" name="answer" value="steady"[\s\S]*?<\/label>/)?.[0] ?? "";
    expect(steadyRow).toContain(capped.markerText!);
    const compactRate = weightDisplay(capped.ratePerWeek!, profile.units, "en");
    expect(capped.markerText).not.toContain(compactRate);
    const rateLine = paceRateLine(capped.ratePerWeek!, profile.units, "en")!;
    const figure = rateLine.match(/^[\d.,]+/)?.[0] ?? "";
    const unit = rateLine.slice(figure.length).trimStart();
    expect(html).toContain(`<span class="bv">${figure}</span><small>${unit}</small>`);
    expect(steadyRow.split(rateLine).length - 1).toBe(1);
    const detail = html.match(/<details class="cap">[\s\S]*?<\/details>/)?.[0] ?? "";
    expect(detail).toContain("That pace is above the daily-change limit");
    expect(detail).not.toContain(figure);
    expect(detail).not.toMatch(/safe|That's about/i);
    expect(html).not.toContain("capped at the safe limit");
  });

  it("keeps the row's rate when the floor marker, which carries none, is the one shown", async () => {
    const session = await signIn();
    const small = { height_cm: "145", weight_kg: "45", target_weight_kg: "44" };
    const html = await walkTo(session, "pace", small);
    const profile = (await store.getProfile(await webUser(session)))!;
    const floored = pacePreview(profile, "push", new Date(), "en", DEFAULT_ONBOARDING_CONTENT)!;
    expect(floored.marker).toBe("floor");
    const pushRow = html.match(/<label class="opt"><input type="radio" name="answer" value="push"[\s\S]*?<\/label>/)?.[0] ?? "";
    const shownRate = paceRateLine(floored.ratePerWeek!, profile.units, "en")!;
    expect(pushRow.split(shownRate).length - 1).toBe(1);
    expect(pushRow).toContain(floored.markerText!);
  });
});

describe("the unit toggle", () => {
  // shell.ts gives every button a bottom margin; the toggle's options sit centred in their track.
  it("takes the global button margin back", async () => {
    const session = await signIn();
    const html = await walkTo(session, "target_weight_kg");
    expect(html).toContain(`class="seg"`);
    expect(html).toMatch(/\.ob \.seg button \{[^}]*margin: 0;/);
  });
});

describe("the streak goal is not the web walk's (#3906)", () => {
  /** A finished walk, standing on the plan. */
  const planned = async () => {
    const session = await signIn();
    await answerAll(session, ANSWERS);
    return session;
  };

  it("the plan leads straight to the offer, as the app's summary leads to its paywall", async () => {
    const html = await (await get("/start/plan", await planned())).text();
    expect(html).toContain(`href="/start/offer"`);
    expect(html).not.toContain("/start/streak");
  });

  it("a completed walk goes plan → offer → country, and never through a streak question", async () => {
    const session = await planned();
    const html = await (await get("/start/plan", session)).text();
    let at = html.match(/href="(\/start\/offer)"/)?.[1];
    const visited: string[] = [];
    for (let hop = 0; at && hop < 5; hop++) {
      visited.push(at);
      const res = await get(at, session);
      at = res.status === 303 ? (res.headers.get("location") ?? undefined) : undefined;
    }
    // Nothing is sold in this suite, so the offer passes the session on, as its × would.
    expect(visited).toEqual(["/start/offer", "/start/country"]);
  });

  it("a session that left after the plan resumes at the country, never at a streak question", async () => {
    const session = await planned();
    expect((await get("/start", session)).headers.get("location")).toBe("/start/country");
  });

  it("an old /start/streak link renders nothing and writes nothing: it goes where the walk is", async () => {
    const session = await planned();
    const user = await webUser(session);
    const res = await get("/start/streak", session);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/start/country");
    const posted = await post("/start/streak", { answer: "30" }, session);
    expect(posted.headers.get("location")).toBe("/start/country");
    expect((await store.getProfile(user))!.streak_goal_days).toBeNull();
  });

  it("an old link before the walk ends resumes the walk", async () => {
    const session = await signIn();
    await post("/start/q", { prompt: "goal", answer: "lose" }, session);
    expect((await get("/start/streak", session)).headers.get("location")).toBe("/start/q");
  });
});

describe("the target-weight ruler", () => {
  it("never stops below the server's floor, at any height (#2524)", () => {
    for (let cm = 120; cm <= 230; cm++) {
      const floor = minHealthyWeightKg(cm)!;
      expect(weightToKg("imperial", targetFloor(floor, "imperial")), `${cm}cm`).toBeGreaterThanOrEqual(floor);
      expect(targetFloor(floor, "metric"), `${cm}cm`).toBe(floor);
    }
  });

  it("stops on whole pounds and half kilos, so a stored weight reads back as picked (#2517)", async () => {
    const session = await signIn();
    const metric = await walkTo(session, "target_weight_kg");
    expect(metric).toContain(`data-step="0.5"`);
    const action = metric.match(/action="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&") ?? "/start/q";
    await post(action, { prompt: "target_weight_kg", setunits: "imperial" }, session);
    const imperial = await (await get("/start/q", session)).text();
    expect(imperial).toContain(`data-step="1"`);
    expect(imperial).not.toContain(`data-step="0.5"`);
  });

  /** 80kg at 170cm → the suggested target is 73.5, the healthy floor about 53.5. */
  it("opens on the shared suggestion under the board's own ask, stopping at the floor", async () => {
    const session = await signIn();
    const html = await walkTo(session, "target_weight_kg");
    // The headline is the board's ask (#473) — the suggestion is the ruler's needle, not the
    // question spoken.
    expect(html).toContain("What weight are you aiming for?");
    // The control is the ruler: the suggestion is its needle, carried as data-val AND as the
    // plain input's value — the same number with or without the script.
    expect(html).toContain('data-ctl="ruler"');
    expect(html).toContain('data-val="73.5"');
    expect(html).toMatch(/type="number"[^>]*name="answer"[^>]*value="73\.5"/);
    // The ruler stops at the floor rather than drawing a refused zone under it (ieat-app#2050),
    // and the "now" marker stays.
    expect(html).toContain('data-min="54"');
    expect(html).not.toContain("lowest we set");
    expect(html).toContain('data-now="80"');
    // The live delta says how far the needle sits from now, in the copy's own words — a
    // placeholder left unfilled would print "{weight}" raw inside the live line.
    expect(html).toMatch(/<div class="live[^>]*>[^<]*6\.5 kg<\//);
    expect(html).not.toMatch(/<div class="live[^>]*>[^<]*\{weight\}/);
  });

  it("writes the typed answer straight through — there is no preview state", async () => {
    const session = await signIn();
    await walkTo(session, "target_weight_kg");
    const userId = await webUser(session);
    const res = await post("/start/q", { prompt: "target_weight_kg", answer: "70" }, session);
    expect(res.status).toBe(303);
    expect((await store.getProfile(userId))!.target_weight_kg).toBe(70);
  });

  it("refuses below the floor, drawn or typed — the bound is the server's", async () => {
    // 170cm tall at 56kg: the healthy floor is ~53.5, so the suggestion IS the floor.
    const session = await signIn();
    await post("/start/q", { prompt: "goal", answer: "lose" }, session);
    await post("/start/q", { prompt: "sex", answer: "female" }, session);
    await post("/start/q", { prompt: "birth_year", answer: "35" }, session);
    await post("/start/q", { prompt: "height_cm", answer: "170" }, session);
    await post("/start/q", { prompt: "weight_kg", answer: "56" }, session);
    await post("/start/q", { prompt: "activity", answer: "few" }, session);
    const html = await (await get("/start/q", session)).text();
    expect(html).toContain('name="prompt" value="target_weight_kg"');
    expect(html).toContain('value="54"');
    // A crafted POST does no better: the refusal is `checkNumber`'s, not the markup's.
    const res = await post("/start/q", { prompt: "target_weight_kg", answer: "50" }, session);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("The lowest target we can plan for at your height is 54kg");
  });

  it("still draws the ruler when there is nothing to suggest", async () => {
    // At the floor already (54kg at 170cm) a lose target has no suggestion — today's behaviour.
    const session = await signIn();
    await post("/start/q", { prompt: "goal", answer: "lose" }, session);
    await post("/start/q", { prompt: "sex", answer: "female" }, session);
    await post("/start/q", { prompt: "birth_year", answer: "35" }, session);
    await post("/start/q", { prompt: "height_cm", answer: "170" }, session);
    await post("/start/q", { prompt: "weight_kg", answer: "54" }, session);
    await post("/start/q", { prompt: "activity", answer: "few" }, session);
    const html = await (await get("/start/q", session)).text();
    expect(html).toContain('name="prompt" value="target_weight_kg"');
    expect(html).toContain('data-ctl="ruler"');
    expect(html).toContain('type="number"');
  });
});

describe("the soft offer after the plan", () => {
  const toPlan = async (webApp = false): Promise<string> => {
    router(
      { ...CONFIG, webPaywall: PAYWALL },
      undefined, undefined, webApp,
    );
    const session = await signIn();
    await answerAll(session, ANSWERS);
    return session;
  };

  it("draws A on Cal AI's plans: trial title, billed price on the row (3.1.2(c)), no invented price", async () => {
    const session = await toPlan();
    const html = await (await get("/start/offer", session)).text();
    expect(html).toContain("Try it for free");
    expect(html).toContain('class="plan2"');
    expect(html).toContain('<small class="billed">€39.99 billed yearly</small>');
    expect(html).toContain("€3.33/month");
    expect(html).not.toContain("$");
  });

  // The Cal AI flow (ieat-app#3464): A → × → B → × → C → × → the anonymous tail, every step a server-rendered page.
  describe("the A → × → B → × → C flow", () => {
    const FULL = { ...PAYWALL, monthlyCheckoutUrl: "https://pay.rev.cat/m/{userId}", monthlyPrice: 4.99,
      exitOfferCheckoutUrl: "https://pay.rev.cat/u/{userId}", exitOfferPrice: 23.99 };
    const walk = async (webPaywall = FULL, armed = true) => {
      router({ ...CONFIG, webPaywall }, undefined, undefined, true);
      if (armed) await store.setSwitch("paywall.exit-offer.web", true, crypto.randomUUID());
      const session = await answerAll(undefined, ANSWERS);
      return { session, userId: await webUser(session) };
    };
    /** Simple like Cal AI: no top bar, and the billed figure once. */
    const expectSimple = (html: string, billed: string): void => {
      expect(html).not.toContain('class="wbar"');
      expect(html.split(billed).length - 1).toBe(1);
    };
    const closeOf = (html: string): string => /<a class="x" href="([^"]+)"/.exec(html)![1]!.replaceAll("&amp;", "&");
    // The offer rows are written without the page waiting: read them once two reads agree. The
    // walk's own complete row exists before any of these tests reaches the offer.
    const settledRows = async (userId: string) => {
      const read = async () => (await store.adminOnboardingFlow({ userId, range: { from: null, to: null } })).rows[0]?.events ?? [];
      let last = await read();
      for (let i = 0; i < 200; i++) {
        await Bun.sleep(10);
        const next = await read();
        if (next.length === last.length && next.some((e) => e.action === "complete")) return next;
        last = next;
      }
      return last;
    };
    const withChain = (session: string, res: Response): string => `${session}; ${cookieFrom(res, "eait_offer_chain")}`;

    // ieat-app#3606, board pay-cal-a-newyear: while the promotion is live and priced, A is the same
    // screen with values swapped — the no-trial title, the promotion band, the regular yearly price
    // struck before the promotion's, its per-month, its footer — and yearly checks out at plan=newyear.
    const NY = { from: new Date(Date.now() - 3_600_000).toISOString(), until: new Date(Date.now() + 3_600_000).toISOString(),
      percent: 40, trialDays: 0, iosCode: "", iosOffer: "", iosLegacyCode: "", iosLegacyExcludedCountries: [], webCheckoutUrl: "https://pay.rev.cat/ny/{userId}", webPrice: 23.99, skipTrialStep: true };
    const promoA = async (promoNewYear: typeof NY | null, armed = true): Promise<string> => {
      router({ ...CONFIG, webPaywall: FULL, promoNewYear }, undefined, undefined, true);
      if (armed) await store.setSwitch("paywall.promo.newyear", true, crypto.randomUUID());
      const session = await answerAll(undefined, ANSWERS);
      return (await get("/start/offer", session)).text();
    };

    it("A during the New Year promotion: its band, the struck yearly price, its price and footer, plan=newyear", async () => {
      const a = await promoA(NY);
      expect(a).toContain('<h1 class="t-y">Unlock');
      expect(a).not.toContain("-day free trial");
      expect(a).toContain('<div class="band">New Year −40%</div>');
      expect(a).not.toContain("save 33%");
      expect(a).toContain('<small class="billed"><s>€39.99</s> <b>€23.99</b> billed yearly</small>');
      expect(a).toContain("€2.00/month");
      expect(a).toContain('<input type="radio" name="plan" value="newyear" checked>');
      expect(a).toContain('<p class="note t-y">€23.99 first year, then €39.99/year. Cancel any time.</p>');
      // Monthly is unchanged: its row, and its own renewal line once it is picked.
      expect(a).toContain('value="monthly"');
      expect(a).toContain('<p class="note t-m">Renews automatically. Cancel any time.</p>');
    });

    // PaywallPromo.skipTrialStep (ieat-app#3606): while the promotion is drawn, × on A closes — no B,
    // and C is already suppressed — unless the operator kept the step.
    it("× on the promotion's A closes when skipTrialStep, and walks to B when it is off", async () => {
      const closeOf = (html: string): string => /<a class="x" href="([^"]+)"/.exec(html)![1]!.replaceAll("&amp;", "&");
      expect(closeOf(await promoA(NY))).toBe("/start/country");
      expect(closeOf(await promoA({ ...NY, skipTrialStep: false }))).toBe("/start/offer?step=try");
      // Not drawn (no web price): today's A, today's B.
      expect(closeOf(await promoA({ ...NY, webPrice: 0 }))).toBe("/start/offer?step=try");
    });

    it("A is today's screen when the promotion is not live, or the web cannot price it", async () => {
      for (const a of [await promoA(NY, false), await promoA({ ...NY, webPrice: 0 })]) {
        expect(a).not.toContain("New Year");
        expect(a).not.toContain("<s>");
        expect(a).toContain('value="yearly" checked');
        expect(a).toContain(`<small class="billed">€39.99 billed yearly</small><small class="save">save 33%</small>`);
      }
    });

    it("writes the paywall chain into the server funnel as the steps are rendered", async () => {
      const { session, userId } = await walk();
      const a = await get("/start/offer", session);
      const b = await get("/start/offer?step=try", withChain(session, a));
      await get("/start/offer?step=offer", withChain(session, b));
      const events = await settledRows(userId);
      const views = events.filter((e) => e.action === "view").map((e) => e.place);
      expect(views).toEqual(expect.arrayContaining(["paywall", "paywall_try", "paywall_offer"]));
      for (const place of ["paywall", "paywall_try", "paywall_offer"] as const) {
        const rows = events.filter((e) => e.place === place);
        expect(rows).toMatchObject([{ action: "view" }]);
        expect(rows.map((e) => e.context.surface)).toEqual(["web"]);
      }
    });

    it("counts a refresh or a back/forward render once per run and step", async () => {
      const { session, userId } = await walk();
      const first = await get("/start/offer", session);
      const a = withChain(session, first);
      await get("/start/offer", a);
      await get("/start/offer", a);
      const second = await get("/start/offer?step=try", a);
      const b = withChain(session, second);
      await get("/start/offer?step=try", b);
      const third = await get("/start/offer?step=offer", b);
      const c = withChain(session, third);
      await get("/start/offer?step=offer", c);
      const events = await settledRows(userId);
      for (const place of ["paywall", "paywall_try", "paywall_offer"] as const) {
        expect(events.filter((e) => e.place === place && e.action === "view"), place).toHaveLength(1);
      }
    });

    it("renders a deep-linked offer step but writes no exposure for it", async () => {
      const { session, userId } = await walk();
      for (const path of ["/start/offer?step=try", "/start/offer?step=offer"]) {
        expect((await get(path, session)).status).toBe(200);
      }
      const events = await settledRows(userId);
      expect(events.filter((e) => e.place === "paywall_try" || e.place === "paywall_offer")).toEqual([]);
    });

    it("writes no paywall exposure once the account is entitled", async () => {
      const { session, userId } = await walk();
      await store.putEntitlement(userId, {
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        productId: "yearly", eventAt: new Date().toISOString(), trial: false,
      });
      expect((await get("/start/offer", session)).status).toBe(200);
      const events = await settledRows(userId);
      expect(events.filter((e) => e.place === "paywall" || e.place === "paywall_try" || e.place === "paywall_offer")).toEqual([]);
    });

    it("does not carry chain evidence from one account to the next on the same browser", async () => {
      const first = await walk();
      const a = await get("/start/offer", first.session);
      const b = await get("/start/offer?step=try", withChain(first.session, a));
      const second = await walk();
      expect((await get("/start/offer?step=try", `${second.session}; ${cookieFrom(b, "eait_offer_chain")}`)).status).toBe(200);
      const events = await settledRows(second.userId);
      expect(events.filter((e) => e.place === "paywall_try")).toEqual([]);
    });

    it("reads a malformed chain cookie as no chain evidence", async () => {
      const { session, userId } = await walk();
      expect((await get("/start/offer?step=try", `${session}; eait_offer_chain=NaN`)).status).toBe(200);
      const events = await settledRows(userId);
      expect(events.filter((e) => e.place === "paywall_try")).toEqual([]);
    });

    it("writes no paywall exposure once the onboarding tail is past", async () => {
      const { session, userId } = await walk();
      await store.patchProfile(userId, { country: "other" });
      expect((await get("/start/offer", session)).status).toBe(200);
      const events = await settledRows(userId);
      expect(events.filter((e) => e.place === "paywall" || e.place === "paywall_try" || e.place === "paywall_offer")).toEqual([]);
    });

    it("writes no paywall exposure once the first meal is logged", async () => {
      const { session, userId } = await walk();
      const logged = await logNumbersMeal(deps, userId, { name: "an apple", kcal: 95, protein_g: 0, fat_g: 0, carbs_g: 25 });
      expect(logged.kind).toBe("logged");
      expect((await get("/start/offer", session)).status).toBe(200);
      const events = await settledRows(userId);
      expect(events.filter((e) => e.place === "paywall" || e.place === "paywall_try" || e.place === "paywall_offer")).toEqual([]);
    });

    it("counts a trial-code landing on B as the first step of its chain", async () => {
      const { session, userId } = await walk();
      await store.putPromoCode({ code: "VAS3K", kind: "trial", days: 90, checkoutUrl: "https://pay.rev.cat/trial/{userId}",
        discountCode: null, percent: null, expiresAt: null, maxRedemptions: null });
      await store.redeemPromoCampaign(userId, "VAS3K", Date.now());
      expect((await get("/start/offer?code=VAS3K", session)).status).toBe(200);
      const events = await settledRows(userId);
      expect(events.filter((e) => e.place === "paywall_try" && e.action === "view")).toHaveLength(1);
      expect(events.filter((e) => e.place === "paywall" && e.action === "view")).toEqual([]);
    });

    it("counts the discount code's A → × → C chain when the trial step is skipped", async () => {
      const { session, userId } = await walk();
      await store.putPromoCode({ code: "TEN", kind: "discount", discountCode: "RC_TEN", percent: 10,
        days: null, checkoutUrl: null, expiresAt: null, maxRedemptions: null });
      const a = await get("/start/offer?code=TEN", session);
      expect((await get("/start/offer?step=offer&code=TEN", withChain(session, a))).status).toBe(200);
      const events = await settledRows(userId);
      expect(events.filter((e) => e.place === "paywall" && e.action === "view")).toHaveLength(1);
      expect(events.filter((e) => e.place === "paywall_offer" && e.action === "view")).toHaveLength(1);
    });

    it("× on A goes to B, not to the sign-up", async () => {
      const { session } = await walk();
      const a = await (await get("/start/offer", session)).text();
      expect(closeOf(a)).toBe("/start/offer?step=try");
    });

    it("A opens on the same photo the paywall shows, on A only, and the Yearly name carries the save", async () => {
      const { session } = await walk();
      const a = await (await get("/start/offer", session)).text();
      // The hero the in-app `#/pay` and the phone show (ieat-app#3465).
      expect(a).toContain('<img class="heroimg" src="/start/assets/img/frenchtoast.webp"');
      expect(a).toContain(`alt="${welcomePlateAlt(WELCOME_PLATES["french-toast"], "en")}"`);
      expect(a).toContain(`<small class="billed">€39.99 billed yearly</small><small class="save">save 33%</small>`);
      const b = await (await get("/start/offer?step=try", session)).text();
      const c = await (await get("/start/offer?step=offer", session)).text();
      expect(b).not.toContain('<img class="heroimg"');
      expect(c).toContain('<img class="heroimg"'); // C is A with values (ieat-app#3617): A's photo
      // C is A's element count (ieat-app#3617): title, plans, CTA, note — no sub-line.
      expect(c).not.toContain('class="sub"');
      // The price-free renewsPlain under the CTA on A and B, the offer's priced renewal on C —
      // the same lines `#/pay` and the phone carry at the same steps (#3465).
      expect(a).toMatch(/<button class="button primary t-y" type="submit">Continue<\/button>\s*<button class="button primary t-m" type="submit">Subscribe<\/button>\s*<p class="note">Renews automatically\. Cancel any time\.<\/p>/);
      expect(b).toMatch(/<a class="button primary" href="[^"]*">Try for €0\.00<\/a>\s*<p class="note">Renews automatically\. Cancel any time\.<\/p>/);
      // C is A (ieat-app#3617): its one note is the offer's priced renewal while Yearly (the offer) is
      // picked, and A's price-free line while Monthly is — `:has` shows one of the two.
      expect(c).toContain('<p class="note t-y">€23.99 a year. Renews automatically. Cancel any time.</p>');
      expect(c).toContain('<p class="note t-m">Renews automatically. Cancel any time.</p>');
    });

    it("B is the trial timeline: no payment due, the billed amount WITH its date, the zero CTA", async () => {
      const { session, userId } = await walk();
      const b = await (await get("/start/offer?step=try", session)).text();
      expect(b).toContain("We want you to try");
      expect(b).toContain("No payment due now");
      // 3.1.2(c): the billed price and the day billing starts, at the weight of the zero CTA.
      expect(b).toMatch(/<li class="bill"><i class="td"><svg.*?<\/svg><\/i><b>[^<]*<\/b><span>Then [^<]*39\.99[^<]* from [^<]+<\/span><\/li>/);
      // Once per screen: the billed amount appears in the step and nowhere else on the page.
      expectSimple(b, "39.99");
      expect(b).toContain("Try for €0.00");
      expect(b).toContain('href="/start/checkout?plan=yearly"');
      // The id is filled by the checkout route from the session, never carried by the page.
      expect(b).not.toContain(userId);
      expect((await get("/start/checkout?plan=yearly", session)).headers.get("location")).toBe(`https://pay.rev.cat/eait/${userId}`);
      expect(closeOf(b)).toBe("/start/offer?step=offer");
    });

    it("C is A with changed values: the offer on Yearly's row, twelve monthlies struck, Claim; its × is the anonymous tail", async () => {
      // Kirill q90 = A (ieat-app#3617; boards pay-cal-c, pay-cal-c-notrial): no card, no title of its own.
      const { session, userId } = await walk();
      const c = await (await get("/start/offer?step=offer", session)).text();
      for (const gone of ["Your special offer", "less than our monthly rate", 'class="card special"', "€23.99 / year"]) {
        expect(c, gone).not.toContain(gone);
      }
      expect(c).toContain('<input type="radio" name="plan" value="exit" checked>');
      expect(c).toMatch(/<div class="band">\d+% off<\/div>/);
      expect(c).toContain('<small class="billed"><s>€59.88</s> €23.99 billed yearly</small>');
      expect(c).toContain('<div class="nm">Yearly</div>');
      expect(c).toContain('<button class="button primary" type="submit">Claim</button>');
      // The web offer sells no free days: A's unlock title, as on pay-cal-c-notrial.
      expect(c).toContain('<h1 class="t-y">Unlock Calodex to continue</h1>');
      // Monthly stays a choice on C, unchecked: picking it submits the regular monthly.
      expect(c).toContain('<input type="radio" name="plan" value="monthly">');
      expect(c).not.toContain('class="wbar"');
      // The billed figure twice: the offer row's billed line and the offer's renewal note — the one
      // place the figure repeats, like `#/pay` (#3465).
      expect(c.split("23.99").length - 1).toBe(2);
      expect(c).toContain('<form class="offer" action="/start/checkout" method="get">');
      expect(c).not.toContain(userId);
      expect((await get("/start/checkout?plan=exit", session)).headers.get("location")).toBe(`https://pay.rev.cat/u/${userId}`);
      expect(closeOf(c)).toBe("/start/country");
    });

    // S4 (kirmalyshev-org/calodex_app#3695): Redeem code on web. Board you-subscription / pay-cal-a, the web line of
    // DIRECTION § the links: no Restore (a web purchase lands by webhook), `Redeem code` then `Terms · Privacy`.
    describe("redeem code", () => {
      const spec = { days: null, discountCode: null, percent: null, checkoutUrl: null, expiresAt: null, maxRedemptions: null };
      const freeCode = { ...spec, code: "BLOG30", kind: "free" as const, days: 30 };
      const tenOff = { ...spec, code: "TEN", kind: "discount" as const, discountCode: "RC_TEN", percent: 10 };
      const trial = { ...spec, code: "VAS3K", kind: "trial" as const, days: 90, checkoutUrl: "https://pay.rev.cat/trial/{userId}" };

      it("every offer step carries the Redeem code link in its own group before Terms · Privacy, with no Restore", async () => {
        const { session } = await walk();
        for (const step of ["plans", "try", "offer"]) {
          const page = await (await get(`/start/offer?step=${step}`, session)).text();
          expect(page, step).toContain('<span class="g"><a href="/start/redeem">Redeem code</a></span>');
          expect(page, step).not.toContain("Restore");
        }
      });

      it("the redeem page is a field and a submit, and an unsigned-in visitor never reaches it", async () => {
        const { session } = await walk();
        const page = await (await get("/start/redeem", session)).text();
        expect(page).toContain('<form class="offer" action="/start/redeem" method="post">');
        expect(page).toContain('name="code"');
        expect(page).toContain(">Redeem</button>");
        expect((await get("/start/redeem")).status).not.toBe(200);
      });

      it("a free code unlocks the account and sends it on, once", async () => {
        const { session, userId } = await walk();
        await store.putPromoCode(freeCode);
        const done = await post("/start/redeem", { code: " blog30" }, session);
        expect(done.status).toBe(303);
        expect(done.headers.get("location")).not.toContain("/start/redeem");
        expect(await store.bonusUntil(userId)).not.toBeNull();
        const again = await post("/start/redeem", { code: "BLOG30" }, session);
        expect(again.status).toBe(200);
        expect(await again.text()).toContain("You&#39;ve already used a code.");
      });

      // calodex_app#3899: the free days land on the session account, which only this browser's cookie
      // reaches. An account with no sign-in identity is sent to save it before anything else, so the
      // access reaches the iPhone; a signed-in one goes on as before.
      it("a free code on an anonymous account asks it to save the account; a signed-in one goes on", async () => {
        const { session } = await walk();
        await store.putPromoCode(freeCode);
        const anon = await post("/start/redeem", { code: "BLOG30" }, session);
        expect(anon.status).toBe(303);
        expect(anon.headers.get("location")).toBe("/start/signup?after=redeem");
        // Its back arrow goes where the redeem went before, not to the plan, whose Continue would
        // sell the paywall again to an account the code has just unlocked. Not signing in stays a way on.
        const save = await (await get("/start/signup?after=redeem", session)).text();
        expect(save).toContain('<a class="wback" href="/start/country"');
        expect(save).not.toContain('href="/start/plan"');

        const signed = await signIn("redeem-subject", "google", undefined, (await walk()).session);
        await store.putPromoCode({ ...freeCode, code: "BLOG31" });
        const kept = await post("/start/redeem", { code: "BLOG31" }, signed);
        expect(kept.status).toBe(303);
        expect(kept.headers.get("location")).not.toContain("/start/signup");
        expect(kept.headers.get("location")).not.toContain("/start/redeem");
      });

      it("a code that landed on the merge's survivor sends the signed-in person on, not to save", async () => {
        // #1342: the cookie still resolves A — a real merge deletes its token, so the mid-flight
        // window is staged instead: the redeem answers 'gone' for A and mergedInto names B.
        const { session } = await walk();
        const a = await webUser(session);
        const b = (await signedUp("redeem-merge-subject")).userId;
        await store.putPromoCode(freeCode);
        const redeem = store.redeemPromoCampaign.bind(store);
        const mergedInto = store.mergedInto.bind(store);
        store.redeemPromoCampaign = (uid, code, now) => uid === a ? Promise.resolve("gone" as const) : redeem(uid, code, now);
        store.mergedInto = (uid) => uid === a ? Promise.resolve(b) : mergedInto(uid);
        try {
          const done = await post("/start/redeem", { code: "BLOG30" }, session);
          expect(done.status).toBe(303);
          expect(done.headers.get("location")).not.toContain("/start/signup");
          expect(done.headers.get("location")).not.toContain("/start/redeem");
        } finally {
          store.redeemPromoCampaign = redeem;
          store.mergedInto = mergedInto;
        }
        expect(await store.bonusUntil(b)).not.toBeNull(); // the days are the survivor's
      });

      it("an account deleted — not merged — under the redeem answers the dead-session answer", async () => {
        // #1342: 'gone' with mergedInto naming nobody is a delete, not a merge — the same answer a
        // dead cookie gets: back to the gate, eait_web cleared.
        const { session } = await walk();
        const a = await webUser(session);
        await store.putPromoCode(freeCode);
        const redeem = store.redeemPromoCampaign.bind(store);
        const mergedInto = store.mergedInto.bind(store);
        store.redeemPromoCampaign = (uid, code, now) => uid === a ? Promise.resolve("gone" as const) : redeem(uid, code, now);
        store.mergedInto = (uid) => uid === a ? Promise.resolve(null) : mergedInto(uid);
        try {
          const done = await post("/start/redeem", { code: "BLOG30" }, session);
          expect(done.status).toBe(303);
          expect(done.headers.get("location")).toBe("/start");
          expect(done.headers.getSetCookie().some((c) => c.startsWith("eait_web=") && /Max-Age=0/.test(c))).toBe(true);
        } finally {
          store.redeemPromoCampaign = redeem;
          store.mergedInto = mergedInto;
        }
      });

      it("an unknown or an ended code redraws the field with its sentence and grants nothing", async () => {
        const { session, userId } = await walk();
        await store.putPromoCode({ ...freeCode, code: "OLD", expiresAt: "2020-01-01T00:00:00.000Z" });
        expect(await (await post("/start/redeem", { code: "nope" }, session)).text()).toContain("That code isn&#39;t valid.");
        expect(await (await post("/start/redeem", { code: "old" }, session)).text()).toContain("This code has ended.");
        expect(await store.bonusUntil(userId)).toBeNull();
      });

      it("a discount code names its percent on the redeem page, Continue returns to the plans carrying it, and the checkout appends the RevenueCat code", async () => {
        const { session, userId } = await walk();
        await store.putPromoCode(tenOff);
        const done = await post("/start/redeem", { code: "ten" }, session);
        const doneHtml = await done.text();
        expect(done.status).toBe(200);
        expect(doneHtml).toContain("10% off, applied at checkout.");
        expect(doneHtml).toContain('<a class="button primary" href="/start/offer?code=TEN">Continue</a>');
        expect(await store.bonusUntil(userId)).toBeNull();
        const a = await (await get("/start/offer?code=TEN", session)).text();
        // A PROMO ADDS NO TEXT to the screen (DIRECTION § Rulings): the sentence lives on the redeem page only.
        expect(a).not.toContain("applied at checkout");
        expect(a).toContain('<input type="hidden" name="code" value="TEN">');
        // A discount overrides the trial at checkout, so the sheet promises none: the percent in the band, no B.
        expect(a).toContain('<div class="band">10% off</div>');
        expect(a).toContain('<h1 class="t-y">Unlock Calodex to continue</h1>');
        expect(a.slice(a.indexOf("<form class=\"offer\"")).replace(/<style[\s\S]*?<\/style>/g, "")).not.toMatch(/free trial|DAYS FREE|Try for/i);
        expect(closeOf(a)).toBe("/start/offer?step=offer&code=TEN");
        const b = await (await get("/start/offer?step=try&code=TEN", session)).text();
        expect(b).not.toContain("We want you to try");
        expect((await get("/start/checkout?plan=yearly&code=ten", session)).headers.get("location"))
          .toBe(`https://pay.rev.cat/eait/${userId}?discount_code=RC_TEN`);
        expect((await get("/start/checkout?plan=monthly&code=TEN", session)).headers.get("location"))
          .toBe(`https://pay.rev.cat/m/${userId}?discount_code=RC_TEN`);
      });

      it("a trial code redeems onto B with its own days, no bonus, and a checkout link carrying only the code", async () => {
        const { session, userId } = await walk();
        await store.putPromoCode(trial);
        const done = await post("/start/redeem", { code: "vas3k" }, session);
        expect(done.status).toBe(303);
        expect(done.headers.get("location")).toBe("/start/offer?code=VAS3K");
        expect(await store.bonusUntil(userId)).toBeNull();
        expect((await store.promoCode("VAS3K"))!.redeemed).toBe(1);

        const b = await (await get("/start/offer?code=VAS3K", session)).text();
        expect(b).toContain("We want you to try Calodex for free");
        expect(b).toContain("Day 89");
        expect(b).toContain("Day 90");
        expect(b).toContain('href="/start/checkout?code=VAS3K"');
        expect(b).not.toContain('value="monthly"');
        expect(closeOf(b)).toBe("/start/offer?step=offer");
      });

      it("checkout with a live trial code ignores ?plan and follows the row link with the user id filled", async () => {
        const { session, userId } = await walk();
        await store.putPromoCode(trial);
        await post("/start/redeem", { code: "VAS3K" }, session);
        for (const plan of ["yearly", "monthly"]) {
          expect((await get(`/start/checkout?plan=${plan}&code=vas3k`, session)).headers.get("location"), plan)
            .toBe(`https://pay.rev.cat/trial/${userId}`);
        }
      });

      it("a trial code the account never redeemed buys nothing: the plain link, and no trial step", async () => {
        const { session, userId } = await walk();
        await store.putPromoCode(trial);
        expect((await get("/start/checkout?plan=yearly&code=VAS3K", session)).headers.get("location"))
          .toBe(`https://pay.rev.cat/eait/${userId}`);
        const offer = await (await get("/start/offer?code=VAS3K", session)).text();
        expect(offer).not.toContain("Day 90");
        expect(offer).not.toContain("/start/checkout?code=VAS3K");
      });

      it("an expired trial code falls back to the plain plan link", async () => {
        const { session, userId } = await walk();
        await store.putPromoCode({ ...trial, expiresAt: "2020-01-01T00:00:00.000Z" });
        expect((await get("/start/checkout?plan=yearly&code=VAS3K", session)).headers.get("location"))
          .toBe(`https://pay.rev.cat/eait/${userId}`);
        expect(await (await get("/start/offer?code=VAS3K", session)).text()).not.toContain("Day 90");
      });

      it("the checkout ignores a code that is unknown, free, or ended: the plain link, never an error", async () => {
        const { session, userId } = await walk();
        await store.putPromoCode(freeCode);
        await store.putPromoCode({ ...tenOff, code: "OLD", expiresAt: "2020-01-01T00:00:00.000Z" });
        for (const code of ["NOPE", "BLOG30", "OLD", "x y"]) {
          expect((await get(`/start/checkout?plan=yearly&code=${encodeURIComponent(code)}`, session)).headers.get("location"), code)
            .toBe(`https://pay.rev.cat/eait/${userId}`);
        }
      });

      it("over the sign-in allowance a code is refused with the too-many page, never dropped to a full-price link", async () => {
        const { session } = await walk();
        await store.putPromoCode(tenOff);
        let last = 200;
        for (let i = 0; i < 400 && last !== 429; i++) last = (await get("/start/checkout?plan=yearly&code=TEN", session)).status;
        expect(last).toBe(429);
        expect((await get("/start/offer?code=TEN", session)).status).toBe(429);
      });

      it("a page that names a code the server does not honour carries nothing", async () => {
        const { session } = await walk();
        const a = await (await get("/start/offer?code=NOPE", session)).text();
        expect(a).not.toContain('name="code"');
        expect(closeOf(a)).toBe("/start/offer?step=try");
      });
    });

    it("an unknown ?step is A, and the trial rides yearly only: the monthly note has no trial words", async () => {
      const { session } = await walk();
      const a = await (await get("/start/offer?step=bogus", session)).text();
      expect(a).toContain('class="plan2"');
      expect(closeOf(a)).toBe("/start/offer?step=try");
      // Simple like Cal AI: no top bar, and the billed amount only on the yearly card.
      expectSimple(a, "39.99");
      // The plan pick carries the promise: Yearly continues into its trial, Monthly subscribes.
      expect(a).toContain('<button class="button primary t-y" type="submit">Continue</button>');
      expect(a).toContain('<button class="button primary t-m" type="submit">Subscribe</button>');
    });

    it("a monthly trial configured on the contract is drawn on Monthly too: band, title and CTA follow that pick", async () => {
      const { session } = await walk({ ...FULL, monthlyTrialDays: 5 });
      const a = await (await get("/start/offer", session)).text();
      expect(a).toContain('<input type="radio" name="plan" value="monthly">');
      expect(a).toContain('<div class="band">5 days free</div>');
      expect(a).toContain('<h1 class="t-m">Try it for free</h1>');
      // calodex_app#5356: the two titles sit in one box.
      expect(a).toMatch(/<div class="same title">\s*<h1 class="t-y">[^<]*<\/h1>\s*<h1 class="t-m">/);
      expect(a).toContain('<button class="button primary t-m" type="submit">Continue</button>');
    });

    it("a monthly-only host is A alone, monthly checked; a yearly-only host's C names the per-month price", async () => {
      const m = await walk({ ...FULL, yearlyCheckoutUrl: "", yearlyPrice: 0 });
      const a = await (await get("/start/offer", m.session)).text();
      expect(a).toContain('value="monthly" checked');
      expect(a).not.toContain('class="band"');
      expectSimple(a, "4.99");
      const y = await walk({ ...FULL, monthlyCheckoutUrl: "", monthlyPrice: 0, exitOfferRegularPrice: 39.99 });
      const c = await (await get("/start/offer?step=offer", y.session)).text();
      // No monthly sold: the regular yearly is the struck price, and C has no Monthly row.
      expect(c).toContain('<input type="radio" name="plan" value="exit" checked>');
      expect(c).toContain('<small class="billed"><s>€39.99</s> €23.99 billed yearly</small>');
      expect(c).not.toContain('value="monthly"');
    });

    it("skips what is not sold: no trial → A closes to C; switch off → B closes to the anonymous tail", async () => {
      const noTrial = await walk({ ...FULL, yearlyTrialDays: 0 });
      const a = await (await get("/start/offer", noTrial.session)).text();
      expect(closeOf(a)).toBe("/start/offer?step=offer");
      expect(await (await get("/start/offer?step=try", noTrial.session)).text()).not.toContain("No payment due now");
      const off = await walk(FULL, false);
      const b = await (await get("/start/offer?step=try", off.session)).text();
      expect(closeOf(b)).toBe("/start/country");
      // C asked for directly while the switch is off is A, never an offer the checkout would 404.
      const offOffer = await (await get("/start/offer?step=offer", off.session)).text();
      expect(offOffer).toContain('<input type="radio" name="plan" value="yearly" checked>');
      expect(offOffer).not.toContain('value="exit"');
    });
  });

  it("lets the offer form follow checkout to each configured checkout origin, never a wildcard", async () => {
    router({ ...CONFIG,
      webPaywall: { ...PAYWALL,
        monthlyCheckoutUrl: "https://checkout.stripe.com/m/{userId}", monthlyPrice: 4.99,
        exitOfferCheckoutUrl: "https://pay.exit.example/x/{userId}", exitOfferPrice: 23.99, exitOfferRegularPrice: 39.99,
      },
      promoNewYear: { from: "2026-12-26T00:00:00Z", until: "2027-01-02T00:00:00Z", percent: 40, trialDays: 0,
        iosCode: "", iosOffer: "", iosLegacyCode: "", iosLegacyExcludedCountries: [], webCheckoutUrl: "https://pay.promo.example/ny/{userId}", webPrice: 23.99, skipTrialStep: true },
    }, undefined, undefined, true);
    const session = await answerAll(undefined, ANSWERS);

    const csp = (await get("/start/offer", session)).headers.get("content-security-policy")!;
    expect(/(?:^|;)\s*form-action ([^;]+)/.exec(csp)?.[1])
      .toBe("'self' https://t.me https://pay.rev.cat https://checkout.stripe.com https://pay.exit.example https://pay.promo.example");
  });

  it("makes the trial CTA the checkout route, which sends THIS account to the checkout", async () => {
    const session = await toPlan();
    const userId = await webUser(session);
    const html = await (await get("/start/offer", session)).text();
    expect(html).toContain('action="/start/checkout"');
    // One route both offers link to — this page and the web app's offer that holds — so the id is
    // filled in one place, from the session, and never carried by a client.
    const res = await get("/start/checkout", session);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`https://pay.rev.cat/eait/${userId}`);
  });

  it("sends nobody to a checkout without a session, and has no checkout route when none is configured", async () => {
    await toPlan();
    const anonymous = await get("/start/checkout", undefined);
    expect(anonymous.status).toBe(303);
    expect(anonymous.headers.get("location")).toBe("/start");
    router(CONFIG);
    const session = await signIn();
    expect((await get("/start/checkout", session)).status).toBe(404);
  });

  // #77 — one paid link per configured plan, and the exit offer's own.
  it("routes ?plan= to that plan's checkout, with the same account named", async () => {
    router({ ...CONFIG, webPaywall: { ...PAYWALL,
      yearlyCheckoutUrl: "https://pay.rev.cat/y/{userId}",
      monthlyCheckoutUrl: "https://pay.rev.cat/m/{userId}",
      monthlyPrice: 4.99,
      exitOfferCheckoutUrl: "https://pay.rev.cat/u/{userId}",
      exitOfferPrice: 23.99,
    } });
    const session = await signIn();
    const userId = await webUser(session);
    expect((await get("/start/checkout", session)).headers.get("location"))
      .toBe(`https://pay.rev.cat/y/${userId}`);
    expect((await get("/start/checkout?plan=yearly", session)).headers.get("location"))
      .toBe(`https://pay.rev.cat/y/${userId}`);
    expect((await get("/start/checkout?plan=monthly", session)).headers.get("location"))
      .toBe(`https://pay.rev.cat/m/${userId}`);
    // The exit link needs the admin's web switch on top of its configuration (#3155).
    await store.setSwitch("paywall.exit-offer.web", true, crypto.randomUUID());
    expect((await get("/start/checkout?plan=exit", session)).headers.get("location"))
      .toBe(`https://pay.rev.cat/u/${userId}`);
  });

  // #3155 — switched off, `plan=exit` is the same as a plan the host never configured: no route.
  it("answers plan=exit only while the admin's web exit-offer switch is on", async () => {
    router({ ...CONFIG, webPaywall: { ...PAYWALL,
      exitOfferCheckoutUrl: "https://pay.rev.cat/u/{userId}",
      exitOfferPrice: 23.99 } });
    const session = await signIn();
    const userId = await webUser(session);
    expect((await get("/start/checkout?plan=exit", session)).status).toBe(404);
    await store.setSwitch("paywall.exit-offer.web", true, crypto.randomUUID());
    expect((await get("/start/checkout?plan=exit", session)).headers.get("location"))
      .toBe(`https://pay.rev.cat/u/${userId}`);
  });

  // ieat-app#3604 — the New Year promotion's checkout exists only while the promotion is live:
  // the admin's switch on AND now inside the configured window. Otherwise it is a plan never heard of.
  const NEWYEAR = {
    from: new Date(Date.now() - 3_600_000).toISOString(),
    until: new Date(Date.now() + 3_600_000).toISOString(),
    percent: 40, trialDays: 0, iosCode: "", iosOffer: "", iosLegacyCode: "", iosLegacyExcludedCountries: [], webCheckoutUrl: "https://pay.rev.cat/ny/{userId}", webPrice: 23.99, skipTrialStep: true,
  };
  it("routes plan=newyear to the promotion's checkout only while it is live", async () => {
    router({ ...CONFIG, webPaywall: PAYWALL, promoNewYear: NEWYEAR });
    const session = await signIn();
    const userId = await webUser(session);
    // Configured and inside the dates, but the admin's switch ships off.
    expect((await get("/start/checkout?plan=newyear", session)).status).toBe(404);
    await store.setSwitch("paywall.promo.newyear", true, crypto.randomUUID());
    expect((await get("/start/checkout?plan=newyear", session)).headers.get("location"))
      .toBe(`https://pay.rev.cat/ny/${userId}`);
  });

  it("has no plan=newyear route outside the window, nor with no web checkout for it", async () => {
    const past = { ...NEWYEAR, from: "2020-12-26T00:00:00.000Z", until: "2021-01-08T00:00:00.000Z" };
    router({ ...CONFIG, webPaywall: PAYWALL, promoNewYear: past });
    let session = await signIn();
    await store.setSwitch("paywall.promo.newyear", true, crypto.randomUUID());
    expect((await get("/start/checkout?plan=newyear", session)).status).toBe(404);
    router({ ...CONFIG, webPaywall: PAYWALL, promoNewYear: { ...NEWYEAR, webCheckoutUrl: "" } });
    session = await signIn();
    await store.setSwitch("paywall.promo.newyear", true, crypto.randomUUID());
    expect((await get("/start/checkout?plan=newyear", session)).status).toBe(404);
    router({ ...CONFIG, webPaywall: PAYWALL });
    session = await signIn();
    expect((await get("/start/checkout?plan=newyear", session)).status).toBe(404);
  });

  it("keeps plan=exit while the promotion is live but has no web checkout (calodex_app#4906)", async () => {
    router({ ...CONFIG, webPaywall: { ...PAYWALL,
      exitOfferCheckoutUrl: "https://pay.rev.cat/u/{userId}",
      exitOfferPrice: 23.99 }, promoNewYear: { ...NEWYEAR, webCheckoutUrl: "", webPrice: 0 } });
    const session = await signIn();
    await store.setSwitch("paywall.exit-offer.web", true, crypto.randomUUID());
    await store.setSwitch("paywall.promo.newyear", true, crypto.randomUUID());
    expect((await get("/start/checkout?plan=exit", session)).headers.get("location"))
      .toBe(`https://pay.rev.cat/u/${await webUser(session)}`);
  });

  it("closes plan=exit while the promotion is live, the exit switch untouched", async () => {
    router({ ...CONFIG, webPaywall: { ...PAYWALL,
      exitOfferCheckoutUrl: "https://pay.rev.cat/u/{userId}",
      exitOfferPrice: 23.99 }, promoNewYear: NEWYEAR });
    const session = await signIn();
    const userId = await webUser(session);
    await store.setSwitch("paywall.exit-offer.web", true, crypto.randomUUID());
    expect((await get("/start/checkout?plan=exit", session)).headers.get("location"))
      .toBe(`https://pay.rev.cat/u/${userId}`);
    await store.setSwitch("paywall.promo.newyear", true, crypto.randomUUID());
    expect((await get("/start/checkout?plan=exit", session)).status).toBe(404);
    expect(await store.switchEnabled("paywall.exit-offer.web")).toBe(true);
  });

  it("has no route for a plan the host does not sell, and none it never heard of", async () => {
    router({ ...CONFIG, webPaywall: { ...PAYWALL, yearlyCheckoutUrl: "",
      monthlyCheckoutUrl: "https://pay.rev.cat/m/{userId}", monthlyPrice: 4.99 } });
    const session = await signIn();
    const userId = await webUser(session);
    // Only monthly is configured: it answers, and the bare link falls back to the one plan.
    expect((await get("/start/checkout?plan=monthly", session)).headers.get("location"))
      .toBe(`https://pay.rev.cat/m/${userId}`);
    expect((await get("/start/checkout", session)).headers.get("location"))
      .toBe(`https://pay.rev.cat/m/${userId}`);
    expect((await get("/start/checkout?plan=yearly", session)).status).toBe(404);
    expect((await get("/start/checkout?plan=exit", session)).status).toBe(404);
    expect((await get("/start/checkout?plan=weekly", session)).status).toBe(404);
  });

  it("links the privacy policy under the offer, where one is published", async () => {
    router({ ...CONFIG, webPaywall: PAYWALL, landingUrl: "https://eait.fit" });
    const session = await signIn();
    await answerAll(session, ANSWERS);
    const html = await (await get("/start/offer", session)).text();
    expect(html).toContain('href="https://eait.fit/privacy"');
  });

  it("lets the offer go quietly — × is the flow's own next place (ieat-app#3205)", async () => {
    const session = await toPlan(true);
    // A's × walks to B (ieat-app#3464); B's × is the last step, so it is the flow's next place.
    const html = await (await get("/start/offer?step=try", session)).text();
    // The close is `resumeTo`'s answer, not a hard-coded exit: this signed-in session is still
    // mid-funnel with the country unasked — so the next place is that question, not out, and never
    // a streak question whose Continue would post back to this offer (#3906).
    expect(html).toMatch(/aria-label="[^"]*"[^>]*>×<\/a>/);
    expect(html).toContain('href="/start/country"');
    expect(html).not.toContain('/start/streak');
  });

  it("dates the first charge in the account's own zone, not the server's (calodex_app#4899)", async () => {
    const session = await toPlan(true);
    const { rows } = await store.adminListUsers({ limit: 1, today: localDate(CONFIG.timezone) });
    const at = new Date(Date.now() + PAYWALL.yearlyTrialDays * 86_400_000);
    // Of the two edges of the calendar, the one standing on another day than the server right now.
    const day = (zone: string) => localDate(zone, at);
    const zone = ["Pacific/Kiritimati", "Etc/GMT+12"].find((z) => day(z) !== day(CONFIG.timezone))!;
    await store.setTimezone(rows[0]!.userId, zone);
    const html = await (await get("/start/offer?step=try", session)).text();
    expect(html).toContain(dayMonthAt("en", zone, at));
    expect(html).not.toContain(dayMonthAt("en", CONFIG.timezone, at));
  });

  it("keeps the offer behind its own route — the plan leads straight to it (#3906)", async () => {
    const session = await toPlan();
    const html = await (await get("/start/plan", session)).text();
    expect(html).toContain('href="/start/offer"');
    const offer = await get("/start/offer", session);
    expect(offer.status).toBe(200);
  });

  it("is not a screen to land on early, or to sell nothing on", async () => {
    // Mid-walk there is no plan behind it — the offer redirects back to the questions.
    const session = await signIn();
    const early = await get("/start/offer", session);
    expect(early.status).toBe(303);
    expect(early.headers.get("location")).toBe("/start/q");

    // No checkout configured is nothing to offer: straight to where × would have gone —
    // `resumeTo`'s answer for this signed-in, still-onboarding session, the country question.
    router({ ...CONFIG }, undefined, undefined, false);
    const session2 = await signIn();
    await answerAll(session2, ANSWERS);
    const noCheckout = await get("/start/offer", session2);
    expect(noCheckout.status).toBe(303);
    expect(noCheckout.headers.get("location")).toBe("/start/country");
  });
});

describe("purchase without sign-up (#3752)", () => {
  /** The full walk on the session account — questions, plan — standing at the offer. */
  const atOffer = async (webApp = true) => {
    router({ ...CONFIG, webPaywall: PAYWALL }, undefined, undefined, webApp);
    const session = await answerAll(undefined, ANSWERS);
    return { session, userId: await webUser(session) };
  };
  const paid = (userId: string) => store.putEntitlement(userId, {
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    productId: "yearly", eventAt: new Date().toISOString(), trial: false,
  });

  it("walks an anonymous session from the plans to a checkout that names ITS account", async () => {
    const { session, userId } = await atOffer();
    const offer = await get("/start/offer", session);
    expect(offer.status).toBe(200);
    expect(await offer.text()).toContain('action="/start/checkout"');
    // The account id is filled from the session, so the RevenueCat delivery lands on the
    // account the questions already ran on — anonymous or not (start.ts, the checkout route).
    expect((await get("/start/checkout", session)).headers.get("location"))
      .toBe(`https://pay.rev.cat/eait/${userId}`);
    // Still anonymous: every account credential the account ever had is this browser's cookie.
    expect(await isAnonymous(deps, userId)).toBe(true);
  });

  it("points the offer's close onward for an anonymous session, never at the sign-up", async () => {
    const { session } = await atOffer();
    const html = await (await get("/start/offer?step=try", session)).text();
    // Sign-in is optional. The decline continues the anonymous run: the next place is the
    // deferred country question.
    expect(html).toContain('href="/start/country"');
    expect(html).not.toContain('href="/start/signup"');
  });

  it("sends an anonymous decline of an unconfigured offer onward too", async () => {
    router({ ...CONFIG }, undefined, undefined, true);
    const session = await answerAll(undefined, ANSWERS);
    const res = await get("/start/offer", session);
    expect(res.headers.get("location")).toBe("/start/country");
  });

  it("never bounces an anonymous account that has paid back to the sign-up", async () => {
    const { session, userId } = await atOffer();
    await paid(userId);
    // The checkout return lands wherever RevenueCat's success redirect points — `/start`, the
    // plan, the offer again. None of them is allowed to become a sign-up wall: the account is
    // entitled exactly as it is, and sign-in stays optional.
    expect((await get("/start", session)).headers.get("location")).toBe("/start/country");
    for (const path of ["/start/plan", "/start/offer", "/start/country"]) {
      expect((await get(path, session)).status, path).toBe(200);
    }
    expect((await get("/start/checkout", session)).headers.get("location"))
      .toBe(`https://pay.rev.cat/eait/${userId}`);
    // A POST is ungated the same way — the country answer completes the anonymous walk into the product.
    expect((await post("/start/country", { answer: "de" }, session)).headers.get("location")).toBe("/");
    expect((await get("/start/chat", session)).headers.get("location")).toBe("/#/chat");
  });

  it("serves even the chat to a paid anonymous account where there is no web app", async () => {
    const { session, userId } = await atOffer(false);
    await paid(userId);
    expect((await get("/start/chat", session)).status).toBe(200);
  });

  it("leaves a SIGNED-IN paid account alone — the gate is anonymity's, not the purchase's", async () => {
    const { session, userId } = await atOffer();
    const signed = await signIn("paid-signed", "google", undefined, session);
    await paid(userId);
    expect((await get("/start/plan", signed)).status).toBe(200);
    expect((await get("/start", signed)).headers.get("location")).toBe("/start/country");
  });

  it("lands the return's sign-in on the country question, on the account that paid", async () => {
    const { session, userId } = await atOffer();
    await paid(userId);
    const signed = await signIn("paid-return", "google", undefined, session);
    // The identity attaches to the session account — the answers and the purchase stay.
    expect(await webUser(signed)).toBe(userId);
    // Streak answered, country deferred: the order picks up exactly where the flow left off.
    expect((await get("/start/country", signed)).status).toBe(200);
  });

  it("still leaves the sign-in optional when the paid account's plan has lapsed", async () => {
    const { session, userId } = await atOffer();
    await store.putEntitlement(userId, {
      expiresAt: new Date(Date.now() - 86_400_000).toISOString(),
      productId: "yearly", eventAt: new Date(Date.now() - 172_800_000).toISOString(), trial: false,
    });
    expect((await get("/start/plan", session)).status).toBe(200);
  });
});

// ── Chat ──────────────────────────────────────────────────────────────────────────────────────
//
// The same conversation the app shows, in a browser, under the account the cookie names. Every
// engine call here is the one `api/routes.ts` makes; what is new is the rendering and the forms.

/** Sign in and finish onboarding, and hand back the session cookie and the account it names. */
async function onboarded(subject = "web-subject"): Promise<{ session: string; userId: string }> {
  const session = await signIn(subject);
  await answerAll(session, ANSWERS);
  const userId = (await store.userIdForToken(session.split("=")[1]!))!;
  return { session, userId };
}

describe("chat on the web", () => {
  it("404s with no way to sign in, and sends a stranger to the front door", async () => {
    router({ ...CONFIG, mailProvider: "off" }, {});
    expect((await get("/start/chat")).status).toBe(404);
    expect((await get("/chat")).status).toBe(404);
    router(CONFIG);
    const res = await get("/start/chat");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/start");
  });

  it("redirects the short link to the thread", async () => {
    const res = await get("/chat");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/start/chat");
  });

  it("sends both ways in to the web application's chat, where there is one (#499)", async () => {
    // One chat on the web: where this deployment has a web application, its chat is the chat.
    router({ ...CONFIG }, undefined, undefined, true);
    const { session } = await onboarded();
    for (const path of ["/chat", "/start/chat", "/start/chat?notice=expired"]) {
      const res = await get(path, session);
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe("/#/chat");
    }
    // Signed out as well: the web application has its own way to sign somebody in.
    expect((await get("/start/chat")).headers.get("location")).toBe("/#/chat");
    // A tab opened before this change still posts here, and is still answered.
    expect((await post("/start/chat/say", { text: "   " }, session)).status).toBe(303);
  });

  it("renders the account's own thread, oldest first, and nobody else's", async () => {
    const { session, userId } = await onboarded();
    const other = await onboarded("someone-else");
    await handleText(deps, userId, { text: "how much protein have I had?" });
    await handleText(deps, other.userId, { text: "not yours" });

    const page = await (await get("/start/chat", session)).text();
    expect(page).toContain("how much protein have I had?");
    expect(page).toContain("Demo");
    expect(page).not.toContain("not yours");
    expect(page.indexOf("how much protein have I had?")).toBeLessThan(page.indexOf("Demo"));
  });

  it("sends somebody who has not finished onboarding back to the questions", async () => {
    const session = await signIn();
    const res = await get("/start/chat", session);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/start/q");
  });
});

describe("chat on the web: saying something", () => {
  it("shows the composer, and keeps both sides of a question", async () => {
    const { session } = await onboarded();
    expect(await (await get("/start/chat", session)).text()).toContain('action="/start/chat/say"');

    const res = await post("/start/chat/say", { text: "how much protein have I had?" }, session);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/start/chat");
    const after = await (await get("/start/chat", session)).text();
    expect(after).toContain("how much protein have I had?");
    expect(after).toContain("Demo");
  });

  it("proposes a typed meal, holds it across the redirect, and logs it when confirmed", async () => {
    const { session, userId } = await onboarded();
    const res = await post("/start/chat/say", { text: "two boiled eggs and a slice of rye bread" }, session);
    expect(res.status).toBe(303);
    const to = res.headers.get("location")!;
    // The proposal is not a thread line until it is confirmed, so its id rides the redirect and is
    // read back through the user-scoped `getPending` — the one place a client-named id is safe.
    expect(to).toMatch(/^\/start\/chat\?pending=[0-9a-f-]{36}$/);
    const pendingId = new URL(to, "https://api.eait.fit").searchParams.get("pending")!;
    const page = await (await get(to, session)).text();
    expect(page).toContain(PAGE_COPY.chatConfirm);
    expect(page).toContain(pendingId);
    expect((await day(deps, userId))!.meals).toHaveLength(0);

    const done = await post("/start/chat/confirm", { pendingId }, session);
    expect(done.status).toBe(303);
    expect(done.headers.get("location")).toBe("/start/chat");
    expect((await day(deps, userId))!.meals).toHaveLength(1);
    // And the card is in the thread, with the verdict in words rather than in a colour.
    const thread = await (await get("/start/chat", session)).text();
    expect(thread).toContain("kcal");
    expect(thread).not.toContain(PAGE_COPY.chatConfirm);
  });

  it("drops a proposal that is cancelled, and logs nothing", async () => {
    const { session, userId } = await onboarded();
    const to = (await post("/start/chat/say", { text: "two boiled eggs" }, session)).headers.get("location")!;
    const pendingId = new URL(to, "https://api.eait.fit").searchParams.get("pending")!;
    const res = await post("/start/chat/cancel", { pendingId }, session);
    expect(res.status).toBe(303);
    expect((await day(deps, userId))!.meals).toHaveLength(0);
    expect(await (await get(to, session)).text()).not.toContain(PAGE_COPY.chatConfirm);
  });

  it("never reaches the engine with an empty message, or with one past the line cap", async () => {
    const { session, userId } = await onboarded();
    expect((await post("/start/chat/say", { text: "   " }, session)).headers.get("location")).toBe("/start/chat");
    const long = await post("/start/chat/say", { text: "x".repeat(MAX_USER_LINE + 1) }, session);
    expect(long.headers.get("location")).toBe("/start/chat?notice=too-long");
    expect(await store.chatBefore(userId, null, 10)).toEqual([]);
    expect(await (await get("/start/chat?notice=too-long", session)).text()).toContain(PAGE_COPY.chatTooLong);
  });

  it("cannot confirm somebody else's proposal, and says only that it is not held", async () => {
    const { session } = await onboarded();
    const other = await onboarded("someone-else");
    const to = (await post("/start/chat/say", { text: "two boiled eggs" }, other.session)).headers.get("location")!;
    const pendingId = new URL(to, "https://api.eait.fit").searchParams.get("pending")!;

    const res = await post("/start/chat/confirm", { pendingId }, session);
    expect(res.headers.get("location")).toBe("/start/chat?notice=expired");
    expect((await day(deps, other.userId))!.meals).toHaveLength(0);
    expect(await (await get("/start/chat?notice=expired", session)).text()).toContain(PAGE_COPY.chatExpired);
  });

  it("renders the server's refusal rather than a blank page", async () => {
    router(CONFIG);
    const { session, userId } = await onboarded();
    await store.setFreeAnalyses(userId, null);
    const spent = await post("/start/chat/say", { text: "how much protein have I had?" }, session);
    expect(spent.headers.get("location")).toBe("/start/chat?notice=subscription-required");
    expect(await (await get("/start/chat?notice=subscription-required", session)).text())
      .toContain(escape(PAGE_COPY.chatRefusalSubscription));
  });
});

describe("chat on the web: a correction that lost to another write (ieat-app#2695)", () => {
  it("shows its own notice instead of redrawing with nothing", async () => {
    router(CONFIG);
    const { session, userId } = await onboarded();
    const id = crypto.randomUUID();
    await store.insertMeal({
      id, user_id: userId, ts: new Date().toISOString(), date: localDate(CONFIG.timezone), isFood: true,
      items: [{ name: "Rice", grams: 200 }], kcal: 300, protein_g: 5, carbs_g: 60, fat_g: 2, satfat_g: 1, fiber_g: 1,
      sugar_g: 1, sodium_mg: 100, verdicts: {}, healthScore: null, confidence: "high", notes: "", corrected: false, model: "test",
    });
    // Another write moves the meal's numbers between the turn's snapshot and the correction's read.
    const read = store.getMealVersioned.bind(store);
    store.getMealVersioned = async (u, m) => { const x = await read(u, m); return x && { ...x, kcal: x.kcal + 1 }; };
    const res = await post("/start/chat/say", { text: "only half of it" }, session);
    expect(res.headers.get("location")).toBe("/start/chat?notice=meal-changed");
    expect(await (await get("/start/chat?notice=meal-changed", session)).text())
      .toContain(escape(chatScreenCopyFor("en").phone.refusals.changedNote));
    expect((await store.getMeal(userId, id))!.kcal).toBe(300);
  });
});

describe("chat on the web: the address allowance", () => {
  it("bounds chat turns per address, in the same bucket the app's route takes", async () => {
    router({ ...CONFIG, analysisRateLimitPerDay: 1 });
    const { session, userId } = await onboarded();
    expect((await post("/start/chat/say", { text: "how much protein?" }, session)).headers.get("location"))
      .toBe("/start/chat");
    const spent = await post("/start/chat/say", { text: "and yesterday?" }, session);
    expect(spent.headers.get("location")).toBe("/start/chat?notice=cap-address");
    // Refused before the engine, so the second turn is not in the thread and cost nothing.
    expect((await store.chatBefore(userId, null, 10)).filter((l) => l.role === "user")).toHaveLength(1);
  });
});

// #1375: a purchase — a live subscription or the lifetime unlock — takes the account out of the
// per-address count on this surface too, exactly as the API's routes treat it: photo roads take no
// counter (the paid daily photo cap bounds them), `say` takes the per-account typed one.
describe("chat on the web: a paid account and the address allowance (#1375)", () => {
  const pay = (userId: string) => store.putEntitlement(userId, {
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    productId: "yearly", eventAt: new Date().toISOString(), trial: false,
  });

  it("is neither refused by nor counted in the address a free account has spent", async () => {
    router({ ...CONFIG, analysisRateLimitPerDay: 1 });
    const free = await onboarded("web-free");
    expect((await post("/start/chat/say", { text: "how much protein?" }, free.session)).headers.get("location"))
      .toBe("/start/chat");
    const spent = await post("/start/chat/say", { text: "and yesterday?" }, free.session);
    expect(spent.headers.get("location")).toBe("/start/chat?notice=cap-address");

    const paid = await onboarded("web-paid");
    await pay(paid.userId);
    expect((await post("/start/chat/say", { text: "what about carbs?" }, paid.session)).headers.get("location"))
      .toBe("/start/chat");
    expect((await upload([jpegBytes(9)], paid.session)).headers.get("location")).toBe("/start/chat");
  });

  it("bounds a paid account's typed turns per account at the photo cap, with the account's own notice", async () => {
    router({ ...CONFIG, paidDailyPhotoCap: 1 });
    const paid = await onboarded("web-typed");
    await pay(paid.userId);
    expect((await post("/start/chat/say", { text: "how much protein?" }, paid.session)).headers.get("location"))
      .toBe("/start/chat");
    const refused = await post("/start/chat/say", { text: "and yesterday?" }, paid.session);
    expect(refused.headers.get("location")).toBe("/start/chat?notice=cap-user");
    expect(await (await get("/start/chat?notice=cap-user", paid.session)).text())
      .toContain(PAGE_COPY.chatRefusalDay);
  });

  it("still counts gifted days against the address — a gift is not a purchase", async () => {
    router({ ...CONFIG, analysisRateLimitPerDay: 1 });
    const gifted = await onboarded("web-gifted");
    await store.putPromoCode({
      code: "GIFT7", kind: "free", days: 7, discountCode: null, percent: null, checkoutUrl: null,
      expiresAt: null, maxRedemptions: null,
    });
    await store.redeemPromoCampaign(gifted.userId, "GIFT7", Date.now());
    expect((await post("/start/chat/say", { text: "how much protein?" }, gifted.session)).headers.get("location"))
      .toBe("/start/chat");
    const refused = await post("/start/chat/say", { text: "and yesterday?" }, gifted.session);
    expect(refused.headers.get("location")).toBe("/start/chat?notice=cap-address");
  });

  it("resets the typed counter at the ACCOUNT's midnight — the page's request carries no zone", async () => {
    router({ ...CONFIG, paidDailyPhotoCap: 1 });
    const paid = await onboarded("web-zoned");
    await pay(paid.userId);
    // Kiritimati (UTC+14): its midnight falls at 10:00Z, while the instance's Berlin day continues —
    // so a counter that lets the turn through at 10:30Z read the stored zone, not `ctx.deps`'.
    await store.setTimezone(paid.userId, "Pacific/Kiritimati");
    setSystemTime(new Date("2026-10-23T09:30:00Z")); // 23:30 in Kiritimati
    try {
      expect((await post("/start/chat/say", { text: "how much protein?" }, paid.session)).headers.get("location"))
        .toBe("/start/chat");
      expect((await post("/start/chat/say", { text: "and yesterday?" }, paid.session)).headers.get("location"))
        .toBe("/start/chat?notice=cap-user");
      setSystemTime(new Date("2026-10-23T10:30:00Z")); // 00:30 in Kiritimati — its next day
      expect((await post("/start/chat/say", { text: "and tomorrow?" }, paid.session)).headers.get("location"))
        .toBe("/start/chat");
    } finally {
      setSystemTime();
    }
  });

  it("refuses a paid account's photo at the photo cap, with the account's own notice", async () => {
    router({ ...CONFIG, paidDailyPhotoCap: 1 });
    const paid = await onboarded("web-photocap");
    await pay(paid.userId);
    expect((await upload([jpegBytes(9)], paid.session)).headers.get("location")).toBe("/start/chat");
    expect((await upload([jpegBytes(10)], paid.session)).headers.get("location"))
      .toBe("/start/chat?notice=cap-user");
  });
});

/** A JPEG's magic bytes and nothing else: the sniff in front of the charge is what reads them. */
const jpegBytes = (fill: number) => { const b = new Uint8Array(64).fill(fill); b[0] = 0xff; b[1] = 0xd8; return b; };

const upload = (files: Uint8Array[], cookie: string, opts: { type?: string; caption?: string } = {}) => {
  const form = new FormData();
  files.forEach((bytes, i) => {
    form.append("photo", new File([bytes], `m${i}.jpg`, { type: opts.type ?? "image/jpeg" }));
  });
  if (opts.caption !== undefined) form.append("caption", opts.caption);
  return handle(new Request("https://api.eait.fit/start/chat/photo", {
    // A declared length, because since #208 this route refuses a request that has none: a synthetic
    // `Request` carries no `content-length`, while a browser's multipart POST always does.
    method: "POST", headers: { cookie, "content-length": "1024" }, body: form,
  }));
};

describe("the session account, before and after sign-up (S8)", () => {
  it("lets an anonymous account log a photo, like any other account with a sample left", async () => {
    // Anonymous use is the product shape now: the browser session is the account's credential,
    // and sign-in is optional rather than a gate in front of the first meal.
    const session = await answerAll(undefined, ANSWERS);
    const res = await upload([jpegBytes(1)], session);
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/start/chat");
    expect(await store.countUserAnalyses(await webUser(session))).toBe(1);
  });

  it("lets an anonymous account ask in chat on the same terms", async () => {
    const session = await answerAll(undefined, ANSWERS);
    const res = await post("/start/chat/say", { text: "two eggs and toast" }, session);
    expect(res.headers.get("location")).toMatch(/^\/start\/chat\?pending=[0-9a-f-]{36}$/);
    expect(await store.countUserAnalyses(await webUser(session))).toBe(1);
  });

  it("keeps every answer when the provider attaches to the session account", async () => {
    const session = await answerAll(undefined, ANSWERS);
    const before = (await store.getProfile(await webUser(session)))!;
    const signed = await signIn("keeps-answers", "google", undefined, session);
    // The SAME account, with the answers still on it — that is the whole ticket.
    const userId = await webUser(signed);
    const after = (await store.getProfile(userId))!;
    for (const field of ["goal", "sex", "birth_year", "height_cm", "weight_kg", "target_weight_kg", "activity", "pace"]) {
      expect(after[field as keyof typeof after]).toEqual(before[field as keyof typeof after]);
    }
    expect((await store.listIdentities(userId)).map((i) => i.provider)).toContain("google");
  });

  it("keeps the existing account's id, and merges a session's answers into it field by field", async () => {
    // The overseer's call on #85: the account the identity already names wins — RevenueCat,
    // Health days, consent history and pairing all hang on the id — but an account that never
    // finished its own onboarding takes the session's answers, which are the person's CURRENT
    // intent. A field only the stale account had is kept; an onboarded account keeps its own
    // wholesale (the test below).
    const earlier = await signIn("already-exists", "apple");
    const real = await webUser(earlier);
    // The stale account's partial profile — including a field the walk never asks.
    await store.patchProfile(real, { sex: "male", food_allergies: "nuts" });

    const session = await answerAll(undefined, { ...ANSWERS, goal: "gain", target_weight_kg: "90" });
    const signed = await signIn("already-exists", "apple", undefined, session);
    expect(await webUser(signed)).toBe(real);
    const winner = (await store.getProfile(real))!;
    // Session values won where it answered — the goal AND the stale account's own sex — and the
    // merged profile is onboarded, so the flow lands on the deferred country question.
    expect(winner.goal).toBe("gain");
    expect(winner.sex).toBe("female");
    expect(winner.food_allergies).toBe("nuts");
    expect(winner.onboarded_at).not.toBeNull();
    const country = await get("/start/country", signed);
    expect(country.status).toBe(200);
    // Board 16-country: an empty ring on every row, and only the pick is ticked (#2511).
    const countryPage = await country.text();
    expect(countryPage).toContain(`<span class="ck"></span>`);
    expect(countryPage).not.toContain(`<span class="ck"><i`);
    expect(countryPage).toContain(`.ob .cty .opt:has(input:checked) .ck::after`);
    // Two marks on this page, the top bar's and the question's: each holds its own ids, so neither
    // borrows the other's gradients (calodex_app#4908).
    expect(countryPage.match(/class="appicon"/g)).toHaveLength(2);
    const pageIds = [...countryPage.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]!);
    expect(pageIds.filter((id, i) => pageIds.indexOf(id) !== i)).toEqual([]);
    // The tick the person just made is stamped where they actually landed.
    expect((await store.consentOf(real))?.termsAcceptedAt).not.toBeNull();
    // And the session account is gone — its token resolves to nothing, answers and all.
    expect(await store.userIdForToken(session.split("=")[1]!)).toBeNull();
  });

  it("lets an ONBOARDED existing account keep its own answers wholesale", async () => {
    // §F 8: a completed profile is the person's settled answers — the session's are dropped.
    const earlier = await signIn("onboarded-exists", "apple");
    const real = await webUser(earlier);
    await store.patchProfile(real, { onboarded_at: new Date().toISOString(), goal: "lose", country: "gb" });

    const session = await answerAll(undefined, { ...ANSWERS, goal: "gain", target_weight_kg: "90" });
    const signed = await signIn("onboarded-exists", "apple", undefined, session);
    expect(await webUser(signed)).toBe(real);
    const winner = (await store.getProfile(real))!;
    expect(winner.goal).toBe("lose");
    // It had a country already, so the handoff is the product, not the question.
    expect((await get("/start/country", signed)).status).toBe(303);
  });

  it("still asks country when the app only FILLED it from the device (ieat-app#2676)", async () => {
    const earlier = await signIn("filled-country", "apple");
    const real = await webUser(earlier);
    await store.patchProfile(real, {
      onboarded_at: new Date().toISOString(), goal: "lose", country: "de", filled_fields: ["country"],
    });
    expect((await get("/start/country", earlier)).status).toBe(200);
    const referral = await get("/start/referral", earlier);
    expect(referral.status).toBe(303);
    expect(referral.headers.get("location")).toBe("/start/country");
    // The front door resumes at the country question, with the streak goal set or not.
    await store.patchProfile(real, { streak_goal_days: 7 });
    expect((await get("/start", earlier)).headers.get("location")).toBe("/start/country");
    // Confirming it is an ANSWER: the mark clears and the question is not asked again.
    expect((await post("/start/country", { answer: "de" }, earlier)).status).toBe(303);
    expect((await store.getProfile(real))!.filled_fields).toEqual([]);
    expect((await get("/start/country", earlier)).status).toBe(303);
    // #3878: an old link to the step itself lands in the product once the country is answered.
    expect((await get("/start/referral", earlier)).headers.get("location")).toBe("/start/chat");
  });

  describe("past the first meal it is not the funnel (ieat-app#2696 hole 9)", () => {
    const meal = (userId: string) => store.insertMeal({
      id: crypto.randomUUID(), user_id: userId, ts: new Date().toISOString(), date: localDate(CONFIG.timezone), isFood: true,
      items: [{ name: "Rice", grams: 200 }], kcal: 300, protein_g: 5, carbs_g: 60, fat_g: 2, satfat_g: 1, fiber_g: 1,
      sugar_g: 1, sodium_mg: 100, verdicts: {}, healthScore: null, confidence: "high", notes: "", corrected: false, model: "test",
    });
    /** Where the provider callback sends a session that signs in again as `subject` — and the
     * cookie it answers, which is what the browser carries afterwards: the sign-in ends the
     * session it replaces (calodex_app#5534), so handing the OLD one forward is not what a
     * browser does. */
    const callbackLocation = async (subject: string, session: string) => {
      const start = await post("/start/auth/apple", { terms: "yes" }, session);
      const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
      const back = await get(
        `/start/auth/apple/callback?code=${subject}&state=${encodeURIComponent(state)}`,
        `${cookieFrom(start, "eait_oauth")}; ${session}`);
      expect(back.status).toBe(303);
      return { location: back.headers.get("location"), cookie: cookieFrom(back, "eait_web") };
    };
    // The web has no web app in this file's router, so the product is the chat.
    const PRODUCT = "/start/chat";

    it("sends a signed-in account with a meal and no country to the product, from every caller", async () => {
      // An app user finishes streak AFTER the first meal and may never have answered country. The
      // web walk in progress (no meal yet) still goes to /start/country; past the first meal it does not.
      let session = await signIn("meal-no-country", "apple");
      const real = await webUser(session);
      await store.patchProfile(real, { onboarded_at: new Date().toISOString(), goal: "lose", streak_goal_days: 14 });
      expect((await get("/start", session)).headers.get("location")).toBe("/start/country");
      // Every re-sign-in replaces the cookie (calodex_app#5534) — the browser carries what the
      // callback answers, never the one it sent.
      let back = await callbackLocation("meal-no-country", session);
      expect(back.location).toBe("/start/country");
      session = back.cookie;
      await meal(real);
      expect((await get("/start", session)).headers.get("location")).toBe(PRODUCT);
      expect((await get("/start/signup", session)).headers.get("location")).toBe(PRODUCT);
      back = await callbackLocation("meal-no-country", session);
      expect(back.location).toBe(PRODUCT);
      session = back.cookie;
      // A country the app only FILLED from the device is no different once a meal exists.
      await store.patchProfile(real, { country: "de", filled_fields: ["country"] });
      expect((await get("/start", session)).headers.get("location")).toBe(PRODUCT);
      // Typing the URL still lets a person answer it.
      expect((await get("/start/country", session)).status).toBe(200);
    });

    it("never sends an account with the streak goal unanswered to /start/streak (#3906)", async () => {
      const earlier = await signIn("meal-no-streak", "apple");
      const real = await webUser(earlier);
      await store.patchProfile(real, { onboarded_at: new Date().toISOString(), goal: "lose" });
      expect((await get("/start", earlier)).headers.get("location")).toBe("/start/country");
      await meal(real);
      expect((await get("/start", earlier)).headers.get("location")).toBe(PRODUCT);
    });

    it("sends an anonymous account with a meal to the product, like any other finished run", async () => {
      const session = await answerAll(undefined, ANSWERS);
      const userId = (await store.userIdForToken(session.split("=")[1]!))!;
      await meal(userId);
      expect((await get("/start", session)).headers.get("location")).toBe(PRODUCT);
    });
  });

  it("stamps the marketing box only when it was ticked", async () => {
    const plain = await answerAll(undefined, ANSWERS);
    const plainSigned = await signIn("no-marketing", "google", undefined, plain);
    const plainConsent = await store.consentOf(await webUser(plainSigned));
    expect(plainConsent?.termsAcceptedAt).not.toBeNull();
    expect(plainConsent?.marketingConsentAt).toBeNull();

    const opted = await answerAll(undefined, ANSWERS);
    const optedSigned = await signIn("yes-marketing", "google", undefined, opted, true);
    const optedConsent = await store.consentOf(await webUser(optedSigned));
    expect(optedConsent?.marketingConsentAt).not.toBeNull();
  });

  it("lands a signed-up account on the country question, and stores only what was asked", async () => {
    const session = await answerAll(undefined, ANSWERS);
    const signed = await signIn("deferred-country", "google", undefined, session);
    // The callback's handoff: country is asked AFTER the account exists (S8), on its own screen.
    const asked = await get("/start/country", signed);
    expect(asked.status).toBe(200);
    const userId = await webUser(signed);
    expect((await store.getProfile(userId))!.country).toBeNull();
    const answered = await post("/start/country", { answer: "de" }, signed);
    expect(answered.status).toBe(303);
    expect((await store.getProfile(userId))!.country).toBe("de");
  });

  it("refuses a country value the screen never offered", async () => {
    const session = await answerAll(undefined, ANSWERS);
    const signed = await signIn("bad-country", "google", undefined, session);
    const res = await post("/start/country", { answer: "atlantis" }, signed);
    expect(res.status).toBe(200); // re-asked, not stored
    expect((await store.getProfile(await webUser(signed)))!.country).toBeNull();
  });

  it("serves the country screen to an anonymous account", async () => {
    // Country follows the plans now, not an identity: the walk stays anonymous end to end.
    const session = await answerAll(undefined, ANSWERS);
    const res = await get("/start/country", session);
    expect(res.status).toBe(200);
  });

  it("draws the board: the ask, the search, the flags, the preselect, Somewhere else last", async () => {
    const session = await answerAll(undefined, ANSWERS);
    const signed = await signIn("country-board", "google", "de", session);
    // The hint comes from the browser's own languages — so this GET says German.
    const html = await (await get("/start/country", signed, { "accept-language": "de" })).text();

    // The ask heads the page beside the app icon, as the iOS screen's QuestionHead draws it,
    // and the search is on top of the grid — the board's order.
    expect(html).toContain('class="say sayi"');
    expect(html.indexOf('class="srch"')).toBeLessThan(html.indexOf('class="opts"'));
    // Flags are drawn for real codes; the sentinel carries none.
    expect(html).toContain("🇩🇪");
    const other = html.slice(html.indexOf('value="other"'));
    expect(other).toContain("…");
    // `other` is last, and the resolved hint arrives preselected, in place — not re-ordered.
    const rendered = [...html.matchAll(/name="answer" value="([a-z]+)"/g)].map((m) => m[1]);
    expect(rendered.at(-1)).toBe("other");
    expect(rendered).toHaveLength(COUNTRY_CODES.length);
    expect(rendered).toContain("rs");
    expect(html).toContain('value="de" checked');
    // #4195: iOS Safari zooms a focused input whose computed font is under 16px and stays zoomed
    // after it, which is the "cards run past the right edge" the reporter saw after tapping Search.
    // The field therefore never computes below 16px; pinch zoom stays the user's own choice.
    expect(html).toMatch(/\.ob \.cty \.srch input \{[^}]*font-size: 16px/);
  });

  it("narrows the grid with ?q= for a browser without the one script", async () => {
    const session = await answerAll(undefined, ANSWERS);
    const signed = await signIn("country-search", "google", "en", session);
    const noHint = await (await get("/start/country", signed, { "accept-language": "en" })).text();
    expect(noHint.includes('name="answer" value="other" checked')).toBe(false);
    const ranked = await (await get("/start/country?q=Sudan&answer=ss", signed)).text();
    expect([...ranked.matchAll(/name="answer" value="([a-z]+)"/g)].map(m => m[1])).toEqual(["sd", "ss", "other"]);
    for (const answer of ["de", "us", "other"]) {
      const typo = await (await get("/start/country?q=Germny&answer=" + answer, signed)).text();
      expect([...typo.matchAll(/name="answer" value="([a-z]+)"/g)].map(m => m[1])).toEqual(["de", "other"]);
      expect(typo).not.toMatch(/name="answer" value="[^"]+" checked|type="hidden" name="answer"/);
    }
    const html = await (await get("/start/country?q=aus", signed)).text();
    const rendered = [...html.matchAll(/name="answer" value="([a-z]+)"/g)].map((m) => m[1]);
    expect(rendered).toContain("au");
    expect(rendered).not.toContain("de");
    // The sentinel always stays — it is the honest answer to a search that finds nothing.
    expect(rendered.at(-1)).toBe("other");

    // #4195 review: English is the search fallback in every locale, on the server and in the
    // script's row data — a German reader who types what the issue reporter typed still finds it.
    const german = await (await get("/start/country?q=serbia", signed, { "accept-language": "de" })).text();
    const germanRendered = [...german.matchAll(/type="radio" name="answer" value="([a-z]+)"/g)].map((m) => m[1]);
    expect(germanRendered).toEqual(["rs", "other"]);
    expect(german).toMatch(/value="rs"[^>]*data-search-en="[^"]*Serbia/);
  });

  // The account-split sentence this screen used to carry is gone (#2565): the iOS country step
  // asks the country and nothing else — no line under the list. The pick is the ink outline, not
  // a walk answer's accent tint.
  it.each(["apple", "google"] as const)(
    "asks only the country after a %s signup, with the pick ringed in ink",
    async (name) => {
      const session = await answerAll(undefined, ANSWERS);
      const signed = await signIn(`sub-${name}`, name, undefined, session);
      const html = await (await get("/start/country", signed)).text();
      expect(html).not.toContain("Sign in with");
      expect(html).not.toContain('class="note"');
      expect(html).toContain(".ob .cty .opt:has(input:checked) { background: var(--surface); box-shadow: 0 0 0 2px var(--ink);");
    },
  );
});

describe("chat on the web: photos", () => {
  it("logs a photographed meal, with its caption, and puts it in the thread", async () => {
    const { session, userId } = await onboarded();
    expect(await (await get("/start/chat", session)).text()).toContain('enctype="multipart/form-data"');

    const res = await upload([jpegBytes(1)], session, { caption: "with sauce" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/start/chat");
    expect((await day(deps, userId))!.meals).toHaveLength(1);
    const page = await (await get("/start/chat", session)).text();
    expect(page).toContain("with sauce");
    expect(page).toContain("kcal");
  });

  it("refuses anything that is not an image we can read, before the sample is charged", async () => {
    const { session, userId } = await onboarded();
    // No JPEG/PNG/WebP magic: what an iPhone on High Efficiency hands over, and what the provider
    // answers with a status that stays charged.
    const res = await upload([new Uint8Array(64).fill(9)], session, { type: "image/heic" });
    expect(res.headers.get("location")).toBe("/start/chat?notice=unsupported-image");
    expect((await day(deps, userId))!.meals).toHaveLength(0);
    // The sniff is in front of the charge: a file we cannot read costs the account nothing.
    expect(await store.countUserAnalyses(userId)).toBe(0);
    expect(await (await get("/start/chat?notice=unsupported-image", session)).text())
      .toContain(PAGE_COPY.chatRefusalImage);
  });

  it("refuses a submit with no file, and more angles than a meal may have", async () => {
    const { session, userId } = await onboarded();
    expect((await upload([], session)).headers.get("location")).toBe("/start/chat?notice=no-photo");
    const many = Array.from({ length: CONFIG.maxPhotosPerMeal + 1 }, (_, i) => jpegBytes(i + 1));
    expect((await upload(many, session)).headers.get("location")).toBe("/start/chat?notice=too-many");
    expect((await day(deps, userId))!.meals).toHaveLength(0);
  });

  it("refuses an upload larger than the configured cap before it is buffered", async () => {
    const { session } = await onboarded();
    const res = await handle(new Request("https://api.eait.fit/start/chat/photo", {
      method: "POST",
      headers: { cookie: session, "content-type": "multipart/form-data; boundary=x", "content-length": String(CONFIG.maxUploadBytes + 1) },
      body: "--x--",
    }));
    expect(res.headers.get("location")).toBe("/start/chat?notice=too-large");
  });

  it("refuses a chat POST that declares no length at all", async () => {
    // `Number(null)` is 0, so a chunked body passed the guard and reached `req.formData()` (#208).
    // The same call the Apple callback in this file already makes, and the notice is `too-large`
    // because it is the honest one: the size is unknown, so it cannot be allowed.
    const { session } = await onboarded();
    const res = await handle(new Request("https://api.eait.fit/start/chat/photo", {
      method: "POST",
      headers: { cookie: session, "content-type": "multipart/form-data; boundary=x" },
    }));
    expect(res.headers.get("location")).toBe("/start/chat?notice=too-large");
  });
});

describe("chat on the web: the way in", () => {
  it("still answers at its own route, for a finished account", async () => {
    const { session } = await onboarded();
    // Signing in again with a finished profile: the questions are done, so /q hands over to /plan.
    const q = await get("/start/q", session);
    expect(q.status).toBe(303);
    expect(q.headers.get("location")).toBe("/start/plan");
    // The chat link left the plan page with the old card (the board draws one way on: the
    // sign-up); the ROUTE is still the chat's, and a finished account still gets it.
    const res = await get("/start/chat", session);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain(PAGE_COPY.chatHeading);
  });
});

describe("chat on the web: what a notice may say", () => {
  it("ignores a notice code that is only a property of every object", async () => {
    const { session } = await onboarded();
    // A plain object literal inherits from Object.prototype, so a lookup on one of these returns a
    // function rather than undefined — and the page then renders whatever that is. The link is one
    // a stranger can hand somebody, so the miss has to be a miss.
    for (const key of ["constructor", "__proto__", "toString", "valueOf", "hasOwnProperty"]) {
      const res = await get(`/start/chat?notice=${encodeURIComponent(key)}`, session);
      expect(res.status).toBe(200);
      expect(await res.text()).not.toContain('class="notice"');
    }
  });

  it("does not render the retired identity-required notice", async () => {
    const { session } = await onboarded();
    const res = await get("/start/chat?notice=identity-required", session);
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain('class="notice"');
  });

  it("says which allowance ran out, because the server distinguishes them", async () => {
    router({ ...CONFIG, analysisRateLimitPerDay: 1 });
    const first = await onboarded();
    await post("/start/chat/say", { text: "how much protein?" }, first.session);
    // The ADDRESS limit: not this account's day, and saying so would be a lie to somebody on a
    // carrier network who has logged one meal.
    const address = await post("/start/chat/say", { text: "and yesterday?" }, first.session);
    expect(address.headers.get("location")).toBe("/start/chat?notice=cap-address");
    expect(await (await get("/start/chat?notice=cap-address", first.session)).text())
      .toContain(PAGE_COPY.chatRefusalNetwork);
  });

  it("refuses a photo on the address allowance before it buffers the upload", async () => {
    router({ ...CONFIG, analysisRateLimitPerDay: 1 });
    const { session } = await onboarded();
    await post("/start/chat/say", { text: "how much protein?" }, session);
    // An empty submit, which the parsed form would answer with `no-photo`. The allowance answering
    // first is what proves nothing was buffered to find that out.
    expect((await upload([], session)).headers.get("location")).toBe("/start/chat?notice=cap-address");
  });
});

describe("chat on the web: a turn that needs a meal in focus", () => {
  // This page never sends a `focusMealId` — there is no way to open a meal on it — so the engine's
  // `target-gone` cannot mean what it means in the app, where a meal vanished mid-turn. Here it can
  // only mean nothing was in focus, and the page must not claim a deletion that never happened.
  //
  // Reached with a stubbed router intent, which is the only way: the restriction that makes it
  // unreachable is a sentence in the prompt, not a schema, so a model that ignores it lands here.
  const routed = (r: unknown) => ({ ...demoPorts(), routeText: async () => r as never });

  it("says nothing is open to move, and does not claim the meal was deleted", async () => {
    router(CONFIG, PROVIDERS, routed({ intent: "redate", dayOffset: -1 }));
    const { session, userId } = await onboarded();

    const res = await post("/start/chat/say", { text: "that was yesterday" }, session);
    expect(res.headers.get("location")).toBe("/start/chat?notice=no-focus-redate");
    // The engine writes no line for it either, which is why the notice is the only thing the
    // person can be told: a silent reload is a submit that appears to have done nothing.
    expect(await store.chatBefore(userId, null, 10)).toEqual([]);
    const page = await (await get("/start/chat?notice=no-focus-redate", session)).text();
    expect(page).toContain(PAGE_COPY.chatNoFocusRedate);
    expect(page).not.toContain("deleted");
  });

  it("says something different about a correction, which is a different thing to be told", async () => {
    router(CONFIG, PROVIDERS, routed({ intent: "correction", analysis: { items: [] } }));
    const { session } = await onboarded();

    const res = await post("/start/chat/say", { text: "half the rice" }, session);
    expect(res.headers.get("location")).toBe("/start/chat?notice=no-focus-correction");
    expect(await (await get("/start/chat?notice=no-focus-correction", session)).text())
      .toContain(PAGE_COPY.chatNoFocusCorrection);
    expect(PAGE_COPY.chatNoFocusCorrection).not.toBe(PAGE_COPY.chatNoFocusRedate);
  });
});

describe("chat on the web: who said it", () => {
  it("names Calodex on his answers and nobody else — the app's own lines carry no name", async () => {
    const { session, userId } = await onboarded();
    await store.appendChat(userId, [
      { role: "assistant", kind: "text", text: "First one in. 612kcal." },
      { role: "user", kind: "text", text: "how much protein have I had?" },
      // S9: a coach answer is the coach's, and the page says so — the app's lines stay unlabelled.
      { role: "assistant", kind: "text", text: "About 40g so far.", speaker: "gabie" },
    ]);
    const page = await (await get("/start/chat", session)).text();
    expect(page).toContain('<p class="who">Calodex</p><p class="bubble">About 40g so far.</p>');
    expect(page).toContain('<p class="bubble">First one in. 612kcal.</p>');
    expect(page.match(/class="who"/g)).toHaveLength(1);
  });
});

describe("the web surface and the landing are one product", () => {
  it("and the application's own shell follows the same rule — light, never the OS's", async () => {
    // The APP's page is generated by a different process (`frontend/server/index.ts`), so the
    // check is on the shell it serves. #825's one rule covers both surfaces: the bundle's
    // stylesheet may not consult the OS either.
    const dir = mkdtempSync(join(tmpdir(), "eait-app-shell-"));
    try {
      writeFileSync(join(dir, "main.js"), "// bundle\n");
      const app = createWebApp({ bundlePath: new URL(`file://${join(dir, "main.js")}`) });
      const res = await app.fetch(new Request("https://app.eait.fit/"));
      expect(res.status).toBe(200);
      const page = await res.text();
      expect(page).not.toContain("prefers-color-scheme");
      // The same typeface, served by this origin's backend route.
      expect(page).toContain('font-family: "Montserrat"');
      expect(page).toContain("/start/assets/fonts/montserrat-latin.woff2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("draws its pages from the landing's own tokens and typeface", async () => {
    const { session } = await onboarded();
    const page = await (await get("/start/chat", session)).text();
    // The landing's palette, by variable name, rather than a second copy of the hexes.
    expect(page).toContain("--accent-ink:");
    expect(page).toContain('font-family: "Montserrat"');
    // Light unless somebody says otherwise, which is the landing's rule: the OS is not consulted.
    expect(page).not.toContain("prefers-color-scheme");
  });

  it("serves that typeface itself, cached, so the page loads nothing from anyone else", async () => {
    const res = await get("/start/assets/fonts/montserrat-latin.woff2");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("font/woff2");
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(10_000);
    // Every subset the pages declare is served — the five of them, and nothing beside them.
    for (const subset of ["latin-ext", "cyrillic", "cyrillic-ext", "vietnamese"]) {
      expect((await get(`/start/assets/fonts/montserrat-${subset}.woff2`)).status, subset).toBe(200);
    }
    expect((await get("/start/assets/fonts/montserrat-400.ttf")).status).toBe(404);
    // And the policy that allows it is same-origin only.
    const front = await get("/start");
    expect(front.headers.get("content-security-policy")).toContain("font-src 'self'");
  });

  it("serves the push test image as a PNG", async () => {
    const res = await get("/start/assets/img/push-test.png");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect([...new Uint8Array(await res.arrayBuffer()).slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("404s a name none of the asset routes ships — the allowlist, not the filesystem, answers", async () => {
    for (const path of [
      "/start/assets/img/nope.webp",
      "/start/assets/fonts/montserrat-italic.woff2",
    ]) {
      expect((await get(path)).status, path).toBe(404);
    }
  });
});

describe("signing out of this browser", () => {
  /** Sign in and finish, then hand back the cookie and a bearer minted from it. */
  const session = async (): Promise<{ cookie: string; bearer: string; userId: string }> => {
    const start = await post("/start/auth/google", { terms: "yes" });
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const res = await get(
      `/start/auth/google/callback?code=signout-subject&state=${encodeURIComponent(state)}`,
      cookieFrom(start, "eait_oauth"),
    );
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith("eait_web="))!.split(";")[0]!;
    const userId = (await store.userIdForToken(decodeURIComponent(cookie.split("=")[1]!)))!;
    // Country included: the walk asks it after the offer, and a session resuming an account that never
    // answered it lands back on that screen rather than past it.
    await store.patchProfile(userId, { onboarded_at: new Date().toISOString(), country: "de" });
    const bearer = (await (await post("/start/session/token", {}, cookie)).json() as { token: string }).token;
    return { cookie, bearer, userId };
  };

  it("revokes the session, so the next person at this browser is not the last one", async () => {
    // THE FAILURE THIS EXISTS FOR. The web app's Sign out cleared a variable in its own module and
    // nothing else: the HttpOnly cookie survived, so the very next press of "Sign in" answered
    // 303 → / and minted a fresh bearer from the SAME session. On a shared browser that is the next
    // person reading the last person's diary, having supplied no credential at all.
    router({ ...CONFIG }, undefined, undefined, true);
    const { cookie, bearer } = await session();

    const out = await post("/start/session/signout", {}, cookie);
    expect(out.status).toBe(200);
    // The cookie is cleared on the way out, so the browser stops presenting it.
    expect(out.headers.getSetCookie().some((c) => c.startsWith("eait_web=") && /Max-Age=0/.test(c))).toBe(true);

    // And the credential itself is dead, not merely forgotten by the page.
    expect(await store.userIdForToken(decodeURIComponent(cookie.split("=")[1]!))).toBeNull();
    // The bearer the page was holding dies with it — it is a second credential on the same session.
    expect(await store.userIdForToken(bearer)).toBeNull();

    // The front door no longer knows them: the questions, not a redirect into somebody's diary.
    const back = await get("/start", cookie);
    expect(back.status).toBe(200);
  });

  it("ends THIS browser only — the phone, a second browser and another account stay signed in (calodex_app#5534)", async () => {
    // THE REPRODUCTION. The You panel promises "Sign out of this browser" beside "Sign out
    // everywhere", and the route swept every token of the account: the phone in the person's
    // pocket was signed out by a click on the desktop.
    router({ ...CONFIG }, undefined, undefined, true);
    // Browser A, two tabs: one cookie, one bearer each.
    const a = await session();
    const tabA2 = ((await (await post("/start/session/token", {}, a.cookie)).json()) as { token: string }).token;
    expect(tabA2).not.toBe(a.bearer);
    // Browser B of the SAME account — the same identity signs in twice.
    const b = await session();
    expect(b.userId).toBe(a.userId);
    // The phone.
    const phone = await store.issueToken(a.userId);
    // A bearer this browser minted before the deploy knew parents: a lifetime, no parent.
    const legacy = await store.issueToken(a.userId, 3_600_000);
    // Another account entirely, in the same shape.
    const start = await post("/start/auth/google", { terms: "yes" });
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const res = await get(
      `/start/auth/google/callback?code=signout-other-subject&state=${encodeURIComponent(state)}`,
      cookieFrom(start, "eait_oauth"),
    );
    const otherCookie = res.headers.getSetCookie().find((c) => c.startsWith("eait_web="))!.split(";")[0]!;
    const otherUser = (await store.userIdForToken(decodeURIComponent(otherCookie.split("=")[1]!)))!;
    expect(otherUser).not.toBe(a.userId);
    const otherBearer = ((await (await post("/start/session/token", {}, otherCookie)).json()) as { token: string }).token;

    const out = await post("/start/session/signout", {}, a.cookie);
    expect(out.status).toBe(200);

    // Browser A is over: its cookie, both tabs' bearers, and the unmigrated legacy one.
    const tokenOf = (cookie: string) => decodeURIComponent(cookie.split("=")[1]!);
    expect(await store.userIdForToken(tokenOf(a.cookie))).toBeNull();
    expect(await store.userIdForToken(a.bearer)).toBeNull();
    expect(await store.userIdForToken(tabA2)).toBeNull();
    expect(await store.userIdForToken(legacy)).toBeNull();

    // Everything else lives.
    expect(await store.userIdForToken(phone)).toBe(a.userId);
    expect(await store.userIdForToken(tokenOf(b.cookie))).toBe(a.userId);
    expect(await store.userIdForToken(b.bearer)).toBe(a.userId);
    expect(await store.userIdForToken(tokenOf(otherCookie))).toBe(otherUser);
    expect(await store.userIdForToken(otherBearer)).toBe(otherUser);

    // A repeated sign-out — the double-click — answers without breaking anything still alive.
    const again = await post("/start/session/signout", {}, a.cookie);
    expect(again.status).toBe(200);
    expect(await store.userIdForToken(phone)).toBe(a.userId);
    expect(await store.userIdForToken(tokenOf(b.cookie))).toBe(a.userId);
  });

  it("signing in again on the same account ends the session it replaces — the provider callback (calodex_app#5534)", async () => {
    // THE GAP THE OLD SWEEP COVERED. The callback sets a NEW cookie and leaves the replaced one's
    // token — and every bearer minted from it — alive. A tab opened before the second sign-in
    // holds one of those bearers, so "Sign out of this browser" later leaves that tab signed in.
    router({ ...CONFIG }, undefined, undefined, true);
    const first = await signIn("resign-subject", "google");
    const userId = await webUser(first);
    // Tab 1, opened before the second sign-in, holds a bearer of the first session.
    const tab1 = ((await (await post("/start/session/token", {}, first)).json()) as { token: string }).token;
    const phone = await store.issueToken(userId);

    // The same browser signs in again on the SAME account, carrying its cookie through the flow.
    const second = await signIn("resign-subject", "google", undefined, first);
    expect(await webUser(second)).toBe(userId);

    // The replaced session is over: its cookie, and the bearer tab 1 was holding.
    expect(await store.userIdForToken(decodeURIComponent(first.split("=")[1]!))).toBeNull();
    expect(await store.userIdForToken(tab1)).toBeNull();

    // The NEW cookie was never revoked — the legacy rule cannot reach it, it carries no lifetime —
    // and it mints a bearer for the tab that asks.
    expect(await store.userIdForToken(decodeURIComponent(second.split("=")[1]!))).toBe(userId);
    const minted = await post("/start/session/token", {}, second);
    expect(minted.status).toBe(200);
    const tab2 = ((await minted.json()) as { token: string }).token;
    expect(tab2).not.toBe(tab1);

    // The phone lives throughout, untouched by anything the browser does to itself.
    expect(await store.userIdForToken(phone)).toBe(userId);

    // And signing out now leaves nothing of this browser alive.
    await post("/start/session/signout", {}, second);
    expect(await store.userIdForToken(decodeURIComponent(second.split("=")[1]!))).toBeNull();
    expect(await store.userIdForToken(tab2)).toBeNull();
    expect(await store.userIdForToken(phone)).toBe(userId);
  });

  it("signing in again on the same account ends the session it replaces — the email code (calodex_app#5534)", async () => {
    router({ ...CONFIG }, undefined, undefined, true);
    let code = "";
    deps.mail.sendSignInCode = async (_to, sent) => { code = sent; };
    const first = await signIn("resign-email-subject", "google");
    const userId = await webUser(first);
    const tab1 = ((await (await post("/start/session/token", {}, first)).json()) as { token: string }).token;
    const phone = await store.issueToken(userId);

    // The same browser, the same account, by mail this time.
    const kickoff = await post("/start/email", { terms: "yes" }, first);
    const emailc = cookieFrom(kickoff, "eait_emailc");
    const sent = await post("/start/email/address", { email: "resign@example.com" }, `${first}; ${emailc}`);
    expect(sent.status).toBe(303);
    const res = await post("/start/email/code", { code },
      `${first}; ${emailc}; ${cookieFrom(sent, "eait_email")}`);
    expect(res.status).toBe(303);
    const second = cookieFrom(res, "eait_web");
    expect(await webUser(second)).toBe(userId);

    // The replaced session is over, the new one works, the phone lives.
    expect(await store.userIdForToken(decodeURIComponent(first.split("=")[1]!))).toBeNull();
    expect(await store.userIdForToken(tab1)).toBeNull();
    expect(await store.userIdForToken(decodeURIComponent(second.split("=")[1]!))).toBe(userId);
    expect(await store.userIdForToken(phone)).toBe(userId);
  });

  it("signing up from an anonymous session ends the replaced session too (calodex_app#5534)", async () => {
    // The walk's own case: the questions ran on an account with no identity, a tab of it holds a
    // bearer, and the sign-up LINKS the identity onto that same account — no merge, nothing else
    // ending the first cookie's family. The reviewer pinned exactly this walk.
    router({ ...CONFIG }, undefined, undefined, true);
    const anon = await answerAll(undefined, ANSWERS);
    const userId = await webUser(anon);
    const tab1 = ((await (await post("/start/session/token", {}, anon)).json()) as { token: string }).token;
    const phone = await store.issueToken(userId);

    const signed = await signIn("anon-signup-subject", "google", undefined, anon);
    // The sign-up landed on the SAME account — the anonymous one, now with an identity.
    expect(await webUser(signed)).toBe(userId);

    // First cookie and first bearer dead, new cookie alive, phone alive throughout.
    expect(await store.userIdForToken(decodeURIComponent(anon.split("=")[1]!))).toBeNull();
    expect(await store.userIdForToken(tab1)).toBeNull();
    expect(await store.userIdForToken(decodeURIComponent(signed.split("=")[1]!))).toBe(userId);
    expect(await store.userIdForToken(phone)).toBe(userId);

    // And the sign-out after it leaves nothing of this browser, exactly as the review walked it.
    await post("/start/session/signout", {}, signed);
    expect(await store.userIdForToken(decodeURIComponent(signed.split("=")[1]!))).toBeNull();
    expect(await store.userIdForToken(phone)).toBe(userId);
  });

  it("a failed ending of the replaced session fails no sign-in — logged, and the cookie still lands (calodex_app#5534)", async () => {
    // The sweep is last and never fatal: the lesser evil is a tab that lives its idle hours, the
    // worse one a person who cannot sign in.
    router({ ...CONFIG }, undefined, undefined, true);
    const first = await signIn("resign-throwing-subject", "google");
    const userId = await webUser(first);
    const real = store.revokeBrowserSession.bind(store);
    store.revokeBrowserSession = async () => { throw new Error("db down"); };
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const second = await signIn("resign-throwing-subject", "google", undefined, first);
      // The sign-in succeeded and the new cookie is whole.
      expect(await webUser(second)).toBe(userId);
      expect(error.mock.calls.map((c) => String(c[0]))
        .some((l) => l.startsWith(`[eait] start: ending the replaced session failed, user ${userId}`))).toBe(true);
    } finally {
      error.mockRestore();
      store.revokeBrowserSession = real;
    }
  });

  it("a sign-in landing on ANOTHER account leaves the old session exactly as it was (calodex_app#5534)", async () => {
    // "Switched": the browser was signed in on one account and the sign-in lands on a second,
    // already-existing one. Nothing was replaced — the first account's session is not this
    // browser's sign-in to end, and a shared-browser sign-out of somebody else's session is the
    // bug's mirror image.
    router({ ...CONFIG }, undefined, undefined, true);
    const otherBrowser = await signIn("switch-target-subject", "google");
    const otherUser = await webUser(otherBrowser);

    const first = await signIn("switch-source-subject", "google");
    const ownUser = await webUser(first);
    expect(ownUser).not.toBe(otherUser);
    const tab1 = ((await (await post("/start/session/token", {}, first)).json()) as { token: string }).token;

    // The browser signs into the OTHER account.
    const landed = await signIn("switch-target-subject", "google", undefined, first);
    expect(await webUser(landed)).toBe(otherUser);

    // The old session is exactly as it was: cookie, bearer, both alive.
    expect(await store.userIdForToken(decodeURIComponent(first.split("=")[1]!))).toBe(ownUser);
    expect(await store.userIdForToken(tab1)).toBe(ownUser);
  });

  it("is a POST, like every other write on this surface", async () => {
    // A GET that ends a session is a session another site can end with an <img> tag.
    const { cookie } = await session();
    expect((await get("/start/session/signout", cookie)).status).not.toBe(200);
  });

  it("ends nothing for a request with no session, and answers a script in JSON rather than a redirect (#457)", async () => {
    // Called with `fetch` like the mint, so a 303 here is the same red line in the console.
    const res = await post("/start/session/signout", {}, "eait_web=not-a-session");
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(await res.json()).toEqual({ token: null });
    // Whatever the browser was presenting is not a session, so it stops presenting it.
    expect(res.headers.getSetCookie().some((c) => c.startsWith("eait_web=") && /Max-Age=0/.test(c))).toBe(true);
  });
});

describe("the funnel actually reaches the web application", () => {
  /** Sign in and finish onboarding, which is the state a returning person is in. */
  const onboarded = async (): Promise<string> => {
    const start = await post("/start/auth/google", { terms: "yes" });
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const res = await get(
      `/start/auth/google/callback?code=returning-subject&state=${encodeURIComponent(state)}`,
      cookieFrom(start, "eait_oauth"),
    );
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith("eait_web="))!.split(";")[0]!;
    const userId = (await store.userIdForToken(decodeURIComponent(cookie.split("=")[1]!)))!;
    await store.patchProfile(userId, { onboarded_at: new Date().toISOString(), country: "de" });
    return cookie;
  };

  it("sends a signed-in, onboarded browser to the diary instead of the questions again", async () => {
    // The whole reason this surface exists is to get somebody to the point of using the product.
    // Answering the questions a second time is not that, and it is what the front door did to
    // anybody who came back — because it renders before the session is ever read.
    router({ ...CONFIG }, undefined, undefined, true);
    const res = await get("/start", await onboarded());
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/");
  });

  it("does not send anybody to a diary that was never built", async () => {
    // `/` answers 404 on a deployment with no bundle — the resume goes to this surface's own
    // thread instead, the product it can actually serve.
    router({ ...CONFIG }, undefined, undefined, false);
    const res = await get("/start", await onboarded());
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/start/chat");
  });

  it("leaves somebody mid-onboarding where they were", async () => {
    // Signed in is not the same as finished. A half-answered profile has no plan behind it, so the
    // diary would be a screen of zeroes and no way back to the questions.
    router({ ...CONFIG }, undefined, undefined, true);
    const start = await post("/start/auth/google", { terms: "yes" });
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const cb = await get(
      `/start/auth/google/callback?code=halfway-subject&state=${encodeURIComponent(state)}`,
      cookieFrom(start, "eait_oauth"),
    );
    const cookie = cb.headers.getSetCookie().find((c) => c.startsWith("eait_web="))!.split(";")[0]!;
    const res = await get("/start", cookie);
    expect(res.headers.get("location")).not.toBe("/");
  });
});

describe("the plan page hands over to the product", () => {
  const planFor = async (webApp: boolean): Promise<string> => {
    router({ ...CONFIG }, undefined, undefined, webApp);
    const start = await post("/start/auth/google", { terms: "yes" });
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const cb = await get(
      `/start/auth/google/callback?code=plan-subject&state=${encodeURIComponent(state)}`,
      cookieFrom(start, "eait_oauth"),
    );
    const cookie = cb.headers.getSetCookie().find((c) => c.startsWith("eait_web="))!.split(";")[0]!;
    const userId = (await store.userIdForToken(decodeURIComponent(cookie.split("=")[1]!)))!;
    await store.patchProfile(userId, {
      sex: "female", birth_year: 1990, height_cm: 170, weight_kg: 70, target_weight_kg: 65,
      activity: "few", pace: "steady", goal: "lose", onboarded_at: new Date().toISOString(),
    });
    return await (await get("/start/plan", cookie)).text();
  };

  it("offers the anonymous tail first — no identity stands before a meal", async () => {
    // The plan's one way on is the offer. Sign-in is optional later, in Account; there is
    // no "get the app" and no meal link beside it.
    const html = await planFor(true);
    expect(html).toContain('href="/start/offer"');
  });

  it("links no chat from the plan — the walk's own next step is the only door (#499's routes still serve)", async () => {
    const withApp = await planFor(true);
    expect(withApp).not.toContain('href="/start/chat"');
    expect(withApp).not.toContain('href="/#/chat"');
    expect(await planFor(false)).not.toContain('href="/start/chat"');
  });
});

describe("handing the browser's own JavaScript a bearer", () => {
  /** Sign in for real and return the session cookie, because that is the only way to get one. */
  const signedIn = async (): Promise<string> => {
    const start = await post("/start/auth/google", { terms: "yes" });
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const res = await get(
      `/start/auth/google/callback?code=bearer-subject&state=${encodeURIComponent(state)}`,
      cookieFrom(start, "eait_oauth"),
    );
    return res.headers.getSetCookie().find((c) => c.startsWith("eait_web="))!.split(";")[0]!;
  };

  it("mints a SECOND token rather than handing over the cookie's own", async () => {
    // #407. The bundle needs a bearer, and the session cookie is HttpOnly precisely so script
    // cannot read it. Minting a separate token means the cookie's value never enters JavaScript and
    // the two can be revoked independently.
    const cookie = await signedIn();
    const res = await post("/start/session/token", {}, cookie);
    expect(res.status).toBe(200);
    const body = await res.json() as { token: string };
    expect(body.token).toBeTruthy();
    expect(cookie).not.toContain(body.token);
    // And it addresses the same account.
    const cookieToken = decodeURIComponent(cookie.split("=")[1]!);
    expect(await store.userIdForToken(body.token))
      .toBe((await store.userIdForToken(cookieToken))!);
  });

  it("is in the body and never in a URL", async () => {
    // docs/WEB_ONBOARDING.md refuses a bearer secret in a URL: it lands in history, in a Referer
    // and in every log between here and the browser.
    const res = await post("/start/session/token", {}, await signedIn());
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  it("mints an anonymous SPA bearer whose unpaid photo scan is subscription-required, never identity-required", async () => {
    // The regression #3752 names: the bearer is minted before any identity exists, and the cap
    // judge treats the anonymous account like any other unpaid account — the paywall, not a sign-in wall.
    const cookie = await answerAll(undefined, ANSWERS);
    const userId = await webUser(cookie);
    await store.setFreeAnalyses(userId, 0);
    const bearer = (await (await post("/start/session/token", {}, cookie)).json() as { token: string }).token;
    const jpeg = new Uint8Array(64).fill(7);
    jpeg[0] = 0xff; jpeg[1] = 0xd8;
    const form = new FormData();
    form.append("photo", new File([jpeg], "meal.jpg", { type: "image/jpeg" }));
    const res = await handle(new Request(`https://api.eait.fit${ROUTES.photo}`, {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-length": "1024" },
      body: form,
    }));
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ error: "subscription-required" });
  });

  it("gives nothing to a request with no session, and says so in JSON rather than a redirect (#457)", async () => {
    // `api.ts` asks this with `fetch` on every page load, `redirect: "manual"`. A 303 is not
    // followed, and Chrome records its target as a failed request — a red line in every anonymous
    // visitor's console. A 401 is no better: Chrome logs "Failed to load resource" for that. A 200
    // whose body says there is no session logs nothing (all three measured in Chrome, 2026-09-10).
    for (const cookie of [undefined, "eait_web=not-a-session"]) {
      const res = await post("/start/session/token", {}, cookie);
      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.json()).toEqual({ token: null });
    }
  });

  it("is a POST, so SameSite=Lax is what guards it", async () => {
    // A cross-site GET navigation carries a Lax cookie and a cross-site POST does not. Every write
    // on this surface is a POST for that reason, and minting a credential is a write.
    const res = await get("/start/session/token", await signedIn());
    expect(res.status).not.toBe(200);
  });

  it("gives it a lifetime of hours, while the session behind it keeps the phone's months", async () => {
    // #407's remaining half. The two credentials on one session are not the same kind of thing:
    // the cookie is HttpOnly and a browser holds it, the bearer sits in a closure that this page
    // re-fills from that cookie on every load. Six idle months is what a phone's Keychain needs;
    // handing the same lifetime to a token minted per page view leaves a working credential for
    // every tab anybody ever opened, on the origin that also serves the admin.
    let clock = Date.parse("2026-09-09T09:00:00Z");
    router({ ...CONFIG }, undefined, undefined, false, { now: () => clock });
    const cookie = await signedIn();
    const bearer = (await (await post("/start/session/token", {}, cookie)).json() as { token: string }).token;
    const cookieToken = decodeURIComponent(cookie.split("=")[1]!);
    expect(await store.userIdForToken(bearer)).not.toBeNull();

    // Past the bearer's lifetime and nowhere near the session's.
    clock += BROWSER_SESSION_TTL_MS + 1_000;

    expect(await store.userIdForToken(bearer)).toBeNull();
    // The session itself is untouched, which is what makes the expiry invisible: the page asks
    // again and gets another one.
    expect(await store.userIdForToken(cookieToken)).not.toBeNull();
    expect((await post("/start/session/token", {}, cookie)).status).toBe(200);
  });
});

describe("Sign in with Apple, in both places (#476)", () => {
  // ── THE SUBJECT IS THE ACCOUNT. THE AUDIENCE IS NOT. ────────────────────────────────────────
  //
  // The app authorises as its BUNDLE ID and a browser as the SERVICE ID — Apple's design, not
  // ours, and the reason `config.ts` insists the Service ID appears in `appleAudiences` BESIDE the
  // bundle id rather than instead of it. Two audiences, one `sub`, and the person expects one
  // diary.
  //
  // Nothing in the identity path reads `aud`: `verify.ts` checks it and then returns
  // `{ provider, subject }`, and `identities` is keyed `(provider, subject)`. These say so from
  // both directions rather than leaving it to be inferred from that — the day somebody adds the
  // audience to the identity key to "separate the surfaces", every web sign-in becomes a second
  // account holding none of the person's meals.

  /** The app's own route, as `lib/api.ts` calls it. */
  const nativeSignIn = (subject: string, bearer?: string, email?: string) =>
    handle(new Request("https://api.eait.fit/v1/auth/apple", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify({ idToken: `ok:apple:${subject}${email ? `:${email}` : ""}`, terms: true }),
    }));

  /** The browser's, through the real front door: authorize, then the callback with its state. */
  const webSignIn = async (subject: string, email?: string): Promise<string> => {
    const start = await post("/start/auth/apple", { terms: "yes" });
    const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const code = `${subject}${email ? `:${email}` : ""}`;
    const res = await get(
      `/start/auth/apple/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
      cookieFrom(start, "eait_oauth"),
    );
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith("eait_web="))!;
    return decodeURIComponent(cookie.split(";")[0]!.split("=")[1]!);
  };

  beforeEach(() => { router(CONFIG); });

  it("lands the app and the browser on the SAME account, in that order", async () => {
    const subject = "apple-both-places";
    const app = await nativeSignIn(subject).then((r) => r.json()) as { userId: string; outcome: string };
    expect(app.outcome).toBe("created");

    const web = await webSignIn(subject);
    expect(await store.userIdForToken(web)).toBe(app.userId);
  });

  it("and in the other order, because whichever came first is the account", async () => {
    const subject = "apple-browser-first";
    const web = await webSignIn(subject);
    const first = (await store.userIdForToken(web))!;

    const app = await nativeSignIn(subject).then((r) => r.json()) as { userId: string; outcome: string };
    expect(app.userId).toBe(first);
    // Not `created`: the account already existed, and a returning user links nothing.
    expect(app.outcome).toBe("switched");
  });

  it("adds no second identity, whichever surface signs in again", async () => {
    const subject = "apple-one-identity";
    const app = await nativeSignIn(subject).then((r) => r.json()) as { userId: string };
    await webSignIn(subject);
    await nativeSignIn(subject);

    const linked = await store.listIdentities(app.userId);
    expect(linked.filter((i) => i.provider === "apple")).toHaveLength(1);
  });

  it("keeps the anonymous account's meals when the browser is not where it started", async () => {
    // The app is where somebody logs meals anonymously, so the merge is the app's path — signing in
    // there carries the diary onto the Apple account. The browser then reaches that same account
    // rather than a second empty one, which is the whole of what "both places" has to mean.
    const anon = await handle(new Request("https://api.eait.fit/v1/auth/device", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en" }),
    })).then((r) => r.json()) as { token: string; userId: string };

    const linkedIn = await nativeSignIn("apple-merge-subject", anon.token)
      .then((r) => r.json()) as { userId: string; outcome: string };
    expect(linkedIn.outcome).toBe("linked");
    expect(linkedIn.userId).toBe(anon.userId);

    const web = await webSignIn("apple-merge-subject");
    expect(await store.userIdForToken(web)).toBe(anon.userId);
  });

  it("joins on the subject when the two surfaces carry two DIFFERENT addresses", async () => {
    // THE PRIVATE RELAY IS NOT AN IDENTITY. Somebody who picks "Hide My Email" gets a relay address
    // rather than their own, and Apple mints it per client — so the app (authorising as the bundle
    // id) and a browser (authorising as the Service ID) can legitimately arrive with two addresses
    // for one person. An identity keyed on the address, or a lookup that fell back to it when the
    // subject missed, would make that TWO accounts holding half a diary each, indistinguishable
    // afterwards from two real people.
    //
    // The addresses below are as far apart as they can be — a real one and a relay — and the only
    // thing the two sign-ins share is the `sub`. One row is the assertion.
    const subject = "apple-hide-my-email";
    const app = await nativeSignIn(subject, undefined, "person@example.com")
      .then((r) => r.json()) as { userId: string; outcome: string };
    expect(app.outcome).toBe("created");

    const web = await webSignIn(subject, "9q7zx3k2m1@privaterelay.appleid.com");
    expect(await store.userIdForToken(web)).toBe(app.userId);
    // And no second identity was created to hold the second address.
    expect(await store.listIdentities(app.userId)).toHaveLength(1);
  });

  it("is offered on the page whenever its four settings are set, beside Google", async () => {
    // The browser half is dark in production for one reason and it is configuration, not code:
    // `webProviders()` registers Apple only when all four are non-empty. This is the assertion that
    // the code half is finished — a host that sets them gets the button, on the sign-up screen,
    // which is where the provider buttons live (S8).
    const html = await (await get("/start/signup")).text();
    expect(html).toContain("/start/auth/apple");
    expect(html).toContain("Continue with Apple");
  });
});

describe("the origin the browser is sent back to", () => {
  it("is the web origin, not the API's", async () => {
    // #406. The redirect_uri is where the provider returns the person, so it belongs to whichever
    // host is serving them — and that is no longer the host the confirmation emails point at.
    router({ ...CONFIG, publicWebUrl: "https://app.eait.fit" });
    const res = await handle(new Request("https://app.eait.fit/start/auth/google", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded", "content-length": "9",
      },
      body: "terms=yes",
    }));
    const to = new URL(res.headers.get("location")!);
    expect(to.searchParams.get("redirect_uri"))
      .toBe("https://app.eait.fit/start/auth/google/callback");
  });

  it("falls back to the API's origin, so a host that never sets it is unchanged", async () => {
    router({ ...CONFIG, publicWebUrl: "" });
    const res = await handle(new Request("https://api.eait.fit/start/auth/google", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded", "content-length": "9",
      },
      body: "terms=yes",
    }));
    const to = new URL(res.headers.get("location")!);
    expect(to.searchParams.get("redirect_uri"))
      .toBe("https://api.eait.fit/start/auth/google/callback");
  });
});

describe("the web surface's other hosts (#995)", () => {
  // A second domain pointed at the same deployment: `PUBLIC_WEB_URL` stays the canonical origin
  // every link names, but a browser arriving on a listed alias is SERVED there — its kickoff, its
  // callback and its consent answer all belong to the host it asked for.
  const ALIAS = "https://app.calodex.app";
  const ALIASED: Config = {
    ...CONFIG,
    publicWebUrl: "https://app.eait.fit",
    publicWebAliases: [ALIAS, "https://calodex.example"],
  };

  /** The `post` helper on a host that is not `api.eait.fit`. */
  const postAt = (origin: string, path: string, form: Record<string, string>, headers: Record<string, string> = {}) => {
    const body = new URLSearchParams(form).toString();
    return handle(new Request(`${origin}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "content-length": String(new TextEncoder().encode(body).length),
        ...headers,
      },
      body,
    }));
  };

  it("serves /start on a listed alias, and still 301s a host nobody configured", async () => {
    router(ALIASED);
    for (const host of [ALIAS, "https://calodex.example", "https://app.eait.fit"]) {
      // And under it: the guard is `isStartPath`, so a page mid-flow answers the same way.
      for (const path of ["/start", "/start/signup"]) {
        expect((await handle(new Request(`${host}${path}`, { redirect: "manual" }))).status).toBe(200);
      }
    }
    const res = await handle(new Request("https://squatter.example/start?ref=abc", { redirect: "manual" }));
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe("https://app.eait.fit/start?ref=abc");
    expect((await handle(new Request("https://squatter.example/start/signup", { redirect: "manual" }))).status).toBe(301);
  });

  it("still names the primary when the request lands on neither it nor an alias", async () => {
    // POSTs are never bounced (the provider callbacks are POSTs), so a kickoff arriving on the API
    // host is SERVED there — and `webOrigin` must then answer `publicWebUrl`, not the request's
    // own host, or the redirect_uri the provider is sent fails against the one registered.
    router(ALIASED);
    const res = await postAt("https://api.eait.fit", "/start/auth/google", { terms: "yes" });
    expect(res.status).toBe(303);
    const to = new URL(res.headers.get("location")!);
    expect(to.searchParams.get("redirect_uri")).toBe("https://app.eait.fit/start/auth/google/callback");
  });

  it.each(["apple", "google"] as const)(
    "builds %s's redirect_uri from the alias the browser asked for",
    async (name) => {
      router(ALIASED);
      const res = await postAt(ALIAS, `/start/auth/${name}`, { terms: "yes" });
      expect(res.status).toBe(303);
      const to = new URL(res.headers.get("location")!);
      expect(to.searchParams.get("redirect_uri")).toBe(`${ALIAS}/start/auth/${name}/callback`);
    },
  );

  it("takes the consent banner's answer on an alias, and refuses a foreign origin there", async () => {
    router(ALIASED);
    const ok = await postAt(ALIAS, "/start/consent", { choice: "accept", back: "/start" }, { origin: ALIAS });
    expect(ok.headers.getSetCookie().filter((c) => c.startsWith("eait_consent=accept"))).toHaveLength(1);
    const refused = await postAt(ALIAS, "/start/consent", { choice: "accept", back: "/start" }, { origin: "https://evil.example" });
    expect(refused.headers.getSetCookie().filter((c) => c.startsWith("eait_consent="))).toEqual([]);
  });
});

describe("a sign-in button is only drawn where it can complete", () => {
  /** No `publicApiUrl`, so the origin is the request's own — which is how a laptop runs. */
  const atOrigin = (origin: string, path: string) =>
    handle(new Request(`${origin}${path}`, { redirect: "manual" }));

  it("drops Apple on an origin Apple refuses, and keeps Google on loopback", async () => {
    router({ ...CONFIG, publicApiUrl: "" });
    const page = await (await atOrigin("http://localhost:8787", "/start/signup")).text();
    // Apple wants https on a domain it can resolve; Google takes http on loopback.
    expect(page).not.toContain("Continue with Apple");
    expect(page).toContain("Continue with Google");
    // And the routes of the provider that cannot work answer 404, like one never configured.
    expect((await atOrigin("http://localhost:8787", "/start/auth/apple")).status).toBe(404);
    expect((await atOrigin("http://localhost:8787", "/start/auth/google")).status).toBe(303);
  });

  it("drops Google too on a LAN name, which Google refuses over http", async () => {
    router({ ...CONFIG, publicApiUrl: "" });
    // Both gone leaves email, and with no mailer either the surface is gone: 404.
    const page = await (await atOrigin("http://home-ubuntu:8807", "/start/signup")).text();
    expect(page).not.toContain("Continue with Google");
    expect(page).toContain("Continue with email");
    router({ ...CONFIG, publicApiUrl: "", mailProvider: "off" });
    expect((await atOrigin("http://home-ubuntu:8807", "/start")).status).toBe(404);
  });

  it("offers both once the origin is https", async () => {
    router({ ...CONFIG, publicApiUrl: "" });
    const page = await (await atOrigin("https://api.eait.fit", "/start/signup")).text();
    expect(page).toContain("Continue with Apple");
    expect(page).toContain("Continue with Google");
  });
});

describe("a demo server signs somebody in on a laptop", () => {
  /** What `index.ts` builds under `--demo`: this process serves both ends of the flow. */
  const localProviders = {
    apple: { ...PROVIDERS.apple!, local: true },
    google: { ...PROVIDERS.google!, local: true },
  };

  it("offers both providers on an origin Apple and Google would refuse", async () => {
    // The whole point of a demo provider: Google is not in this flow, so Google's rule about http
    // is not the rule that applies. Without the exemption a demo server showed no buttons at all.
    router({ ...CONFIG, publicApiUrl: "" }, localProviders);
    const page = await (await handle(new Request("http://localhost:8787/start/signup"))).text();
    expect(page).toContain("Continue with Apple");
    expect(page).toContain("Continue with Google");
    expect((await handle(new Request("http://localhost:8787/start/auth/apple"))).status).toBe(303);
  });
});

describe("Connect Telegram", () => {
  const BOT = "eait_test_bot";

  /** A signed-in, onboarded browser session. */
  const onboarded = async (): Promise<string> => {
    const session = await signIn(`tg-${crypto.randomUUID()}`);
    await answerAll(session, ANSWERS);
    return session;
  };

  it("is not on the plan, and is not a route, while the connector is off", async () => {
    const session = await onboarded();
    expect(await (await get("/start/plan", session)).text()).not.toContain("/start/telegram");
    expect((await post("/start/telegram", {}, session)).status).toBe(404);
  });

  it("mints a code at the tap and sends the browser to the bot with it, for this account only", async () => {
    router({ ...CONFIG, telegramBotUsername: BOT });
    const session = await onboarded();

    const res = await post("/start/telegram", {}, session);
    expect(res.status).toBe(303);
    const to = new URL(res.headers.get("location")!);
    expect(`${to.origin}${to.pathname}`).toBe(`https://t.me/${BOT}`);
    const code = to.searchParams.get("start")!;
    // Telegram's deep-link payload alphabet: A-Z, a-z, 0-9, _ and -, at most 64.
    expect(code).toMatch(/^[A-Za-z0-9_-]{1,64}$/);

    // The code is this account's, and spending it is what the bot's `/start <code>` does.
    expect(await linkTelegram(deps, code, "7000000002")).toBe("linked");
    expect(await store.userIdForIdentity("telegram", "7000000002")).toBe(await webUser(session));
  });

  it("lets the browser follow that redirect: the page's form-action names t.me", async () => {
    // A form's redirect is checked against `form-action` too. With 'self' alone the button is
    // pressed and the browser silently refuses to go anywhere.
    router({ ...CONFIG, telegramBotUsername: BOT });
    const session = await onboarded();
    const csp = (await get("/start/plan", session)).headers.get("content-security-policy")!;
    expect(csp).toMatch(/form-action 'self' https:\/\/t\.me(;|$)/);
  });

  it("needs the session, like every other write here", async () => {
    router({ ...CONFIG, telegramBotUsername: BOT });
    const res = await post("/start/telegram", {});
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/start");
  });
});

// ── Onboarding, driven to the end in every language ───────────────────────────────────────────
//
// WHY THE FULL WALK, when `onboarding-content.test.ts` already proves every table is complete.
// Because completeness of a table has never been the failure mode here. Twice in this branch the
// tables were right and the SCREEN was English: `signInWithProvider` wrote `"en"` into the account
// whatever the browser asked for, and `TREND_PERIODS` held plain strings no check could see. Both
// were invisible to a data test and obvious in a rendered page.
//
// This drives the real handler, question by question, in each of them — which is the same thing
// `language.pw.ts` does in a browser for German alone, at a cost only the in-process version affords.

describe("the whole onboarding flow, in every language the app speaks", () => {
  for (const lang of LANGS) {
    it(`asks and answers in ${lang} (${LANG_LABEL[lang]}) from the first question past the sign-up to the country`, async () => {
      // THE S8 WALK ITSELF: no sign-in first — the questions run on the session account that the
      // first answer makes, the plan leads to the consent screen, Apple or Google attaches to
      // THAT account, and the deferred country question is the last thing before the product.
      const content = onboardingContentFor(lang);
      const headers = { "accept-language": lang };

      const seen: string[] = [];
      let cookie: string | undefined;
      let next = "/start/q";
      for (let i = 0; i < 40; i++) {
        const page = await get(next, cookie, headers);
        if (page.status === 303) break;
        const html = await page.text();
        const match = html.match(/name="prompt" value="([a-z_]+)"/);
        if (match === null) {
          // An interstitial (`?show=baseline` / `?show=prelim`): its Continue is a link, not a form.
          const href = html.match(/<a[^>]*class="cta[^"]*"[^>]*href="([^"]+)"/)?.[1]
            ?? html.match(/<a[^>]*href="([^"]+)"[^>]*class="cta[^"]*"/)?.[1];
          if (href === undefined) throw new Error("a page with neither a prompt nor a continue");
          // Board 10b: one card, burn then the pace in care blue then eat (#2512).
          if (lang === "en" && next.includes("show=prelim")) {
            expect(html.match(/class="card plc"/g)?.length).toBe(1);
            expect(html).toMatch(/You burn.*class="plg care".*You eat/s);
            expect(html).not.toContain(`class="card brow"`);
          }
          // The BMI band is formatted, not typed: German writes the tenth with a comma (#2518).
          if (lang === "de" && html.includes(`class="bm-w"`)) expect(html).toContain(`<div class="bm-w">25–29,9</div>`);
          next = href.replace(/&amp;/g, "&");
          continue;
        }
        const id = match[1]!;
        seen.push(id);

        // EVERY page, not just the last: the bug this replaces was a German welcome followed by
        // English questions, which any single-page assertion would have passed.
        expect(html, `${lang}.${id} did not declare its language`)
          .toContain(`<html lang="${lang}"`);
        // The ask, in that language's own words. Compared on its LONGEST placeholder-free run:
        // `{loseTail}`, `{floor}` and friends are substituted before the page is written, so the
        // stored sentence is not the rendered one — but the words around the hole are.
        const screen = content.screens.find((x) => x.id === screenForStep(id as never));
        // The pace question is named for the goal (#3192): the walk answers "lose".
        const ask = id === "pace" ? content.pace.heading?.lose : screen?.asks[id as keyof typeof screen.asks]?.lines[0];
        if (ask) {
          const fixed = ask.split(/\{\w+\}/).reduce((a, b) => (b.length > a.length ? b : a), "");
          expect(html, `${lang}.${id} did not ask in ${lang}`).toContain(escape(fixed));
        }

        const action = html.match(/action="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&") ?? "/start/q";
        const res = await post(action, { prompt: id, answer: ANSWERS[id]! }, cookie, headers);
        // The first answer mints the session account — keep its cookie.
        const set = res.headers.getSetCookie().find((c) => c.startsWith("eait_web="));
        if (set) cookie = set.split(";")[0]!;
        // Follow the redirect like a browser: it names the next page — a `?show=` card, or the
        // next question with its `?asked=` marks, which are the walk's memory of diet/medical.
        next = res.headers.get("location") ?? "/start/q";
        // The completing post leaves the walk — `/start/plan` — and what follows is not a question.
        if (!next.startsWith("/start/q")) break;
      }

      // Country is NOT a walk question (S8) — it waits for the sign-up below.
      expect(seen, lang).not.toContain("country");
      expect(seen.at(-1), lang).toBe("medical");

      // The plan, then the consent screen — in the language the questions were answered in,
      // which the first answer wrote into the session account.
      const plan = await get("/start/plan", cookie);
      expect(plan.status, lang).toBe(200);
      const planHtml = await plan.text();
      expect(planHtml, lang).toContain(`<html lang="${lang}"`);
      // The cards are the plan copy's own, in the asked language.
      expect(planHtml, lang).toContain(escape(planCopyFor(lang).everyDay));
      const signup = await get("/start/signup", cookie);
      const signupHtml = await signup.text();
      expect(signupHtml, `${lang}.signup`).toContain(`<html lang="${lang}"`);
      // Arriving from the plan, the heading is iOS's "Save your plan" (#2565).
      expect(signupHtml, `${lang}.signup heading`).toContain(escape(onboardingContentFor(lang).signup.heading));
      expect(signupHtml, `${lang}.signup line`).toContain(escape(onboardingContentFor(lang).signup.line));
      expect(signupHtml, `${lang}.signup email`).toContain(escape(signupCopyFor(lang).continueEmail));
      // The consent line names both documents, in the language's own words — the placeholders a
      // translation could have dropped.
      expect(signupHtml, `${lang}.signup terms`).toContain(escape(signupCopyFor(lang).termsLink));
      expect(signupHtml, `${lang}.signup privacy`).toContain(escape(signupCopyFor(lang).privacyLink));

      // Sign up — the identity attaches to the account the answers already live on (S8).
      // Read BEFORE it: the sign-in mints a new cookie and ends the session it replaces
      // (calodex_app#5534), so the walk's cookie answers nothing afterwards — the browser itself
      // never presents it again either, since the callback's Set-Cookie is what it carries now.
      const answeredOn = await webUser(cookie!);
      const signed = await signIn(`web-${lang}`, "google", lang, cookie);
      expect(await webUser(signed), lang).toBe(answeredOn);

      // The sign-up's handoff is the deferred country question, in the account's own language.
      const countryPage = await get("/start/country", signed, headers);
      expect(countryPage.status, lang).toBe(200);
      const countryHtml = await countryPage.text();
      expect(countryHtml, `${lang}.country`).toContain(`<html lang="${lang}"`);

      // THE COUNTRY CHIPS, on their own screen now. Every one of them, by the name CLDR gives it
      // in THIS language — so a client rendering the code, or falling back to English, fails here
      // and names the language it failed in.
      const countryScreen = content.screens.find((x) => x.id === "country")!;
      const ask = countryScreen.asks.country!.lines[0]!;
      const fixed = ask.split(/\{\w+\}/).reduce((a, b) => (b.length > a.length ? b : a), "");
      expect(countryHtml, `${lang}.country did not ask in ${lang}`).toContain(escape(fixed));
      for (const code of COUNTRY_CODES) {
        const label = code === "other"
          ? screenOptions(content, "country").other!.label
          : countryLabel(code, lang);
        expect(countryHtml, `${lang}: no chip reading "${label}" (${code})`)
          .toContain(escape(label));
      }
      // The reader's own alphabet, `other` last — except the resolved pick, which iOS pins
      // to the top of the grid, checked, ahead of the alphabetical rest (#2565).
      // `resolveCountry` is the same call the page made, so the two can never disagree.
      const hinted = resolveCountry({ languages: [lang] }).country;
      const rendered = [...countryHtml.matchAll(/name="answer" value="([a-z]+)"/g)].map((m) => m[1]);
      const offered = [...countryOptions(lang)];
      const pinned = hinted !== null && hinted !== "other" && offered.includes(hinted)
        ? [hinted, ...offered.filter((c) => c !== hinted)] : offered;
      expect(rendered, lang).toEqual(pinned);
      const checked = countryHtml.match(/name="answer" value="([a-z]+)" checked/)?.[1];
      expect(checked, `${lang}.country hint`).toBe(hinted === "other" ? undefined : hinted);

      // Answering it is the end of the flow: the account carries the language and the country,
      // and the handoff is the product itself.
      const done = await post("/start/country", { answer: "de" }, signed, headers);
      expect(done.status, lang).toBe(303);
      const profile = (await store.getProfile(await webUser(signed)))!;
      expect(profile.lang, lang).toBe(lang);
      expect(profile.country, lang).toBe("de");
      expect(profile.onboarded_at, lang).not.toBeNull();
    });
  }

  it("renders a different country list to a German reader than to a Russian one", async () => {
    // The guard against every language passing because every language is English. Two languages,
    // the same countries, and neither the names nor the order may match — on the post-sign-up
    // screen, which is where the question lives now (S8). The account's language is what the
    // page renders in — it is set here directly because the renderer is what is under test.
    const de = await signedUp("web-order-de");
    const ru = await signedUp("web-order-ru", "apple");
    await store.patchProfile(de.userId, { country: null, lang: "de" });
    await store.patchProfile(ru.userId, { country: null, lang: "ru" });
    const deHtml = await (await get("/start/country", de.session)).text();
    const ruHtml = await (await get("/start/country", ru.session)).text();
    expect(deHtml).toContain("Vereinigtes Königreich");
    expect(ruHtml).toContain("Великобритания");
    expect(deHtml).not.toContain("Великобритания");
    expect(ruHtml).not.toContain("Vereinigtes");
    const order = (html: string) =>
      [...html.matchAll(/name="answer" value="([a-z]+)"/g)].map((m) => m[1]);
    expect(order(deHtml)).not.toEqual(order(ruHtml));
  });
});

describe("the counter and Back (#53)", () => {
  /** Walk the open questions, recording each page's "Question N of M". */
  // A British browser: its region answers the country, which is never asked — the case whose total
  // changed between the first question and the second, because only the first request resolved it.
  const BRITISH = { "accept-language": "en-GB,en;q=0.9" };
  async function walk(session: string, answers: Record<string, string | string[]>) {
    // The progress a question shows is the one continuous bar; `lit` is how far it is filled.
    const fill = (html: string): number => Number(html.match(/class="dash"[^>]*><i style="--from:[\d.]+%;--to:([\d.]+)%/)?.[1] ?? NaN);
    const seen: { lit: number; id: string }[] = [];
    // Follow the redirect like a browser: a POST can name a `?show=` card, and the `?asked=` marks
    // it appends are the walk's memory of diet/medical — losing either stalls on the same page.
    let next = "/start/q";
    for (let i = 0; i < 40; i++) {
      const page = await get(next, session, BRITISH);
      if (page.status === 303) return seen;
      const html = await page.text();
      const m = html.match(/name="prompt" value="([a-z_]+)"/);
      if (m === null) {
        // An interstitial: its Continue is a link, and its dash counts too.
        seen.push({ lit: fill(html), id: "(card)" });
        const href = html.match(/<a[^>]*class="cta[^"]*"[^>]*href="([^"]+)"/)?.[1]
          ?? html.match(/<a[^>]*href="([^"]+)"[^>]*class="cta[^"]*"/)?.[1];
        if (href === undefined) throw new Error("a page with neither a prompt nor a continue");
        next = href.replace(/&amp;/g, "&");
        continue;
      }
      const id = m[1]!;
      seen.push({ lit: fill(html), id });
      const action = html.match(/action="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&") ?? "/start/q";
      const res = await post(action, { prompt: id, answer: answers[id]! }, session);
      next = res.headers.get("location") ?? "/start/q";
      // The completing post leaves the walk — `/start/plan` — and what follows is not a question.
      if (!next.startsWith("/start/q")) return seen;
    }
    throw new Error("onboarding did not finish");
  }

  for (const goal of ["lose", "gain"] as const) {
    it(`fills the dash forward from the first question to the last on the ${goal} path`, async () => {
      const session = await signIn(`counter-${goal}`, "google", BRITISH["accept-language"]);
      const seen = await walk(session, {
        ...ANSWERS, goal, target_weight_kg: goal === "gain" ? "90" : "70",
      });
      // The bar never shrinks.
      const lit = seen.map((s) => s.lit);
      expect(lit.every(Number.isFinite)).toBe(true);
      expect([...lit].sort((a, b) => a - b)).toEqual(lit);
      expect(lit.at(-1)!).toBeGreaterThan(lit[0]!);
    });
  }

  it("never shrinks the bar on the maintain path", async () => {
    const seen = await walk(
      await signIn("counter-maintain", "google", BRITISH["accept-language"]), { ...ANSWERS, goal: "maintain" });
    const lit = seen.map((s) => s.lit);
    expect([...lit].sort((a, b) => a - b)).toEqual(lit);
  });

  it("puts Back on every question: the first to the welcome, the rest to the one before", async () => {
    const session = await signIn("back-links");
    expect(await (await get("/start/q", session)).text()).toContain('class="wback" href="/start"');
    await post("/start/q", { prompt: "goal", answer: "lose" }, session);
    expect(await (await get("/start/q", session)).text())
      .toContain('href="/start/q?edit=goal"');
  });

  it("re-shows an answered question with its answer chosen, and a changed answer is written", async () => {
    const session = await signIn("back-edit");
    await post("/start/q", { prompt: "goal", answer: "lose" }, session);
    await post("/start/q", { prompt: "sex", answer: "female" }, session);
    await post("/start/q", { prompt: "birth_year", answer: "34" }, session);
    const sex = await (await get("/start/q?edit=sex", session)).text();
    expect(sex).toContain('name="prompt" value="sex"');
    expect(sex).toMatch(/value="female"[^>]*checked/);
    const age = await (await get("/start/q?edit=birth_year", session)).text();
    expect(age).toMatch(/name="answer"[^>]*value="34"/);

    const res = await post("/start/q", { prompt: "sex", answer: "male" }, session);
    expect(res.headers.get("location")).toBe("/start/q");
    const userId = await webUser(session);
    expect((await store.getProfile(userId))!.sex).toBe("male");
    // …and the walk resumes where it was.
    expect(await (await get("/start/q", session)).text()).toContain('name="prompt" value="height_cm"');
  });

  it("bounces every show that is not the next beat — an unknown id, or a card not due yet", async () => {
    const session = await signIn("show-refuse");
    // Nothing answered: both cards sit AFTER the open question (goal), and "nope" is no beat at
    // all — each redirects into the walk rather than serving.
    for (const bad of ["nope", "baseline", "prelim"]) {
      const res = await get(`/start/q?show=${bad}`, session);
      expect(res.status, bad).toBe(303);
      expect(res.headers.get("location"), bad).toBe("/start/q");
    }
    // Mid-walk, with questions still open, a card is not due either.
    await post("/start/q", { prompt: "goal", answer: "lose" }, session);
    const early = await get("/start/q?show=baseline", session);
    expect(early.status).toBe(303);
    expect(early.headers.get("location")).toBe("/start/q");
  });

  it("'none' clears the medical tags picked before it — the row it ticked wins by meaning", async () => {
    const session = await signIn("medical-none-clears");
    await walkTo(session, "medical");
    const picked = await post("/start/q", { prompt: "medical", answer: ["ldl"] }, session);
    expect(picked.status).toBe(303);
    expect((await store.getProfile(await webUser(session)))!.restrictions)
      .toEqual(expect.arrayContaining(["ldl"]));
    // Back into the question (#53's edit), tick "none of these" — a no-script browser could
    // send it beside a real tag, and the only honest read of both is none. `medical` is a view
    // of `restrictions`: the walk is complete, so the edit draws the question itself, which is the
    // same place a Back lands.
    const edit = await get("/start/q?edit=medical", session);
    expect(edit.status).toBe(200);
    const res = await post("/start/q", { prompt: "medical", answer: ["ldl", "none"] }, session);
    expect(res.status).toBe(303);
    const p = (await store.getProfile(await webUser(session)))!;
    // The diet tag survives; every medical tag is gone.
    expect(p.restrictions).toEqual(["mediterranean"]);
  });

  it("refuses to edit a question not yet answered, or one that does not exist", async () => {
    const session = await signIn("back-refuse");
    await post("/start/q", { prompt: "goal", answer: "lose" }, session);
    for (const id of ["height_cm", "nope"]) {
      const res = await get(`/start/q?edit=${id}`, session);
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe("/start/q");
    }
    // A POST for a question past the open one is still dropped.
    await post("/start/q", { prompt: "height_cm", answer: "170" }, session);
    expect((await store.getProfile(await webUser(session)))!.height_cm).toBeNull();
  });

  it("labels a number field, keeps a refused value, and ties the refusal to the field", async () => {
    const session = await signIn("field-error");
    for (const id of ["goal", "sex", "birth_year"]) await post("/start/q", { prompt: id, answer: ANSWERS[id]! }, session);
    const page = await (await get("/start/q", session)).text();
    expect(page).toMatch(/<label class="lab" for="answer">[^<]+<\/label>/);
    expect(page).toMatch(/<h1 class="q">[^<]+<\/h1>/);
    const refused = await (await post("/start/q", { prompt: "height_cm", answer: "9" }, session)).text();
    expect(refused).toMatch(/id="answer"[^>]*value="9"[^>]*aria-invalid="true" aria-describedby="answer-error"/);
    expect(refused).toContain('id="answer-error"');
  });
});


// ── Refer a friend (#899): the invite page, `/start?ref=`, and the step after the country ──────
describe("refer a friend", () => {
  const SAFARI = { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1" };
  const LISTING = "https://apps.apple.com/app/id0000000000";
  const codeOf = async (userId: string) => (await store.referralOf(userId))!.code;
  const opens = async () => (await store.referralStats({ from: null, to: null }, CONFIG.timezone)).days.reduce((n, d) => n + d.opened, 0);

  it("serves the invite page, counting a person's open and not a preview's", async () => {
    router({ ...CONFIG, appStoreUrl: LISTING, landingUrl: "https://eait.fit" });
    const referrer = await store.createUser("en");
    const code = await codeOf(referrer);
    const res = await get(`/r/${code.toLowerCase()}`, undefined, SAFARI);
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page).toContain(escape(PAGE_COPY.inviteHeading));
    expect(page).toContain(`href="${LISTING}?ct=referral"`);
    expect(page).not.toContain("data-copy");
    expect(page).toContain(`href="/start?ref=${code}"`);
    // No "copied for the app" line: the app has no step to paste it into (#3222).
    expect(page).not.toContain('class="note"');
    // It sets nothing and is no one's session.
    expect(res.headers.getSetCookie()).toEqual([]);
    await get(`/r/${code}`, undefined, { "user-agent": "facebookexternalhit/1.1" });
    await handle(new Request(`https://api.eait.fit/r/${code}`, { method: "HEAD", headers: SAFARI }));
    expect(await opens()).toBe(1);
  });

  // #998: prod's listing already carries `pt` and `ct=landing` — the link SETS `ct` to `referral`
  // rather than appending a second one, and every other param survives.
  it("replaces a listing's own ct with referral, keeping its other params", async () => {
    router({ ...CONFIG, appStoreUrl: "https://apps.apple.com/app/id0000000000?pt=129345617&ct=landing", landingUrl: "https://eait.fit" });
    const code = await codeOf(await store.createUser("en"));
    const page = await (await get(`/r/${code}`, undefined, SAFARI)).text();
    const href = new URL(/href="([^"]*apps\.apple\.com[^"]*)"/.exec(page)![1]!.replaceAll("&amp;", "&"));
    expect(href.searchParams.getAll("ct")).toEqual(["referral"]);
    expect(href.searchParams.get("pt")).toBe("129345617");
  });

  // #600 review: the page needs no login, so what it WRITES is bounded per address — past the
  // allowance it still renders and counts nothing.
  it("counts opens only within the per-address allowance, and still serves the page past it", async () => {
    router({ ...CONFIG, linesRateLimitPerHour: 2 });
    const code = await codeOf(await store.createUser("en"));
    for (let i = 0; i < 4; i++) expect((await get(`/r/${code}`, undefined, SAFARI)).status).toBe(200);
    expect(await opens()).toBe(2);
  });

  // #998: a hand-built Config never went through `loadConfig`'s `httpsUrl`, so a value that does
  // not parse reaches the route — the page still renders, with no app button, rather than a 500.
  it("draws no app button, and does not 500, on a listing that does not parse", async () => {
    router({ ...CONFIG, appStoreUrl: "https://x:99999", landingUrl: "https://eait.fit" });
    const code = await codeOf(await store.createUser("en"));
    const res = await get(`/r/${code}`, undefined, SAFARI);
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain("apps.apple.com");
  });

  it("draws no app button where the host names no listing, and 404s a path that holds no code", async () => {
    const page = await (await get("/r/K7M2QD", undefined, SAFARI)).text();
    expect(page).not.toContain("ct=referral");
    expect(page).toContain(PAGE_COPY.inviteWeb);
    expect((await get("/r/not-a-code", undefined, SAFARI)).status).toBe(404);
    expect(await opens()).toBe(0);
  });

  it("draws the web link on an instance with email and no provider, and not with neither", async () => {
    router(CONFIG, {});
    expect(await (await get("/r/K7M2QD", undefined, SAFARI)).text()).toContain("/start?ref=K7M2QD");
    router({ ...CONFIG, mailProvider: "off" }, {});
    expect(await (await get("/r/K7M2QD", undefined, SAFARI)).text()).not.toContain("/start?ref=");
  });

  // ieat-app#3154: a browser sends no brand header, so every page is the default brand's, and no
  // page may restate the old name in its words, its title or a placeholder.
  it("names no eait anywhere a person reads it, on any page of the walk", async () => {
    const readable = (html: string): string =>
      html.replace(/<style\b[\s\S]*?<\/style[^>]*>|<script\b[\s\S]*?<\/script[^>]*>|<!--[\s\S]*?--!?>|<svg\b[\s\S]*?<\/svg[^>]*>/gi, " ")
        .replace(/<[^>]*?\b(?:placeholder|aria-label|alt|title|value)="([^"]*)"[^>]*>/g, " $1 ")
        .replace(/<[^>]+>/g, " ");
    const code = await codeOf(await store.createUser("en"));
    const pages: string[] = [await (await get("/start")).text(), await (await get(`/r/${code}`, undefined, SAFARI)).text()];
    const session = await answerAll(undefined, ANSWERS, pages);
    const signed = await signIn("brand-walk", "google", undefined, session);
    pages.push(await (await get("/start/country", signed)).text());
    await post("/start/country", { answer: "de" }, signed);
    expect(pages.length).toBeGreaterThan(6);
    const left = pages.map(readable).flatMap((t) => t.match(/.{0,40}\beait\b.{0,40}/gi) ?? []);
    expect(left).toEqual([]);
  });

  it("carries ?ref= through the walk and applies it silently at the country — no step is asked (#3195)", async () => {
    const referrer = await store.createUser("en");
    const code = await codeOf(referrer);
    const door = await get(`/start?ref=${code.toLowerCase()}`);
    const ref = cookieFrom(door, "eait_ref");
    expect(ref).toBe(`eait_ref=${code}`);
    expect(door.headers.getSetCookie().find((c) => c.startsWith("eait_ref="))).toContain("HttpOnly");

    const session = await answerAll(undefined, ANSWERS);
    const signed = await signIn("ref-walk", "google", undefined, session);
    const country = await post("/start/country", { answer: "de" }, `${signed}; ${ref}`);
    expect(country.headers.get("location")).toBe("/start/chat");
    expect(country.headers.getSetCookie().some((c) => c.startsWith("eait_ref=;"))).toBe(true);
    const userId = await webUser(signed);
    expect((await store.referralOf(userId))!.applied).toBe(true);
    expect(await store.bonusUntil(userId)).not.toBeNull();
  });

  it("a code that cannot be applied right now never stands between a person and the checkout (calodex_app#4899)", async () => {
    router({ ...CONFIG, webPaywall: { ...CONFIG.webPaywall, yearlyCheckoutUrl: "https://pay.example/y?u={userId}" } });
    const code = await codeOf(await store.createUser("en"));
    const userId = await store.createUser("en");
    await store.patchProfile(userId, { onboarded_at: new Date().toISOString() });
    const session = `eait_web=${await store.issueToken(userId)}`;
    store.redeemReferral = async () => { throw new Error("db down"); };
    const out = await get("/start/checkout?plan=yearly", `${session}; eait_ref=${code}`);
    expect(out.headers.get("location")).toBe(`https://pay.example/y?u=${userId}`);
    // Kept, so the next step can still apply it.
    expect(out.headers.getSetCookie().some((c) => c.startsWith("eait_ref=;"))).toBe(false);
  });

  it("applies the friend's link on the way to the checkout, so a purchase with no trial keeps both weeks (calodex_app#4899)", async () => {
    router({ ...CONFIG, webPaywall: { ...PAYWALL, yearlyCheckoutUrl: "https://pay.example/y?u={userId}" } });
    const referrer = await store.createUser("en");
    const code = await codeOf(referrer);
    const userId = await store.createUser("en");
    await store.patchProfile(userId, { onboarded_at: new Date().toISOString() });
    const session = `eait_web=${await store.issueToken(userId)}`;
    const out = await get("/start/checkout?plan=yearly", `${session}; eait_ref=${code}`);
    expect(out.headers.get("location")).toBe(`https://pay.example/y?u=${userId}`);
    expect(out.headers.getSetCookie().some((c) => c.startsWith("eait_ref=;"))).toBe(true);
    expect((await store.referralOf(userId))!.applied).toBe(true);
    // The payment lands after the code: the friend's unused week waits in the bank behind the paid
    // year, the friend counts, and the referrer is rewarded.
    const purchaseAt = new Date(Date.now() + 1000).toISOString();
    expect(await store.putEntitlement(userId, {
      expiresAt: new Date(Date.now() + 365 * 86_400_000).toISOString(), productId: "yearly", eventAt: purchaseAt, trial: false,
    })).toBe(true);
    expect(await store.bankedDays(userId)).toBe(7);
    expect(await store.bonusUntil(userId)).toBeNull();
    expect(await store.grantReferralWeek(userId, purchaseAt, 7, "tx-e1", "otx-e1")).toBe(true);
    expect(await store.bonusUntil(referrer)).not.toBeNull();
  });

  it("a walk with no ?ref= goes from the country straight to the product (#3195)", async () => {
    const session = await answerAll(undefined, ANSWERS);
    const signed = await signIn("no-ref-walk", "google", undefined, session);
    const country = await post("/start/country", { answer: "de" }, signed);
    expect(country.headers.get("location")).toBe("/start/chat");
    expect((await store.referralOf(await webUser(signed)))!.applied).toBe(false);
  });


  it("spends the referral allowance on a silent redemption, because the code is a guessed credential", async () => {
    router({ ...CONFIG, authRateLimitPerHour: 1 });
    const referrer = await store.createUser("en");
    const code = await codeOf(referrer);
    const onboardedSession = async () => {
      const userId = await store.createUser("en");
      await store.patchProfile(userId, { onboarded_at: new Date().toISOString() });
      return `eait_web=${await store.issueToken(userId)}`;
    };
    const first = await onboardedSession();
    const second = await onboardedSession();

    await post("/start/country", { answer: "de" }, `${first}; eait_ref=${code}`);
    await post("/start/country", { answer: "de" }, `${second}; eait_ref=${code}`);

    expect((await store.referralOf(await webUser(first)))!.applied).toBe(true);
    expect((await store.referralOf(await webUser(second)))!.applied).toBe(false);
  });

  it("applies the friend's credit when the sign-in allowance is already exhausted", async () => {
    router({ ...CONFIG, authRateLimitPerHour: 1 });
    const referrer = await store.createUser("en");
    const code = await codeOf(referrer);
    // The one sign-in allowance is spent before the walk's country answer arrives — the shared-NAT
    // case calodex_app#3883 names. It must say nothing about the referral bucket.
    await signIn("auth-spender", "google");

    const userId = await store.createUser("en");
    await store.patchProfile(userId, { onboarded_at: new Date().toISOString() });
    const session = `eait_web=${await store.issueToken(userId)}`;
    const country = await post("/start/country", { answer: "de" }, `${session}; eait_ref=${code}`);

    expect(country.status).toBe(303);
    expect((await store.referralOf(userId))!.applied).toBe(true);
    expect(await store.bonusUntil(userId)).not.toBeNull();
  });

  it("shares the referral allowance with the API's redeem route", async () => {
    router({ ...CONFIG, authRateLimitPerHour: 1 });
    const referrer = await store.createUser("en");
    const code = await codeOf(referrer);
    const apiUser = await store.createUser("en");
    await store.patchProfile(apiUser, { onboarded_at: new Date().toISOString() });
    const bearer = await store.issueToken(apiUser);
    const redeemed = await handle(new Request(`https://api.eait.fit${ROUTES.referralRedeem}`, {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      body: JSON.stringify({ code }),
    }));
    expect(redeemed.status).toBe(200);

    const webUserId = await store.createUser("en");
    await store.patchProfile(webUserId, { onboarded_at: new Date().toISOString() });
    const session = `eait_web=${await store.issueToken(webUserId)}`;
    await post("/start/country", { answer: "de" }, `${session}; eait_ref=${code}`);

    expect((await store.referralOf(apiUser))!.applied).toBe(true);
    expect((await store.referralOf(webUserId))!.applied).toBe(false);
  });


  it("only redirects old links to it: before the country, onward; after it, into the product", async () => {
    const session = await answerAll(undefined, ANSWERS);
    expect((await get("/start/referral", session)).headers.get("location")).toBe("/start/country");
    const signed = await signIn("ref-early", "google", undefined, session);
    expect((await get("/start/referral", signed)).headers.get("location")).toBe("/start/country");
    await post("/start/country", { answer: "de" }, signed);
    expect((await get("/start/referral", signed)).headers.get("location")).toBe("/start/chat");
    expect((await post("/start/referral", { code: "K7M2QD" }, signed)).headers.get("location")).toBe("/start/chat");
  });
});

describe("the uploaded welcome plate per country (calodex_app#4321)", () => {
  const plateOf = (ch: string, kcal: number) => ({ photo: ch.repeat(64), kcal, proteinG: 31, carbsG: 44, fatG: 22 });
  const de = plateOf("d", 512);
  const th = plateOf("e", 640);
  const src = (p: { photo: string }) => `/api/v1/onboarding/assets/${p.photo}`;

  const seed = async () => {
    for (const p of [de, th]) await store.putTemplateAsset(p.photo, "image/webp", new Uint8Array([1]));
    const content = structuredClone(DEFAULT_ONBOARDING_CONTENT);
    content.welcome.plates = { de, th };
    expect((await saveOnboardingContent(deps, content, "en")).ok).toBe(true);
  };
  beforeEach(seed);

  it("draws the visitor's own country on the /start welcome, with that plate's alt", async () => {
    for (const [tag, plate] of [["en-DE", de], ["en-TH", th], ["en-Latn-DE", de]] as const) {
      const html = await (await get("/start", undefined, { "accept-language": tag })).text();
      expect(html).toContain(`url(&quot;${src(plate)}&quot;)`);
      expect(html).toContain(`aria-label="${welcomePlateAlt(plate, "en")}"`);
    }
    const other = await (await get("/start", undefined, { "accept-language": "en-US" })).text();
    expect(other).not.toContain("onboarding/assets");
  });

  it("serves the app its ?region= plate without the map, in an experiment arm too", async () => {
    const served = async (region: string) => {
      const token = await store.issueToken(await store.createUser("en"));
      const res = await handle(new Request(`https://api.eait.fit${ROUTES.onboarding}?lang=en&region=${region}`, {
        headers: { authorization: `Bearer ${token}` },
      }));
      return ((await res.json()) as { content: { welcome: Record<string, unknown> } }).content.welcome;
    };
    const experiment = await createOnboardingExperiment(deps, "admin", "en");
    await addOnboardingVariant(deps, experiment.id);
    const arm = structuredClone(DEFAULT_ONBOARDING_CONTENT);
    arm.welcome.cta = "Arm";
    arm.welcome.plate = th;
    expect((await saveOnboardingVariant(deps, experiment.id, 1, arm)).ok).toBe(true);
    await setOnboardingExperiment(deps, experiment.id, { weights: [0, 1] });
    await saveSwitch(deps, "onboarding.experiments", true, "admin");
    expect((await startOnboardingExperiment(deps, experiment.id)).ok).toBe(true);

    const welcome = await served("DE");
    expect(welcome.cta).toBe("Arm");
    expect(welcome.plate).toEqual(de);
    expect(welcome.plates).toBeUndefined();
    expect((await served("US")).plate).toBeUndefined();
  });

  it("draws the same plate on the offer page", async () => {
    router({ ...CONFIG, webPaywall: PAYWALL });
    await seed(); // a new router is a new store
    const session = await signIn("plate-web", "google", "en-DE");
    await answerAll(session, ANSWERS);
    const html = await (await get("/start/offer", session, { "accept-language": "en-DE" })).text();
    expect(html).toContain(`src="${src(de)}"`);
    expect(html).toContain(welcomePlateAlt(de, "en"));
  });

  it("sends the browser app's paywall the same plate on the profile", async () => {
    const userId = await webUser(await signIn("plate-spa", "google", "en-TH"));
    const token = await store.issueToken(userId);
    const body = await (await handle(new Request(`https://api.eait.fit${ROUTES.profile}`, {
      headers: { authorization: `Bearer ${token}`, "accept-language": "en-TH" },
    }))).json() as { welcomePlate?: unknown };
    expect(body.welcomePlate).toEqual(th);
  });
});

describe("the bundled plate per country (calodex_app#4321)", () => {
  const img = (file: string) => `/start/assets/img/${file}`;

  it("draws the country's bundled dish on the /start welcome, else the French toast", async () => {
    const toast = WELCOME_PLATES["french-toast"];
    for (const [tag, file, kcal] of [["en-DE", "plate-de.webp", 890], ["en-BR", "plate-br.webp", 870], ["en-TH", "plate-th.webp", 710], ["en-US", "frenchtoast.webp", toast.kcal], ["en", "frenchtoast.webp", toast.kcal]] as const) {
      const html = await (await get("/start", undefined, { "accept-language": tag })).text();
      expect(html).toContain(`url(&quot;${img(file)}&quot;)`);
      expect(html).toContain(`${kcal} kcal"`);
      expect((await get(img(file))).status).toBe(200);
    }
  });

  it("draws it on the offer page and names it on the browser app's profile", async () => {
    router({ ...CONFIG, webPaywall: PAYWALL });
    const session = await signIn("bundled-web", "google", "en-DE");
    await answerAll(session, ANSWERS);
    const html = await (await get("/start/offer", session, { "accept-language": "en-DE" })).text();
    expect(html).toContain(`src="${img("plate-de.webp")}"`);
    const token = await store.issueToken(await webUser(session));
    const profile = async (tag: string) => (await (await handle(new Request(`https://api.eait.fit${ROUTES.profile}`, {
      headers: { authorization: `Bearer ${token}`, "accept-language": tag },
    }))).json()) as { welcomeImage?: string };
    expect((await profile("en-DE")).welcomeImage).toBe("cordon-bleu");
    expect((await profile("en-US")).welcomeImage).toBeUndefined();
  });

  it("gives an assigned account its arm's hero on the paywalls, and enrols nobody there", async () => {
    const experiment = await createOnboardingExperiment(deps, "admin", "en");
    await addOnboardingVariant(deps, experiment.id);
    const arm = structuredClone(DEFAULT_ONBOARDING_CONTENT);
    arm.welcome.image = "grain-bowl";
    expect((await saveOnboardingVariant(deps, experiment.id, 1, arm)).ok).toBe(true);
    await setOnboardingExperiment(deps, experiment.id, { weights: [0, 1] });
    await saveSwitch(deps, "onboarding.experiments", true, "admin");
    expect((await startOnboardingExperiment(deps, experiment.id)).ok).toBe(true);
    const token = await store.issueToken(await webUser(await signIn("armed-web", "google", "en-DE")));
    const get_ = async (path: string) => (await (await handle(new Request(`https://api.eait.fit${path}`, {
      headers: { authorization: `Bearer ${token}`, "accept-language": "en-DE" },
    }))).json()) as { welcomeImage?: string };

    expect((await get_(ROUTES.profile)).welcomeImage).toBe("cordon-bleu");
    expect(await store.onboardingAssignments(experiment.id)).toEqual([]);
    await get_(`${ROUTES.onboarding}?lang=en&region=DE`);
    expect((await get_(ROUTES.profile)).welcomeImage).toBe("grain-bowl");
  });

  it("draws an ordered arm's plate on the /start offer and the web app's profile, which walk an order", async () => {
    router({ ...CONFIG, webPaywall: PAYWALL });
    const experiment = await createOnboardingExperiment(deps, "admin", "en");
    await addOnboardingVariant(deps, experiment.id);
    const arm = structuredClone(DEFAULT_ONBOARDING_CONTENT);
    arm.welcome.image = "grain-bowl";
    expect((await saveOnboardingVariant(deps, experiment.id, 1, arm)).ok).toBe(true);
    const order = ["welcome", "goal", "sex", "age", "height", "weight", "activity", "baseline", "target", "pace",
      "counted", "barrier", "situation", "medical", "diet", "summary"];
    expect(await saveOnboardingVariantOrder(deps, experiment.id, 1, order)).toEqual({ ok: true });
    await setOnboardingExperiment(deps, experiment.id, { weights: [0, 1] });
    await saveSwitch(deps, "onboarding.experiments", true, "admin");
    expect((await startOnboardingExperiment(deps, experiment.id)).ok).toBe(true);
    const session = await signIn("ordered-web", "google", "en-DE");
    await answerAll(session, ANSWERS);
    expect(await store.onboardingAssignments(experiment.id)).toHaveLength(1);

    const html = await (await get("/start/offer", session, { "accept-language": "en-DE" })).text();
    expect(html).toContain(`src="${img("hero.webp")}"`);
    const token = await store.issueToken(await webUser(session));
    const profile = (await (await handle(new Request(`https://api.eait.fit${ROUTES.profile}`, {
      headers: { authorization: `Bearer ${token}`, "accept-language": "en-DE" },
    }))).json()) as { welcomeImage?: string };
    expect(profile.welcomeImage).toBe("grain-bowl");
  });

  it("draws control's plate on the paywalls for a client the arm's welcome was not served to", async () => {
    const experiment = await createOnboardingExperiment(deps, "admin", "en");
    await addOnboardingVariant(deps, experiment.id);
    const arm = structuredClone(DEFAULT_ONBOARDING_CONTENT);
    arm.welcome.image = "grain-bowl";
    // A plate the arm kept from an older live copy: the welcome never draws it (#2857).
    await store.putTemplateAsset("a".repeat(64), "image/webp", new Uint8Array([1]));
    arm.welcome.plate = { photo: "a".repeat(64), kcal: 100, proteinG: 1, carbsG: 2, fatG: 3 };
    expect((await saveOnboardingVariant(deps, experiment.id, 1, arm)).ok).toBe(true);
    expect((await saveOnboardingVariantFirstVerdict(deps, experiment.id, 1, "own-meal")).ok).toBe(true);
    await setOnboardingExperiment(deps, experiment.id, { rules: { surfaces: ["app"] }, weights: [0, 1] });
    await saveSwitch(deps, "onboarding.experiments", true, "admin");
    expect((await startOnboardingExperiment(deps, experiment.id)).ok).toBe(true);
    const token = await store.issueToken(await webUser(await signIn("verdict-web", "google", "en-DE")));
    const get_ = async (path: string) => (await (await handle(new Request(`https://api.eait.fit${path}`, {
      headers: { authorization: `Bearer ${token}`, "accept-language": "en-US" },
    }))).json()) as { welcomeImage?: string; welcomePlate?: unknown };
    await get_(`${ROUTES.onboarding}?lang=en&region=DE&order=${ONBOARDING_ORDER_VERSION}&verdict=${FIRST_VERDICT_VERSION}`);

    // The device region outranks Accept-Language, so the paywall reads the welcome's country.
    expect((await get_(`${ROUTES.profile}?region=DE`)).welcomeImage).toBe("cordon-bleu");
    const armed = await get_(`${ROUTES.profile}?region=DE&verdict=${FIRST_VERDICT_VERSION}`);
    expect(armed.welcomeImage).toBe("grain-bowl");
    expect(armed.welcomePlate).toBeUndefined();
  });
});

describe("the welcome language picker (kirmalyshev-org/calodex_app#3898)", () => {
  const hrefs = { q: "/start/q", signup: "/start/signup" };

  it("is markup in the page top bar, never inside the demo phone", () => {
    const html = frontDoor(DEFAULT_ONBOARDING_CONTENT, hrefs, "en");
    const top = html.indexOf('<div class="wtop">');
    const chip = html.indexOf('<details class="wlang">');
    const center = html.indexOf('<div class="wcenter">');
    expect(top).toBeGreaterThanOrEqual(0);
    expect(chip).toBeGreaterThan(top);
    expect(chip).toBeLessThan(center);
  });
});

describe("a welcome that hides its lines (ieat-app#2756)", () => {
  const hrefs = { q: "/start/q", signup: "/start/signup" };

  it("renders no heading, no empty subline, no reserved gap", () => {
    const content = structuredClone(DEFAULT_ONBOARDING_CONTENT);
    content.welcome.lines = [];
    const html = frontDoor(content, hrefs, "en");
    expect(html).not.toContain("<h1");
    expect(html).not.toContain('class="wsub"');
    expect(html).toContain("Get started");

    content.welcome.lines = ["", "Only this one."];
    const withSub = frontDoor(content, hrefs, "en");
    expect(withSub).not.toContain("<h1");
    expect(withSub.match(/class="wsub"/g)).toHaveLength(1);
  });

  it("say() heads the last line that says something and drops the hidden ones", () => {
    expect(say(["Lead.", ""])).toContain("Lead.");
    expect(say(["Lead.", ""])).not.toContain("qsub");
    const html = say(["Lead.", "", "Real question?"]);
    expect(html).toContain("Real question?");
    expect(html.match(/class="qsub"/g)).toHaveLength(1);
  });
});

describe("the web funnel (ieat-app#3196)", () => {
  // The funnel rows are written without the page waiting: read them once the complete row is in and
  // two reads in a row agree.
  const settledRows = async (userId: string) => {
    const read = async () => (await store.adminOnboardingFlow({ userId, range: { from: null, to: null } })).rows[0]?.events ?? [];
    let last = await read();
    for (let i = 0; i < 200; i++) {
      await Bun.sleep(10);
      const next = await read();
      if (next.length === last.length && next.some((e) => e.action === "complete")) return next;
      last = next;
    }
    return last;
  };

  it("records what the app records, stamped surface web, through the app's engine function", async () => {
    const session = await answerAll(undefined, ANSWERS);
    const userId = await webUser(session);
    const events = await settledRows(userId);
    expect(events.every((e) => e.context.surface === "web" && e.context.lang === "en")).toBe(true);
    // The first answer creates the account, so goal has no view: there was nobody to own it. The rows
    // are written without the page waiting, so two in one millisecond come back in either order.
    expect(events.filter((e) => e.place === "goal")).toMatchObject([{ action: "answer", field: "goal", value: "lose" }]);
    expect(events.filter((e) => e.action === "view").length).toBeGreaterThan(3);
    // Numbers are answered, never valued — the engine's privacy rule holds on this surface too.
    expect(events.find((e) => e.field === "weight_kg")).toMatchObject({ action: "answer", value: null });
    expect(events.filter((e) => e.action === "complete")).toMatchObject([{ place: "summary" }]);
    expect(new Set(events.map((e) => e.sessionId)).size).toBe(1);
  });

  // /start sends to analytics without waiting, so a test waits for what it reads.
  const eventually = async (done: () => boolean) => { for (let i = 0; i < 200 && !done(); i++) await Bun.sleep(10); };

  it("records what it served, as the web, so the rows can carry the arm the page walked", async () => {
    const userId = await webUser(await answerAll(undefined, ANSWERS));
    let surfaces: string[] = [];
    for (let i = 0; i < 200 && surfaces.length === 0; i++, await Bun.sleep(10)) surfaces = (await store.onboardingServed(userId)).map((r) => r.surface);
    expect(surfaces).toContain("web");
  });

  it("sends one onboarding_step per funnel row, and the plan once, to analytics", async () => {
    const session = await answerAll(undefined, ANSWERS);
    const userId = await webUser(session);
    const rows = await settledRows(userId);
    await eventually(() => sink.captured.filter((c) => c.event === "onboarding_step").length >= rows.length
      && sink.captured.some((c) => c.event === "onboarding_plan_completed"));
    const steps = sink.captured.filter((c) => c.event === "onboarding_step");
    // As a multiset: rows written in the same millisecond come back from the store in either order.
    const key = (p: unknown, a: unknown, f: unknown) => `${String(p)}/${String(a)}/${String(f ?? "")}`;
    expect(steps.map((c) => key(c.props.place, c.props.action, c.props.field)).sort())
      .toEqual(rows.map((e) => key(e.place, e.action, e.field)).sort());
    expect(steps.every((c) => c.userId === userId && c.props.surface === "web" && "content_version" in c.props)).toBe(true);
    expect(sink.captured.filter((c) => c.event === "onboarding_plan_completed")).toHaveLength(1);
  });

  it("sends signup_completed once for the account the walk made, and signin_completed on a return", async () => {
    const { userId } = await signedUp("web-analytics");
    await eventually(() => sink.captured.some((c) => c.event === "signup_completed"));
    const signups = sink.captured.filter((c) => c.event === "signup_completed");
    expect(signups).toHaveLength(1);
    expect(signups[0]).toMatchObject({ userId, props: { provider: "google", after_onboarding: true, surface: "web" } });
    await signIn("web-analytics");
    await eventually(() => sink.captured.some((c) => c.event === "signin_completed"));
    expect(sink.captured.filter((c) => c.event === "signup_completed")).toHaveLength(1);
    expect(sink.captured.filter((c) => c.event === "signin_completed").map((c) => [c.userId, c.props.provider]))
      .toEqual([[userId, "google"]]);
  });

  it("answers every page without waiting on the funnel or the sink", async () => {
    const write = spyOn(store, "recordOnboardingEvents").mockImplementation(() => new Promise(() => {}));
    const send = spyOn(sink, "capture").mockImplementation(() => { throw new Error("sink down"); });
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const walked = signedUp("web-slow-sink").then(() => "answered");
      expect(await Promise.race([walked, Bun.sleep(5_000).then(() => "hung")])).toBe("answered");
    } finally {
      write.mockRestore(); send.mockRestore(); error.mockRestore();
    }
  });

  it("merges the anonymous session account's analytics person into the account a sign-in lands on", async () => {
    const { userId } = await signedUp("web-merge");
    expect(sink.merged).toEqual([]);
    const session = await answerAll(undefined, ANSWERS);
    const anonymous = await webUser(session);
    await signIn("web-merge", "google", undefined, session);
    expect(sink.merged).toEqual([{ into: userId, from: anonymous }]);
  });
});

// #3907: the web routes its tail (plan → paywall → country) by hand, and it once asked the streak
// goal between the plan and the paywall while `ONBOARDING_PLACES` and the app ask it last (#3906).
// This walks /start like a browser for every language, goal, "counted before" branch and every
// order an arm may serve (the default, each that drops one or both beats, and one that reorders),
// records the place of every page it renders, and holds that sequence to `servedOrder(order)`
// followed by the tail of `ONBOARDING_PLACES` — the one order both surfaces answer to.
describe("the web walk follows ONBOARDING_PLACES (#3907)", () => {
  const TAIL = ONBOARDING_PLACES.slice(ONBOARDING_PLACES.indexOf("summary") + 1);
  const OFFER_STEP: Record<string, OnboardingPlace> = { plans: "paywall", try: "paywall_try", offer: "paywall_offer" };
  const ORDERS: Record<string, readonly OnboardingPlace[]> = {
    default: DEFAULT_ORDER,
    "no baseline": DEFAULT_ORDER.filter((p) => p !== "baseline"),
    "no prelim": DEFAULT_ORDER.filter((p) => p !== "prelim"),
    "no beats": DEFAULT_ORDER.filter((p) => !REMOVABLE_PLACES.includes(p)),
    // #3946: an arm that MOVES places, not only drops beats — the "counted before" branch ahead of
    // the body numbers, sex after weight. A walk that fell back to the default order passes the four
    // above and fails this one.
    reordered: ["welcome", "goal", "counted", "barrier", "situation", "age", "height", "weight", "sex",
      "activity", "baseline", "target", "pace", "prelim", "diet", "medical", "summary"],
  };
  const GOALS = ["lose", "maintain", "gain"] as const;
  const COUNTED = ["never", "stopped"] as const;

  it("covers every order the validator accepts without a beat, and one it accepts reordered", () => {
    for (const order of Object.values(ORDERS)) expect(validateOnboardingOrder(order)).toEqual([]);
    expect(ORDERS.reordered).not.toEqual(DEFAULT_ORDER);
    expect(LANGS_READY.length).toBeGreaterThan(1);
  });

  /** Serve `order` to every new `lang` session, as a running experiment's only arm does. */
  async function serve(order: readonly OnboardingPlace[], lang: string): Promise<void> {
    if (order === DEFAULT_ORDER) return;
    const id = crypto.randomUUID();
    await store.putOnboardingExperiment({
      id, lang: lang as never, status: "draft", rules: {}, created_by: crypto.randomUUID(),
      created_at: new Date().toISOString(), started_at: null, stopped_at: null, revision: 1,
      variants: [
        { control: true, weight: 0, content: onboardingContentFor(lang as never) },
        { weight: 1, content: { ...onboardingContentFor(lang as never), version: 4700 }, order: [...order] as never },
      ],
    });
    await store.startOnboardingExperiment(id);
    await store.setSwitch("onboarding.experiments", true, crypto.randomUUID());
  }

  /** Every page a browser renders from the first question to the country, as places. */
  async function walk(lang: string, answers: Record<string, string | string[]>): Promise<{ seen: OnboardingPlace[]; cookie: string }> {
    const headers = { "accept-language": lang, "x-forwarded-for": `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` };
    const seen: OnboardingPlace[] = [];
    const href = (html: string, cls: string) => (html.match(new RegExp(`<a[^>]*class="${cls}[^"]*"[^>]*href="([^"]+)"`))?.[1]
      ?? html.match(new RegExp(`<a[^>]*href="([^"]+)"[^>]*class="${cls}[^"]*"`))?.[1])?.replace(/&amp;/g, "&");
    let cookie: string | undefined;
    let next = "/start/q";
    for (let i = 0; i < 60; i++) {
      const page = await get(next, cookie, headers);
      if (page.status === 303) {
        const to = page.headers.get("location")!;
        if (!to.startsWith("/start")) break;
        next = to;
        continue;
      }
      expect(page.status).toBe(200);
      const html = await page.text();
      const url = new URL(next, "https://api.eait.fit");
      if (url.pathname === "/start/q") {
        const id = html.match(/name="prompt" value="([a-z_]+)"/)?.[1];
        if (id === undefined) {
          seen.push(url.searchParams.get("show") as OnboardingPlace);
          next = href(html, "cta")!;
          continue;
        }
        seen.push(promptById(id as never)!.place);
        const action = html.match(/action="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&") ?? "/start/q";
        const res = await post(action, { prompt: id, answer: answers[id]! }, cookie, headers);
        expect(res.status).toBe(303);
        const set = res.headers.getSetCookie().find((c) => c.startsWith("eait_web="));
        if (set) cookie = set.split(";")[0]!;
        next = res.headers.get("location")!;
      } else if (url.pathname === "/start/plan") {
        seen.push("summary");
        next = href(html, "cta")!;
      } else if (url.pathname === "/start/streak") {
        seen.push("streak");
        next = (await post("/start/streak", { answer: "14" }, cookie, headers)).headers.get("location")!;
      } else if (url.pathname === "/start/offer") {
        seen.push(OFFER_STEP[url.searchParams.get("step") ?? "plans"]!);
        next = href(html, "x")!;
      } else {
        // The country ends the web's onboarding: health and the streak goal come after a meal.
        seen.push(url.pathname.slice("/start/".length) as OnboardingPlace);
        break;
      }
    }
    return { seen, cookie: cookie! };
  }

  // The × on the last paywall step is the walk's way on (#3906): with the streak goal still unasked it
  // once linked to /start/streak, whose Continue posted back to the offer — a loop. The app goes to
  // the country from a declined paywall, and so must the web.
  it("× on the last paywall step goes to the country, never the streak", async () => {
    router({ ...CONFIG, webPaywall: { ...PAYWALL, monthlyCheckoutUrl: "https://pay.rev.cat/m/{userId}", monthlyPrice: 4.99,
      exitOfferCheckoutUrl: "https://pay.rev.cat/u/{userId}", exitOfferPrice: 23.99 } }, undefined, undefined, true);
    await store.setSwitch("paywall.exit-offer.web", true, crypto.randomUUID());
    const session = await answerAll(undefined, ANSWERS);
    const html = await (await get("/start/offer?step=offer", session)).text();
    expect(html.match(/<a class="x" href="([^"]+)"/)?.[1]).toBe("/start/country");
  });

  // One walk per language and order, the goal and the "counted before" answer rotated so that every
  // language meets every goal and both answers, and every order meets all six goal × counted pairs
  // (pairwise: the full product is 1,320 walks for the same coverage of any two dimensions).
  LANGS_READY.forEach((lang, l) => {
    Object.entries(ORDERS).forEach(([name, order], o) => {
      const goal = GOALS[(l + o) % 3]!;
      const counted = COUNTED[(Math.floor(l / 3) + o) % 2]!;
      it(`${lang}, ${name}, ${goal}, counted ${counted}`, async () => {
        // Every paywall step sold (A → B → C), so the walk renders the whole tail.
        router({ ...CONFIG, webPaywall: { ...PAYWALL, monthlyCheckoutUrl: "https://pay.rev.cat/m/{userId}", monthlyPrice: 4.99,
          exitOfferCheckoutUrl: "https://pay.rev.cat/u/{userId}", exitOfferPrice: 23.99 } }, undefined, undefined, true);
        await store.setSwitch("paywall.exit-offer.web", true, crypto.randomUUID());
        await serve(order, lang);
        const answers = { ...ANSWERS, goal, counted_before: counted, target_weight_kg: goal === "gain" ? "90" : "70" };
        const { seen, cookie } = await walk(lang, answers);
        const expected = [...servedOrder(order), ...TAIL];
        // A subsequence of the expected order, so a place out of order or repeated is a diff.
        expect(seen).toEqual(expected.filter((p) => seen.includes(p)));
        expect(seen.at(-1)).toBe("country");
        const profile = (await store.getProfile(await webUser(cookie)))!;
        const beforePlan = seen.slice(0, seen.indexOf("summary"));
        for (const step of ONBOARDING_STEPS) {
          const place = promptById(step as never)?.place;
          if (place === undefined || TAIL.includes(place) || !stepApplies(step, profile)) continue;
          expect({ step, asked: beforePlan.includes(place) }).toEqual({ step, asked: true });
        }
      });
    });
  });
});
