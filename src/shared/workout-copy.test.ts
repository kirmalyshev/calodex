import { describe, expect, test } from "bun:test";
import { lintCopy } from "./claims.ts";
import { HEALTH_SCREEN_COPY } from "./health-copy.ts";
import { LANGS_READY } from "./lang.ts";
import { WORKOUT_COPY, workoutName } from "./workout-copy.ts";
import { WORKOUT_KINDS } from "./workout-kinds.ts";

describe("workout names", () => {
  test("every kind in the icon table has a name in every language", () => {
    for (const lang of LANGS_READY) {
      for (const kind of Object.keys(WORKOUT_KINDS)) {
        expect(workoutName(Number(kind), lang).length, `${lang} ${kind}`).toBeGreaterThan(0);
      }
      expect(Object.keys(WORKOUT_COPY[lang]!.kinds).sort()).toEqual(Object.keys(WORKOUT_COPY.en.kinds).sort());
    }
  });
  test("the old numbers share a name, the unavailable and unknown ones read Workout", () => {
    expect(workoutName(15, "en")).toBe(workoutName(14, "en"));
    expect(workoutName(30, "en")).toBe(workoutName(73, "en"));
    for (const kind of [2998, 2999, 3000, 9999]) expect(workoutName(kind, "en")).toBe("Workout");
    expect(workoutName(41, "en")).toBe("Soccer");
  });
  test("the connect screen names workouts first", () => {
    expect(HEALTH_SCREEN_COPY.en.connect.readsList).toBe("workouts, weight, body, energy, activity, sleep");
  });
  test("the empty body keeps its app name slot everywhere", () => {
    for (const lang of LANGS_READY) expect(WORKOUT_COPY[lang]!.emptyBody).toContain("{app_name}");
  });
  test("nothing here claims health or superiority", () => {
    for (const lang of LANGS_READY) {
      const { kinds, ...lines } = WORKOUT_COPY[lang]!;
      const found = lintCopy({ ...lines, ...kinds }).map((v) => `${v.field}: ${v.pattern} "${v.span}"`);
      expect(found, lang).toEqual([]);
    }
  });
});
