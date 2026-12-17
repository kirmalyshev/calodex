import { expect, test } from "bun:test";
import {
  DEFAULT_MEAL_REMINDERS as D, hasAnyMealReminderOn, isMealReminders, mealReminderPlan, streakMealTimes,
} from "./meal-reminders.ts";

const tz = "Europe/Berlin";
const at = (hhmm: string) => new Date(`2026-10-14T${hhmm}:00+02:00`);

test("defaults: breakfast and lunch for today and tomorrow, dinner off", () => {
  const p = mealReminderPlan(D, [], tz, at("06:00"));
  expect(p.map((r) => r.id)).toEqual(["meal-breakfast-0", "meal-breakfast-1", "meal-lunch-0", "meal-lunch-1"]);
  expect(p[1]!.date).toBe("2026-10-15");
});
test("a breakfast logged early covers the breakfast slot only", () => {
  const p = mealReminderPlan(D, [at("07:40").toISOString()], tz, at("08:00"));
  expect(p.map((r) => r.id)).toEqual(["meal-breakfast-1", "meal-lunch-0", "meal-lunch-1"]);
});
test("a passed time is dropped for today", () => {
  const p = mealReminderPlan(D, [], tz, at("13:00"));
  expect(p.map((r) => r.id)).toEqual(["meal-breakfast-1", "meal-lunch-1"]);
});
test("evening is optional and boolean", () => {
  expect(isMealReminders({ ...D, evening: false })).toBe(true);
  expect(isMealReminders({ ...D, evening: "no" })).toBe(false);
});
test("shape check", () => {
  expect(isMealReminders(D)).toBe(true);
  expect(isMealReminders({ ...D, lunch: { on: true, time: "25:00" } })).toBe(false);
});
test("streakMealTimes: only lunch/dinner slots whose meal reminder is off and not colliding with any enabled slot", () => {
  // Default has lunch ON (12:30) and dinner OFF (19:00): only dinner is free.
  expect(streakMealTimes(D)).toEqual([{ hour: 19, minute: 0 }]);
  // Both off: lunch and dinner.
  expect(streakMealTimes({
    ...D,
    lunch: { on: false, time: "13:15" },
    dinner: { on: false, time: "19:45" },
  })).toEqual([{ hour: 13, minute: 15 }, { hour: 19, minute: 45 }]);
  // Lunch off, dinner on: only lunch.
  expect(streakMealTimes({
    ...D,
    lunch: { on: false, time: "13:15" },
    dinner: { on: true, time: "19:45" },
  })).toEqual([{ hour: 13, minute: 15 }]);
  // Both on: suppressed so streak-risk never collides with an active meal reminder.
  expect(streakMealTimes({
    ...D,
    lunch: { on: true, time: "12:30" },
    dinner: { on: true, time: "19:00" },
  })).toEqual([]);
  // Disabled dinner sharing the exact clock time of an enabled lunch: suppressed.
  expect(streakMealTimes({
    ...D,
    lunch: { on: true, time: "19:00" },
    dinner: { on: false, time: "19:00" },
  })).toEqual([]);
  // Deduplicates when both off at the same time.
  expect(streakMealTimes({
    ...D,
    lunch: { on: false, time: "18:00" },
    dinner: { on: false, time: "18:00" },
  })).toEqual([{ hour: 18, minute: 0 }]);
});
test("hasAnyMealReminderOn: true when any slot is on, false when all three are off", () => {
  expect(hasAnyMealReminderOn(D)).toBe(true);
  expect(hasAnyMealReminderOn({
    breakfast: { on: false, time: "08:30" },
    lunch: { on: false, time: "12:30" },
    dinner: { on: false, time: "19:00" },
  })).toBe(false);
  expect(hasAnyMealReminderOn({
    breakfast: { on: false, time: "08:30" },
    lunch: { on: false, time: "12:30" },
    dinner: { on: true, time: "19:00" },
  })).toBe(true);
});
