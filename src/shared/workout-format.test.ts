import { describe, expect, test } from "bun:test";
import { workoutDayMinutes } from "./health.ts";
import { workoutDetail, workoutMinutes, workoutWeek } from "./workout-format.ts";

const run = (start: string, minutes: number, kcal: number | null = 231) => ({
  id: start, kind: 37, start, end: new Date(Date.parse(start) + minutes * 60_000).toISOString(), kcal, activeEnergy: kcal !== null,
});

describe("workout figures", () => {
  test("minutes are the span, rounded", () => {
    expect(workoutMinutes(run("2026-12-24T16:42:00Z", 32))).toBe(32);
  });
  test("a day adds the exact times and rounds once, as the server does", () => {
    const two = [run("2026-12-24T08:00:00Z", 31.5), run("2026-12-24T18:00:00Z", 31.5)];
    expect(workoutWeek([{ date: "2026-12-24", items: two }], "2026-12-24")).toMatchObject({ total: 63 });
    expect(workoutDayMinutes(two)).toBe(63);
  });
  test("the detail line: today, then the weekday, then the date; calories only when Health has them", () => {
    const line = (date: string, w = run(`${date}T16:42:00Z`, 32)) => workoutDetail(w, date, "en", "Europe/Belgrade", "2026-12-24");
    expect(line("2026-12-24")).toBe("Today, 17:42 · 231kcal");
    expect(line("2026-12-23")).toBe("Wednesday, 17:42 · 231kcal");
    expect(line("2026-12-10")).toBe("Thu 10 Dec, 17:42 · 231kcal");
    expect(line("2026-12-24", run("2026-12-24T16:42:00Z", 32, null))).toBe("Today, 17:42");
  });
  test("the week runs Monday to Sunday; a day with nothing is null, not zero", () => {
    const days = [
      { date: "2026-12-24", items: [run("2026-12-24T10:00:00Z", 32)] },
      { date: "2026-12-21", items: [run("2026-12-21T10:00:00Z", 30), run("2026-12-21T18:00:00Z", 18)] },
      { date: "2026-12-20", items: [run("2026-12-20T10:00:00Z", 60)] },
      { date: "2026-12-22", items: [] },
    ];
    expect(workoutWeek(days, "2026-12-24")).toEqual({
      perDay: [48, null, null, 32, null, null, null], total: 80, todayIndex: 3,
    });
  });
});
