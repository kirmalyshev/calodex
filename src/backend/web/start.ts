// Onboarding on the web. `docs/WEB_ONBOARDING.md` is the design; this is the six routes.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// FOUR RULES, ALL OF THEM SECURITY
//
//  1. OFF BY DEFAULT. No `EAIT__BACKEND__GOOGLE_WEB_CLIENT_ID` and `_SECRET` and every path here
//     answers 404 — not 403, because "there is a sign-up here" is information. Same shape as the
//     admin and the purchase webhook.
//  2. THE COOKIE IS THIS SURFACE'S ALONE. It carries the same session token the app holds, and
//     `resolveUserId` in `api/routes.ts` must never learn to read it: an API that accepts a cookie
//     is an API where every route can be posted to from another origin on a logged-in browser.
//  3. `SameSite=Lax` IS THE CSRF DEFENCE, and it is why every state change here is a POST. A
//     cross-site POST carries no Lax cookie; a cross-site GET does, which is exactly why the OAuth
//     callback — the one GET that changes anything — compares `state` against its own cookie.
//     Without that comparison a stranger can finish a sign-in AS THEMSELVES in somebody's browser,
//     and that person then types their weight into the stranger's account.
//  4. THE IDENTITY STILL COMES OUT OF A VERIFIED TOKEN. This route hands Google's ID token to the
//     same `Verifier` the app's route uses — signature, issuer, audience, expiry, nonce.
// ─────────────────────────────────────────────────────────────────────────────────────────────

import {
  ageFrom, type OnboardingPlace,
  AMBIGUOUS_AGE, BARRIERS, COUNTED_BEFORE, DIETS, SITUATIONS, UNDER_AGE_CARD, UNDER_AGE_LINES, askLines,
  countryOptions, fill, paywallChain, paywallPercent, redeemCopyFor,
  chatCopyFor as CHAT,
  askPlaceholder, checkDirection, checkNumber, defaultUnits, dietsOf, disabledScreens, ftInToCm,
  heightToCm, isAnswered, promptsFor,
  isRefusal, MAX_USER_LINE, medicalOptionsOf, normalizeReferralCode, optionLabel, planGoalLine, projectGoal,
  promptById, reconcileGoalEdit,
  renderableVerdicts, REMOVABLE_PLACES, resolveCountry, ROUTES, screenForStep,
  medicalOptionValues, screenOptions, screenOptionValues, suggestionFirst,
  switchedLine, targetRange, TARGET_STEP_KG, threadCopyFor, weightToKg,
  LANGS, LANGS_READY, acceptLang, acceptLanguageTags, regionOfTag, countText, numbers, signupCopyFor, verdictPillLabel,
  ONBOARDING_ORDER_VERSION, orderFellBack,
  type ChatEntry, type ChatPrompt, type ChatPromptId, type CountryCode, type Diet, type Goal, type Lang,
  type Barrier, type CountedBefore, type MedicalOptionId, type NumberField, type OnboardingContent, type PatchProfileRequest,
  type Profile, type Situation, type UnitSystem,
} from "@eait/shared";
import { chatScreenCopyFor } from "../../shared/app/chat-copy.ts";
import { AuthError, type IdentityVerifier } from "../auth/verify.ts";
import { BROWSER_SESSION_TTL_MS } from "../auth/tokens.ts";
import { emailSignInEnabled } from "../mail/choose.ts";
import type { WebProvider, WebSignInProvider } from "../auth/web-oauth.ts";
import { checkWebProvider } from "../auth/web-auth-check.ts";
import type { McpClients } from "../mcp/clients.ts";
import { connectRoute } from "./connect.ts";
import { forAccount,
  cancelPendingMeal, chatHistory, confirmPendingMeal, entitlementFor, handleText, hasLoggedMeal, isAnonymous, logPhotoMeal, redeemReferral, referralLink,
  onboardingContentFor, onboardingServedFor, serveOnboarding, servedExample, mintPairingCode, patchProfile, profileView, recordOnboardingEvents,
  sendEmailCode, signInWithProvider, paywallOf, welcomeHeroFor, exitOfferEnabledOf, promoOf, verifyEmailCode,
  EMAIL_ADDRESS, EMAIL_RESEND_SEC, normalizeEmail, type OnboardingSignals,
  type EngineDeps,
} from "../engine/index.ts";
import { analyticsRequestOf, track } from "../engine/analytics.ts";
import { checkoutPromo, normalizePromoCode, redeemPromo } from "../engine/promo-code.ts";
import { clickParamsOf, isConsentChoice, sendWebVisit, type ConsentChoice } from "../engine/appsflyer-web.ts";
import { observedAddress } from "../api/ratelimit.ts";
import { blankProfile, type Store } from "../store.ts";
import { legalUrls } from "../brand.ts";
import {
  // NOT `PAGE_COPY`. It is the English alias, and every use here is shadowed by a local
  // `pageCopyFor(lang)` — so importing it buys nothing and costs a silent English render the
  // day somebody writes `PAGE_COPY.foo` outside one of those scopes. Unimported, that is a
  // compile error instead.
  chat, country, emailAddress, emailCode, frontDoor, html, interstitial, offer, pageCopyFor, plan, question, redeem,
  signUp, stopped,
  FONT_FILES, FONT_URL_DIR, IMG_FILES, IMG_URL_DIR,
  type PageCopy,
  type ChatLine, type ChatProposal, type OfferStep,
} from "./page.ts";
import { consentBanner } from "./page/parts.ts";
import type { Config } from "../config.ts";

/**
 * Re-exported from the contract, which is where the one spelling lives (#408), so a second literal
 * here is not a second literal that can drift from it.
 */
export const START_PREFIX = ROUTES.webStart;

/**
 * `/start/auth/<provider>` and `/start/auth/<provider>/callback`.
 *
 * ONE PATH PER PROVIDER rather than one shared callback with the provider in the state, because
 * each one has to be registered as an authorized redirect URI with its own console anyway — and a
 * URL a person has to copy into Apple's developer portal by hand should be readable enough that
 * they can tell whether they pasted the right one.
 */
const AUTH_PATH = /^\/start\/auth\/(apple|google)(\/callback)?$/;

/**
 * The thread, and the short link people can be told out loud.
 *
 * UNDER `/start` LIKE EVERYTHING ELSE, because the session cookie is `Path=/start` and widening it
 * would hand the cookie to every path on this origin, the JSON API included — the one thing rule 2
 * at the top of this file exists to prevent. `/chat` is a redirect and nothing more: it carries no
 * session and decides nothing.
 */
const CHAT_PATH = `${START_PREFIX}/chat`;
const CHAT_ALIAS = "/chat";



/** Thread lines rendered on one page. No pagination here yet: the composer is what people came for. */
const CHAT_PAGE_LINES = 50;

/**
 * What `?notice=` may say, and the words for each.
 *
 * A CODE IN THE QUERY, NEVER A SENTENCE: the redirect that carries it is a URL anybody can hand
 * somebody else, and a page that rendered arbitrary text from one would put a stranger's words in
 * the product's voice. Every key here is a refusal the engine produced or a state this page knows.
 *
 * READ WITH `Object.hasOwn`, because a plain object inherits from `Object.prototype`: `?notice=
 * constructor` on a bare lookup returns a FUNCTION, which is truthy, survives the `?? null`, and
 * throws inside `escape` — a crafted link that turns this page into a 500.
 *
 * THE THREE CAPS ARE THREE SENTENCES. The engine already distinguishes them (`caps.ts` answers
 * `cap-exceeded` with a scope) and so does the app (`lib/meal-refusal.ts`). "Your allowance is
 * spent" is a lie to somebody on a carrier network who has logged one meal, and a lie again when
 * what ran out is the instance's budget.
 */
const chatNotice = (copy: PageCopy): Record<string, string> => ({
  expired: copy.chatExpired,
  "too-long": copy.chatTooLong,
  "cap-address": copy.chatRefusalNetwork,
  "cap-global": copy.chatRefusalGlobal,
  "cap-user": copy.chatRefusalDay,
  "subscription-required": copy.chatRefusalSubscription,
  "analysis-failed": copy.chatRefusalFailed,
  "provider-down": copy.chatRefusalDown,
  "not-food": copy.chatRefusalNotFood,
  "no-focus-correction": copy.chatNoFocusCorrection,
  "no-focus-redate": copy.chatNoFocusRedate,
  "not-onboarded": copy.chatNotOnboarded,
  "unsupported-image": copy.chatRefusalImage,
  "no-photo": copy.chatRefusalNoPhoto,
  "too-many": copy.chatTooMany,
  "too-large": copy.chatTooLarge,
});

/**
 * The label on each button, and the order they are offered in — Apple first, as in the app.
 *
 * The BRAND is not translated and the verb around it is: "Weiter mit Apple", never "Weiter mit
 * Apfel". Same rule as `LANG_LABEL` and the product's own name.
 */
const providerLabel = (p: WebProvider, lang: Lang): string =>
  signupCopyFor(lang).continueWith.replace("{provider}", p === "apple" ? "Apple" : "Google");

/**
 * The language before there is an account: the welcome's chip (`LANG_COOKIE`) when somebody picked
 * one, else what the browser asked for, narrowed. The first answer's account — and an account a
 * sign-in creates — is born in this, which is how the chip's choice survives into the profile.
 */
const browserLang = (req: Request): Lang => {
  const picked = cookieHeader(req)[LANG_COOKIE];
  return picked !== undefined && (LANGS_READY as readonly string[]).includes(picked)
    ? picked as Lang
    : acceptLang(req.headers.get("accept-language"));
};

/**
 * The region a browser asks in (ieat-app#2669): the first Accept-Language tag's region subtag,
 * which `countryFromRegion` narrows the same way the app's `?region=` is. There is no `tz` to send
 * — the front door's first render has none — which is why an `hours` rule is app-only.
 */
const browserRegion = (req: Request): string | null =>
  regionOfTag(acceptLanguageTags(req.headers.get("accept-language"))[0] ?? "") ?? null;

/**
 * The welcome's language chip (ieat-app#2050): the code picked there, before any account exists.
 * `/start`'s path and `SameSite=Lax` like every cookie here, so it rides the Apple `form_post`
 * bridge's GET as the OAuth state does. A month: it only speaks until an account holds the language.
 */
const LANG_COOKIE = "eait_lang";
const LANG_MAX_AGE = 30 * 24 * 60 * 60;

/** The session, and the ten minutes of OAuth state that precedes it. */
const SESSION_COOKIE = "eait_web";

/**
 * End the session a sign-in REPLACES — when, and only when, it was a session of the SAME account.
 *
 * The callback and the email-code route answer with a NEW cookie, and nothing else ever ends the
 * old one: its token — and every bearer a tab minted from it — would live out its idle months
 * while "Sign out of this browser" can no longer even name it, because the sign-out ends the
 * family of the cookie the browser PRESENTS. On a shared browser that is the diary left open in
 * a tab nobody signed out (calodex_app#5534). Ending it costs the old tab one re-mint from the
 * new cookie on its next 401.
 *
 * NOT when the sign-in lands on ANOTHER account: nothing was replaced — the session the browser
 * carried belongs to the account it names, and ending it signs out somebody who never asked. An
 * anonymous session merging away needs nothing here either: its tokens die with the account.
 *
 * LAST in the sign-in, and never fatal: a failed sweep leaves the old tab its idle hours, which
 * is the lesser evil next to a sign-in that does not succeed. It can never take the NEW cookie —
 * the fresh token carries no lifetime and no parent, so neither half of the sweep can see it, and
 * the equality guard is a belt over those suspenders.
 */
const endReplacedSession = async (
  store: Store, session: string, userId: string | null, result: { userId: string; token: string },
): Promise<void> => {
  if (session === "" || userId === null || userId !== result.userId || session === result.token) return;
  try {
    await store.revokeBrowserSession(userId, session);
  } catch (e) {
    console.error(`[eait] start: ending the replaced session failed, user ${userId}: ${(e as Error)?.message}`);
  }
};
/**
 * How far this browser got through the server-rendered offer chain. It is not a credential and it
 * decides nothing a user can buy: the later interstitials render either way. What it gates is only
 * the funnel write, so a bookmarked `?step=offer` is a page somebody opened, not evidence that the
 * decline path showed it to them. No Max-Age: chain state belongs to this browser session.
 */
const OFFER_CHAIN_COOKIE = "eait_offer_chain";
const OFFER_CHAIN_RANK: Record<OfferStep, number> = { plans: 1, try: 2, offer: 3 };
/**
 * A friend's code from `/start?ref=` (#899), carried across the walk and the provider round trip
 * to the country answer, which applies it silently (#3878). The code alone — a code is public by
 * design, so this holds nothing a person could be identified by.
 */
const REF_COOKIE = "eait_ref";
/**
 * The /start consent banner's answer: `accept` or `decline`, the visitor's own choice and nothing
 * else. A record of a choice is what makes the choice keepable, so it needs no consent of its own.
 * Only `accept` lets anything reach AppsFlyer (`mayAttribute`).
 */
const CONSENT_COOKIE = "eait_consent";
const CONSENT_MAX_AGE = 365 * 24 * 60 * 60;
const CONSENT_PATH = `${START_PREFIX}/consent`;
/** The privacy page's "Change cookie choice" link: forget the answer, so the banner asks again. */
const CONSENT_RESET_PATH = `${CONSENT_PATH}/reset`;

/** `path`, plus `?query` when there is one. */
const withQuery = (path: string, query: string): string => query === "" ? path : `${path}?${query}`;

/**
 * Where the consent POST sends the visitor back to: a path on THIS origin under `/start`, or the
 * front door. It is an open-redirect boundary, so the value is resolved the way a browser would
 * resolve it (`//evil.com`, `/\evil.com` and `/start/../x` included) and only the resolved path and
 * query are ever written back, never the raw string.
 */
function consentBack(raw: unknown, origin: string): string {
  if (typeof raw !== "string" || raw === "") return START_PREFIX;
  try {
    const at = new URL(raw, origin);
    const under = at.pathname === START_PREFIX || at.pathname.startsWith(`${START_PREFIX}/`);
    // Of the query, only the allow-listed click params: nothing else a link carried is echoed back.
    return at.origin === new URL(origin).origin && under ? withQuery(at.pathname, clickParamsOf(at.searchParams)) : START_PREFIX;
  } catch {
    return START_PREFIX;
  }
}
/**
 * This browser's answer onto the account a sign-in landed on, in one guarded statement: a Decline
 * is always written, an Accept only onto an account that has never answered — a cookie can be a
 * year old, and a Decline the account took since, in another browser, must not be undone by it.
 * The value the account holds afterwards; null for no such account; undefined when the write
 * threw, logged with the account.
 */
async function adoptConsent(store: Store, userId: string, consent: ConsentChoice): Promise<boolean | null | undefined> {
  try {
    return await store.adoptWebAttributionConsent(userId, consent === "accept");
  } catch (e) {
    logConsentFailure(userId, e);
    return undefined;
  }
}

/**
 * The cookie a sign-in leaves so the browser says what the account holds: untouched when they
 * agree, `decline` when the account kept a Decline over this browser's Accept, and cleared when the
 * account holds nothing readable, so the banner asks again.
 */
async function consentAfterSignIn(
  store: Store, userId: string, consent: ConsentChoice | null, secure: boolean,
): Promise<string[]> {
  if (consent === null) return [];
  const held = await adoptConsent(store, userId, consent);
  if (held === (consent === "accept")) return [];
  if (held === false) return [setCookie(CONSENT_COOKIE, "decline", { secure, maxAge: CONSENT_MAX_AGE })];
  return [clearCookie(CONSENT_COOKIE, secure)];
}

/** Write the banner's answer onto an account. A failure is logged with the account and answered false. */
async function keepConsent(store: Store, userId: string, accepted: boolean): Promise<boolean> {
  try {
    await store.setWebAttributionConsent(userId, accepted);
    return true;
  } catch (e) {
    logConsentFailure(userId, e);
    return false;
  }
}

