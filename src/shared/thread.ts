// The Chat screen's thread, as data. Everything here is pure — no argument is touched, no id is
// minted from a clock — so the screen may call it from anywhere, a React updater included. The
// screen holds the refs and the state; this file decides what the list IS after a page arrives,
// and names the ids that settled for the caller to drain. It lives in `shared` so the test
// command reaches it — the reconciliation below is the most intricate logic the screen has, and a
// rule that only holds in a component nobody's runner executes is a rule nobody has checked.

import { isDroppedText, scriptedLine } from "./chat.ts";
import type { ChatEntry } from "./contract.ts";
import type { MascotMood } from "./onboarding.ts";
import type { Queued } from "./outbox.ts";
import { fromHistory, proposalLive, threadRows, type ChatResult, type ChatRow, type ThreadEntry } from "./thread-rows.ts";
import type { Lang } from "./types.ts";

export * from "./thread-rows.ts";

/**
 * What survives a reload of the thread from the server: a live proposal — not a meal until it is
 * confirmed, so the server has no card for it — and a user bubble still in flight. A bubble's
 * words are on the server from the moment they were said, but a page fetched before that write
 * does not carry them, so the bubble stays until a page's line with its id replaces it (#3076).
 * Everything else comes back inside the page; an error bubble was a moment, and does not outlive it. Deduplicated by id, so a page that overlaps
 * what is on screen (two fetches racing) never shows a line twice.
 */
export function mergeThread(page: ThreadEntry[], prev: ThreadEntry[], inflight: ReadonlySet<string>): ThreadEntry[] {
  // A proposal whose card is on the page was confirmed (the meal takes the proposal's id) while
  // this page was in flight: the card is its answer, and the bubble with its buttons goes.
  const logged = new Set(page.flatMap((e) => (e.role === "card" && e.mealId ? [e.mealId] : [])));
  const proposals = prev.filter((e) => e.role === "assistant" && e.result.kind === "proposed" && !logged.has(e.result.pendingId));
  const seen = new Set(page.map((e) => e.id));
  // Older pages the user scrolled back to stay above the newest one; they are stored lines too —
  // but a card there shows the meal as it was when that page was fetched. The newest page carries
  // the record as it is NOW for any meal it has a card for; re-point the older card at it, so a
  // correction made since does not leave two numbers for one meal on one screen.
  // Keyed on the id, so a meal that is GONE propagates too: one meal must not read as gone on one
  // card and as its old numbers on another.
  const fresh = new Map(page.flatMap((e) => (e.role === "card" && e.mealId ? [[e.mealId, e.meal] as const] : [])));
  const older = prev
    .filter((e) => !seen.has(e.id) && "stored" in e && e.stored)
    .map((e) => {
      // `undefined`: the page has no card for this meal, keep ours. `null`: it has one, and the meal is gone.
      const now = e.role === "card" && e.mealId ? fresh.get(e.mealId) : undefined;
      return now === undefined ? e : { ...e, meal: now };
    });
  // An error entry with `for` is kept exactly while the bubble it answers is: the ask and the words
  // it sits under are one thing to a reader, and a page that took only one of them left either a
  // meal nobody could act on or — the way this was found — a purchase with no confirmation on the
  // screen it was made from.
  const live = prev.filter((e) => !seen.has(e.id) && !("stored" in e && e.stored) && (
    proposals.includes(e)
    || (e.role === "user" && inflight.has(e.id))
    || (e.role === "error" && e.for !== undefined && inflight.has(e.for))
  ));
  // An offer goes under the line that carries its id, with that line's time, whenever a page shows
  // it: the end of the thread is not its place, and the next line there would read as its answer.
  const thread = [...older, ...page];
  const below: ThreadEntry[] = [];
  for (const e of live) {
    const id = pendingIdOf(e);
    const at = id === null ? -1 : thread.findLastIndex((l) => l.role === "user" && l.pendingId === id);
    if (at < 0) { below.push(e); continue; }
    thread.splice(at + 1, 0, e);
    // The offer is the answer a failed send missed, so a notice about that line goes.
    const line = thread[at]!;
    const notice = line.role === "user" ? thread.findIndex((l) => l.id === `unanswered:${line.clientId}`) : -1;
    if (notice >= 0) thread.splice(notice, 1);
  }
  return [...thread, ...below];
}

