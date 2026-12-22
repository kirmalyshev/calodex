// The writes that land a meal: once per intended act, whole or not at all (calodex_app#4899).
import { beforeEach, describe, expect, it } from "bun:test";
import { grantEveryAccount } from "../dev/grant.ts";
import { configDefaults, type Config } from "../config.ts";
import { DEMO_LABEL, demoPorts } from "../llm/demo.ts";
import { memoryStore } from "../store.memory.ts";
import type { Store } from "../store.ts";
import { fakePush } from "../push/fake.ts";
import { logMail } from "../mail/log.ts";
import { localDate } from "@eait/shared";
import { drainJobs, editMeal, logNumbersMeal, logPhotoMeal, logSavedMeal, patchProfile, photoJob, queuePhoto, reanalyzeMeal, removePhotoJob, saveMealFromLog, startJobs, type EngineDeps } from "./index.ts";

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

const jpeg = () => new Uint8Array([0xff, 0xd8, 1, 1, 1, 1, 1, 1, 1, 1]);

describe("a label meal read again (D2)", () => {
  it("keeps the servings the person set, in the count and in the numbers", async () => {
    const one = await logPhotoMeal(deps, user, { images: [async () => jpeg()], caption: DEMO_LABEL });
    if (one.kind !== "logged") throw new Error(one.kind);
    await editMeal(deps, user, one.mealId, { servings: 3 });
    const before = (await store.getMeal(user, one.mealId))!;
    expect((await reanalyzeMeal(deps, user, one.mealId)).kind).toBe("updated");
    const after = (await store.getMeal(user, one.mealId))!;
    expect(after.label).toEqual({ servings: 3 });
    expect(after.kcal).toBe(before.kcal);
    expect(after.items[0]!.grams).toBe(before.items[0]!.grams);
  });
});

describe("a photo removed from the queue (D3)", () => {
  it("is neither charged nor read when nobody has started it", async () => {
    let calls = 0;
    const llm = demoPorts();
    deps = { ...deps, llm: { ...llm, analyzePhoto: (...a) => { calls++; return llm.analyzePhoto(...a); } } };
    await queuePhoto(deps, user, { images: [async () => jpeg()], clientId: "gone" });
    await removePhotoJob(deps, user, "gone");
    startJobs(deps);
    for (let i = 0; i < 200 && (await store.getJob(user, "gone"))!.state !== "settled"; i++) await Bun.sleep(10);
    await drainJobs(deps, 1000);
    expect((await store.getJob(user, "gone"))!.state).toBe("settled");
    expect((await photoJob(deps, user, "gone"))!.kind).toBe("removed");
    expect(calls).toBe(0);
    expect(await store.countUserAnalyses(user)).toBe(0);
  });
});

describe("one ingredient edited over an older read (B4)", () => {
  const plate = async () => {
    const id = crypto.randomUUID();
    await store.insertMeal({
      id, user_id: user, ts: new Date().toISOString(), date: localDate(CONFIG.timezone), isFood: true,
      items: [
        { name: "Rice", grams: 200, kcal: 260, kcal_per_100g: 130, protein_g: 5, carbs_g: 56, fat_g: 1 },
        { name: "Cheese", grams: 100, kcal: 400, protein_g: 25, carbs_g: 0, fat_g: 33 },
      ],
      kcal: 660, protein_g: 30, carbs_g: 56, fat_g: 34, satfat_g: 2, fiber_g: 3, sugar_g: 4, sodium_mg: 300,
      verdicts: {}, healthScore: null, confidence: "high", notes: "", corrected: false, model: "test",
    });
    return id;
  };
  const items = async (id: string) => (await store.getMeal(user, id))!.items.map((i) => [i.name, i.grams, i.kcal]);

  it("changes that one and keeps what the chat added meanwhile", async () => {
    const id = await plate();
    expect((await editMeal(deps, user, id, { item: { index: 0, name: "Rice", grams: 150 } })).kind).toBe("updated");
    expect(await items(id)).toEqual([["Rice", 150, 195], ["Cheese", 100, 400]]);
    expect((await store.getMeal(user, id))!.kcal).toBe(595);
  });

  it("removes by name wherever it moved to, and refuses one that is gone", async () => {
    const id = await plate();
    expect((await editMeal(deps, user, id, { item: { index: 0, name: "Cheese", remove: true } })).kind).toBe("updated");
    expect(await items(id)).toEqual([["Rice", 200, 260]]);
    expect(await editMeal(deps, user, id, { item: { index: 1, name: "Cheese", grams: 50 } })).toEqual({ kind: "meal-changed" });
    expect((await editMeal(deps, user, id, { item: { index: 0, name: "Rice", grams: 0 } })).kind).toBe("target-gone");
    expect(await items(id)).toEqual([["Rice", 200, 260]]);
  });
});
