// What a thread line is and the rows it is drawn as, for the phone and the browser alike. Apart from
// `thread.ts` because it reaches no copy table: the web bundle may import it (calodex_app#4899).

import type { ChatEntry, ChatEvent, ChatHistoryResponse } from "./contract.ts";
import type { ChatSpeaker, ConfirmMealResult, HandleTextResult, RefusedTurn } from "./results.ts";
import { keptState } from "./results.ts";
import type { MealRecord } from "./types.ts";

/**
 * Everything a live assistant bubble can carry. The union is `HandleTextResult | ConfirmMealResult`
 * rather than just the first: confirming a proposed meal returns a `logged`, and a thread that only
 * typed the message endpoint's results had no shape to render it with.
 */
export type ChatResult = HandleTextResult | ConfirmMealResult;

export type ThreadEntry =
  /**
   * A photo bubble has no bytes and may have no caption: `text` null, glyph only. `failed`: the
   * turn did not come back; the bubble stays, marked, until the user taps it to retry.
   *
   * `refused`: the turn WAS answered — with a 402 — and the words are kept anyway, because the
   * answer is one the user can act on. Distinct from `failed` and never worded as "not sent": that
   * would offer a retry of a turn the server read and decided about. The bubble survives the page
   * the same way, by its id staying in the screen's in-flight set; `reconcilePage` only supersedes
   * a kept bubble when the page carries a stored line for it, and a refused turn leaves none, so
   * this earns no "unanswered" notice either. See `keepsItsWords`.
   */
  | {
      id: string; role: "user"; text: string | null; photo?: boolean; stored?: boolean; failed?: boolean; refused?: boolean;
      /** On a stored photo bubble: the meal it logged, which is how the picture is fetched. */
      mealId?: string | null;
      /** On a stored text line: the bubble it landed for, and the proposal it made — what the screen reads back. */
      clientId?: string | null; pendingId?: string | null;
      /** A turn the outbox holds (#708): its photos on this phone, and the answer it is held on, if any. */
      queued?: { photos: string[]; held?: RefusedTurn };
      /** A stored line the server holds or held without access, and when it was written: its Resend keeps that date. */
      held?: "waiting" | "failed"; at?: string; seq?: number;
    }
  | {
      id: string; role: "assistant"; result: ChatResult; stored?: boolean;
      /**
       * On an `expired` result only (#1462): the turn's words went back into the composer, so the
       * line reads "send it again" rather than "describe it again". The core sets it when it
       * restored them; absent means it could not, and the plain wording stays true.
       */
      back?: boolean;
    }
  /** A card from the stored thread: the meal as it is NOW, or gone. `speaker` as stored — engine cards are the coach's (S9). */
  | { id: string; role: "card"; event: ChatEvent; mealId: string | null; meal: MealRecord | null; stored: true; speaker?: ChatSpeaker | null }
  /**
   * A moment: the notice a turn earned, derived from the bubble it answers, gone with the next page.
   *
   * `kind` is the ONE name this has across all three refusal surfaces (#145) — the camera spelled
   * it `error` and this spelled it `refusal`, for the same string out of the same extractor.
   *
   * `for` is the exception and names the bubble it belongs to. An ask the user can ACT on is not a
   * moment — `subscription-required` carries the button that takes their money, and its answer once
   * they have is the only confirmation the screen gives — so it lives exactly as long as the words
   * it sits under (`keepsItsWords`), and goes when they do.
   */
  | { id: string; role: "error"; kind: string; scope?: string | undefined; for?: string };

/**
 * Whether a line still stands on the server, read back page by page until the thread reaches the
 * line's place (`seq`, not `ts`: a held answer is dated later than lines under it). Null: not known.
 */
export async function lineStillThere(
  read: (before?: number) => Promise<ChatHistoryResponse>,
  line: { id: string; seq: number },
): Promise<boolean | null> {
  let before: number | undefined;
  try {
    // Bounded: further back than this the answer is "not known", which keeps the words.
    for (let pages = 0; pages < 20; pages++) {
      const page = await read(before);
      if (page.entries.some((e) => e.id === line.id)) return true;
      if (page.before === null || page.entries.some((e) => e.seq < line.seq)) return false;
      before = page.before;
    }
  } catch {
    // Unread is not gone.
  }
  return null;
}

/** The server's thread in the screen's shape. Ids are the server's, so a page never duplicates. */
export function fromHistory(entries: ChatEntry[]): ThreadEntry[] {
  return entries.map((e): ThreadEntry => {
    if (e.role === "user") {
      return e.kind === "photo"
        ? { id: e.id, role: "user", text: e.text, photo: true, stored: true, mealId: e.mealId }
        // A held line waits as a plain message; one whose turn ended without an answer is a failed send.
        : { id: e.id, role: "user", text: e.text, stored: true, clientId: e.clientId, pendingId: e.pendingId, ...(e.held ? { held: e.held, at: e.ts, seq: e.seq } : {}), ...(e.held === "failed" ? { failed: true } : {}) };
    }
    if (e.kind === "meal") return { id: e.id, role: "card", event: e.event, mealId: e.mealId, meal: e.meal, stored: true, speaker: e.speaker };
    return { id: e.id, role: "assistant", result: { kind: "answered", text: e.text, speaker: e.speaker }, stored: true };
  });
}

