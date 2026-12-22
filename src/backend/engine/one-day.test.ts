// One day through every surface: plan 1,800, +200 burned, 1,850 eaten, so 150 left everywhere (Kirill, 21 Dec).
import { beforeEach, describe, expect, it } from "bun:test";
import { dateMinus, dayBudget, explainTargets, kcalCardState, localDate, type MealRecord, type Profile } from "@eait/shared";
import { configDefaults, type Config } from "../config.ts";
import { grantEveryAccount } from "../dev/grant.ts";
import { demoPorts } from "../llm/demo.ts";
import { buildCoachContext } from "../llm/prompt.ts";
import type { CoachContext, TextInput } from "../llm/port.ts";
import { logMail } from "../mail/log.ts";
import { fakePush, type FakePush } from "../push/fake.ts";
import { memoryStore } from "../store.memory.ts";
import type { Store } from "../store.ts";
import { telegramHandlers } from "../telegram/handlers.ts";
import { average, chatHistory, day, days, drainJobs, focusMeal, handleText, logPhotoMeal, patchProfile, photoJob, queuePhoto, startJobs, week, type EngineDeps } from "./index.ts";
import { judged } from "./day-ledger.ts";
import { evaluateMilestones } from "./milestones.ts";
import { dailyNotification } from "./notify.ts";

const CONFIG: Config = { ...configDefaults(), port: 0, databaseUrl: "memory://test", llmProvider: "demo", llmModel: "demo", llmApiKey: "unused" };
const TODAY = localDate(CONFIG.timezone);
const PLAN = 1800;
const LEFT = 150;

let store: Store;
let push: FakePush;
let deps: EngineDeps;
let userId: string;
let profile: Profile;

const meal = (kcal: number, date = TODAY, over: Partial<MealRecord> = {}): MealRecord => ({
  id: crypto.randomUUID(), user_id: userId, ts: new Date(`${date}T12:00:00Z`).toISOString(), date, isFood: true,
  items: [{ name: "Soup", name_en: "soup", grams: 300, kcal, protein_g: 40, carbs_g: 40, fat_g: 10, kcal_per_100g: 100 }],
  kcal, protein_g: 140, carbs_g: 40, fat_g: 10, satfat_g: 1, fiber_g: 5, sugar_g: 5, sodium_mg: 300,
  verdicts: {}, confidence: "high", notes: "", corrected: false, model: null, healthScore: null, ...over,
} as MealRecord);

/** Apple Health's active energy `extra` kcal beyond the days the plan already counts. */
const burn = (date: string, extra: number) => store.putHealthDays(userId, [{
  ...Object.fromEntries(["steps", "resting_kcal", "exercise_minutes", "distance_m", "asleep_minutes", "in_bed_minutes", "weight_kg", "workouts"].map((k) => [k, null])),
  date, active_kcal: explainTargets(profile).basis.activityDeltaKcal! + extra,
} as never]);

/** Her weight is the one that puts the plan on exactly 1,800. */
function onPlan(base: Record<string, unknown>): number {
  for (let kg = 60; kg < 120; kg += 0.1) {
    const weight_kg = Math.round(kg * 10) / 10;
    if (explainTargets({ ...base, weight_kg, restrictions: [], addback_burned: true, addback_rollover: true } as unknown as Profile).targets.kcal === PLAN) return weight_kg;
  }
  throw new Error("no weight lands on the plan");
}

