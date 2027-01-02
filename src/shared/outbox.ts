// The turns a client could not get to the server, kept until it can (#708).
//
// A photo of a meal already eaten cannot be taken again, and the words typed about it are gone once
// the app is killed. So a billed turn whose request fails before an answer comes back is kept —
// its photos on disk, its words beside them — and sent again when there is a connection, in the
// order it was captured, under the SAME client id. The server answers a re-sent id from the first
// attempt (`engine/turns.ts`), which is what makes sending again safe when the first attempt did
// get there and only its answer was lost.
//
// SHAPED LIKE `chat-core.ts`: what it talks to is an argument. The phone keeps entries in a file and
// photos as file URIs; the browser keeps both in IndexedDB. The order, the holds and what counts as
// "try again later" are decided here once, where `bun test` reaches them.

import { OUTCOME_UNKNOWN, SERVER_LLM_TIMEOUT_MS, TEXT_MODEL_CALLS, clientModelTimeoutMs, type MealUpdateKind } from "./contract.ts";
import type { PhotoQueueState } from "./photo-queue.ts";
import { UNANSWERED, type RefusedTurn } from "./results.ts";

export interface Queued<Photo> {
  /** The turn's client id: the server's idempotency key, and this entry's id. */
  id: string;
  /** The account it was captured under. It is never sent under another. */
  userId: string;
  kind: "photo" | "text";
  /** A photo's note, or the message. */
  text: string | null;
  /** The angles of one meal — a file URI on the phone, a Blob in the browser. Empty for text. */
  photos: Photo[];
  /** The JPEG quality `photos` were encoded at (ieat-app#3421): sent on the form so the meal records WHAT WAS APPLIED to the kept bytes, not what the admin asks for whenever the send lands. */
  compress?: number | undefined;
  /** The longest edge, in px, `photos` were resized to (ieat-app#3421); reported like `compress`. */
  maxEdge?: number | undefined;
  /** When the photo was taken or the words typed: the meal is dated by it, not by the send. */
  capturedAt: string;
  /** The meal a queued correction was about, as it was when typed. */
  focusMealId?: string;
  /** Typed in that meal's own correction box. */
  focusMealNote?: true;
  /** The failed held line this turn stands in for: the thread does not draw it while this is kept. */
  replacesLineId?: string;
  /** The thread line a typed turn replies to; a resend must carry it. */
  replyToLineId?: string;
  /** A photo to read as a plate and never as a label (`label=0`): "Analyse it as a meal photo" (ieat-app#2087). */
  plate?: boolean;
  /** A photo queued from the Label camera mode: the server reads the nutrition facts, not the plate (ieat-app#2087). */
  label?: boolean;
  /**
   * The server answered, and not with a result: a refusal, a failed analysis, a turn it could not
   * finish. Worded against this entry the way a live refusal is, kept until the person sends it
   * again or discards it — never retried on its own, because the same id is answered the same way.
   * It steps aside: the drain skips it and the entries behind it go on (#2686).
   */
  held?: RefusedTurn;
  /** When this attempt stopped, for placement among server writes. Older saved holds lack it. */
  heldAt?: string;
  /** The hold is for an attempt nothing answered: a resend keeps the id, so a turn that did land is not run twice. */
  open?: true;
}

/** An offline queue can drain much later than capture. Keep the original capture time for sends. */
export const queuedTurnAt = (entry: Pick<Queued<unknown>, "heldAt" | "capturedAt">): number =>
  Date.parse(entry.heldAt ?? entry.capturedAt);

/** A queued turn's attempt: try later (nothing answered it), or hold it (something did). */
export type Attempt = "retry" | "hold";

/**
 * `offline` and `UNANSWERED` are the transport's words for a request that got no answer — the
 * second may have run on the server, and is exactly what a re-send under the same id is for.
 * Anything else was answered.
 */
