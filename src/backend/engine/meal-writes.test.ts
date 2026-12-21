// The writes that land a meal: once per intended act, whole or not at all (calodex_app#4899).
import { beforeEach, describe, expect, it } from "bun:test";
import { grantEveryAccount } from "../dev/grant.ts";
import { configDefaults, type Config } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { memoryStore } from "../store.memory.ts";
import type { Store } from "../store.ts";
import { fakePush } from "../push/fake.ts";
import { logMail } from "../mail/log.ts";
import { localDate } from "@eait/shared";
import { logNumbersMeal, logSavedMeal, patchProfile, saveMealFromLog, type EngineDeps } from "./index.ts";

const CONFIG: Config = {
  ...configDefaults(), port: 0, databaseUrl: "memory://test", llmProvider: "demo", llmModel: "demo", llmApiKey: "unused",
};
let store: Store;
let deps: EngineDeps;
let user: string;

const meals = () => store.mealsForDate(user, localDate(CONFIG.timezone));

beforeEach(async () => {
  store = grantEveryAccount(memoryStore(), 1_000_000);
  deps = { store, config: CONFIG, llm: demoPorts(), push: fakePush(), mail: logMail() };
  user = (await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en")).userId;
  const out = await patchProfile(deps, user, {
    goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70, target_weight_kg: 65,
    activity: "some", pace: "steady", country: "de", restrictions: [], complete_onboarding: true,
  });
  if (!out?.ok) throw new Error(JSON.stringify(out));
});

describe("a saved meal logged again (D4)", () => {
  it("is one meal for one tap, however often the tap is sent", async () => {
    const typed = await logNumbersMeal(deps, user, { name: "Rice", kcal: 300, protein_g: 5, fat_g: 1, carbs_g: 60 });
    if (typed.kind !== "logged") throw new Error(typed.kind);
    const saved = await saveMealFromLog(deps, user, typed.mealId);
    if (saved.kind !== "saved") throw new Error(saved.kind);

    const first = await logSavedMeal(deps, user, saved.meal.id, 0, "tap-1");
    expect(await logSavedMeal(deps, user, saved.meal.id, 0, "tap-1")).toEqual(first);
    expect(await meals()).toHaveLength(2);

    await logSavedMeal(deps, user, saved.meal.id, 0, "tap-2");
    expect(await meals()).toHaveLength(3);
  });
});
