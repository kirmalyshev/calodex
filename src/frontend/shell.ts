// The app shell — the frame every surface draws in, and the machinery all of them share.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// NO FRAMEWORK, AND THAT IS A DECISION RATHER THAN AN OMISSION. This repo already ships a working
// client-side application written exactly this way — `backend/api/admin.page.ts`, twenty-five
// kilobytes of it — so the idiom exists, is understood here, and costs no dependency, no build
// toolchain beyond `bun build`, and no JSX configuration. A framework buys reconciliation; the
// screens each re-render a container and do not need reconciling.
//
// EVERY SERVER CALL GOES THROUGH `api.ts`, which holds the bearer in a closure and speaks only in
// relative paths. Nothing here touches `fetch` directly and nothing here knows the token exists.
//
// THE SCREENS LIVE IN `screens/` (#87): one module per surface, so the redesign's W-packages can
// work in parallel without touching one file. What they share lives HERE — a screen that
// re-imports a helper from a sibling screen is a second copy of it. The stylesheet is split the
// same way: `server/index.ts` composes its one `<style>` block from `shell.css.ts` and each
// surface's `screens/<surface>.css.ts`.
// ─────────────────────────────────────────────────────────────────────────────────────────────

// Shared modules come in by RELATIVE PATH (#608), never `@eait/shared`: a package import needs
// `node_modules/@eait/shared`, which exists only after `bun install`, and `deploy/Dockerfile.web`
// builds this bundle with no `bun install` and no `node_modules` at all — it copies `shared` in
// beside `web` for exactly this. `@eait/shared` stays TYPES ONLY, as `src/frontend/AGENTS.md`
// requires; the ones below are the runtime pieces this page needs, and a relative import of the
// file they live in costs nothing the Dockerfile does not already pay for.
import { shellCopyFor } from "../shared/app/shell-copy.ts";
import { chatScreenCopyFor } from "../shared/app/chat-copy.ts";
import { sourcesCopyFor } from "../shared/app/sources-copy.ts";
import { homeCopyFor } from "../shared/app/home-copy.ts";
import { heldPhotoWords, payCopyFor } from "../shared/app/pay-copy.ts";
import { ico, tagx } from "../shared/ui/kit.ts";
import { joinsQueue } from "../shared/outbox.ts";
import { keptState, outcomeUnknown } from "../shared/results.ts";
import { tickOfQueued } from "../shared/ticks.ts";
import { tickEl } from "./chat-motion.ts";
import { LANG_TAG, UNIT_KCAL, kcalNumbers, narrowLang, numbers, wholeNumbers } from "../shared/lang.ts";
import { DIARY_RANGE_MAX_DAYS, mealCardQuery, type MealCardOptions } from "../shared/contract.ts";
import { dateMinus, localDate, weekStart, windowStart } from "../shared/dates.ts";
import { mealNames } from "../shared/meal-names.ts";
import type { Lang } from "../shared/types.ts";
import type { MealAnalysis, MealProposed, MealRecord } from "@eait/shared";
import { currentBrand } from "../shared/brand.ts";
import type {
  ChatEntry, ChatHistoryResponse, MessageResponse, OUTCOME_UNKNOWN, PendingResponse, PhotoLast,
  DayResponse, DaysResponse, ProfileResponse, ROUTES,
} from "@eait/shared/contract";
import { ApiError, Unauthenticated, api, signIn, signedIn } from "./api.ts";
import { blobSrc, ctaEl, eaitMarkEl, fitHero, gramMacsEl, kitEl, verdictListEl } from "./kit.ts";
import { fillCopy as fill, webCopyFor, type WebCopy } from "./copy.ts";
import { finishLiveSend, liveSend, noteLiveSend, rereadUpdating, failureOf, noAnswer, outbox, outboxOrder, sendDeadlineMs, sendTurn, setModelCallTimeout, type WebQueued } from "./outbox.ts";
import { routeBase } from "./route.ts";
import { markPostAnalysisPaywall, postAnalysisPaywallDue, webDockBlocked, webSells } from "./free-analyses.ts";
import * as analytics from "./analytics.ts";

/**
 * THE LANGUAGE THIS TAB IS BEING READ IN, and every string on the page reads it.
 *
 * A MODULE-SCOPE BINDING, deliberately, and set from the profile the moment it arrives. Threading a
 * language through forty render functions in a framework-less client is forty parameters that are
 * always the same value; what makes one variable safe is that it is written in exactly ONE place —
 * `profile()` below, once per signed-in tab — and that changing it RELOADS the page rather than
 * re-rendering around it. The page and the picker cannot disagree, because there is nothing to keep
 * in step.
 *
 * THE BROWSER'S OWN LANGUAGE until the profile lands, not English. A person who has no account
 * yet still has a language, and the sign-in screen is the whole of what they see before the first
 * fetch resolves — `/start` reads `Accept-Language` for exactly this reason (`browserLang`), and a
 * hardcoded `en` here is the same defect that made German web onboarding unreachable: invisible,
 * because every screen after it is correct.
 */
export let lang: Lang = narrowLang(typeof navigator === "undefined" ? null : navigator.language);
export let COPY: WebCopy = webCopyFor(lang);
if (typeof document !== "undefined") document.documentElement.lang = lang;

/**
 * A contract route as `api()` spells it, under `/api/v1`. A TYPE, so the route is checked against
 * `ROUTES` at typecheck and nothing of the contract reaches the bundle — `ROUTES` is a value, and
 * this workspace imports the shared one for types only.
 */
type Under<P extends string> = P extends `/v1${infer R}` ? R : never;
export const MESSAGES: Under<typeof ROUTES.messages> = "/messages";
export const MESSAGE: (id: string) => `${Under<typeof ROUTES.messages>}/${string}` = (id) => `${MESSAGES}/${encodeURIComponent(id)}`;
export const PENDING: Under<typeof ROUTES.pending> = "/meals/pending";
export const WEEK: Under<typeof ROUTES.week> = "/diary/week";
export const DAYS: Under<typeof ROUTES.days> = "/diary/days";
// The parameterised routes' `ReturnType` widens to `string`, so these name the shape directly —
// still the path `ROUTES` spells, under `/api/v1`.
export const MEAL: (id: string) => `/meals/${string}` = (id) => `/meals/${encodeURIComponent(id)}`;
// `POST /v1/meals/:id/photos` — another angle of a logged meal, stored not charged (#304).
export const MEAL_PHOTOS: (id: string) => `/meals/${string}/photos` = (id) => `${MEAL(id)}/photos`;
// `GET /v1/meals/:id/card?format=` — the server-rendered share card (#3876).
export const MEAL_CARD: (id: string, format: "story" | "post", basis?: "portion" | "whole" | "per100g", name?: boolean, opts?: MealCardOptions) => `/meals/${string}/card?format=${string}` = (id, format, basis, name, opts) => `${MEAL(id)}/card?${mealCardQuery(format, basis, name, opts)}`;
export const CONFIRM: (id: string) => `/meals/pending/${string}/confirm` = (id) => `${PENDING}/${encodeURIComponent(id)}/confirm`;

export const root = (): HTMLElement => document.getElementById("app")!;

/** Text, never `innerHTML`, on anything that came from the server or from a person. */
export function el(tag: string, className: string, text?: string): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export const clear = (node: HTMLElement): HTMLElement => { node.replaceChildren(); return node; };

/**
 * The profile, fetched once per signed-in tab.
 *
 * Memoised because two things need it before anything is drawn — the targets on the diary, and
 * whether to offer the admin — and fetching it per screen would ask the server the same question
 * on every tab switch. Cleared on sign-out, because the next person at this browser is not
 * necessarily the same person.
 */
let profileCache: ProfileResponse | null = null;
let profileReadClock = 0;
let profileCacheRead = 0;
let profileCacheEpoch = 0;

/** One profile GET, ordered against the others. A read is as old as its START, but only a
 *  successful answer moves the cache: a newer read that fails does not erase an older answer. */
const readProfile = async (): Promise<ProfileResponse> => {
  const mine = ++profileReadClock;
  const epoch = profileCacheEpoch;
  const fresh = await api<ProfileResponse>("/profile");
  if (epoch === profileCacheEpoch && mine >= profileCacheRead) {
    profileCache = fresh;
    profileCacheRead = mine;
  }
  return fresh;
};

export const profile = async (): Promise<ProfileResponse> => {
  if (profileCache === null) {
    const fresh = await readProfile();
    const current = profileCache ?? fresh;
    // THE ONE PLACE THE ACCOUNT'S LANGUAGE IS SET. Everything drawn before it — the signed-out
    // screen — is in the browser's language, set at load below.
    lang = current.profile.lang;
    COPY = webCopyFor(lang);
    document.documentElement.lang = lang;
    // The deadline a queued send is bounded by reads this: the per-call budget THIS server runs.
    setModelCallTimeout(current.limits.modelCallTimeoutMs);
    // Our id, never the email; the context rides as super properties. A repeat with the same id is a no-op.
    analytics.identify(current.profile.user_id, current.analytics);
    return current;
  }
  return profileCache;
};