/**
 * The list after a page of the newest lines arrives. `inflight` is the set of bubble ids whose turn
 * has not come back; a bubble marked "not sent" whose turn DID land (a dead socket after the server
 * ran it) is superseded by exactly the line carrying ITS id — the id the phone sent with the turn
 * and the server stored on the user line — and leaves the set here. No text matching: a repeat of
 * the same words is a different turn. A landed turn that proposed a meal is answered exactly when
 * a card with the proposal's id exists (the meal takes that id when confirmed); anything else —
 * adjacency, any assistant line after it — could be another turn's. No card: the meal is not
 * logged, and a sentence rendered as delivered would hide that, so an `unanswered` notice is put
 * under it, and there is no notice while the offer is still live in the list. The notice is a moment, like every error bubble: it is derived from the bubble it
 * supersedes and goes with the next page, when the line reads as delivered again — the design's
 * "reached me, but the answer didn't" is said once, at the refresh that found out.
 * `linesChanged` is whether the LINES differ from `prev` — what decides a scroll. `changed` is
 * that, or a card's record differing in content: a record can change with no new line (a
 * correction whose thread write was refused), and keeping `prev` would keep the stale numbers;
 * when neither differs the caller keeps `prev` and the list is not touched. `superseded` names the
 * bubble ids the page settled, for the caller to drain from its in-flight set.
 */
export function reconcilePage(
  page: ChatEntry[],
  prev: ThreadEntry[],
  inflight: ReadonlySet<string>,
  pagedBack: boolean,
): { next: ThreadEntry[]; linesChanged: boolean; changed: boolean; superseded: string[] } {
  const superseded: ThreadEntry[] = [];
  let shaped = fromHistory(page);
  for (const e of prev) {
    // Failed OR still in flight: the server writes the words before it answers, so a page fetched
    // mid-send already carries the line, and keeping the bubble too would show the words twice.
    if (!(e.role === "user" && (e.failed || inflight.has(e.id)))) continue;
    const at = page.findIndex((f) => f.role === "user" && f.kind === "text" && f.clientId === e.id);
    if (at < 0) continue;
    superseded.push(e);
    // Only a turn that FAILED can be unanswered; one still in flight has its reply on the way.
    if (!e.failed) continue;
    shaped = withUnanswered(shaped, e.id);
  }
  // A live answer's focus card and suggestions are not stored (#1229): the page's line for the
  // same turn — after the user line carrying the bubble's id — or the same line again, keeps them.
  const kept = new Map<string, ChatResult>();
  prev.forEach((a, i) => {
    if (a.role !== "assistant" || a.result.kind !== "answered") return;
    if (a.stored) { kept.set(a.id, a.result); return; }
    const u = prev[i - 1];
    if (u?.role !== "user") return;
    const at = page.findIndex((f) => f.role === "user" && f.kind === "text" && f.clientId === u.id);
    const line = page[at + 1];
    if (at >= 0 && line?.role === "assistant" && line.kind === "text") kept.set(line.id, a.result);
  });
  shaped = shaped.map((e) => {
    const r = e.role === "assistant" ? kept.get(e.id) : undefined;
    return r !== undefined && e.role === "assistant" && r.kind === "answered" && e.result.kind === "answered" && r.text === e.result.text
      ? { ...e, result: r } : e;
  });
  const settled = new Set(inflight);
  for (const e of superseded) settled.delete(e.id);
  const base = prev.filter((e) => !superseded.includes(e));
  const next = mergeThread(shaped, pagedBack ? base : base.filter((e) => !("stored" in e && e.stored)), settled);
  const linesChanged = !(next.length === prev.length && next.every((e, i) => e.id === prev[i]!.id));
  // Same lines, so `prev[i]` exists for every i: compare each card's record by content, not by
  // reference, since a fresh fetch carries new objects for the same record.
  const recordsChanged = !linesChanged && next.some((e, i) => {
    const p = prev[i]!;
    return (e.role === "card" && p.role === "card" && JSON.stringify(e.meal) !== JSON.stringify(p.meal))
      // An edited caption (#608), or a held line that was answered: the same line, new content.
      || (e.role === "user" && p.role === "user" && (e.text !== p.text || e.held !== p.held || e.failed !== p.failed || e.pendingId !== p.pendingId
        // The quoted line was deleted: the reply must stop showing its words.
        || e.quote?.lineId !== p.quote?.lineId));
  });
  return { next, linesChanged, changed: linesChanged || recordsChanged, superseded: superseded.map((e) => e.id) };
}

