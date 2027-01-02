// The diary reads — one day, the (deprecated) rolling window, and the `from`/`to` range the
// Register P boards draw: Home's week strip, Progress's "This week" bars, and the streak.

import { evaluateClosedDayBadgesOnce, unseenBadges } from "./milestones.ts";
import { workoutDayMinutes,
  dateMinus, dayHealthScore, mealFingerprint, mealHasNutrition, weekAverage, weekStart, forgivingStreak, DIARY_WINDOW_DAYS, explainTargets, localDate, localTime, microGoals, verdictInlineText,
  verdictLabels, windowStart,
  type AverageResponse, type DayResponse, type DiaryDay, type DiaryFingerprintsResponse, type DaysResponse, type IntakeDay, type MealDatesResponse, type MealFingerprint,
} from "@eait/shared";
import type { EngineDeps } from "./deps.ts";
import { sumTotals } from "./meals.ts";
import { checkCaps } from "./caps.ts";
import { dayGoal, dayLedger, judged } from "./day-ledger.ts";

/**
 * Longest window the week view will return.
 *
 * Re-exported from the contract rather than declared here, because the app is TOLD this number —
 * `Limits.diaryWindowDays` — so the diary's date picker knows where its marks stop being real.
 * It bounds the MARKS and not the days: `day` below answers for any date, and the picker offers
 * every past one. Two copies of a bound one side enforces and the other draws is a picker that
 * claims "nothing logged" about days this query never covered.
 *
 * DEPRECATED (#103) with the route it bounds — kept for the App Store binary in the field. New
 * work reads the `from`/`to` range below.
 */
export const MAX_WINDOW_DAYS = DIARY_WINDOW_DAYS;

/** One day. Null when the user has no profile — the surface turns that into a 403. */
export async function day(
  deps: EngineDeps,
  userId: string,
  date?: string,
): Promise<DayResponse | null> {
  const profile = await deps.store.getProfile(userId);
  if (!profile) return null;
  const on = date ?? localDate(deps.config.timezone);
  // NEWEST FIRST BY THE CLOCK TIME EACH ROW SHOWS, not by the instant it was logged. The two agree
  // for a meal logged on its own day, and disagree for one that was not: "I had ramen yesterday"
  // typed at 09:00, or a meal moved to another day, keeps the instant it was logged — so ordering
  // by instant would interleave those. A tie on the shown minute falls to the meal's ts, newest
  // first as well.
  const meals = (await judged(deps, userId, await deps.store.mealsForDate(userId, on)))
    .map((m) => ({ m, at: localTime(m.logged_zone ?? deps.config.timezone, new Date(m.ts)) }))
    .sort((a, b) => (a.at > b.at ? -1 : a.at < b.at ? 1 : a.m.ts > b.m.ts ? -1 : a.m.ts < b.m.ts ? 1 : 0))
    .map(({ m }) => m)
    // The row's own words, worded HERE — the web bundle carries no i18n catalog, so a meal's
    // verdict reaches the page already composed ("calories high · saturated fat high", "" when
    // every verdict is on plan) and the pills as {dimension, tone, label}.
    .map((m) => ({ ...m, verdictInline: verdictInlineText(m.verdicts, profile.lang), verdictLabels: verdictLabels(m.verdicts, profile.lang) }));
  // A question is a chip that, tapped, is a billed correction. `mayAsk` judged that once, when the
  // meal was logged; it is judged again when the row is served (#2695), so a lapsed account is not
  // offered a chip that answers 402.
  if (meals.some((m) => m.question) && (await checkCaps(deps, userId, localDate(deps.config.timezone), "text"))) {
    for (const m of meals) m.question = null;
  }
  const totals = sumTotals(meals);
  const [ledger, workoutRows] = await Promise.all([
    dayLedger(deps, userId, profile, on),
    deps.store.healthWorkoutsForDate(userId, on),
  ]);
  const todayLedger = ledger(on, totals);
  const { calories, targets } = todayLedger;
  const durations = workoutRows.map((w) => Date.parse(w.end) - Date.parse(w.start));
  const longest = durations.reduce((best, ms, i) => ms > durations[best]! ? i : best, 0);
  return {
    date: on, meals, totals, targets, calories, goals: microGoals(profile, targets),
    workouts: workoutRows.length === 0 ? null : {
      minutes: workoutDayMinutes(workoutRows),
      kind: workoutRows[longest]!.kind,
    },
    goal: dayGoal(todayLedger),
    // The day's score is the kcal-weighted mean of the meals' own — the store attached those on
    // the read, so a meal nobody scored leaves this null rather than a six nobody earned.
    healthScore: dayHealthScore(meals),
  };
}

