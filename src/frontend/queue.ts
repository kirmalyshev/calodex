// The photo queue (#1318): a photo joins at the top of today's list and reads itself server-side.
// A meal update (#1347) is the same job: its meal's row turns into the queued row in place.

import { MAX_PHOTOS_PER_MEAL, MAX_UPLOAD_BYTES, PHOTO_KEEP_MAX_EDGE, PHOTO_KEEP_QUALITY } from "../shared/contract.ts";
import { homeCopyFor } from "../shared/app/home-copy.ts";
import { heldPhotoWords, payCopyFor } from "../shared/app/pay-copy.ts";
import { updateCopyFor, updateStepDisplay } from "../shared/app/update-copy.ts";
import { mealCopyFor } from "../shared/app/meal-copy.ts";
import { UNIT_KCAL, kcalNumbers, wholeNumbers } from "../shared/lang.ts";
import type { MealItem, MealRecord } from "@eait/shared";
import { MEAL_UPDATE_STEPS } from "../shared/contract.ts";
import type { JobsResponse, ProfileResponse, MealUpdateKind, MealUpdateBody, MealUpdateLast, MealUpdateQueuedResponse, PhotoJob, PhotoLast } from "@eait/shared/contract";
import { ApiError, WrongAccount, api, apiBlob, apiForAccount, apiStream, bearerEpochNow, currentBearerAccount, signedIn } from "./api.ts";
import { fillCopy as fill } from "./copy.ts";
import { blobSrc } from "./kit.ts";
import {
  COPY, cachedProfile, el, flush, lang, names, noteLogged, redrawScreen, refreshProfile, refusalWords, toast,
  } from "./shell.ts";
import { holdWhileUpdating, outboxOrder } from "./outbox.ts";
import { markPostAnalysisPaywall, postAnalysisPaywallDue, webDockBlocked } from "./free-analyses.ts";
import { appliedAt, shrinkPhotos } from "./photo.ts";
import * as analytics from "./analytics.ts";
import { keeper, type KeptPhoto } from "./queue-keep.ts";
import { answeredTurn, followAgain, landedMealOfUnknown } from "../shared/attempt.ts";
import { move, type PhotoQueueState } from "../shared/photo-queue.ts";

type State = PhotoQueueState;

/** What a job that changes a logged meal carries: the meal as it stood, and the body that is sent again on Try again. */
interface Update {
  kind: MealUpdateKind;
  /** Null on a chat-sent note's job until its router names the meal (#1347); such a job matches no meal row. */
  mealId: string | null;
  steps: number;
  /** What Try again sends; null on a job restored from the server, which has nothing to send again. */
  body: MealUpdateBody | null;
  name: string;
  kcal: number;
  /** The grams typed for one ingredient, so a failed save can bring them back. */
  grams?: { index: number; value: string };
}


/** Where the photo was chosen — the point (drop) or element rect (button, composer) it flies from. */
export interface FlyFrom { x: number; y: number; w: number; h: number }
/** `FlyFrom` stamped at enqueue, so a landing whose row never mounted goes stale instead of flying late. */
type FlyAt = FlyFrom & { at: number }

interface Job {
  /** A `waiting` job `/jobs` does not list: the server has no live run of it. */
  absent?: boolean;
  id: string;
  /** The row's name at rest (`queue-keep.ts`): `id` is its current attempt. Absent on a row that is not kept. */
  key?: string;
  /** The account it was made under; it is never sent under another. Empty before a profile landed. */
  userId: string;
  /** The bearer generation the row was made under; an empty account can be resolved only while it holds. */
  bearerEpoch?: number;
  photos: File[];
  /** The JPEG quality `photos` were encoded at (ieat-app#3421), sent on the form so the meal records it. `undefined` when anything went up untouched — claimed only for bytes it was applied to. */
  compress: number | undefined;
  maxEdge: number | undefined;
  thumb: string;
  capturedAt: string;
  step: 1 | 2 | 3 | 4;
  line: string | null;
  items: MealItem[];
  state: State;
  words: string | null;
  mealId: string | null;
  kcal: number | null;
  // Landing move owed to this row (#1354): its photo stays hidden until the flyer lands.
  flyFrom: FlyAt | null;
  update: Update | null;
  /** `provider-down` — OUR side refused (ieat-app#3435): the row draws its own honest words. */
  down?: boolean;
  /** Refused on the paywall: sent again once the account is entitled. */
  paywalled?: boolean;
  /** The server has no answer for this `id` yet, so Try again sends the same one: it may have run. */
  unanswered?: boolean;
}

// A photo's row is also at rest until it lands or goes; a reload gets it, and the server's running jobs, back through `restoreJobs`.
let jobs: Job[] = [];
const views = new Set<() => void>();
const changed = () => {
  // The note jobs are an ordering input to the outbox's one typed-turn predicate (#4650).
  outboxOrder.setJobs(jobs);
  // One throwing view must not reject the caller — a flush waiting on `restoreJobs` would lose its drain.
  for (const v of views) {
    try { v(); } catch (e) { console.warn("[queue] view failed:", e); }
  }
};

