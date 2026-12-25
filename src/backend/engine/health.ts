// Health metrics imported from the user's phone, and the one thing they are allowed to change.
//
// The arithmetic that turns raw samples into days lives in `@eait/shared` and runs on the phone —
// see `health.ts` there for why. What lives HERE is the part that must not be client-side: the
// validation, the user scoping, and the single rule about when an imported weight may move the
// calorie target.
//
// ONE METRIC HAS AN EFFECT, AND IT IS WEIGHT. Activity, energy and sleep are stored and shown and
// change nothing. The activity multiplier already prices activity into TDEE, so adding active
// energy on top of it double-counts, inflates the target, and quietly erases the deficit the user
// asked for — and a target that also moved every day would be one nobody could plan against.
// `targets.ts` is untouched by this file.

import {
  HEALTH_RETENTION_DAYS, isAcceptableWeightKg, isCalendarDate, localDate, sanitizeHealthDay, windowStart,
  type HealthDay, type HealthDaysResponse, type HealthResponse, type HealthWorkout, type HealthWorkoutDay, type HealthWorkoutsResponse,
} from "@eait/shared";
import type { EngineDeps } from "./deps.ts";
import { evaluateMilestones } from "./milestones.ts";
import { profileView } from "./profile.ts";
import { mergedWeights, trustedWeights } from "./weights.ts";


// How far back a day may be dated and still be accepted, and the widest trend a client may read,
// are ONE bound: `windowStart(today, HEALTH_RETENTION_DAYS)`, so every day accepted is servable
// when it is accepted. The contract owns the number because the phone's first sync and the diary's
// window have to agree with it.

/**
 * Store a batch of days, and sync the weight if this batch carries a newer one.
 *
 * Returns null when the account has not onboarded. Health data is special-category and the basis
 * for holding it is the consent given at the end of onboarding; accepting it before then would be
 * storing it with no basis at all.
 *
 * `weightMeasuredAt` is when the newest weight reading was TAKEN, as the phone read it off the
 * sample. When a client does not send one, it is derived from the day's own date rather than from
 * the clock: a weight filed under 2026-03-10 was measured no later than the end of that day, and
 * deriving it that way means a stale batch replayed later can never beat a correction the user made
 * in the meantime. Falling back to `now()` would do exactly that.
 */