/**
 * DEPRECATED (#103). The rolling per-day totals the old picker and health screen read — days that
 * have meals, newest first, over the last `days` days. The range read below supersedes it.
 */
export async function week(
  deps: EngineDeps,
  userId: string,
  days: number,
): Promise<IntakeDay[] | null> {
  const profile = await deps.store.getProfile(userId);
  if (!profile) return null;
  const today = localDate(deps.config.timezone);
  const since = windowStart(today, days);
  const on = await dayLedger(deps, userId, profile, since);
  return (await deps.store.totalsSince(userId, since)).map((d) => ({ ...d, calories: on(d.date, d).calories }));
}

/**
 * The range read (#84): every calendar day of `[from, to]` — logged days carrying their kcal,
 * empty past days zeroed, future days null, each against its own target — the account's logged-day
 * streak, and the plan's calories sent once.
 *
 * Two reads of the same rows. The page fills `[from, to]` one row per day because the strip draws
 * a day whether or not it has meals; the forgiving streak (`forgivingStreak`, floor from
 * `explainTargets`) walks the same list from its first day to today, so the store is asked for the
 * whole diary horizon and the answer is computed here rather than by any client counting days itself.
 *
 * THE WINDOW ASKED FOR IS THE WHOLE HORIZON, not `[from, to]`: a run can be older than the strip
 * being drawn, and a streak that stopped answering at `from` would say 7 to somebody on day 40.
 * `totalsSince` returns only days that have meals, which is also exactly the set the streak walks
 * — "a day with nothing produces NO ROW" is a missed day to the streak, not a zero it was told.
 */
export async function days(
  deps: EngineDeps,
  userId: string,
  from: string,
  to: string,
): Promise<DaysResponse | null> {
  const profile = await deps.store.getProfile(userId);
  if (!profile) return null;
  const zone = deps.config.timezone;
  const today = localDate(zone);
  const { planKcal: targetKcal, floorKcal: floor } = explainTargets(profile).basis;

  const [rows, on] = await Promise.all([
    deps.store.totalsSince(userId, windowStart(today, DIARY_WINDOW_DAYS)),
    dayLedger(deps, userId, profile, from),
  ]);
  const totals = new Map(rows.filter((r) => r.date <= to && r.date >= from).map((r) => [r.date, r]));

  // Dates only: a meal's `date` is already the account's zone, so one logged past local midnight
  // belongs to the day the user is in, which is the boundary this must not get wrong.
  const read = forgivingStreak(new Map(rows.filter((r) => r.date <= today).map((r) => [r.date, r.kcal])), today, floor);

  // Days before the account's first meal are not missed, they are not yet a streak's to judge.
  const first = rows.reduce<string | null>((m, r) => (r.date <= today && (m === null || r.date < m) ? r.date : m), null);

  const out: DiaryDay[] = [];
  for (let d = from; d <= to; d = dateMinus(d, -1)) {
    const future = d > today;
    const row = totals.get(d);
    const calories = future ? null : on(d, row).calories;
    out.push({
      date: d,
      when: d === today ? "today" : future ? "future" : "past",
      logged: !future && row !== undefined,
      kcal: calories?.eaten ?? null,
      calories,
      streak: future ? null : read.marks.get(d) ?? (d === today ? "pending" : first !== null && d > first ? "missed" : null),
      underFloor: !future && row !== undefined && row.kcal < floor,
    });
  }

  // The closed-day badges' morning moment (#4591): Home is the open of the app, so this read is
  // one of the two the morning evaluation hangs off. At most once a day — the stamp decides.
  await evaluateClosedDayBadgesOnce(deps, userId);
  return {
    days: out, targetKcal, streak: read.streak, streakLongest: read.longest, streakState: read.state, streakEndedAt: read.endedAt, floorKcal: floor,
    unseenBadges: await unseenBadges(deps, userId),
  };
}