/**
 * Every profile write: the PATCH, then `profile_edited` naming the fields changed — never a value but
 * the language and units. A language change reloads the page, so that event is sent at once, by beacon.
 */
export async function patchProfile(body: Record<string, unknown>): Promise<ProfileResponse> {
  const res = await api<ProfileResponse>("/profile", {
    method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  analytics.capture("profile_edited", {
    fields: Object.keys(body), ...("lang" in body ? { lang_set: String(body.lang) } : {}),
    ...("units" in body ? { units: String(body.units) } : {}),
  }, "lang" in body);
  return res;
}

/**
 * Read the profile afresh. The cache is replaced only when the read SUCCEEDS: a failed read leaves
 * the cached profile in place, so a screen built on it still draws (Home's diary, its composer
 * and its outbox) instead of the error a cleared cache would have made the next `profile()` throw.
 */
export const refreshProfile = async (): Promise<ProfileResponse> => readProfile();

/** The last profile fetched in this tab, or null before the first read. */
export const cachedProfile = (): ProfileResponse | null => profileCache;

/** Forget the profile — the sign-out in `youScreen` calls it before re-rendering. */
export const forgetProfile = (): void => { profileCache = null; profileCacheEpoch += 1; };

/**
 * A turn's answer that LOGGED a meal: the cached profile's `hasLoggedMeal` is true from here on,
 * as the server's next read would say. Without it a paid or refused account that saw Home before
 * its first meal kept "no meal" until a reload, and Home's streak ask (#3933) never came.
 */
export const noteLogged = (r: { kind: string }): void => {
  if (r.kind === "logged" && profileCache !== null) profileCache.hasLoggedMeal = true;
};


/**
 * The navigation row, in the boards' order (Register P, `web/today.html`): Home · Progress · Chat ·
 * Profile. A tab renders only once a screen ANSWERS for its route — `#/progress` arrives with W8's
 * surface, and no tab points at a screen that does not exist. `#/meal/:id` (W6) is a screen BEHIND
 * Home rather than a tab, which is why it is not in this list.
 */
const TABS: readonly { hash: string; label: "navHome" | "navProgress" | "navChat" | "navProfile" }[] = [
  { hash: "#/", label: "navHome" },
  { hash: "#/progress", label: "navProgress" },
  { hash: "#/chat", label: "navChat" },
  { hash: "#/you", label: "navProfile" },
];

/**
 * The ONE first-meal answer (#92 review): Home's free-meal flow and the log's first verdict must
 * never disagree about which meal was first, so both read the same predicate — onboarded, no
 * entitlement, not refused (`limits.subscriptionRequired` — never, where the paywall runs: #2364), and `hasLoggedMeal` — every field already on the profile, the
 * last one computed on the server (the client's own `/v1/diary/week` probe is gone). A type
 * guard because every caller holds `ProfileResponse | null` and only continues when it is one.
 */
export const firstMealDue = (me: ProfileResponse | null | undefined): me is ProfileResponse =>
  me?.onboarded === true && !me.entitlement.active && !me.limits.subscriptionRequired && !me.hasLoggedMeal
  && !webSells(me);

/** Which tab a route is — `#/meal/…` is Home's, as its board draws; `#/pay` is nobody's (#263):
    the plans are a takeover, not a place in the row, and no tab stays underlined under them. */
const activeTab = (route: string): string => {
  const base = routeBase(route);
  if (base === "#/milestones" || base === "#/progress/weigh-ins") return "#/progress";
  if (base === "#/you/milestones" || base === "#/you/settings" || base === "#/you/workouts") return "#/you";
  return ["#/chat", "#/you", "#/progress"].includes(base) ? base : base === "#/pay" ? "" : "#/";
};

/**
 * The bar's right side on Profile and the pages behind it: the streak chip, then the calendar button
 * — the shared right side every screen's wtop draws (DIRECTION § Web). These have no day of their
 * own, and the boards' month popover is not built on web, so the button is a plain route to Home
 * (#474). The narrow board (phone/web-you-narrow) puts the pair in the BODY as its first row, so at
 * ≤760 the bar's own set hides (.youwr) and `strip` draws it.
 */
export const profileBar = (frame: Frame, zone: string): { cal: HTMLElement; strip: HTMLElement } => {
  const H = homeCopyFor(lang);
  const today = localDate(zone);
  frame.bar.classList.add("youwr");
  const calb = (): HTMLButtonElement => {
    const c = el("button", "calb") as HTMLButtonElement;
    c.type = "button";
    c.setAttribute("aria-label", H.pickDay);
    c.append(kitEl(ico("calendar")));
    c.addEventListener("click", () => { location.hash = "#/"; });
    return c;
  };
  const cal = calb();
  frame.bar.append(cal);
  const strip = el("div", "youbar");
  strip.append(calb());
  // The streak lands when the week's read does — the button is up first, in both spots.
  void api<DaysResponse>(`/diary/days?from=${weekStart(today)}&to=${dateMinus(weekStart(today), -6)}`)
    .then((d) => {
      if (!cal.isConnected || d.streak <= 0) return;
      const chip = () => kitEl(tagx({
        icon: "streak", text: numbers(lang)(d.streak),
        aria: fill(H.phoneStreakAria, { n: numbers(lang)(d.streak) }),
      }));
      cal.before(chip());
      strip.prepend(chip());
    })
    .catch(() => {});
  return { cal, strip };
};

/**
 * The boards' top bar (Register P): the `eait` wordmark — the app icon — then the ONE
 * row the app navigates by, text links underlined on the active one. A null `active` is the
 * signed-out screen's bar: the mark alone, because the row's destinations are all behind a session.
 */
function chrome(route: string | null, right?: HTMLElement): HTMLElement {
  // The loading screen in the served page (calodex_app#5236) ends with the first frame the app draws.
  document.getElementById("boot")?.remove();
  const bar = el("header", "wtop");
  const brand = el("span", "brand");
  const wm = el("span", "wm");
  wm.append(eaitMarkEl());
  brand.append(wm, currentBrand().name);
  bar.append(brand);
  if (route === null) return bar;
  const SCOPY = shellCopyFor(lang);
  const nav = el("nav", "wnav");
  for (const tab of TABS) {
    if (!hasScreen(tab.hash)) continue;
    const on = tab.hash === activeTab(route);
    const a = el("a", on ? "on" : "") as HTMLAnchorElement;
    a.href = tab.hash;
    // The label in its own span: the boards' underline covers the WORD's width — the link's box is
    // the 44px tap target (#53), wider than the text it names.
    a.append(el("span", "lbl", SCOPY[tab.label]));
    if (on) a.setAttribute("aria-current", "page");
    nav.append(a);
  }
  if (profileCache?.isAdmin === true) {
    // A full navigation, not a route: the admin is a server-rendered page of its own, on this same
    // origin and behind the same sign-in.
    //
    // ADVISORY. The server checks the role again on every request under /admin, so setting the flag
    // by hand in a console buys a menu entry with nothing behind it.
    const a = el("a", "") as HTMLAnchorElement;
    a.href = "/admin";
    a.append(el("span", "lbl", COPY.navAdmin));
    nav.append(a);
  }
  bar.append(nav, el("span", "sp"));
  // The right side of the bar is each screen's OWN (the boards' wtop: Home's date with its arrows
  // there, the upload view's plain date, nothing on Chat). The shell provides the slot — `.wr`,
  // styled to the boards' right row — and the screen fills `frame.bar` or leaves it empty.
  if (right) bar.append(right);
  return bar;
}

/** No session is not a sign-in wall: `/start` onboards anonymously, and its front door carries sign-in. */
const toStart = (): void => { location.replace("/start"); };

// Never grouped (ieat-app#1364) — "1724kcal" in every language — rounded, because a kcal from a photo is an
// estimate, and with the language's own spelling of the unit beside it.
export const kcal = (n: number): string => `${kcalNumbers(lang)(n)}${UNIT_KCAL[lang]}`;

/**
 * The proposal a text turn is holding, until it is logged or dropped.
 *
 * Not a thread line until it is confirmed — the server writes the card only then — so the page
 * keeps it from the turn's own answer. Module state, so redrawing the thread does not lose it; and
 * cleared on sign-out, because the next person at this browser did not propose it.
 */
let held: MealProposed | null = null;
export const heldProposal = (): MealProposed | null => held;
export const setHeldProposal = (p: MealProposed | null): void => { held = p; };

/** The thread as the server last sent it, drawn again when it cannot be asked. Cleared on sign-out. */
let lastThread: ChatEntry[] = [];
export const lastThreadEntries = (): ChatEntry[] => lastThread;
export const setLastThread = (entries: ChatEntry[]): void => { lastThread = entries; };

/** A few seconds, and a thread read is the failed read it would become: never a lock on anything. */
const THREAD_READ_MS = 5_000;
let threadIssued = 0;
let threadApplied = 0;
/**
 * The server's thread, read into memory IN ORDER. Chat's draw, the tail behind an answered send and
 * the drain's sent event all read it here: a page applies only over reads that started EARLIER, so a
 * slow old page landing late never takes a newer line out of what Chat remembers. It THROWS what the
 * read threw — remembering nothing is each caller's own decision.
 */
export const readThread = async (signal?: AbortSignal): Promise<ChatHistoryResponse> => {
  const mine = ++threadIssued;
  const page = await api<ChatHistoryResponse>(`${MESSAGES}?limit=30`, signal === undefined ? {} : { signal });
  if (mine > threadApplied) { threadApplied = mine; setLastThread(page.entries); }
  return page;
};

/**
 * The tail an answered send does NOT wait for. The turn must be in the thread Chat remembers before
 * its kept copy goes — an offline Chat opens from that memory alone — but nothing the user is looking
 * at may wait on it: BOUNDED, because a read that never settles is the #327 defect one door down.
 * The live mark lasts until the tail ends on EVERY exit, so nothing draws the turn twice and no drain
 * takes the copy meanwhile; a read that failed leaves the copy WAITING and asks for a flush — the
 * replay carries the same id, answers for free, and ends by discarding it — or it would lie there as
 * a kept line until something else drained it.
 */
const rememberAnswered = async (entry: WebQueued): Promise<void> => {
  const page = await readThread(AbortSignal.timeout(THREAD_READ_MS)).catch(() => null);
  try {
    // A failed discard is not a second meal — the replay carries this same id — but it may draw
    // once more until its drain replays the answer.
    if (page !== null) await outbox.discard(entry.id).catch((err: unknown) => console.warn("[outbox] answered keep not discarded:", err));
  } finally {
    finishLiveSend(entry.id);
  }
  if (page === null) void flush();
};

/**
 * The turn still out, and what it said if its screen was gone by the time it answered (#529).
 *
 * The tabs and Back stay live while a turn is out, and `render()` rebuilds this screen from
 * scratch: without these the rebuilt screen offered a working composer while the first photo was
 * still being analysed — a second paid analysis of the same meal — and the first turn's answer
 * landed on a detached node nobody could see.
 */
let outstanding: Promise<void> | null = null;
let carried: string | null = null;
export const outstandingTurn = (): Promise<void> | null => outstanding;
/** Reads AND clears: a carried notice is delivered once, to the screen that is up when it lands. */
export const takeCarried = (): string | null => { const said = carried; carried = null; return said; };

/**
 * One write, then the screen AS THE SERVER NOW HAS IT.
 *
 * RE-READ, NOT RECONCILED, and that is why this is a POST and a reload rather than a copy of
 * `chat.tsx`'s orchestration (#381). The app draws a bubble before the server has the line and
 * lets a second turn go while the first is out, so it has to reconcile pages against in-flight
 * ids, and a stale read there is a defect. Here every control is disabled while one turn is out
 * and nothing is drawn that the server did not send back, so there is nothing to reconcile. A web
 * chat that grows either of those wants #381's shared core, never a second copy of it.
 *
 * The inputs are cleared by the write on SUCCESS only: a refused turn keeps its words, so a
 * person who meets the 402 does not have to type the meal again.
 *
 * MODULE-LEVEL since #52: the composer on Today posts the same way the one on Chat does, so the
 * machinery is shared and each screen hands in its own `tell` and redraw.
 */
export function takeTurn(
  wrap: HTMLElement,
  tell: (words: string | null) => void,
  redrawScreen: () => Promise<void>,
  uid: string | null,
  write: () => Promise<string | void>,
  /** A second tree to lock for the turn — Today's composer lives in `frame.side`, outside `wrap`. */
  also?: HTMLElement,
  /** After THIS turn stops being the outstanding one: the composer's own live state recomputes. */
  settled?: () => void,
  /**
   * Whether THIS orchestration reports the write as a live typed turn (#4650). It does for the
   * chat's other round trips (confirm, cancel, delete), so a typed drain waits beside them too.
   * A composer send passes false: `sendOrKeep` reports only the round trip itself, ending the input
   * before a kept turn's own first drain begins; the outbox's Resend and Delete pass false as well.
   */
  typed = true,
): void {
  // Every control — `input, button` alone left a textarea live, and words typed into it while the
  // turn was out were what the turn's own `value = ""` then took away (the second message of #438
  // went that way: filled while the first send's failure was still being handled, wiped, and the
  // Send it unlocked read an empty field). `select` costs nothing and is first-meal's sweep already.
  const controls = [...wrap.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement | HTMLTextAreaElement>("input, button, select, textarea"),
    ...(also?.querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement | HTMLTextAreaElement>("input, button, select, textarea") ?? [])];
  for (const c of controls) c.disabled = true;
  tell(null);
  // To this screen while it is up; carried to the next one when it has been rebuilt meanwhile.
  const report = (words: string): void => {
    // A kept turn's notice is decided NOW, from what is still waiting: a replay that answered while
    // this turn was redrawing already took the turn away, and the notice would outlive it.
    if (words === kept()) {
      const now = keptNotice(uid);
      if (now === null) return;
      words = now;
    }
    if (wrap.isConnected) tell(words); else carried = words;
  };
  let wrote = false;
  let said: string | void = undefined;
  const run = (async () => {
    try {
      // A write may answer with words of its own for a turn that WORKED: "already logged".
      said = await write();
      wrote = true;
      if (wrap.isConnected) await redrawScreen();
      if (typeof said === "string") report(said);
    } catch (err) {
      // Cleared BEFORE `render()`: a rebuilt chat screen waits on `outstanding`, and this turn is
      // still it, so waiting here would be the turn waiting on itself.
      if (err instanceof Unauthenticated) { outstanding = null; if (typed) outboxOrder.setComposerInFlight(false); await render(); return; }
      // A write that landed is never "try again": that would log the meal twice. One that has its
      // own words — a turn kept for later — says those rather than "sent".
      report(wrote ? (typeof said === "string" ? said : COPY.sentReload) : refusalWords(err));
      if (!wrote) console.error(err);
    } finally {
      for (const c of controls) c.disabled = false;
      // A turn that wrote nothing keeps its words: back in the field, caret at the end.
      const field = wrap.querySelector<HTMLInputElement | HTMLTextAreaElement>("input[type=text], input:not([type]), textarea");
      if (!wrote && wrap.isConnected && field !== null && field.value !== "") {
        field.focus();
        field.setSelectionRange(field.value.length, field.value.length);
      }
    }
  })();
  outstanding = run;
  if (typed) outboxOrder.setComposerInFlight(true);
  void run.finally(() => {
    if (outstanding !== run) return;
    outstanding = null;
    if (typed) outboxOrder.setComposerInFlight(false);
    settled?.();
  });
}

/**
 * The proposal a text turn is holding, until it is logged or dropped — one card, on whichever
 * screen is up (the thread's, or beside the diary's own composer since #52).
 *
 * TWO BOARDS DRAW IT. The thread's (`chat-proposal`): the question over the card, the card —
 * name, kcal, the macro chips, the verdict dots — then the two ctas. The turn's time is the
 * BUBBLE's own stamp, drawn by the caller's `.ts` after this wrap — the card draws none, or a
 * proposal riding inside her line's bubble stamps it twice (#460). The
 * diary's (`today-logging`, `opts.diary`): the card IS the offer — the question is the `.lab`
 * inside it, one hairline row per ingredient (name, amount, kcal), a sat-fat chip joins the
 * macros, the turn's time rides the verdicts row, and the answers sit inside the card. An
 * EXPIRED one keeps the card but its offers are gone — the timed-out line stands where they sat
 * (`phone/chat-expired.html`'s draw), because a dead button is worse than the words.
 */
export function proposalCard(
  p: MealProposed,
  turn: (write: () => Promise<string | void>) => void,
  words: { lead: string; accept: string; decline: string; expired?: string },
  opts?: { diary?: boolean; satFat?: boolean; settled?: () => void },
): HTMLElement {
  const wrap = el("div", "prop");
  const diary = opts?.diary === true;
  if (diary) wrap.classList.add("day");
  const n = wholeNumbers(lang);
  const lead = el(diary ? "span" : "div", diary ? "lab" : "t13 m pl-lead", words.lead);
  const card = el("div", "card");
  const head = el("div", diary ? "row between pl-head" : "row between");
  const num = el("span", "num row");
  num.append(el("i", "ico i-kcal"), el("b", diary ? "d d28" : "d d22", kcalNumbers(lang)(p.analysis.kcal)),
    el("span", diary ? "m t13" : "m t12", UNIT_KCAL[lang]));
  head.append(el("b", diary ? "d pl-title" : "pl-name", names(p.analysis.items)), num);
  if (diary) card.append(lead);
  card.append(head);
  if (diary) {
    // A row per ingredient — the name, its amount muted, its own kcal on the right.
    const HC = homeCopyFor(lang);
    for (const item of p.analysis.items) {
      const line = el("div", "row between pl-ing");
      const what = el("span", "pl-ign");
      what.append(document.createTextNode(item.name),
        el("span", "m", ` ${fill(HC.grams, { n: n(item.grams) })}`));
      line.append(what);
      if (item.kcal !== undefined) line.append(el("span", "num pl-igk", kcalNumbers(lang)(item.kcal)));
      card.append(line);
    }
  }
  const macs = el("div", "pl-macs");
  const chips = gramMacsEl({ protein: p.analysis.protein_g, carbs: p.analysis.carbs_g, fat: p.analysis.fat_g });
  // The boards' fourth chip — sat fat, plain muted text — only where the marker is declared
  // (ldl → targets.satfat_g), the plan card's own rule.
  if (diary && opts?.satFat === true) chips.append(el("span", "mac m",
    fill(homeCopyFor(lang).macros.satFat.chip, { n: n(p.analysis.satfat_g) })));
  macs.append(chips);
  card.append(macs);
  // The dots' words are the payload's own — the bundle holds no catalog to compose them (#145).
  const vs = verdictListEl((p.verdictLabels ?? []).map((v) => ({ tone: v.tone, words: v.label })));
  if (diary) {
    // The board's `.vs` carries the turn's time on its right and is always drawn — the row
    // exists for it even when the meal produced no verdict words.
    const row = vs ?? el("div", "vs");
    row.append(el("span", "t12 m pl-when", timeFmt(new Date())));
    card.append(el("div", "hr"), row);
  } else if (vs !== null) {
    card.append(el("div", "hr"), vs);
  }
  if (words.expired !== undefined) {
    const timed = el("p", "t13 m pl-expired", words.expired);
    if (diary) {
      card.append(timed);
      wrap.append(card);
    } else {
      wrap.append(lead, card, timed);
    }
    return wrap;
  }
  const actions = el("div", "row pl-actions");
  // The negative answers from the left, the affirmative from the right — the order every other
  // action row draws (`log-logged`, `log-rough`, `first-verdict`), which this card alone had
  // backwards (ieat-app#1064).
  // Only its own offer: a held message's card beside it must not take the page's one away.
  const done = (): void => { opts?.settled?.(); if (heldProposal()?.pendingId === p.pendingId) setHeldProposal(null); };
  for (const [verb, label, kind] of [["cancel", words.decline, "s"], ["confirm", words.accept, "p"]] as const) {
    const b = ctaEl({ text: label, kind }) as HTMLButtonElement;
    b.addEventListener("click", () => turn(async () => {
      let r: PendingResponse;
      try {
        r = await api<PendingResponse>(`/meals/pending/${encodeURIComponent(p.pendingId)}/${verb}`, { method: "POST" });
      } catch (err) {
        // A session that is over is not a lost answer: it is the sign-in screen, which `turn` draws.
        if (err instanceof Unauthenticated) throw err;
        // NO ANSWER, AND PRESSING AGAIN IS SAFE: a repeated confirm is answered with the meal it
        // already logged, a repeated cancel with a 410. So the card stays and says so. "Reload to
        // check" would wipe it (it lives only in this page), and describing the meal again is a
        // second paid analysis.
        if (refusalWords(err) === maybeLanded()) {
          // A lost decline needs no second press: nothing is logged without a confirm, so what was
          // asked for holds whether or not it landed — and offering the card again would put it
          // back under the server's own dropped line (#529).
          if (verb === "cancel") { done(); wrap.remove(); return; }
          throw new Said(COPY.logRetry);
        }
        if (!(err instanceof ApiError && err.status === 410)) throw err;
        // 410: no longer held, and never will be again, so the card goes rather than offering a
        // dead button. For a decline that is the outcome that was asked for, and it says nothing.
        done();
        if (verb === "confirm") { wrap.remove(); throw err; }
        return;
      }
      noteLogged(r);
      // Confirming a typed meal spends a free analysis when unentitled: refresh profile and mark
      // post-analysis paywall on a selling host (#3942).
      if (verb === "confirm" && r.kind === "logged") {
        const cur = profileCache;
        const fresh = cur && !cur.entitlement.active ? await refreshProfile().catch(() => cur) : cur;
        analytics.capture("meal_logged", {
          requires_follow_up: false,
          is_first_meal: false,
          free_analyses_left: fresh && !fresh.entitlement.active ? fresh.limits.freeAnalysesLeft : null,
        });
        if (postAnalysisPaywallDue(fresh)) markPostAnalysisPaywall(fresh!.profile.user_id);
      }
      // The card goes with its offer, not only when the redraw after it succeeds (#529): a failed
      // thread fetch left COPY.sent under a card still offering Log it.
      done();
      wrap.remove();
      // A confirm got there first and its answer never came back: the meal stays logged.
      if (verb === "cancel" && r.kind === "logged") return COPY.alreadyLogged;
    }));
    actions.append(b);
  }
  if (diary) {
    card.append(actions);
    wrap.append(card);
  } else {
    wrap.append(lead, card, actions);
  }
  return wrap;
}

/** Delete on a kept turn. One that stands in for a held line takes the line with it, or stays. */
export async function dropKept(e: WebQueued): Promise<void> {
  if (e.replacesLineId !== undefined) {
    try {
      await api(MESSAGE(e.replacesLineId), { method: "DELETE" });
    } catch (err) {
      if (!(err instanceof ApiError && err.body?.error === "target-gone")) throw err;
    }
  }
  await outbox.discard(e.id);
}

/** A small secondary action inside a bubble — the 44 px floor, the retry glyph. */
export function smallCta(label: string, onTap: () => void): HTMLButtonElement {
  const b = ctaEl({ text: label, kind: "s", icon: "retry" }) as HTMLButtonElement;
  b.classList.add("sm");
  b.addEventListener("click", onTap);
  return b;
}

/** A plain text action in a bubble (Delete) — the 44 px floor, no icon. */
export function plainCta(label: string, onTap: () => void): HTMLButtonElement {
  const b = ctaEl({ text: label, kind: "s" }) as HTMLButtonElement;
  b.classList.add("sm");
  b.addEventListener("click", onTap);
  return b;
}

/** The red ! beside a failed bubble: a native popover with Resend and Delete (Telegram's sheet). */
export function failBadge(id: string, resend: () => void, drop?: () => void): HTMLElement {
  const copy = chatScreenCopyFor(lang);
  const pid = `fail-${id}`;
  const bang = el("button", "bang", "!") as HTMLButtonElement;
  bang.type = "button";
  bang.setAttribute("popovertarget", pid);
  bang.setAttribute("aria-label", drop === undefined ? copy.resend : `${copy.resend} · ${copy.phone.delete}`);
  const menu = el("div", "failmenu");
  menu.id = pid;
  menu.setAttribute("popover", "");
  const items: [string, () => void, string][] = [[copy.resend, resend, "s"]];
  if (drop !== undefined) items.push([copy.phone.delete, drop, "s bad"]);
  for (const [label, go, kind] of items) {
    const b = ctaEl({ text: label, kind: "s" }) as HTMLButtonElement;
    if (kind.includes("bad")) b.classList.add("bad");
    b.addEventListener("click", () => { menu.hidePopover(); go(); });
    menu.append(b);
  }
  const wrap = el("span", "bangw");
  wrap.append(bang, menu);
  return wrap;
}

/**
 * KEPT FOR LATER as HER line (#708, #1520): what is happening to her send drawn ON her bubble —
 * pending (a clock: the outbox sends it on its own), failed (the red !, Resend; nothing will
 * send it again by itself) or refused (the server's reason inside, and Resend or Delete; the
 * turns behind it go on without it). Calodex never speaks for her send, and her words never go back to the field.
 * The chat draws these inside its thread (`li`); Home draws them above the composer (`div`,
 * ieat-app#1546 — `web-today-composer-failed`).
 */
export function keptLineEl(
  e: WebQueued,
  tag: "li" | "div",
  given: { resend: () => void; drop: () => void },
): HTMLElement {
  const act = {
    resend: () => { analytics.capture("chat_outbox_action", { action: "resend" }); given.resend(); },
    drop: () => { analytics.capture("chat_outbox_action", { action: "discard" }); given.drop(); },
  };
  const copy = chatScreenCopyFor(lang);
  const state = keptState(e.held);
  const li = el(tag, `me ${state}${e.kind === "photo" ? " pic" : ""}`);
  if (tag === "li" && e.kind === "photo" && e.photos.length > 1) {
    li.append(albumEl(e.photos.map((photo) => blobSrc(photo))));
    if (e.text !== null) li.append(el("p", "cap", e.text));
  } else if (e.kind === "photo" && e.photos.length > 0) {
    const hero = el("div", "hero");
    const img = el("img", "") as HTMLImageElement;
    img.alt = "";
    // The thread's frame is the chat's fixed one; Home's follows the photo.
    void blobSrc(e.photos[0]!).then((src) => { img.src = src; if (tag === "div") fitHero(hero, img, 4 / 3); });
    hero.append(img);
    li.append(hero);
    if (e.text !== null) li.append(el("p", "cap", e.text));
  } else {
    li.append(el("p", "said", e.text ?? ""));
  }
  const ts = el("div", "ts", timeFmt(new Date(e.capturedAt)));
  if (state === "pending" && tag === "li") {
    // In the thread the words are grey under hers, and the clock stands beside the time.
    ts.append(tickEl(tickOfQueued(e, outbox.sending) === "sent" ? "sent" : "sending"));
    li.append(el("div", "dl", copy.waitingToSend), ts);
  } else if (state === "pending") {
    const dl = el("div", "dl");
    dl.append(el("i", "ico i-clock"), copy.waitingToSend);
    li.append(dl, ts);
  } else if (state === "failed") {
    // In the thread the red "!" is the one place for Resend (#1511); Home's bubble keeps its button.
    if (tag === "li") li.append(ts);
    else {
      const row = el("div", "act");
      row.append(smallCta(copy.resend, act.resend), ts);
      li.append(row);
    }
    li.append(failBadge(e.id, act.resend, act.drop));
  } else {
    const waits = e.kind === "photo" && e.held!.kind === "subscription-required"
      ? heldPhotoWords(payCopyFor(lang), { blocked: webDockBlocked(profileCache), paid: false })
      : null;
    if (waits !== null) {
      const gone = el("button", "", homeCopyFor(lang).queue.remove);
      gone.setAttribute("type", "button");
      gone.addEventListener("click", act.drop);
      const row = el("div", "act");
      row.append(gone, ts);
      li.classList.add("waits");
      li.append(el("b", "", waits.title), ...(waits.note === null ? [] : [el("p", "", waits.note)]), row);
      return li;
    }
    const dl = el("div", "dl");
    dl.append(el("i", "ico i-alert-circle"),
      refusalWords(new ApiError(0, { error: e.held!.kind, ...(e.held!.scope ? { scope: e.held!.scope } : {}) }, "held")));
    const row = el("div", "act");
    // A held 402 goes again on its own once she has subscribed (`flush`), and keeps Resend; every
    // other refusal is final; Delete drops it, and the turns behind it are not waiting on it.
    if (e.held!.kind === "subscription-required") row.append(smallCta(copy.resend, act.resend));
    row.append(plainCta(copy.phone.delete, act.drop), ts);
    li.append(dl, row);
  }
  return li;
}

/** A meal sent with several photos shows all of them, in one frame. */
export function albumEl(sources: readonly Promise<string>[]): HTMLElement {
  const album = el("div", `album ${sources.length > 4 ? "many" : `n${sources.length}`}`);
  for (const source of sources) {
    const img = el("img", "") as HTMLImageElement;
    img.alt = "";
    album.append(img);
    void source.then((src) => { img.src = src; }).catch(() => { /* its cell draws the frame's paper */ });
  }
  return album;
}

/** A line's "13:05", in the ACCOUNT's zone, on Home and in Chat alike: the zone its meals are dated in. */
export const timeFmt = (d: Date, timeZone: string | undefined = profileCache?.timezone): string =>
  new Intl.DateTimeFormat(LANG_TAG[lang], { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(d);

/**
 * The boards' one date form for a `YYYY-MM-DD` — "Thursday 24 September", in the surface's
 * language. Midday UTC keeps a date-only value on its own day at either side of the date line.
 */
export const dayText = (d: string): string =>
  new Intl.DateTimeFormat(LANG_TAG[lang], {
    timeZone: "UTC", weekday: "long", day: "numeric", month: "long",
  }).format(new Date(`${d}T12:00:00Z`));

/** The dark pill the saved boards draw at the top — a few seconds, then it goes on its own. */
export function toast(text: string): void {
  const t = el("div", "toast", text);
  t.setAttribute("role", "status");
  document.body.append(t);
  setTimeout(() => t.remove(), 3600);
}

export function textField(placeholder: string): HTMLInputElement {
  const input = el("input", "") as HTMLInputElement;
  input.type = "text";
  input.autocomplete = "off";
  input.placeholder = placeholder;
  input.setAttribute("aria-label", placeholder);
  return input;
}

/**
 * The boards' `.calb`: the calendar-glyph button every screen's bar ends on (DIRECTION — "the
 * streak · the calendar button, with no ‹ › anywhere"), opening the browser's own day picker. The
 * hidden `input[type=date]` has to ride IN the bar — a detached input cannot `showPicker()`.
 * `value()` is the day the picker opens on, `max()` the furthest pickable; `onPick` gets a
 * `YYYY-MM-DD`, read off `valueAsNumber` so it is the date as a number, never field text.
 */
export function dayPickerButton(o: {
  label: string; value: () => string; max: () => string; onPick: (day: string) => void;
}): { button: HTMLButtonElement; input: HTMLInputElement } {
  const input = el("input", "visually-hidden") as HTMLInputElement;
  input.type = "date";
  input.tabIndex = -1;
  input.setAttribute("aria-hidden", "true");
  input.addEventListener("change", () => {
    const ms = input.valueAsNumber;
    if (Number.isNaN(ms)) return;
    const picked = new Date(ms).toISOString().slice(0, 10);
    if (picked > o.max()) return;
    o.onPick(picked);
  });
  const button = el("button", "calb") as HTMLButtonElement;
  button.type = "button";
  button.setAttribute("aria-label", o.label);
  button.append(kitEl(ico("calendar")));
  button.addEventListener("click", () => {
    input.max = o.max();
    input.value = o.value();
    try { input.showPicker(); } catch { input.click(); }
  });
  return { button, input };
}

/**
 * The boards' composer (#52): ONE pill row — "Add a photo" as a labelled button in front of the
 * native file input (which never shows), the field, and the round send. The same row stands at the
 * bottom of Chat and of Today; what Send does with the words and the files is each screen's own.
 *
 * `accept=` is a hint to the chooser and transcodes nothing: an iPhone's library hands a browser
 * HEIC as happily as it once handed the app. The server refuses it before charging (415), and
 * that refusal is what a person reads.
 */
export function composerRow(placeholder: string, opts?: { camera?: boolean; multiline?: boolean }): {
  form: HTMLFormElement; chips: HTMLElement; picker: HTMLInputElement; add: HTMLButtonElement;
  words: HTMLInputElement | HTMLTextAreaElement; send: HTMLButtonElement; count: HTMLElement; cancel: HTMLButtonElement;
} {
  const shell = shellCopyFor(lang);
  const form = el("form", "comp") as HTMLFormElement;
  const picker = el("input", "visually-hidden") as HTMLInputElement;
  picker.type = "file";
  picker.accept = "image/jpeg,image/png,image/webp";
  picker.multiple = true;
  picker.setAttribute("aria-label", COPY.photosOfOneMeal);
  const row = el("div", "compose");
  const add = el("button", "ib", "") as HTMLButtonElement;
  add.type = "button";
  add.setAttribute("aria-label", shell.composerPhoto);
  add.append(el("i", "ico i-upload"));
  add.addEventListener("click", () => picker.click());
  // `multiline` is a one-line textarea that WRAPS and grows (field-sizing:content) — Home's
  // longer placeholder reads whole (#170); the plain input stays for the shorter forms.
  const words = opts?.multiline === true
    ? (() => {
        const t = el("textarea", "") as HTMLTextAreaElement;
        t.rows = 1;
        t.placeholder = placeholder;
        t.setAttribute("aria-label", placeholder);
        t.addEventListener("keydown", (e) => {
          // isComposing — an IME Enter (vi's tone marks, ja/zh) ends a composition, not the line.
          if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
            e.preventDefault(); form.requestSubmit();
          }
        });
        return t;
      })()
    : textField(placeholder);
  words.className = "box";
  const send = el("button", "ib p", "") as HTMLButtonElement;
  send.type = "submit";
  send.setAttribute("aria-label", shell.composerSend);
  send.append(el("i", "ico i-send"));
  // Home's composer is words + send only — the boards put photo upload on the "Upload a photo"
  // CTA there (#170), and without the camera round the field takes the column.
  if (opts?.camera !== false) row.append(add);
  // Both Chat and Home hold Send inside the field's right end (the boards' `cp-field`, calodex_app#4350).
  const field = el("div", "cfield");
  field.append(words, send);
  row.append(field);
  const count = el("span", "count", "");
  count.hidden = true;
  const cancel = el("button", "act", COPY.cancel) as HTMLButtonElement;
  cancel.type = "button";
  cancel.hidden = true;
  const note = el("div", "comp-note");
  note.append(count, cancel);
  const chips = el("div", "tray");
  chips.hidden = true;
  form.append(picker, chips, row, note);
  return { form, chips, picker, add, words, send, count, cancel };
}

/**
 * What a refused or failed turn says, by the CODE in the body — never by the status alone.
 *
 * The same words `/start/chat` uses where the refusal is the same (`PAGE_COPY`,
 * `backend/web/page.ts`), because a person meets both chats on one origin. The 402 is the one
 * that differs: the phone opens RevenueCat's sheet on it and a browser has no sheet, so it says
 * where subscribing happens.
 *
 * READ WITH `Object.hasOwn`: the code is a server string, and a bare lookup of `constructor` on a
 * plain object returns a function.
 */
/** The table, per language. Keyed exactly as it was; the words moved to `copy.ts`. */
const refusalWordsFor = (): Record<string, string> => COPY.refusals;

/**
 * A turn whose answer never arrived. The connection went, or the edge gave up waiting, and the
 * server may have run the turn to the end regardless — so never "try again", which would pay for a
 * meal twice and log it twice.
 */
export const maybeLanded = (): string => COPY.refusals["maybe-landed"]!;

/**
 * An answer that came back unable to say whether the meal was logged: the stream's last line when
 * the server failed mid-turn, which can be after the insert (#514). Not "no answer came back".
 */
export const unclear = (): string => COPY.refusals["unclear"]!;
/** That line's kind, spelled as the contract spells it: a type import, so nothing is bundled. */
export const UNKNOWN: typeof OUTCOME_UNKNOWN = "outcome-unknown";

/** Words a handler has already chosen for its own failure. `refusalWords` passes them through. */
export class Said extends Error {}

export function refusalWords(err: unknown): string {
  if (err instanceof Said) return err.message;
  if (!(err instanceof ApiError)) return maybeLanded();
  // The server failed mid-turn, maybe after the meal was logged (#514). An answer did come back, so
  // the doubt is named.
  if (err.body?.error === UNKNOWN) return unclear();
  const words = refusalWordsFor();
  const said = (code: string): string | undefined =>
    Object.hasOwn(words, code) ? words[code] : undefined;
  const code = String(err.body?.error);
  // WHOSE cap is the scope's to say, and a cap that names none claims nobody's (#158).
  if (code === "cap-exceeded") return said(`cap-${String(err.body?.scope)}`) ?? words["cap-unknown"]!;
  // A 5xx with no code of ours is the edge, not this server, answering: the same unknown as a drop.
  return said(code) ?? (err.status >= 500 ? maybeLanded() : COPY.somethingWrong);
}

/**
 * A save that failed with the entered value still on screen (no lost input): the server's own
 * words when it refused for a reason it names, `kept` — "still here, save again" — for every
 * other failure, a dropped request included.
 */
export function keptWords(err: unknown, kept: string): string {
  const code = err instanceof ApiError ? String(err.body?.error) : "";
  return Object.hasOwn(refusalWordsFor(), code) || code === "cap-exceeded" ? refusalWords(err) : kept;
}

/** What a meal is called on one line — `mealNames`, or the untitled word. */
export const names = (items: readonly { name: string }[]): string => mealNames(items) || COPY.meal;

/**
 * One meal by id, wherever the diary window holds it — today first, then the logged days behind
 * it newest-first (#93's focus handoff; a meal is correctable for the whole window, not just
 * today). `{day, meal: null}` is the answer when the id names nothing the caller may read.
 *
 * The range is the contract's own widest read, imported as the value — `contract.ts` is on the
 * bundle's whitelist, a retyped 31 is two copies of one bound.
 */
export async function findMeal(
  mealId: string, zone: string, date?: string,
): Promise<{ day: DayResponse; meal: MealRecord | null }> {
  const first = await api<DayResponse>(`/diary/day?date=${date ?? localDate(zone)}`);
  const hit = first.meals.find((m) => m.id === mealId);
  if (hit !== undefined || date !== undefined) return { day: first, meal: hit ?? null };
  const window = await api<DaysResponse>(
    `/diary/days?from=${windowStart(first.date, DIARY_RANGE_MAX_DAYS)}&to=${first.date}`);
  for (const d of [...window.days].reverse()) {
    if (!d.logged || d.date === first.date) continue;
    const other = await api<DayResponse>(`/diary/day?date=${d.date}`);
    const m = other.meals.find((x) => x.id === mealId);
    if (m !== undefined) return { day: other, meal: m };
  }
  return { day: first, meal: null };
}

/** What an assistant meal card says in the thread, from the meal it still points at. */
export function mealLine(meal: MealRecord | null): string {
  // Null once the meal is deleted, and the id outlives it deliberately — so the thread says
  // something rather than rendering an empty bubble.
  if (meal === null) return COPY.mealGone;
  return fill(chatScreenCopyFor(lang).mealLine, { name: names(meal.items), kcal: kcal(meal.kcal) });
}

/** What a turn kept for later says, once, under the composer (#708). No cause: offline and an edge are both this. */
export const kept = (): string => COPY.kept;
/** A turn that joined the queue without being tried, and could not be saved: nothing went anywhere. */
export const notSaved = (): string => COPY.notSaved;

/** Whether anything of `uid`'s is still waiting to go on its own. */
export const waitingFor = (uid: string | null): boolean =>
  uid !== null && joinsQueue(outbox.entries.filter((e) => !liveSend(e.id)), uid);

/**
 * A kept turn's notice, from the queue AS IT IS NOW — never the moment the turn was kept: nothing
 * left waiting means it went (a held turn ahead steps aside, #2686). One decision for the notice a
 * turn reports and the one a redraw corrects, so the two cannot disagree.
 */
export const keptNotice = (uid: string | null): string | null =>
  !waitingFor(uid) ? null : kept();

/** The screen's own redraw while it is up, so a queued turn answered in the background shows. */
let redraw: (() => Promise<void>) | null = null;
export const setRedraw = (fn: (() => Promise<void>) | null): void => { redraw = fn; };
/** Redraw whatever screen is up — the photo queue's rows landing as meals (#1318). */
export const redrawScreen = (): void => { void redraw?.().catch(() => {}); };

/** A part of the page told when the tab comes back. `main.ts` owns the browser listener; a
 *  screen registers here rather than adding a second visibility mechanism of its own. */
const tabReturnListeners = new Set<() => void>();
export const onTabReturn = (fn: () => void): (() => void) => {
  tabReturnListeners.add(fn);
  return () => { tabReturnListeners.delete(fn); };
};
export const tabReturned = (): void => { for (const fn of [...tabReturnListeners]) fn(); };

/**
 * What a turn's answer changes on this page: a proposal is held until it is logged or dropped. A
 * kept turn does not answer after a newer one — a turn said while kept ones wait joins their end
 * (`sendOrKeep`) — except a held turn she sends again, which is her explicit tap and answers last.
 */
/** Offers held messages made, by id: an answer that amends one comes back without its mark. */
const heldOfferIds = new Set<string>();
export const noteHeldOffers = (offers: readonly MealProposed[]): void => {
  for (const p of offers) if (p.held === true) heldOfferIds.add(p.pendingId);
};

export function answered(r: { kind: string }): void {
  noteLogged(r);
  if (r.kind !== "proposed") return;
  const given = r as MealProposed;
  const p = heldOfferIds.has(given.pendingId) ? { ...given, held: true as const } : given;
  // A held message's offer replaces none, and none replaces it: each waited for access on its own.
  if (p.held === true) {
    if (held === null || held.pendingId === p.pendingId) held = p;
    return;
  }
  // One live estimate, as on the phone (`oneLiveProposal`): the previous one is cancelled for real.
  if (held !== null && held.held !== true && held.pendingId !== p.pendingId) {
    void api(`/meals/pending/${encodeURIComponent(held.pendingId)}/cancel`, { method: "POST" }).catch(() => {});
  }
  held = p;
}


/** Keep a server-answered turn HELD as one copy: in place when the live send's reload copy is still
 * there, appended only when it was already discarded. */
export const keepHeld = async (entry: WebQueued, failure: Parameters<typeof outbox.hold>[1]): Promise<void> => {
  if (outbox.entries.some((e) => e.id === entry.id)) await outbox.hold(entry.id, failure);
  else await outbox.add({ ...entry, held: failure });
};

/**
 * Send a turn, or KEEP it when it got no answer (#708): offline, a reset connection, an edge with
 * nothing in its 5xx. Kept, it goes out under the SAME id, so a first attempt that did reach the
 * server and only lost its answer is answered from it rather than run twice. An answer that came
 * back unreadable (#302) is kept HELD instead: the server may have run the whole turn, so the
 * thread draws the board's kept bubble ("That didn't finish cleanly" with Send again and Discard,
 * `states-unknown`) rather than a bare notice, and the drain never sends it again on its own.
 * Anything else the server answered is thrown for the caller to word, as before.
 */
export async function sendOrKeep(
  entry: WebQueued,
  hooks?: {
    onLine?: (line: unknown) => void;
    /** The request is going out, and then the server has it: the ticks of the line on screen. */
    onSent?: () => void;
    onDelivered?: () => void;
    onResult?: (r: MessageResponse | PhotoLast) => void;
    retry?: boolean;
    /** The turn is safe — durable in the outbox, or answered by the server. The composer may clear its draft. */
    onSafe?: () => void | Promise<void>;
  },
): Promise<string | void> {
  // Read before the send: a meal logged by it flips `hasLoggedMeal` on the next profile.
  const first = profileCache?.hasLoggedMeal === false;
  if (entry.kind === "photo") analytics.capture("meal_photo_queued", { is_first_meal: first, has_caption: (entry.text ?? "") !== "" });
  else analytics.capture("chat_message_sent", { has_focus_meal: entry.focusMealId != null, is_retry: hooks?.retry === true });

  // DURABLE BEFORE THE COMPOSER'S DRAFT GOES. The live send below is then a retry of a turn already
  // kept, and a reload in the middle of it leaves the outbox — not memory — owning what happens next.
  // A store that refuses the write (private mode, quota) is not a failed send: fall back to the old
  // live attempt with the draft still in the composer until an answer or a later keep makes it safe.
  const marked = entry.userId !== "";
  if (marked) noteLiveSend(entry.id);
  let tailOwnsLive = false;
  let prekept = false;
  let safeTold = false;
  const safe = async (): Promise<void> => {
    if (safeTold) return;
    safeTold = true;
    try {
      await hooks?.onSafe?.();
    } catch (err) {
      console.warn("[outbox] send-safe cleanup failed:", err);
    }
  };
  try {
    if (marked) {
      try {
        await outbox.add(entry);
        prekept = true;
        await safe();
      } catch (err) {
        console.warn("[outbox] live keep failed; sending without it:", err);
      }
    }

    // OLDER KEPT TURNS GO FIRST: with anything of this account's still waiting, this one joins the end
    // rather than reaching the server ahead of turns said before it (`joinsQueue`). Neither the entry
    // just written for THIS send nor one another screen is sending LIVE is such an older turn: the
    // live ones are out already, and queueing behind their memory of a wait would send nothing here.
    const queued = outbox.entries.filter((e) => e.id !== entry.id && !liveSend(e.id));
    const attempted = entry.userId === "" || !joinsQueue(queued, entry.userId);
    if (attempted) {
      // BOUNDED like the drain's send (#327): a request that never settles used to hold every
      // control until reload. Its deadline aborts the fetch, `failureOf` reads that as the unknown
      // it is, and the entry is kept HELD below — the server may still be running it.
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), sendDeadlineMs(entry));
      try {
        // The composer send's LIVE typed-turn input (#4650) ends where the round trip does — before a
        // no-answer turn is kept and its own first drain starts. Marking the whole `takeTurn` as well
        // kept it up through that drain's kickoff, and the lift's listener queued a second drain
        // behind the first: every kept turn was retried twice at once.
        outboxOrder.setComposerInFlight(true);
        let r: MessageResponse | PhotoLast;
        try {
          hooks?.onSent?.();
          r = await sendTurn(entry, hooks?.onLine, abort.signal, hooks?.onDelivered);
        } finally {
          outboxOrder.setComposerInFlight(false);
        }
        await safe();
        answered(r);
        // THE THREAD REMEMBERS THE TURN BEFORE ITS KEPT COPY GOES — in the tail, which this send
        // does NOT wait for: the answer is already the user's, and the memory-and-copy bookkeeping
        // runs behind it. The tail owns the live mark until it ends.
        if (marked) {
          tailOwnsLive = true;
          void rememberAnswered(entry);
        }
        const kind: string = r.kind;
        if (kind === "logged") {
          const cur = profileCache;
          const fresh = cur && !cur.entitlement.active ? await refreshProfile().catch(() => cur) : cur;
          analytics.capture("meal_logged", {
            requires_follow_up: Boolean((r as { question?: unknown }).question),
            is_first_meal: first,
            free_analyses_left: fresh && !fresh.entitlement.active ? fresh.limits.freeAnalysesLeft : null,
          });
        }
        else if (entry.kind === "photo" && (kind === "not-food" || kind === "analysis-failed")) analytics.capture("meal_photo_failed", { result: kind === "not-food" ? "refused" : kind });
        // The first-meal flow needs the result itself — a logged meal IS its next screen, and a
        // proposal is confirmed on the spot rather than left as a card nobody is looking at.
        hooks?.onResult?.(r);
        return;
      } catch (err) {
        if (entry.userId === "") throw err;
        // An answer that arrived but could not be read — an unparseable 200, a 500 `internal`, the
        // stream's own `outcome-unknown` — means the turn may have run to the end. Kept HELD, the way
        // a drain that fails on one holds it (`attemptOf`): the kept bubble says so and offers its
        // ways out, and a resend mints a new id rather than replaying one that may be spent.
        const failure = failureOf(err);
        if (entry.kind === "photo") analytics.capture("meal_photo_failed", { result: failure.kind });
        if (outcomeUnknown(failure.kind)) {
          if (prekept) {
            const held = await outbox.hold(entry.id, failure).catch((holdErr: unknown) => {
              console.warn("[outbox] live unknown not held:", holdErr);
              return undefined;
            });
            if (held === undefined && !outbox.entries.some((e) => e.id === entry.id)) {
              await outbox.add({ ...entry, held: failure }).catch((addErr: unknown) => console.warn("[outbox] live unknown not kept:", addErr));
            }
          } else {
            entry = { ...entry, held: failure };
          }
        } else if (!noAnswer(err)) {
          // A server-said refusal keeps the caller's old live-refusal behaviour: the durable copy
          // against a reload is not also a second, queued copy. The caller that keeps refusals puts
          // one held copy back; the caller that words it locally keeps none.
          if (prekept) await outbox.discard(entry.id).catch((discardErr: unknown) => console.warn("[outbox] refused keep not discarded:", discardErr));
          await safe();
          throw err;
        }
      } finally {
        clearTimeout(timer);
      }
    }

    if (!prekept) {
      try {
        await outbox.add(entry);
      } catch (err) {
        // Tried and lost: it may have gone through, and the words for that are the caller's. Never tried:
        // nothing went anywhere, and "check before sending it again" would be the wrong advice.
        if (!attempted) throw new Said(notSaved());
        throw err;
      }
      await safe();
    }
    // At once, and NOT awaited: `turn()` holds every control until its write settles, and a drain can
    // be minutes of other turns. The live mark ends first: it is what lets a flush provoked mid-send
    // pass this one by, and this drain is the one that must run.
    finishLiveSend(entry.id);
    void flush();
    return kept();
  } finally {
    if (marked && !tailOwnsLive) finishLiveSend(entry.id);
  }
}

/**
 * Send what is kept, in order, for whoever is signed in. A turn kept for ANOTHER account goes: its
 * session ended here without a sign-out, and somebody else is using this browser now.
 */
export async function flush(): Promise<void> {
  if (!signedIn() || outbox.entries.length === 0) return;
  // Nothing to do while every kept turn is one THIS TAB is sending live: the drain cannot take
  // any of them, so the read below and the drain behind it would be pure cost — and a drain
  // provoked by a send's own end would queue a second pass behind the one the send itself asks
  // for, retrying every no-answer turn twice in a row (#1486).
  if (outbox.entries.every((e) => liveSend(e.id))) return;
  // WHOSE BEARER THIS IS NOW, asked rather than remembered: a 401 re-mints from whatever session the
  // browser holds, and a sign-in in another tab changes that — this page's profile would still name
  // the old account, and the drain would send its turns under the new one.
  const me = await api<ProfileResponse>("/profile").catch(() => null);
  if (me === null) return;
  const uid = me.profile.user_id;
  for (const e of outbox.entries) if (e.userId !== uid) await outbox.discard(e.id).catch(() => {});
  // THE PURCHASE CARRIES OUT WHAT THE ASK INTERRUPTED (ieat-app#662): a turn held on the paywall goes
  // again, under a new id, once this profile says the account is entitled — paid here or on the phone.
  if (me.entitlement.active) {
    for (const e of [...outbox.entries]) if (e.userId === uid && e.held?.kind === "subscription-required") await outbox.resend(e.id, uid);
  }
  // Which typed-turn jobs are running, asked before text goes: a reload, another tab or the phone
  // started updates this tab has not heard of. Not while the composer is out: every typed drain
  // holds behind it regardless, so the read would only cost a round trip and change nothing.
  if (!outboxOrder.composerInFlight() && outbox.entries.some((e) => e.kind === "text" && !e.held)) await rereadUpdating();
  await outbox.drain(uid);
}

// A hold lifting is a drain prompt, not a redraw: the text that waited behind the turn goes now.
outboxOrder.subscribe(() => { void flush(); });

// ── The route table and the renderer ──────────────────────────────────────────────────────────

/**
 * What a screen gets from the frame: the profile render() already fetched, and `bar` — the screen's
 * OWN right side of the top bar (the boards' wtop: Home's date with its arrows, the upload view's
 * plain date, nothing on Chat). The shell provides the slot; a screen appends into it or leaves it
 * empty. It is never re-fetched: the bar belongs to the draw that made it.
 */
export interface Frame {
  me: ProfileResponse | null;
  bar: HTMLElement;
  /**
   * The screen's own SECOND column — the boards' two-column `wmain` (W4's Home draws the week
   * strip and the cards there). Like `bar`: append into it or leave it empty; a column with
   * children drops `one` off `wmain` and joins the grid. It is a `<section>` — a landmark ONLY
   * when the screen names it (`aria-label`, from the screen's own copy table; #178).
   */
  side: HTMLElement;
}
export type ScreenFn = (frame: Frame) => Promise<HTMLElement> | HTMLElement;

const exactScreens = new Map<string, ScreenFn>();
const prefixScreens: [string, ScreenFn][] = [];

/**
 * Register a screen. `#/chat` binds exactly; `#/meal/` binds the PREFIX so `#/meal/:id` is one
 * line (W6). `#/` is the fallthrough: an unclaimed route lands on Home, as it always has.
 */
export function screen(hash: string, fn: ScreenFn): void {
  if (hash.endsWith("/") && hash !== "#/") prefixScreens.push([hash, fn]);
  else exactScreens.set(hash, fn);
}

/** Whether a hash names a screen that exists — a tab never points at a route nobody serves. */
export const hasScreen = (hash: string): boolean => exactScreens.has(hash);

/** The registered route a hash resolves to — `#/meal/` for any meal, never the meal's id. */
const screenKey = (route: string): string => {
  const key = routeBase(route);
  if (exactScreens.has(key)) return key;
  return prefixScreens.find(([prefix]) => key.startsWith(prefix))?.[0] ?? "#/";
};

const screenFor = (route: string, frame: Frame): Promise<HTMLElement> | HTMLElement => {
  const key = screenKey(route);
  const fn = exactScreens.get(key) ?? prefixScreens.find(([prefix]) => prefix === key)?.[1];
  if (fn === undefined) throw new Error("no #/ screen registered");
  return fn(frame);
};

/**
 * Which draw owns the page. Every `render()` takes the next number and gives up at each await it
 * comes back from to find a newer one: a hash change while the first draw was still waiting on the
 * profile otherwise left BOTH to append their nav and their screen — two tab bars, two bodies.
 */
let drawing = 0;

export async function render(): Promise<void> {
  const mine = ++drawing;
  const app = clear(root());
  // Signed in or not, the page sits in the same frame (Register P's `wtop`/`wmain`): the bar — the
  // row only once there is a session to lose it over — over the one quiet column. `wmain`'s
  // two-column form is W4's; every surface today's code draws is the boards' one-column `one` —
  // except the meal, whose board widens the main to the full `wmain` width and puts the pair's
  // columns inside it (`wmain:has(.mdetail)` — the variant is selected by content because `.meal`
  // is already the kit's row class, and classing the main with it leaked that row's padding).
  const wrap = el("div", "wmain");
  // The column's content is the page's MAIN landmark — a screen reader jumps straight to it.
  const body = el("main", "wcol");
  wrap.append(body);
  if (!signedIn()) { app.append(chrome(null), wrap); body.textContent = COPY.loading; toStart(); return; }

  // The hash without its query — `#/chat?focus=<id>` is Chat (the meal-focus handoff W5 and W6
  // take, #93/#94).
  const route = routeBase(location.hash || "#/");
  wrap.className = `wmain${route.startsWith("#/meal/") ? "" : " one"}`;
  // The profile BEFORE the navigation, because whether the admin tab exists is on it. Drawing the
  // bar first and adding a tab a moment later is a menu that moves under the cursor.
  let me: ProfileResponse | null = null;
  try {
    me = await profile();
  } catch (err) {
    if (mine !== drawing) return;
    if (err instanceof Unauthenticated) { app.append(chrome(null), wrap); body.textContent = COPY.loading; toStart(); return; }
  }
  if (mine !== drawing) return;
  // One `$screen` per drawn route, named by the ROUTE TABLE's key — the hash itself carries ids.
  analytics.capture("$screen", { $screen_name: screenKey(route) });
  const right = el("span", "wr");
  // A `<section>` is a landmark only once a screen names it — unnamed it is just the column.
  const side = el("section", "wcol");
  app.append(chrome(route, right), wrap);
  body.textContent = COPY.loading;
  try {
    const screen = await screenFor(route, { me, bar: right, side });
    if (mine !== drawing) return;
    clear(body).append(screen);
    // A screen that filled its side column takes the boards' two-column `wmain` (W4's Home);
    // `one` stays for everybody else.
    if (side.childElementCount > 0) { wrap.classList.remove("one"); wrap.append(side); }
    // Whatever was kept the last time this browser had no connection, now that there is a session.
    void flush();
  } catch (err) {
    if (mine !== drawing) return;
    if (err instanceof Unauthenticated) { await render(); return; }
    // The message, not the object: an error from deep in a stack can carry a prompt, and a prompt
    // can carry what somebody typed about their health.
    clear(body).append(el("p", "error", COPY.somethingWrong));
    console.error(err);
  }
}

/**
 * The wiring the page lives by: the outbox's events to the screen's redraw, the connection coming
 * back to the flush, the hash to the renderer. Called once, from `main.ts`.
 */
export function start(): Promise<void> {
  outbox.subscribe((event) => {
    if (event?.kind === "sent") {
      answered(event.result);
      // A DRAINED turn is answered the same as a live one: its lines are the server's now, and its
      // kept copy is already gone — the drain's one write removes it. The remembered thread takes
      // them here, or an offline Chat opens without the turn. The strict before-the-copy ordering
      // of the composer's own send cannot reach inside the shared drain, which the phone runs
      // unchanged; a failed read here is the pre-fix state, never worse, and the next online draw
      // of Chat repairs it.
      void readThread().catch(() => {});
    }
    if (event === undefined) return;
    // A refusal for no subscription makes the cached profile stale: the bubble and the dock read a fresh one.
    const stale = event.kind === "held" && event.entry.held?.kind === "subscription-required";
    void (stale ? refreshProfile().catch(() => {}) : Promise.resolve()).then(() => redraw?.()).catch(() => {});
  });

  // BACK ONLINE: the session first if this page lost it on the way (a bearer re-mint fails
  // offline), then everything kept. A connection that comes back without the browser noticing — a
  // server that was down, an edge that answered 502 — is what the interval is for.
  addEventListener("online", () => {
    void (async () => {
      // Signed out on the way (a re-mint failed offline), or a screen that could not load: drawn again.
      if (!signedIn() || root().querySelector("p.error")) { if (!signedIn()) await signIn().catch(() => {}); await render(); }
      await flush();
    })();
  });
  setInterval(() => { if (outbox.entries.length > 0) void flush(); }, 30_000);

  // The session cookie is HttpOnly, so "am I signed in" is a question only the server can answer.
  // Asking once at boot is what turns a page load into a session. Routes are listened for only once
  // it has answered: a draw before that reads "signed out" and leaves for /start (#1551).
  return signIn().catch(() => {}).finally(() => {
    addEventListener("hashchange", () => { void render(); });
    void render();
  });
}

/** The row that opens "How we calculate" (calodex_app#4013/#4185) — meal, score overlay, first meal, and the scoped plan surfaces. */
export function sourcesRow(): HTMLAnchorElement {
  const a = el("a", "srcr t13", sourcesCopyFor(lang).entry) as HTMLAnchorElement;
  a.href = "#/sources";
  return a;
}
