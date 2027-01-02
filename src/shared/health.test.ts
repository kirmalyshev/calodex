import { describe, expect, test } from "bun:test";
import {
  HEALTH_FIELDS, HEALTH_GROUPS, MEAL_NUTRIENTS, aggregateDays, emptyHealthDay, fieldsWithData,
  healthDayIsEmpty, healthField, mealFingerprint, mealHasNutrition, metricTrend, sanitizeHealthDay,
  type HealthSample,
} from "./health.ts";
import { formatHealthValue } from "./health-copy.ts";
import { LANGS } from "./types.ts";

const BERLIN = "Europe/Berlin";

/** A point-in-time sample: start and end are the same instant. */
function at(metric: HealthSample["metric"], iso: string, value: number): HealthSample {
  return { metric, start: iso, end: iso, value };
}

/** An interval sample. */
function span(metric: HealthSample["metric"], start: string, end: string, value: number): HealthSample {
  return { metric, start, end, value };
}

describe("HEALTH_FIELDS", () => {
  test("describes every field on a HealthDay, and no others", () => {
    const dayKeys = Object.keys(emptyHealthDay("2026-01-01")).filter((k) => k !== "date").sort();
    const specKeys = HEALTH_FIELDS.map((f) => f.key as string).slice().sort();
    // The `satisfies` in health.ts makes a bad key a compile error; this catches the other
    // direction, a field added to HealthDay that no spec describes and therefore no screen renders.
    expect(specKeys).toEqual(dayKeys);
  });

  test("every field belongs to a declared group", () => {
    for (const f of HEALTH_FIELDS) expect(HEALTH_GROUPS.some((g) => g.id === f.group)).toBe(true);
  });

  test("every group has at least one field", () => {
    for (const g of HEALTH_GROUPS) expect(HEALTH_FIELDS.some((f) => f.group === g.id)).toBe(true);
  });

  test("every range is orderable", () => {
    for (const f of HEALTH_FIELDS) expect(f.min).toBeLessThan(f.max);
  });

  test("every typical day is a day the field would store", () => {
    for (const f of HEALTH_FIELDS) {
      const [lo, hi] = f.typical;
      expect(`${f.key}: ${f.min <= lo && lo <= hi && hi <= f.max}`).toBe(`${f.key}: true`);
    }
  });

  test("a field with no unit is a whole-number count of things", () => {
    // Steps and workouts are counts and genuinely have no unit. Anything else without one is a
    // number rendered next to nothing, which is a number the user has to guess at.
    for (const f of HEALTH_FIELDS) {
      if (f.unit === "") expect(f.decimals).toBe(0);
    }
  });
});

describe("fieldsWithData", () => {
  const day = (date: string, patch: Partial<ReturnType<typeof emptyHealthDay>>) =>
    ({ ...emptyHealthDay(date), ...patch });

  test("keeps a metric measured earlier in the window but not on the newest day", () => {
    // THE BUG THIS EXISTS FOR. A scale is stepped on some mornings, VO2 max is estimated every few
    // weeks, and body fat comes from a smart scale that is not the one by the door. Deciding what
    // to render from the NEWEST day alone drops every one of them from the screen the moment the
    // most recent day happens to be a steps-only day — which is most days, and always the ones
    // before the user has weighed in.
    const days = [
      day("2026-03-11", { steps: 8000 }),
      day("2026-03-10", { weight_kg: 92, steps: 7000 }),
    ];
    expect(fieldsWithData("body", days).map((f) => f.key)).toEqual(["weight_kg"]);
  });

  test("drops a metric no day in the window carries", () => {
    // The other half: a card full of rows the user has never recorded is a screen that looks broken.
    const days = [day("2026-03-11", { steps: 8000 })];
    expect(fieldsWithData("body", days)).toEqual([]);
  });

  test("returns fields in table order, not in the order data happened to arrive", () => {
    const days = [day("2026-03-11", { lean_mass_kg: 68, weight_kg: 92 })];
    expect(fieldsWithData("body", days).map((f) => f.key)).toEqual(["weight_kg", "lean_mass_kg"]);
  });

  test("a zero is data", () => {
    // Same rule as `healthDayIsEmpty`: zero steps means the phone was carried and the user did not
    // move, which is a measurement and belongs on the screen.
    expect(fieldsWithData("activity", [day("2026-03-11", { steps: 0 })]).map((f) => f.key))
      .toEqual(["steps"]);
  });

  test("no days at all is no fields", () => {
    expect(fieldsWithData("body", [])).toEqual([]);
  });
});

