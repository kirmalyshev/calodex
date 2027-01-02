// The only thing here that talks to the server.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// THREE RULES, AND THEY ARE THE REASON THIS FILE EXISTS RATHER THAN `fetch` AT EVERY CALL SITE.
//
//  1. RELATIVE, ALWAYS. Every request goes to `/api/v1/...` on the origin this page was served
//     from — never to `api.eait.fit`, never to an absolute URL. The backend has no CORS headers
//     anywhere and must not gain any: the moment a cross-origin call is attempted, the fix that
//     suggests itself is `Access-Control-Allow-Origin`, and that is a door this product does not
//     need open. A relative path cannot have that problem.
//  2. THE BEARER LIVES IN THIS MODULE AND NOWHERE ELSE. Not in `localStorage`, not in
//     `sessionStorage`, not on `window`. A token in storage survives the tab, survives a reload
//     and is readable by any script that ever manages to run on this origin; one in a closure is
//     gone when the tab is. The cost is one round trip to `/start/session/token` after a reload,
//     which is the correct price.
//  3. NO COOKIES ON THE API. `credentials: "omit"` is stated rather than left to the default,
//     because the default is `same-origin` and this page IS the same origin as the API now. The
//     server ignores cookies on `/v1/*` deliberately; sending them anyway would make that
//     dependence invisible the day somebody changes it.
// ─────────────────────────────────────────────────────────────────────────────────────────────

import { HEALTH_RETENTION_DAYS, TIMEZONE_HEADER } from "../shared/contract.ts";
import type { ErrorResponse, HealthWorkoutsResponse, MilestonesResponse, MilestonesSeenRequest, NDJSON, PromoRedeemResponse, PushConsentRequest, PushConsentResponse, PushOpenRequest, PushTokenRequest } from "@eait/shared/contract";

let bearer: string | null = null;
let bearerEpoch = 0;
const bearerAccounts = new Map<string, string>();

export class Unauthenticated extends Error {}
/** The bearer that would send a queued row belongs to another account. */
export class WrongAccount extends Error {}

/**
 * A request the server ANSWERED with something other than a 2xx, carrying the body it said it with.
 *
 * The status alone cannot word a refusal: a 429 is a spent day, a spent instance budget or a busy
 * network, and only `error` and `scope` in the body say which (`refusal()` in `api/routes.ts`).
 * Null when the body was not JSON.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly body: ErrorResponse | null;
  constructor(status: number, body: ErrorResponse | null, message: string) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

/**
 * Trade the `/start` session cookie for a bearer this script may hold.
 *
 * The cookie is `HttpOnly`, so this is the only way a browser's JavaScript can address the API at
 * all. A POST, because `SameSite=Lax` withholds the cookie from a cross-site POST and that is what
 * guards it.
 */
export async function signIn(): Promise<void> {
  const res = await fetch("/start/session/token", { method: "POST", redirect: "manual" });
  if (!res.ok) throw new Unauthenticated();
  // No session is a 200 with no token in it (#457): a redirect or a 401 here was a red line in
  // every anonymous visitor's console. `redirect: "manual"` stays for a server that still sends one.
  const { token } = await res.json() as { token: string | null };
  if (token === null) throw new Unauthenticated();
  if (bearer !== null) bearerAccounts.delete(bearer);
  bearer = token;
  bearerEpoch += 1;
  bearerAccounts.delete(token);
}

export const signedIn = (): boolean => bearer !== null;

/** A number that changes with the bearer, so a row made under one is never resolved under another. */
export const bearerEpochNow = (): number => bearerEpoch;

/**
 * End the session — on the SERVER, and then here.
 *
 * Forgetting the bearer is not signing out. The `/start` session cookie is HttpOnly, so this script
 * cannot clear it and it stays valid; the next press of "Sign in" would answer 303 to the diary and
 * mint a fresh bearer from the same session. On a shared browser that is the next person reading
 * the last person's diary. The route ends THIS browser's session — the cookie's token and every
 * bearer minted from it — and clears the cookie. The phone and other browsers stay signed in;
 * ending those is "Sign out everywhere" (calodex_app#5534).
 */