function logConsentFailure(userId: string, e: unknown): void {
  const { name, code } = (e ?? {}) as { name?: unknown; code?: unknown };
  console.error(`[eait] start: consent write failed, user ${userId}: ${String(name ?? "error")}${code === undefined ? "" : ` ${String(code)}`}`);
}
const REF_MAX_AGE = 7 * 24 * 60 * 60;
const REFERRAL_PATH = `${START_PREFIX}/referral`;
const STREAK_PATH = `${START_PREFIX}/streak`;
/** The assistant's authorization request, kept while the person signs in to answer it (#1180). */
const CONNECT_PATH = `${START_PREFIX}/connect`;
const CONNECT_COOKIE = "eait_connect";
const CONNECT_TTL_S = 600;
const OAUTH_COOKIE = "eait_oauth";
const OAUTH_TTL_S = 600;
/**
 * The email sign-in's two cookies (#569). `eait_emailc` is the consent record only a ticked
 * terms box can mint — the surface's own `eait_oauth` — and `eait_email` the address a live code
 * was sent to plus the send time, which is what the code page's countdown reads. `~` splits
 * them: `encodeURIComponent` leaves it alone, and the address can never carry one unencoded.
 */
const EMAIL_CONSENT_COOKIE = "eait_emailc";
const EMAIL_COOKIE = "eait_email";
const EMAIL_TTL_S = 600;

/**
 * The most Apple's `form_post` callback may weigh.
 *
 * It carries `code`, `state` and, on a first authorization, a small `user` JSON — hundreds of
 * bytes. 8 KB is generous for that and small enough that the free, unauthenticated, unlimited
 * calls this route accepts cost nothing to refuse. A body with no declared length is refused too:
 * the number is what makes the decision cheap, and Apple always sends one.
 */
const CALLBACK_MAX_BYTES = 8 * 1024;

export function isStartPath(pathname: string): boolean {
  return pathname === START_PREFIX || pathname.startsWith(`${START_PREFIX}/`) || pathname === CHAT_ALIAS;
}

export interface StartContext {
  deps: EngineDeps;
  store: Store;
  verifier: IdentityVerifier;
  /**
   * The providers this host can sign somebody in with, built from config by `webProviders`. An
   * EMPTY record is what makes `/start` answer 404 on every path: a sign-up page with no way to
   * sign up is not a degraded page, it is a page that does not exist.
   */
  providers: Partial<Record<WebProvider, WebSignInProvider>>;
  /**
   * Whether this deployment has a web application to send anybody to.
   *
   * From the same one read of the bundle that serves it, so this and `/` cannot disagree. False
   * means every path here behaves as it did before the web app existed — a deployment that never
   * built one must not bounce people into a 404.
   */
  hasWebApp: boolean;
  /**
   * The WEB origin this request was served on: the configured `publicWebUrl` or one of its
   * `publicWebAliases` whose host it arrived on (#995), else the API's own origin. The OAuth
   * redirect URI, the consent check and the `secure` cookie flag are built from it.
   */
  origin: string;
  /** The socket peer's address, or null: the AppsFlyer visit's address when no proxy named one. */
  peerAddress: string | null;
  /**
   * The per-address sign-in allowance, the SAME one `/v1/auth/*` takes. Null means go ahead;
   * a number is the seconds to wait.
   *
   * The callback below is the fourth route on this server that mints a session, and the only one
   * that spends an outbound call to Google's token endpoint — ten seconds of a request handler —
   * before anybody is authenticated. Without this it is the one unbounded route on the box.
   */
  limitAuth: () => number | null;
  /**
   * The per-address referral allowance, the SAME bucket `/v1/referral/redeem` takes. It is not
   * the sign-in one: a shared address can exhaust sign-ins while a friend's code still applies.
   */
  limitReferral: () => number | null;
  /**
   * The billed allowance, spent on a chat turn exactly as the API's billed routes spend it — the
   * ONE gate, `analysisGate`, so the paid tier's exemption is this surface's rule too. `typed`
   * names the road: `say` is a typed turn, `photo` a photo one. Null lets the turn through; the
   * answer's `scope` is the notice's suffix — `cap-address` for the shared bucket, `cap-user` for
   * the paid account's own typed counter.
   */
  limitAnalysis?: ((userId: string, typed: boolean) => Promise<{ scope: "address" | "user" } | null>) | undefined;
  /** Connecting an AI assistant (#1180): the OAuth issuer, and how a client's document is read. */
  mcp: { issuer: string; clients: McpClients; limit: (userId: string) => number | null };
}

const notFound = (): Response =>
  new Response(JSON.stringify({ error: "not found" }), {
    status: 404, headers: { "content-type": "application/json" },
  });

/**
 * The per-address refusal, in plain text because both routes that give it are reached by a browser
 * following a form or a redirect, not by anything that parses JSON.
 *
 * ONE SHAPE FOR BOTH. The OAuth callback and the sign-in routes spend the SAME allowance, so a
 * caller that could tell the two refusals apart would be learning which route it hit rather than
 * what to do about it — and the thing to do is the same either way.
 *
 * WORDED FROM THE HEADER, NEVER FROM THE ACCOUNT. Two of the three callers have no account yet, and
 * the third is on the path that exists to SHED load — reading a profile to word a rate-limit
 * refusal is a database query on the one request we have decided not to serve.
 */
const tooManyAttempts = (wait: number, lang: Lang): Response =>
  new Response(pageCopyFor(lang).tooManyAttempts, {
    status: 429,
    headers: { "content-type": "text/plain; charset=utf-8", "retry-after": String(wait) },
  });

/** 303 and not 302: a POST followed with GET, so a reload does not re-submit the answer. */
const seeOther = (location: string, cookies: string[] = []): Response => {
  const headers = new Headers({ location });
  for (const c of cookies) headers.append("set-cookie", c);
  return new Response(null, { status: 303, headers });
};

/**
 * FIRST WINS, and it is not a preference. RFC 6265 orders cookies most-specific first, and a
 * browser will happily send two named `eait_web` — ours on `Path=/start`, and one set for
 * `Domain=eait.fit` from anywhere else on the domain, including the landing host. Last-wins hands
 * the session to whichever of those was written second, which is the one an attacker controls.
 *
 * A value that is not valid percent-encoding is DROPPED rather than thrown on: `decodeURIComponent`
 * raises `URIError` on a bare `%`, which reaches the router's outer catch and answers a JSON 500 on
 * an HTML surface — for as long as that cookie survives in the browser, which is until somebody
 * clears it by hand.
 */
function cookieHeader(req: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const eq = part.indexOf("=");
    if (eq < 1) continue;
    const name = part.slice(0, eq).trim();
    if (name in out) continue;
    try {
      out[name] = decodeURIComponent(part.slice(eq + 1).trim());
    } catch {
      // Not ours, or corrupted. Either way there is nothing to read out of it.
    }
  }
  return out;
}

/**
 * `Secure` whenever the origin is https, and not otherwise — a Secure cookie is simply dropped over
 * http, which would make the whole flow fail silently on a local server with no TLS.
 */
function setCookie(name: string, value: string, opts: { secure: boolean; maxAge?: number }): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`, "Path=/start", "HttpOnly", "SameSite=Lax",
  ];
  if (opts.secure) parts.push("Secure");
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${opts.maxAge}`);
  return parts.join("; ");
}

/**
 * No live session, told to a SCRIPT rather than a person (#457) — see where the session is read.
 *
 * The mint's own shape with no token in it, so its one caller reads one field either way. The
 * cookie is cleared: whatever the browser presented is not a session, and presenting it again on
 * the next load buys nothing.
 */
const noSession = (secure: boolean): Response => {
  const headers = new Headers({ "content-type": "application/json", "cache-control": "no-store" });
  headers.append("set-cookie", clearCookie(SESSION_COOKIE, secure));
  return new Response(JSON.stringify({ token: null }), { headers });
};

const clearCookie = (name: string, secure: boolean): string =>
  `${setCookie(name, "", { secure, maxAge: 0 })}`;

const randomToken = (): string => crypto.randomUUID().replace(/-/g, "");

/**
 * What a bridged POST that cannot be forwarded answers.
 *
 * The same 303 shape as a forwarded one, to the SAME path with no parameters, so the GET below
 * takes its ordinary `code === ""` exit and lands on the front door with the error. A refusal that
 * looked different would tell a stranger which of the two rejected them.
 */
const failedCallback = (pathname: string): Response => seeOther(pathname);

/**
 * WHERE A SESSION RESUMES — the flow's own order (S8): questions on the session account, then the
 * plan, then the offer and its checkout, then the one deferred question (country), then the
 * product. Sign-in is optional and outside the walk. A cookie from any point in that lands wherever
 * its account actually is, so closing a tab mid-walk is not a lost walk.
 *
 * The offer is never a place this returns: it is also where the offer's × goes (`closeTo`), so a
 * session that left on the plan or the offer resumes at the country, and past it at the product.
 *
 * The sign-in routes, the front door and the offer all call this; it is the single place the order
 * lives.
 */
/** A country the app filled from the device is not an answer (ieat-app#2676). */
const countryAnswered = (p: Profile): boolean =>
  p.country !== null && !(p.filled_fields ?? []).includes("country");

async function resumeTo(ctx: StartContext, userId: string, profile: Profile, loggedMeal?: boolean): Promise<string> {
  if (profile.onboarded_at === null) return `${START_PREFIX}/q`;
  // Still in the funnel: onboarded, the country unanswered and no meal yet. Anything else goes to
  // the product.
  //
  // PAST THE FIRST MEAL IT IS NOT THE FUNNEL. The app asks country near the end of onboarding and the
  // streak goal after the first verdict, and country can end up unanswered anyway (filled from the
  // device, #2676, or a sign-in that goes straight to the tabs). So an account that has logged a
  // meal and has no answered country is a finished app run, not a web walk in progress
  // (ieat-app#2696); sent to /start/country on every sign-in it had no exit but answering. The
  // walk in progress has no meal yet and still resumes here, and typing /start/country still
  // renders it. The assumption is that the web walk cannot log a meal before country: if it ever
  // can, this skips the question for that account.
  if (!countryAnswered(profile) && !(loggedMeal ?? await hasLoggedMeal(ctx.deps, userId))) {
    return `${START_PREFIX}/country`;
  }
  return ctx.hasWebApp ? "/" : CHAT_PATH;
}

/**
 * One funnel row from this surface (ieat-app#3196), through the engine function the app's
 * `POST /v1/onboarding/events` calls, so the same sanitising and the same server-stamped context
 * apply. The run is the session account: it is born with the first answer and a reinstall here is a
 * new one. Fire-and-forget — a page never waits on it, and a lost row is logged, never shown.
 */
async function funnel(
  deps: EngineDeps, req: Request, userId: string, content: OnboardingContent,
  place: OnboardingPlace, action: "view" | "answer" | "complete", field?: string, value?: unknown,
  id: string = crypto.randomUUID(),
): Promise<void> {
  try {
    const shown = Array.isArray(value) ? value.join(",") : value;
    const request = analyticsRequestOf(req.headers, "web");
    const written = await recordOnboardingEvents(deps, userId, [{
      id, sessionId: userId, place, action, contentVersion: content.version, at: new Date().toISOString(),
      ...(field ? { field, value: shown } : {}),
    }], request);
    // The browser cannot see these rows, so the server sends their PostHog twin (ieat-app#3196).
    if (written === 0) return;
    await track(deps, userId, "onboarding_step", { place, action, ...(field ? { field } : {}) }, request);
    if (place === "summary" && action === "complete") await track(deps, userId, "onboarding_plan_completed", {}, request);
  } catch (e) {
    console.error(`[eait] /start: funnel write failed: ${(e as Error | null)?.name ?? "error"}`);
  }
}

/** `signup_completed` / `signin_completed` for a /start sign-in, the way the app names them. */
async function trackSignIn(
  deps: EngineDeps, req: Request, provider: "apple" | "google" | "email", session: string | null,
  result: { userId: string; outcome: string },
): Promise<void> {
  const request = analyticsRequestOf(req.headers, "web");
  if (result.outcome === "created" || result.outcome === "linked") {
    await track(deps, result.userId, "signup_completed", { provider, after_onboarding: session !== null }, request);
  } else {
    await track(deps, result.userId, "signin_completed", { provider, outcome: result.outcome }, request);
  }
}

/**
 * The W2 walk — the field questions PLUS the interstitials among them, in the SERVED order: an
 * experiment arm may move `baseline` and remove `prelim` (ieat-app#2788), and `promptsFor` applies
 * it; this only filters. The `welcome`, `summary`, `signup`, `country` and `streak` places are out:
 * the front door renders its own, the rest are the steps after this walk ends (the plan, the offer,
 * sign-up — W3) or past the walk entirely (the streak goal, which the phone asks after the first
 * verdict and the web app on Home after the first meal and its offer, where there is one,
 * `screens/streak-ask.ts`).
 */
export function walkFor(profile: Profile, content: OnboardingContent, order?: readonly string[]): ChatPrompt[] {
  const off = disabledScreens(content);
  return promptsFor(profile, [...off, "country", "streak"], { health: false }, order)
    .filter((p) => p.field !== undefined || REMOVABLE_PLACES.includes(p.place));
}


/**
 * What this page tells the engine about the browser. The ORDER capability is declared: /start walks
 * an arm's order (`walkFor`) and draws its dash (ieat-app#2788), so it is enrolled like a phone that
 * can. A browser has no IANA zone the first render could trust, hence no `tz`.
 */
function webSignals(lang: Lang, req: Request): Pick<OnboardingSignals, "lang" | "surface" | "region" | "orderVersion"> {
  return { lang, surface: "web", region: browserRegion(req), orderVersion: ONBOARDING_ORDER_VERSION };
}

/**
 * The values a choice or chips question offers, with the admin's labels on them.
 *
 * A LABEL THE CONTENT DOES NOT CARRY FALLS BACK TO CLDR, not to the raw value. That is the
 * country list: 249 ISO regions in forty-five languages is ~11,000 strings nobody should type, so
 * `countryLabel` names them and the content carries only `other`. An admin who writes one anyway
 * still wins — this reads the content first.
 */
/** The option shape the country's offer-list check works in. */
interface QuestionOption { value: string; label: string; hint?: string }

function optionsFor(
  prompt: ChatPrompt,
  content: OnboardingContent,
  lang: Lang,
  suggested: string | null = null,
  goal: Goal | null = null,
): QuestionOption[] {
  const screen = screenForStep(prompt.field!);
  const values = suggestionFirst(prompt.options ?? screenOptionValues(screen, lang, goal), suggested);
  const labels = screenOptions(content, screen);
  return values.map((value) => ({
    value,
    label: labels[value]?.label ?? optionLabel(screen, value, lang),
    ...(labels[value]?.hint ? { hint: labels[value]!.hint! } : {}),
  }));
}

type Answered =
  | { kind: "patch"; patch: PatchProfileRequest }
  /** Refused before it costs a round trip, in the words `shared` wrote for it. */
  /** `shown`: the answer as the controls read it, metric — what a refused number is shown back as (#53). */
  | { kind: "refuse"; line: string; switchTo?: Goal; shown?: string }
  /** Under sixteen. Not a validation failure — a stop, and the account goes with it. */
  | { kind: "under-age" }
  /** A high two-digit answer that could be a year typed short. Asked, never guessed. */
  | { kind: "ambiguous-age"; age: number }
  | { kind: "missing" };

/**
 * What the app's own composer would send for this question — through the SAME shared checks.
 *
 * `checkNumber` is not optional politeness here, it is the only thing that makes the answer mean
 * what the question asked. The `birth_year` prompt ASKS FOR AN AGE and the column stores a year;
 * that conversion lives in `shared` and nowhere else, so a web page doing its own `Number()`
 * would take "34" and store it as a birth year — a person aged 1,992, refused by the server with a
 * sentence about the year, under a bubble that asked how old they are. The bands it enforces are
 * likewise a deliberate subset of the server's, so the only refusals anybody can meet are the two
 * that have words written for them.
 */
/**
 * A refused number as the question controls read it: METRIC, as `raw` already is here — converted
 * from the posted unit, the imperial height's ft/in fields included — so it is shown back as typed
 * (#53) without a second conversion that would read 700 lb as 700 kg. Not a number: nothing, and the
 * typed text stands.
 */