/**
 * Whether a refusal leaves the user's words worth keeping on screen.
 *
 * ONLY THE ONE THE USER CAN ANSWER. `subscription-required` is refused now and allowed after a
 * purchase, and the purchase is made from the ask rendered directly under those words — so dropping
 * them means somebody who has just paid has to retype the meal they already typed (#261). Every
 * other refusal is final for this turn: a spent daily cap resets at midnight and a network cap is
 * not about this account, so a bubble kept under either is a retry that cannot work.
 * `meal-changed` is retryable, but the retry is a deliberate new send once she has looked at the meal,
 * not a re-send of this bubble, so its words are dropped too.
 *
 * `analysis-failed` is not here because it never reaches this question: it is not a refusal of the
 * turn but an upstream that fell over, and it takes the `failed` path, where "not sent" is true.
 */
export const keepsItsWords = (error: string): boolean => error === "subscription-required";

/** The stored line a bubble landed as: the one carrying the id the phone sent with the turn. */
export function landedLine(entries: ThreadEntry[], clientId: string): (ThreadEntry & { role: "user" }) | undefined {
  return entries.find((e): e is ThreadEntry & { role: "user" } => e.role === "user" && e.stored === true && e.clientId === clientId);
}

/**
 * The notice a landed turn earns: it proposed a meal and no card carries the proposal's id (the
 * meal takes that id when confirmed), so the meal is not logged and a sentence rendered as
 * delivered would hide that. One rule, read by the reconcile and by a send that failed after its
 * line landed. Null when the turn proposed nothing, its card is there, or its offer is still live
 * in the list.
 */
export function unansweredFor(entries: ThreadEntry[], clientId: string): ThreadEntry | null {
  const line = landedLine(entries, clientId);
  const proposed = line?.pendingId;
  if (!proposed) return null;
  // Logged, or still offered under the words: either way the send was answered.
  if (entries.some((e) => (e.role === "card" && e.mealId === proposed) || pendingIdOf(e) === proposed)) return null;
  return { id: `unanswered:${clientId}`, role: "error", kind: "unanswered" };
}

/**
 * The list with the notice a landed turn earns placed right UNDER the line it answers — after the
 * live tail it would sit under a later turn's proposal and read as its answer. The same list back
 * when there is nothing to give. One rule for the reconcile and for a send that failed after its
 * line landed, and the one place the placement is decided.
 */
export function withUnanswered(entries: ThreadEntry[], clientId: string): ThreadEntry[] {
  const notice = unansweredFor(entries, clientId);
  if (!notice) return entries;
  const line = landedLine(entries, clientId)!;
  const at = entries.indexOf(line);
  return [...entries.slice(0, at + 1), notice, ...entries.slice(at + 1)];
}

/** The thread without the stored lines a kept turn stands in for: the turn is drawn, never both. */
export function unreplacedLines(thread: readonly ThreadEntry[], entries: readonly Queued<string>[]): ThreadEntry[] {
  const replaced = new Set(entries.flatMap((e) => e.replacesLineId ?? []));
  return thread.filter((e) => !(e.role === "user" && e.stored === true && replaced.has(e.id)));
}

/**
 * The outbox's turns as the user's own lines (#708), drawn after the thread: they were said after
 * everything the server has. Waiting, or held on the answer the server gave.
 */
export function queuedEntries(entries: readonly Queued<string>[], thread: readonly ThreadEntry[] = []): ThreadEntry[] {
  // A typed turn whose line the server already has landed; the outbox is only fetching its answer,
  // and drawing it twice would claim two turns. A photo line carries no client id to match on.
  const landed = new Set(thread.flatMap((e) => (e.role === "user" && e.stored && e.clientId ? [e.clientId] : [])));
  // A live bubble for the same turn IS its row until the outbox has taken it over: one key, one
  // entrance, no frame with neither.
  const onScreen = new Set(unreplacedLines(thread, entries).map((e) => e.id));
  // A HELD one is always drawn, even when its line has landed: it waits on a decision only the person can make, and the turns behind it go on without it.
  return entries.filter((e) => !onScreen.has(e.id) && (e.held !== undefined || !landed.has(e.id))).map((e) => ({
    id: e.id, role: "user", text: e.text,
    ...(e.kind === "photo" ? { photo: true } : {}),
    queued: { photos: e.photos, ...(e.held ? { held: e.held } : {}) },
  }));
}