export async function signOut(): Promise<void> {
  try {
    await fetch("/start/session/signout", { method: "POST", redirect: "manual" });
  } finally {
    // Local state goes either way. A network failure must not leave the page believing it is still
    // signed in when the person has asked not to be.
    if (bearer !== null) bearerAccounts.delete(bearer);
    bearer = null;
    bearerEpoch += 1;
  }
}

let revokedListener: (() => void) | null = null;
/** A session that ended under a signed-in tab: revoked, or signed out somewhere else. */
export const onRevoked = (fn: () => void): void => { revokedListener = fn; };

/** Drop only what this tab holds — for a 401, where the credential is already dead. */
export const forget = (): void => {
  if (bearer !== null) bearerAccounts.delete(bearer);
  bearer = null;
  bearerEpoch += 1;
};

/** Read once per page load: `me.timezone` answers it, and the page dates everything by that. */
const BROWSER_ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone ?? "";

const send = (path: string, init: RequestInit, token: string): Promise<Response> => fetch(`/api/v1${path}`, {
  ...init,
  credentials: "omit",
  headers: { ...init.headers, [TIMEZONE_HEADER]: BROWSER_ZONE, authorization: `Bearer ${token}` },
});

/** The account a bearer belongs to, remembered by token because a token's owner never changes. */
const accountOf = async (token: string): Promise<string | null> => {
  const known = bearerAccounts.get(token);
  if (known !== undefined) return known;
  const res = await send("/profile", { method: "GET", cache: "no-store" }, token);
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`GET /profile: ${res.status}`);
  const body = await res.json().catch(() => null) as { profile?: { user_id?: unknown } } | null;
  const userId = body?.profile?.user_id;
  if (typeof userId !== "string" || userId === "") throw new Error("GET /profile: no account");
  bearerAccounts.set(token, userId);
  return userId;
};

const remint = async (): Promise<string> => {
  try {
    await signIn();
  } catch (e) {
    // No session either — the browser was closed and reopened, or signed out elsewhere. That IS a
    // sign-in screen, and `signIn` says so itself (#505). ANYTHING ELSE IS THE NETWORK and stays
    // the network (#529): read as signed out, it showed "Sign in" over a live session and wiped a
    // held proposal. The expired bearer is kept, so the next call asks for a fresh one again.
    if (e instanceof Unauthenticated) { forget(); revokedListener?.(); }
    throw e;
  }
  if (bearer === null) throw new Unauthenticated();
  return bearer;
};

/** The bearer to send for `account`: re-minted when the current one cannot prove its owner. */
const tokenForAccount = async (token: string, account: string): Promise<{ token: string; reminted: boolean }> => {
  let reminted = false;
  let owner = await accountOf(token);
  if (owner === null) {
    token = await remint();
    reminted = true;
    owner = await accountOf(token);
  }
  if (owner === null) throw new Unauthenticated();
  if (owner !== account) throw new WrongAccount();
  return { token, reminted };
};

/** The account the current bearer belongs to, or null when the bearer cannot produce one. */
export const currentBearerAccount = async (): Promise<string | null> => {
  const token = bearer;
  return token === null ? null : accountOf(token);
};

/**
 * A listener told after a WRITE succeeded (the awards check, #2148): the client cannot know which
 * writes earn a badge, and the server already decides, so any write asks once, a moment later.
 * Reads, the milestones' own calls and the push plumbing never do, or the check would trigger itself.
 */
