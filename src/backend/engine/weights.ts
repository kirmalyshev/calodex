// The weigh-in log — the Progress chart's data and the goal bar's arc (#84).
//
// One person's weight arrives by two doors: `health_days.weight_kg` is what the phone's health
// store synced, and the `weights` table is what she TYPED (`PATCH /v1/profile`). The merged log is
// one entry per date — a typed correction is the user's own word for that day and beats the
// imported reading, which is also the tie the goal bar's `start` needs: on the onboarding day the
// PATCH's row stands over whatever the scale reported that morning.
//
// No client does any of this: not the merge, not the range's start date (the server computes it
// from `range` in the account's zone), and not the goal arithmetic (`projectGoal`, on the stored
// plan — the projection a client derived would disagree with the plan the same screen shows).

import {
  bmi, bmiRange, dateMinusMonths, explainTargets, localDate, projectGoal, projectionMonth, windowStart,
  type PlanProjection, type Profile, type TargetOutcome, type WeightEntry, type WeightChanges, type WeightsResponse,
  type WeightRange,
} from "@eait/shared";
import type { EngineDeps } from "./deps.ts";
import { evaluateMilestones } from "./milestones.ts";

/**
 * The lowest date `range` reaches. Computed HERE, in the server's zone: "6M" is six calendar
 * months — with the day clamped rather than rolled, the way `dateMinusMonths` spells it — and
 * `all` is the whole log, which nothing older than year one can precede.
 */
function rangeStart(range: WeightRange, today: string): string {
  switch (range) {
    case "90D": return windowStart(today, 90);
    case "6M": return dateMinusMonths(today, 6);
    case "1Y": return dateMinusMonths(today, 12);
    case "all": return "0001-01-01";
  }
}

/**
 * Both halves of the weigh-in log, merged to one entry per date, oldest first — chart order, the
 * order `weightChart` reads its endpoints off.
 *
 * The manual row wins a shared date: it is what the user TYPED, and a typed correction of an
 * imported reading is the correction, not a duplicate. Health rows with no weight carry nothing.
 */