export async function recordHealthDays(
  deps: EngineDeps,
  userId: string,
  days: HealthDay[],
  weightMeasuredAt?: string,
  workoutDays?: HealthWorkoutDay[],
): Promise<HealthDaysResponse | null> {
  const profile = await deps.store.getProfile(userId);
  if (!profile || profile.onboarded_at === null) return null;

  // The storable window, computed once. A FUTURE date is refused rather than clamped: a phone with
  // a wrong clock is the usual cause, and filing today's steps under tomorrow makes the row wrong
  // when tomorrow actually arrives.
  const today = localDate(deps.config.timezone);
  // EXACTLY WHAT `healthTrend` SERVES. A first sync started at 23:59:58 reads five years and posts
  // five batches, and the server's `today` can roll over before one lands: the bound then moves a
  // day, and the phone's oldest day, which has just left the servable window, is dropped. Nothing
  // that could ever be shown is lost, and the short `accepted` is what `syncHealth` reads as a sync
  // to retry wide (`healthSyncLanded`).
  const oldest = windowStart(today, HEALTH_RETENTION_DAYS);

  // Every day is validated here, on the server. A metric outside its plausible range is nulled and
  // the rest of the day survives; a day with no usable date, nothing in it at all, or a date
  // outside the window is dropped whole. Answering 422 instead would make the phone retry a batch
  // that can never succeed.
  const clean: HealthDay[] = [];
  for (const day of days) {
    const ok = sanitizeHealthDay(day);
    if (!ok) continue;
    if (ok.date > today || ok.date < oldest) continue;
    clean.push(ok);
  }
  const cleanWorkouts = workoutDays === undefined
    ? undefined
    : cleanWorkoutDays(workoutDays, deps.config.timezone, oldest, today);
  if (clean.length === 0 && (cleanWorkouts === undefined || cleanWorkouts.length === 0)) {
    return { accepted: 0 };
  }

  await deps.store.putHealthDays(userId, clean, cleanWorkouts);
  await evaluateMilestones(deps, userId);

  // ── the one metric with an effect ──
  const newest = clean
    .filter((d) => d.weight_kg !== null)
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  if (!newest || !isAcceptableWeightKg(newest.weight_kg!)) return { accepted: clean.length };

  const measuredAt = measurementInstant(weightMeasuredAt, newest.date);
  if (!isNewerMeasurement(measuredAt, profile.weight_measured_at)) {
    return { accepted: clean.length };
  }
  // A weigh-in typed on the same day or later beats the import, as it does in `mergedWeights`
  // (ieat-app#1233: one bad scale sample replaced a typed 96kg with 70.2 and moved the plan).
  if ((await deps.store.weightsSince(userId, newest.date)).length > 0) {
    return { accepted: clean.length };
  }
  // A jump of over 10% from the reading before it is held: the next reading near it confirms it.
  const log = (await mergedWeights(deps, userId, "0001-01-01")).filter((w) => w.date <= newest.date);
  if (trustedWeights(log).at(-1)?.date !== newest.date) {
    return { accepted: clean.length };
  }

  await deps.store.patchProfile(userId, {
    weight_kg: newest.weight_kg,
    weight_measured_at: measuredAt,
  });

  // The fresh view, so the app's plan updates without a second round trip. A new weight is a new
  // calorie target, and the alternative is a screen showing the old one until something else
  // happens to refresh it.
  const view = await profileView(deps, userId);
  return { accepted: clean.length, ...(view ? { profile: view } : {}) };
}

const MAX_WORKOUTS_PER_DAY = 50;
const MAX_WORKOUT_MS = 24 * 60 * 60 * 1000;
const MAX_WORKOUT_KCAL = 20_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validate and reduce one request's workout lists.
 *
 * The list for a date is AUTHORITATIVE, so validation never repairs one workout into another shape:
 * what cannot be a workout is dropped before replacement, and what survives is the whole truth the
 * store writes. Two reductions happen here rather than in the store because they are product rules:
 * overlapping recordings of one effort collapse to the longer one, and only the fifty longest of
 * what remains are kept. The count is then simply the list's length, which is what keeps the badges
 * and the list from ever disagreeing.
 */