describe("aggregateDays", () => {
  test("takes the LAST reading of the day for a body metric, not the mean", () => {
    const days = aggregateDays([
      at("weight_kg", "2026-03-10T06:00:00Z", 94),
      at("weight_kg", "2026-03-10T19:00:00Z", 92),
    ], BERLIN);
    // A mean would report 93, which is a weight the scale never showed.
    expect(days).toHaveLength(1);
    expect(days[0]!.weight_kg).toBe(92);
  });

  test("sums an energy metric across the day", () => {
    const days = aggregateDays([
      at("active_kcal", "2026-03-10T08:00:00Z", 120),
      at("active_kcal", "2026-03-10T12:00:00Z", 80),
      at("active_kcal", "2026-03-10T18:00:00Z", 300),
    ], BERLIN);
    expect(days[0]!.active_kcal).toBe(500);
  });

  test("counts workouts rather than summing their values", () => {
    const days = aggregateDays([
      span("workouts", "2026-03-10T08:00:00Z", "2026-03-10T09:00:00Z", 1),
      span("workouts", "2026-03-10T18:00:00Z", "2026-03-10T18:45:00Z", 1),
    ], BERLIN);
    expect(days[0]!.workouts).toBe(2);
  });

  test("attributes a night's sleep to the day the user WAKES", () => {
    // Asleep 23:10 on the 10th → 06:40 on the 11th, Berlin time. That is the 11th's sleep: it is
    // the night the user is rested from on the 11th, and it is what Health itself shows.
    const days = aggregateDays([
      span("asleep_minutes", "2026-03-10T22:10:00Z", "2026-03-11T05:40:00Z", 450),
    ], BERLIN);
    expect(days).toHaveLength(1);
    expect(days[0]!.date).toBe("2026-03-11");
    expect(days[0]!.asleep_minutes).toBe(450);
  });

  test("attributes by the CONFIGURED zone, not by UTC", () => {
    // 23:30Z on the 10th is 00:30 on the 11th in Berlin (UTC+1 in March, before the DST switch).
    // Attributed in UTC this is the 10th, and the user's late-evening weigh-in lands on the wrong
    // day — which is the same class of bug the meal dates already avoid.
    const days = aggregateDays([at("weight_kg", "2026-03-10T23:30:00Z", 91)], BERLIN);
    expect(days[0]!.date).toBe("2026-03-11");
  });

  test("returns most recent first", () => {
    const days = aggregateDays([
      at("steps", "2026-03-08T10:00:00Z", 100),
      at("steps", "2026-03-10T10:00:00Z", 300),
      at("steps", "2026-03-09T10:00:00Z", 200),
    ], BERLIN);
    expect(days.map((d) => d.date)).toEqual(["2026-03-10", "2026-03-09", "2026-03-08"]);
  });

  test("a metric absent for a day stays null rather than becoming zero", () => {
    // Zero steps and "we have no step data" are different claims, and a trend that renders the
    // second as the first draws a line through days the phone was simply not worn.
    const days = aggregateDays([at("weight_kg", "2026-03-10T09:00:00Z", 91)], BERLIN);
    expect(days[0]!.steps).toBeNull();
    expect(days[0]!.active_kcal).toBeNull();
  });

  test("produces no day at all when there are no samples", () => {
    expect(aggregateDays([], BERLIN)).toEqual([]);
  });

  test("drops a sample whose value is outside the plausible range", () => {
    // A scale reporting 0kg, or grams misread as kilograms. One implausible reading must not
    // become the number the calorie target is recomputed from.
    const days = aggregateDays([
      at("weight_kg", "2026-03-10T06:00:00Z", 92),
      at("weight_kg", "2026-03-10T07:00:00Z", 0),
    ], BERLIN);
    expect(days[0]!.weight_kg).toBe(92);
  });

  test("ignores a non-finite value instead of poisoning a sum", () => {
    const days = aggregateDays([
      at("active_kcal", "2026-03-10T08:00:00Z", 200),
      at("active_kcal", "2026-03-10T09:00:00Z", Number.NaN),
    ], BERLIN);
    expect(days[0]!.active_kcal).toBe(200);
  });
});

