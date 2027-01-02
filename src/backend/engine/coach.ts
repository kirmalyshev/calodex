// The coach: Calodex answering a question, with the user's data behind tools.
//
// The router decided the message was a question (`handleText`); this builds what the agent needs
// and runs it. THE TOOLS ARE BUILT HERE, AS CLOSURES OVER ONE USER ID, so the port that runs the
// loop never sees an account and cannot reach a row on its own — the same rule every store read
// follows, kept where the model is closest to the data. A tool that could take a user id from
// the model would be the one place in this codebase a model output chose whose rows to read.

import {
  HEALTH_FIELDS, isCalendarDate, isCoachNutrient, localTime, projectGoal,
  projectionMonth, windowStart, workoutMinutes, workoutName,
  type Answered, type CoachFocus, type DailyTotals, type DayCalories, type DayTotals, type FoodTargets,
  type MealAnalysis, type MealRecord, type Profile, type StoredHealthWorkout,
} from "@eait/shared";
import type { ChatMessage } from "../store.ts";
import type { Quoted, CoachContext, CoachHistoryLine, CoachTools, OnCall, OnCost } from "../llm/port.ts";
import { COACH_HEALTH_DAYS, COACH_MEALS_LIMIT, COACH_MEALS_WINDOW_DAYS } from "../llm/port.ts";
import type { EngineDeps } from "./deps.ts";
import { dayGoal, dayLedger, judged } from "./day-ledger.ts";
import { sumTotals, toAnalysis } from "./meals.ts";

/** Thread lines replayed to the coach, and the few of them the router sees. */
export const COACH_HISTORY_LINES = 20;
export const ROUTER_RECENT_LINES = 6;

export interface CoachTurnInput {
  /** The line the words reply to. */
  quoted?: Quoted;
  text: string;
  profile: Profile;
  /**
   * The meal "this meal" resolves to: the client's pin when one was named, else the card or live
   * offer the thread last showed (`recentLines`). Null when the thread discusses no meal.
   */
  discussed: MealAnalysis | null;
  todayRows: MealRecord[];
  week: DayTotals[];
  /** Oldest first — what `recentLines` returned for this turn. */
  history: CoachHistoryLine[];
  /** The caller's date for the turn — the one the analysis was charged to, never re-derived. */
  today: string;
  /** Where the coach's calls report their cost: the analysis this turn was charged. */
  onCost?: OnCost | undefined;
  /** Where the coach's calls report their per-call metrics — the same analysis (#602). */
  onCall?: OnCall | undefined;
}

export interface RecentThread {
  lines: CoachHistoryLine[];
  /**
   * The meal the thread last showed — the newest logged card, or a live proposal's analysis — so
   * "this meal" has a referent when the turn names none (#3309). Null when nothing resolves.
   */
  discussed: MealAnalysis | null;
  /**
   * `discussed`'s row id, when it is a LOGGED meal — the id the engine maps back into `todayRows`
   * for the correction speculation's target (calodex#1258). Null for a live proposal or nothing.
   */
  discussedMealId: string | null;
}

/**
 * The thread's tail as the coach reads it: oldest first, at most `limit` lines, the newest
 * excluded when it is the message being answered (it is not stored yet — `keep` writes it after
 * the turn — so nothing here has to skip it). A card becomes a one-line note about the meal AS IT
 * IS NOW, the way `chatHistory` resolves it on read; a photo bubble is its caption.
 */