/**
 * The newest card's meal, if it is TODAY's — what "half that" corrects. A stored thread reaches
 * back past today, and a correction aimed at yesterday moves nothing on the screen the user is
 * looking at; null beats that.
 */
export function lastMealId(entries: ChatEntry[], today: string): string | null | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]!;
    // The newest card decides, gone meal included: "half that" must not reach the one above it.
    if (e.kind === "meal") return e.meal && e.meal.date === today ? e.meal.id : null;
  }
  return undefined; // no card on this page at all — says nothing about the focus
}

/**
 * The meal an entry is ABOUT: a stored card's, or a live result that logged, corrected or moved one.
 * Null for every other line — a line that is not about a meal cannot duplicate one.
 */
export function mealIdOf(e: ThreadEntry): string | null {
  if (e.role === "card") return e.mealId;
  if (e.role !== "assistant") return null;
  const k = e.result.kind;
  return k === "logged" || k === "updated" || k === "redated" ? e.result.mealId : null;
}

/**
 * One meal, one message in the thread — at its FIRST place, showing its NEWEST mention (#301, #1752).
 *
 * A correction updates the meal's own message in place: the card sits where the meal was logged and
 * shows the meal as it is now, so what was said under it and what was said after it stay in order.
 * Threads written before #1752 carry a card per correction and re-date (`chatHistory` resolves each
 * to the meal as it is NOW, so they are the same numbers, picture and verdicts printed twice), and
 * the live result the screen renders before its page arrives is the same meal too; all of those
 * collapse here to the first card's place. A correction made after the first card scrolled out of
 * the loaded pages leaves its card where it is — there is nothing above it to join.
 *
 * At render, not on the way in: the entries are what the server sent and what a page will reconcile
 * against, and a rule about what a reader may see twice belongs where the reader is.
 */
export function oneCardPerMeal(entries: ThreadEntry[]): ThreadEntry[] {
  const first = new Map<string, number>();
  const count = new Map<string, number>();
  const newest = new Map<string, ThreadEntry>();
  entries.forEach((e, i) => {
    const id = mealIdOf(e);
    if (id === null) return;
    if (!first.has(id)) first.set(id, i);
    count.set(id, (count.get(id) ?? 0) + 1);
    newest.set(id, e);
  });
  if (first.size === 0) return entries;
  // A corrected meal's old verdict lines (written before #1752, tied to no meal id) are the stored
  // lines directly under its first card; they describe numbers it no longer has.
  const stale = new Set<number>();
  for (const [id, at] of first) {
    if ((count.get(id) ?? 0) < 2) continue;
    for (let i = at + 1; i < entries.length; i++) {
      const e = entries[i]!;
      if (e.role !== "assistant" || e.stored !== true || e.result.kind !== "answered") break;
      stale.add(i);
    }
  }
  return entries.flatMap((e, i) => {
    if (stale.has(i)) return [];
    const id = mealIdOf(e);
    if (id === null) return [e];
    return first.get(id) === i ? [newest.get(id)!] : [];
  });
}

/**
 * The proposal an entry is offering, if it is one — the id its "Log it" would confirm. Null for
 * every other line. The counterpart of `mealIdOf`, and for the same reason: a proposal is the one
 * answer the server keeps no card for, so `mealId` cannot name it and `pendingId` is all there is.
 */
export const pendingIdOf = (e: ThreadEntry): string | null =>
  e.role === "assistant" && e.result.kind === "proposed" ? e.result.pendingId : null;

/** An offer a held message made: each waited for access on its own, so none replaces another. */
const heldOffer = (e: ThreadEntry): boolean => e.role === "assistant" && e.result.kind === "proposed" && e.result.held === true;