describe("aggregateDays across several recording sources", () => {
  // THE APPLE WATCH PROBLEM. A phone and a watch both record steps, distance and active energy for
  // the same wall-clock period, and Health shows one de-duplicated total by preferring a source.
  // Reading raw samples and adding them up reports roughly twice what the user sees in Health — a
  // number they can check, on the one screen whose whole job is to agree with Health.
  const from = (source: string, metric: HealthSample["metric"], iso: string, value: number):
    HealthSample => ({ metric, start: iso, end: iso, value, source });

  test("does not add a phone's steps to a watch's steps for the same day", () => {
    const days = aggregateDays([
      from("com.apple.health.iphone", "steps", "2026-03-10T09:00:00Z", 4000),
      from("com.apple.health.iphone", "steps", "2026-03-10T18:00:00Z", 3000),
      from("com.apple.health.watch", "steps", "2026-03-10T09:00:00Z", 4200),
      from("com.apple.health.watch", "steps", "2026-03-10T18:00:00Z", 3300),
    ], BERLIN);
    // 7500 from the watch, not 14500 from both.
    expect(days[0]!.steps).toBe(7500);
  });

  test("keeps summing within one source", () => {
    const days = aggregateDays([
      from("watch", "active_kcal", "2026-03-10T08:00:00Z", 120),
      from("watch", "active_kcal", "2026-03-10T12:00:00Z", 80),
      from("watch", "active_kcal", "2026-03-10T18:00:00Z", 300),
    ], BERLIN);
    expect(days[0]!.active_kcal).toBe(500);
  });

  test("counts a workout once when two apps both recorded it", () => {
    const days = aggregateDays([
      span("workouts", "2026-03-10T08:00:00Z", "2026-03-10T09:00:00Z", 1),
      { metric: "workouts", start: "2026-03-10T08:00:00Z", end: "2026-03-10T09:00:00Z", value: 1, source: "strava" },
    ], BERLIN);
    expect(days[0]!.workouts).toBe(1);
  });

  test("a night recorded by the watch AND a sleep app is one night, not two", () => {
    // Summed, this is 900 minutes — over the 1440 cap only for a longer night, but ALWAYS wrong.
    // And when it does breach the cap, `sanitizeHealthDay` nulls it and the user's sleep vanishes
    // from the screen entirely rather than merely being overstated.
    const days = aggregateDays([
      { metric: "asleep_minutes", start: "2026-03-09T22:00:00Z", end: "2026-03-10T05:30:00Z", value: 450, source: "watch" },
      { metric: "asleep_minutes", start: "2026-03-09T22:10:00Z", end: "2026-03-10T05:40:00Z", value: 450, source: "pillow" },
    ], BERLIN);
    expect(days[0]!.asleep_minutes).toBe(450);
  });

  test("sends only what the server keeps: a total past its range is nulled on the phone too (#557)", () => {
    // Every SAMPLE is in range and the day's TOTAL is not: one source's overlapping nights. The
    // server checks the total (`sanitizeHealthDay`), so a day whose only metric this was went out,
    // was dropped, and every first sync that sent it came back one day short.
    const night = (start: string, end: string): HealthSample =>
      ({ metric: "asleep_minutes", start, end, value: 800, source: "watch" });
    const nights = [
      night("2026-03-09T20:00:00Z", "2026-03-10T09:20:00Z"),
      night("2026-03-09T21:00:00Z", "2026-03-10T10:20:00Z"),
    ];
    expect(aggregateDays(nights, BERLIN)).toEqual([]);

    const days = aggregateDays([...nights, at("steps", "2026-03-10T12:00:00Z", 5000)], BERLIN);
    expect(days.map((d) => [d.asleep_minutes, d.steps])).toEqual([[null, 5000]]);
    for (const d of days) expect(sanitizeHealthDay(d)).toEqual(d);
  });

  test("a body metric still takes the latest reading, whichever source it came from", () => {
    const days = aggregateDays([
      from("scale", "weight_kg", "2026-03-10T06:00:00Z", 94),
      from("phone", "weight_kg", "2026-03-10T19:00:00Z", 92),
    ], BERLIN);
    expect(days[0]!.weight_kg).toBe(92);
  });

  test("samples with no source at all are treated as one source", () => {
    // The canned source and any older client omit it. Summing them as one is exactly the old
    // behaviour, which is right: there is no evidence of a second recorder.
    const days = aggregateDays([
      at("steps", "2026-03-10T09:00:00Z", 4000),
      at("steps", "2026-03-10T18:00:00Z", 3000),
    ], BERLIN);
    expect(days[0]!.steps).toBe(7000);
  });
});

