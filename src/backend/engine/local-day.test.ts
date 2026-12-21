// What goes out on the account's own clock reads the account's own day (calodex_app#4899, F5/F6).
import { expect, it } from "bun:test";
import { DEFAULT_MEAL_REMINDERS, localDate } from "@eait/shared";
import { configDefaults } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { fakePush } from "../push/fake.ts";
import { logMail } from "../mail/log.ts";
import { memoryStore } from "../store.memory.ts";
import { mealSlotTick, patchProfile, type EngineDeps } from "./index.ts";
import { mealsOfLocalDay } from "./local-day.ts";

const NY = "America/New_York";
const BERLIN = "Europe/Berlin";
const DAY = "2026-08-20";
/** Dinner in New York, already the 21st in Berlin. */
const DINNER = "2026-08-20T22:30:00.000Z";

async function setup() {
  const push = fakePush();
  const deps: EngineDeps = {
    store: memoryStore({ now: () => Date.parse("2026-08-01T00:00:00Z") }), push, mail: logMail(), llm: demoPorts(),
    config: { ...configDefaults(), port: 0, databaseUrl: "memory://test", llmProvider: "demo", llmModel: "demo", llmApiKey: "unused", timezone: BERLIN },
  };
  const { userId } = await deps.store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
  await patchProfile(deps, userId, {
    goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70, target_weight_kg: 65,
    activity: "some", pace: "steady", country: "us", restrictions: [], complete_onboarding: true,
  });
  await deps.store.setTimezone(userId, NY);
  const log = async (ts: string, date = localDate(BERLIN, new Date(ts))) => {
    const id = crypto.randomUUID();
    await deps.store.insertMeal({
      id, user_id: userId, ts, date, isFood: true, items: [{ name: "Rice", grams: 200 }], kcal: 500, protein_g: 10, carbs_g: 50, fat_g: 10,
      satfat_g: 2, fiber_g: 3, sugar_g: 4, sodium_mg: 300, verdicts: {}, healthScore: null, confidence: "high", notes: "", corrected: false, model: "test",
    });
    return id;
  };
  return { deps, push, userId, log };
}

it("counts tonight's dinner and not last night's, and leaves a meal the person re-dated alone", async () => {
  const { deps, userId, log } = await setup();
  await log("2026-08-19T22:30:00.000Z");
  const tonight = await log(DINNER);
  const moved = await log("2026-08-21T15:00:00.000Z", DAY);
  const ids = async (zone: string) => (await mealsOfLocalDay(deps, userId, zone, DAY)).map((m) => m.id).sort();
  expect(await ids(NY)).toEqual([tonight, moved].sort());
  // In the instance's own zone the stored date is the answer, unchanged.
  expect(await ids(BERLIN)).toEqual((await deps.store.mealsForDate(userId, DAY)).map((m) => m.id).sort());
});

it("does not remind about a dinner that is already logged", async () => {
  const { deps, push, userId, log } = await setup();
  await deps.store.putPushToken(userId, "https://push.example/1", "web");
  await deps.store.setMealReminders(userId, { ...DEFAULT_MEAL_REMINDERS, dinner: { on: true, time: "19:00" } });
  const seven = Date.parse("2026-08-20T23:01:00Z");
  await log(DINNER);
  await mealSlotTick(deps, { now: seven });
  expect(push.sent).toHaveLength(0);
  await mealSlotTick(deps, { now: seven + 86_400_000 });
  expect(push.sent).toHaveLength(1);
});