/** Every row, and the way to take one off: for tests, which have no DOM to read. */
export const jobsNow = (): readonly Job[] => jobs;
export const dropJob = (job: Job): void => drop(job);

const RANGES = [[0, 15], [15, 45], [45, 80], [80, 99]] as const;
const percent = (j: Job): number => {
  // An update splits 0–100 evenly by its kind's steps; the ring sits mid-step, never ahead of the server.
  if (j.update) return Math.round(((j.step - 0.5) / j.update.steps) * 100);
  const [from, to] = RANGES[j.step - 1]!;
  return Math.min(to - 1, from + j.items.length * 6);
};
/** The signed-in account, or "" before its profile landed. */
const accountNow = (): string => cachedProfile()?.profile.user_id ?? "";

// One storage write at a time, in the order the rows changed. A browser that refuses keeps the row in this tab only.
let writes: Promise<unknown> = Promise.resolve();
const store = (write: () => Promise<void>): void => {
  writes = writes.then(write).catch((e) => console.warn("[queue] not kept:", e));
};
/** Writes a photo's row as it stands. `waiting` is kept as `reading`: both are sent again under the same id. */
const keep = (job: Job): void => {
  if (job.key === undefined || job.photos.length === 0 || !jobs.includes(job)) return;
  const row: KeptPhoto = {
    key: job.key, id: job.id, userId: job.userId, photos: job.photos, compress: job.compress, maxEdge: job.maxEdge, capturedAt: job.capturedAt,
    state: job.state === "failed" || job.state === "refused" ? job.state : "reading",
    words: job.words, unanswered: job.unanswered === true, paywalled: job.paywalled === true, down: job.down === true,
  };
  store(() => keeper.put(row));
};
const letGo = (job: Job): void => { const { key } = job; if (key !== undefined) store(() => keeper.remove(key)); };

const photoJobs = (): Job[] => jobs.filter((j) => j.update === null);

const dataUrl = (file: File): Promise<string> => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result));
  r.onerror = () => reject(r.error);
  r.readAsDataURL(file);
});

/** Photos (angles of one meal) join the queue; `from` is where the image flies in from, omitted = the row just arrives. */
export async function enqueue(files: File[], from?: FlyFrom): Promise<void> {
  const userId = accountNow();
  const bearerEpoch = bearerEpochNow();
  // The coefficient the bytes are encoded at, kept on the job: the form reports what WAS APPLIED,
  // whatever the admin has set by the time the send lands — and nothing when a pick went up
  // untouched (`appliedAt`).
  const quality = PHOTO_KEEP_QUALITY;
  const images = files.filter((f) => f.type.startsWith("image/"));
  // Refused before anything uploads, as every other picker does (`photosMax`).
  const max = cachedProfile()?.limits?.maxPhotosPerMeal ?? MAX_PHOTOS_PER_MEAL;
  if (images.length > max) { toast(fill(COPY.photosMax, { n: wholeNumbers(lang)(max) })); return; }
  const edge = PHOTO_KEEP_MAX_EDGE;
  const photos = await shrinkPhotos(images, quality, edge, cachedProfile()?.limits?.maxUploadBytes ?? MAX_UPLOAD_BYTES);
  const compress = appliedAt(images, photos, quality);
  const maxEdge = appliedAt(images, photos, edge);
  if (photos.length === 0) return;
  const id = crypto.randomUUID();
  const job: Job = {
    id, key: id, userId, bearerEpoch, photos, compress, maxEdge, thumb: await dataUrl(photos[0]!), capturedAt: new Date().toISOString(),
    step: 1, line: null, items: [], state: "reading", words: null, mealId: null, kcal: null,
    flyFrom: from === undefined ? null : { ...from, at: Date.now() }, update: null,
  };
  jobs = [job, ...jobs];
  // The diary's queue: the first meal has its own flow (`first-meal.ts`), through `sendOrKeep`.
  analytics.capture("meal_photo_queued", { is_first_meal: false, has_caption: false });
  keep(job);
  changed();
  redrawScreen();
  void run(job);
}

const drop = (job: Job) => {
  letGo(job);
  flyers.get(job)?.cancel();
  jobs = jobs.filter((j) => j !== job);
  changed();
  // The meal is free again: what the outbox held back for it goes now.
  if (job.update) void flush();
};

/** A change to a logged meal joins the queue (#1347); its row stays where the meal is. */
export function enqueueUpdate(meal: MealRecord, body: MealUpdateBody, grams?: { index: number; value: string }): void {
  const job: Job = {
    id: crypto.randomUUID(), userId: accountNow(), bearerEpoch: bearerEpochNow(), photos: [], compress: undefined, maxEdge: undefined, thumb: "", capturedAt: new Date().toISOString(),
    step: 1, line: null, items: [], state: "reading", words: null, mealId: null, kcal: null, flyFrom: null,
    update: { kind: body.kind, mealId: meal.id, steps: MEAL_UPDATE_STEPS[body.kind], body, name: names(meal.items), kcal: meal.kcal, ...(grams ? { grams } : {}) },
  };
  jobs = [job, ...jobs];
  analytics.capture("meal_update_submitted", { update_kind: body.kind, has_meal_context: true, submitted_from_chat: false });
  thumbOf(job, meal);
  changed();
  redrawScreen();
  void run(job, true);
}

