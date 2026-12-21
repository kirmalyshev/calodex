import { describe, expect, it } from "bun:test";
import { dateMinus } from "./dates.ts";
import { BADGES, CLOSED_DAY_BADGE_IDS, DAY_GOAL_BADGE_IDS, evaluate, goalBadgeDays, type MilestoneInputs, type MilestoneMeal } from "./milestones.ts";

/** The same target on every day a test logs. */
const every = (kcal: number): ReadonlyMap<string, number> =>
  Object.assign(new Map<string, number>(), { get: () => kcal });
const TODAY = "2026-10-10"; // a Saturday
const meal = (date: string, kcal: number, nameEn: string[] = []): MilestoneMeal =>
  ({ date, createdDate: date, createdHour: 12, kcal, nameEn, healthScore: null });
const inputs = (over: Partial<MilestoneInputs> = {}): MilestoneInputs => ({
  today: TODAY, floorKcal: 1200, targetByDate: every(1800), streakLongest: 0, meals: [], weights: [], workouts: [],
  dayScores: new Map(), focusCompleted: 0, ...over,
});

describe("evaluate", () => {
  it("counts nothing from a day under the floor", () => {
    const meals = [1, 2, 3, 4, 5].map((n) => meal(`2026-10-0${n}`, 900));
    expect(evaluate(inputs({ meals }))).toEqual([]);
  });

  it("never earns a goal day from today, which can still go over", () => {
    expect(evaluate(inputs({ meals: [meal(TODAY, 1700)] }))).toEqual([]);
    expect(evaluate(inputs({ meals: [meal("2026-10-09", 1700)] }))).toContain("10-one-hit-wonder");
  });

  it("reads the streak badges off streakLongest", () => {
    const got = evaluate(inputs({ streakLongest: 12 }));
    expect(got).toEqual(["01-rookie", "02-getting-serious"]);
  });

  it("needs 5 distinct days of greens inside one ISO week", () => {
    const week = (dates: string[]) => dates.map((d) => meal(d, 1500, ["spinach"]));
    // Mon 5 .. Fri 9 is one ISO week; Thu 1 .. Mon 5 straddles two.
    expect(evaluate(inputs({ meals: week(["2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09"]) })))
      .toContain("22-green-machine");
    expect(evaluate(inputs({ meals: week(["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04", "2026-10-05"]) })))
      .not.toContain("22-green-machine");
  });

  it("measures weight loss from the first weigh-in to the lowest later one", () => {
    const weights = [{ date: "2026-09-01", kg: 90 }, { date: "2026-09-10", kg: 92 }, { date: "2026-09-20", kg: 84 }];
    const got = evaluate(inputs({ weights }));
    expect(got).toContain("26-bye-bye-burrito"); // 6 kg
    expect(got).not.toContain("27-scale-tipper");
  });

  it("ignores meals dated after today", () => {
    expect(evaluate(inputs({ meals: [meal("2026-10-12", 1500)] }))).toEqual([]);
  });
});


describe("the closed-day badge set (calodex_app#4591)", () => {
  it("is exactly the badges a closed day completes, the goal badges inside it", () => {
    expect([...CLOSED_DAY_BADGE_IDS].sort()).toEqual([
      "10-one-hit-wonder", "11-loyalty-iii", "12-bullseye",
      "33-health-nut", "34-dumpster-diver", "35-doppelganger", "42-double-take", "43-hat-trick",
    ]);
    for (const id of DAY_GOAL_BADGE_IDS) expect(CLOSED_DAY_BADGE_IDS.has(id)).toBe(true);
  });
});