const shownAs = (raw: string): { shown?: string } => (Number.isFinite(Number(raw)) && raw.trim() !== "" ? { shown: raw } : {});

function answerFor(
  prompt: ChatPrompt,
  answers: string[],
  profile: Profile,
  content: OnboardingContent,
  units: UnitSystem,
  form?: { get(name: string): unknown },
): Answered {
  const field = prompt.field!;
  // The v2 writes (#82, eait#719). The two chip questions store the picks in the list's own
  // order; `counted_before` is a single validated pick; `diet` and `medical` go to the server AS
  // their write views and it rewrites `restrictions` — the web never composes the tag array,
  // like everywhere else.
  if (field === "counted_before") {
    const value = answers[0];
    if (value === undefined || !(COUNTED_BEFORE as readonly string[]).includes(value)) {
      return { kind: "missing" };
    }
    return { kind: "patch", patch: { counted_before: value as CountedBefore } };
  }
  if (field === "barriers") {
    return {
      kind: "patch",
      patch: {
        barriers: answers.filter((a): a is Barrier => (BARRIERS as readonly string[]).includes(a)),
      },
    };
  }
  if (field === "situations") {
    return {
      kind: "patch",
      patch: {
        situations: answers.filter((a): a is Situation => (SITUATIONS as readonly string[]).includes(a)),
      },
    };
  }
  if (field === "medical") {
    // "None of these" is exclusive BY MEANING: a browser with no script can tick it beside a real
    // tag, and the only honest read of that is none — the row it ticked is the row that wins.
    return {
      kind: "patch",
      patch: {
        medical: answers.includes("none") ? [] : answers.filter(
          (a): a is MedicalOptionId => medicalOptionValues(content, profile.lang).includes(a) && a !== "none",
        ),
        medical_limitations: answers.includes("none") ? null
          : typeof form?.get("medical_limitations") === "string"
            ? String(form.get("medical_limitations")).trim() || null : null,
      },
    };
  }
  if (field === "diet") {
    // Balanced is pre-ticked, and a click on it unticks it: nothing ticked is the empty set, Balanced.
    if (answers.some((v) => !(DIETS as readonly string[]).includes(v))) return { kind: "missing" };
    if (answers.length === 0) return { kind: "patch", patch: { diet: ["balanced"] } };
    return { kind: "patch", patch: { diet: answers as Diet[] } }; // the engine reads balanced beside a diet as nothing
  }
  const value = answers[0];
  if (value === undefined || value === "") return { kind: "missing" };

  if (prompt.kind === "number") {
    // THE WIRE IS THE DISPLAYED UNIT. The ruler drags and the field types cm|in|kg|lb; what the
    // store keeps — and `checkNumber` bands — is metric, so the conversion happens at the door
    // (`units.ts`, the one place conversions live). Imperial height's two-field fallback posts
    // `answer_ft`/`answer_in`; the scripted ruler posts `answer` as total inches.
    let raw = value;
    if (units === "imperial") {
      if (field === "height_cm") {
        const ft = form?.get("answer_ft"), inch = form?.get("answer_in");
        raw = typeof ft === "string" || typeof inch === "string"
          ? String(ftInToCm(Number(ft) || 0, Number(inch) || 0))
          : String(heightToCm("imperial", Number(value)));
      } else if (field === "weight_kg" || field === "target_weight_kg") {
        raw = String(weightToKg("imperial", Number(value)));
      }
    }
    const checked = checkNumber(field as NumberField, raw, profile.lang, { refusals: content.refusals });
    if (!checked.ok) {
      if ("underAge" in checked) return { kind: "under-age" };
      // "90" is 1990 typed the short way, or somebody who is ninety. Computing the wrong one is
      // computing a stranger's calorie target, so it is asked rather than guessed.
      if ("ambiguousAge" in checked) return { kind: "ambiguous-age", age: checked.ambiguousAge };
      return { kind: "refuse", line: checked.line, ...shownAs(raw) };
    }
    // THE AGE TRAVELS, NOT THE YEAR. `checkNumber` returns an age for this field — a four-digit
    // answer included — and `patchProfile` does the subtraction with the SERVER's clock, because a
    // client sitting across a UTC year boundary derived a year off by one and got a legitimate
    // sixteen-year-old refused. Sending `birth_year` from here would put that clock back.
    if (field === "birth_year") return { kind: "patch", patch: { age: checked.value } };

    // The wrong-direction check, which the server cannot make: `explainTargets` would accept a
    // surplus aimed at a number below the current weight and produce a plan that cannot arrive,
    // with nothing on any screen to say so.
    if (field === "target_weight_kg" && profile.goal !== null && profile.weight_kg !== null) {
      const wrong = checkDirection(profile.goal, profile.weight_kg, checked.value, profile.lang, content.refusals, units);
      if (wrong) return { kind: "refuse", line: wrong.line, switchTo: wrong.switchTo, ...shownAs(raw) };
    }
    return { kind: "patch", patch: { [field]: checked.value } as PatchProfileRequest };
  }
  // A goal answered after the target (ieat-app#3035): the goal is the intent, so it wins and takes
  // a target it contradicts with it — the walk then asks the target again, on the new goal's
  // suggestion. The rule is the shared `reconcileGoalEdit`, not a copy.
  if (field === "goal") {
    const edit = reconcileGoalEdit(profile, { goal: value as Goal }, profile.lang, content.refusals);
    return { kind: "patch", patch: (edit.patch ?? { goal: value }) as PatchProfileRequest };
  }
  return { kind: "patch", patch: { [field]: value } as PatchProfileRequest };
}

/**
 * A refusal, in words. The SERVER's reason, rendered — never a second implementation of the rule.
 *
 * `target-weight-below-healthy-bmi` is the anorexia guard, and the number it carries is the lowest
 * this app will accept. Saying it is the whole point: a refusal with no number is a wall.
 */
function refusalText(r: { reason: string; minHealthyKg?: number }, lang: Lang): string {
  const copy = pageCopyFor(lang);
  if (r.reason === "target-weight-below-healthy-bmi") {
    return copy.belowHealthyTarget.replace("{kg}", numbers(lang)(r.minHealthyKg ?? 0));
  }
  if (r.reason === "age-below-minimum") return copy.ageBelowMinimum;
  return copy.outOfRange;
}

/**
 * Every `/start` route, and the consent banner on every HTML page it answers that has a `</main>`
 * (ieat-app#3621).
 *
 * ONE SEAM, NOT ONE PER PAGE. The banner shows to every visitor until either answer is recorded,
 * on every page this surface renders, signed in or not — so it is added to the finished document
 * here rather than threaded through every `shell()` caller, each of which would have to remember
 * it. The language is the one the page already declared in `<html lang>`, which `shell()` always
 * writes, so the banner can never speak a different language from the page under it.
 */
export async function startRoutes(req: Request, url: URL, ctx: StartContext): Promise<Response> {
  const cookies = cookieHeader(req);
  const raw = cookies[CONSENT_COOKIE];
  const consent = isConsentChoice(raw) ? raw : null;
  const res = await routeStart(req, url, ctx, cookies, consent);
  if (consent !== null) return res;
  if (!(res.headers.get("content-type") ?? "").startsWith("text/html")) return res;
  const doc = await res.text();
  const at = doc.lastIndexOf("</main>");
  if (at === -1) return new Response(doc, { status: res.status, headers: res.headers });
  const declared = /<html lang="([^"]+)"/.exec(doc)?.[1];
  const lang = LANGS.find((l) => l === declared) ?? "en";
  // The page's address, and of its query only the allow-listed click params: those are what must
  // survive the round trip. A POSTed page has no query, so its own `landing` field stands in — the
  // same click params, already allow-listed, carried by the question it re-renders.
  const landingField = /<input type="hidden" name="landing" value="([^"]*)">/.exec(doc)?.[1]?.replaceAll("&amp;", "&") ?? "";
  const kept = clickParamsOf(url.searchParams) || clickParamsOf(new URLSearchParams(landingField));
  const banner = consentBanner(pageCopyFor(lang), {
    privacyHref: legalUrls(ctx.deps.config).privacy || null,
    back: withQuery(url.pathname, kept),
  });
  const end = at + "</main>".length;
  // The class reserves the banner's height at the foot of the page (`page/shell.ts`).
  const page = `${doc.slice(0, end)}${banner}${doc.slice(end)}`.replace("</head><body>", '</head><body class="cbn-on">');
  return new Response(page, { status: res.status, headers: res.headers });
}

/**
 * Whether a POST came from this site. A browser that sends `Sec-Fetch-Site` says so directly
 * (`none` is the visitor's own navigation); otherwise `Origin` must be this origin. A request with
 * NEITHER is allowed: an old browser sends neither, and so does a test or a script — none of which
 * is a cross-site form a page elsewhere could make a signed-in browser post.
 */
function fromThisSite(req: Request, origin: string): boolean {
  const site = req.headers.get("sec-fetch-site");
  const from = req.headers.get("origin");
  if (site === null && from === null) return true;
  return site === "same-origin" || site === "none" || from === origin;
}

function checkoutFormOrigins(config: Config, base: string): string[] {
  const templates = [
    config.webPaywall.yearlyCheckoutUrl,
    config.webPaywall.monthlyCheckoutUrl,
    config.webPaywall.exitOfferCheckoutUrl,
    config.promoNewYear?.webCheckoutUrl ?? "",
  ];
  return [...new Set(templates.filter((template) => template !== "").map((template) => new URL(template, base).origin))];
}

