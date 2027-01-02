// The Chat screen's async half: loads, turns, confirms, cancels, and the in-flight bookkeeping they
// read (#381). #350 moved the pure half into `thread.ts` and left this one behind on purpose; with it
// here, a second renderer drives the same orchestration instead of writing a second copy of it.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// SHAPED LIKE `backend/store.ts`'S PORT: what it talks to is an ARGUMENT. The API client, the
// thread cache and the session come in as `ChatCoreDeps`; the renderer subscribes to `state` and
// draws it. No React here — `scripts/shared-no-react.test.ts` holds the line.
//
// THE REFS STAY REFS. `inflightIds`, `focusMealId` and `pagedBack` are read SYNCHRONOUSLY inside
// async closures, after a change has been made and before anything has rendered, and `send`'s catch
// depends on exactly that. As plain fields of this closure the reads stay that synchronous. Made
// reducer state, any of them would be a stale closure value, and the three defects those reads were
// written for (#261, #301, and the "not sent" bubble that had already landed) live in that seam.
//
// THE LIST IS OWNED HERE TOO, and read at its latest rather than as last rendered. The screen
// reconciled a page against the list it had last RENDERED and then set the result outright, so a
// bubble pushed while that page was in flight was dropped until the next focus (a `ponytail:` note
// recorded it). Reconciling against the latest list keeps the bubble; `chat-core.test.ts` pins it.
// ─────────────────────────────────────────────────────────────────────────────────────────────

import { scriptedLine } from "./chat.ts";
import { mayHaveSpentGrant } from "./entitlement.ts";
import type { ChatEntry, ChatHistoryResponse, DeleteLineResponse, HeldMessageResponse, PendingMealsResponse, ProfileResponse } from "./contract.ts";
import type { Lang } from "./types.ts";
import { attemptOf } from "./outbox.ts";
import { keepsALine } from "./results.ts";
import type { ConfirmMealResult, HandleTextResult, MealLogged, MealProposed, RefusedTurn, TargetGone } from "./results.ts";
import {
  fromHistory, keepsItsWords, landedLine, lastMealId, mealIdOf, oneLiveProposal, pendingIdOf, reconcilePage, unansweredFor, livePendings, retirablePendings,
  threadReducer, type ThreadEntry,
} from "./thread.ts";

/** The four calls the orchestration makes. The app's `Client` is one; a test's fake is another. */
export interface ChatClient {
  chatHistory(before?: number): Promise<ChatHistoryResponse>;
  sendMessage(text: string, focusMealId?: string, clientId?: string, capturedAt?: string): Promise<HandleTextResult | HeldMessageResponse>;
  confirmPending(pendingId: string): Promise<ConfirmMealResult>;
  cancelPending(pendingId: string): Promise<{ kind: "cancelled" | "expired" } | MealLogged>;
  /**
   * `GET /v1/meals/pending` (#530): the proposals the server still holds. The one way a proposal
   * comes back once its turn's answer was never seen — a page cannot carry one, because the card
   * exists only after a confirm.
   */
  pendings(): Promise<PendingMealsResponse>;
  /** `DELETE /v1/messages/:id` (#608). A 409 `target-gone` comes back as the typed result, like `sendMessage`'s. */
  deleteLine(id: string): Promise<DeleteLineResponse | TargetGone>;
}

/**
 * What a thrown value WAS, as the orchestration needs to know it. The client's error type stays the
 * client's: the app derives this from its `ApiError` and `refusalOf`, and a test hands it over as is.
 */
export interface Failure {
  /** The refusal's kind as the server named it, or the client's word for a request that never landed. */
  kind: string;
  scope?: string | undefined;
  /** The server read the turn and answered it on purpose (`ApiError.isRefusal`). */
  refusal: boolean;
}

/**
 * A count of overlapping round trips, reported as ZERO CROSSINGS only. `end` beyond the opens is
 * ignored rather than reporting a second close, and the active consumer is called after the count
 * and busy state are already correct, inside a guard: its failure is never the orchestration's.
 */
export function createInflightCount(
  reportBusy: (busy: boolean) => void,
  reportActive?: (active: boolean) => void,
): { begin(): void; end(): void; readonly count: number } {
  let count = 0;
  let active = false;
  const report = (next: boolean): void => {
    if (active === next) return;
    active = next;
    try { reportActive?.(next); } catch (e) { console.warn("[chat] inflight consumer failed:", e); }
  };
  return {
    get count() { return count; },
    begin() {
      count++;
      if (count !== 1) return;
      reportBusy(true);
      report(true);
    },
    end() {
      if (count === 0) return;
      count--;
      if (count > 0) return;
      reportBusy(false);
      report(false);
    },
  };
}

