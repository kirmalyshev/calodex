// The browser's outbox (#708): a photo or a message that could not reach the server, kept in
// IndexedDB until it can, then sent under the id it was first sent with.
//
// INDEXEDDB, NOT localStorage: a photo is a Blob, and localStorage holds strings. What is kept is the
// turn and nothing that authenticates it — the bearer stays in `api.ts`'s closure, so a queued turn
// waits for a session exactly like everything else here. The photos are health data at rest: they
// go the moment the server has the turn, when the person discards it, and on sign-out.
//
// The order, the holds and what counts as "try again later" are `src/shared/outbox.ts`, by RELATIVE
// path for the reason `main.ts` gives for `stream.ts`.

import { createOutbox, createOutboxOrder, queuedTurnAt, type Outbox, type Queued } from "../shared/outbox.ts";
import {
  OUTCOME_UNKNOWN, PHOTO_MODEL_CALLS, SERVER_LLM_TIMEOUT_MS, TEXT_MODEL_CALLS, TURN_OUTCOME_TTL_MS,
  clientModelTimeoutMs, uploadAllowanceMs,
} from "../shared/contract.ts";
import { isRefusal, type RefusedTurn } from "../shared/results.ts";
import type { IDEMPOTENCY_KEY, MessageLast, MessageRequest, MessageResponse, PhotoLast, ROUTES } from "@eait/shared/contract";
import { ApiError, Unauthenticated, api, apiStream } from "./api.ts";

type Under<P extends string> = P extends `/v1${infer R}` ? R : never;
const PHOTO: Under<typeof ROUTES.photo> = "/meals/photo";
const MESSAGES: Under<typeof ROUTES.messages> = "/messages";
const UNKNOWN: typeof OUTCOME_UNKNOWN = "outcome-unknown";
/** The header the server reads a turn's id from before its body — see `IDEMPOTENCY_KEY`. */
const IDEMPOTENCY: typeof IDEMPOTENCY_KEY = "idempotency-key";

/** A photo turn keeps its files; a text turn keeps none. */
export type WebQueued = Queued<File>;

/**
 * The per-call model budget the RUNNING server has — `Limits.modelCallTimeoutMs` once a profile
 * has landed (`setModelCallTimeout` below), the shared default before. It sizes how long the
 * drain's deadline gives one send, so a request the server could still be working on is never
 * called unknown early.
 */
let modelCallTimeoutMs = SERVER_LLM_TIMEOUT_MS;
export const setModelCallTimeout = (ms: number): void => { modelCallTimeoutMs = ms; };

/**
 * How long ONE send may go unanswered before it is called unknown (#327) — the wait its route can
 * legitimately take: the running server's per-call budget spent by the calls that route makes,
 * plus the round trip (`clientModelTimeoutMs`). Past it, an entry the drain owns is held as the
 * unknown it is and the drain moves on; a LIVE send that outlives it is kept held the same way.
 */
export const sendDeadlineMs = (entry: WebQueued): number =>
  clientModelTimeoutMs(modelCallTimeoutMs, entry.kind === "photo" ? PHOTO_MODEL_CALLS : TEXT_MODEL_CALLS)
  + (entry.kind === "photo" ? uploadAllowanceMs(entry.photos.reduce((n, f) => n + f.size, 0)) : 0);

/**
 * ONE SEND, live and queued alike. A refusal the stream carries in-band is thrown as the `ApiError`
 * the JSON path throws, so a caller has one catch for everything that is not a result. `signal` is
 * the drain's deadline (#327): reaching the fetch is what frees the connection it bounds.
 */