const thumbOf = (job: Job, meal: MealRecord): void => {
  if ((meal.photos ?? 0) === 0) return;
  void apiBlob(`/meals/${encodeURIComponent(meal.id)}/photos/0`).then(blobSrc).then((src) => { job.thumb = src; changed(); }).catch(() => {});
};

/**
 * The caller's running jobs that this tab does not hold — a reload, another tab, the phone — as rows
 * that follow like any other (eait#414). A restored row has no photo bytes and no body to send again.
 */
export async function restoreJobs(): Promise<void> {
  if (!signedIn()) return;
  await restoreKept();
  // Asked about the jobs waiting NOW: one that starts waiting during the read is not answered by it.
  const waiting = jobs.filter((j) => j.state === "waiting");
  // A deadline, because the outbox's drain waits on this read.
  const res = await api<JobsResponse>(`/jobs?state=active`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
  for (const j of res === null ? [] : waiting) {
    // Listed as running, its POST did arrive and only the answer was lost: follow it.
    if (!res!.jobs.some((e) => e.jobId === j.id && e.state.kind === "running")) {
      // Absent is an ordering input too (#4650): a note the server never saw holds no typed text,
      // so the outbox's order must hear it now — not only when some later change happens to run.
      j.absent = true;
      changed();
      continue;
    }
    move(j, "reading");
    changed();
    void follow(j);
  }
  const found = (res?.jobs ?? []).flatMap((e): Job[] => {
    if (e.state.kind !== "running" || jobs.some((j) => j.id === e.jobId)) return [];
    const s = e.state;
    return [{
      // `createdAt` is the SERVER's clock, compared in the outbox's order against this client's
      // `capturedAt`s: a skew between the two can order the hold wrong by the skew, never drop a turn.
      id: e.jobId, userId: accountNow(), photos: [], compress: undefined, maxEdge: undefined, thumb: "", capturedAt: e.createdAt,
      step: s.step, line: s.line, items: s.items, state: "reading", words: null, mealId: null, kcal: null, flyFrom: null,
      update: s.update ? { ...s.update, body: null, name: "", kcal: 0 } : null,
    }];
  });
  if (found.length === 0) return;
  jobs = [...found, ...jobs];
  changed();
  redrawScreen();
  for (const j of found) void follow(j);
}


/** The photos this browser still holds, back as their rows: a failed one stays failed, an upload is sent again under its own id. */
let restoring: Promise<void> | null = null;
const restoreKept = (): Promise<void> => restoring ??= (async () => {
  const kept = await keeper.all().catch(() => []);
  if (kept.length === 0) return;
  const me = await api<ProfileResponse>("/profile").catch(() => null);
  if (me === null) { restoring = null; return; }
  const back: Job[] = [];
  for (const { state, ...k } of kept) {
    if (k.userId !== me.profile.user_id) { store(() => keeper.remove(k.key)); continue; }
    if (jobs.some((j) => j.key === k.key)) continue;
    back.push({ ...k, thumb: await dataUrl(k.photos[0]!).catch(() => ""), step: 1, line: null, items: [], state, mealId: null, kcal: null, flyFrom: null, update: null });
  }
  if (back.length === 0) return;
  jobs = [...jobs, ...back.sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt))];
  changed();
  redrawScreen();
  for (const j of back) if (j.state === "reading") void run(j);
  void flushQueue();
})();

/**
 * Sends again what waits. The browser's `online` alone is not enough: a server that was down never
 * fires it. The account is asked for, not remembered, because a re-mint can change whose bearer this is.
 */
let flushing = false;
export async function flushQueue(): Promise<void> {
  if (flushing || !signedIn() || !jobs.some((j) => j.state === "waiting" || j.paywalled)) return;
  flushing = true;
  try {
    const me = await api<ProfileResponse>("/profile").catch(() => null);
    if (me === null) return;
    for (const j of [...jobs]) {
      if (j.userId === "") {
        if (j.state !== "waiting") continue;
        move(j, "reading");
        changed();
        void run(j);
        continue;
      }
      if (j.userId !== me.profile.user_id) { drop(j); continue; }
      // THE PURCHASE CARRIES OUT WHAT THE ASK INTERRUPTED (ieat-app#662), as the outbox does.
      if (j.paywalled && me.entitlement.active) { retry(j); continue; }
      if (j.state !== "waiting") continue;
      move(j, "reading");
      changed();
      void run(j);
    }
  } finally { flushing = false; }
}