export async function mergedWeights(
  deps: EngineDeps,
  userId: string,
  since: string,
): Promise<WeightEntry[]> {
  const [manual, health] = await Promise.all([
    deps.store.weightsSince(userId, since),
    deps.store.healthDaysSince(userId, since),
  ]);
  const byDate = new Map<string, WeightEntry>();
  for (const d of health) {
    if (d.weight_kg !== null) byDate.set(d.date, { date: d.date, kg: d.weight_kg, source: "health" });
  }
  for (const w of manual) byDate.set(w.date, { date: w.date, kg: w.kg, source: "manual" });
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** A scale reading this share away from the weight before it is a suspect until the next one confirms it. */
const MAX_WEIGHT_JUMP = 0.1;

/**
 * The log without unconfirmed scale jumps (ieat-app#1233): what the plan and the badges may read,
 * so one bad sample moves neither (calodex_app#4899). A typed weight is always the person's word.
 */
export function trustedWeights(log: readonly WeightEntry[]): WeightEntry[] {
  const near = (a: WeightEntry | undefined, b: WeightEntry | undefined) =>
    a !== undefined && b !== undefined && Math.abs(a.kg - b.kg) <= b.kg * MAX_WEIGHT_JUMP;
  const out: WeightEntry[] = [];
  log.forEach((w, i) => {
    if (w.source === "manual" || out.length === 0 || near(w, out.at(-1)) || near(w, log[i - 1]) || near(w, log[i + 1])) out.push(w);
  });
  return out;
}

/**
 * `GET /v1/weights`. Null when the account has no profile — the surface turns that into a 403.
 *
 * `typedOnly` is for a reader the person never gave Apple Health to (#1180): imported readings are
 * dropped BEFORE anything is derived, so no change or projection can give one away. The profile's own
 * weight may be an imported one too, so the newest typed one stands in for it, and with nothing typed
 * there is no projection and no BMI.
 */
export async function weights(
  deps: EngineDeps,
  userId: string,
  range: WeightRange,
  opts: { typedOnly?: boolean } = {},
): Promise<WeightsResponse | null> {
  const stored = await deps.store.getProfile(userId);
  if (!stored) return null;
  const zone = deps.config.timezone;
  const since = rangeStart(range, localDate(zone));
  // The whole log, read once: the range slice is a filter on it, the projection's `currentKg` is
  // its newest entry, and the BMI is that same newest weigh-in — three answers, one scan.
  const log = (await mergedWeights(deps, userId, rangeStart("all", "")))
    .filter((e) => !opts.typedOnly || e.source === "manual");
  // The rate follows from the weight whenever the cap or the floor holds it down, so it takes the typed one.
  const profile = opts.typedOnly ? { ...stored, weight_kg: log.at(-1)?.kg ?? null } : stored;
  const outcome = explainTargets(profile);
  const nothingToSay = opts.typedOnly === true && log.length === 0;
  const value = nothingToSay ? null : bmi(log.at(-1)?.kg ?? profile.weight_kg, profile.height_cm);
  return {
    weights: log.filter((e) => e.date >= since),
    // The newest weigh-in whatever the range cut — the card's current figure and its
    // none-in-range state read this, the trend's endpoints read the filtered list.
    latest: log.at(-1) ?? null,
    changes: weightChanges(log, localDate(zone)),
    projection: nothingToSay ? null : planProjection(profile, outcome, log, zone),
    bmi: value === null ? null : { value, range: bmiRange(value) },
  };
}

/** Signed kg between the newest weigh-in and the last one on or before `days` ago; null with nothing older. */
export function weightChanges(log: WeightEntry[], today: string): WeightChanges {
  const now = log.at(-1);
  const vs = (days: number | null): number | null => {
    if (!now) return null;
    const cutoff = days === null ? null : windowStart(today, days + 1);
    const then = cutoff === null ? log[0]! : [...log].reverse().find((e) => e.date <= cutoff);
    if (!then || then.date >= now.date) return null;
    return Math.round((now.kg - then.kg) * 10) / 10;
  };
  return { d3: vs(3), d7: vs(7), d14: vs(14), d30: vs(30), d90: vs(90), all: vs(null) };
}

/**
 * The user's own weigh-in of a day, corrected (`kg` given) or removed (`kg` null). False where the
 * day holds no manual weigh-in: Apple Health's are read-only.
 */
export async function changeWeighIn(deps: EngineDeps, userId: string, date: string, kg: number | null): Promise<boolean> {
  const own = (await deps.store.weightsSince(userId, date)).some((w) => w.date === date);
  if (!own) return false;
  const newest = (await newestWeighIn(deps, userId))?.date;
  if (kg === null) await deps.store.deleteWeight(userId, date);
  else await deps.store.putWeight(userId, date, kg);
  // An older one never moves the profile.
  if (date === newest) await followNewestWeighIn(deps, userId);
  return true;
}

/**
 * The day a weight typed now belongs to: today, or the log's newest day when that is later. The
 * account's day can move back (a flight west; `/start` dates by the server's zone, the browser by its
 * own), and what was typed last must not be filed behind what was typed before it (calodex_app#4899).
 */
export async function typedWeightDate(deps: EngineDeps, userId: string): Promise<string> {
  const today = localDate(deps.config.timezone);
  const newest = (await mergedWeights(deps, userId, today)).at(-1)?.date;
  return newest !== undefined && newest > today ? newest : today;
}

/** The newest weigh-in the plan may follow, typed or imported. */
export const newestWeighIn = async (deps: EngineDeps, userId: string): Promise<WeightEntry | null> =>
  trustedWeights(await mergedWeights(deps, userId, rangeStart("all", ""))).at(-1) ?? null;

/**
 * Logging a weight sets `profile.weight_kg` to it (PATCH /v1/profile), so the profile follows the
 * NEWEST weigh-in: when that one changes, it is re-derived from the log the same way, and the plan
 * and targets keep agreeing with the list. With nothing left the profile keeps its last weight —
 * the targets need one.
 */
export async function followNewestWeighIn(deps: EngineDeps, userId: string): Promise<void> {
  const latest = await newestWeighIn(deps, userId);
  if (!latest) return;
  const today = localDate(deps.config.timezone);
  await deps.store.patchProfile(userId, {
    weight_kg: latest.kg,
    weight_measured_at: latest.date >= today ? new Date().toISOString() : `${latest.date}T12:00:00.000Z`,
  });
  await evaluateMilestones(deps, userId);
}

/**
 * `WeightsResponse.projection` — the goal arc the Progress bar draws, or null where no honest one
 * exists.
 *
 * `currentKg` is the NEWEST weigh-in in the merged log — where she actually is — not the profile's
 * stored `weight_kg`, which is what the plan was computed on and stops being "now" the moment a
 * newer scale reading lands. `startKg` is where the plan STARTED: the earliest weigh-in dated on
 * or after `onboarded_at`, so a health backfill predating the account never claims the slot; with
 * none that recent it is the earliest logged at all, and with none at all it is `currentKg`.
 * One re-anchor (`ieat-app#1486`): when the newest weigh-in sits FURTHER from the target than that
 * start — an account that gained back over the start of a lose plan, or fell under a gain one's —
 * the arc begins there instead. "74 → 68 · 0kg down · 25 to go" is three numbers describing two
 * different journeys; the card's headline, "down" and "to go" must agree on ONE start, and the
 * honest one is where she is.
 *
 * `projectGoal` runs on the plan as STORED — `basis` is `explainTargets(profile)`'s own, so the
 * rate it projects is the rate the displayed plan actually imposes — with only the current weight
 * substituted. The month's wording is the account's language, not the server's.
 */
function planProjection(
  profile: Profile,
  outcome: TargetOutcome,
  log: WeightEntry[],
  zone: string,
): PlanProjection | null {
  const currentKg = log.length > 0 ? log[log.length - 1]!.kg : profile.weight_kg;
  if (currentKg === null) return null;

  const onboardedDate = profile.onboarded_at === null
    ? null
    : localDate(zone, new Date(profile.onboarded_at));
  const afterOnboarding = onboardedDate === null ? [] : log.filter((e) => e.date >= onboardedDate);
  const planStartKg = (afterOnboarding[0] ?? log[0])?.kg ?? currentKg;

  const goal = projectGoal({ ...profile, weight_kg: currentKg }, outcome.basis);
  if (goal === null) return null;
  const targetKg = profile.target_weight_kg!; // projectGoal's null covers its absence
  // The re-anchor the comment above names: `current` on the far side of `start` from `target`
  // means the plan's start is behind her, and the bar's left edge is where she stands.
  const startKg = Math.sign(planStartKg - currentKg) === Math.sign(targetKg - planStartKg)
    ? currentKg
    : planStartKg;
  return {
    startKg,
    currentKg,
    targetKg,
    weeks: goal.weeks,
    kgPerWeek: goal.kgPerWeek,
    month: projectionMonth(new Date(), goal.weeks, profile.lang),
    beyondHorizon: goal.beyondHorizon,
  };
}