async function routeStart(
  req: Request, url: URL, ctx: StartContext, cookies: Record<string, string>, consent: ConsentChoice | null,
): Promise<Response> {
  const { config } = ctx.deps;
  // A BUTTON THAT CANNOT WORK IS WORSE THAN NO BUTTON. Both providers refuse origins a laptop can
  // offer — Apple wants https on a domain it can resolve, Google takes http on loopback only — and
  // a redirect they reject fails on THEIR error page, after the person has left this site. So a
  // provider that is configured but cannot complete the flow here is not offered here, and its two
  // routes answer 404 like a provider that was never configured at all. `make auth-check` is what
  // says why, in words, rather than leaving somebody to infer it from a missing button.
  const usable = Object.fromEntries(
    (Object.keys(ctx.providers) as WebProvider[])
      .filter((p) => ctx.providers[p]!.local === true
        || checkWebProvider(p, ctx.deps.config, ctx.origin).state === "ok")
      .map((p) => [p, ctx.providers[p]!]),
  ) as Partial<Record<WebProvider, WebSignInProvider>>;
  const offered = (Object.keys(usable) as WebProvider[]);
  // Email is a way to sign in too: a self-host with a mailer and no OAuth client has this surface.
  if (offered.length === 0 && !emailSignInEnabled(config)) return notFound();

  const { pathname } = url;
  const secure = ctx.origin.startsWith("https://");
  // The session, resolved once for every path here. On the sign-up flow it is the SESSION ACCOUNT
  // the OAuth callback attaches the identity to (S8): onboarding runs on an account with no
  // identity — the cookie's — and sign-up writes Apple or Google onto it.
  const session = cookies[SESSION_COOKIE] ?? "";
  const userId = session === "" ? null : await ctx.store.userIdForToken(session);
  // These pages run no script, so they are dated in the zone a device of this account last reported.
  if (userId !== null) ctx = { ...ctx, deps: await forAccount(ctx.deps, userId) };

  // ── Connecting an AI assistant (#1180) ────────────────────────────────────────────────────
  if (pathname === CONNECT_PATH) {
    const answer = await connectRoute(req, url, {
      deps: ctx.deps, clients: ctx.mcp.clients, issuer: ctx.mcp.issuer, origin: ctx.origin, userId, path: CONNECT_PATH, limit: ctx.mcp.limit,
      pay: ctx.hasWebApp ? "/#/pay" : null,
      lang: (userId === null ? null : await ctx.store.getProfile(userId))?.lang ?? browserLang(req),
    });
    if (answer.kind === "not-found") return notFound();
    if (answer.kind === "sign-in") {
      return seeOther(`${START_PREFIX}/signup`, [setCookie(CONNECT_COOKIE, answer.request, { secure, maxAge: CONNECT_TTL_S })]);
    }
    const res = answer.kind === "go" ? seeOther(answer.location) : answer.response;
    if (CONNECT_COOKIE in cookies) res.headers.append("set-cookie", clearCookie(CONNECT_COOKIE, secure));
    return res;
  }
  /**
   * Where a finished sign-in goes: back to the assistant's request when one was waiting, else on as
   * ever. A new person has the questions and the plan ahead, longer than the request lives, so they go
   * there and connect from the assistant again afterwards.
   */
  const afterSignIn = async (id: string, landed: Profile | null): Promise<string> => {
    const waiting = cookies[CONNECT_COOKIE];
    if (waiting && landed?.onboarded_at != null) return `${CONNECT_PATH}?${new URLSearchParams(waiting)}`;
    return landed === null ? `${START_PREFIX}/q` : resumeTo(ctx, id, landed);
  };

  // ── The front door ────────────────────────────────────────────────────────────────────────
  if (req.method === "GET" && (pathname === START_PREFIX || pathname === `${START_PREFIX}/`)) {
    // A friend's link (`/r/<code>` → `/start?ref=<code>`): kept for the country answer, set on
    // whichever answer this is. A `ref` that is not a code is ignored, never stored.
    const ref = normalizeReferralCode(url.searchParams.get("ref") ?? "");
    const refCookie = ref === null ? [] : [setCookie(REF_COOKIE, ref, { secure, maxAge: REF_MAX_AGE })];
    // A session mid-flow resumes where its account is — the questions, the plan, the deferred
    // country, or the product itself — rather than the welcome a returning user has no use for.
    // The welcome only exists for somebody with no session at all.
    if (userId !== null) {
      const profile = await ctx.store.getProfile(userId);
      if (profile !== null) return seeOther(await resumeTo(ctx, userId, profile), refCookie);
    }
    // THE BROWSER'S LANGUAGE — the chip's pick, else its header — because the front door is the
    // one page that runs before there is an account to ask. Everything past it reads
    // `profile.lang`, which the first answer's account seeds from this same signal.
    const lang = browserLang(req);
    const content = await onboardingContentFor(ctx.deps, userId, webSignals(lang, req));
    // An ad's click params ride the Start link to the first answer, which sends the visit
    // (ieat-app#3621) — in the URL and the form, never in a cookie.
    const landing = clickParamsOf(url.searchParams);
    return html(frontDoor(content, {
      q: landing === "" ? `${START_PREFIX}/q` : `${START_PREFIX}/q?${landing}`,
      signup: `${START_PREFIX}/signup`,
    }, lang), 200, { cookies: refCookie });
  }

  // THE WELCOME'S LANGUAGE CHIP, before any account: the pick goes in `LANG_COOKIE` and the front
  // door redraws in it. With a session the picker below writes the profile instead. A code outside
  // `LANGS_READY` is a crafted post and changes nothing.
  if (req.method === "POST" && pathname === `${START_PREFIX}/language` && userId === null) {
    const form = await req.formData().catch(() => null);
    const asked = form?.get("lang");
    if (typeof asked !== "string" || !(LANGS_READY as readonly string[]).includes(asked)) return seeOther(START_PREFIX);
    return seeOther(START_PREFIX, [setCookie(LANG_COOKIE, asked, { secure, maxAge: LANG_MAX_AGE })]);
  }

  // THE CONSENT BANNER'S TWO BUTTONS: the answer is kept in the browser and, with a live session,
  // on the account too — the webhook reads the account's, so a Decline after the mint must reach
  // it. Then the visitor goes back to the page they answered on. Only from this site: a page
  // elsewhere must not be able to answer for a signed-in browser.
  if (req.method === "POST" && pathname === CONSENT_PATH) {
    const form = await req.formData().catch(() => null);
    const choice = form?.get("choice");
    const back = consentBack(form?.get("back"), ctx.origin);
    if (!isConsentChoice(choice) || !fromThisSite(req, ctx.origin)) {
      // Said, so a misconfigured origin behind the proxy is not a banner that silently never sticks.
      console.warn(`[eait] start: consent answer refused: choice ${isConsentChoice(choice) ? "ok" : "bad"}, sec-fetch-site ${req.headers.get("sec-fetch-site") ?? "-"}, origin ${req.headers.get("origin") ?? "-"}`);
      return seeOther(back);
    }
    // The cookie only once the account holds the same answer: a Decline the account did not take
    // must not hide the banner while an earlier Accept keeps forwarding. Asked again instead.
    if (userId !== null && !(await keepConsent(ctx.store, userId, choice === "accept"))) return seeOther(back);
    return seeOther(back, [setCookie(CONSENT_COOKIE, choice, { secure, maxAge: CONSENT_MAX_AGE })]);
  }

  // "CHANGE COOKIE CHOICE", linked from the privacy page. A GET because a link on a static page
  // cannot POST, and it needs no origin check because it can only WITHDRAW: the cookie goes, a live
  // session's account is set to declined (nothing more is forwarded until the visitor answers
  // again), and /start shows the banner. A cross-site trigger can make somebody be asked again,
  // never make anything be sent.
  if (req.method === "GET" && pathname === CONSENT_RESET_PATH) {
    // The cookie goes only once the account is withdrawn too; a failed write keeps it, so the
    // banner's absence still says what the account holds.
    if (userId !== null && !(await keepConsent(ctx.store, userId, false))) return seeOther(START_PREFIX);
    return seeOther(START_PREFIX, [setCookie(CONSENT_COOKIE, "", { secure, maxAge: 0 })]);
  }

  // The typeface, on this origin, which is what lets the CSP stay at `font-src 'self'` and load
  // nothing from anyone else. Before the session gate: a font is not somebody's data, and a
  // sign-in page that cannot draw its own headings is the first thing a visitor sees.
  if (req.method === "GET" && pathname.startsWith(`${FONT_URL_DIR}/`)) {
    // The whitelist is the family's own file list (FONT_FILES): a path under the directory that
    // is not one of them is a 404, not a file read — `../../shared/assets/fonts/${name}` is never
    // built from request bytes the list did not name.
    const name = pathname.slice(FONT_URL_DIR.length + 1);
    if (!FONT_FILES.includes(name)) return notFound();
    return new Response(Bun.file(new URL(`../../shared/assets/fonts/${name}`, import.meta.url)), {
      headers: {
        "content-type": "font/woff2",
        // Immutable because the name is the file: a new cut of the typeface is a new path.
        "cache-control": "public, max-age=31536000, immutable",
      },
    });
  }

  if (req.method === "GET" && pathname.startsWith(`${IMG_URL_DIR}/`)) {
    const name = pathname.slice(IMG_URL_DIR.length + 1);
    if (!(IMG_FILES as readonly string[]).includes(name)) return notFound();
    return new Response(Bun.file(new URL(`../../shared/assets/img/${name}`, import.meta.url)), {
      headers: {
        "content-type": name.endsWith(".png") ? "image/png" : "image/webp",
        "cache-control": "public, max-age=31536000, immutable",
      },
    });
  }

  // ONE CHAT ON THE WEB (#499). Where this deployment has a web application, ITS chat is the chat:
  // the short link and this page's own address both send people there, signed in or not — it has
  // its own way to sign somebody in. The page below stays for a deployment with no web application,
  // and the POSTs under it stay for a tab opened before this, which still posts to them.
  if (req.method === "GET" && ctx.hasWebApp && (pathname === CHAT_ALIAS || pathname === CHAT_PATH)) {
    return seeOther("/#/chat");
  }
  if (req.method === "GET" && pathname === CHAT_ALIAS) return seeOther(CHAT_PATH);

  // ── Sign in ───────────────────────────────────────────────────────────────────────────────
  // APPLE POSTS ITS CALLBACK, and that POST is cross-site, so it carries no `SameSite=Lax` cookie
  // and the state check below would have nothing to compare against. Asking for the email scope is
  // what obliges `response_mode=form_post` (`auth/web-oauth.ts`), so this is not optional.
  //
  // The answer is a 303 to the SAME path as a GET: a Lax cookie IS sent on a cross-site top-level
  // GET, so the browser's next request has it and every check runs unchanged, on the one route
  // that was already written to expect a `code` and a `state` in the query. Nothing is granted
  // here — no session, no cookie, not even the rate-limit charge, all of which belong to the
  // request that can actually be checked. A forged POST therefore buys a redirect to a route that
  // refuses it.
  const postedCallback = req.method === "POST" ? AUTH_PATH.exec(pathname) : null;
  if (postedCallback?.[2] !== undefined) {
    if (!usable[postedCallback[1] as WebProvider]) return notFound();
    // CHECKED BEFORE PARSING, the rule `api/routes.ts` states on the photo route: `req.formData()`
    // buffers the whole body into memory, so a size check after it has run protects nothing. This
    // request is unauthenticated, cross-site and — deliberately — not rate limited, because the
    // allowance belongs to the GET that can actually be checked. That makes it the one route on
    // this server a stranger can call for free at any rate, so it must stay cheap: Apple posts a
    // few hundred bytes of urlencoded form, and anything that is not that shape is refused
    // without being read.
    const length = req.headers.get("content-length");
    const declared = length === null ? NaN : Number(length);
    const contentType = req.headers.get("content-type") ?? "";
    if (!Number.isFinite(declared) || declared > CALLBACK_MAX_BYTES
        || !contentType.startsWith("application/x-www-form-urlencoded")) {
      return failedCallback(pathname);
    }
    const form = await req.formData().catch(() => null);
    const carried = new URLSearchParams();
    for (const key of ["code", "state", "error"]) {
      const value = form?.get(key);
      if (typeof value === "string") carried.set(key, value);
    }
    // Apple also posts `user` on the first authorization: the name and address it collected. It is
    // not read, here or anywhere — the address this product stores comes out of the SIGNED id
    // token in the exchange, and a JSON blob in a form body is not a claim anybody verified.
    return seeOther(`${pathname}?${carried.toString()}`);
  }

  // ── The sign-up screen (S8) ───────────────────────────────────────────────────────────────
  //
  // One screen for both callers: a session account signing UP after its answers, and a returning
  // person signing IN from "I already have an account" — attaching an identity and presenting one
  // are the same mechanism either way, and the consent boxes are required for both.
  //
  // BEFORE THE SESSION GATE: a returning sign-in arrives with no cookie at all.
  if (pathname === `${START_PREFIX}/signup`) {
    if (req.method !== "GET") return notFound();
    // A session that already carries an identity has nothing to sign up for — send it onward,
    // which is also what keeps a signed-in person who taps "I already have an account" from
    // signing themselves a second account over their own.
    if (userId !== null && !(await isAnonymous(ctx.deps, userId))) {
      const profile = await ctx.store.getProfile(userId);
      if (profile !== null) return seeOther(await resumeTo(ctx, userId, profile));
    }
    const profile = userId === null ? null : await ctx.store.getProfile(userId);
    const lang = profile?.lang ?? browserLang(req);
    const PAGE_COPY = pageCopyFor(lang);
    // After a free code (calodex_app#3899) the way back is the way on: the plan's Continue would sell
    // the paywall again to an account the code has just unlocked.
    const backHref = profile !== null && url.searchParams.get("after") === "redeem" && userId !== null
      ? await resumeTo(ctx, userId, profile) : `${START_PREFIX}/plan`;
    return html(signUp({
      // The board's third pill posts to the email kickoff like the providers' do — and is
      // drawn only where that flow exists: an instance sending no mail 404s every email path.
      providers: offered.map((p) => ({
        id: p as "apple" | "google", action: `${START_PREFIX}/auth/${p}`, label: providerLabel(p, lang),
      })),
      emailAction: emailSignInEnabled(ctx.deps.config) ? `${START_PREFIX}/email` : null,
      error: url.searchParams.get("error") === "terms" ? signupCopyFor(lang).errorTerms
        : url.searchParams.has("error") ? PAGE_COPY.errorSignIn
        : null,
      termsHref: legalUrls(config).terms || null,
      privacyHref: legalUrls(config).privacy || null,
      fromPlan: profile !== null,
      backHref,
      signup: profile === null ? null : (await onboardingContentFor(ctx.deps, userId, webSignals(lang, req))).signup,
      lang,
    }), 200, {
      // The consent POST answers with a 303 to the provider's own origin — and `form-action`
      // is checked against EVERY hop, so each configured provider's authorize origin is named.
      formAction: [...new Set(offered.map(
        (p) => new URL(usable[p]!.authorizeEndpoint, ctx.origin).origin,
      ))],
    });
  }

  // THE KICKOFF IS A POST — the consent rides the form (terms hidden: the byline's "by continuing"
  // IS the agreement, ieat-app#2806), and a cookie the callback reads is only ever minted by a
  // request that carried it. GET on the same path goes back to the screen rather than starting
  // anything: a sign-in started without consent is not started at all.
  const postedAuth = req.method === "POST" ? AUTH_PATH.exec(pathname) : null;
  if (postedAuth && postedAuth[2] === undefined) {
    const name = postedAuth[1] as WebProvider;
    const provider = usable[name];
    if (!provider) return notFound();
    const form = await req.formData().catch(() => null);
    // The required consent, enforced on the server: the form carries it hidden, the POST is the
    // fact. The fourth cookie segment carries the optional box's answer — terms is implied, since
    // this cookie cannot exist without it.
    if (form === null || form.get("terms") === null) return seeOther(`${START_PREFIX}/signup?error=terms`);
    const marketing = form.get("marketing") !== null;
    const state = randomToken();
    const nonce = randomToken();
    const redirectUri = `${ctx.origin}${START_PREFIX}/auth/${name}/callback`;
    // A local provider names a path on this server, so it is resolved against the origin the
    // request arrived on rather than one baked in at boot: a demo reached by hostname must not
    // redirect the browser to loopback.
    const to = new URL(provider.authorizeEndpoint, ctx.origin);
    to.search = new URLSearchParams({
      // The provider's own extras FIRST, so nothing it adds can override one of the six below.
      // `state` is the CSRF defence and `scope` is the privacy promise; a provider that could
      // overwrite either would do it silently, in a URL nobody reads.
      ...provider.extraAuthorizeParams,
      client_id: provider.clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      // `openid email`, for BOTH of them, since issue #95 — the address is what makes a
      // signed-in account reachable. NOT `profile`, which both vendors' own libraries add by
      // default: it puts a name and a picture on the consent screen and in the token, two
      // personal fields nothing in this product reads.
      //
      // The email scope is what obliges Apple's `response_mode=form_post`, and the bridge at the
      // top of this function is what keeps that from costing the Lax state cookie.
      scope: "openid email",
      nonce,
      state,
    }).toString();
    return seeOther(to.toString(), [
      // THE PROVIDER IS IN THE COOKIE, not only in the path. Without it a state minted on the way
      // to one provider is spendable at the other's callback, which is a stranger's half-finished
      // sign-in completing against whichever provider they can produce a code for.
      setCookie(OAUTH_COOKIE, `${name}.${state}.${nonce}.${marketing ? "m" : ""}`, { secure, maxAge: OAUTH_TTL_S }),
    ]);
  }

  const authMatch = req.method === "GET" ? AUTH_PATH.exec(pathname) : null;
  if (authMatch) {
    const name = authMatch[1] as WebProvider;
    const provider = usable[name];
    // A provider this host has not configured does not exist here — 404, the same answer every
    // other unconfigured surface gives, and not a redirect back to a page offering one button.
    if (!provider) return notFound();
    const redirectUri = `${ctx.origin}${START_PREFIX}/auth/${name}/callback`;

    if (authMatch[2] === undefined) {
      // A GET kickoff cannot carry consent, so it carries the visitor to the screen that asks
      // for it. Old links lose nothing: the sign-up screen is what they meant.
      return seeOther(`${START_PREFIX}/signup`);
    }

    const failed = () => seeOther(`${START_PREFIX}/signup?error=1`, [clearCookie(OAUTH_COOKIE, secure)]);
    const [forProvider, state, nonce, consentFlags] = (cookies[OAUTH_COOKIE] ?? "").split(".");
    const code = url.searchParams.get("code") ?? "";
    // Everything about this comparison is the CSRF defence. An absent cookie fails it too, which is
    // what makes a callback replayed from somewhere else useless.
    if (!state || !nonce || forProvider !== name || code === "") return failed();
    if (url.searchParams.get("state") !== state) return failed();

    // Charged HERE — after the state check, so a scanner cannot spend a shared CGNAT address's
    // allowance with requests that were never going to reach a provider, and before the exchange,
    // which is the part that costs a socket and ten seconds. Never before the gate at the top of
    // this function: a 429 from an unconfigured host would say the surface exists.
    const wait = ctx.limitAuth();
    if (wait !== null) {
      return tooManyAttempts(wait, browserLang(req));
    }

    let result;
    try {
      const idToken = await provider.exchange(code, redirectUri);
      // The SAME verifier the app's route uses. Nothing about this being a browser makes the
      // signature, the issuer, the audience or the nonce optional.
      //
      // THE SESSION ACCOUNT GOES IN: the cookie's account is the one onboarding ran on, so an
      // unknown identity attaches to IT and the answers stay; an identity that already has an
      // account wins instead, and the session's answers are dropped with it. Consent came off the
      // kickoff's cookie — the one only a ticked terms box could mint.
      result = await signInWithProvider(
        ctx.deps, ctx.verifier, name, idToken, nonce, userId,
        // ...and the header decides the language only when this sign-in CREATES the account — the
        // same reading the front door took — since every other outcome keeps the surviving one.
        browserLang(req),
        { terms: true, marketing: consentFlags === "m" },
      );
    } catch (e) {
      // Logged, never shown. The exchange's error quotes the request and the verifier's can quote
      // the token.
      console.error(`[eait] web sign-in failed: ${e instanceof AuthError ? e.reason : (e as Error)?.message}`);
      return failed();
    }
    void trackSignIn(ctx.deps, req, name, userId, result);
    // This browser's banner answer goes onto the account the sign-in landed on, which may be an
    // older one holding an older answer: a Decline given here must not lose to it.
    const consentCookies = await consentAfterSignIn(ctx.store, result.userId, consent, secure);
    const landed = await ctx.store.getProfile(result.userId);
    // Last, after everything that can fail the sign-in: the session this one replaces is over.
    await endReplacedSession(ctx.store, session, userId, result);
    return seeOther(
      await afterSignIn(result.userId, landed),
      [
        clearCookie(OAUTH_COOKIE, secure),
        // The browser's answer, made to say what the account now holds.
        ...consentCookies,
        // No Max-Age: a session cookie, gone when the browser closes. The token itself expires on
        // idle time server-side, which is the authority.
        setCookie(SESSION_COOKIE, result.token, { secure }),
      ],
    );
  }

  // ── Sign in with email (#569): the third provider ────────────────────────────────────────
  //
  // THE KICKOFF IS A POST FOR THE SAME REASON THE OAUTH ONE IS: the consent is what makes it
  // legal, and `eait_emailc` is the consent record only a form carrying it can mint — this surface's
  // `eait_oauth`, minus the provider round trip the mail replaces. `eait_email` holds the
  // address a live code was sent to plus the send time — the countdown's source — and a code
  // page with neither is a page naming a code nobody sent, sent back to the page that sends one.
  // No mailer on this instance: every email path is a path that does not exist.
  if ((pathname === `${START_PREFIX}/email` || pathname.startsWith(`${START_PREFIX}/email/`))
      && !emailSignInEnabled(ctx.deps.config)) {
    return notFound();
  }
  if (pathname === `${START_PREFIX}/email`) {
    if (req.method === "GET") return seeOther(`${START_PREFIX}/signup`);
    if (req.method !== "POST") return notFound();
    const form = await req.formData().catch(() => null);
    if (form === null || form.get("terms") === null) {
      return seeOther(`${START_PREFIX}/signup?error=terms`);
    }
    return seeOther(`${START_PREFIX}/email/address`, [
      setCookie(EMAIL_CONSENT_COOKIE, form.get("marketing") !== null ? "m" : "t", {
        secure, maxAge: EMAIL_TTL_S,
      }),
    ]);
  }

  // What the two cookies say, read once for every email path: `emailAddr` is the address a live
  // code was sent to (validated, because a cookie is client-held), `emailSentAt` when.
  const [emailCookieAddr, emailCookieAt] = (cookies[EMAIL_COOKIE] ?? "").split("~");
  const emailAddr = emailCookieAddr !== undefined && EMAIL_ADDRESS.test(emailCookieAddr)
    ? emailCookieAddr : null;
  const emailSentAt = Number(emailCookieAt);
  // The countdown the code page draws, rendered once — a no-JavaScript page cannot tick.
  const emailResendWait = () => Number.isFinite(emailSentAt)
    ? Math.max(0, EMAIL_RESEND_SEC - Math.floor((Date.now() - emailSentAt) / 1000)) : 0;
  // The too-many note, filled the same way whichever bound refused — the board says one wait, in
  // minutes, and nothing about which limit it was, because the difference names the address's
  // mail count to anybody watching.
  const emailTooManyNote = (lang: Lang, sec: number) =>
    fill(pageCopyFor(lang).emailTooMany, {
      min: countText(lang)(pageCopyFor(lang).emailMinutes, Math.max(1, Math.ceil(sec / 60))),
    });

  if (pathname === `${START_PREFIX}/email/address`) {
    // The consent cookie is the ticket in: arriving without one means the terms were never
    // collected, and only the sign-up screen collects them.
    if (cookies[EMAIL_CONSENT_COOKIE] === undefined) {
      return seeOther(`${START_PREFIX}/signup?error=terms`);
    }
    const lang = browserLang(req);
    const PAGE_COPY = pageCopyFor(lang);
    if (req.method === "GET") {
      const wait = Number(url.searchParams.get("wait"));
      return html(emailAddress({
        email: emailAddr ?? "",
        error: url.searchParams.get("error") === "address" ? PAGE_COPY.emailBad
          : url.searchParams.get("error") === "too-many" && Number.isFinite(wait) && wait > 0
            ? emailTooManyNote(lang, wait)
          : null,
        lang,
      }));
    }
    if (req.method !== "POST") return notFound();
    const form = await req.formData().catch(() => null);
    const email = normalizeEmail(String(form?.get("email") ?? ""));
    if (!EMAIL_ADDRESS.test(email)) {
      return seeOther(`${START_PREFIX}/email/address?error=address`);
    }
    // The shared sign-in allowance first, the per-recipient cap inside the send — the same two
    // locks the API route holds, answered the same way: one wait, whichever bound it was.
    const limited = ctx.limitAuth();
    if (limited !== null) {
      return seeOther(`${START_PREFIX}/email/address?error=too-many&wait=${limited}`);
    }
    const refused = await sendEmailCode(ctx.deps, email, lang);
    if (refused !== null) {
      return seeOther(`${START_PREFIX}/email/address?error=too-many&wait=${refused}`);
    }
    return seeOther(`${START_PREFIX}/email/code`, [
      setCookie(EMAIL_COOKIE, `${email}~${Date.now()}`, { secure, maxAge: EMAIL_TTL_S }),
    ]);
  }

  if (pathname === `${START_PREFIX}/email/resend`) {
    if (req.method !== "POST") return notFound();
    if (emailAddr === null || cookies[EMAIL_CONSENT_COOKIE] === undefined) {
      return seeOther(`${START_PREFIX}/email/address`);
    }
    const lang = browserLang(req);
    const limited = ctx.limitAuth();
    if (limited !== null) {
      return seeOther(`${START_PREFIX}/email/code?error=too-many&wait=${limited}`);
    }
    const refused = await sendEmailCode(ctx.deps, emailAddr, lang);
    if (refused !== null) {
      return seeOther(`${START_PREFIX}/email/code?error=too-many&wait=${refused}`);
    }
    return seeOther(`${START_PREFIX}/email/code`, [
      setCookie(EMAIL_COOKIE, `${emailAddr}~${Date.now()}`, { secure, maxAge: EMAIL_TTL_S }),
    ]);
  }

  if (pathname === `${START_PREFIX}/email/code`) {
    if (emailAddr === null || cookies[EMAIL_CONSENT_COOKIE] === undefined) {
      return seeOther(`${START_PREFIX}/email/address`);
    }
    const lang = browserLang(req);
    if (req.method === "GET") {
      const wait = Number(url.searchParams.get("wait"));
      const error = url.searchParams.get("error");
      return html(emailCode({
        email: emailAddr,
        resendWaitSec: emailResendWait(),
        state: error === "wrong" ? "wrong"
          : error === "dead" ? "dead"
          : error === "too-many" ? "too-many" : null,
        tooManyNote: error === "too-many" && Number.isFinite(wait) && wait > 0
          ? emailTooManyNote(lang, wait) : undefined,
        lang,
      }));
    }
    if (req.method !== "POST") return notFound();
    const form = await req.formData().catch(() => null);
    const code = String(form?.get("code") ?? "");
    // The session-minter — rate limited like the OAuth callback, which it is the email answer
    // to. The session account goes in for the same reason too: onboarding ran on it, so an
    // unknown address attaches to IT and the answers stay.
    const limited = ctx.limitAuth();
    if (limited !== null) {
      return seeOther(`${START_PREFIX}/email/code?error=too-many&wait=${limited}`);
    }
    const result = await verifyEmailCode(
      ctx.deps, emailAddr, code, userId, lang,
      { terms: true, marketing: cookies[EMAIL_CONSENT_COOKIE] === "m" },
    );
    if ("kind" in result) {
      if (result.kind === "rate-limited") return seeOther(`${START_PREFIX}/email/code?error=too-many&wait=${result.wait}`);
      return seeOther(`${START_PREFIX}/email/code?error=${result.kind === "code-wrong" ? "wrong" : "dead"}`);
    }
    void trackSignIn(ctx.deps, req, "email", userId, result);
    // As on the provider callback: this browser's answer onto the account it landed on.
    const consentCookies = await consentAfterSignIn(ctx.store, result.userId, consent, secure);
    const landed = await ctx.store.getProfile(result.userId);
    // As on the callback: the session this one replaces is over — same helper, same rules.
    await endReplacedSession(ctx.store, session, userId, result);
    return seeOther(
      await afterSignIn(result.userId, landed),
      [
        clearCookie(EMAIL_COOKIE, secure),
        clearCookie(EMAIL_CONSENT_COOKIE, secure),
        // The browser's answer, made to say what the account now holds.
        ...consentCookies,
        // No Max-Age: a session cookie, gone when the browser closes — the same shape the OAuth
        // callback mints.
        setCookie(SESSION_COOKIE, result.token, { secure }),
      ],
    );
  }

  // ── Everything past here needs the session ────────────────────────────────────────────────
  //
  // A PAGE WITH NO SESSION GOES TO THE FRONT DOOR; A SCRIPT IS TOLD SO IN JSON (#457). The two
  // `session/*` routes below are called by the web app with `fetch` and read as JSON, never
  // navigated to, so a 303 is not an answer they can take: `api.ts` does not follow it, and Chrome
  // records its target as a failed request — one red line in every anonymous visitor's console. A
  // 401 is no better, Chrome logs "Failed to load resource" for it. A 200 whose body carries no
  // token logs nothing, and says exactly what is true. All three measured in Chrome, 2026-09-10.
  const scripted = req.method === "POST"
    && (pathname === `${START_PREFIX}/session/token` || pathname === `${START_PREFIX}/session/signout`);
  // THE ONE ROUTE WITHOUT A SESSION IS THE QUESTIONS THEMSELVES (S8): onboarding runs on the
  // session account, which the first answer creates — so `/start/q` renders and posts without a
  // cookie, and everything else still goes to the front door (or answers a script in JSON).
  const preAccount = userId === null && pathname === `${START_PREFIX}/q`
    && (req.method === "GET" || req.method === "POST");
  if (userId === null && !preAccount) return scripted ? noSession(secure) : seeOther(START_PREFIX);

  // Read once, and NOT non-null asserted. A token can outlive the profile it names — an erasure
  // racing this request, and `deleteUser` revokes tokens rather than waiting for them — and the
  // assertion turned that into a TypeError, which the router's outer catch answers as a JSON 500 on
  // an HTML surface. The front door with the cookie cleared is what that session actually is.
  //
  // On the pre-account path there IS no row yet: the questions render against a blank profile in
  // the browser's own language, and the account — and its language — is created by the first
  // answer that lands, not by a page view.
  const profile = userId === null
    ? blankProfile("pre-account", browserLang(req))
    : await ctx.store.getProfile(userId);
  if (profile === null) {
    return scripted ? noSession(secure) : seeOther(START_PREFIX, [clearCookie(SESSION_COOKIE, secure)]);
  }

  // THE ACCOUNT'S LANGUAGE, and the copy fetched in it — or the browser's, on the one path that
  // runs before an account exists: the pre-account `/q` renders the blank profile in
  // `browserLang(req)`, which is also the language the first answer's account is born into.
  // The words AND the arm's order (ieat-app#2788): this page walks it, so it declares it can. An
  // order this build cannot validate walks the default (`servedOrder`) and is said in the log.
  // An account's page is recorded as served, so its funnel rows carry the arm it walked.
  const view = async (): Promise<{ profile: Profile; content: OnboardingContent; order?: readonly string[] }> => {
    const signals = webSignals(profile.lang, req);
    const served = userId === null ? await onboardingServedFor(ctx.deps, userId, signals) : await serveOnboarding(ctx.deps, userId, signals);
    if (orderFellBack(served.order)) console.error("[eait] /start: served order failed validation, walking the default");
    return { profile, ...served };
  };

  if (pathname === `${START_PREFIX}/q`) {
    const { profile, content, order } = await view();

    // COUNTRY IS NOT A WALK QUESTION (S8): it waits for the sign-up and is asked on its own
    // screen after it (`/start/country`), preselected where the browser's languages already
    // answer it. The W2 walk keeps the field questions plus the `baseline` and `prelim`
    // interstitials, in the served order — `walkFor` is the one place that walk is built.
    const walk = walkFor(profile, content, order);
    // `diet` and `medical` are the two prompts whose answer the profile cannot SHOW mid-run: a
    // Balanced pick stores no tag, and `medical` reads as answered only once `onboarded_at` lands
    // — the binding's resume rule, which a mid-walk request cannot tell from "was just answered".
    // The `asked` params are THIS RUN's memory of them: each POST appends the prompt it wrote to
    // the redirect, and every rendered form carries the set forward in its action. Honored ONLY
    // for those two ids — a crafted `?asked=height_cm` is ignored — and absent from a fresh URL,
    // so a Balanced picker who left mid-run is still asked the diet once more on return, which is
    // the accepted re-ask the same binding describes.
    const asked = new Set<string>(
      url.searchParams.getAll("asked").filter((a) => a === "diet" || a === "medical"),
    );
    // The open question is the first FIELD prompt not yet answered — the interstitials draw no
    // field, so they are never "open"; they are shown only by the `?show=` a POST redirects to.
    const openIndex = walk.findIndex(
      (p) => p.field !== undefined && !isAnswered(p, profile) && !asked.has(p.id),
    );
    // What the just-rendered form posts to — the set travels inside the walk, never into history.
    const askPath = asked.size === 0
      ? `${START_PREFIX}/q`
      : `${START_PREFIX}/q?${[...asked].map((a) => `asked=${a}`).join("&")}`;
    // The system the controls display in: the stored preference, else the browser's region —
    // the same default the phone applies (`defaultUnits`), so a US browser opens on imperial.
    const units: UnitSystem = profile.units
      ?? defaultUnits(
        regionOfTag(acceptLanguageTags(req.headers.get("accept-language"))[0] ?? "") ?? "",
      );
    /** A `?draft=` carries a typed-but-uncommitted answer across the unit toggle — metric. */
    const draftParam = url.searchParams.get("draft");
    const draft = draftParam !== null && Number.isFinite(Number(draftParam)) && Number(draftParam) > 0
      ? Number(draftParam) : undefined;
    // BACK (#53): an answered question, shown again to change. Only a FIELD before the open
    // question — the interstitials ask nothing, and what is past the open one has no answer.
    const editable = (id: unknown): number => {
      const i = walk.findIndex((p) => p.id === id);
      return i !== -1 && walk[i]!.field !== undefined
        && (openIndex === -1 || i < openIndex) && isAnswered(walk[i]!, profile) ? i : -1;
    };

    // Pre-account only: the ad's click params, carried as a hidden field to the first answer.
    const landing = userId === null ? clickParamsOf(url.searchParams) : "";
    const askAt = (
      index: number, error: string | null, actions: Action[] = [], draftKg?: number, typed?: string[],
    ) =>
      html(renderQuestion(
        walk, index, profile, content, error, actions, draftKg ?? draft,
        typed ?? (index === openIndex ? undefined : currentAnswer(walk[index]!, profile)),
        askPath, units, order, landing,
      ));
    const ask = (error: string | null, actions: Action[] = [], draftKg?: number) =>
      askAt(openIndex, error, actions, draftKg);

    if (req.method === "GET" && url.searchParams.has("edit")) {
      const i = editable(url.searchParams.get("edit"));
      if (i === -1) return seeOther(askPath);
      const kg = walk[i]!.id === "target_weight_kg" ? profile.target_weight_kg ?? undefined : undefined;
      if (userId !== null) void funnel(ctx.deps, req, userId, content, walk[i]!.place, "view");
      return askAt(i, null, [], kg);
    }

    // THE INTERSTITIALS: `baseline`, `prelim` and the three value beats, wherever the served order puts them.
    // They write nothing, so they are reached only by `?show=` — the POST of the question before
    // them redirects to it, and the page's Continue is a plain GET back to the walk. A `show`
    // that is not the next beat (an id the walk does not hold, or one sitting after the open
    // question) is not an error — it is the walk.
    if (req.method === "GET" && url.searchParams.has("show")) {
      const showId = url.searchParams.get("show");
      const i = walk.findIndex((p) => p.id === showId);
      const auto = i !== -1 && walk[i]!.kind === "auto" ? walk[i]! : null;
      const beforeOpen = auto !== null && (openIndex === -1 || i < openIndex);
      const ready = auto !== null && walk.slice(0, i).every(
        (p) => p.field === undefined || isAnswered(p, profile) || asked.has(p.id),
      );
      if (auto === null || !beforeOpen || !ready) return seeOther(askPath);
      // Continue goes to the next card when one follows, else back into the walk (the plan).
      const following = walk[i + 1];
      const onward = following !== undefined && following.kind === "auto"
        ? `${askPath}${askPath.includes("?") ? "&" : "?"}show=${following.id}` : askPath;
      if (userId !== null) void funnel(ctx.deps, req, userId, content, auto.place, "view");
      // The example meal (#4021) is the country's: the answer once there is one, else the browser's
      // whole Accept-Language through `resolveCountry`, each tag's region or language in its order.
      const example = auto.place === "example"
        ? await servedExample(ctx.deps, [profile.country, resolveCountry({ languages: acceptLanguageTags(req.headers.get("accept-language")) }).country], profile.lang)
        : undefined;
      return html(interstitial(auto.place as Parameters<typeof interstitial>[0], profile, content, profile.lang, onward, backBefore(walk, i), order, example));
    }

    if (req.method === "GET") {
      if (openIndex === -1) return seeOther(`${START_PREFIX}/plan`);
      // The goal was just flipped mid-question, so the target is asked again in the words the app
      // uses for it rather than in silence.
      const switched = url.searchParams.has("switched") && profile.goal !== null
        ? switchedLine(profile.goal, profile.lang, content.refusals)
        : null;
      // No account yet means nobody to own the first question's view; its answer is the first row.
      if (userId !== null) void funnel(ctx.deps, req, userId, content, walk[openIndex]!.place, "view");
      return ask(switched);
    }

    if (req.method === "POST") {
      const form = await req.formData().catch(() => null);
      if (form === null) return seeOther(`${START_PREFIX}/q`);

      // THE UNIT TOGGLE IS A POST — it writes a preference, and a write is never a GET. It stores
      // the choice (`units` carries to every later screen) and carries the typed draft across the
      // system change, converted at the door: the ruler redraws in the new units with the same
      // number on it.
      const setunits = form.get("setunits");
      if (userId !== null && (setunits === "metric" || setunits === "imperial")) {
        const outcome = await patchProfile(ctx.deps, userId, { units: setunits });
        if (outcome && !outcome.ok) return ask(null);
        const promptId = form.get("from");
        const p = walk.find((x) => x.id === promptId);
        const params = new URLSearchParams();
        for (const a of asked) params.append("asked", a);
        const d = form.get("draft");
        if (p?.field !== undefined && d !== null) {
          const n = Number(d);
          if (Number.isFinite(n) && n > 0) {
            const metric = p.field === "height_cm"
              ? heightToCm(units, n)
              : (p.field === "weight_kg" || p.field === "target_weight_kg")
                ? weightToKg(units, n)
                : n;
            params.set("draft", String(Math.round(metric * 10) / 10));
          }
        }
        return seeOther(`${START_PREFIX}/q${params.size === 0 ? "" : `?${params}`}`);
      }

      // THE FIRST ANSWER CREATES THE ACCOUNT (S8). Onboarding runs on the session account — this
      // surface's version of the phone's device account — so the answers are already the
      // account's when Apple or Google attaches at sign-up. Only an answer that LANDS creates
      // one: a refused first answer re-renders against the blank profile and leaves no row,
      // which is also why a page view never creates anything.
      if (userId === null) {
        // Client input, so it goes through the allow-list again: a crafted `email=` is dropped.
        const posted = form.get("landing");
        const landing = clickParamsOf(new URLSearchParams(typeof posted === "string" ? posted : ""));
        const open = walk.find((p) => p.field !== undefined);
        if (open === undefined || form.get("prompt") !== open.id) {
          return seeOther(landing === "" ? `${START_PREFIX}/q` : `${START_PREFIX}/q?${landing}`);
        }
        // The under-sixteen confirm can only be offered by a walk that has an account; posted
        // without one it is still honoured — nothing was ever kept, which is what the page says.
        if (form.get("confirm") === "under-age") {
          const card = UNDER_AGE_CARD(profile.lang);
          return html(stopped(card.title, card.body, UNDER_AGE_LINES(profile.lang).stopped, profile.lang));
        }
        const typed = form.getAll("answer").filter((v): v is string => typeof v === "string");
        // The number is read in the system the PAGE carried, not a fresh resolution — the hidden
        // `units` field is the toggle's state at render, and it is what the answer was typed in.
        const postedUnits = form.get("units");
        const answer = answerFor(open, typed, profile, content,
          postedUnits === "metric" || postedUnits === "imperial" ? postedUnits : units, form);
        const retry = (error: string | null, actions: Action[] = []) =>
          html(renderQuestion(walk, walk.indexOf(open), profile, content, error, actions, undefined,
            typed.length > 0 ? typed : undefined, askPath, units, order, landing));
        if (answer.kind === "missing") return retry(pageCopyFor(profile.lang).answerRequired);
        if (answer.kind === "ambiguous-age") {
          const age = AMBIGUOUS_AGE(profile.lang, content.refusals);
          return retry(age.line(answer.age), [
            { name: "age", value: String(answer.age), label: age.confirm(answer.age) },
          ]);
        }
        if (answer.kind === "under-age") {
          const under = UNDER_AGE_LINES(profile.lang);
          return retry(under.ask, [{ name: "confirm", value: "under-age", label: under.confirm }]);
        }
        if (answer.kind === "refuse") return retry(answer.line);
        // Charged like `/v1/auth/device`, because it IS that route's job under S8: a sessionless
        // answer mints an account, so the per-address allowance is what stands between a bot
        // walking this form and a `users` row per POST. Charged after validation — a refused
        // answer creates nothing and spends nothing either.
        const wait = ctx.limitAuth();
        if (wait !== null) return tooManyAttempts(wait, profile.lang);
        const fresh = await ctx.store.createUser(profile.lang);
        const patch: PatchProfileRequest = (postedUnits === "metric" || postedUnits === "imperial")
          ? { ...answer.patch, units: postedUnits } : answer.patch;
        const outcome = await patchProfile(ctx.deps, fresh, patch);
        if (outcome && !outcome.ok) return retry(refusalText(outcome.rejected, profile.lang));
        void funnel(ctx.deps, req, fresh, content, open.place, "answer", open.field,
          open.field === undefined ? undefined : (answer.patch as Record<string, unknown>)[open.field]);
        const token = await ctx.store.issueToken(fresh);
        // The banner's answer, kept on the account so the RevenueCat webhook can honour it when this
        // account buys on the web. No answer writes nothing. A failed write never fails the answer,
        // and sends no visit: an Accept the account does not hold is not one to act on.
        const kept = consent === null ? false : await keepConsent(ctx.store, fresh, consent === "accept");
        // The account's one AppsFlyer visit, fire-and-forget: it never throws and the 303 never
        // waits on it.
        void sendWebVisit(ctx.deps.config, {
          userId: fresh, clickParams: landing, origin: ctx.origin,
          ip: observedAddress(req, ctx.peerAddress), userAgent: req.headers.get("user-agent"),
          consented: kept && consent === "accept",
        });
        return seeOther(`${START_PREFIX}/q`, [setCookie(SESSION_COOKIE, token, { secure })]);
      }

      // The open question is the server's to decide, so a post naming a LATER one is dropped rather
      // than applied: the profile is what says where somebody is, on this surface exactly as in the
      // app. An EARLIER, answered one is Back's change (#53), written the same way and then resumed.
      const editIndex = form.get("prompt") === walk[openIndex]?.id ? -1 : editable(form.get("prompt"));
      if (editIndex === -1 && (openIndex === -1 || form.get("prompt") !== walk[openIndex]!.id)) {
        return seeOther(openIndex === -1 ? `${START_PREFIX}/plan` : askPath);
      }
      const at = editIndex === -1 ? openIndex : editIndex;
      const open = walk[at]!;
      // A refused answer is shown back as typed (#53): wiping the box made the person retype it.
      const typed = form.getAll("answer").filter((v): v is string => typeof v === "string");
      // `shown` overrides it with the metric value the controls read (`shownAs`): an imperial answer
      // was typed in inches or pounds, and shown back raw it was converted a second time.
      const retry = (error: string | null, actions: Action[] = [], draftKg?: number, shown?: string[]) =>
        askAt(at, error, actions, draftKg, shown ?? (typed.length > 0 ? typed : undefined));

      // The wrong-direction refusal's own escape: usually the goal was mistapped, not the number.
      // It is offered only after a target was refused, so whatever target is stored belongs to the
      // goal being left; it goes with it, and the walk asks the target again (ieat-app#3035).
      const switchTo = form.get("switch");
      if (typeof switchTo === "string" && (switchTo === "lose" || switchTo === "gain")) {
        await patchProfile(ctx.deps, userId, { goal: switchTo, target_weight_kg: null });
        return seeOther(`${START_PREFIX}/q?switched=1`);
      }

      // The ambiguity resolved as an age. Trusted only because it is one of the values
      // `checkNumber` itself named ambiguous, and re-checked below like any other answer.
      const asAge = form.get("age");
      if (typeof asAge === "string" && /^\d{2}$/.test(asAge)) {
        const outcome = await patchProfile(ctx.deps, userId, { age: Number(asAge) });
        if (outcome && !outcome.ok) return retry(refusalText(outcome.rejected, profile.lang));
        return seeOther(askPath);
      }

      // The under-sixteen stop, taken. The account goes: "nothing you told me is kept" is a
      // promise, and the goal and the sex answered a minute ago are already rows.
      if (form.get("confirm") === "under-age") {
        await ctx.store.deleteUser(userId);
        const card = UNDER_AGE_CARD(profile.lang);
        return html(stopped(card.title, card.body, UNDER_AGE_LINES(profile.lang).stopped, profile.lang), 200, {
          cookies: [clearCookie(SESSION_COOKIE, secure)],
        });
      }

      const answers = form.getAll("answer").filter((v): v is string => typeof v === "string");
      // Same rule as the first answer: the hidden `units` field is the toggle the page showed,
      // and the number converts in it — a stale render must not reinterpret what was typed.
      const postedUnits = form.get("units");
      const answer = answerFor(open, answers, profile, content,
        postedUnits === "metric" || postedUnits === "imperial" ? postedUnits : units, form);
      if (answer.kind === "missing") return retry(pageCopyFor(profile.lang).answerRequired);
      if (answer.kind === "ambiguous-age") {
        // The quick reply takes it as an age; four digits in the box take it as the year.
        const age = AMBIGUOUS_AGE(profile.lang, content.refusals);
        return retry(age.line(answer.age), [
          { name: "age", value: String(answer.age), label: age.confirm(answer.age) },
        ]);
      }
      if (answer.kind === "under-age") {
        // Offered ONCE, in case a typo got us here. Confirming is what takes the stop.
        const under = UNDER_AGE_LINES(profile.lang);
        return retry(under.ask, [{ name: "confirm", value: "under-age", label: under.confirm }]);
      }
      if (answer.kind === "refuse") {
        const shown = answer.shown !== undefined ? [answer.shown] : undefined;
        return retry(answer.line, answer.switchTo
          ? [{
              name: "switch",
              value: answer.switchTo,
              label: answer.switchTo === "lose"
                ? content.refusals.direction.switchToLose
                : content.refusals.direction.switchToGain,
            }]
          : [], undefined, shown);
      }
      // COMPLETION RIDES THE LAST QUESTION'S PATCH, whichever one it is — country is a screen of its
      // own after the offer, and the web walk does not ask the streak goal; neither is in this
      // walk. It goes on the patch rather than a second POST so a partial write can never mark a run
      // complete.
      const lastField = walk.length - 1 - [...walk].reverse().findIndex((p) => p.field !== undefined);
      const patch: PatchProfileRequest = {
        ...(editIndex === -1 && at === lastField
          ? { ...answer.patch, complete_onboarding: true }
          : answer.patch),
        ...(postedUnits === "metric" || postedUnits === "imperial" ? { units: postedUnits } : {}),
      };
      const outcome = await patchProfile(ctx.deps, userId, patch);
      if (outcome && !outcome.ok) {
        // Refused by the server (the healthy-BMI floor): shown back as sent, metric — see `shownAs`.
        const sent = open.field !== undefined ? (answer.patch as Record<string, unknown>)[open.field] : undefined;
        return retry(refusalText(outcome.rejected, profile.lang), [], undefined,
          typeof sent === "number" ? [String(sent)] : undefined);
      }
      void funnel(ctx.deps, req, userId, content, open.place, "answer", open.field,
        open.field === undefined ? undefined : (answer.patch as Record<string, unknown>)[open.field]);
      if (editIndex === -1 && at === lastField) void funnel(ctx.deps, req, userId, content, "summary", "complete");
      // The completing patch lands on the plan, which draws its own reveal — after the cards, if any.
      // What comes next is read from the walk the ANSWER produced (ieat-app#2979): an answer that
      // removes the questions after it (maintain drops target and pace; never-counted the barrier)
      // leaves the beat beyond them next — the app's `nextPlace` reads it the same way.
      const walked = outcome?.ok ? walkFor(outcome.view.profile, content, order) : walk;
      const here = walked.findIndex((p) => p.id === open.id);
      const trailing = editIndex === -1 ? (here === -1 ? walk[at + 1] : walked[here + 1]) : undefined;
      if (editIndex === -1 && at === lastField && trailing?.kind !== "auto") return seeOther(`${START_PREFIX}/plan`);
      // The walk's memory of the two answers a mid-run GET cannot see (see `asked` above): the
      // redirect appends the prompt just written so the next page knows it was passed — and if
      // the next beat is a card rather than a question, `?show=` names it.
      const nextAsked = new Set(asked);
      if (open.id === "diet" || open.id === "medical") nextAsked.add(open.id);
      const params = new URLSearchParams();
      const next = trailing;
      if (next !== undefined && next.kind === "auto") params.set("show", next.id);
      for (const a of nextAsked) params.append("asked", a);
      const qs = params.size === 0 ? "" : `?${params}`;
      return seeOther(`${START_PREFIX}/q${qs}`);
    }
  }
  // Past the questions, null is not a state a session can be in — the gate above let it through
  // for `/start/q` alone, and this line is what the compiler learns that from.
  if (userId === null) return notFound();

  // ── THE BEARER THIS PAGE'S JAVASCRIPT MAY HOLD (#407) ─────────────────────────────────────
  //
  // The web app on this origin talks to `/api/v1/*`, and that API is bearer-only — deliberately,
  // because an API that accepts a cookie is an API another origin can post to on a signed-in
  // browser. So the bundle needs a token, and this is the one place it can get one.
  //
  // A SECOND TOKEN, NOT THE COOKIE'S OWN VALUE. The session cookie is HttpOnly precisely so script
  // cannot read it; handing its value back would undo that. A separate token means the cookie
  // never enters JavaScript and the two can be revoked apart — and the mint records WHICH session
  // it came from, as the parent's hash, so sign-out can end exactly that family (calodex_app#5534).
  //
  // IN THE BODY, NEVER IN A URL. A bearer in a query string lands in history, in a `Referer` and in
  // every log between here and the browser — the thing this document refuses by name.
  //
  // A POST, so `SameSite=Lax` is the guard. A cross-site GET navigation carries a Lax cookie and a
  // cross-site POST does not, which is why every write on this surface is a POST; minting a
  // credential is a write.
  // ── ENDING THE SESSION, WHICH IS A SERVER-SIDE ACT ───────────────────────────────────────
  //
  // The web app's Sign out cleared a variable in its own module and nothing else. The cookie is
  // HttpOnly, so script cannot clear it, and it stayed valid — the very next press of "Sign in"
  // answered 303 to the diary and minted a fresh bearer from the SAME session. On a shared browser
  // that is the next person reading the last person's diary, having supplied no credential.
  //
  // `revokeBrowserSession`, not `revokeToken`: the page holds a SECOND credential minted from this
  // same session above, and there is no way for it to hand that one back — so the store follows
  // the parent link written at the mint and ends the cookie's token and every bearer that came
  // from it. And not `revokeTokensFor` either (calodex_app#5534): the panel promises "Sign out of
  // this browser", and the sweep that ends the phone in the person's pocket is the OTHER row,
  // "Sign out everywhere".
  //
  // A POST, like every other write here: a GET that ends a session is a session another site can
  // end with an <img> tag.
  if (req.method === "POST" && pathname === `${START_PREFIX}/session/signout`) {
    await ctx.store.revokeBrowserSession(userId, session);
    const headers = new Headers({ "content-type": "application/json", "cache-control": "no-store" });
    // Cleared on the way out, so the browser stops presenting a token that is already dead.
    headers.append("set-cookie", clearCookie(SESSION_COOKIE, secure));
    return new Response(JSON.stringify({ ok: true }), { headers });
  }

  if (req.method === "POST" && pathname === `${START_PREFIX}/session/token`) {
    // WITH A LIFETIME OF ITS OWN, not the phone's six idle months. This token is re-minted from the
    // cookie on every page load and after any 401, so the long one buys the browser nothing and
    // leaves a working credential behind for every tab anybody ever opened — on the origin that
    // also serves the admin. See `BROWSER_SESSION_TTL_MS`.
    return new Response(JSON.stringify({ token: await ctx.store.issueToken(userId, BROWSER_SESSION_TTL_MS, session) }), {
      headers: {
        "content-type": "application/json",
        // Not a page, and not something an intermediary may keep.
        "cache-control": "no-store",
      },
    });
  }

  // ── The country, asked after the offer (#3752) ────────────────────────────────────────────
  //
  // It tunes the analyzer's cuisine and nothing else, so it is the one answer that was willing to
  // wait: out of the questions, and on a screen of its own once the plans are behind the walk.
  // The browser's languages usually already answer it — the screen is still shown, with that
  // answer preselected, because a person confirming where they live is a better country than a
  // header guessing it.
  if (pathname === `${START_PREFIX}/country`) {
    const { content } = await view();
    const lang = profile.lang;
    // Before the plan exists this screen means nothing; once the answer is stored it never means
    // anything again. Both resume the session where its account actually is.
    if (profile.onboarded_at === null) return seeOther(`${START_PREFIX}/q`);
    if (countryAnswered(profile)) return seeOther(await resumeTo(ctx, userId, profile));
    // `enabled` is still the admin's switch, here as it was in the walk: a screen switched off is
    // a question this deployment does not put to anybody, and the step collapses to the handoff.
    if (disabledScreens(content).includes("country")) {
      return seeOther(ctx.hasWebApp ? "/" : CHAT_PATH);
    }

    // Resolved the way `/start/q` used to resolve it (#365): the browser's regions, then its
    // languages, then the sign-in address — `emailForUser` exists so that a code is the only
    // thing that leaves the server. Here it preselects rather than writes.
    const tags = acceptLanguageTags(req.headers.get("accept-language"));
    const resolved = resolveCountry({
      regions: tags.map(regionOfTag),
      languages: tags,
      email: await ctx.store.emailForUser(userId),
    });
    const prompt = promptById("country")!;
    const query = url.searchParams.get("q") ?? "";
    // The offer list, once: the POST below validates against it, and so does the `answer` a
    // no-script search carries back — the same form's checked radio, re-arriving as a query param.
    const offeredValues = optionsFor(prompt, content, lang, null, profile.goal).map((o) => o.value);
    // A filtered page keeps its pick: `answer` in the query beats the resolved hint, but only
    // once it has proven to be one of the offered values.
    const asked = url.searchParams.get("answer");
    const selected: CountryCode | null = asked !== null && offeredValues.includes(asked)
      ? asked as CountryCode
      : resolved.country === "other" ? null : resolved.country;
    // The board is the 16-country one (W3): the ask, the search field, the flag grid with the
    // resolved pick preselected — `country()` draws it, not the walk's `question()`. The sentinel's
    // label is the content's own — the validator requires it, so there is no English fallback.
    const ask = (error: string | null) => html(country({
      ask: askLines(prompt, { content, lang }, profile)[0] ?? "",
      placeholder: content.screens.find((s) => s.id === "country")?.asks.country?.placeholder ?? "",
      options: countryOptions(lang),
      selected,
      otherLabel: screenOptions(content, "country").other!.label,
      query,
      error,
      action: `${START_PREFIX}/country`,
      lang,
    }));

    if (req.method === "GET") return ask(null);
    if (req.method === "POST") {
      const form = await req.formData().catch(() => null);
      const chosen = form?.get("answer");
      // Only what the screen offered — the answer is a country code or `other`, and anything else
      // is the question re-asked rather than a value stored.
      if (typeof chosen !== "string" || !offeredValues.includes(chosen)) {
        return ask(pageCopyFor(lang).answerRequired);
      }
      await patchProfile(ctx.deps, userId, { country: chosen });
      // The stored profile read above still says country=null. Onboarded, signed in, country just
      // written: no friend's-link step is asked (#3878). A link the walk arrived with
      // (`?ref=`) is applied silently; a refusal (own, already, paid) is not worth a screen.
      const ref = normalizeReferralCode(cookies[REF_COOKIE] ?? "");
      // Silent or not, redeeming is a credential guessed against every account: it spends the
      // per-address allowance the API's redeem route takes. A refusal to spend skips the redemption
      // rather than the country answer — nothing about the step is user-visible.
      if (ref !== null && ctx.limitReferral() === null) await redeemReferral(ctx.deps, userId, ref);
      return seeOther(ctx.hasWebApp ? "/" : CHAT_PATH, ref === null ? [] : [clearCookie(REF_COOKIE, secure)]);
    }
    return notFound();
  }

  // ── An old link to the streak goal (#3906) ─────────────────────────────────────────────
  //
  // The walk no longer asks it: the app's tail is summary → paywall → country → health, and the
  // streak goal comes after the first verdict and its paywall (the phone's `onboarding/streak`;
  // the web app's Home after its offer, where there is one: `screens/streak-ask.ts`). Asked
  // here, between the plan and the paywall, a goal with kg per option read as a pace question
  // asked too late. The route stays only so a bookmark or an old build's link lands wherever the
  // walk actually is; it renders nothing and writes nothing.
  if (pathname === STREAK_PATH) return seeOther(await resumeTo(ctx, userId, profile));

  // ── An old link to the friend's-link step (#3878) ─────────────────────────────────────────
  //
  // The step is gone: a `/r/` code the walk carries is applied silently at the country. The route
  // stays only so a bookmark, an old build's handoff or a shared screenshot's URL lands somewhere
  // sensible — at the country while it is still owed, and in the product after it.
  if (pathname === REFERRAL_PATH) {
    const handoff = ctx.hasWebApp ? "/" : CHAT_PATH;
    if (profile.onboarded_at === null) return seeOther(`${START_PREFIX}/q`);
    if (!countryAnswered(profile)) return seeOther(`${START_PREFIX}/country`);
    return seeOther(handoff);
  }

  // ── The thread ────────────────────────────────────────────────────────────────────────────
  if (pathname === CHAT_PATH || pathname.startsWith(`${CHAT_PATH}/`)) {
    // Onboarding first, exactly as the app has it: the engine answers `not-onboarded` to every turn
    // until the plan exists, and a chat page that could only refuse is a page with nothing on it.
    const full = await profileView(ctx.deps, userId);
    if (!full || !full.onboarded) return seeOther(`${START_PREFIX}/q`);

    if (req.method === "GET" && pathname === CHAT_PATH) {
      const { entries } = await chatHistory(ctx.deps, userId, { limit: CHAT_PAGE_LINES });
      // The proposal is not a thread line until it is confirmed, so it is carried across the
      // redirect by id and read back HERE — through the user-scoped `getPending`, which is what
      // makes an id from a query string safe: another account's proposal simply resolves to null.
      const held = url.searchParams.get("pending");
      const pending = held === null ? null : await ctx.store.getPending(userId, held);
      const proposal: ChatProposal | null = pending === null ? null : {
        pendingId: pending.id,
        title: pending.analysis.items.map((i) => i.name).join(", ") || pageCopyFor(profile.lang).chatAMeal,
        kcal: Math.round(pending.analysis.kcal),
        proteinG: Math.round(pending.analysis.protein_g),
      };
      return html(chat({
        lines: entries.map((e) => threadLine(e, profile.lang)),
        notice: noticeText(url.searchParams.get("notice"), profile.lang),
        proposal,
        lang: profile.lang,
      }));
    }

    // EVERY WRITE IS A POST ANSWERING 303, and both halves of that are load-bearing. A POST is what
    // a `SameSite=Lax` cookie is not sent with cross-site, which is this surface's CSRF defence;
    // the redirect is what stops a refresh re-sending the turn, on a page whose only control is a
    // form and whose user has no undo.
    const back = (notice?: string | undefined) =>
      seeOther(notice ? `${CHAT_PATH}?notice=${notice}` : CHAT_PATH);
    if (req.method !== "POST") return notFound();

    // CHECKED BEFORE PARSING, the rule the photo route in `api/routes.ts` states: `req.formData()`
    // buffers the whole body, so a size check after it has run protects nothing — the allocation it
    // was meant to prevent has already happened. Absent is refused rather than read as zero, the
    // same call the Apple callback above makes and for the same reason (#208): `Number(null)` is 0,
    // so a chunked body was the one shape that walked past this. `too-large` is the notice because
    // it is the only honest one — a length nobody declared cannot be allowed — and inventing a
    // second notice would put a new sentence in front of a user for a request a browser never sends.
    const length = req.headers.get("content-length");
    const declared = length === null ? NaN : Number(length);
    if (!Number.isFinite(declared) || declared > ctx.deps.config.maxUploadBytes) return back("too-large");

    // The billed routes take the allowance BEFORE the body is read, which is where
    // `api/routes.ts` takes it too: an account that is already over should not be able to make this
    // server buffer a multipart upload to find that out. Confirm and cancel are not billed and do
    // not take it — they write no analysis. `say` is the typed road, `photo` the photo one; the
    // gate's `scope` names the notice — `cap-user` for a paid account's own counter.
    const billed = pathname === `${CHAT_PATH}/say` || pathname === `${CHAT_PATH}/photo`;
    const gate = billed ? await ctx.limitAnalysis?.(userId, pathname === `${CHAT_PATH}/say`) : null;
    if (gate) return back(`cap-${gate.scope}`);

    const form = await req.formData().catch(() => null);
    const field = (name: string): string => {
      const v = form?.get(name);
      return typeof v === "string" ? v.trim() : "";
    };

    if (pathname === `${CHAT_PATH}/photo`) {
      // flatMap rather than a filter predicate: it narrows the element type without asserting one,
      // so a string-valued "photo" field is dropped as the malformed input it is — and so is the
      // empty part a browser sends when the file chooser was never opened.
      const files = form?.getAll("photo").flatMap((f) => (typeof f === "string" || f.size === 0 ? [] : [f])) ?? [];
      if (files.length === 0) return back("no-photo");
      if (files.length > ctx.deps.config.maxPhotosPerMeal) return back("too-many");
      if (files.reduce((n, f) => n + f.size, 0) > ctx.deps.config.maxUploadBytes) return back("too-large");
      const caption = field("caption");
      if (caption.length > MAX_USER_LINE) return back("too-long");

      // Several files are ANGLES OF ONE MEAL. Thunks, so nothing is read until the engine has
      // passed the caps — and the JPEG sniff inside it still runs before the charge, which is what
      // keeps a HEIC from spending somebody's sample. No streaming here: with no JavaScript on this
      // page there is nothing to deliver progress to. The browser session is itself the anonymous
      // account's credential, so no identity gate stands in front of the meal.
      const result = await logPhotoMeal(ctx.deps, userId, {
        images: files.map((f) => async () => new Uint8Array(await f.arrayBuffer())),
        ...(caption ? { caption } : {}),
      });
      return back(noticeFor(result));
    }

    if (pathname === `${CHAT_PATH}/say`) {
      const text = field("text");
      // Neither of these reaches the engine, so neither spends an analysis: an empty submit is a
      // stray Enter, and a body past the cap is refused by the same number the app enforces.
      if (text === "") return back();
      if (text.length > MAX_USER_LINE) return back("too-long");

      const result = await handleText(ctx.deps, userId, { text });
      if (result.kind === "proposed") {
        return seeOther(`${CHAT_PATH}?pending=${encodeURIComponent(result.pendingId)}`);
      }
      return back(noticeFor(result));
    }

    if (pathname === `${CHAT_PATH}/confirm` || pathname === `${CHAT_PATH}/cancel`) {
      const pendingId = field("pendingId");
      if (pendingId === "") return back("expired");
      const result = pathname.endsWith("/confirm")
        ? await confirmPendingMeal(ctx.deps, userId, pendingId)
        : await cancelPendingMeal(ctx.deps, userId, pendingId);
      // `expired` is also what another account's id resolves to, and deliberately reads the same:
      // the page must not become a way to ask whether some proposal exists somewhere.
      if (result.kind === "expired") return back("expired");
      return back(noticeFor(result));
    }

    return notFound();
  }

  // ── Connect Telegram: a code minted at the tap, and the browser sent to the bot with it ─────
  //
  // MINTED HERE, NOT WHEN THE PLAN IS DRAWN. A code lives five minutes (`PAIR_TTL_MS`), and a plan
  // page is read for longer than that; minted at the press, the bot has it within seconds. A POST
  // like every other write on this surface, on the session-minting allowance like the app's own
  // mint route.
  //
  // 404 while the connector is off, like every surface here that is not configured.
  if (req.method === "POST" && pathname === `${START_PREFIX}/telegram`) {
    if (config.telegramBotUsername === "") return notFound();
    const wait = ctx.limitAuth();
    // THE ACCOUNT'S language, not the browser's. The two callers above are pre-session and have
    // only the header; this one is behind the cookie and read `profile` a hundred lines ago, so
    // the argument in `tooManyAttempts` for spending nothing on a request we have decided not to
    // serve does not apply — there is no query to save.
    if (wait !== null) return tooManyAttempts(wait, profile.lang);
    const { code } = await mintPairingCode(ctx.deps, userId);
    return seeOther(`https://t.me/${config.telegramBotUsername}?start=${code}`);
  }

  /**
   * THE LANGUAGE PICKER'S WRITE, and it is not a second endpoint.
   *
   * It calls `patchProfile` — the same engine function `PATCH /v1/profile` calls, with the same
   * validation of `lang` against `LANGS` — and then redirects back to the page, which re-renders in
   * the new language because every renderer reads `profile.lang`. There is one place a language is
   * stored and one place it is validated; this is a form in front of them.
   *
   * A POST, like every other write here: `SameSite=Lax` withholds the cookie from a cross-site POST
   * and that is this surface's CSRF defence. The 303 is what stops a refresh re-sending it.
   *
   * A code outside `LANGS_READY` is REFUSED rather than stored. `patchProfile` accepts anything in
   * `LANGS` — the wider set the model answers in — and that is right for the API, where a phone may
   * legitimately ask for a language the browser pages have no words in. Here the select only offers
   * the ready ones, so anything else is a crafted form post, and honouring it would leave somebody
   * on a page of English with a picker that says otherwise.
   */
  if (req.method === "POST" && pathname === `${START_PREFIX}/language`) {
    const form = await req.formData().catch(() => null);
    const asked = form?.get("lang");
    if (typeof asked !== "string" || !(LANGS_READY as readonly string[]).includes(asked)) {
      return seeOther(`${START_PREFIX}/plan`);
    }
    await patchProfile(ctx.deps, userId, { lang: asked as Lang });
    return seeOther(`${START_PREFIX}/plan`);
  }

  if (req.method === "GET" && pathname === `${START_PREFIX}/plan`) {
    const full = await profileView(ctx.deps, userId);
    if (!full || !full.onboarded) return seeOther(`${START_PREFIX}/q`);
    // The page's every figure is the engine's: `profileView` already ran `explainTargets`, and the
    // headline is the plan card's own — `planHeadline`, the S6-exempt sentence, which the renderer
    // computes over that same basis rather than retyping a number.
    const { content, order } = await onboardingServedFor(ctx.deps, userId, webSignals(profile.lang, req));
    // The plan's own dash is `dash("summary")` inside the renderer — the walk's last segment.
    return html(plan({
      profile: full.profile,
      targets: full.targets,
      basis: full.basis,
      projection: projectGoal(full.profile, full.basis),
      content,
      next: `${START_PREFIX}/offer`,
      back: backBefore(walkFor(full.profile, content, order), Infinity),
      order,
      hasWebApp: ctx.hasWebApp,
      lang: profile.lang,
    }));
  }

  // ── The soft offer (#42) — the plan's one ask, with a way past it. ──────────────────────────
  //
  // The × is not decoration: the welcome's promise is "nothing to pay until the plan and the
  // first verdict", and the close is what keeps it — the flow's own next place, worked out
  // below. With no checkout configured there is nothing to offer at all, so the route
  // answers as if it were declined: straight there.
  // THE PAID LINKS, one per configured plan (#77). `?plan=` says which — `yearly` is the
  // preselected plan, so a bare link means it — and `exit` is the offer a decline leads to.
  // A plan the operator did not configure is a route that does not exist, the shape the purchase
  // webhook and `/admin` use. The id goes in the URL because RevenueCat's webhook is the only
  // thing that can grant the entitlement and `app_user_id` is how it names the account; it is
  // filled here, from the session, so no page and no client ever carries it. `replaceAll`: a
  // template naming the placeholder twice would otherwise ship the second one literally.
  if (req.method === "GET" && pathname === `${START_PREFIX}/checkout`) {
    const plan = url.searchParams.get("plan");
    const promo = await promoOf(ctx.deps, new Date());
    const target =
      plan === null ? config.webPaywall.yearlyCheckoutUrl || config.webPaywall.monthlyCheckoutUrl
      : plan === "yearly" ? config.webPaywall.yearlyCheckoutUrl
      : plan === "monthly" ? config.webPaywall.monthlyCheckoutUrl
      // `exit` is also gated on the admin's web switch (ieat-app#3155), and closed while a
      // promotion is live (ieat-app#3604) — the same answer the profile sends: off answers like a
      // plan the operator never configured — no route.
      : plan === "exit" ? ((await exitOfferEnabledOf(ctx.deps, promo)).web ? config.webPaywall.exitOfferCheckoutUrl : "")
      // `newyear` exists only while the promotion is live (ieat-app#3604).
      : plan === "newyear" ? (promo === null ? "" : config.promoNewYear?.webCheckoutUrl ?? "")
      : "";
    // A live TRIAL code (calodex#993) answers its own purchase link before the plan is even read:
    // the row's product carries the trial, so `?plan=` means nothing against it. `{userId}` is filled
    // here, from the session, exactly like the plan links.
    // Asking is guessing, so the code is read only inside the sign-in allowance.
    const asked = url.searchParams.get("code");
    const wait = asked === null ? null : ctx.limitAuth();
    // A friend's link is applied BEFORE the payment (calodex_app#4899): after it, the account "has
    // paid" and the country answer refuses the code, so neither side gets its week.
    const pay = async (to: string) => {
      const ref = normalizeReferralCode(cookies[REF_COOKIE] ?? "");
      if (ref === null || ctx.limitReferral() !== null) return seeOther(to);
      try {
        await redeemReferral(ctx.deps, userId, ref);
      } catch (e) {
        console.error(`[eait] checkout: the friend's link was not applied: ${(e as Error | null)?.name ?? "error"}`);
        return seeOther(to);
      }
      return seeOther(to, [clearCookie(REF_COOKIE, secure)]);
    };
    // Over the allowance the code is refused, never silently dropped: a page said "10% off" and a plain link would charge full price.
    if (wait !== null) return tooManyAttempts(wait, profile.lang);
    const held = asked === null ? null : await checkoutPromo(ctx.deps, asked, userId);
    if (held?.kind === "trial") return pay(held.checkoutUrl.replaceAll("{userId}", encodeURIComponent(userId)));
    if (target === "") return notFound();
    const link = target.replaceAll("{userId}", encodeURIComponent(userId));
    // A live discount code (S4, #3695) becomes RevenueCat's own `discount_code`; anything else is the plain link.
    if (held === null) return pay(link);
    const out = new URL(link);
    out.searchParams.set("discount_code", held.discountCode);
    return pay(out.toString());
  }

  // ── Redeem code (S4, kirmalyshev-org/calodex_app#3695) ─────────────────────────────────────
  //
  // The offer's `Redeem code` link. A FREE code grants its days through the engine (`bonus_until`,
  // once per account) and the account goes where × on the last offer step goes; a DISCOUNT code
  // grants nothing and returns to the plans carrying the code, which the checkout turns into
  // RevenueCat's `discount_code`. A code is guessed against the whole table, so a POST takes the
  // sign-in allowance per address, like the friend's link.
  if (pathname === `${START_PREFIX}/redeem`) {
    if (profile.onboarded_at === null) return seeOther(`${START_PREFIX}/q`);
    const lang = profile.lang;
    const words = redeemCopyFor(lang);
    const page = (value: string, notice: { ok: boolean; text: string } | null, continueHref: string | null = null) => html(redeem({
      value, notice, continueHref, action: `${START_PREFIX}/redeem`, closeHref: `${START_PREFIX}/offer`, lang,
    }));
    if (req.method === "GET") return page("", null);
    if (req.method === "POST") {
      const wait = ctx.limitAuth();
      if (wait !== null) return tooManyAttempts(wait, lang);
      const form = await req.formData().catch(() => null);
      const typed = form?.get("code");
      const value = typeof typed === "string" ? typed.slice(0, 40) : "";
      const out = await redeemPromo(ctx.deps, userId, value);
      // Deleted — not merged — under the session (#1342): the same answer a dead cookie gets.
      if (out === null) return seeOther(START_PREFIX, [clearCookie(SESSION_COOKIE, secure)]);
      if (out.kind === "free") {
        // The days landed on the session account, which only this browser's cookie reaches
        // (calodex_app#3899): an account with no sign-in identity is asked to save itself first, so
        // the access reaches the app. Its back arrow goes on to where this went before. The
        // landing account is the answer's own — a merge may have moved it off the cookie's (#1342).
        const landed = out.profile.profile;
        if (await isAnonymous(ctx.deps, landed.user_id)) return seeOther(`${START_PREFIX}/signup?after=redeem`);
        return seeOther(await resumeTo(ctx, landed.user_id, landed));
      }
      if (out.kind === "discount") {
        return page(value, { ok: true, text: fill(words.redeemDiscount, { percent: paywallPercent(out.percent ?? 0, lang) }) }, `${START_PREFIX}/offer?code=${encodeURIComponent(out.code)}`);
      }
      // A TRIAL code lands straight on B, the trial step, carrying nothing but the code (calodex#993).
      if (out.kind === "trial") {
        return seeOther(`${START_PREFIX}/offer?code=${encodeURIComponent(out.code)}`);
      }
      return page(value, { ok: false, text: out.kind === "promo-already" ? words.redeemAlready
        : out.kind === "promo-unknown" ? words.redeemUnknown : words.redeemEnded });
    }
    return notFound();
  }

  if (req.method === "GET" && pathname === `${START_PREFIX}/offer`) {
    if (profile.onboarded_at === null) return seeOther(`${START_PREFIX}/q`);
    // Where × goes is the flow's own next place (#3205): `resumeTo`'s answer — the country
    // question mid-funnel, the product past it. Sign-in is optional, so anonymity changes nothing.
    const loggedMeal = await hasLoggedMeal(ctx.deps, userId);
    const closeTo = await resumeTo(ctx, userId, profile, loggedMeal);
    // Everything sellable, priced and linked by the one function the in-app pay screen reads
    // (`ProfileResponse.paywall`), so this page and `#/pay` cannot drift. C is `exitOffer`: null
    // while the admin's web switch is off or no offer is configured (ieat-app#3155).
    const promo = await promoOf(ctx.deps, new Date());
    const wp = paywallOf(ctx.deps, profile.lang, userId, (await exitOfferEnabledOf(ctx.deps, promo)).web, promo);
    if (wp.yearly === null && wp.monthly === null) return seeOther(closeTo);
    // A → × → B → × → C → × the anonymous tail (ieat-app#3464): B only while the yearly trial is sold,
    // C only while an offer is armed. A step that is not sold is A, never a page the checkout 404s.
    // While the promotion is drawn and `skipTrialStep` (ieat-app#3606), no B: × on its A closes.
    const skipTry = promo?.skipTrialStep === true && wp.promoYearly !== null;
    // A discount code rides the steps only while the server still honours it (S4, #3695). It overrides a
    // trial at checkout, so with one held the plans draw the percent and no trial, and B is skipped.
    const asCode = normalizePromoCode(url.searchParams.get("code"));
    const wait = asCode === null ? null : ctx.limitAuth();
    if (wait !== null) return tooManyAttempts(wait, profile.lang);
    const held = asCode === null ? null : await checkoutPromo(ctx.deps, asCode, userId);
    const discount = held?.kind === "discount" ? held : null;
    const trial = held?.kind === "trial" ? held : null;
    // Only a DISCOUNT rides the steps as `code` (S4, #3695). A TRIAL (calodex#993) lands on B and goes
    // no further: its × is B's plain ×, so the code is not carried past it — a step past B sells the
    // plain plans again, which is what the lead decided (the trial link is the only thing the code buys).
    const code = discount === null ? null : asCode;
    const hasCode = code !== null;
    const trialSteps = trial !== null && wp.yearly !== null;
    const chain: OfferStep[] = paywallChain(trialSteps ? "try" : "plans", {
      try: wp.yearly !== null && wp.yearly.trialDays > 0 && !skipTry && !hasCode, offer: wp.exitOffer !== null,
    });
    const asked = url.searchParams.get("step");
    const step = chain.find((s) => s === asked) ?? chain[0]!;
    const next = chain[chain.indexOf(step) + 1];
    const withCode = (href: string): string => (code === null ? href : `${href}${href.includes("?") ? "&" : "?"}code=${code}`);
    // The server-rendered paywall is the same funnel the phone reports (ieat-app#3832). A is the
    // `paywall` place; B and C are their own interstitials, so only the step actually rendered is
    // written — and only while the paywall still stands in this run: unpaid, before the country
    // handoff and before the first meal. An entitled account or a finished tail can still open the
    // page (a bookmark, a shared link, a back button); the render is honest, but it is not onboarding
    // exposure evidence. B and C additionally need this browser's chain mark, so a deep link to the
    // discount cannot manufacture a decline path that never happened.
    const stepIndex = chain.indexOf(step);
    // The mark is the account's as well as the browser's: a sign-out and a fresh anonymous walk on
    // one machine must not inherit the last account's decline path. Anything malformed, for another
    // account, or outside the three steps reads as no chain at all.
    const chainValue = cookies[OFFER_CHAIN_COOKIE] ?? "";
    const chainSplit = chainValue.lastIndexOf(":");
    const chainNumber = Number(chainValue.slice(chainSplit + 1));
    const chainBefore = chainSplit !== -1 && chainValue.slice(0, chainSplit) === userId
      && Number.isInteger(chainNumber) && chainNumber >= 1 && chainNumber <= 3 ? chainNumber : 0;
    const chainReached = stepIndex === 0 || chainBefore >= OFFER_CHAIN_RANK[chain[stepIndex - 1]!];
    const inPaywallRun = !countryAnswered(profile) && !loggedMeal
      && !(await entitlementFor(ctx.deps, userId)).active;
    if (chainReached && inPaywallRun) {
      const content = await onboardingContentFor(ctx.deps, userId, webSignals(profile.lang, req));
      const place = step === "plans" ? "paywall" : step === "try" ? "paywall_try" : "paywall_offer";
      // One deterministic id per account, run and step. `/start`'s run id IS the account id — a
      // reinstall is the app's new run, not the browser's — so a refresh, a back/forward render or
      // a retried navigation upserts to the same row instead of inflating `views`.
      void funnel(ctx.deps, req, userId, content, place, "view", undefined, undefined, `web-${userId}-${place}`);
    }
    const chainAfter = chainReached ? Math.max(chainBefore, OFFER_CHAIN_RANK[step]) : chainBefore;
    return html(offer({
      step, paywall: wp, code, codePercent: discount?.percent ?? null, hero: await welcomeHeroFor(ctx.deps, userId, profile.lang, webSignals(profile.lang, req)),
      trialDays: trialSteps && step === "try" ? trial!.days : undefined,
      tryCtaHref: trialSteps && step === "try" ? `${START_PREFIX}/checkout?code=${encodeURIComponent(asCode!)}` : undefined,
      checkoutUrl: `${START_PREFIX}/checkout`,
      privacyHref: legalUrls(config).privacy || null,
      termsHref: legalUrls(config).terms || null,
      closeHref: next === undefined ? closeTo : withCode(`${START_PREFIX}/offer?step=${next}`),
      // The account's own zone, as the phone and the web app date the first charge (calodex_app#4899).
      timezone: ctx.deps.config.timezone,
      now: new Date(),
      lang: profile.lang,
    }), 200, {
      formAction: checkoutFormOrigins(config, ctx.origin),
      cookies: chainAfter === chainBefore ? [] : [setCookie(OFFER_CHAIN_COOKIE, `${userId}:${chainAfter}`, { secure })],
    });
  }

  return notFound();
}

