// The stored target against a new goal or height, two answers at once, and unconfirmed scale jumps (calodex_app#4899).
import { beforeEach, describe, expect, it } from "bun:test";
import { dateMinus, emptyHealthDay, localDate, type PatchProfileRequest, type WeightEntry } from "@eait/shared";
import { configDefaults } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { fakePush } from "../push/fake.ts";
import { logMail } from "../mail/log.ts";
import { memoryStore } from "../store.memory.ts";
import type { Store } from "../store.ts";
import { patchProfile, type EngineDeps } from "./index.ts";
import { recordHealthDays } from "./health.ts";
import { changeWeighIn, trustedWeights, weights } from "./weights.ts";

let store: Store;
let deps: EngineDeps;
beforeEach(() => {
  store = memoryStore();
  deps = {
    store, push: fakePush(), mail: logMail(), llm: demoPorts(),
    config: { ...configDefaults(), port: 0, databaseUrl: "memory://test", llmProvider: "demo", llmModel: "demo", llmApiKey: "unused" },
  };
});

async function account(over: PatchProfileRequest = {}): Promise<string> {
  const { userId } = await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
  const out = await patchProfile(deps, userId, {
    goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70, target_weight_kg: 60,
    activity: "some", pace: "steady", country: "de", restrictions: [], complete_onboarding: true, ...over,
  });
  if (!out?.ok) throw new Error("onboarding failed");
  return userId;
}

describe("C4: a target against the goal", () => {
  it("refuses one being set, and writes nothing", async () => {
    const u = await account();
    expect(await patchProfile(deps, u, { goal: "gain", target_weight_kg: 65 })).toEqual({
      ok: false, rejected: { error: "invalid-profile", field: "target_weight_kg", reason: "target-against-goal" },
    });
    expect((await store.getProfile(u))!.goal).toBe("lose");
  });
  it("lets go of the stored one when the goal turns round, and keeps one that still fits", async () => {
    const u = await account();
    const out = await patchProfile(deps, u, { goal: "gain" });
    expect(out?.ok && out.view.profile).toMatchObject({ goal: "gain", target_weight_kg: null });
    const v = await account();
    await patchProfile(deps, v, { goal: "maintain" });
    expect((await store.getProfile(v))!.target_weight_kg).toBe(60);
  });
  it("always records a weight, even past the target", async () => {
    const u = await account();
    await patchProfile(deps, u, { weight_kg: 59 });
    expect(await store.getProfile(u)).toMatchObject({ weight_kg: 59, target_weight_kg: 60 });
  });
});

it("D6: a corrected height drops a target it makes unhealthy", async () => {
  const u = await account();
  await patchProfile(deps, u, { height_cm: 170 });
  expect((await store.getProfile(u))!.target_weight_kg).toBe(60);
  await patchProfile(deps, u, { height_cm: 190 });
  expect(await store.getProfile(u)).toMatchObject({ height_cm: 190, target_weight_kg: null });
});

it("D7: a diet and a medical answer at the same moment both stay", async () => {
  const u = await account();
  await Promise.all([patchProfile(deps, u, { diet: ["vegetarian"] }), patchProfile(deps, u, { medical: ["kidneys"] })]);
  expect([...(await store.getProfile(u))!.restrictions].sort()).toEqual(["kidneys", "vegetarian"]);
});

describe("C3: one bad scale reading", () => {
  const today = localDate(configDefaults().timezone);
  const ago = (n: number) => dateMinus(today, n);
  const entry = (kg: number, i: number, source: WeightEntry["source"] = "health"): WeightEntry => ({ date: ago(10 - i), kg, source });
  const kept = (log: WeightEntry[]) => trustedWeights(log).map((w) => w.kg);

  it("is held until the next one confirms it, and never holds the good one after it", () => {
    expect(kept([96, 70].map((kg, i) => entry(kg, i)))).toEqual([96]);
    expect(kept([96, 70, 95].map((kg, i) => entry(kg, i)))).toEqual([96, 95]);
    expect(kept([96, 70, 70.5].map((kg, i) => entry(kg, i)))).toEqual([96, 70, 70.5]);
    expect(kept([entry(96, 0), entry(70, 1, "manual")])).toEqual([96, 70]);
  });

  it("earns no badge, and does not reach the plan when the typed weight is deleted", async () => {
    const u = await account();
    await store.putWeight(u, ago(1), 69);
    await recordHealthDays(deps, u, [{ ...emptyHealthDay(ago(5)), weight_kg: 71 }]);
    const before = (await store.getMilestones(u)).map((m) => m.badge_id);
    await recordHealthDays(deps, u, [{ ...emptyHealthDay(ago(2)), weight_kg: 45 }]);
    expect((await store.getMilestones(u)).map((m) => m.badge_id)).toEqual(before);
    await changeWeighIn(deps, u, ago(0), null);
    expect((await store.getProfile(u))!.weight_kg).toBe(69);
  });
});

describe("F5: a weight typed after the account's day moved back", () => {
  // `/start` dates by the server's zone and the browser by its own; a flight west does the same.
  const tomorrow = dateMinus(localDate(configDefaults().timezone), -1);

  it("is the newest one, and replaces the weigh-in already dated tomorrow", async () => {
    const u = await account();
    await store.putWeight(u, tomorrow, 98);
    await patchProfile(deps, u, { weight_kg: 80 });
    const w = (await weights(deps, u, "all"))!;
    expect(w.latest).toEqual({ date: tomorrow, kg: 80, source: "manual" });
    expect((await store.getProfile(u))!.weight_kg).toBe(80);
  });

  it("stands over a scale reading dated tomorrow, and a deletion then follows the log", async () => {
    const u = await account();
    await store.putHealthDays(u, [{ ...emptyHealthDay(tomorrow), weight_kg: 72 }]);
    await patchProfile(deps, u, { weight_kg: 71 });
    expect((await weights(deps, u, "all"))!.latest!.kg).toBe(71);
    await changeWeighIn(deps, u, tomorrow, null);
    const p = (await store.getProfile(u))!;
    expect(p.weight_kg).toBe(72);
    // Never stamped in the future, which would hold back a scale reading taken in the meantime.
    expect(Date.parse(p.weight_measured_at!)).toBeLessThanOrEqual(Date.now());
  });
});