/**
 * ONE LIVE OFFER, AND NOTHING OLDER (#360).
 *
 * A proposal is client-only until it is confirmed, so the server has no card for it and
 * `oneCardPerMeal` cannot see it: that filter keys on `mealId` and a proposal has only a
 * `pendingId`. Nothing else superseded one either — `mergeThread` drops a proposal on exactly one
 * condition, a card arriving for its OWN id — so two estimates of one plate both stayed, and
 * confirming one left the other offering a "Log it" for a pending the server no longer held.
 *
 * Every older estimate is retired in place to the words the "No" button writes, and the caller
 * cancels it for real (`livePendings`): the server never expires a proposal early. #385's second
 * card ("Log it too") was two open cards on the phone (#663); its cost stands — a meal described
 * before the previous one is logged drops it, and a live card stays tappable while a turn is out.
 */
export function oneLiveProposal(entries: ThreadEntry[], lang: Lang): ThreadEntry[] {
  const live = entries.filter((e) => pendingIdOf(e) !== null && !heldOffer(e));
  if (live.length < 2) return entries;
  // The live offer is the NEWEST PROPOSAL, not the row the merge happened to place last. A
  // restored card has no say to anchor under when the send that made it ran as a job (its bubble
  // names no `pendingId` — #1347), so it lands at the list's end — after a later send's card —
  // and the array's tail would retire the wrong one. Every proposal shares the one TTL, so
  // `expiresAt` orders exactly as creation does.
  const expiresAt = (e: ThreadEntry): string =>
    e.role === "assistant" && e.result.kind === "proposed" ? e.result.expiresAt : "";
  const newest = live.reduce((a, b) => (expiresAt(b) >= expiresAt(a) ? b : a));
  return entries.map((e) => {
    if (pendingIdOf(e) === null || heldOffer(e) || e === newest) return e;
    return { id: e.id, role: "assistant", result: { kind: "answered", text: scriptedLine("dropped", lang, {}) } };
  });
}

/** The pendings a new estimate cancels on the server: every live one but a held message's. */
export const retirablePendings = (entries: ThreadEntry[]): string[] => livePendings(entries.filter((e) => !heldOffer(e)));

/** Every live offer's id, read before a new one is appended. */
export const livePendings = (entries: ThreadEntry[]): string[] =>
  entries.flatMap((e) => {
    const id = pendingIdOf(e);
    return id !== null ? [id] : [];
  });

/**
 * The rows a reader may see, from the rows the thread holds.
 *
 * An answered turn that changed nothing has no line, and the server keeps none for it either.
 * Dropped HERE rather than returned as null from the row, because the avatar and the spacing are
 * decided from the PREVIOUS row: with an invisible entry in the data, the reply after it lost
 * Calodex's face and was grouped as though he had already been speaking.
 *
 * AND ONE CARD PER MEAL, for the reason `oneCardPerMeal` gives.
 */
export function visibleEntries(entries: ThreadEntry[]): ThreadEntry[] {
  return oneCardPerMeal(entries.filter((e) => !(e.role === "assistant" && e.result.kind === "answered" && e.result.text === "")));
}

/**
 * Whether the newest visible row is a live answer carrying chips — the coach's starters step aside
 * for those. Suggestions PROVE the answer is live on their own: the thread stores the sentence and
 * never the chips, so the only entry that can carry them is the landed result — or the stored line
 * `reconcilePage` kept that result's payload onto (#1229, and a job-sent turn's answer — #1347).
 */
export function hasLiveSuggestions(visible: ThreadEntry[]): boolean {
  const tail = visible[visible.length - 1];
  return tail !== undefined && tail.role === "assistant"
    && tail.result.kind === "answered" && (tail.result.suggestions?.length ?? 0) > 0;
}

/**
 * Who a row belongs to: the user, the coach on its answers, and the app's own voice on
 * everything else it says or shows. A stored row carrying `speaker: "gabie"` is the coach's —
 * the flag kept its name; the name drawn above it is `coach.name`'s, Calodex since #1041.
 */
export function speakerOf(entry: ThreadEntry): "user" | "app" | "gabie" {
  if (entry.role === "user") return "user";
  // Every assistant line the chat and meal-edit engines write is the coach's — a live turn
  // result before its round trip, a card, a moment. What STORED lines say is read off the
  // speaker written with them: the coach's was written, and onboarding's asks and the app's
  // scripted beats carry none, so an older account's onboarding conversation stays unlabelled.
  if (entry.role === "assistant")
    return entry.stored
      ? entry.result.kind === "answered" && entry.result.speaker === "gabie" ? "gabie" : "app"
      : "gabie";
  if (entry.role === "card") return entry.speaker === "gabie" ? "gabie" : "app";
  return "gabie";
}