export async function sendTurn(entry: WebQueued, onLine?: (line: unknown) => void, signal?: AbortSignal): Promise<MessageResponse | PhotoLast> {
  if (entry.kind === "photo") {
    const form = new FormData();
    for (const f of entry.photos) form.append("photo", f);
    if (entry.text) form.append("caption", entry.text);
    if (entry.plate) form.append("label", "0");
    if (entry.compress !== undefined) form.append("compression", String(entry.compress));
    if (entry.maxEdge !== undefined) form.append("maxEdge", String(entry.maxEdge));
    form.append("clientId", entry.id);
    form.append("capturedAt", entry.capturedAt);
    const r = await apiStream<PhotoLast>(PHOTO, { method: "POST", body: form, signal: signal ?? null, headers: { [IDEMPOTENCY]: entry.id } }, onLine);
    if (r.kind !== "logged") throw new ApiError(200, { error: r.kind, ...("scope" in r ? { scope: r.scope } : {}) }, `photo: ${r.kind}`);
    return r;
  }
  const body: MessageRequest = {
    text: entry.text ?? "", clientId: entry.id, capturedAt: entry.capturedAt,
    // Without access the server holds the words and answers once there is some; an older one ignores this and refuses.
    holdUnpaid: true,
    ...(entry.focusMealId ? { focusMealId: entry.focusMealId } : {}),
    ...(entry.focusMealNote ? { focusMealNote: true as const } : {}),
    ...(entry.replacesLineId ? { replacesLineId: entry.replacesLineId } : {}),
  };
  // Streamed like the photo send: a routed turn can be silent for tens of seconds (#70), the
  // server's keepalives hold it open, and its progress lines reach `onLine` as they arrive.
  const r = await apiStream<MessageLast>(MESSAGES, {
    method: "POST", headers: { "content-type": "application/json", [IDEMPOTENCY]: entry.id }, body: JSON.stringify(body), signal: signal ?? null,
  }, onLine);
  // The photo send's rule above, which this branch lacked (calodex#1212): a refusal or the
  // stream's own unknown is thrown as the `ApiError` the JSON path would carry — one catch for
  // every caller, and the turn kept held with its reason rather than vanishing as a resolved send.
  // A resent correction whose meal is gone keeps no line: kept with that reason, not counted as sent.
  if (isRefusal(r) || r.kind === UNKNOWN || (r.kind === "target-gone" && entry.replacesLineId !== undefined)) throw new ApiError(200, { error: r.kind, ...("scope" in r ? { scope: r.scope } : {}) }, `message: ${r.kind}`);
  return r;
}

/**
 * Whether a thrown value means the turn got NO ANSWER, which is the one thing worth sending again
 * on its own: `fetch` refusing (offline, a reset connection — a `TypeError`, and so is a body that
 * dies mid-stream), or an edge 5xx with no body of ours in it. A stream that closed with no last
 * line is NOT this: the server answered with a 200 and then could not finish, which is the unknown
 * a replay would only repeat.
 */
export const noAnswer = (err: unknown): boolean =>
  err instanceof TypeError || (err instanceof ApiError && err.status >= 500 && typeof err.body?.error !== "string");

export function failureOf(err: unknown): RefusedTurn {
  // No session yet is not an answer either: the entry waits for one, like everything else here.
  if (noAnswer(err) || err instanceof Unauthenticated) return { kind: "offline" };
  if (err instanceof ApiError && typeof err.body?.error === "string") {
    return { kind: err.body.error, ...(typeof err.body.scope === "string" ? { scope: err.body.scope } : {}) };
  }
  return { kind: UNKNOWN };
}

const DB = "eait";
const STORE = "outbox";
const KEY = "entries";

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => { open.result.createObjectStore(STORE); };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

export async function idb<T>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await database();
  try {
    // On the TRANSACTION's completion, not the request's success: a write is durable only then, and
    // a reload in between would come back to the list as it was.
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = op(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result as T);
      tx.onerror = tx.onabort = () => reject(tx.error ?? req.error);
    });
  } finally {
    db.close();
  }
}

/**
 * Which meal is still updating, set by `queue.ts`, which owns the jobs. Handed in, not imported: this
 * module is typechecked without the DOM `queue.ts` needs.
 */