/** The words for a code, and nothing at all for a code this page does not know. */
function noticeText(code: string | null, lang: Lang): string | null {
  // `Object.hasOwn` on the CODE, still — the table is built fresh per language now, and building
  // it does not change what the guard is for: `?notice=constructor` on a bare lookup returns a
  // function, survives `?? null`, and throws inside `escape`.
  // The one sentence the app already has in every language (#2695): a correction that lost to another
  // write. Without it the code has no sentence and the page redraws with no notice at all.
  if (code === "meal-changed") return chatScreenCopyFor(lang).phone.refusals.changedNote;
  const table = chatNotice(pageCopyFor(lang));
  return code !== null && Object.hasOwn(table, code) ? table[code]! : null;
}

/**
 * The code for an engine result: a refusal by name, a cap by the allowance that actually ran out,
 * and nothing for a turn that worked.
 *
 * `target-gone` IS NOT A REFUSAL and has to be named separately — `REFUSAL_STATUS` does not carry
 * it, so gating on `isRefusal` alone read it as a turn that worked. `keep()` writes no line for
 * one either, so a page with no notice is a submit that appears to have done nothing at all.
 *
 * AND IT MEANS SOMETHING ELSE HERE. This page never sends a `focusMealId` — there is no way to open
 * a meal on it — so the meal did not vanish mid-turn as it can in the app: nothing was ever in
 * focus. Saying "that meal was deleted" would assert an event that did not happen, so the code
 * carries `on` and the words say what is actually true of this surface.
 */
