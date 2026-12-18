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
    const seven = res.badges.find((b) => b.id === "11-loyalty-iii");
    expect(one?.earnedAt).not.toBeNull();
    expect(one?.goalDate).toBe(dates[0]);
    expect(seven?.goalDate).toBe(dates[6]);
  });
});
