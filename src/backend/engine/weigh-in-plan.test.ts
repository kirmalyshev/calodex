// "Your plan" reads the targets off the profile and the curve off the weights: one weigh-in must move both.
import { expect, it } from "bun:test";
import { explainTargets } from "@eait/shared";
import { configDefaults } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { fakePush } from "../push/fake.ts";
import { logMail } from "../mail/log.ts";
import { memoryStore } from "../store.memory.ts";
import { patchProfile, type EngineDeps } from "./index.ts";
import { weights } from "./weights.ts";

it("a weigh-in moves the targets and the start of the curve together", async () => {
  const store = memoryStore();
  const deps: EngineDeps = {
    store, push: fakePush(), mail: logMail(), llm: demoPorts(),
    config: { ...configDefaults(), port: 0, databaseUrl: "memory://test", llmProvider: "demo", llmModel: "demo", llmApiKey: "unused" },
  };
  const { userId } = await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
  await patchProfile(deps, userId, {
    goal: "lose", sex: "female", birth_year: 1990, height_cm: 172, weight_kg: 90, target_weight_kg: 70,
    activity: "some", pace: "steady", country: "de", restrictions: [], complete_onboarding: true,
  });
  const read = async () => ({
    kcal: explainTargets((await store.getProfile(userId))!).targets.kcal,
    from: (await weights(deps, userId, "all"))!.projection!.currentKg,
  });
  const before = await read();
  await patchProfile(deps, userId, { weight_kg: 84 });
  const after = await read();
  expect([before.from, after.from]).toEqual([90, 84]);
  expect(after.kcal).toBeLessThan(before.kcal);
});