describe("the on-goal band (calodex_app#4591, Kirill 18 Dec 13:41)", () => {
  // Excellent adherence, not anything under the plan: a closed day is on goal within ±10% of
  // the plan, and never below the floor. target 1800 → [1620, 1980].
  it("counts the exact band edges as on goal", () => {
    expect(evaluate(inputs({ meals: [meal("2026-10-09", 1620)] }))).toContain("10-one-hit-wonder");
    expect(evaluate(inputs({ meals: [meal("2026-10-09", 1980)] }))).toContain("10-one-hit-wonder");
  });

  it("refuses a day under 90% of the plan, however close", () => {
    expect(evaluate(inputs({ meals: [meal("2026-10-09", 1619)] }))).not.toContain("10-one-hit-wonder");
  });

  it("refuses a day over 110% of the plan", () => {
    expect(evaluate(inputs({ meals: [meal("2026-10-09", 1981)] }))).not.toContain("10-one-hit-wonder");
  });

  it("refuses a day over the floor but under the band", () => {
    // floor 1200, target 1400 → band [1260, 1540]: 1220 is a real day (over floor) but not excellent adherence.
    expect(evaluate(inputs({ targetByDate: every(1400), meals: [meal("2026-10-09", 1220)] }))).not.toContain("10-one-hit-wonder");
    expect(evaluate(inputs({ targetByDate: every(1400), meals: [meal("2026-10-09", 1260)] }))).toContain("10-one-hit-wonder");
  });

  it("a day totals its meals before the band is applied", () => {
    const meals = [meal("2026-10-09", 900), meal("2026-10-09", 800)];
    expect(evaluate(inputs({ meals }))).toContain("10-one-hit-wonder"); // 1700 ∈ [1620, 1980]
  });
});

describe("day-goal badge presentation (calodex_app#4591)", () => {
  it("names the exact closed day that first completed each goal badge", () => {
    const meals = Array.from({ length: 30 }, (_, n) => meal(dateMinus("2026-10-09", 29 - n), 1700));
    const days = goalBadgeDays(inputs({ meals }));
    expect(days.get("10-one-hit-wonder")).toBe("2026-09-10");
    expect(days.get("11-loyalty-iii")).toBe("2026-09-16");
    expect(days.get("12-bullseye")).toBe("2026-10-09");
  });

  it("a broken run does not name a streak badge day, and today never does", () => {
    const meals = ["2026-10-05", "2026-10-06", "2026-10-08", TODAY].map((d) => meal(d, 1700));
    const days = goalBadgeDays(inputs({ meals }));
    expect(days.get("10-one-hit-wonder")).toBe("2026-10-05");
    expect(days.has("11-loyalty-iii")).toBe(false);
  });

});

describe("two and three consecutive on-goal days (calodex_app#4595)", () => {
  const two = "42-double-take";
  const three = "43-hat-trick";

  it("puts both between One Hit Wonder and Loyalty III in wall order and in both closed-day sets", () => {
    expect(BADGES.map((b) => b.id).slice(9, 13)).toEqual(["10-one-hit-wonder", two, three, "11-loyalty-iii"]);
    for (const id of [two, three]) {
      expect(DAY_GOAL_BADGE_IDS.has(id)).toBe(true);
      expect(CLOSED_DAY_BADGE_IDS.has(id)).toBe(true);
    }
  });

  it("awards each only after its own second or third closed day and names that day", () => {
    const dates = ["2026-10-07", "2026-10-08", "2026-10-09"];
    for (const n of [1, 2, 3]) {
      const state = inputs({ meals: dates.slice(0, n).map((d) => meal(d, 1700)) });
      expect(evaluate(state).filter((id) => [two, three].includes(id))).toEqual(n === 1 ? [] : n === 2 ? [two] : [two, three]);
      expect(goalBadgeDays(state).get(two)).toBe(n >= 2 ? dates[1] : undefined);
      expect(goalBadgeDays(state).get(three)).toBe(n >= 3 ? dates[2] : undefined);
    }
  });

  it("a gap, a day outside the band, or today breaks the run", () => {
    for (const dates of [["2026-10-06", "2026-10-08"], ["2026-10-08", TODAY]]) {
      expect(evaluate(inputs({ meals: dates.map((d) => meal(d, 1700)) }))).not.toContain(two);
    }
    expect(evaluate(inputs({ meals: [meal("2026-10-07", 1700), meal("2026-10-08", 1619), meal("2026-10-09", 1700)] })))
      .not.toContain(two);
  });
});

describe("phone-break badges (ieat-app#2129)", () => {
  it("1, 10 and 50 completed focus meals earn 39, 40 and 41", () => {
    expect(evaluate(inputs({ focusCompleted: 0 }))).toEqual([]);
    expect(evaluate(inputs({ focusCompleted: 1 }))).toEqual(["39-present"]);
    expect(evaluate(inputs({ focusCompleted: 10 }))).toEqual(["39-present", "40-unplugged"]);
    expect(evaluate(inputs({ focusCompleted: 50 }))).toEqual(["39-present", "40-unplugged", "41-slow-food"]);
  });
});