let mealBusy = (_mealId: string): boolean => false;
/** Reads the server's running jobs again: the boot's read may have failed offline. */
export let rereadUpdating = async (): Promise<void> => {};
export const holdWhileUpdating = (is: (mealId: string) => boolean, reread: () => Promise<void>): void => {
  mealBusy = is;
  rereadUpdating = reread;
};

/** The browser's instance of the shared typed-turn order (#4650): the shell and the queue feed it. */
export const outboxOrder = createOutboxOrder();

/**
 * The ids this tab is sending LIVE from entries it has already kept. Volatile on purpose: a reload
 * ends the live send, and the loaded entry is then the ordinary waiting turn that must drain.
 */
const liveSends = new Set<string>();
export const noteLiveSend = (id: string): void => { liveSends.add(id); };
export const finishLiveSend = (id: string): void => { liveSends.delete(id); };
/** Whether the entry is the one its own tab is sending now — drawn by the busy turn, not as a second kept bubble. */
export const liveSend = (id: string): boolean => liveSends.has(id);

/** Past the server's replay memory, from the turn's own clock. Equality is still inside, as it is server-side. */
export const turnOutcomeExpired = (entry: Pick<WebQueued, "capturedAt" | "heldAt">, now = Date.now()): boolean =>
  now - queuedTurnAt(entry) > TURN_OUTCOME_TTL_MS;

/**
 * Move every waiting entry too old to be replayable into the existing held-unknown state. It does
 * not go out by itself again; her explicit Resend is a NEW id, because the server no longer keeps
 * what the old one did. Returns when the writes are durable — the outbox's own save is the proof.
 */
export const expireKeptTurns = async (
  box: Pick<Outbox<File>, "entries" | "hold"> = outbox,
  now = Date.now(),
): Promise<void> => {
  for (const entry of box.entries) {
    if (entry.held === undefined && turnOutcomeExpired(entry, now)) await box.hold(entry.id, { kind: OUTCOME_UNKNOWN }, false);
  }
};

/**
 * The web outbox's one drain predicate, exported so the behavioural test exercises IT rather than
 * the source text (#4650): typed turns wait behind either live typed shape; a kept correction also
 * waits while its own meal is being updated (calodex_app#4361). Every Resend and drain asks here.
 * The entry a LIVE send owns waits too, and so does one too old for the server to answer as a replay.
 */
export const outboxWaits = (entry: Pick<WebQueued, "id" | "kind" | "capturedAt" | "heldAt" | "focusMealId">, now = Date.now()): boolean =>
  liveSends.has(entry.id) || turnOutcomeExpired(entry, now)
  || outboxOrder.waits(entry) || (entry.focusMealId !== undefined && mealBusy(entry.focusMealId));

export const outbox: Outbox<File> = createOutbox<File>({
  load: async () => (await idb<WebQueued[] | undefined>("readonly", (s) => s.get(KEY))) ?? [],
  save: async (entries) => { await idb("readwrite", (s) => s.put(entries, KEY)); },
  send: (entry, signal) => sendTurn(entry, undefined, signal),
  waits: outboxWaits,
  sendDeadlineMs,
  failureOf,
  // The Blobs are IN the record, so saving the list without the entry is what lets go of them.
  release: () => {},
  uid: () => crypto.randomUUID(),
  // Every tab of this origin writes the one list: one write at a time across all of them, or a tab
  // saving its own stale copy drops the photo another tab just kept.
  ...(typeof navigator !== "undefined" && navigator.locks
    ? { exclusive: <T>(fn: () => Promise<T>) => navigator.locks.request("eait-outbox", fn) as Promise<T> }
    : {}),
});

// A held line's Resend drains without a flush, so it asks about running updates itself.
const resend = outbox.resend;
outbox.resend = async (id, userId) => {
  if (outbox.entries.some((e) => e.id === id && e.kind === "text")) await rereadUpdating();
  await resend(id, userId);
};