function cleanWorkoutDays(
  input: readonly HealthWorkoutDay[],
  zone: string,
  oldest: string,
  today: string,
): HealthWorkoutDay[] {
  const now = Date.now();
  const out: HealthWorkoutDay[] = [];
  for (const list of input) {
    if (typeof list !== "object" || list === null || !isCalendarDate(String(list.date)) || !Array.isArray(list.items)) continue;
    const date = String(list.date);
    if (date > today || date < oldest) continue;

    // The last occurrence of one id wins. Health edits the recording, and the primary key is the
    // id — keeping both would count one workout twice before overlap is even considered.
    const byId = new Map<string, { workout: HealthWorkout; ms: number; startMs: number; endMs: number; index: number }>();
    list.items.forEach((raw, index) => {
      const workout = cleanWorkout(raw, date, zone, oldest, today, now);
      if (workout) {
        const startMs = Date.parse(workout.start);
        const endMs = Date.parse(workout.end);
        byId.set(workout.id, { workout, ms: endMs - startMs, startMs, endMs, index });
      }
    });

    // Longest first is what makes "the longer survives" rather than "whichever came first survives".
    // An overlap of at least half the shorter recording is one effort recorded twice; anything less
    // is two workouts that merely touched.
    const kept: { workout: HealthWorkout; ms: number; startMs: number; endMs: number; index: number }[] = [];
    for (const candidate of [...byId.values()].sort((a, b) => b.ms - a.ms || a.index - b.index)) {
      // The reduction walks longest-first and a kept workout is never removed: a later candidate
      // is shorter, or no longer and later in the request. Once fifty are kept it therefore cannot
      // take a place in the fifty the cap below keeps, whether or not it is a duplicate. Stopping
      // here bounds the pairwise comparison at 50²/2 per day instead of letting one request's raw
      // item count square the work on the event loop.
      if (kept.length >= MAX_WORKOUTS_PER_DAY) break;
      const duplicate = kept.some((other) => {
        const overlap = Math.max(0, Math.min(candidate.endMs, other.endMs) - Math.max(candidate.startMs, other.startMs));
        return overlap * 2 >= Math.min(candidate.ms, other.ms);
      });
      if (!duplicate) kept.push(candidate);
    }

    // The cap is measured AFTER duplicate recordings are gone, and it keeps the longest. Ties stay
    // in request order so the reduction is deterministic rather than dependent on a map's mood.
    const items = [...kept]
      .sort((a, b) => b.ms - a.ms || a.index - b.index)
      .slice(0, MAX_WORKOUTS_PER_DAY)
      .map(({ workout }) => workout);
    // Only an explicit empty list empties a day. A non-empty list whose every item failed validation
    // is not evidence that Health is empty — usually it is the server's zone disagreeing with a
    // traveller's day — so it leaves what is stored alone.
    if (list.items.length > 0 && items.length === 0) continue;
    out.push({ date, items });
  }
  return out;
}

/** One workout, or null when it cannot be one. Calories are the only field repaired: out of range is unknown. */
function cleanWorkout(
  raw: unknown,
  date: string,
  zone: string,
  oldest: string,
  today: string,
  now: number,
): HealthWorkout | null {
  if (typeof raw !== "object" || raw === null) return null;
  const w = raw as Record<string, unknown>;
  if (typeof w.id !== "string" || !UUID.test(w.id)) return null;
  const id = w.id.toLowerCase();
  if (typeof w.kind !== "number" || !Number.isInteger(w.kind) || w.kind < 0 || w.kind > 2_147_483_647) return null;
  if (typeof w.start !== "string" || typeof w.end !== "string") return null;
  const start = Date.parse(w.start);
  const end = Date.parse(w.end);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  if (end <= start || end > now || end - start > MAX_WORKOUT_MS) return null;
  const startDate = localDate(zone, new Date(start));
  // The day key is not trusted because it was sent; it is trusted because the start instant,
  // computed in this server's zone, lands on it. That is also what makes an across-midnight workout
  // the day it started rather than the day it ended.
  if (startDate !== date || startDate > today || startDate < oldest) return null;
  if (typeof w.activeEnergy !== "boolean") return null;
  const kcal = typeof w.kcal === "number" && Number.isFinite(w.kcal) && w.kcal >= 0 && w.kcal <= MAX_WORKOUT_KCAL
    ? w.kcal
    : null;
  return {
    id, kind: w.kind, start: new Date(start).toISOString(), end: new Date(end).toISOString(),
    kcal, activeEnergy: w.activeEnergy,
  };
}

/** The stored workout lists, grouped newest day first. Null when not onboarded. */
export async function healthWorkouts(
  deps: EngineDeps,
  userId: string,
  days: number,
): Promise<HealthWorkoutsResponse | null> {
  const profile = await deps.store.getProfile(userId);
  if (!profile || profile.onboarded_at === null) return null;

  const window = Math.max(1, Math.min(HEALTH_RETENTION_DAYS, Math.floor(days) || 1));
  const since = windowStart(localDate(deps.config.timezone), window);
  const rows = await deps.store.healthWorkoutsSince(userId, since);
  const byDate = new Map<string, HealthWorkout[]>();
  for (const { date: _date, ...workout } of rows) {
    const items = byDate.get(_date) ?? [];
    items.push(workout);
    byDate.set(_date, items);
  }
  return {
    workouts: [...byDate.entries()]
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([date, items]) => ({ date, items })),
  };
}

