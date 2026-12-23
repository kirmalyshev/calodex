// The figures and lines the workout screens show, on every surface (calodex_app#4959).
import { dateMinus, localTime, weekStart } from "./dates.ts";
import { workoutDayMinutes, type HealthWorkout, type HealthWorkoutDay } from "./health.ts";
import { HEALTH_COPY, HEALTH_SCREEN_COPY } from "./health-copy.ts";
import { dayLabel, kcalNumbers, t, UNIT_KCAL, weekdayLong, type Lang } from "./lang.ts";

/** The shared unit is the "m" of "1 h 5 m" in English; the workout boards write "min". */
export const minutesUnit = (lang: Lang): string => (lang === "en" ? "min" : t(lang)(HEALTH_COPY).hm.m);

export const workoutMinutes = (w: Pick<HealthWorkout, "start" | "end">): number =>
  Math.round((Date.parse(w.end) - Date.parse(w.start)) / 60_000);

/** "Today, 17:42 · 231kcal". No calories in Health shows none, never 0; they are never added up. */
export function workoutDetail(w: HealthWorkout, date: string, lang: Lang, zone: string, today: string): string {
  const day = date === today ? t(lang)(HEALTH_SCREEN_COPY).today
    : date > dateMinus(today, 7) ? weekdayLong(lang, date) : dayLabel(lang, date, today);
  const at = `${day}, ${localTime(zone, new Date(w.start))}`;
  return w.kcal === null ? at : `${at} · ${kcalNumbers(lang)(w.kcal)}${UNIT_KCAL[lang]}`;
}

/** Minutes of each day of today's Monday-first week; a day without workouts is null, not zero. */
export function workoutWeek(days: readonly HealthWorkoutDay[], today: string) {
  const monday = weekStart(today);
  const perDay: (number | null)[] = Array.from({ length: 7 }, () => null);
  let todayIndex = 0;
  for (let i = 0; i < 7; i++) {
    const date = dateMinus(monday, -i);
    if (date === today) todayIndex = i;
    const items = days.find((d) => d.date === date)?.items ?? [];
    if (items.length > 0) perDay[i] = workoutDayMinutes(items);
  }
  return { perDay, total: perDay.reduce<number>((a, b) => a + (b ?? 0), 0), todayIndex };
}
