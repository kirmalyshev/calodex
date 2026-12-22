// Test support only: a day's calories against a target a test picks, where `dayCalories` takes a whole profile.
import type { DayCalories } from "./budget.ts";

export const cal = (eaten: number, target: number, guessed = false): DayCalories => ({
  plan: target, burned: 0, rollover: 0, target, eaten, guessed,
  left: Math.max(0, target - eaten), over: Math.max(0, eaten - target), fill: Math.min(1, eaten / target),
});

/**
 * A line that works out a day's calories by itself: a kcal target, total or day figure with a minus
 * beside it, or a day's facts handed to the plan's own function. The guards of both repositories read
 * this one list. `basis.tdee` is the plan's explanation, not a day.
 */
const FIGURE = String.raw`(?:targets?[!?]?\.kcal|targetKcal|planKcal|totals[!?]?\.kcal|calories[!?]?\.\w+|budget[!?]?\.(?:kcal|eaten|target|left|over))`;
const DAY_MATH = [
  new RegExp(String.raw`${FIGURE}\)*\s*-\s*(?!basis\.tdee)[\w(]`),
  new RegExp(String.raw`[\w)]\s*-=?\s*\(?(?:[\w.!?]+\.)?${FIGURE}\b(?!\s*\*)`),
  /\byesterdayEaten\b|\bactiveKcal\s*:/,
];
export const dayMathIn = (src: string): string[] =>
  src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l) && DAY_MATH.some((re) => re.test(l))).map((l) => l.trim());