export async function recentLines(
  deps: EngineDeps, userId: string, limit = COACH_HISTORY_LINES,
  opts: { beforeSeq?: number } = {},
): Promise<RecentThread> {
  // Held rows are words nobody has answered yet — active ones still waiting, failed ones for good.
  // A live turn must not read them as conversation, and a held turn starts strictly before its own
  // line. They are filtered here rather than by the caller because the page then has to be refilled
  // behind the hidden rows.
  const unanswered = new Set((await deps.store.activeHeldMessages(userId)).map((row) => row.clientId));
  const visible: ChatMessage[] = [];
  let before = opts.beforeSeq ?? null;
  for (;;) {
    const batch = await deps.store.chatBefore(userId, before, limit);
    if (batch.length === 0) break;
    visible.push(...batch.filter((m) =>
      m.heldState !== "failed" && (m.clientId === null || !unanswered.has(m.clientId))));
    if (visible.length >= limit || batch.length < limit) break;
    before = batch[batch.length - 1]!.seq;
  }
  const rows = visible.slice(0, limit).reverse();
  const ids = [...new Set(rows.flatMap((m) => (m.mealId ? [m.mealId] : [])))];
  const meals = new Map((ids.length > 0 ? await deps.store.getMeals(userId, ids).then((rows) => judged(deps, userId, rows)) : []).map((m) => [m.id, m]));
  const out: CoachHistoryLine[] = [];
  for (const m of rows) {
    const text = noteFor(m, meals);
    if (text !== null) out.push({ role: m.role, text, ...(m.speaker ? { speaker: m.speaker } : {}) });
  }
  // The newest reference wins, read back-to-front: a meal id a card, a photo or a change line
  // carries, then a proposal's carrier line (`pendingId` — the offer's id, which a confirmed one
  // becomes, so a dead offer falls through to the meal it logged or to nothing).
  let discussed: MealAnalysis | null = null;
  let discussedMealId: string | null = null;
  for (let i = rows.length - 1; i >= 0 && discussed === null; i--) {
    const m = rows[i]!;
    const card = m.mealId ? meals.get(m.mealId) : undefined;
    if (card) { discussed = toAnalysis(card); discussedMealId = card.id; break; }
    if (m.pendingId) {
      const live = await deps.store.getPending(userId, m.pendingId);
      const settled = live === null ? await deps.store.getMeal(userId, m.pendingId) : null;
      discussed = live !== null ? live.analysis : settled !== null ? toAnalysis((await judged(deps, userId, [settled]))[0]!) : null;
      // A live proposal has no logged row to aim a correction at; a settled one's id is the meal's.
      discussedMealId = live === null && settled !== null ? settled.id : null;
    }
  }
  return { lines: out, discussed, discussedMealId };
}

function noteFor(m: ChatMessage, meals: Map<string, MealRecord>): string | null {
  if (m.kind === "photo") return m.text ? `[photo] ${m.text}` : "[photo]";
  if (m.kind === "text") return m.text && m.text.trim() !== "" ? m.text : null;
  const meal = m.mealId ? meals.get(m.mealId) : undefined;
  if (!meal) return "[a meal that was later deleted]";
  const what = meal.items.map((i) => i.name).join(", ") || "a meal";
  const verb = m.event === "updated" ? "meal updated" : m.event === "redated" ? "meal moved" : "logged";
  return `[${verb}: ${what} — ${Math.round(meal.kcal)}kcal, ${Math.round(meal.protein_g)}g protein, ${meal.date}]`;
}

/**
 * One question, answered. Throws when the coach could not answer, and the caller fails the turn
 * (calodex#1220).
 */
export async function coachTurn(deps: EngineDeps, userId: string, input: CoachTurnInput): Promise<Answered> {
  const zone = deps.config.timezone;
  const { today } = input;
  const totals = sumTotals(input.todayRows);
  const on = await dayLedger(deps, userId, input.profile, input.week.reduce((d, w) => (w.date < d ? w.date : d), today));
  const todayLedger = on(today, totals);
  const { calories, targets, basis } = todayLedger;
  const projected = projectGoal(input.profile, basis);
  const context: CoachContext = {
    profile: input.profile, targets, calories, basis, goal: dayGoal(todayLedger), today, localTime: localTime(zone),
    todayMeals: input.todayRows.map((m) => ({ time: localTime(m.logged_zone ?? zone, new Date(m.ts)), items: m.items.map((i) => i.name), kcal: m.kcal, protein_g: m.protein_g })),
    week: input.week.map((d) => ({ ...d, calories: on(d.date, d).calories })),
    ...(input.discussed ? { focusMeal: input.discussed } : {}),
    projection: projected === null ? null
      : projected.beyondHorizon ? "in more than two years at this pace"
      : `around ${projectionMonth(new Date(), projected.weeks, input.profile.lang)}`,
  };
  const out = await deps.llm.coach(
    { text: input.text, ...(input.quoted ? { quoted: input.quoted } : {}), context, history: input.history, onCost: input.onCost, onCall: input.onCall },
    coachTools(deps, userId, today),
  );
  // The bar's subject is the model's; its FIGURES are the day's totals and targets,
  // read here — never the reply's numbers, and never a nutrient whose target the plan does not
  // have (saturated fat exists only for a declared restriction).
  const focus = coachFocus(out.focus, totals, targets, calories);
  return {
    kind: "answered", text: out.reply, suggestions: out.suggestions, speaker: "gabie",
    ...(focus !== undefined ? { focus } : {}),
  };
}