/** A typed turn handed to the outbox: its id is the one it was sent with, so a re-send is a replay (#708). */
export interface QueuedTurn {
  id: string;
  /** The account the turn was SAID under, read at the tap: a sign-out while it is out must not move it. */
  userId: string | null;
  text: string;
  capturedAt: string;
  focusMealId?: string;
  /** Kept already decided (not waiting on a connection): the outbox holds it and draws it failed, never re-sending it by itself. */
  held?: RefusedTurn;
}

export interface ChatCoreDeps {
  /** Read at each call rather than captured: a sign-in can replace the session under a mounted screen. */
  client: () => ChatClient;
  profile: () => ProfileResponse | null;
  refreshProfile: () => Promise<ProfileResponse | null>;
  /** The SERVER's calendar day, not the phone's — the rule the diary and the health mirror follow. */
  today: () => string;
  failureOf: (e: unknown) => Failure;
  /**
   * The newest page, kept for the next cold open; an older page's meals, indexed so a card there
   * opens instantly. Only history goes in: a LIVE result carries a `MealAnalysis` — a record minus
   * `id`, `user_id`, `ts` and `model` — and a cast across exactly that gap is what shipped
   * `verdicts: undefined` to a Release build and aborted the process on render.
   */
  cache: { putChat(entries: ChatEntry[]): void; putMeals(entries: ChatEntry[]): void };
  /** The last page the cache holds, or null: what the screen paints before it has asked anything. */
  seed: ChatEntry[] | null;
  /** How the next change of LINES should scroll. The scrolling is the renderer's; the reason is here. */
  onScroll?: (how: "instant" | "keep") => void;
  /** A live answer has arrived. */
  onAnswer?: () => void;
  /** Ids for live entries — and, for a turn, its client id. A test passes a counter. */
  uid?: () => string;
  /**
   * Keep a turn that got no answer, to send when there is a connection (#708). Absent, such a turn
   * is marked "not sent" as it always was. Throws when it cannot keep it, and the bubble then is.
   */
  enqueue?: (turn: QueuedTurn) => Promise<void>;
  /** Whether this account's outbox has turns waiting to go: a new turn then joins the end of it. */
  waiting?: () => boolean;
  /**
   * The composer-blocking count crossed zero, in either direction. An outbox client holds its text
   * drain while it is true and drains when it lifts (#4650): a turn queued behind this one must not
   * reach the server beside it. Called on the transitions only.
   */
  onInflight?: (active: boolean) => void;
  /** A turn that needs the user went unanswered: its words go back in the composer, the bubble stays beside the failure line. */
  restore?: (words: string, entryId: string) => void;
}

export interface ChatState {
  entries: ThreadEntry[];
  /** Cursor for the page before the oldest one on screen; null once the start is in hand. */
  before: number | null;
  /** "Is the content up": yes when the cache seeded it, otherwise once the first page lands. */
  loaded: boolean;
  /** The one fetch that failed with nothing on screen: say so, and let a tap retry. */
  failed: boolean;
  /** A send, a confirm or a cancel is out. */
  busy: boolean;
  loadingEarlier: boolean;
  /**
   * Proposals whose confirm or cancel is in flight. Keyed by ENTRY id, not pendingId: the entry is
   * what gets replaced when the round trip lands, and it is the only id available at the button.
   */
  settling: ReadonlySet<string>;
}

export interface ChatCore {
  readonly state: ChatState;
  subscribe(listener: () => void): () => void;
  /** Fetch the newest page and merge it in. Returns the stop, for a screen that blurs first. */
  refresh(): () => void;
  loadEarlier(): Promise<void>;
  /** One turn. `undefined` when there is nothing to send or a turn is already out. */
  send(text: string): Promise<void> | undefined;
  confirm(entryId: string, pendingId: string): Promise<void>;
  cancel(entryId: string, pendingId: string): Promise<void>;
  /** A bubble that was not sent goes; its words are the renderer's to put back in the composer. */
  retry(entryId: string): void;
  /** A live line in the app's own voice: the notification primer's. */
  say(text: string): void;
  /**
   * A queued turn the outbox has sent (#708). A proposal is offered like a live one — the server
   * keeps no card for it — and the thread is read back for its words and anything said after them.
   * `send` carries the words and id of a turn the core never saw — one that ran as a job (#1347):
   * the live bubble lands first, so the page's stored line can seat this result under it.
   */
  landed(result: HandleTextResult | HeldMessageResponse, send?: { id: string; text: string }): Promise<void>;
  /**
   * Delete one of the user's own stored lines (#608). Resolves to the date whose meal went with
   * it — the caller refreshes that day — or null when only a line went, or nothing did.
   */
  deleteLine(entryId: string): Promise<string | null>;
}

const randomId = () => `${Date.now()}-${Math.round(Math.random() * 1e6)}`;