/** This browser is signing out: every row and every photo at rest goes. */
export async function clearQueue(): Promise<void> {
  jobs = [];
  changed();
  store(() => keeper.clear());
  await writes;
}

/** A meal's row that turns into its queued row in place while it has a job, and back to `plain()` when it has none. */
export function inPlace(meal: MealRecord, plain: () => Element): HTMLElement {
  const slot = el("div", "uslot");
  let shown: "plain" | "job" | null = null;
  const draw = () => {
    if (!slot.isConnected && shown !== null) { views.delete(draw); return; }
    const job = updateFor(meal.id);
    // A restored job learns its meal's name, kcal and photo from the row it stands in.
    if (job?.update?.name === "") { Object.assign(job.update, { name: names(meal.items), kcal: meal.kcal }); thumbOf(job, meal); }
    if (job === undefined && shown === "plain") return;
    slot.replaceChildren(job !== undefined ? updateRowEl(job) : plain());
    shown = job !== undefined ? "job" : "plain";
  };
  views.add(draw);
  draw();
  return slot;
}

/** The meal screen's updating state: the kind's steps with the server's step lit, and a bar that never runs ahead. */
export function updateBannerEl(mealId: string): HTMLElement {
  const box = el("div", "mupd");
  const draw = () => {
    if (!box.isConnected && box.childElementCount > 0) { views.delete(draw); return; }
    const job = updateFor(mealId);
    if (job === undefined) { box.replaceChildren(); return; }
    const waiting = job.state === "waiting";
    const list = el("ol", "msteps");
    updateCopyFor(lang).steps[job.update!.kind].forEach((line, i) => {
      list.append(el("li", waiting || i + 1 > job.step ? "next" : i + 1 === job.step ? "now" : "done", updateStepDisplay(line)));
    });
    const bar = el("i", "mbar");
    bar.style.width = `${waiting ? 0 : percent(job)}%`;
    box.replaceChildren(...(waiting ? [el("span", "qstep still", updateStepDisplay(updateCopyFor(lang).waiting))] : []), list, bar);
    box.setAttribute("role", "status");
  };
  views.add(draw);
  draw();
  return box;
}

// What a failed correction sent: the fix panel or the grams editor opens with it in the field, once (no lost input).
let sentGrams: { mealId: string; index: number; value: string } | null = null;
export function takeSentGrams(mealId: string, index: number): string | null {
  const value = sentGrams?.mealId === mealId && sentGrams.index === index ? sentGrams.value : null;
  sentGrams = null;
  return value;
}
let sentNote: { mealId: string; text: string } | null = null;
export function takeSentNote(mealId: string): string {
  const text = sentNote?.mealId === mealId ? sentNote.text : "";
  sentNote = null;
  return text;
}

/** The meal's job, while it has one. */
export const updateFor = (mealId: string): Job | undefined => jobs.find((j) => j.update?.mealId === mealId);
// A `waiting` update holds too — the server may be running it — until `/jobs` says it is not.
holdWhileUpdating((mealId) => {
  const job = updateFor(mealId);
  return job?.state === "reading" || (job?.state === "waiting" && !job.absent);
}, restoreJobs);
/** Called on every change of any job; returns the way to stop. */
export const watchJobs = (fn: () => void): (() => void) => { views.add(fn); return () => views.delete(fn); };
export const updateWords = (job: Job): { title: string; line: string; pct: number } => ({
  title: job.update!.name, line: job.line ?? updateCopyFor(lang).steps[job.update!.kind][0]!, pct: percent(job),
});

/** `tapped`: the send her own tap made, not a later one from the queue. */
async function run(job: Job, tapped = false): Promise<void> {
  if (job.userId === "") {
    if (job.bearerEpoch !== bearerEpochNow()) { drop(job); redrawScreen(); return; }
    const owner = await currentBearerAccount().catch(() => null);
    if (!jobs.includes(job)) return;
    if (owner === null) {
      move(job, "waiting");
      changed();
      return;
    }
    job.userId = owner;
    keep(job);
  }
  const form = new FormData();
  for (const p of job.photos) form.append("photo", p);
  if (job.compress !== undefined) form.append("compression", String(job.compress));
  if (job.maxEdge !== undefined) form.append("maxEdge", String(job.maxEdge));
  form.append("clientId", job.id);
  form.append("capturedAt", job.capturedAt);
  try {
    // The one send path checks the bearer against the row's account before every transmission.
    if (job.update) {
      const body = job.update.body;
      const queued = await apiForAccount<MealUpdateQueuedResponse>(`/meals/update/queue`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...body, ...(body?.kind === "note" ? { holdUnpaid: true } : {}), mealId: job.update.mealId, clientId: job.id, capturedAt: job.capturedAt }),
      }, job.userId);
      // Held without access: there is no job to follow, and her words stand in Chat.
      if ("kind" in queued && queued.kind === "held") {
        drop(job);
        redrawScreen();
        if (tapped) location.hash = "#/chat";
        return;
      }
    } else await apiForAccount(`/meals/photo/queue`, { method: "POST", body: form }, job.userId);
  } catch (e) {
    if (e instanceof WrongAccount) { drop(job); redrawScreen(); return; }
    const answered = e instanceof ApiError && answeredTurn(e.status, e.body?.error);
    // An update waits only for a connection, as on the phone: any status ends the wait that locks its meal's
    // composer, and one that did not answer the turn leaves the id good for Try again.
    if (e instanceof ApiError && (answered || job.update !== null)) {
      job.unanswered = !answered;
      job.paywalled = e.body?.error === "subscription-required";
      return settle(job, null, refusalWords(e));
    }
    move(job, "waiting");
    job.absent = false;
    changed();
    // `flushQueue` sends it again, unless `/jobs` finds it running first.
    return;
  }
  job.step = 2;
  changed();
  await follow(job);
}