describe("metricTrend", () => {
  const day = (date: string, patch: Record<string, number>) =>
    ({ ...emptyHealthDay(date), ...patch });

  test("compares the latest reading against the OTHER days, not against itself", () => {
    // 92 today, and 90 on average before it. A mean that includes today reports +1.5 rather than
    // the +2 the user actually moved, and understates every change by a factor of (n-1)/n.
    const days = [
      day("2026-03-13", { weight_kg: 92 }),
      day("2026-03-12", { weight_kg: 90 }),
      day("2026-03-11", { weight_kg: 90 }),
      day("2026-03-10", { weight_kg: 90 }),
    ];
    const t = metricTrend(healthField("weight_kg")!, days)!;
    expect(t.latest).toBe(92);
    expect(t.delta).toBe(2);
    expect(t.moved).toBe(true);
  });

  test("takes the most recent day that HAS the metric, not the most recent day", () => {
    const days = [day("2026-03-13", { steps: 100 }), day("2026-03-12", { weight_kg: 91 })];
    expect(metricTrend(healthField("weight_kg")!, days)!.latest).toBe(91);
  });

  test("one reading has nothing to compare against, and says so", () => {
    // Not "no change": there is no baseline at all. Reporting a confident zero from one data point
    // is the same lie as drawing a flat line through days nothing was recorded.
    const t = metricTrend(healthField("weight_kg")!, [day("2026-03-13", { weight_kg: 92 })])!;
    expect(t.latest).toBe(92);
    expect(t.delta).toBeNull();
    expect(t.moved).toBe(false);
  });

  test("a move inside the noise band does not get an arrow", () => {
    const days = [
      day("2026-03-13", { weight_kg: 90.5 }),
      day("2026-03-12", { weight_kg: 90 }),
      day("2026-03-11", { weight_kg: 90 }),
    ];
    expect(metricTrend(healthField("weight_kg")!, days)!.moved).toBe(false);
  });

  test("no reading at all is no row", () => {
    expect(metricTrend(healthField("weight_kg")!, [day("2026-03-13", { steps: 10 })])).toBeNull();
  });
});

describe("healthDayIsEmpty", () => {
  test("an untouched day is empty", () => {
    expect(healthDayIsEmpty(emptyHealthDay("2026-03-10"))).toBe(true);
  });

  test("one metric is enough to make it worth storing", () => {
    expect(healthDayIsEmpty({ ...emptyHealthDay("2026-03-10"), steps: 12 })).toBe(false);
  });

  test("a zero is a measurement, not an absence", () => {
    expect(healthDayIsEmpty({ ...emptyHealthDay("2026-03-10"), steps: 0 })).toBe(false);
  });
});

describe("sanitizeHealthDay", () => {
  test("keeps a plausible day intact", () => {
    const day = { ...emptyHealthDay("2026-03-10"), weight_kg: 92, steps: 8000, asleep_minutes: 430 };
    expect(sanitizeHealthDay(day)).toEqual(day);
  });

  test("nulls an out-of-range metric rather than rejecting the whole day", () => {
    // The client is not trusted, but one bad metric out of fifteen is not a reason to lose the
    // other fourteen — and a 422 here would make the phone retry a batch that can never succeed.
    const out = sanitizeHealthDay({ ...emptyHealthDay("2026-03-10"), weight_kg: 4000, steps: 8000 });
    expect(out!.weight_kg).toBeNull();
    expect(out!.steps).toBe(8000);
  });

  test("refuses a day whose date is not a calendar date", () => {
    expect(sanitizeHealthDay({ ...emptyHealthDay("2026-02-31"), steps: 10 })).toBeNull();
    expect(sanitizeHealthDay({ ...emptyHealthDay("not-a-date"), steps: 10 })).toBeNull();
  });

  test("refuses a day that carries nothing", () => {
    expect(sanitizeHealthDay(emptyHealthDay("2026-03-10"))).toBeNull();
  });

  test("coerces a non-numeric value to null instead of storing it", () => {
    const day = { ...emptyHealthDay("2026-03-10"), steps: "8000" as unknown as number, weight_kg: 92 };
    expect(sanitizeHealthDay(day)!.steps).toBeNull();
  });
});

describe("mealHasNutrition", () => {
  const empty = {
    kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0,
    satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0,
  };

  test("an all-zero meal is not worth writing", () => {
    expect(mealHasNutrition(empty)).toBe(false);
  });

  test("one nutrient is enough", () => {
    expect(mealHasNutrition({ ...empty, kcal: 120 })).toBe(true);
  });
});

