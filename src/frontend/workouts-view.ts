// What the web's three workout places say (calodex_app#4960), decided away from the DOM: the screen,
// Profile's section and Home's page-2 row. Words and figures are the iPhone's (`workout-*.ts`).

import { healthLabel } from "../shared/health-copy.ts";
import type { Lang } from "../shared/types.ts";
import { t } from "../shared/lang.ts";
import { WORKOUT_COPY, workoutName } from "../shared/workout-copy.ts";
import { minutesUnit, workoutDetail, workoutMinutes, workoutWeek } from "../shared/workout-format.ts";
import type { DayResponse, HealthWorkoutDay } from "@eait/shared";

/** Running stands for Home's link on a day without a workout, as the board draws it. */
const RUNNING = 37;

const sent = (days: readonly HealthWorkoutDay[]) => days.filter((d) => d.items.length > 0);

export function workoutsList(days: readonly HealthWorkoutDay[], lang: Lang, zone: string, today: string) {
  const words = t(lang)(WORKOUT_COPY);
  // A browser cannot connect Health, so with nothing sent it only says where Health lives.
  if (sent(days).length === 0) return { state: "unsent" as const, title: words.webTitle, body: words.webBody };
  return {
    state: "data" as const,
    week: workoutWeek(days, today),
    unit: minutesUnit(lang),
    rows: days.flatMap((d) => d.items.map((w) => ({
      kind: w.kind,
      name: workoutName(w.kind, lang),
      detail: workoutDetail(w, d.date, lang, zone, today),
      minutes: workoutMinutes(w),
    }))),
  };
}

export function profileWorkouts(days: readonly HealthWorkoutDay[], lang: Lang, zone: string, today: string) {
  const words = t(lang)(WORKOUT_COPY);
  const day = sent(days)[0];
  const last = day?.items[0];
  if (!day || !last) return { state: "unsent" as const, title: words.webTitle };
  return {
    state: "data" as const,
    total: workoutWeek(days, today).total,
    unit: words.minThisWeek,
    kind: last.kind,
    last: `${workoutName(last.kind, lang)} · ${workoutMinutes(last)} ${minutesUnit(lang)}`,
    when: workoutDetail({ ...last, kcal: null }, day.date, lang, zone, today),
  };
}

/** The chosen day's minutes, or no number at all: never a 0, never "no workouts". */
export function homeWorkoutsRow(done: DayResponse["workouts"] | undefined, lang: Lang) {
  return {
    kind: done?.kind ?? RUNNING,
    name: healthLabel("workouts", lang),
    value: done ? `${done.minutes} ${minutesUnit(lang)}` : "",
  };
}