async function follow(job: Job): Promise<void> {
  for (;;) {
    try {
      const last = await apiStream<PhotoJob>(`/meals/photo/queue/${encodeURIComponent(job.id)}`, {}, (line) => {
        const s = line as PhotoJob;
        if (s.kind !== "running" || !jobs.includes(job)) return;
        job.step = s.step;
        job.line = s.line;
        job.items = s.items;
        changed();
      });
      if (last.kind === "running") {
        if (jobs.includes(job)) { job.step = last.step; job.line = last.line; job.items = last.items; changed(); }
        continue;
      }
      if (last.kind === "removed") { if (jobs.includes(job)) { drop(job); redrawScreen(); } return; }
      return settle(job, last.result, null);
    } catch (e) {
      if (!jobs.includes(job)) return;
      // A 5xx says nothing about the job; a 404 is a turn the server never got, so its id is still good.
      if (e instanceof ApiError && !followAgain(e.status)) {
        job.unanswered = e.status === 404;
        return settle(job, null, refusalWords(e));
      }
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
}

/** An update lands as the meal's new numbers — a `redated` note moved it off the day — anything else keeps it as it was. */
function settleUpdate(job: Job, result: PhotoLast | MealUpdateLast | null, words: string | null): void {
  if (result?.kind === "updated" || result?.kind === "redated" || result?.kind === "target-gone") { drop(job); redrawScreen(); return; }
  const failed = result === null || result.kind === "outcome-unknown" || result.kind === "analysis-failed" || result.kind === "provider-down";
  move(job, failed ? "failed" : "refused");
  job.down = result?.kind === "provider-down";
  job.words = result === null ? words
    : result.kind === "answered" ? result.text
    : result.kind === "proposed" ? updateCopyFor(lang).refusedOtherMeal
    : failed ? null : refusalWords(new ApiError(0, { error: result.kind }, result.kind));
  changed();
  redrawScreen();
  void flush();
}

async function settle(job: Job, result: PhotoLast | MealUpdateLast | null, words: string | null): Promise<void> {
  if (!jobs.includes(job)) return;
  if (job.update) return settleUpdate(job, result, words);
  if (result?.kind === "logged") {
    noteLogged(result);
    const cur = cachedProfile();
    const fresh = cur && !cur.entitlement.active ? await refreshProfile().catch(() => cur) : cur;
    analytics.capture("meal_logged", {
      requires_follow_up: Boolean(result.question),
      is_first_meal: false,
      free_analyses_left: fresh && !fresh.entitlement.active ? fresh.limits.freeAnalysesLeft : null,
    });
    if (postAnalysisPaywallDue(fresh)) markPostAnalysisPaywall(fresh!.profile.user_id);
    if (result.question) {
      move(job, "question");
      Object.assign(job, { mealId: result.mealId, kcal: result.analysis.kcal, items: result.analysis.items });
      changed();
    } else drop(job);
    redrawScreen();
    return;
  }
  // Landed only when the server's job names its meal; a neighbour in time is another meal.
  if (result !== null && landedMealOfUnknown(result) !== null) {
    drop(job);
    redrawScreen();
    return;
  }
  analytics.capture("meal_photo_failed", { result: result === null ? "refused" : result.kind === "not-food" ? "refused" : result.kind });
  if ((result as { kind: string } | null)?.kind === "subscription-required") job.paywalled = true;
  move(job, result?.kind === "not-food" ? "refused" : "failed");
  job.down = result?.kind === "provider-down";
  job.words = result === null || result.kind === "not-food" || result.kind === "analysis-failed" || result.kind === "outcome-unknown"
    ? words : refusalWords(new ApiError(0, { error: result.kind }, result.kind));
  keep(job);
  changed();
  // The page's profile still says analyses are left: read it again, then draw the row and the dock from it.
  if (job.paywalled) {
    await refreshProfile().catch(() => {});
    changed();
    redrawScreen();
  }
}

function remove(job: Job): void {
  drop(job);
  void api(`/meals/photo/queue/${encodeURIComponent(job.id)}`, { method: "DELETE" }).catch(() => {}).then(redrawScreen);
}

export function retry(job: Job): void {
  move(job, "reading");
  Object.assign(job, { id: job.unanswered ? job.id : crypto.randomUUID(), step: 1, line: null, items: [], words: null, down: false, unanswered: false, paywalled: false });
  keep(job);
  changed();
  void run(job);
}

/** Meal ids a question row stands for, so the list does not draw them twice. */
export const queuedMealIds = (): Set<string> => new Set(jobs.flatMap((j) => j.mealId ?? []));
export const queueLength = (): number => photoJobs().length;
export type { Job };
/** A queued photo's job by id — `#/meal/<jobId>`'s queued view resolves it (`web/log-queue-meal`). */
export const jobFor = (id: string): Job | undefined =>
  photoJobs().find((j) => j.id === id);
/** The one job's row — the same `rowEl` the diary column draws, for the meal screen's left list. */
export const queueJobRow = (job: Job): HTMLElement => rowEl(job);

const SVG = "http://www.w3.org/2000/svg";
const svg = (tag: string, attrs: Record<string, string>): SVGElement => {
  const n = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};
const RING = 2 * Math.PI * 17;
const glyph = (d: string): SVGElement => {
  const g = svg("svg", { viewBox: "0 0 24 24" });
  if (d !== "cloud") g.append(svg("circle", { cx: "12", cy: "12", r: "9" }));
  g.append(svg("path", { d: d === "cloud"
    ? "M3 3l18 18M8.5 8.6A5 5 0 0 0 6 18h11M17.5 12.6A3.5 3.5 0 0 1 19.4 17M12 7a5 5 0 0 1 4.8 3.6"
    : d === "?" ? "M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .8-1 1.5v.4M12 17v.01" : "M12 7.5v5.5M12 16.5v.01" }));
  return g;
};
const skeleton = (w: string, h: string): HTMLElement => {
  const s = el("i", "sk");
  s.style.width = w;
  s.style.height = h;
  return s;
};

// Jobs with a flyer in the air: a redraw starts no second one.
const flying = new Set<Job>();
const flyers = new Map<Job, Animation>();

/** The landing move (#1354): the chosen image flies into the row's 56px thumbnail in 350 ms; Reduce Motion skips it. */
function fly(job: Job, box: HTMLElement): void {
  const from = job.flyFrom!;
  const end = () => { job.flyFrom = null; flying.delete(job); flyers.delete(job); changed(); };
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || Date.now() - from.at > 900) { end(); return; }
  // Poll a few frames for the slot: a redraw builds the box detached.
  let tries = 0;
  const place = (): void => {
    const i = photoJobs().indexOf(job);
    const th = i >= 0 ? box.children[i]?.querySelector(".qth") : null;
    if (th instanceof HTMLElement && box.isConnected && th.getBoundingClientRect().width > 0) {
      const sc = th.closest(".wcol");
      if (sc instanceof HTMLElement) sc.scrollTop = 0;
      const to = th.getBoundingClientRect();
      const side = 96;
      const cx = from.x + from.w / 2;
      const cy = from.y + from.h / 2;
      const img = document.createElement("img");
      img.src = job.thumb;
      img.alt = "";
      img.className = "qfly";
      Object.assign(img.style, { left: `${cx - side / 2}px`, top: `${cy - side / 2}px`, width: `${side}px`, height: `${side}px` });
      document.body.append(img);
      const anim = img.animate([
        { left: `${cx - side / 2}px`, top: `${cy - side / 2}px`, width: `${side}px`, height: `${side}px`, borderRadius: "12px" },
        { left: `${to.left}px`, top: `${to.top}px`, width: `${to.width}px`, height: `${to.height}px`, borderRadius: "var(--r-thumb)" },
      ], { duration: 350, easing: "cubic-bezier(.2,.7,.2,1)" });
      flyers.set(job, anim);
      anim.onfinish = anim.oncancel = () => { img.remove(); end(); };
      return;
    }
    if (!jobs.includes(job) || ++tries > 30) { flying.delete(job); job.flyFrom = null; return; }
    requestAnimationFrame(place);
  };
  requestAnimationFrame(place);
}

/** The ring over a veiled thumbnail: the percentage when reading, a dashed ring and the cloud while waiting. */
function ringInto(th: HTMLElement, job: Job): void {
  const ring = svg("svg", { class: "qr", viewBox: "0 0 40 40" });
  ring.append(svg("circle", { cx: "20", cy: "20", r: "17", stroke: "rgba(255,255,255,.35)", "stroke-width": "3",
    ...(job.state === "waiting" ? { "stroke-dasharray": "2 4" } : {}) }));
  if (job.state === "reading") {
    ring.append(svg("circle", { cx: "20", cy: "20", r: "17", stroke: "#fff", "stroke-width": "3", "stroke-linecap": "round",
      "stroke-dasharray": `${(RING * percent(job)) / 100} ${RING}`, transform: "rotate(-90 20 20)" }));
    th.append(ring, el("b", "", `${percent(job)}%`));
  } else th.append(ring, glyph("cloud"));
}

/** The meal's own row, turned into the queued row in place (#1347): its name, the kind's step, the old kcal and a skeleton for the new. */
export function updateRowEl(job: Job): HTMLElement {
  const Q = homeCopyFor(lang).queue;
  const U = updateCopyFor(lang);
  const u = job.update!;
  const row = el("div", "meal q");
  const th = el("div", "qth");
  if (job.thumb !== "") {
    const img = document.createElement("img");
    img.src = job.thumb;
    img.alt = "";
    th.append(img);
  }
  const veil = el("i", "veil");
  veil.style.background = `rgba(23,25,28,${job.state === "reading" || job.state === "waiting" ? ".45" : ".55"})`;
  th.append(veil);
  const mm = el("div", "mm");
  mm.append(el("b", "", u.name));
  if (job.state === "reading" || job.state === "waiting") {
    ringInto(th, job);
    mm.append(el("span", `qstep${job.state === "waiting" ? " still" : ""}`, updateStepDisplay(job.state === "waiting" ? U.waiting : job.line ?? U.steps[u.kind][0]!)));
    const kc = el("div", "qold");
    kc.append(el("span", "num", kcalNumbers(lang)(u.kcal)), el("i", "", "→"), skeleton("34px", "14px"));
    row.append(th, mm, kc);
    row.setAttribute("aria-busy", "true");
    return row;
  }
  th.append(glyph("!"));
  const failed = job.state === "failed";
  mm.append(el("span", "qstep still ink", failed ? U.failedTitle : U.refusedTitle),
    el("span", "qstep still", failed ? (job.down ? U.reasons.error : u.kind === "note" ? U.failedNote : U.failedBody) : job.words ?? U.failedBody));
  const act = el("div", "qact");
  const button = (text: string, on: () => void) => { const b = el("button", "", text); b.addEventListener("click", on); act.append(b); };
  // Edit brings what was sent back in its own field, for a refusal as well as a failure.
  const edit = (): void => {
    if (u.mealId === null) { drop(job); return; }
    if (u.body?.kind === "note") sentNote = { mealId: u.mealId, text: u.body.text };
    if (u.grams) sentGrams = { mealId: u.mealId, ...u.grams };
    drop(job);
    const to = u.kind === "note" ? "?fix" : u.grams ? `?item=${u.grams.index}` : "";
    location.hash = `#/meal/${encodeURIComponent(u.mealId)}${to}`;
  };
  if (failed && u.body !== null) button(homeCopyFor(lang).tryAgain, () => retry(job));
  if (u.kind !== "reread" && (failed || u.kind === "note" || u.grams)) button(mealCopyFor(lang).phoneEdit, edit);
  if (failed) button(U.discard, () => { drop(job); redrawScreen(); });
  else button(U.ok, () => { drop(job); redrawScreen(); });
  mm.append(act);
  row.append(th, mm);
  return row;
}

function rowEl(job: Job): HTMLElement {
  const Q = homeCopyFor(lang).queue;
  // The landing row arrives `qnew`, photo hidden until the flyer lands; any other row keeps `rise`.
  const row = el("div", `meal q ${job.flyFrom ? "qnew" : "rise"}`);
  const th = el("div", "qth");
  // A restored row has no photo bytes here: the veil alone, no broken image.
  if (job.thumb !== "") {
    const img = document.createElement("img");
    img.src = job.thumb;
    img.alt = "";
    if (job.flyFrom) img.style.opacity = "0";
    th.append(img);
  }
  const veil = el("i", "veil");
  veil.style.background = `rgba(23,25,28,${job.state === "refused" || job.state === "failed" ? ".55" : job.state === "question" ? ".35" : ".45"})`;
  th.append(veil);
  const mm = el("div", "mm");
  const step = (text: string, still = false, ink = false) => el("span", `qstep${still ? " still" : ""}${ink ? " ink" : ""}`, updateStepDisplay(text));
  const actions = (first: string, act: () => void): HTMLElement => {
    const a = el("div", "qact");
    const one = el("button", "", first);
    const two = el("button", "", Q.remove);
    one.addEventListener("click", act);
    two.addEventListener("click", () => remove(job));
    a.append(one, two);
    return a;
  };

  if (job.state === "reading" || job.state === "waiting") {
    ringInto(th, job);
    if (job.items.length > 0) mm.append(el("b", "", names(job.items)));
    else { const t = el("div", "qtitle"); t.append(skeleton("62%", "12px")); mm.append(t); }
    mm.append(job.state === "waiting" ? step(Q.waiting, true) : step(job.step === 1 ? Q.uploading : job.line ?? Q.uploading));
    if (job.items.length > 0) {
      const chips = el("div", "qchips");
      for (const i of job.items) chips.append(el("span", "", i.name));
      mm.append(chips);
    } else if (job.state === "reading") {
      // The board's third skeleton bar under the step line while the foods are not yet named.
      const extra = el("div", "qskl");
      extra.append(skeleton("48%", "8px"));
      mm.append(extra);
    }
    row.append(th, mm);
    if (job.state === "reading") {
      const kc = el("div", "qkc");
      kc.append(skeleton("40px", "14px"), skeleton("26px", "8px"));
      row.append(kc);
    }
    // A row being read opens the meal screen's queued view — `#/meal/<jobId>` (web/log-queue-meal).
    row.setAttribute("role", "link");
    row.tabIndex = 0;
    row.addEventListener("click", () => { location.hash = `#/meal/${encodeURIComponent(job.id)}`; });
    row.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); location.hash = `#/meal/${encodeURIComponent(job.id)}`; }
    });
    row.setAttribute("aria-busy", "true");
    return row;
  }
  if (job.state === "question") {
    th.append(glyph("?"));
    const kcal = kcalNumbers(lang)(job.kcal ?? 0);
    const pill = el("a", "qpill", Q.answer) as HTMLAnchorElement;
    pill.href = `#/meal/${encodeURIComponent(job.mealId!)}`;
    pill.addEventListener("click", () => drop(job));
    mm.append(el("b", "", names(job.items)), step(fill(Q.question, { kcal }), true), pill);
    const kc = el("div", "kc num", `≈${kcal}`);
    kc.append(el("small", "", UNIT_KCAL[lang]));
    row.append(th, mm, kc);
    return row;
  }
  th.append(glyph("!"));
  const refused = job.state === "refused";
  // A photo refused for no subscription goes again by itself after a purchase (`flushQueue`): the dock is the button.
  const waits = job.paywalled
    ? heldPhotoWords(payCopyFor(lang), { blocked: webDockBlocked(cachedProfile()), paid: false })
    : null;
  if (waits !== null) {
    const only = el("div", "qact waits");
    const gone = el("button", "", Q.remove);
    gone.addEventListener("click", () => remove(job));
    only.append(gone);
    mm.append(el("b", "", waits.title), ...(waits.note === null ? [] : [step(waits.note, true, true)]), only);
    row.append(th, mm);
    return row;
  }
  mm.append(
    el("b", "", refused ? Q.notMeal : job.down ? Q.downTitle : Q.unread),
    step(job.down ? Q.downNote : job.words !== null && !refused ? job.words : Q.nothingCounted, true, true),
    refused || job.photos.length === 0
      ? actions(Q.retake, () => { remove(job); location.hash = "#/log"; })
      : actions(homeCopyFor(lang).tryAgain, () => retry(job)),
  );
  row.append(th, mm);
  return row;
}