beforeEach(async () => {
  store = grantEveryAccount(memoryStore(), 1_000_000);
  push = fakePush();
  deps = { store, config: { ...CONFIG }, llm: demoPorts(), push, mail: logMail() };
  userId = (await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en")).userId;
  const base = { goal: "maintain", sex: "female", birth_year: 1990, height_cm: 165, activity: "few", pace: "steady" };
  const out = await patchProfile(deps, userId, { ...base, weight_kg: onPlan(base), country: "de", restrictions: [], complete_onboarding: true } as never);
  if (!out?.ok) throw new Error(`onboarding failed: ${JSON.stringify(out)}`);
  await store.addIdentity(userId, "google", "g-one-day");
  profile = (await store.getProfile(userId))!;
  expect(explainTargets(profile).targets.kcal).toBe(PLAN);
  await burn(TODAY, 200);
});

describe("the same day on every surface", () => {
  it("Home, the diary, the strip, the week and Health read one answer", async () => {
    await store.insertMeal(meal(1000));
    await store.insertMeal(meal(850));
    const d = (await day(deps, userId))!;
    expect(d.calories).toEqual({ plan: PLAN, burned: 200, rollover: 0, target: 2000, eaten: 1850, left: LEFT, over: 0, fill: 0.925, guessed: false });
    // What a shipped build still subtracts from the same answer.
    expect(d.targets.kcal - d.totals.kcal).toBe(LEFT);
    expect(kcalCardState(dayBudget(d, TODAY, profile.goal), false)).toEqual({ figure: LEFT, label: "left", guessed: false });

    const strip = (await days(deps, userId, dateMinus(TODAY, 6), TODAY))!;
    expect(strip.days.at(-1)!.calories).toEqual(d.calories);
    expect(strip.days.at(-1)!.kcal).toBe(1850);
    expect(strip.targetKcal).toBe(PLAN);
    expect((await week(deps, userId, 7))![0]!.calories).toEqual(d.calories);
    expect((await average(deps, userId, 0))!.days.find((x) => x.date === TODAY)!.kcal).toBe(1850);
  });

  it("a stored workout changes no calorie figure on any surface, with the add-back on or off", async () => {
    await store.insertMeal(meal(1000));
    await store.insertMeal(meal(850));
    const figures = async () => ({
      home: (await day(deps, userId))!.calories,
      strip: (await days(deps, userId, dateMinus(TODAY, 6), TODAY))!.days.at(-1)!.calories,
      week: (await week(deps, userId, 7))![0]!.calories,
      average: (await average(deps, userId, 0))!.days.find((x) => x.date === TODAY)!.kcal,
    });
    const workout = {
      id: crypto.randomUUID(), kind: 37,
      start: `${TODAY}T17:42:00.000Z`, end: `${TODAY}T18:14:00.000Z`,
      kcal: 231, activeEnergy: true,
    };

    const beforeOn = await figures();
    await store.putHealthDays(userId, [], [{ date: TODAY, items: [workout] }]);
    expect(await store.healthWorkoutsForDate(userId, TODAY)).toHaveLength(1);
    expect(await figures()).toEqual(beforeOn);

    await store.putHealthDays(userId, [], [{ date: TODAY, items: [] }]);
    await patchProfile(deps, userId, { addback_burned: false });
    const beforeOff = await figures();
    await store.putHealthDays(userId, [], [{ date: TODAY, items: [workout] }]);
    expect(await figures()).toEqual(beforeOff);
  });

  it("the day response carries the total minutes and the longest workout's kind", async () => {
    const workout = (hour: number, minutes: number, kind: number) => {
      const start = new Date(`${TODAY}T${String(hour).padStart(2, "0")}:00:00.000Z`);
      return {
        id: crypto.randomUUID(), kind,
        start: start.toISOString(), end: new Date(start.getTime() + minutes * 60_000).toISOString(),
        kcal: null, activeEnergy: true,
      };
    };
    await store.putHealthDays(userId, [], [{
      date: TODAY,
      items: [workout(8, 32, 37), workout(18, 46, 52)],
    }]);

    expect((await day(deps, userId))!.workouts).toEqual({ minutes: 78, kind: 52 });
  });

  it("the router and the coach are told 150 left", async () => {
    await store.insertMeal(meal(1850));
    let routed: TextInput | null = null;
    let coached: CoachContext | null = null;
    const demo = demoPorts();
    const llm = {
      ...demo,
      routeText: async (i: TextInput) => { routed = i; return demo.routeText(i); },
      coach: async (i: Parameters<typeof demo.coach>[0], t: Parameters<typeof demo.coach>[1]) => {
        coached = i.context;
        return { reply: "ok", suggestions: [], focus: "kcal" as const, ...(t ? {} : {}) };
      },
    };
    const out = await handleText({ ...deps, llm }, userId, { text: "how many calories do I have left today?" });
    expect(routed!.calories.left).toBe(LEFT);
    const text = buildCoachContext(coached!);
    expect(text).toContain(`Left today: ${LEFT}kcal,`);
    expect(text).toContain(`${TODAY}: 1850kcal (-${LEFT} vs target)`);
    expect(out).toMatchObject({ kind: "answered", focus: { nutrient: "kcal", eaten: 1850, target: 2000 } });
  });

  it("the counted push says 150 left", async () => {
    await store.putPushToken(userId, "ExponentPushToken[one-day]", "ios");
    const plate = await demoPorts().analyzePhoto({ images: [new Uint8Array([1])], profile, targets: explainTargets(profile).targets });
    const jpeg = new Uint8Array(12).fill(1); jpeg[0] = 0xff; jpeg[1] = 0xd8;
    const clientId = crypto.randomUUID();
    startJobs(deps);
    await store.insertMeal(meal(1850 - Math.round(plate.kcal)));
    await queuePhoto(deps, userId, { images: [async () => jpeg], clientId });
    for (let i = 0; i < 400 && ((await photoJob(deps, userId, clientId))?.kind !== "settled" || push.sent.length === 0); i++) await Bun.sleep(10);
    await drainJobs(deps, 1000);
    const { calories } = (await day(deps, userId))!;
    expect(push.sent).toHaveLength(1);
    expect(push.sent[0]!.body).toContain(`${calories.left}kcal left`);
    expect(Math.abs(calories.left - LEFT)).toBeLessThanOrEqual(5);
  });

  it("the evening push reads the day's target, and tomorrow starts from the plan", async () => {
    await store.putEntitlement(userId, {
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(), productId: "monthly", eventAt: new Date().toISOString(),
    } as never);
    await store.insertMeal(meal(1850));
    const on = (await dailyNotification(deps, userId, TODAY))!;
    expect(on.id).toBe("evening");
    expect(on.title + on.body).toContain("1850");
    expect(on.title + on.body).toContain("2000");
    await store.insertMeal(meal(300));
    const over = (await dailyNotification(deps, userId, TODAY))!;
    expect(over.title + over.body).toContain(`${LEFT} over`);
    expect(over.title + over.body).toContain("1800");
  });

  it("Telegram's /today reads 1850 of 2000", async () => {
    await store.addIdentity(userId, "telegram", "7000000999");
    await store.insertMeal(meal(1850));
    const sent: string[] = [];
    await telegramHandlers(deps).today(7_000_000_999, { send: async (t: string) => { sent.push(t); }, edit: async () => {}, answer: async () => {} } as never);
    expect(sent[0]).toContain("1850");
    expect(sent[0]).toContain("2000");
  });

  it("a logged meal's answer carries the day it landed on", async () => {
    await store.insertMeal(meal(900));
    const jpeg = new Uint8Array(12).fill(1); jpeg[0] = 0xff; jpeg[1] = 0xd8;
    const r = await logPhotoMeal(deps, userId, { images: [async () => jpeg] });
    if (r.kind !== "logged") throw new Error(r.kind);
    expect(r.calories).toEqual((await day(deps, userId))!.calories);
  });

  it("a badge judges a closed day by that day's own target", async () => {
    const closed = dateMinus(TODAY, 3);
    // 2,150 is past +10% of the plan (1,980) and inside +10% of a 2,000 day.
    await store.insertMeal(meal(2150, closed));
    await evaluateMilestones(deps, userId, true);
    expect((await store.getMilestones(userId)).map((m) => m.badge_id)).not.toContain("10-one-hit-wonder");
    await burn(closed, 200);
    await evaluateMilestones(deps, userId, true);
    expect((await store.getMilestones(userId)).map((m) => m.badge_id)).toContain("10-one-hit-wonder");
  });

  it("a verdict follows its day's target, on the diary and in the thread", async () => {
    // The first kcal the plan calls high that the day's own 2,000 does not.
    const word = async (kcal: number, date: string) => (await judged(deps, userId, [meal(kcal, date)]))[0]!.verdicts.weight;
    let kcal = 0;
    for (let k = 400; k < 1500 && kcal === 0; k += 5) if (await word(k, dateMinus(TODAY, 5)) !== "good" && await word(k, TODAY) === "good") kcal = k;
    expect(kcal).toBeGreaterThan(0);
    const stored = meal(kcal, TODAY, { verdicts: { weight: "warn" } });
    await store.insertMeal(stored);
    await store.appendChat(userId, [{ role: "assistant", kind: "meal", mealId: stored.id, event: "logged", speaker: "gabie" }]);
    expect((await day(deps, userId))!.meals[0]!.verdicts.weight).toBe("good");
    const entry = (await chatHistory(deps, userId, {})).entries.find((e) => e.kind === "meal") as { meal: MealRecord };
    expect(entry.meal.verdicts.weight).toBe("good");
    // The phone break's answer is a read of the meal like any other.
    const focused = await focusMeal(deps, userId, stored.id, { completed: true, at: new Date().toISOString() } as never);
    expect(focused!.verdicts.weight).toBe("good");
  });
});