/**
 * The face beside a bubble, decided from what the bubble IS — the same rule as onboarding's
 * `moodFor`: a reaction to what just happened, not a property of the copy.
 */
export function moodFor(entry: ThreadEntry): MascotMood {
  if (entry.role === "error") return "care";
  if (entry.role === "card") return "cheer";
  if (entry.role === "assistant") {
    // Listed individually for the reason `entryBody`'s switch has none: a new result kind is a
    // compile error here rather than a face somebody picked by accident.
    switch (entry.result.kind) {
      case "logged": case "updated": case "redated": return "cheer";
      case "proposed": return "think";
      case "answered": return "idle";
      case "expired": case "target-gone": case "not-onboarded": case "identity-required": case "not-food":
      case "cap-exceeded": case "subscription-required": case "analysis-failed": case "provider-down":
      case "unsupported-image": case "unreadable-label": case "no-photo": case "meal-changed": case "card-render-busy": return "care";
      default: { const k: never = entry.result; return k; }
    }
  }
  return "idle";
}

/**
 * Every edit the screen makes to the list, as data.
 *
 * A page landing is NOT here: `reconcilePage` answers more than the list — the ids it settled and
 * whether the LINES moved — and the caller drains its in-flight set from that, which an updater may
 * not do. These are the transitions that are a pure function of the previous list, so a renderer
 * calls them from inside a React updater and a test calls them with no renderer at all.
 */
export type ThreadEvent =
  | { kind: "push"; entry: ThreadEntry }
  /** In place: a confirmed proposal is spent and has to stop looking like an offer. */
  | { kind: "replace"; id: string; entry: ThreadEntry }
  /** The bubble goes; its words are the caller's to put back in the composer. */
  | { kind: "remove"; id: string }
  /** `failed` never reached the server; `refused` was read and answered, and is never worded "not sent". */
  | { kind: "mark"; id: string; as: "failed" | "refused" }
  /** An older page, prepended above what is on screen and deduplicated by id. */
  | { kind: "earlier"; page: ChatEntry[] }
  | { kind: "unanswered"; clientId: string }
  /** The server deleted a line (#608). With a `mealId`, every card for that meal goes too: the meal is gone. */
  | { kind: "line-removed"; id: string; mealId: string | null };

/** The list after one edit. Pure, so it is legal inside a React updater. */
export function threadReducer(entries: ThreadEntry[], event: ThreadEvent): ThreadEntry[] {
  switch (event.kind) {
    case "push": return [...entries, event.entry];
    case "replace": return entries.map((e) => (e.id === event.id ? event.entry : e));
    case "remove": return entries.filter((e) => e.id !== event.id);
    case "line-removed":
      return entries.filter((e) => e.id !== event.id && !(event.mealId !== null && e.role === "card" && e.mealId === event.mealId));
    case "mark": return entries.map((e) => (e.id === event.id && e.role === "user" ? { ...e, [event.as]: true } : e));
    case "earlier": {
      const seen = new Set(entries.map((e) => e.id));
      return [...fromHistory(event.page).filter((e) => !seen.has(e.id)), ...entries];
    }
    case "unanswered": return withUnanswered(entries, event.clientId);
  }
}

/**
 * A line IS its meal (#608): a photo line with a meal, or a typed line whose proposal was logged —
 * the meal carries the proposal's id. The server's `deleteLine` applies the same rule.
 */
export function lineIsMeal(entry: ThreadEntry & { role: "user" }, entries: ThreadEntry[]): boolean {
  if (entry.photo === true) return !!entry.mealId;
  const pendingId = entry.pendingId ?? null;
  return pendingId !== null && entries.some((e) => e.role === "card" && e.mealId === pendingId);
}

export const isDropped = (e: ThreadEntry | null | undefined): boolean =>
  e?.role === "assistant" && e.result.kind === "answered" && isDroppedText(e.result.text);

/** `threadRows`, with "Dropped it." told by its words as well: a live line names no proposal. */
export const chatRows = (visible: readonly ThreadEntry[], now?: number): ChatRow[] => threadRows(visible, now, isDropped);