describe("formatHealthValue", () => {
  test("sleep reads as hours and minutes, not as a three-digit minute count", () => {
    expect(formatHealthValue(healthField("asleep_minutes")!, 387, "en")).toBe("6h 27m");
    expect(formatHealthValue(healthField("in_bed_minutes")!, 427, "en")).toBe("7h 7m");
  });

  test("under an hour stays in minutes — 11 minutes of exercise is 11 minutes", () => {
    expect(formatHealthValue(healthField("exercise_minutes")!, 11, "en")).toBe("11min");
    expect(formatHealthValue(healthField("exercise_minutes")!, 59, "en")).toBe("59min");
    expect(formatHealthValue(healthField("exercise_minutes")!, 60, "en")).toBe("1h 0m");
  });

  test("a kcal figure never groups thousands, in any language", () => {
    expect(formatHealthValue({ unit: "kcal", decimals: 0 }, 2000, "en")).toBe("2000kcal");
    expect(formatHealthValue({ unit: "kcal", decimals: 0 }, 2000, "de")).toBe("2000kcal");
    expect(formatHealthValue({ unit: "kcal", decimals: 0 }, 2000, "ru")).toBe("2000ккал");
    for (const lang of LANGS) {
      expect(formatHealthValue({ unit: "kcal", decimals: 0 }, 2000, lang).startsWith("2000"), lang).toBe(true);
    }
  });

  test("every other metric keeps its own unit and precision", () => {
    expect(formatHealthValue(healthField("weight_kg")!, 93.75, "en")).toBe("93.8kg");
    // GROUPED, because only kcal is the product-wide exception — a step count still takes the
    // language's own thousands separator.
    expect(formatHealthValue(healthField("steps")!, 9887, "en")).toBe("9,887");
    expect(formatHealthValue(healthField("steps")!, 9887, "de")).toBe("9.887");
    expect(formatHealthValue(healthField("weight_kg")!, 93.75, "de")).toBe("93,8kg");
    // The unit is READ ALOUD inside `trendSummary`, so Russian spells it.
    expect(formatHealthValue(healthField("weight_kg")!, 93.75, "ru")).toBe("93,8кг");
    expect(formatHealthValue(healthField("exercise_minutes")!, 90, "ru")).toBe("1ч 30мин");
    expect(formatHealthValue(healthField("vo2max")!, 42.1, "en")).toBe("42.1ml/kg/min");
  });
});


describe("mealFingerprint", () => {
  const base = {
    version: 2,
    ts: "2026-08-01T12:34:56.000Z",
    date: "2026-08-01",
    logged_zone: "Europe/Berlin",
    kcal: 500,
    protein_g: 40,
    carbs_g: 56,
    fat_g: 8,
    satfat_g: 2,
    fiber_g: 1,
    sugar_g: 0.1,
    sodium_mg: 400,
  };
  const fingerprint = (meal: Record<string, unknown>) => mealFingerprint(meal as never);

  test("is deterministic, short, and fixed across runtimes", () => {
    expect(mealFingerprint(base)).toBe("55243f57");
    expect(mealFingerprint({ ...base })).toBe("55243f57");
  });

  test("changes with the sample instant, day, zone, version, and each mirrored nutrient", () => {
    const changes: [string, Record<string, unknown>][] = [
      ["version", { version: 3 }],
      ["ts", { ts: "2026-08-01T12:34:57.000Z" }],
      ["date", { date: "2026-07-31" }],
      ["logged_zone", { logged_zone: "America/New_York" }],
      ["kcal", { kcal: 501 }],
      ["protein_g", { protein_g: 41 }],
      ["carbs_g", { carbs_g: 57 }],
      ["fat_g", { fat_g: 9 }],
      ["satfat_g", { satfat_g: 3 }],
      ["fiber_g", { fiber_g: 2 }],
      ["sugar_g", { sugar_g: 0.2 }],
      ["sodium_mg", { sodium_mg: 401 }],
    ];
    for (const [field, patch] of changes) {
      expect(fingerprint({ ...base, ...patch })).not.toBe(mealFingerprint(base));
    }
  });

  test("ignores verdicts and their targets, focus, the open question, and photo metadata", () => {
    const ignored: [string, Record<string, unknown>][] = [
      ["verdicts", { verdicts: { weight: "bad", sodium: "warn" } }],
      ["targets behind the verdicts", { targets: { kcal: 1200 } }],
      ["focus", { focus: { minutes: 20, completed: true } }],
      ["question", { question: { text: "Was this half?", options: ["Yes", "No"] } }],
      ["photo count", { photos: 3 }],
      ["photo compression", { photo_compression: 0.7 }],
      ["photo edge", { photo_max_edge: 1200 }],
    ];
    for (const [field, patch] of ignored) {
      expect(fingerprint({ ...base, ...patch }), field).toBe(mealFingerprint(base));
    }
  });
});