let writeListener: (() => void) | null = null;
export const onWrite = (fn: () => void): void => { writeListener = fn; };
const QUIET_WRITES = /^\/(milestones|push|analytics)/;
/**
 * One call, and ONE retry behind a bearer that expired.
 *
 * The bearer lives `BROWSER_SESSION_TTL_MS` — twelve hours — while the `/start` session cookie
 * behind it lives as long as this browser is open. So the ordinary end of a bearer's life is a 401
 * on a page whose person is still signed in, and the honest answer to that is another token rather
 * than a sign-in screen: without the retry, a tab left open overnight sends its owner to `/start`,
 * a server-rendered flow that ends on the plan page instead of back in the app they were using.
 *
 * REPLAYING THE CALL IS SAFE, and only because of where the refusal happens: `resolveUserId` is the
 * gate, so a 401 is a request that reached no handler and wrote nothing. (It also means the body
 * has to be replayable — every call here sends a string, a `FormData` or nothing, and `fetch`
 * serializes a `FormData` afresh on every send. A stream would not be.)
 *
 * ONE re-mint and no more. A session that is genuinely over answers 401 again with the new token,
 * and retrying on that is an endless pair of requests against a server that has already said no.
 */
async function call(path: string, init: RequestInit, account?: string): Promise<Response> {
  if (bearer === null) throw new Unauthenticated();
  let token = bearer;
  let reminted = false;
  if (account !== undefined) ({ token, reminted } = await tokenForAccount(token, account));
  let res = await send(path, init, token);
  if (res.status === 401) {
    if (reminted) { forget(); revokedListener?.(); throw new Unauthenticated(); }
    token = await remint();
    if (account !== undefined) {
      const owner = await accountOf(token);
      if (owner === null) throw new Unauthenticated();
      if (owner !== account) throw new WrongAccount();
    }
    res = await send(path, init, token);
    if (res.status === 401) { forget(); revokedListener?.(); throw new Unauthenticated(); }
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null) as ErrorResponse | null;
    throw new ApiError(res.status, body, `${init.method ?? "GET"} ${path}: ${res.status}`);
  }
  // A streamed turn has only begun here: its answer, and the meal it writes, come at the END of the
  // stream, so `apiStream` reports its own write.
  if ((init.method ?? "GET") !== "GET" && !QUIET_WRITES.test(path) && new Headers(init.headers).get("accept") !== STREAM) {
    writeListener?.();
  }
  return res;
}

/** A write answered with no body (204) — `api` would try to parse one. */
export async function apiSend(path: string, init: RequestInit): Promise<void> {
  await call(path, init);
}

/**
 * A binary read — a stored meal photo — as its Blob. The bearer is a header, so a plain `<img>`
 * could never carry it; the CSP's `connect-src 'self'` refuses even a fetch of an object URL, so
 * what the caller makes of the bytes is a DATA URL (`blobSrc` in kit.ts) — the one `src` form
 * `img-src 'self' data:` permits.
 */
export async function apiBlob(path: string): Promise<Blob> {
  return await (await call(path, { method: "GET" })).blob();
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  return await (await call(path, init)).json() as T;
}

/** One call that may be sent only while its bearer belongs to `account`, before every transmission. */
export async function apiForAccount<T>(path: string, init: RequestInit, account: string): Promise<T> {
  return await (await call(path, init, account)).json() as T;
}

/** The streamed shape, spelled as the contract spells it — a type import, so nothing is bundled. */
const STREAM: typeof NDJSON = "application/x-ndjson";

/**
 * A call answered as a STREAM of JSON lines, whose answer is the LAST line.
 *
 * `POST /v1/meals/photo` streams when asked, and the phone asks. It writes a blank line every few
 * seconds while the analyzer is silent (`STREAM_KEEPALIVE_MS` in `api/routes.ts`), which keeps every
 * hop between the browser and the server from calling a quiet turn dead. (Bun's own 10 s idle cut is
 * not one of those hops for this route on Bun 1.4.0: it cuts a request with no body to read, not a
 * POST whose body was read. Measured 2026-09-10, #508.) Read to the end, the last line is the result
 * — refusals included, because the 200 went out with the first byte.
 *
 * Every line before the last goes to `onLine` AS IT ARRIVES (#608): the progress words and the rows,
 * which the phone has drawn since #508 and this page now draws under the composer. Read with the
 * body's reader rather than `text()`, or nothing arrives until everything has.
 */
