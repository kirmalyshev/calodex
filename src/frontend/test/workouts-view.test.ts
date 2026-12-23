// The web's three workout places (calodex_app#4960): the Workouts screen, Profile's section and
// Home's page-2 row, with data, with none that day, and with nothing ever sent. Read only.
import { describe, expect, test } from "bun:test";
import type { HealthWorkout, HealthWorkoutDay } from "@eait/shared";
import { weekBarsSvg } from "../../shared/ui/kit.ts";
import { workoutIconSvg } from "../../shared/workout-icons.ts";
import { WORKOUT_KINDS } from "../../shared/workout-kinds.ts";
import { homeWorkoutsRow, profileWorkouts, workoutsList } from "../workouts-view.ts";

const zone = "Europe/Berlin";
const today = "2026-12-21"; // a Monday
const workout = (o: Partial<HealthWorkout> = {}): HealthWorkout => ({
  id: "a", kind: 37, start: "2026-12-21T07:20:00.000Z", end: "2026-12-21T07:52:00.000Z",
  kcal: 231, activeEnergy: true, ...o,
});
const days: HealthWorkoutDay[] = [
  { date: today, items: [workout(), workout({ id: "b", kind: 57, kcal: null, start: "2026-12-21T06:10:00.000Z", end: "2026-12-21T06:40:00.000Z" })] },
  { date: "2026-12-20", items: [workout({ id: "c", kind: 52, kcal: 205, start: "2026-12-20T15:30:00.000Z", end: "2026-12-20T16:18:00.000Z" })] },
];

describe("the Workouts screen", () => {
  test("with data: this week's minutes, then every workout newest first", () => {
    const m = workoutsList(days, "en", zone, today);
    if (m.state !== "data") throw new Error(m.state);
    expect(m.week.total).toBe(62);
    expect(m.week.perDay).toEqual([62, null, null, null, null, null, null]);
    expect(m.rows.map((r) => [r.name, r.minutes, r.detail])).toEqual([
      ["Run", 32, "Today, 08:20 · 231kcal"],
      ["Yoga", 30, "Today, 07:10"],
      ["Walk", 48, "Sunday, 16:30 · 205kcal"],
    ]);
  });
  test("a workout without calories shows none, never 0", () => {
    const m = workoutsList([{ date: today, items: [workout({ kcal: null })] }], "en", zone, today);
    expect(JSON.stringify(m)).not.toContain("kcal ");
    if (m.state === "data") expect(m.rows[0]!.detail).toBe("Today, 08:20");
  });
  test("a kind this build does not know reads Workout with the general icon", () => {
    const m = workoutsList([{ date: today, items: [workout({ kind: 9999 })] }], "en", zone, today);
    if (m.state !== "data") throw new Error(m.state);
    expect(m.rows[0]!.name).toBe("Workout");
    expect(workoutIconSvg(9999)).toBe(workoutIconSvg(3000));
  });
  test("with nothing sent it says where Health lives, and lists nothing", () => {
    for (const none of [[], [{ date: today, items: [] }]] as HealthWorkoutDay[][]) {
      expect(workoutsList(none, "en", zone, today)).toEqual({
        state: "unsent", title: "Apple Health lives on your iPhone",
        body: "Connect it in the iPhone app and your workouts show up here.",
      });
    }
  });
});

describe("Profile's section", () => {
  test("with data: the week's minutes and the last workout", () => {
    expect(profileWorkouts(days, "en", zone, today)).toMatchObject({
      state: "data", total: 62, unit: "min this week", kind: 37, last: "Run · 32 min", when: "Today, 08:20",
    });
  });
  test("none this week: 0 minutes, and the last workout is still named", () => {
    expect(profileWorkouts(days, "en", zone, "2026-12-29")).toMatchObject({ state: "data", total: 0, last: "Run · 32 min" });
  });
  test("nothing ever sent: where Health lives", () => {
    expect(profileWorkouts([], "en", zone, today)).toEqual({ state: "unsent", title: "Apple Health lives on your iPhone" });
  });
});

describe("Home's row", () => {
  test("the chosen day's minutes, under the longest workout's icon", () => {
    expect(homeWorkoutsRow({ minutes: 62, kind: 57 }, "en")).toEqual({ kind: 57, name: "Workouts", value: "62 min" });
  });
  test("none that day, or nothing ever sent: the link stays with no number", () => {
    for (const none of [null, undefined]) expect(homeWorkoutsRow(none, "en")).toEqual({ kind: 37, name: "Workouts", value: "" });
  });
});

describe("the icons", () => {
  test("every kind draws a Material Symbol, and no Apple symbol name reaches the page", () => {
    for (const [kind, k] of Object.entries(WORKOUT_KINDS)) {
      const svg = workoutIconSvg(Number(kind));
      expect(svg, k.type).toContain("<path d=");
      expect(svg).toContain('fill="currentColor"');
      expect(svg).not.toContain("figure.");
    }
    const words = JSON.stringify([workoutsList(days, "en", zone, today), profileWorkouts(days, "en", zone, today)]);
    expect(words).not.toContain("figure.");
  });
});

test("the week chart without a plan has no line, no label, and the busiest day is full", () => {
  const svg = weekBarsSvg([{ eaten: 62, over: 0 }, { eaten: 31, over: 0 }, null, null, null, null, null], null, { todayIndex: 0, letters: ["M"], planLabel: "" });
  expect(svg).not.toContain("<line");
  expect(svg).not.toContain('text-anchor="end"');
  expect(svg).toContain('height="100"');
  expect(svg).toContain('height="50"');
});

test("a row's photo-less tile (`ph chat`) does not turn its page into the Chat screen", async () => {
  for (const file of ["../screens/chat.css.ts", "../shell.css.ts"]) {
    const css = await Bun.file(new URL(file, import.meta.url)).text();
    expect(css, file).not.toContain(":has(.chat)");
  }
});
