// calodex_app#4591: the celebration can name the exact closed day a day-goal badge is for.
import { beforeEach, describe, expect, it } from "bun:test";
import { dateMinus, explainTargets, localDate, type MealRecord } from "@eait/shared";
import { configDefaults, type Config } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { memoryStore } from "../store.memory.ts";
import type { Store } from "../store.ts";
import { fakePush } from "../push/fake.ts";
import { logMail } from "../mail/log.ts";
import { evaluateMilestones, milestones, patchProfile, type EngineDeps } from "./index.ts";

const CONFIG: Config = {
  ...configDefaults(),
  port: 0, databaseUrl: "memory://test",
  llmProvider: "demo", llmModel: "demo", llmApiKey: "unused",
  appleAudiences: ["com.eait.fit.ios"], googleAudiences: ["test.apps.googleusercontent.com"],
};
let store: Store;
let deps: EngineDeps;

const meal = (userId: string, date: string, kcal: number): MealRecord => ({
  isFood: true, items: [], kcal, protein_g: 0, carbs_g: 0, fat_g: 0,
  satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0,
  verdicts: {}, confidence: "high", notes: "",
  id: crypto.randomUUID(), user_id: userId, ts: `${date}T12:00:00Z`, date,
  corrected: false, model: null, healthScore: null,
});

beforeEach(() => {
  store = memoryStore();
  deps = { store, config: CONFIG, llm: demoPorts(), push: fakePush(), mail: logMail() };
});

describe("milestones day-goal metadata", () => {
  it("returns the exact crossing day with each earned day-goal badge", async () => {
    const { userId } = await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
    const out = await patchProfile(deps, userId, {
      goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
      target_weight_kg: 65, activity: "some", pace: "steady", country: "de",
      restrictions: [], complete_onboarding: true,
    });
    if (!out || !out.ok) throw new Error("profile fixture failed");
    const profile = await store.getProfile(userId);
    if (!profile) throw new Error("profile missing");
    const target = explainTargets(profile).targets.kcal;
    const today = localDate(deps.config.timezone);
    const dates = Array.from({ length: 7 }, (_, n) => dateMinus(today, 7 - n));
    for (const d of dates) await store.insertMeal(meal(userId, d, target));

    await evaluateMilestones(deps, userId);
    const res = await milestones(deps, userId);
    if (!res) throw new Error("milestones missing");
    const one = res.badges.find((b) => b.id === "10-one-hit-wonder");
    const two = res.badges.find((b) => b.id === "42-double-take");
    const three = res.badges.find((b) => b.id === "43-hat-trick");
    const seven = res.badges.find((b) => b.id === "11-loyalty-iii");

    expect(one?.earnedAt).not.toBeNull();
    expect(one?.goalDate).toBe(dates[0]);
    expect(two?.earnedAt).not.toBeNull();
    expect(two?.goalDate).toBe(dates[1]);
    expect(three?.earnedAt).not.toBeNull();
    expect(three?.goalDate).toBe(dates[2]);
    expect(seven?.goalDate).toBe(dates[6]);
  });
});

// Kirill, 18 Dec 13:41 (calodex_app#4591): a closed-day badge is earned and shown the next
// morning, on the first app open of the new day — never from a meal write.
describe("closed-day badges are a morning moment", () => {
  const openAccount = async (): Promise<{ userId: string; target: number; today: string }> => {
    const { userId } = await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
    const out = await patchProfile(deps, userId, {
      goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
      target_weight_kg: 65, activity: "some", pace: "steady", country: "de",
      restrictions: [], complete_onboarding: true,
    });
    if (!out || !out.ok) throw new Error("profile fixture failed");
    const profile = await store.getProfile(userId);
    if (!profile) throw new Error("profile missing");
    return { userId, target: explainTargets(profile).targets.kcal, today: localDate(deps.config.timezone) };
  };
  const earned = async (userId: string): Promise<string[]> =>
    (await store.getMilestones(userId)).map((r) => r.badge_id);

  it("a write never awards a closed-day badge, however on-goal the closed day", async () => {
    const { userId, target, today } = await openAccount();
    await store.insertMeal(meal(userId, dateMinus(today, 1), target));
    await evaluateMilestones(deps, userId); // the write path, exactly as a meal write calls it
    expect(await earned(userId)).not.toContain("10-one-hit-wonder");
  });

  it("a write still awards what is not a closed-day badge", async () => {
    const { userId, target, today } = await openAccount();
    for (const n of [1, 2, 3]) await store.insertMeal(meal(userId, dateMinus(today, 1), Math.round(target / 3)));
    await evaluateMilestones(deps, userId);
    expect(await earned(userId)).toContain("19-clean-sweep");
  });

  it("the first open of the new day awards it", async () => {
    const { userId, target, today } = await openAccount();
    await store.insertMeal(meal(userId, dateMinus(today, 1), target));
    await evaluateMilestones(deps, userId);
    const res = await milestones(deps, userId); // what Home reads when the app opens
    expect(await earned(userId)).toContain("10-one-hit-wonder");
    expect(res?.unseen).toContain("10-one-hit-wonder");
  });

  it("awards the second and third on-goal days on a morning open, never a meal write", async () => {
    const { userId, target, today } = await openAccount();
    for (const n of [3, 2, 1]) await store.insertMeal(meal(userId, dateMinus(today, n), target));
    await evaluateMilestones(deps, userId);
    expect(await earned(userId)).not.toContain("42-double-take");
    expect(await earned(userId)).not.toContain("43-hat-trick");
    const res = await milestones(deps, userId);
    expect(res?.unseen).toContain("42-double-take");
    expect(res?.unseen).toContain("43-hat-trick");
    expect(res?.badges.find((b) => b.id === "42-double-take")?.goalDate).toBe(dateMinus(today, 2));
    expect(res?.badges.find((b) => b.id === "43-hat-trick")?.goalDate).toBe(dateMinus(today, 1));
  });

  it("does not bridge an under-floor day between on-goal days", async () => {
    const { userId, target, today } = await openAccount();
    await store.insertMeal(meal(userId, dateMinus(today, 3), target));
    await store.insertMeal(meal(userId, dateMinus(today, 2), 1));
    await store.insertMeal(meal(userId, dateMinus(today, 1), target));
    const res = await milestones(deps, userId);
    expect(res?.unseen).toContain("10-one-hit-wonder");
    expect(res?.unseen).not.toContain("42-double-take");
    expect(res?.unseen).not.toContain("43-hat-trick");
  });

  it("a backfill after the day's first open waits for the next morning", async () => {
    const { userId, target, today } = await openAccount();
    await milestones(deps, userId); // the morning's first open: evaluation runs, nothing to award yet
    await store.insertMeal(meal(userId, dateMinus(today, 1), target)); // the 2pm backfill
    await evaluateMilestones(deps, userId); // its write
    await milestones(deps, userId); // back Home the same day
    expect(await earned(userId)).not.toContain("10-one-hit-wonder");
    // The next morning looks exactly like this to the throttle: the stamp is a day behind.
    await store.stampClosedDayEvaluated(userId, dateMinus(today, 1));
    await milestones(deps, userId);
    expect(await earned(userId)).toContain("10-one-hit-wonder");
  });
});
