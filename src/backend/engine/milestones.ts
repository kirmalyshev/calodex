// Milestones (ieat-app#1395): which badges an account has earned.
//
// The rule is `shared/milestones.ts` (`evaluate`, pure); this gathers the rows and writes down what
// was earned. Badges are recomputed from the whole log after every meal and weight write — never
// incremented — so a badge is never decided from numbers that have since changed, and an earned
// one stays earned because `earnMilestones` only ever inserts.

import {
  BADGES, BADGE_IDS, CLOSED_DAY_BADGE_IDS, dayHealthScore, evaluate, explainTargets, forgivingStreak, goalBadgeDays, localDate, localTime,
  type MilestoneMeal, type MilestonesResponse,
} from "@eait/shared";
import type { EngineDeps } from "./deps.ts";
import { dayLedger, judgedOn } from "./day-ledger.ts";
import { mergedWeights, trustedWeights } from "./weights.ts";

/** Everything `evaluate` needs, read once. Null when the account has no profile to take a target from. */
async function gather(deps: EngineDeps, userId: string) {
  const profile = await deps.store.getProfile(userId);
  if (!profile) return null;
  const today = localDate(deps.config.timezone);
  const { floorKcal } = explainTargets(profile).basis;
  const [on, rows, weights, health] = await Promise.all([
    dayLedger(deps, userId, profile, "0001-01-02"),
    deps.store.milestoneMeals(userId),
    mergedWeights(deps, userId, "0001-01-01").then(trustedWeights),
    deps.store.healthDaysSince(userId, "0001-01-01"),
  ]);
  const food = rows.filter((r) => r.meal.isFood).map((r) => ({ ...r, meal: judgedOn(on(r.meal.date), profile, r.meal) }));
  const meals: MilestoneMeal[] = food.map(({ meal, createdAt }) => {
    const at = new Date(createdAt);
    // Read where it was logged: after travel, today's zone would turn an evening meal into a night one.
    const zone = meal.logged_zone ?? deps.instanceZone ?? deps.config.timezone;
    return {
      date: meal.date,
      createdDate: localDate(zone, at),
      createdHour: Number(localTime(zone, at).slice(0, 2)) % 24,
      kcal: meal.kcal,
      nameEn: meal.items.flatMap((i) => (i.name_en ? [i.name_en] : [])),
      healthScore: null,
    };
  });
  const byDate = new Map<string, typeof food>();
  for (const r of food) byDate.set(r.meal.date, [...(byDate.get(r.meal.date) ?? []), r]);
  const dayScores = new Map<string, number | null>();
  for (const [d, list] of byDate) dayScores.set(d, dayHealthScore(list.map((r) => r.meal)));
  // The streak is `forgivingStreak` (#574), the same read `DaysResponse` makes, over the whole log.
  const kcalByDate = new Map<string, number>();
  for (const r of food) if (r.meal.date <= today) kcalByDate.set(r.meal.date, (kcalByDate.get(r.meal.date) ?? 0) + r.meal.kcal);
  const { streak, longest } = forgivingStreak(kcalByDate, today, floorKcal);
  return {
    streak,
    inputs: {
      today,
      floorKcal,
      targetByDate: new Map([...kcalByDate.keys()].map((d) => [d, on(d).calories.target])),
      streakLongest: longest,
      meals,
      weights: weights.map((w) => ({ date: w.date, kg: w.kg })),
      workouts: health.flatMap((h) => (h.workouts ? [{ date: h.date, count: h.workouts }] : [])),
      dayScores,
      focusCompleted: food.filter((r) => r.meal.focus?.completed === true).length,
    },
  };
}

/**
 * Recompute and record. Called after every meal write and every weight write; never a reason for
 * that write to fail — a badge missed here is earned by the next write, since it is recomputed
 * from the log, so a failure is a log line.
 *
 * A WRITE never awards a closed-day badge (Kirill, 18 Dec 13:41, calodex_app#4591): one popping
 * off the back of a plate reads as the meal's reward, and it is neither — the day it belongs to
 * ended before the write began. Those are `evaluateClosedDayBadgesOnce`'s, at the first open of
 * a new day. Everything else is the moment it is earned, and stays the write's.
 */
export async function evaluateMilestones(deps: EngineDeps, userId: string, includeClosedDay = false): Promise<boolean> {
  if (!deps.config.milestonesEnabled) return false;
  try {
    const g = await gather(deps, userId);
    if (!g) return true; // no profile to take a target from: nothing to award, nothing to retry
    const have = new Set((await deps.store.getMilestones(userId)).map((r) => r.badge_id));
    const fresh = evaluate(g.inputs).filter((id) => !have.has(id) && (includeClosedDay || !CLOSED_DAY_BADGE_IDS.has(id)));
    if (fresh.length > 0) await deps.store.earnMilestones(userId, fresh, new Date().toISOString());
    return true;
  } catch (e) {
    console.error(`[eait] milestones not evaluated: ${(e as Error)?.message ?? e}`);
    return false;
  }
}

/**
 * The closed-day badges' morning moment (#4591): the first open of a new day, and only it. Runs
 * from the two reads an app open always makes (`week`, `milestones`), at most once per account per
 * local day — a meal backfilled after the morning's open earns its badge at the NEXT morning's
 * open, never off the write. The stamp is written after the evaluation it throttles, so a crash
 * in the gap costs nothing: the next read simply evaluates again.
 */
export async function evaluateClosedDayBadgesOnce(deps: EngineDeps, userId: string): Promise<void> {
  if (!deps.config.milestonesEnabled) return;
  const today = localDate(deps.config.timezone);
  const stamped = await deps.store.closedDayEvaluatedOn(userId);
  if (stamped !== null && stamped >= today) return;
  // Stamped only when the evaluation actually ran: a gather that throws is a log line and costs
  // nothing, because the next read simply evaluates again rather than a full day later.
  if (await evaluateMilestones(deps, userId, true)) await deps.store.stampClosedDayEvaluated(userId, today);
}

/** Earned and not yet seen, oldest first. Empty while the flag is off. */
export async function unseenBadges(deps: EngineDeps, userId: string): Promise<string[]> {
  if (!deps.config.milestonesEnabled) return [];
  return (await deps.store.getMilestones(userId)).filter((r) => r.seen_at === null).map((r) => r.badge_id);
}

/** `GET /v1/milestones`. Null when the account has no profile — a 403 at the surface. */
export async function milestones(deps: EngineDeps, userId: string): Promise<MilestonesResponse | null> {
  await evaluateClosedDayBadgesOnce(deps, userId);
  const g = await gather(deps, userId);
  if (!g) return null;
  const earned = await deps.store.getMilestones(userId);
  const at = new Map(earned.map((r) => [r.badge_id, r.earned_at]));
  const goalDays = goalBadgeDays(g.inputs);
  return {
    streak: g.streak,
    streakLongest: Math.max(g.inputs.streakLongest, g.streak),
    badges: BADGES.map((b) => {
      const goalDate = goalDays.get(b.id);
      return { id: b.id, earnedAt: at.get(b.id) ?? null, ...(goalDate !== undefined ? { goalDate } : {}) };
    }),
    unseen: earned.filter((r) => r.seen_at === null).map((r) => r.badge_id),
  };
}

/** `POST /v1/milestones/seen`. Ids outside the wall are dropped; the store ignores the unearned. */
export async function markSeen(deps: EngineDeps, userId: string, ids: string[]): Promise<MilestonesResponse | null> {
  await deps.store.seeMilestones(userId, ids.filter((id) => BADGE_IDS.has(id)), new Date().toISOString());
  return milestones(deps, userId);
}