export async function apiStream<T>(path: string, init: RequestInit = {}, onLine?: (line: unknown) => void, onOpen?: () => void): Promise<T> {
  const res = await call(path, { ...init, headers: { ...init.headers, accept: STREAM } });
  // The response headers are the server's word that it has the turn: a stream writes a line on open.
  onOpen?.();
  const reader = res.body?.getReader();
  if (!reader) throw new Error(`${init.method ?? "GET"} ${path}: no body`);
  const decoder = new TextDecoder();
  let carry = "";
  let last: string | undefined;
  const take = (line: string) => {
    if (line.trim() === "") return;
    if (last !== undefined) onLine?.(JSON.parse(last));
    last = line;
  };
  // RELEASED WHATEVER HAPPENS: a thrown `onLine` (bad JSON, a callback that throws) or an aborted
  // read must not leave the stream's reader locked — the next call to this same response's body
  // would find it still held and hang rather than fail.
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      carry += decoder.decode(value, { stream: true });
      const lines = carry.split("\n");
      carry = lines.pop() ?? "";
      for (const line of lines) take(line);
    }
    carry += decoder.decode();
    if (carry.trim() !== "") take(carry);
  } finally {
    reader.releaseLock();
  }
  // Closed with no result: the turn may have run to the end anyway, which is a transport failure's
  // wording, not a refusal's.
  if (last === undefined) throw new Error(`${init.method ?? "GET"} ${path}: the stream ended with no answer`);
  if ((init.method ?? "GET") !== "GET" && !QUIET_WRITES.test(path)) writeListener?.();
  return JSON.parse(last) as T;
}

const json = (method: string, body: unknown): RequestInit => ({
  method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
});

/** Web Push: the consent (it carries the VAPID key), this browser's subscription, and a tap's report. */
export const getPushConsent = (): Promise<PushConsentResponse> => api("/push/consent");
export const setPushConsent = (body: PushConsentRequest): Promise<PushConsentResponse> =>
  api("/push/consent", json("POST", body));
export const registerPushToken = (body: PushTokenRequest): Promise<unknown> => api("/push/token", json("POST", body));
export const dropPushToken = (token: string): Promise<unknown> =>
  api("/push/token", json("DELETE", { platform: "web", token }));
export const postPushOpen = (body: PushOpenRequest): Promise<unknown> => api("/push/open", json("POST", body));

/** One funnel row for a paywall step (ieat-app#3719). Fire-and-forget: the sheet never waits on it. */
export const postPaywallStep = (place: "paywall_try" | "paywall_offer", userId: string): void => {
  void api("/onboarding/events", json("POST", { events: [{
    id: crypto.randomUUID(), sessionId: userId, place, action: "view", contentVersion: 0, at: new Date().toISOString(),
  }] })).catch(() => {});
};

/** Milestones: the wall and the streak, and the one write — which badges a celebration has shown. */
/** Redeem a campaign code (S4, #3695). A refusal is an `ApiError` whose body names it (`promo-unknown`…). */
export const redeemPromoCode = (code: string): Promise<PromoRedeemResponse> => api("/promo/redeem", json("POST", { code }));
export const getMilestones = (): Promise<MilestonesResponse> => api("/milestones");
export const postMilestonesSeen = (ids: string[]): Promise<MilestonesResponse> =>
  api("/milestones/seen", json("POST", { ids } satisfies MilestonesSeenRequest));

/** The stored workout lists, newest day first (#4960). */
export const workoutDays = async (days: number) =>
  (await api<HealthWorkoutsResponse>(`/health/workouts?days=${days}`)).workouts;

/** Profile's short read: the last 30 days, and only with none there everything the server keeps. */
export const recentWorkoutDays = async () => {
  const some = await workoutDays(30);
  return some.some((d) => d.items.length > 0) ? some : workoutDays(HEALTH_RETENTION_DAYS);
};