export async function diaryFingerprints(deps: EngineDeps, userId: string): Promise<DiaryFingerprintsResponse | null> {
  const profile = await deps.store.getProfile(userId);
  if (!profile) return null;
  const today = localDate(deps.config.timezone);
  const oldest = dateMinus(today, 7);
  const days: Record<string, MealFingerprint[]> = {};
  for (let back = 7; back >= 0; back--) days[dateMinus(today, back)] = [];
  for (const row of await deps.store.mealMirrorRows(userId, oldest, today)) {
    if (mealHasNutrition(row)) days[row.date]?.push({ id: row.id, h: mealFingerprint(row) });
  }
  return { today, days };
}

/**
 * Which day each asked meal sits on NOW, by id (#1543) — the reconciliation question
 * `diaryFingerprints`' eight days cannot answer: a meal moved between devices lands outside any
 * fixed window, so "absent from the window" never meant "deleted". Every asked id is a key and
 * `null` is the answer for one the caller does not hold — deleted and never-mine read identically,
 * which is the scoping rule and not a loss.
 *
 * Read only: no badges, no writes, nothing billed. Ids are compared in lower case and answered as
 * asked — an upper-case id arrives and leaves as its own key.
 */
export async function mealDates(deps: EngineDeps, userId: string, ids: string[]): Promise<MealDatesResponse | null> {
  // Meals BEFORE the profile: a sign-in merge landing between the reads then answers 403 rather
  // than 200 with `null` for meals that moved to the surviving account.
  const found = new Map((await deps.store.mealDates(userId, ids)).map((row) => [row.id, row.date]));
  const profile = await deps.store.getProfile(userId);
  if (!profile) return null;
  const dates: Record<string, string | null> = {};
  for (const id of ids) dates[id] = found.get(id.toLowerCase()) ?? null;
  return { dates };
}

/**
 * One week's daily average and energy (#893): the Monday-to-Sunday week `week` weeks back, read as
 * `weekAverage` reads it. The rows are the diary's own totals (days with meals only) and Apple
 * Health's active energy; burned rests on the plan's BMR, so it is as present as the plan's basis.
 */
export async function average(deps: EngineDeps, userId: string, week: number): Promise<AverageResponse | null> {
  const profile = await deps.store.getProfile(userId);
  if (!profile) return null;
  const today = localDate(deps.config.timezone);
  const from = dateMinus(weekStart(today), 7 * week);
  const to = dateMinus(from, -6);
  const { basis } = explainTargets(profile);
  const [on, totals, health] = await Promise.all([
    dayLedger(deps, userId, profile, from),
    deps.store.totalsSince(userId, from),
    deps.store.healthDaysSince(userId, from),
  ]);
  const active = new Map<string, number>();
  for (const h of health) if (h.date <= to && h.active_kcal !== null) active.set(h.date, h.active_kcal);
  return weekAverage({
    from, today, week, planKcal: basis.planKcal, bmr: basis.bmr,
    totals: totals.filter((t) => t.date >= from && t.date <= to).map((t) => ({ ...t, kcal: on(t.date, t).calories.eaten })), active,
  });
}