function noticeFor(result: { kind: string; scope?: string; on?: string }): string | undefined {
  if (result.kind === "target-gone") return `no-focus-${result.on ?? "correction"}`;
  if (!isRefusal(result)) return undefined;
  return result.kind === "cap-exceeded" ? `cap-${result.scope ?? "user"}` : result.kind;
}

/**
 * One stored line, in the shape the page draws.
 *
 * A card is resolved from the meal as it is NOW (`chatHistory` does the read), so a verdict on this
 * page never describes numbers that have since changed — and a meal that is gone says so rather
 * than rendering a stale one. `who` is the stored speaker: the coach answers questions, and everything
 * else is Calodex, whose name the page does not repeat because he is the voice it opens in.
 */
function threadLine(e: ChatEntry, lang: Lang): ChatLine {
  if (e.role === "user") {
    return e.kind === "photo"
      ? { kind: "user", text: e.text, photo: true }
      : { kind: "user", text: e.text };
  }
  if (e.kind === "text") {
    return { kind: "said", who: e.speaker === "gabie" ? threadCopyFor(lang).coach.name : null, text: e.text };
  }
  const meal = e.meal;
  if (!meal) return { kind: "card", card: null };
  return {
    kind: "card",
    card: {
      title: meal.items.map((i) => i.name).join(", ") || pageCopyFor(lang).chatAMeal,
      kcal: Math.round(meal.kcal),
      proteinG: Math.round(meal.protein_g),
      verdicts: renderableVerdicts(meal.verdicts).map((d) => verdictPillLabel(d, meal.verdicts[d]!, lang)),
    },
  };
}