export const attemptOf = (failure: RefusedTurn): Attempt =>
  failure.kind === "offline" || failure.kind === UNANSWERED ? "retry" : "hold";

/**
 * A send's bound when the port names none: the LONGEST a model-bound request may legitimately
 * take — the default per-call budget spent by the route that spends the most of them.
 */
const SEND_DEADLINE_MS = clientModelTimeoutMs(SERVER_LLM_TIMEOUT_MS, TEXT_MODEL_CALLS);

/** What the drain's deadline rejects with: the send's own words are `OUTCOME_UNKNOWN`, not a thrown transport error. */
const SEND_DEADLINE = Symbol("send-deadline");

/**
 * Whether a turn said now joins the END of `userId`'s queue rather than going out live: whenever
 * anything of the account's is WAITING (not held) in it. Sent live, it would reach the server first,
 * and the waiting turn's estimate would later replace the one just asked for. With only held turns
 * there, nothing goes on its own before a decision, so a new turn goes now.
 */
export const joinsQueue = (entries: readonly Queued<unknown>[], userId: string): boolean =>
  entries.some((e) => e.userId === userId && e.held === undefined);

/** The photo-queue row the outbox's typed-turn ordering needs, and nothing else of either client's job type. */
export interface OutboxOrderJob {
  capturedAt: string;
  state: PhotoQueueState;
  update: { kind: MealUpdateKind } | null;
  /** The server never received this one (`/jobs` does not know it): not a live turn anywhere, so it holds nothing. */
  absent?: boolean;
}

/**
 * The dynamic ordering between a client's two ways of writing a typed turn (#4650). A chat send can
 * be the composer's own round trip, a note job on the meal-update queue, or an outbox drain; a drain
 * that goes beside either live shape reaches the server first and the writes land in reverse. One
 * instance takes both live inputs, and its ONE predicate is the outbox port's whole `waits`.
 */
export interface OutboxOrder {
  /** Whether this queued turn must not go yet. Photos never wait for typed turns. */
  waits(entry: Pick<Queued<unknown>, "kind" | "capturedAt">): boolean;
  /** The composer's own round trip started or settled. */
  setComposerInFlight(active: boolean): void;
  /** Whether that round trip is out — while it is every typed drain holds, so asking the server about jobs would change nothing. */
  composerInFlight(): boolean;
  /** The queue's current rows, after every change to one. */
  setJobs(jobs: readonly OutboxOrderJob[]): void;
  /** Called when an input changed, in either direction: the owner asks the outbox to drain again. */
  subscribe(listener: () => void): () => void;
}