/** Which column of the day's totals and the plan's targets a nutrient names. */
const FOCUS_KEYS = {
  protein: "protein_g", carbs: "carbs_g", fat: "fat_g", satfat: "satfat_g",
} as const;

/**
 * The model names a nutrient; the server decides what it shows. A name that is no nutrient the
 * bar knows, or one the plan sets no target for, is answered with `undefined` — the client draws
 * a bar exactly when a `focus` arrives, so anything unbacked by a target never reaches it.
 */
function coachFocus(named: string | undefined, totals: DailyTotals, targets: FoodTargets, calories: DayCalories): CoachFocus | undefined {
  if (!isCoachNutrient(named)) return undefined;
  if (named === "kcal") return { nutrient: named, eaten: calories.eaten, target: calories.target };
  const key = FOCUS_KEYS[named];
  const target = targets[key];
  if (target === undefined) return undefined;
  return { nutrient: named, eaten: Math.round(totals[key]), target: Math.round(target) };
}

/**
 * The tools, scoped. Each validates its own arguments and answers a refusal as `{ error }` rather
 * than throwing, so the model can read why and ask again — the port turns a throw into the same
 * shape, but a bound stated in words is one the model can respect on the next call.
 */
export function coachTools(deps: EngineDeps, userId: string, today: string): CoachTools {
  return {
    async get_meals(args) {
      const from = typeof args.from === "string" ? args.from : "";
      const to = typeof args.to === "string" ? args.to : "";
      if (!isCalendarDate(from) || !isCalendarDate(to)) return { error: "from and to must be YYYY-MM-DD" };
      if (from > to) return { error: "from must not be after to" };
      if (windowStart(to, COACH_MEALS_WINDOW_DAYS) > from) {
        return { error: `the window is at most ${COACH_MEALS_WINDOW_DAYS} days` };
      }
      const rows = await judged(deps, userId, await deps.store.mealsSince(userId, from, to, COACH_MEALS_LIMIT));
      return rows.map((m) => ({
        date: m.date, time: localTime(m.logged_zone ?? deps.config.timezone, new Date(m.ts)),
        items: m.items.map((i) => ({ name: i.name, grams: i.grams })),
        kcal: Math.round(m.kcal), protein_g: Math.round(m.protein_g), carbs_g: Math.round(m.carbs_g),
        fat_g: Math.round(m.fat_g), satfat_g: Math.round(m.satfat_g), fiber_g: Math.round(m.fiber_g),
        sugar_g: Math.round(m.sugar_g), sodium_mg: Math.round(m.sodium_mg),
        verdicts: m.verdicts, confidence: m.confidence, corrected: m.corrected,
      }));
    },
    async get_health(args) {
      const asked = Number(args.days);
      const days = Number.isFinite(asked) ? Math.min(COACH_HEALTH_DAYS, Math.max(1, Math.floor(asked))) : 30;
      const since = windowStart(today, days);
      const [rows, workoutRows] = await Promise.all([
        deps.store.healthDaysSince(userId, since),
        deps.store.healthWorkoutsSince(userId, since),
      ]);
      const workoutsByDate = new Map<string, StoredHealthWorkout[]>();
      for (const w of workoutRows) {
        const list = workoutsByDate.get(w.date);
        if (list) list.push(w);
        else workoutsByDate.set(w.date, [w]);
      }
      const dayByDate = new Map(rows.map((d) => [d.date, d]));
      const dates = [...new Set([...dayByDate.keys(), ...workoutsByDate.keys()])]
        .sort((a, b) => b.localeCompare(a));
      // Only the readings a day carries, and only days that carry one: a row of nulls is noise the
      // model pays for by the token, and the definition promises it is not sent. A day with stored
      // workouts carries their list (never their Apple Health ids); an older sync with only a
      // count keeps its count.
      const out: Record<string, unknown>[] = [];
      for (const date of dates) {
        const d = dayByDate.get(date);
        const row: Record<string, unknown> = { date };
        if (d) {
          for (const f of HEALTH_FIELDS) if (typeof d[f.key] === "number") row[f.key] = d[f.key];
        }
        const list = workoutsByDate.get(date);
        if (list && list.length > 0) {
          row.workouts = list.map((w) => ({
            kind: workoutName(w.kind, "en"),
            minutes: workoutMinutes(w),
            ...(w.kcal !== null ? { kcal: Math.round(w.kcal) } : {}),
            activeEnergy: w.activeEnergy,
          }));
        }
        if (Object.keys(row).length > 1) out.push(row);
      }
      return out;
    },
  };
}
