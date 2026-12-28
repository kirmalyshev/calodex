// The demo router's not-food phrase: the one way a flow can leave a held line failed, down the same
// road a real not-food reading takes.

import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { configDefaults, type Config } from "../config.ts";
import { DEMO_NOT_FOOD, demoPorts } from "../llm/demo.ts";
import { logMail } from "../mail/log.ts";
import { fakePush } from "../push/fake.ts";
import { memoryStore } from "../store.memory.ts";
import { drainJobs, startJobs } from "./photo-queue.ts";
import { releaseHeldMessages, type EngineDeps } from "./index.ts";

const CONFIG: Config = { ...configDefaults(), port: 0, databaseUrl: "memory://test", llmProvider: "demo", llmModel: "demo", llmApiKey: "unused" };

async function heldStateAfterAccess(text: string): Promise<string | undefined> {
  const store = memoryStore();
  const deps: EngineDeps = { store, llm: demoPorts(), push: fakePush(), mail: logMail(), config: CONFIG };
  const { userId } = await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
  await store.patchProfile(userId, {
    goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70, target_weight_kg: 65,
    activity: "some", pace: "steady", country: "gb", restrictions: [], onboarded_at: new Date().toISOString(),
  });
  const clientId = crypto.randomUUID();
  await store.holdMessage(userId, {
    clientId, text, focusMealId: null, focusMealNote: false,
    capturedAt: new Date().toISOString(), timezone: "Europe/Berlin", maxActive: 4,
  });
  await store.putEntitlement(userId, {
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(), productId: "com.eait.fit.ios.yearly", eventAt: new Date().toISOString(),
  });
  startJobs(deps);
  try {
    await releaseHeldMessages(deps, userId);
    const until = Date.now() + 5_000;
    let state = (await store.getHeldMessage(userId, clientId))?.state;
    while ((state === "held" || state === "released") && Date.now() < until) {
      await Bun.sleep(10);
      state = (await store.getHeldMessage(userId, clientId))?.state;
    }
    return state;
  } finally {
    await drainJobs(deps, 1_000);
  }
}

describe("the demo router's not-food phrase", () => {
  it("leaves a held line failed", async () => {
    expect(await heldStateAfterAccess(`half that, ${DEMO_NOT_FOOD}`)).toBe("failed");
  });

  it("is the only thing that fails it: the same words without the phrase are answered", async () => {
    expect(await heldStateAfterAccess("half that")).toBe("answered");
  });

  it("is read by the demo ports alone, which only a `--demo` or `--llm demo` process builds", () => {
    const root = join(import.meta.dir, "..");
    const sources = (readdirSync(root, { recursive: true }) as string[])
      .filter((f) => f.endsWith(".ts") && !f.includes("node_modules") && !/\.(test|pw)\.ts$/.test(f));
    const readers = sources.filter((f) => readFileSync(join(root, f), "utf8").includes("DEMO_NOT_FOOD"));
    expect(readers.map((f) => relative(root, join(root, f)))).toEqual(["llm/demo.ts"]);
    expect(readFileSync(join(root, "index.ts"), "utf8")).toMatch(/cannedLlm[\s\S]{0,200}\? demoPorts\(\)/);
  });
});