export function createOutboxOrder(): OutboxOrder {
  let composerInFlight = false;
  let oldestNoteAt: number | null = null;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) {
      try { listener(); } catch (e) { console.warn("[outbox] order listener failed:", e); }
    }
  };

  return {
    waits(entry) {
      if (entry.kind !== "text") return false;
      // A note job is itself the user's earlier typed turn. Text said after it waits; text already
      // queued before it remains the older write and goes first. The compare is on the INSTANT:
      // ISO text does not compare in order once formats mix (`…00Z` against `…00.500Z`), and a tie
      // holds because it cannot prove the text is the older turn. One of the sides can be the
      // server's clock (a restored job's `createdAt`), so a skewed client clock can order the
      // hold wrong by the skew — the conservative direction, never a dropped turn.
      return composerInFlight || (oldestNoteAt !== null && Date.parse(entry.capturedAt) >= oldestNoteAt);
    },
    setComposerInFlight(active) {
      if (composerInFlight === active) return;
      composerInFlight = active;
      changed();
    },
    composerInFlight() {
      return composerInFlight;
    },
    setJobs(jobs) {
      const notes = jobs
        .filter((j) => j.update?.kind === "note" && !j.absent && (j.state === "reading" || j.state === "waiting"))
        .map((j) => Date.parse(j.capturedAt))
        .filter((at) => !Number.isNaN(at))
        .sort((a, b) => a - b);
      const nextOldest = notes[0] ?? null;
      if (nextOldest === oldestNoteAt) return;
      oldestNoteAt = nextOldest;
      changed();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export type OutboxEvent<Photo> =
  | { kind: "sent"; entry: Queued<Photo>; result: { kind: string } }
  | { kind: "held"; entry: Queued<Photo> };

export interface OutboxPorts<Photo> {
  load(): Promise<Queued<Photo>[]>;
  /** Throws when it could not: nothing is believed that was not saved. */
  save(entries: Queued<Photo>[]): Promise<void>;
  /**
   * One attempt. Resolves with the server's result; throws whatever else happened, refusals
   * included. `signal` is the drain's deadline (#327): a port that can abort its request with it
   * frees the connection instead of leaving it hung; one that cannot is still bounded — the drain
   * stops waiting at the deadline whether or not the attempt underneath ever settles.
   */
  send(entry: Queued<Photo>, signal?: AbortSignal): Promise<{ kind: string }>;
  /** An entry that must not go yet: the drain passes over it, and the turns behind it go on. */
  waits?(entry: Queued<Photo>): boolean;
  /**
   * How long ONE send may go unanswered before the drain calls it unknown, in ms — per entry,
   * because a photo turn and a text turn spend different model budgets. Absent, the bound is the
   * widest the server can legitimately take: the default per-call budget spent by the longest
   * route (`clientModelTimeoutMs`). Sourced from `Limits.modelCallTimeoutMs` where a profile has
   * landed, because that is the budget the running server actually has.
   */
  sendDeadlineMs?(entry: Queued<Photo>): number;
  /** What a thrown value was, in the client's vocabulary: `offline`, `UNANSWERED`, or what the server said. */
  failureOf(e: unknown): RefusedTurn;
  /** Delete what the entry keeps at rest: its photos. Called once the server has the turn, or it is discarded. */
  release(entry: Queued<Photo>): Promise<void> | void;
  uid(): string;
  /**
   * Run one read-modify-write with nobody else writing. The browser passes a Web Lock: two tabs share
   * one IndexedDB, and a tab writing its own stale list over another's drops that tab's photo.
   * Absent, writes are one at a time within this process, which is all the phone has.
   */
  exclusive?<T>(fn: () => Promise<T>): Promise<T>;
}

export interface Outbox<Photo> {
  readonly entries: readonly Queued<Photo>[];
  /** The id of the turn on its way to the server right now, if any: it can no longer be taken back. */
  readonly sending: string | null;
  /** Loaded from where the last process left them. Every method waits for it. */
  readonly ready: Promise<void>;
  /** Called on every change; with an event when a turn was answered. */
  subscribe(listener: (event?: OutboxEvent<Photo>) => void): () => void;
  /** Throws when it could not be kept, and then nothing of it is. */
  add(entry: Queued<Photo>): Promise<void>;
  /**
   * Move a WAITING entry to held, in place, with the reason a live send met. Nothing is added and
   * nothing is reordered; an entry already held, or absent, is left alone. `open` says the same
   * thing the drain's open hold does: nothing answered the attempt, so a manual resend keeps the id.
   */
  hold(id: string, failure: RefusedTurn, open?: boolean): Promise<Queued<Photo> | undefined>;
  /** Send `userId`'s unheld entries in order until one cannot get through; a held one is skipped. One drain at a time. */
  drain(userId: string): Promise<void>;
  /**
   * Ask again after a hold, under a NEW id — the old one is the turn that was refused — and start a
   * drain, NOT awaited: a caller holding its controls must not hold them for a whole drain. The turn keeps its place in the list, so it goes before turns still waiting and lands after ones that already went.
   */
  resend(id: string, userId: string): Promise<void>;
  /** False, and nothing done, for the turn on its way: its upload runs on, and it would be logged anyway. */
  discard(id: string): Promise<boolean>;
  /** Everything goes, photos included: the account on this device is ending. */
  clear(keep?: string | null): Promise<void>;
  /** An anonymous account merged into a real one: its turns are the survivor's now. */
  retag(from: string, to: string): Promise<void>;
}

export function createOutbox<Photo>(ports: OutboxPorts<Photo>): Outbox<Photo> {
  let entries: Queued<Photo>[] = [];
  const listeners = new Set<(event?: OutboxEvent<Photo>) => void>();
  const notify = (event?: OutboxEvent<Photo>) => { for (const l of listeners) l(event); };
  const ready = ports.load().then((loaded) => { entries = loaded; }, () => { entries = []; });

  let writes: Promise<unknown> = ready;
  /**
   * ONE WRITE AT A TIME, AGAINST WHAT STORAGE HOLDS NOW, SAVED BEFORE IT IS BELIEVED. Read fresh,
   * because another tab may have written since this one loaded; saved first, because an entry kept
   * only in memory after its save failed is sent later under an id its caller was told was not kept
   * — and a person who then types it again has logged it twice.
   */
  const change = <T>(edit: (prev: Queued<Photo>[]) => { next: Queued<Photo>[]; out: T; event?: OutboxEvent<Photo> }): Promise<T> => {
    const run = writes.then(() => (ports.exclusive ?? ((fn) => fn()))(async () => {
      const { next, out, event } = edit(await ports.load());
      await ports.save(next);
      entries = next;
      notify(event);
      return out;
    }));
    writes = run.catch(() => {});
    return run;
  };

  let sending: string | null = null;
  const sendingNow = (id: string | null) => { sending = id; notify(); };
  /**
   * The next turn to send, CHOSEN AND MARKED SENDING IN THE WRITE CHAIN: a discard is one of those
   * writes, so the two are ordered — a turn is either discarded before it is picked, or picked and
   * then refused a discard. Read outside the chain, a drain could pick a turn whose discard was
   * already saving, send it, and the discard report it gone.
   */
  const pick = (userId: string): Promise<Queued<Photo> | undefined> => {
    const run = writes.then(() => (ports.exclusive ?? ((fn) => fn()))(async () => {
      const next = (await ports.load()).find((e) => e.userId === userId && !e.held && !ports.waits?.(e));
      if (next) sendingNow(next.id);
      return next;
    }));
    writes = run.catch(() => {});
    return run;
  };
  let draining: Promise<void> | null = null;
  const drain = (userId: string): Promise<void> => {
    // Asked for while one runs is NOT the one that is running: this call may be provoked by what
    // the running pass already decided without seeing (a Send again under an attempt that cannot
    // get through, a resend that unheld the head). Folding it into the in-flight run drops the ask
    // and the turn waits for the next interval — so it queues a pass of its own, still one at a
    // time: the `finally` below clears `draining` before the promise settles.
    if (draining !== null) return draining.then(() => drain(userId));
    const run = (async () => {
    try {
      await ready;
      for (;;) {
        // What storage holds now: a turn another tab kept goes too, and one it sent does not go twice.
        const next = await pick(userId);
        if (!next) return;
        // BOUNDED (#327): a fetch that neither resolves nor rejects — a request a proxy or a
        // stalled connection left hanging — used to wait here forever, wedging every turn behind
        // it for the rest of the session. The deadline makes it the honest unknown instead:
        // the server may still be running it, which is exactly the OUTCOME_UNKNOWN the hold words.
        const abort = typeof AbortController === "undefined" ? undefined : new AbortController();
        const deadline = ports.sendDeadlineMs?.(next) ?? SEND_DEADLINE_MS;
        let result: { kind: string };
        try {
          result = await new Promise<{ kind: string }>((resolve, reject) => {
            const timer = setTimeout(() => { abort?.abort(); reject(SEND_DEADLINE); }, deadline);
            // Whichever way the attempt settles after the deadline, this race is already lost —
            // and the handlers attached now keep a late rejection from surfacing unhandled.
            Promise.resolve(ports.send(next, abort?.signal))
              .then(resolve, reject).finally(() => clearTimeout(timer));
          });
        } catch (e) {
          const failure = e === SEND_DEADLINE ? { kind: OUTCOME_UNKNOWN } : ports.failureOf(e);
          if (attemptOf(failure) === "retry") { sendingNow(null); return; }
          // Onto the entry as storage holds it NOW, not the copy sent: a merge may have moved it meanwhile.
          await change((prev) => {
            const now = prev.find((x) => x.id === next.id);
            const open = e === SEND_DEADLINE || failure.kind === "internal";
            const held = { ...(now ?? next), held: failure, heldAt: new Date().toISOString(), ...(open ? { open: true as const } : {}) };
            return { next: prev.map((x) => (x.id === next.id ? held : x)), out: undefined, ...(now ? { event: { kind: "held", entry: held } as const } : {}) };
          });
          sendingNow(null);
          continue;
        }
        // Answered: the entry goes, then its photos. A save that fails here keeps the entry, and the
        // next drain sends it again under the same id, which the server answers from this turn.
        // The event carries the entry as it is NOW: a merge may have moved it to another account
        // meanwhile. `sending` clears only AFTER, or the answered turn is offered for discarding again.
        await change((prev) => ({
          next: prev.filter((x) => x.id !== next.id), out: undefined,
          event: { kind: "sent", entry: prev.find((x) => x.id === next.id) ?? next, result },
        }));
        sendingNow(null);
        await ports.release(next);
      }
    } catch (e) {
      // Storage failed under the drain: the next one starts from what is saved. Said, not swallowed: a
      // hold that could not be saved is re-sent on the next pass, and nobody would know why.
      console.warn("[outbox] drain stopped:", e);
    } finally {
      if (sending !== null) sendingNow(null);
      draining = null;
    }
    })();
    draining = run;
    return run;
  };

  return {
    get entries() { return entries; },
    get sending() { return sending; },
    ready,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    // A turn a client keeps already held says the same thing the drain would have.
    add: (entry) => change((prev) => ({
      next: [...prev, entry.held ? {
        ...entry, heldAt: new Date().toISOString(), ...(entry.held.kind === "internal" ? { open: true as const } : {}),
      } : entry], out: undefined,
    })),
    drain,
    hold: (id, failure, open = failure.kind === "internal") => change((prev) => {
      const now = prev.find((e) => e.id === id);
      if (now === undefined || now.held !== undefined) return { next: prev, out: undefined };
      const { open: _wasOpen, ...base } = now;
      const held = {
        ...base, held: failure, heldAt: new Date().toISOString(),
        ...(open ? { open: true as const } : {}),
      };
      return {
        next: prev.map((e) => (e.id === id ? held : e)), out: held,
        event: { kind: "held", entry: held } as const,
      };
    }),
    async resend(id, userId) {
      const uid = ports.uid();
      await change((prev) => ({
        next: prev.map((e) => {
          if (e.id !== id) return e;
          const { held: _refused, heldAt: _heldAt, open, ...rest } = e;
          return open ? rest : { ...rest, id: uid };
        }),
        out: undefined,
      }));
      void drain(userId);
    },
    async discard(id) {
      if (id === sending) return false;
      const gone = await change((prev) => (id === sending
        ? { next: prev, out: undefined }
        : { next: prev.filter((e) => e.id !== id), out: prev.find((e) => e.id === id) }));
      if (gone) await ports.release(gone);
      return gone !== undefined;
    },
    async clear(keep = null) {
      const gone = await change((prev) => ({ next: prev.filter((e) => e.userId === keep), out: prev.filter((e) => e.userId !== keep) }));
      for (const e of gone) await ports.release(e);
    },
    retag: (from, to) => change((prev) => ({ next: prev.map((e) => (e.userId === from ? { ...e, userId: to } : e)), out: undefined })),
  };
}