/**
 * Whether a proposal may still be confirmed, as far as the CLIENT can tell (#367).
 *
 * A COURTESY, NOT THE GUARANTEE. The server stays the authority: `getPending` refuses an expired
 * row and `POST /confirm` answers 410, and that path is untouched. What this stops is the
 * app offering a button that was never going to work — a proposal nobody supersedes keeps its
 * "Log it" until somebody presses it, and the way they find out is the refusal.
 *
 * AN UNREADABLE MOMENT IS LIVE — the opposite fallback to `entitlementLive`, and deliberately. There
 * an unreadable date must not unlock a paid feature; here it must not retire a proposal the server
 * would still honour, because the analysis behind that card is already billed and describing the
 * plate again spends another one. Erring toward the button costs a 410 the screen already words.
 */
export const proposalLive = (expiresAt: string, now: number): boolean => {
  const at = Date.parse(expiresAt);
  return Number.isNaN(at) || at > now;
};

// ── The rows the Chat tab draws (#1520) ─────────────────────────────────────────────────────────
// Both clients draw a thread as rows: HER bubble, which carries what happened to her send (the meal
// it logged, the proposal it made, the refusal or failure it met), and Calodex's own lines, his face on
// the last of each run. Pure, so the phone and the web read one rule.

type Dropped = (e: ThreadEntry | null | undefined) => boolean;

type UserEntry = Extract<ThreadEntry, { role: "user" }>;
/** What happened to her send: `failed` is a red ! and Resend, `refused` the reason inside, `pending` a clock.
 *  A kept turn reads `keptState`: not held is pending, held unknown or analysis-failed is failed, else refused. */
export type SendState = "ok" | "pending" | "failed" | "refused";
/** A `me` row is ONE bubble: what became of the send rides inside it, never as a second row —
 *  so the row carries one stamp at its foot, drawn once (#460). A client that renders `outcome`
 *  with its own time draws it twice. */
export type ChatRow =
  | { kind: "me"; entry: UserEntry; outcome: ThreadEntry | null; state: SendState }
  | { kind: "them"; entry: ThreadEntry; face: boolean };

/** Results that are about her send, so her bubble carries them; `answered` and `not-food` stay Calodex's. */
const ABSORBED_RESULTS: ReadonlySet<string> = new Set([
  "logged", "updated", "redated", "proposed", "expired", "target-gone",
  "not-onboarded", "identity-required", "cap-exceeded", "subscription-required", "analysis-failed", "provider-down",
]);
const REFUSED_RESULTS: ReadonlySet<string> = new Set([
  "target-gone", "not-onboarded", "identity-required", "cap-exceeded", "subscription-required", "analysis-failed", "provider-down",
]);

/** "No", stored: her line made a proposal and his next line is text, not the meal's card (web reads the same shape). */
const declinedStored = (entry: UserEntry, next: ThreadEntry | undefined): boolean =>
  !!entry.pendingId && next?.role === "assistant" && next.result.kind === "answered";

const absorbs = (entry: UserEntry, next: ThreadEntry | undefined, isDropped: Dropped): boolean =>
  next !== undefined && (
    next.role === "card" || next.role === "error" || isDropped(next) || declinedStored(entry, next) ||
    (next.role === "assistant" && ABSORBED_RESULTS.has(next.result.kind)));

function sendState(entry: UserEntry, outcome: ThreadEntry | null, now: number | undefined, isDropped: Dropped): SendState {
  if (entry.failed) return "failed";
  if (entry.refused) return "refused";
  // A kept turn: `keptState` is the one rule both clients draw (a held turn never re-sends itself).
  if (entry.queued !== undefined) return keptState(entry.queued.held);
  if (outcome === null) return "ok";
  if (outcome.role === "error") {
    if (outcome.kind === "offline") return "pending";
    if (outcome.kind === "unanswered") return "failed";
    if (outcome.kind === "analysis-failed" || outcome.kind === "provider-down" || outcome.kind === "subscription-required") return "refused";
    return "ok";
  }
  if (outcome.role === "assistant") {
    // A proposal past its clock is the same turn as a stored `expired`: not a dead card under a
    // question, but her bubble failed, with Resend.
    if (outcome.result.kind === "expired") return "failed";
    if (outcome.result.kind === "proposed" && now !== undefined && !proposalLive(outcome.result.expiresAt, now)) return "failed";
    if (isDropped(outcome) || (!!entry.pendingId && outcome.result.kind === "answered")) return "refused";
    if (REFUSED_RESULTS.has(outcome.result.kind)) return "refused";
  }
  return "ok";
}

/**
 * `now`: the moment a proposal is read against; without it every proposal stays live. `isDropped`
 * tells the scripted "Dropped it." of a turn whose line names no proposal; a stored page needs none.
 */
export function threadRows(visible: readonly ThreadEntry[], now?: number, isDropped: Dropped = () => false): ChatRow[] {
  const rows: ChatRow[] = [];
  for (let i = 0; i < visible.length; i++) {
    const entry = visible[i]!;
    if (entry.role === "user") {
      const next = visible[i + 1];
      const outcome = absorbs(entry, next, isDropped) ? next! : null;
      if (outcome !== null) i++;
      rows.push({ kind: "me", entry, outcome, state: sendState(entry, outcome, now, isDropped) });
    } else {
      rows.push({ kind: "them", entry, face: false });
    }
  }
  // His face on the last of each run of his rows; her row ends a run.
  rows.forEach((r, i) => { if (r.kind === "them" && rows[i + 1]?.kind !== "them") r.face = true; });
  return rows;
}