/** Today's queued rows, redrawn in place as the jobs move; empty when nothing is queued. */
export function queueEl(): HTMLElement {
  const box = el("div", "queue");
  const draw = () => {
    if (!box.isConnected && box.childElementCount > 0) { views.delete(draw); return; }
    box.replaceChildren(...photoJobs().map(rowEl));
    // A job still owed its landing move starts it here, where its slot now exists.
    for (const j of photoJobs()) {
      if (j.flyFrom !== null && !flying.has(j)) { flying.add(j); fly(j, box); }
    }
  };
  views.add(draw);
  draw();
  return box;
}

/** The chat on screen takes a drop into its composer: nothing is logged before Send (#1511). */
let composer: { layer: HTMLElement; take: (files: File[]) => void } | null = null;
export function dropsInto(layer: HTMLElement, take: (files: File[]) => void): void {
  composer = { layer, take };
}

/** A photo dropped anywhere on the page joins the queue (#1318); the overlay says it will. */
export function acceptDrops(): void {
  const Q = () => homeCopyFor(lang).queue;
  let overlay: HTMLElement | null = null;
  const hide = () => { overlay?.remove(); overlay = null; if (composer !== null) composer.layer.hidden = true; };
  const chat = () => composer?.layer.isConnected === true ? composer : null;
  const hasFiles = (e: DragEvent) => [...e.dataTransfer?.types ?? []].includes("Files");
  addEventListener("dragover", (e) => {
    if (!hasFiles(e) || document.querySelector(".drop")) return;
    e.preventDefault();
    const into = chat();
    if (into !== null) { into.layer.hidden = false; return; }
    if (overlay !== null) return;
    overlay = el("div", "qdrop");
    const inner = el("div", "");
    inner.append(el("b", "", Q().dropTitle), el("small", "", Q().dropSub));
    overlay.append(inner);
    document.body.append(overlay);
  });
  addEventListener("dragleave", (e) => { if (e.relatedTarget === null) hide(); });
  addEventListener("drop", (e) => {
    const into = hasFiles(e) ? chat() : null;
    if (overlay === null && into === null) return;
    e.preventDefault();
    hide();
    if (into !== null) { into.take([...e.dataTransfer!.files]); return; }
    const files = [...e.dataTransfer?.files ?? []];
    if (files.length === 0) return;
    void enqueue(files, { x: e.clientX, y: e.clientY, w: 0, h: 0 });
    if (location.hash !== "" && location.hash !== "#/") location.hash = "#/";
  });
}