/**
 * Delete every stored day that has aged out of the retention window. Returns how many went.
 *
 * THE SAME BOUND `recordHealthDays` REFUSES ON, computed here so there is one expression rather
 * than two — a sweep with its own idea of the window is one that eventually deletes a day the
 * trend still serves. It reads no account: retention belongs to the data, and a sweep that walked
 * users would skip the dormant ones, whose health is the least defensible of all to keep holding.
 *
 * Nothing servable is lost, because every read is already inside this window (`healthTrend`). What
 * this changes is what is KEPT: until it existed only the INGEST bound enforced the number, so a
 * day accepted five years ago simply stayed, and `HEALTH_RETENTION_DAYS` described a limit that
 * held for what the product would show and not for what the database held (#562). Health data is
 * special-category and the basis for holding it is one consent given at onboarding; that basis
 * covers what the product serves, and holding more than that is a decision nobody made.
 *
 * Called at startup and once a day after that (`index.ts`). It is idempotent and cheap when there
 * is nothing to delete, so a run that overlaps another, or a process that restarts hourly, costs
 * nothing but the statement.
 */
export async function pruneAgedHealthDays(deps: EngineDeps): Promise<number> {
  const oldest = windowStart(localDate(deps.config.timezone), HEALTH_RETENTION_DAYS);
  return await deps.store.pruneHealthDaysBefore(oldest);
}

/** The trend this account has stored. Scoped, most recent first. Null when not onboarded. */
export async function healthTrend(
  deps: EngineDeps,
  userId: string,
  days: number,
): Promise<HealthResponse | null> {
  const profile = await deps.store.getProfile(userId);
  if (!profile || profile.onboarded_at === null) return null;

  const window = Math.max(1, Math.min(HEALTH_RETENTION_DAYS, Math.floor(days) || 1));
  const since = windowStart(localDate(deps.config.timezone), window);
  return { days: await deps.store.healthDaysSince(userId, since) };
}

/**
 * When the newest weight was measured, as far as this server is willing to believe.
 *
 * THE CLIENT DOES NOT GET TO STAMP THE FUTURE. `weightMeasuredAt` is read off a sample by the
 * phone, and the phone's clock is the phone's business — a device running a year fast, or a client
 * that simply says so, would otherwise write a stamp that beats every honest measurement after it.
 * The user's own manual edit would still land (that path stamps `now()` unconditionally), but every
 * subsequent Apple Health weight would lose the comparison and be dropped, silently, for as long as
 * the fabricated stamp stayed in the future. A measurement cannot have been taken later than now,
 * so anything ahead of now is held to now.
 *
 * A stamp that is not a time at all falls back to the day's own end, exactly as a missing one does.
 * Treating it as "no newer measurement" instead would throw the weight away over a malformed field
 * that carries no information either way.
 *
 * The fallback is deliberately not the local end of day: it is only ever compared against another
 * stored instant, and being at most a few hours generous on a path the shipped client never takes
 * is not worth a second zone computation that could itself be wrong.
 */
function measurementInstant(claimed: string | undefined, date: string): string {
  const claimedAt = claimed === undefined ? Number.NaN : Date.parse(claimed);
  // The end of the day the reading is filed under. Clamped by the same rule, which only ever bites
  // for TODAY: an older day's end is already in the past, so the anti-replay property survives.
  const at = Number.isNaN(claimedAt) ? Date.parse(`${date}T23:59:59.999Z`) : claimedAt;

  const now = Date.now();
  return new Date(Math.min(at, now)).toISOString();
}

/** True when `incoming` is strictly newer. An unknown existing time loses — anything beats nothing. */
function isNewerMeasurement(incoming: string, existing: string | null): boolean {
  const at = Date.parse(incoming);
  if (Number.isNaN(at)) return false;
  if (existing === null) return true;
  const prev = Date.parse(existing);
  return Number.isNaN(prev) || at > prev;
}
