// Where a day stands against its calorie target: the diary's headline, on the phone and the web.
//
// ONE PLACE FOR THE ARITHMETIC, because the two clients draw the same number in the largest type
// on the screen and a rounding that differs between them is a disagreement anybody can see. The
// words stay with each client; the state is named so that `${kcal}kcal ${state}` reads.
//
// THE WEB PAGE IMPORTS THIS BY RELATIVE PATH (`web/AGENTS.md`, #608), with `lang.ts` and `targets.ts`.
// Nothing here may reach `@eait/shared` by package name — that path needs a `node_modules` the web
// image does not build — and nothing here may grow a dependency the browser half cannot carry.

import { toGuessStep } from "./lang.ts";
import { explainTargets, type TargetBasis } from "./targets.ts";
import type { FoodTargets, Goal, Profile } from "./types.ts";

/**
 * A MEAL WHOSE NUMBERS ARE A GUESS (#47) — the one definition, read by every surface that prints
 * one of its figures.
 *
 * Two halves, and both are load-bearing. `confidence: "low"` is the analyzer saying it could not
 * read the plate, and it is also what `engine/text.ts` forces onto a TYPED meal, where the
 * portions were never seen however sure the model was of the dish. `corrected` is the answer:
 * `editMeal` sets it on every manual edit and on every natural-language correction, so a plate
 * whose grams the user has since typed stops being hedged. Without that half the thread goes on
 * saying "about" about a number the person supplied, which is the opposite of the rule.
 */
export const mealIsGuessed = (meal: { confidence: string; corrected: boolean }): boolean =>
  meal.confidence === "low" && !meal.corrected;

export type MacroTone = "care" | "good" | "bad";

/**
 * The colour of a macro counter — one rule for both clients (#71), next to `dayBudget` because the
 * figures it colours come out of the same totals.
 *
 * The two macros judge in OPPOSITE directions, and that is the whole of this function. Protein is a
 * target to reach: under it is "care", the still-to-go state, never a failure; reaching it is
 * "good". Saturated fat is a cap: under it is "good" and past it is "bad". A target of zero or less
 * is no target at all, so there is nothing to judge — "care" either way.
 */
export function macroTone(kind: "protein" | "satfat", eaten: number, target: number): MacroTone {
  if (target <= 0) return "care";
  if (kind === "protein") return eaten >= target ? "good" : "care";
  return eaten > target ? "bad" : "good";
}

/** What one day holds besides the plan: what was eaten, that day's Apple Health burn, and yesterday's kcal. */
export interface DayFacts {
  eaten: { kcal: number; guessed: boolean };
  /** Active energy that day; null with no reading or with the add-back off. */
  activeKcal?: number | null;
  /** What was eaten the day before; null when nothing was logged (a missed log is not an unspent plan). */
  yesterdayEaten?: number | null;
}

/** One day's calories. Whole numbers, sent to every surface; nobody else adds or subtracts them. */
export interface DayCalories {
  /** The plan before the day adds anything. */
  plan: number;
  burned: number;
  rollover: number;
  /** What the day is judged against: plan + burned + rollover, never under the floor. */
  target: number;
  eaten: number;
  /** What is left of `target`; 0 when over. */
  left: number;
  /** How far past `target`; 0 when not over. */
  over: number;
  /** eaten / target, clamped to 0…1. */
  fill: number;
  /** The day has a guessed meal (#47): `eaten`, `left` and `over` are on the guess step, `target` is exact. */
  guessed: boolean;
}

/**
 * THE ONE CALCULATION OF A DAY (Kirill, 21 Dec): the target, eaten, left and over of every screen,
 * push, coach answer, badge and verdict. `src/shared/day-calories.guard.test.ts` fails on a second
 * one. The floor and the caps are `explainTargets`'s, untouched.
 *
 * Eaten is rounded BEFORE subtracting, so "1451 eaten" and "549 left" add up on screen. On a guessed
 * day both derived figures sit on the guess step (#47) and do not add up to the exact target.
 */
export function dayCalories(profile: Profile, day: DayFacts, now = new Date()): { calories: DayCalories; targets: FoodTargets; basis: TargetBasis } {
  const { targets, basis } = explainTargets(profile, now, {
    activeKcal: day.activeKcal ?? null, yesterdayEaten: day.yesterdayEaten ?? null,
  });
  const guessed = day.eaten.guessed;
  const step = (x: number): number => guessed ? toGuessStep(x) : Math.round(x);
  const target = Math.round(targets.kcal);
  const eaten = step(day.eaten.kcal);
  return {
    calories: {
      plan: basis.planKcal, burned: basis.burnedAddKcal, rollover: basis.rolloverAddKcal, target, eaten,
      left: step(Math.max(0, target - eaten)), over: step(Math.max(0, eaten - target)),
      fill: target > 0 ? Math.min(1, Math.max(0, eaten / target)) : eaten > 0 ? 1 : 0, guessed,
    },
    targets, basis,
  };
}