/** What an answered question already holds, as the form's `answer` values — age, not the stored year. */
function currentAnswer(prompt: ChatPrompt, p: Profile): string[] {
  if (prompt.field === "birth_year") {
    const age = ageFrom(p.birth_year);
    return age === null ? [] : [String(age)];
  }
  if (prompt.field === "barriers") return p.barriers ?? [];
  if (prompt.field === "situations") return p.situations ?? [];
  // The two write views read back through the shared readers — `medical` ticks "none" for the
  // empty set, and `diet` reads balanced when no diet tag survives.
  if (prompt.field === "diet") return dietsOf(p.restrictions);
  if (prompt.field === "medical") {
    const tags = medicalOptionsOf(p.restrictions);
    return tags.length === 0 ? ["none"] : [...tags];
  }
  const value = prompt.field ? p[prompt.field as keyof Profile] : null;
  return value === null || value === undefined ? [] : [String(value)];
}

/** A quick reply: an extra submit button beside the answer. */
interface Action { name: string; value: string; label: string }

function renderQuestion(
  walk: readonly ChatPrompt[],
  index: number,
  profile: Profile,
  content: OnboardingContent,
  error: string | null,
  actions: Action[] = [],
  draft?: number,
  current?: readonly string[],
  action = `${START_PREFIX}/q`,
  units: UnitSystem = "metric",
  order?: readonly string[],
  landing = "",
): string {
  const prompt = walk[index]!;
  const lang = profile.lang;

  const lines = askLines(prompt, { content, lang }, profile);

  return question({
    prompt,
    profile,
    content,
    lines,
    lang,
    units,
    error,
    actions,
    action,
    segAction: action,
    current: current ?? [],
    draft: draft ?? null,
    back: backBefore(walk, index),
    today: new Date(),
    order,
    landing,
  });
}

/** Back from walk position `index`: the last FIELD before it — an interstitial asks nothing, so
 * it is not a place Back can go to — or the front door when there is none. */
function backBefore(walk: readonly { id: string; field?: unknown }[], index: number): string {
  const prev = walk.slice(0, index).reverse().find((p) => p.field !== undefined);
  return prev !== undefined ? `${START_PREFIX}/q?edit=${encodeURIComponent(prev.id)}` : START_PREFIX;
}