export function createChatCore(deps: ChatCoreDeps): ChatCore {
  const uid = deps.uid ?? randomId;
  // READ PER CALL, never captured: `deps.profile()` is null on a cold open and a sign-in can
  // replace the account under a mounted screen — the same reason `client` is a thunk. The two
  // lines this core writes itself ("Dropped it.") are the only words here that are not the
  // server's, and they are the only thing this is for.
  // OPTIONAL ALL THE WAY DOWN, like `mayHaveSpentSample`: a cached profile written by an older
  // binary can be missing the block the types say is required, and a thread that throws while
  // wording "Dropped it." would abort the screen over one line of copy.
  const lang = (): Lang => deps.profile()?.profile?.lang ?? "en";
  let state: ChatState = {
    entries: fromHistory(deps.seed ?? []),
    before: null,
    loaded: deps.seed !== null,
    failed: false,
    busy: false,
    loadingEarlier: false,
    settling: new Set(),
  };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<ChatState>): void => {
    // Nothing differs, nothing to tell. The renderer's `useSyncExternalStore` compares snapshots by
    // identity, so a fresh object holding the same values would be a whole-screen render for nothing
    // on every page that changed nothing, and on every `begin()` while already busy.
    if ((Object.keys(patch) as (keyof ChatState)[]).every((k) => Object.is(patch[k], state[k]))) return;
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const edit = (fn: (entries: ThreadEntry[]) => ThreadEntry[]): void => set({ entries: fn(state.entries) });

  // The local bubbles whose turn has not come back yet — kept across a refresh, not on the server yet.
  const inflightIds = new Set<string>();
  // Proposals a confirm, cancel or retirement has already settled (#1116): a `/v1/meals/pending`
  // read that started before the settle must not bring the offer back over its own answer.
  const settledPendings = new Set<string>();
  // Timed-out turns whose words already went back once (#1462): a page merge drops the synthesized
  // line and `restorePendings` draws it again, and only the FIRST of those may refill the box —
  // a second prepend duplicates the words over what the user has since typed.
  const restoredExpired = new Set<string>();
  // Expired lines a resend retired: the stored line stays `lastTyped`, so without this the next
  // page re-draws "send it again" under words already sent.
  const retiredExpired = new Set<string>();
  // What makes "half that" work: the most recent meal in the thread, so a correction has something
  // to correct without the user having to say which meal they mean.
  let focusMealId: string | null = lastMealId(deps.seed ?? [], deps.today()) ?? null;
  // True once the user has paged back: a refresh then keeps their cursor instead of resetting it —
  // unless the newest page no longer touches what is on screen (a page or more arrived elsewhere),
  // in which case the thread starts over from the newest page rather than splice across a gap.
  let pagedBack = false;
  // Two async owners (a send, a confirm) share the composer's busy state, so it is a count.
  const inflightCount = createInflightCount((busy) => set({ busy }), deps.onInflight);
  const begin = inflightCount.begin;
  const end = inflightCount.end;
  /** Offers held messages made, by id: an answer that amends one comes back without its mark. */
  const heldOfferIds = new Set<string>();
  const marked = <R extends { kind: string }>(r: R): R =>
    r.kind === "proposed" && heldOfferIds.has((r as unknown as MealProposed).pendingId) ? { ...r, held: true as const } : r;
  const settling = (id: string, on: boolean) => {
    const next = new Set(state.settling);
    if (on) next.add(id); else next.delete(id);
    set({ settling: next });
  };

  /**
   * What a timed-out typed line hands back to the composer: its own text (#1462). Null where the
   * `expired` wording stays the truth — a photo's caption is not the photo, and a renderer that
   * took no `restore` dep cannot take the words either.
   */
  const timedOutWords = (e: ThreadEntry): string | null =>
    deps.restore !== undefined && e.role === "user" && e.photo !== true && typeof e.text === "string" && e.text !== ""
      ? e.text : null;

  /**
   * The turn behind an expired proposal gets its words back in the composer, under the line that
   * is about to say so, so the resend's `retry` retires that line. True marks the entry `back`;
   * false keeps "describe it again", which stays honest for a photo line and for a proposal
   * restored at the tail — its typed line is on no page this list holds.
   */
  const wordsBack = (pendingId: string, entryId: string): boolean => {
    const line = state.entries.find((e): e is Extract<ThreadEntry, { role: "user" }> =>
      e.role === "user" && e.stored === true && e.pendingId === pendingId);
    const words = line === undefined ? null : timedOutWords(line);
    if (words === null) return false;
    deps.restore?.(words, entryId);
    return true;
  };

  /** Fetch the newest page and merge it in. Awaited by a turn, so the composer stays busy until it lands. */
  const fetchPage = async (isLive: () => boolean): Promise<void> => {
    // A load whose screen already blurred costs nothing: checked BEFORE the request, so a queue of
    // dead focus loads cannot hold up the live one behind it.
    if (!isLive()) return;
    try {
      const page = await deps.client().chatHistory();
      if (!isLive()) return;
      deps.cache.putChat(page.entries);
      const onScreen = new Set(state.entries.map((e) => e.id));
      const contiguous = page.entries.some((e) => onScreen.has(e.id));
      if (pagedBack && !contiguous) pagedBack = false;
      // The rules are in `reconcilePage` (shared, tested), computed against the list as it is NOW.
      // Only a change in the LINES arms a scroll; a record that changed with no new line repaints
      // where it is; nothing changed leaves the list alone.
      const { next, linesChanged, changed, superseded } = reconcilePage(
        page.entries, state.entries, inflightIds, pagedBack,
      );
      for (const id of superseded) inflightIds.delete(id);
      if (changed && linesChanged) deps.onScroll?.("instant");
      set({
        ...(changed ? { entries: next } : {}),
        ...(pagedBack ? {} : { before: page.before }),
        loaded: true,
        failed: false,
      });
      // The page is the server's truth: the newest card is the meal in focus, every time — a meal
      // photographed on the way here must be the one "half that" corrects, not yesterday's. Three
      // states, so no `??`: an id (today's card), null (a card that is not today's — clear the
      // focus), undefined (no card on this page — say nothing).
      const focus = lastMealId(page.entries, deps.today());
      if (focus !== undefined) focusMealId = focus;
      // A page cannot carry a proposal — no card exists for one until it is confirmed — so the
      // proposals the server still holds are read back alongside it (#530, #1116).
      await restorePendings(isLive);
    } catch {
      if (isLive()) set({ failed: true }); // the seeded list stands; a tap or the next focus retries
    }
  };

  /**
   * The proposals the server still holds that this list does not, restored the way a live turn's
   * own arrives (#360): under its own line when the page carried it — the stored line keeps the
   * turn's `pendingId` — and at the end when it did not, as the web draws its held one. Without
   * this a proposal answered while the app was away (backgrounded, reloaded, relaunched) left the
   * user's words with nothing under them, and the screen acted as though the turn had never come
   * back.
   *
   * `oneLiveProposal` retires every older offer to the words the "No" button writes, and those are
   * cancelled for real — the same rule `send` and `landed` keep: the server never expires a
   * proposal early, so the retiree this side drew would stay confirmable on another.
   */
  const restorePendings = async (isLive: () => boolean): Promise<void> => {
    let proposals: MealProposed[];
    try {
      ({ proposals } = await deps.client().pendings());
    } catch {
      return; // a failed read is no card — the same fallback the web's `.catch(() => null)` takes
    }
    if (!isLive()) return;
    for (const p of proposals) if (p.held === true) heldOfferIds.add(p.pendingId);
    const held = new Set(proposals.map((p) => p.pendingId));
    const retired: string[] = [];
    edit((prev) => {
      let next = prev;
      for (const proposal of proposals) {
        // Held on screen already (a live turn's own or an earlier restore), settled while this read
        // was out — a confirm or a cancel landed first — or already confirmed, which a card or a
        // live `logged`/`updated` result says: the meal takes the proposal's id (`mealIdOf`).
        if (settledPendings.has(proposal.pendingId)
          || next.some((e) => pendingIdOf(e) === proposal.pendingId
            || mealIdOf(e) === proposal.pendingId)) continue;
        const entry: ThreadEntry = { id: uid(), role: "assistant", result: proposal };
        const at = next.findIndex((e) => e.role === "user" && e.pendingId === proposal.pendingId);
        if (at < 0) { next = [...next, entry]; continue; }
        // The offer IS the answer a failed send missed, so its notice goes with its arrival.
        const line = next[at]!;
        const notice = line.role === "user" ? `unanswered:${line.clientId}` : "";
        next = [...next.slice(0, at + 1), entry, ...next.slice(at + 1).filter((e) => e.id !== notice)];
      }
      if (next !== prev) {
        const collapsed = oneLiveProposal(next, lang());
        const kept = new Set(livePendings(collapsed));
        for (const id of livePendings(next)) if (!kept.has(id)) retired.push(id);
        next = collapsed;
      }
      // A stored typed line whose proposal the server no longer holds, with no card and nothing
      // answering it, expired unanswered: it gets the expired line, not a bare bubble (#1144).
      // Not while a turn is out: its line can land before its proposal does. And not when a LATER
      // stored typed line carries a pendingId of its own — that proposal retired this one, so it
      // was superseded, not timed out (#282).
      if (inflightCount.count > 0) return next;
      const lastTyped = next.reduce((last, x, j) => x.role === "user" && x.stored && x.pendingId ? j : last, -1);
      const expired = next.flatMap((e, i): ThreadEntry[] => {
        const id = e.role === "user" && e.stored ? e.pendingId : null;
        if (!id || held.has(id) || settledPendings.has(id)) return [e];
        const after = next[i + 1]?.role;
        if (after === "assistant" || after === "error") return [e];
        if (next.some((x) => pendingIdOf(x) === id || mealIdOf(x) === id)) return [e];
        if (i < lastTyped) return [e];
        // The words go back in the box FIRST, then the line says so (#1462) — under the line's own
        // id, so the resend's `retry` retires it. `back` rides on the entry: "send it again" is
        // only true where the restore ran.
        const entryId = `expired:${e.id}`;
        if (retiredExpired.has(entryId)) return [e];
        const words = timedOutWords(e);
        if (words !== null && !restoredExpired.has(entryId)) {
          restoredExpired.add(entryId);
          deps.restore?.(words, entryId);
        }
        return [e, { id: entryId, role: "assistant", result: { kind: "expired" }, ...(words !== null ? { back: true } : {}) }];
      });
      return expired.length === next.length ? next : expired;
    });
    for (const id of retired) {
      settledPendings.add(id);
      void deps.client().cancelPending(id).catch(() => {});
    }
  };

  // Loads run one after another, never dropped: a turn that awaits its page must get a page fetched
  // AFTER its write landed, even if a focus refresh was already in flight when it asked.
  let chain: Promise<void> = Promise.resolve();
  const load = (isLive: () => boolean): Promise<void> => {
    // A rejected link must not wedge the chain: every link starts from a settled promise.
    const next = chain.catch(() => {}).then(() => fetchPage(isLive));
    chain = next;
    return next;
  };

  const refresh = (): (() => void) => {
    let live = true;
    void load(() => live);
    return () => { live = false; };
  };

  const loadEarlier = async (): Promise<void> => {
    const cursor = state.before;
    if (cursor === null || state.loadingEarlier) return;
    set({ loadingEarlier: true });
    try {
      const older = await deps.client().chatHistory(cursor);
      // Indexed so a card here opens instantly; not made the seed page, which stays the newest.
      deps.cache.putMeals(older.entries);
      pagedBack = true;
      deps.onScroll?.("keep");
      set({ entries: threadReducer(state.entries, { kind: "earlier", page: older.entries }), before: older.before });
    } catch {
      // The button stays; the next tap retries.
    } finally {
      set({ loadingEarlier: false });
    }
  };

  const push = (e: ThreadEntry) => edit((prev) => threadReducer(prev, { kind: "push", entry: e }));

  /**
   * Swap one entry for another, in place.
   *
   * A CONFIRMED PROPOSAL IS SPENT, AND HAS TO STOP LOOKING LIKE AN OFFER. Confirming used to append
   * the `logged` result and leave the proposal above it untouched, so the thread ended with two
   * identical cards and a live "Log it" on a `pendingId` the server had already consumed. Tapping it
   * again — which is what a person does when a slow reply makes the first tap look ignored —
   * answered 410 and drew "a proposed meal is only held for a while" over a meal that had logged
   * perfectly well. Replacing rather than disabling because the result carries the same card.
   */
  const replace = (id: string, e: ThreadEntry) => edit((prev) => threadReducer(prev, { kind: "replace", id, entry: e }));

  /**
   * Turn anything thrown into a bubble the user can read.
   *
   * Shared by all three call sites deliberately. `send` had this and the confirm/cancel handlers did
   * not, so a failed confirmation was an unhandled promise rejection: the proposal stayed on screen,
   * unchanged, with its buttons still live, and NOTHING said the meal had not been logged. Silence is
   * the one response a screen like this must never give.
   *
   * `answers` is the bubble this notice belongs to, given only for a refusal whose words are kept:
   * the notice then lives as long as they do rather than going with the next page. An ask carrying a
   * buy button is not a moment — after the purchase it IS the confirmation.
   */
  const pushFailure = (e: unknown, answers?: string) => {
    const { kind, scope } = deps.failureOf(e);
    push({
      id: uid(), role: "error", kind,
      ...(scope !== undefined ? { scope } : {}),
      ...(answers !== undefined ? { for: answers } : {}),
    });
  };

  const send = (text: string): Promise<void> | undefined => {
    const body = text.trim();
    // calodex_app#4630: a turn already in flight used to refuse the words silently — the prod
    // drop behind "no assistant reply". A client keeping an outbox now queues them behind the
    // running turn instead (the focus below is captured as it stands NOW, which is what the
    // words meant); one without keeps the refusal, which is the composer's to keep the text on.
    if (!body || (inflightCount.count > 0 && !deps.enqueue)) return undefined;
    const inFlight = inflightCount.count > 0;
    const asked = uid();
    // Taken at the tap, with the focus: a turn that ends up queued is sent later as it was said.
    const capturedAt = new Date().toISOString();
    // The offer still standing IS the meal under discussion (#1117): a pending's id is the id its
    // meal is confirmed under, so the engine resolves it against the live proposal and amends it.
    // Newest card wins — `oneLiveProposal` has already retired every older one.
    const live = livePendings(state.entries);
    const focus = live.length > 0 ? live[live.length - 1]! : (focusMealId ?? undefined);
    const said = deps.profile()?.profile?.user_id ?? null;
    inflightIds.add(asked);
    push({ id: asked, role: "user", text: body });
    begin();
    /**
     * Hand the turn to the outbox under the id it was (or would have been) sent with. The live bubble
     * stays until the outbox has it — the outbox's row for the same id is not drawn while it is on
     * screen (`queuedEntries`) — then goes, so the row takes over the same key with no gap. True when kept.
     */
    const keep = async (held?: RefusedTurn): Promise<boolean> => {
      if (!deps.enqueue) return false;
      try {
        await deps.enqueue({ id: asked, userId: said, text: body, capturedAt, ...(focus !== undefined ? { focusMealId: focus } : {}), ...(held ? { held } : {}) });
      } catch {
        return false;
      }
      inflightIds.delete(asked);
      edit((prev) => threadReducer(prev, { kind: "remove", id: asked }));
      return true;
    };
    return (async () => {
      try {
        // KEPT TURNS GO FIRST (#708): with this account's queue still waiting, a new turn joins its end
        // rather than reaching the server ahead of turns said before it. A turn in flight is the
        // same ordering need (#4630): the words join the queue and drain when it settles, and only
        // a client with no outbox at all sends them alongside — answered, never dropped.
        if ((inFlight || deps.waiting?.()) && await keep()) return;
        const result = marked(await deps.client().sendMessage(body, focus, asked, capturedAt));
        // A page fetched while this was in flight may already have superseded the bubble — and the
        // server writes the reply in the same batch as the words, so that page carries the reply
        // too. Pushing it again would show the answer twice. A PROPOSAL is the exception: the server
        // has no card for it until it is confirmed, so its bubble with the buttons exists only here.
        const stillLive = inflightIds.has(asked);
        // The turn is on the server now; the page fetched below carries this bubble under its own id.
        inflightIds.delete(asked);
        // Held without access: her bubble stands as it is, and the page's stored line takes its place.
        if (result.kind === "held") { await load(() => true); return; }
        // Today's meal, or nothing: a re-date to yesterday must not leave yesterday in focus.
        if ("mealId" in result) focusMealId = result.date === deps.today() ? result.mealId : null;
        if (stillLive || result.kind === "proposed") {
          // AND AT MOST ONE LIVE ESTIMATE (#360). The rule and its reasoning are `oneLiveProposal`;
          // a proposed turn fetches no page, so live offers enter the list here and in
          // `restorePendings` — which can have restored THIS result while the turn was out. Its own
          // id is never stale: cancelling it would leave the card below offering a pending the
          // server just dropped, beside a "Dropped it." line for that very offer.
          //
          // A new estimate cancels every older one for real; a question leaves them alone.
          if (result.kind === "proposed" && result.held !== true) {
            for (const stale of retirablePendings(state.entries)) {
              if (stale === result.pendingId) continue;
              settledPendings.add(stale);
              void deps.client().cancelPending(stale).catch(() => {});
            }
          }
          const entry: ThreadEntry = { id: uid(), role: "assistant", result };
          edit((prev) => oneLiveProposal([
            // The restored copy of this same offer is removed, not retired — one card.
            ...(result.kind === "proposed" ? prev.filter((e) => pendingIdOf(e) !== result.pendingId) : prev),
            entry,
          ], lang()));
          deps.onAnswer?.();
          // The server wrote Calodex's line after the card ("Updated — …"); only a page shows it.
          // Awaited, so the composer stays busy until it lands and nothing typed meanwhile is dropped.
          if (result.kind === "updated") await load(() => true);
        }
        // THE TURN THAT SPENT A GRANT'S LAST ANALYSIS turns the composer into the ask (`blockedAsk`),
        // and nothing else re-reads the profile when a turn succeeds. Not awaited.
        if (mayHaveSpentGrant(deps.profile())) void deps.refreshProfile();
      } catch (e) {
        // A racing page may have superseded the bubble before the request failed in transport: the
        // words are on screen from the page, and so is the reply if the turn had one (written in the
        // same batch). Nothing to mark and no network to blame; the one thing worth saying is a
        // proposal whose card never came.
        // Decided on the synchronous signal: a page drains `inflightIds` the moment it reconciles,
        // and the success path's own delete is unreachable from here — so a missing id means exactly
        // "a page superseded this bubble".
        if (!inflightIds.has(asked)) {
          // Only a landed PROPOSAL earns a notice; a question or an answered turn has nothing to
          // say, and no profile round trip to pay while the composer waits on `end()`.
          if (unansweredFor(state.entries, asked) !== null) {
            edit((prev) => threadReducer(prev, { kind: "unanswered", clientId: asked }));
            deps.restore?.(body, asked);
          }
        } else {
          const failure = deps.failureOf(e);
          // NOTHING ANSWERED IT, so it goes to the outbox under the id it was just sent with (#708):
          // if it did reach the server, the re-send is answered from that turn rather than run again.
          // Not kept: the bubble is back, marked below, and its words are one tap from the box.
          if (attemptOf({ kind: failure.kind }) === "retry" && await keep()) return;
          if (failure.kind === "analysis-failed" || failure.kind === "provider-down") {
            push({ id: uid(), role: "error", kind: failure.kind });
            // Her words survive a restart: held in the outbox, drawn failed with Resend/Delete (`keptState`).
            if (await keep({ kind: failure.kind })) return;
          } else {
            pushFailure(e, keepsItsWords(failure.kind) ? asked : undefined);
            // The server has just refused an unpaid account; the profile the composer reads may not know yet.
            if (failure.kind === "subscription-required") void deps.refreshProfile();
          }
          if (failure.refusal && failure.kind !== "analysis-failed" && failure.kind !== "provider-down") {
            // A refusal IS the answer: the turn was sent, read, and refused on purpose, and the
            // server kept no line for it. The bubble stays plain beside the notice and goes with the
            // next page — never "not sent", which would offer a retry of a turn that was answered.
            // `analysis-failed` is the exception: an upstream that fell over, nothing kept, and the
            // notice promises a retry — so it takes the "not sent" path below. `provider-down` rides
            // beside it: the provider's refusal WAS an upstream failure, and its words promise the
            // same try-again-in-a-bit.
            //
            // EXCEPT THE ONE REFUSAL THE USER CAN ANSWER (#261). The ask under these words carries a
            // button that takes their money, and the page that lands seconds later drops every live
            // bubble — so the meal somebody typed disappeared at the moment they paid to log it.
            // `keepsItsWords` names that one; the id stays in the set, which is what carries the
            // bubble through `mergeThread`, and `refused` makes it tappable without claiming it was
            // never sent.
            if (keepsItsWords(failure.kind)) {
              edit((prev) => threadReducer(prev, { kind: "mark", id: asked, as: "refused" }));
              deps.restore?.(body, asked);
            } else {
              // The refused words come back in the box; the plain bubble goes with the next page.
              inflightIds.delete(asked);
              deps.restore?.(body, asked);
            }
          } else {
            // The bubble stays, marked not sent, and stays across refreshes (its id remains in
            // `inflightIds`): the words live in exactly one place until the user taps it to retry.
            // Nothing is assumed about what the server did — a dead socket may have run the whole
            // turn, and `POST /v1/messages` has no idempotency key — so the retry is deliberate.
            edit((prev) => threadReducer(prev, { kind: "mark", id: asked, as: "failed" }));
            deps.restore?.(body, asked);
          }
        }
      } finally {
        end();
      }
    })();
  };

  const confirm = async (entryId: string, pendingId: string): Promise<void> => {
    // Marked in flight the moment it is tapped, before the await, so a second tap during a slow round
    // trip finds the buttons already inert rather than sending a second confirm.
    settling(entryId, true);
    // The composer waits too: a confirm fetches the page that carries Calodex's verdict, and a message
    // typed during that fetch would be dropped by the merge.
    begin();
    try {
      const res = await deps.client().confirmPending(pendingId);
      // Resolved is settled — `logged` consumed the offer and `expired` says it was already gone;
      // a refusal throws instead, leaving it live and restorable.
      settledPendings.add(pendingId);
      if ("mealId" in res) focusMealId = res.date === deps.today() ? res.mealId : null;
      // `expired` answers a tap that raced the sweep: the turn's words go back in the box first,
      // then the line says they did (#1462).
      const back = res.kind === "expired" && wordsBack(pendingId, entryId);
      replace(entryId, { id: entryId, role: "assistant", result: res, ...(back ? { back: true } : {}) });
      // A first typed meal comes with Calodex's verdict, written server-side; fetch it.
      if (res.kind === "logged") await load(() => true);
    } catch (e) {
      // Left as a live proposal on purpose. The meal was NOT logged, and the one thing this screen
      // must never do is fail quietly — the error bubble says what happened and the buttons stay
      // usable, so the answer is a retry rather than retyping it.
      pushFailure(e);
    } finally {
      end();
      settling(entryId, false);
    }
  };

  const cancel = async (entryId: string, pendingId: string): Promise<void> => {
    settling(entryId, true);
    // The composer waits, as on a confirm: "Dropped it." is a line, and a message sent meanwhile would
    // race it for the thread and could land its answer under the wrong turn.
    begin();
    try {
      const res = await deps.client().cancelPending(pendingId);
      settledPendings.add(pendingId); // settled whichever it answered — the offer is spent either way
      if (res.kind === "logged") {
        // Already confirmed, and that response was lost: the meal is logged and stays so.
        focusMealId = res.date === deps.today() ? res.mealId : null;
        replace(entryId, { id: entryId, role: "assistant", result: res });
        await load(() => true);
      } else {
        // An expired proposal was never cancelled and the server wrote nothing for it; the bubble
        // says so, rather than a "Dropped it." the thread will not carry — with the turn's words
        // back in the box first, the same as the stored page's (#1462).
        replace(entryId, res.kind === "expired"
          ? { id: entryId, role: "assistant", result: { kind: "expired" }, ...(wordsBack(pendingId, entryId) ? { back: true } : {}) }
          : { id: entryId, role: "assistant", result: { kind: "answered", text: scriptedLine("dropped", lang(), {}) } });
      }
    } catch (e) {
      pushFailure(e);
    } finally {
      end();
      settling(entryId, false);
    }
  };

  const deleteLine = async (entryId: string): Promise<string | null> => {
    // Marked in flight before the await, like a confirm: a second long-press meets inert actions.
    settling(entryId, true);
    // The composer waits: a message sent while the delete is out could land under a line that is
    // about to go.
    begin();
    try {
      const res = await deps.client().deleteLine(entryId);
      // Gone on the server either way — deleted now, or already deleted elsewhere — so gone here.
      const mealId = res.kind === "deleted" ? res.mealId : null;
      edit((prev) => threadReducer(prev, { kind: "line-removed", id: entryId, mealId }));
      if (focusMealId !== null && focusMealId === mealId) focusMealId = null;
      return res.kind === "deleted" ? res.date : null;
    } catch (e) {
      pushFailure(e);
      return null;
    } finally {
      end();
      settling(entryId, false);
    }
  };

  const retry = (entryId: string): void => {
    inflightIds.delete(entryId);
    // A resend retires the timed-out line it came from for good: the stored line it sits under is
    // `lastTyped` still, and would otherwise draw it again on every page that lands (#1462).
    retiredExpired.add(entryId);
    edit((prev) => threadReducer(prev, { kind: "remove", id: entryId }));
  };

  const say = (text: string): void => push({ id: uid(), role: "assistant", result: { kind: "answered", text } });

  const landed = async (result: HandleTextResult | HeldMessageResponse, send?: { id: string; text: string }): Promise<void> => {
    // Held without access: the server keeps the line, and the page replaces these words by their id.
    // Until it does they stay on screen, like any landed send's.
    if (result.kind === "held") {
      if (send !== undefined) {
        inflightIds.add(send.id);
        push({ id: send.id, role: "user", text: send.text });
      }
      await load(() => true);
      return;
    }
    // A result whose SEND the core never saw — it ran as a job and only the outcome came back
    // (#1347): the user's own words ride in with it, the bubble `send` itself would have drawn.
    // The stored page supersedes it by clientId, and sitting right before this turn's entry is
    // what seats the reconcile's keep of the answer and its chips.
    // In flight until a page carries that line (#3076): a page fetched before the server wrote it
    // (a focus refresh still out, a reload that raced the write) would otherwise drop the words
    // and leave a proposal drawn alone. Only where the server keeps a line (`keepsALine`); its
    // write is best-effort, so a full thread or a failed append leaves these words on screen until
    // the next launch, shown once.
    if (send !== undefined) {
      if (keepsALine(result)) inflightIds.add(send.id);
      push({ id: send.id, role: "user", text: send.text });
    }
    result = marked(result);
    if ("mealId" in result) focusMealId = result.date === deps.today() ? result.mealId : null;
    if (result.kind === "proposed") {
      // The same rule as a live proposal (#360): one live estimate, and the older ones cancelled for
      // real. A kept turn cannot land after a newer live one — a turn said while kept ones wait joins
      // their end (`waiting`) — so the newest to land is the newest asked for, a Send again included.
      // The result's OWN id is skipped the way `send`'s is: a refresh may have restored it already.
      for (const stale of result.held === true ? [] : retirablePendings(state.entries)) {
        if (stale === result.pendingId) continue;
        settledPendings.add(stale);
        void deps.client().cancelPending(stale).catch(() => {});
      }
      edit((prev) => oneLiveProposal([
        ...prev.filter((e) => pendingIdOf(e) !== result.pendingId),
        { id: uid(), role: "assistant", result },
      ], lang()));
    } else if (result.kind === "target-gone") {
      // The server keeps no line for it, so no page would say it — and a page would drop a live
      // notice: the notice a live turn gets, and no reload behind it.
      push({ id: uid(), role: "assistant", result });
      deps.onAnswer?.();
      return;
    }
    // The chips a live answer carries are not stored (#1229) — the entry is what `reconcilePage`
    // keeps them from when the page's line for this turn lands. `send` pushes the same row.
    if (result.kind === "answered") push({ id: uid(), role: "assistant", result });
    deps.onAnswer?.();
    // Charged like a live send: a grant's last analysis turns the composer into the ask.
    if (mayHaveSpentGrant(deps.profile())) void deps.refreshProfile();
    await load(() => true);
  };

  return {
    get state() { return state; },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    refresh, loadEarlier, send, confirm, cancel, retry, say, deleteLine, landed,
  };
}