/** `DayCalories` with the word its headline takes: `${kcal}kcal ${state}`. No arithmetic of its own. */
export interface DayBudget extends DayCalories {
  /**
   * `left` is still spendable, so only today (or a later day) has it. A past day's unspent budget
   * cannot be eaten any more, so it is `under`. `unlogged` is a past day with no meal on it: nothing
   * logged is not nothing eaten.
   */
  state: "left" | "over" | "under" | "unlogged";
  /** `left` or `over`, whichever the state names; 0 when `unlogged`. */
  kcal: number;
  /** Over target, on any plan but gain, where eating past it is the point. */
  warn: boolean;
}

export function dayBudget(
  day: { date: string; meals: readonly unknown[]; calories: DayCalories },
  today: string,
  goal: Goal | null,
): DayBudget {
  const c = day.calories;
  const past = day.date < today;
  if (past && day.meals.length === 0) return { ...c, state: "unlogged", kcal: 0, fill: 0, warn: false };
  const state = c.over > 0 ? "over" : past ? "under" : "left";
  return { ...c, state, kcal: state === "over" ? c.over : c.left, warn: state === "over" && goal !== "gain" };
}

/**
 * Grams of a macro still left against its target — the figure a "{g}g left" card prints.
 *
 * Shared so the phone and the web card agree: both clients draw the same macro cards, and each
 * clamping or rounding the subtraction on its own is how "0g left" on one surface reads "-1g"
 * on another. A macro with no target has nothing left to count and answers 0.
 */
export function macroLeft(target: number, eaten: number): number {
  return Math.max(0, Math.round(target - eaten));
}

/**
 * A macro card's figure-and-label pair — "{n}g" over "{Macro} left" or "{Macro} over".
 *
 * ONE RULE for the two screens that draw the card: Home's diary column and You's day column are
 * the same component on the boards (#175), so a clamped "0g left" beside a real overage is two
 * cards disagreeing about one day. `label` is a copy slot the screen fills; over shows the
 * overage and closes the ring, a targetless macro shows the eaten figure and draws no ring, and
 * the share is eaten/target clamped to a full ring.
 */
export interface MacroCardState {
  /** The grams the card prints — the overage when over, what's left otherwise, eaten when targetless. */
  figure: number;
  /** Which of the card's two label words it reads: "{Macro} left" or "{Macro} over". */
  label: "left" | "over";
  /** eaten / target clamped to 0…1 — absent when there is no target to be a share of. */
  share?: number;
}

export const macroCardState = (eaten: number, target: number | undefined): MacroCardState => {
  const e = Math.round(eaten);
  if (target === undefined) return { figure: e, label: "left" };
  const over = e > target;
  return {
    figure: over ? e - target : macroLeft(target, e),
    label: over ? "over" : "left",
    share: target > 0 ? Math.min(1, e / target) : 1,
  };
};

/**
 * The W4 calorie card's figure-and-label pair — ONE choice for the screen's two forms (#164).
 *
 * `label` is a copy slot the screen fills ("kcal left"/"kcal eaten"/"kcal over" and their detail
 * forms); `figure` is the number above it. The rules: today toggles `left` to `eaten`; an OVER
 * day's figure is the overage under "over" — and toggles to eaten under "eaten", never the eaten
 * figure under "over"; a PAST day reads like today's untoggled face — left or over against the
 * plan that day had (#170's board: "{n}kcal over · {eaten} of {plan}"), the eaten figure lives
 * only behind today's toggle; and a past day with nothing on it shows the plan that day had,
 * under "left" (the boards' "0 of {n}" form). A guessed day carries the about-marker through for
 * the figure's own mark (#47).
 */
export interface KcalCardState {
  figure: number;
  label: "left" | "eaten" | "over";
  guessed: boolean;
}

export const kcalCardState = (budget: DayBudget, showEaten: boolean): KcalCardState => {
  if (showEaten) {
    return { figure: budget.eaten, label: "eaten", guessed: budget.guessed };
  }
  if (budget.state === "over") {
    return { figure: budget.kcal, label: "over", guessed: budget.guessed };
  }
  return {
    figure: budget.state === "unlogged" ? budget.target : budget.kcal,
    label: "left", guessed: budget.guessed,
  };
};

