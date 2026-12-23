// The coach turn: what the agent is handed, what its tools may reach, and how it fails.
//
// Every tool here is a closure over ONE user id, built by the engine — so the property worth
// proving is not that the model behaves, it is that nothing the model can say reaches another
// account's rows or widens a window past its bound.

import { beforeEach, describe, expect, it } from "bun:test";
import { grantEveryAccount } from "../dev/grant.ts";
import { HEALTH_RETENTION_DAYS, MAX_BURNED_ADDBACK_KCAL, explainTargets, type HealthDay, type MealRecord, dateMinus, localDate, localTime } from "@eait/shared";
import { configDefaults, type Config } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { buildCoachContext } from "../llm/prompt.ts";
import type { CoachInput, CoachTools, LlmPorts, TextInput } from "../llm/port.ts";
import { memoryStore } from "../store.memory.ts";
import type { Store } from "../store.ts";
import { fakePush } from "../push/fake.ts";
import { logMail } from "../mail/log.ts";
import { COACH_HISTORY_LINES, chatHistory, coachTools, day as dayRead, handleText, patchProfile, recentLines, toAnalysis, type EngineDeps } from "./index.ts";

const CONFIG: Config = {
  ...configDefaults(), port: 0, databaseUrl: "memory://test",
  llmProvider: "demo", llmModel: "demo", llmChatModel: "demo", llmApiKey: "unused",
};

let store: Store;
let deps: EngineDeps;
const makeDeps = (llm: LlmPorts = demoPorts(), over: Partial<Config> = {}): EngineDeps =>
  ({ store, config: { ...CONFIG, ...over }, llm, push: fakePush(), mail: logMail() });

async function onboard(over: Record<string, unknown> = {}): Promise<string> {
  const { userId } = await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
  // A real account, the S8 kind: a device session alone is anonymous, and anonymous
  // is refused analysis. The tests below are about everything AFTER sign-up.
  await store.addIdentity(userId, "google", "g-" + userId.slice(0, 8));
  const out = await patchProfile(deps, userId, {
    goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
    target_weight_kg: 65, activity: "some", pace: "steady", country: "de",
    restrictions: [], complete_onboarding: true, ...over,
  });
  if (!out || !out.ok) throw new Error("onboarding failed");
  return userId;
}

const today = () => localDate(CONFIG.timezone);
const meal = (userId: string, over: Partial<MealRecord> = {}): MealRecord => ({
  id: crypto.randomUUID(), user_id: userId, ts: new Date().toISOString(), date: today(),
  isFood: true, items: [{ name: "Rice", grams: 200, name_en: "rice" }, { name: "Chicken", grams: 150 }],
  kcal: 500, protein_g: 40, carbs_g: 56, fat_g: 8, satfat_g: 2, fiber_g: 1, sugar_g: 0.1, sodium_mg: 400,
  verdicts: { weight: "good" }, healthScore: null, confidence: "high", notes: "", corrected: false, model: "test", ...over,
});

/** A coach that records what it was handed and answers a fixed line. */
function recordingCoach(reply = "Here is the answer.", suggestions = ["And protein?"]) {
  const seen: { input: CoachInput; tools: CoachTools }[] = [];
  const routed: TextInput[] = [];
  const demo = demoPorts();
  const llm: LlmPorts = {
    ...demo,
    routeText: async (i) => { routed.push(i); return demo.routeText(i); },
    coach: async (input, tools) => { seen.push({ input, tools }); return { reply, suggestions }; },
  };
  return { llm, seen, routed };
}

beforeEach(() => {
  store = grantEveryAccount(memoryStore(), 1_000_000);
  deps = makeDeps();
});

describe("the coach turn", () => {
  it("answers a question through the coach, and the thread keeps the words but not the chips", async () => {
    const { llm, seen } = recordingCoach();
    const d = makeDeps(llm);
    const userId = await onboard();
    const res = await handleText(d, userId, { text: "how much protein have I had?" });
    // S9: Chat's coach answers are Gabie's — the turn carries her speaker and the thread keeps it.
    expect(res).toEqual({ kind: "answered", text: "Here is the answer.", suggestions: ["And protein?"], speaker: "gabie" });
    expect(seen).toHaveLength(1);
    const lines = (await store.chatBefore(userId, null, 10)).reverse();
    expect(lines.map((l) => [l.role, l.text, l.speaker])).toEqual([
      ["user", "how much protein have I had?", null], ["assistant", "Here is the answer.", "gabie"],
    ]);
    expect((await chatHistory(d, userId, {})).entries.at(-1)).toMatchObject({ kind: "text", speaker: "gabie" });
  });

  it("hands the coach the plan, the day, the week, the focus meal and the clock", async () => {
    const { llm, seen } = recordingCoach();
    const d = makeDeps(llm);
    const userId = await onboard();
    // A fixed ts, so the time is proven to come from the meal and not from the clock.
    const m = meal(userId, { ts: "2026-09-02T10:30:00.000Z" });
    await store.insertMeal(m);
    await store.insertMeal(meal(userId, { date: dateMinus(today(), 1), kcal: 1800, protein_g: 90 }));
    await handleText(d, userId, { text: "is this ok?", focusMealId: m.id });
    const c = seen[0]!.input.context;
    expect(c.today).toBe(today());
    expect(c.localTime).toMatch(/^\d\d:\d\d$/);
    expect(c.targets.kcal).toBeGreaterThan(0);
    expect(c.basis.floorKcal).toBe(1200);
    expect(c.todayMeals).toEqual([{ time: localTime(CONFIG.timezone, new Date("2026-09-02T10:30:00.000Z")), items: ["Rice", "Chicken"], kcal: 500, protein_g: 40 }]);
    expect(c.week.map((w) => w.kcal).sort()).toEqual([1800, 500]);
    expect(c.focusMeal?.kcal).toBe(500);
    expect(c.projection).toMatch(/^around [A-Z][a-z]+ \d{4}$/);
    expect(seen[0]!.input.text).toBe("is this ok?");
  });

  it("hands the coach the meal the thread last discussed when the message names none (#3309)", async () => {
    const { llm, seen } = recordingCoach();
    const d = makeDeps(llm);
    const userId = await onboard();
    // The reported thread: a plate was just logged and "should i eat this meal?" was answered
    // "I do not have that plate" — the coach had no referent for "this".
    const earlier = meal(userId, { kcal: 300 });
    const latest = meal(userId, { kcal: 816 });
    await store.insertMeal(earlier);
    await store.insertMeal(latest);
    await handleText(d, userId, { text: "should i eat this meal?" });
    // Nothing logged in the THREAD yet (insertMeal writes no card): there is no referent.
    expect(seen[0]!.input.context.focusMeal).toBeUndefined();
    await store.appendChat(userId, [
      { role: "assistant", kind: "meal", mealId: earlier.id, event: "logged" },
      { role: "assistant", kind: "text", text: "First one in. 300kcal." },
      { role: "assistant", kind: "meal", mealId: latest.id, event: "logged" },
      { role: "assistant", kind: "text", text: "816kcal." },
      { role: "user", kind: "text", text: "what calories should i have for a day" },
      { role: "assistant", kind: "text", text: "1858 a day, 1042 left.", speaker: "gabie" },
    ]);
    await handleText(d, userId, { text: "should i eat this meal?" });
    // The newest card wins — the words point at the plate the thread just showed.
    expect(seen[1]!.input.context.focusMeal).toMatchObject({ kcal: 816 });
  });

  it("lets a pinned focus beat the thread's newest card", async () => {
    const { llm, seen } = recordingCoach();
    const d = makeDeps(llm);
    const userId = await onboard();
    const pinned = meal(userId, { kcal: 300 });
    const latest = meal(userId, { kcal: 816 });
    await store.insertMeal(pinned);
    await store.insertMeal(latest);
    await store.appendChat(userId, [
      { role: "assistant", kind: "meal", mealId: latest.id, event: "logged" },
    ]);
    await handleText(d, userId, { text: "should i eat this meal?", focusMealId: pinned.id });
    expect(seen[0]!.input.context.focusMeal).toMatchObject({ kcal: 300 });
  });

  it("names the thread's last-shown meal the correction speculation's target (calodex#1258)", async () => {
    const { llm, routed } = recordingCoach();
    const d = makeDeps(llm);
    const userId = await onboard();
    const earlier = meal(userId, { kcal: 300 });
    const latest = meal(userId, { kcal: 816 });
    const gone = meal(userId, { date: dateMinus(today(), 1), kcal: 400 });
    await store.insertMeal(earlier);
    await store.insertMeal(latest);
    await store.insertMeal(gone);
    await store.appendChat(userId, [
      { role: "assistant", kind: "meal", mealId: earlier.id, event: "logged" },
      { role: "assistant", kind: "meal", mealId: latest.id, event: "logged" },
    ]);
    await handleText(d, userId, { text: "half of that" });
    // The newest card wins, as an index into today's rows — earlier is 0, latest is 1.
    expect(routed[0]!.specCorrectionIndex).toBe(1);
    // A pinned focus names the target itself, so no index is handed over to guess at.
    await handleText(d, userId, { text: "half of that", focusMealId: earlier.id });
    expect(routed[1]!.specCorrectionIndex).toBeUndefined();
    // And a meal the thread shows but the day no longer holds is no target either — the router's
    // `mealIndex` could never name it.
    await store.appendChat(userId, [{ role: "assistant", kind: "meal", mealId: gone.id, event: "logged" }]);
    await handleText(d, userId, { text: "half of that" });
    expect(routed[2]!.specCorrectionIndex).toBeUndefined();
  });

  it("hands the coach the live proposal the thread last offered (#3309)", async () => {
    const { llm, seen } = recordingCoach();
    const d = makeDeps(llm);
    const userId = await onboard();
    const pending = {
      id: crypto.randomUUID(), userId,
      analysis: toAnalysis(meal(userId, { kcal: 700 })),
      date: today(), expiresAt: Date.now() + 60_000,
    };
    await store.putPending(pending);
    await store.appendChat(userId, [
      { role: "user", kind: "text", text: "two eggs and toast", pendingId: pending.id },
      { role: "assistant", kind: "text", text: "Log it?", speaker: "gabie" },
    ]);
    await handleText(d, userId, { text: "should i eat this meal?" });
    expect(seen[0]!.input.context.focusMeal).toMatchObject({ kcal: 700 });
  });

  it("resolves a confirmed proposal's line to the meal it became (#3309)", async () => {
    const { llm, seen } = recordingCoach();
    const d = makeDeps(llm);
    const userId = await onboard();
    const confirmed = meal(userId, { kcal: 640 });
    // confirmPendingMeal stores the meal under the proposal's id, so the carrier
    // line's pendingId outlives the pending itself.
    await store.insertMeal(confirmed);
    await store.appendChat(userId, [
      { role: "user", kind: "text", text: "yes, log it", pendingId: confirmed.id },
    ]);
    await handleText(d, userId, { text: "should i eat this meal?" });
    expect(seen[0]!.input.context.focusMeal).toMatchObject({ kcal: 640 });
  });

  it("skips a reference nothing resolves to and takes the older one (#3309)", async () => {
    const { llm, seen } = recordingCoach();
    const d = makeDeps(llm);
    const userId = await onboard();
    const earlier = meal(userId, { kcal: 300 });
    const dead = {
      id: crypto.randomUUID(), userId,
      analysis: toAnalysis(meal(userId, { kcal: 900 })),
      date: today(), expiresAt: Date.now() + 60_000,
    };
    await store.insertMeal(earlier);
    await store.putPending(dead);
    await store.dropPending(userId, dead.id);
    await store.appendChat(userId, [
      { role: "assistant", kind: "meal", mealId: earlier.id, event: "logged" },
      { role: "user", kind: "text", text: "what about pasta instead", pendingId: dead.id },
    ]);
    await handleText(d, userId, { text: "should i eat this meal?" });
    // The newest reference is a dropped offer — nothing to judge — so the card stands.
    expect(seen[0]!.input.context.focusMeal).toMatchObject({ kcal: 300 });
  });

  it("resolves the referent off a photo line's mealId too (#3309)", async () => {
    const { llm, seen } = recordingCoach();
    const d = makeDeps(llm);
    const userId = await onboard();
    const snapped = meal(userId, { kcal: 816 });
    await store.insertMeal(snapped);
    // The reported thread came from a photo log: the user's photo line carries the id.
    await store.appendChat(userId, [
      { role: "user", kind: "photo", text: null, mealId: snapped.id },
      { role: "assistant", kind: "text", text: "First one in. 816kcal.", speaker: "gabie" },
    ]);
    await handleText(d, userId, { text: "should i eat this meal?" });
    expect(seen[0]!.input.context.focusMeal).toMatchObject({ kcal: 816 });
  });

  it("replays the thread oldest first, cards as notes about the meal as it is now, without the message itself", async () => {
    const { llm, seen, routed } = recordingCoach();
    const d = makeDeps(llm);
    const userId = await onboard();
    const m = meal(userId);
    await store.insertMeal(m);
    const gone = meal(userId);
    await store.appendChat(userId, [
      { role: "user", kind: "photo", text: "with sauce" },
      { role: "assistant", kind: "meal", mealId: m.id, event: "logged" },
      { role: "assistant", kind: "meal", mealId: gone.id, event: "updated" },
      { role: "assistant", kind: "text", text: "First one in." },
      { role: "user", kind: "text", text: "thanks" },
      { role: "assistant", kind: "text", text: "About 40g.", speaker: "gabie" },
    ]);
    await handleText(d, userId, { text: "what did I eat?" });
    const h = seen[0]!.input.history;
    expect(h).toStrictEqual([
      { role: "user", text: "[photo] with sauce" },
      { role: "assistant", text: `[logged: Rice, Chicken — 500kcal, 40g protein, ${today()}]` },
      { role: "assistant", text: "[a meal that was later deleted]" },
      { role: "assistant", text: "First one in." },
      { role: "user", text: "thanks" },
      { role: "assistant", text: "About 40g.", speaker: "gabie" },
    ]);
    // And the router saw the tail too, so a follow-up can route as one.
    expect(routed[0]!.recent).toEqual(h.slice(-6));
  });

  it("bounds the history to the newest lines", async () => {
    const userId = await onboard();
    await store.appendChat(userId, Array.from({ length: COACH_HISTORY_LINES + 5 }, (_, i) =>
      ({ role: "user" as const, kind: "text" as const, text: `line ${i}` })));
    const { lines: h } = await recentLines(deps, userId);
    expect(h).toHaveLength(COACH_HISTORY_LINES);
    expect(h[0]!.text).toBe("line 5");
    expect(h[h.length - 1]!.text).toBe(`line ${COACH_HISTORY_LINES + 4}`);
  });

  it("refuses as analysis-failed when the coach fails — the router's sentence is not the answer", async () => {
    // The router's `text` computes nothing about the person's day: it once stated a pending meal's
    // protein as what was left of it (calodex#1220). A guess shown as fact is worse than the honest
    // refusal; and an `answered` nobody computed would be kept forever as a line that was never
    // true. So nothing is kept either.
    const llm: LlmPorts = { ...demoPorts(), coach: async () => { throw new Error("the coach is down"); } };
    const d = makeDeps(llm);
    const userId = await onboard();
    expect((await handleText(d, userId, { text: "how much protein have I had?" })).kind).toBe("analysis-failed");
    expect(await store.chatBefore(userId, null, 10)).toHaveLength(0);
  });

  it("carries the question's macro as focus — the model names it, the day and the plan fill the numbers (#94)", async () => {
    const llm: LlmPorts = {
      ...demoPorts(),
      coach: async (i) => ({
        reply: "54g so far — the aim is 109.", suggestions: [],
        ...(i.text.includes("protein") ? { focus: "protein" } : {}),
      }),
    };
    const d = makeDeps(llm);
    const userId = await onboard();
    await store.insertMeal(meal(userId)); // 40g protein of the fixture's own numbers
    const res = await handleText(d, userId, { text: "am I getting enough protein?" });
    const { targets } = explainTargets((await store.getProfile(userId))!);
    expect(res).toEqual({
      kind: "answered", text: "54g so far — the aim is 109.", suggestions: [], speaker: "gabie",
      focus: { nutrient: "protein", eaten: 40, target: targets.protein_g },
    });
    // And the turn's own words stay out of it: a nutrient the model said nothing about is absent.
    const plain = await handleText(d, userId, { text: "how did my week go?" });
    expect(plain).toMatchObject({ kind: "answered" });
    if (plain.kind === "answered") expect(plain.focus).toBeUndefined();
  });

  it("drops a focus that is not a nutrient, or one whose target the account does not have", async () => {
    const llm: LlmPorts = {
      ...demoPorts(),
      coach: async (_i, _t) => ({ reply: "An answer.", suggestions: [], focus: "sugar" }),
    };
    const d = makeDeps(llm);
    const userId = await onboard();
    const res = await handleText(d, userId, { text: "what about sugar?" });
    if (res.kind !== "answered") throw new Error("expected an answer");
    // "sugar" is no nutrient the bar knows — model output is never the enum.
    expect(res.focus).toBeUndefined();

    // Saturated fat rides on a declared restriction only: no ldl, no target, no bar.
    const satfat: LlmPorts = {
      ...demoPorts(),
      coach: async () => ({ reply: "An answer.", suggestions: [], focus: "satfat" }),
    };
    const d2 = makeDeps(satfat);
    const uid2 = await onboard();
    const res2 = await handleText(d2, uid2, { text: "saturated fat?" });
    if (res2.kind !== "answered") throw new Error("expected an answer");
    expect(res2.focus).toBeUndefined();

    // With the restriction declared, the same focus carries the day's sat fat against its cap.
    const uid3 = await onboard({ restrictions: ["ldl"] });
    await store.insertMeal(meal(uid3, { satfat_g: 6 }));
    const res3 = await handleText(d2, uid3, { text: "saturated fat?" });
    if (res3.kind !== "answered") throw new Error("expected an answer");
    const { targets } = explainTargets((await store.getProfile(uid3))!);
    expect(res3.focus).toEqual({ nutrient: "satfat", eaten: 6, target: targets.satfat_g ?? -1 });
    expect(res3.focus?.target).toBeGreaterThan(0);
  });

  it("never reaches the coach on a refused turn: the paywall and the caps stand in front of it", async () => {
    const { llm, seen } = recordingCoach();
    const d = makeDeps(llm);
    const userId = await onboard();
    await store.setFreeAnalyses(userId, null);
    expect((await handleText(d, userId, { text: "what should I eat?" })).kind).toBe("subscription-required");
    expect(seen).toHaveLength(0);
  });

  it("does not route a described meal to the coach", async () => {
    const { llm, seen } = recordingCoach();
    const d = makeDeps(llm);
    const userId = await onboard();
    expect((await handleText(d, userId, { text: "two eggs and toast" })).kind).toBe("proposed");
    expect(seen).toHaveLength(0);
  });
});

describe("the coach's tools", () => {
  it("get_meals sees this account's meals in the window and nobody else's, newest first, rounded", async () => {
    const userId = await onboard();
    const other = await onboard();
    const t = today();
    await store.insertMeal(meal(userId, { date: dateMinus(t, 1), kcal: 333.4, ts: "2026-01-01T12:00:00.000Z" }));
    await store.insertMeal(meal(userId, { date: t, kcal: 100, ts: "2026-01-02T08:30:00.000Z" }));
    await store.insertMeal(meal(userId, { date: dateMinus(t, 40), kcal: 999 }));
    await store.insertMeal(meal(other, { date: t, kcal: 777 }));
    const tools = coachTools(deps, userId, t);
    const rows = await tools.get_meals!({ from: dateMinus(t, 6), to: t }) as { date: string; kcal: number; items: { name: string; grams: number }[]; time: string }[];
    expect(rows.map((r) => r.kcal)).toEqual([100, 333]);
    expect(rows[0]!.items).toEqual([{ name: "Rice", grams: 200 }, { name: "Chicken", grams: 150 }]);
    expect(rows[0]!.time).toMatch(/^\d\d:\d\d$/);
    // Nothing on a row names the account.
    expect(JSON.stringify(rows)).not.toContain(userId);
  });

  it("get_meals refuses a bad window in words, never with a throw or a wider read", async () => {
    const userId = await onboard();
    const t = today();
    const tools = coachTools(deps, userId, t);
    expect(await tools.get_meals!({ from: "yesterday", to: t })).toHaveProperty("error");
    expect(await tools.get_meals!({ from: t, to: dateMinus(t, 1) })).toHaveProperty("error");
    expect(await tools.get_meals!({ from: dateMinus(t, 31), to: t })).toHaveProperty("error");
    expect(await tools.get_meals!({ from: dateMinus(t, 30), to: t })).toEqual([]);
    expect(await tools.get_meals!({})).toHaveProperty("error");
  });

  it("get_health reads this account's days only, clamps the window, and drops empty readings", async () => {
    const userId = await onboard();
    const other = await onboard();
    const t = today();
    const day = (date: string, over: Partial<HealthDay> = {}): HealthDay => ({
      date, weight_kg: null, height_cm: null, body_fat_pct: null, lean_mass_kg: null,
      active_kcal: null, resting_kcal: null, steps: null, exercise_minutes: null, workouts: null,
      distance_km: null, asleep_minutes: null, ...over,
    } as HealthDay);
    await store.putHealthDays(userId, [day(t, { weight_kg: 69.5, steps: 8000 }), day(dateMinus(t, 100), { weight_kg: 72 }), day(dateMinus(t, 1))]);
    await store.putHealthDays(other, [day(t, { weight_kg: 90 })]);
    const tools = coachTools(deps, userId, t);
    const rows = await tools.get_health!({ days: 5000 }) as Record<string, unknown>[];
    // The day with no readings at all is not a row: the definition says so, and a bare date is noise.
    expect(rows).toEqual([{ date: t, weight_kg: 69.5, steps: 8000 }]);
    expect(await tools.get_health!({ days: "junk" })).toHaveLength(1);
    expect(await tools.get_health!({ days: 0 })).toHaveLength(1);
    expect(HEALTH_RETENTION_DAYS).toBeGreaterThan(90);
  });

  it("get_health returns each workout's kind name, minutes, kcal or nothing, and activeEnergy — never its id, never another account's", async () => {
    const userId = await onboard();
    const other = await onboard();
    const t = today();
    const runId = "11111111-1111-4111-8111-111111111111";
    const yogaId = "22222222-2222-4222-8222-222222222222";
    const unknownId = "33333333-3333-4333-8333-333333333333";
    const oldId = "44444444-4444-4444-8444-444444444444";
    const otherId = "55555555-5555-4555-8555-555555555555";
    const span = (date: string, hour: number, min: number) => {
      const start = new Date(`${date}T${String(hour).padStart(2, "0")}:00:00.000Z`);
      return { start: start.toISOString(), end: new Date(start.getTime() + min * 60_000).toISOString() };
    };
    await store.putHealthDays(userId, [], [
      {
        date: t,
        items: [
          { id: runId, kind: 37, ...span(t, 17, 32), kcal: 231, activeEnergy: true },
          { id: yogaId, kind: 57, ...span(t, 8, 40), kcal: null, activeEnergy: false },
          { id: unknownId, kind: 9999, ...span(t, 7, 15), kcal: 80.4, activeEnergy: true },
        ],
      },
      {
        date: dateMinus(t, 100),
        items: [{ id: oldId, kind: 46, ...span(dateMinus(t, 100), 9, 45), kcal: 300, activeEnergy: true }],
      },
    ]);
    await store.putHealthDays(other, [], [
      {
        date: t,
        items: [{ id: otherId, kind: 13, ...span(t, 12, 60), kcal: 500, activeEnergy: true }],
      },
    ]);

    const tools = coachTools(deps, userId, t);
    const rows = await tools.get_health!({ days: 5000 }) as Record<string, unknown>[];
    expect(rows).toEqual([
      {
        date: t,
        workouts: [
          { kind: "Run", minutes: 32, kcal: 231, activeEnergy: true },
          { kind: "Yoga", minutes: 40, activeEnergy: false },
          { kind: "Workout", minutes: 15, kcal: 80, activeEnergy: true },
        ],
      },
    ]);
    const yoga = (rows[0]!.workouts as Record<string, unknown>[])[1]!;
    expect("kcal" in yoga).toBe(false);
    const serialized = JSON.stringify(rows);
    for (const secret of [runId, yogaId, unknownId, oldId, otherId, other, "Cycling", "Swimming"]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("get_health keeps the count on a day synced by an older app with no workout list", async () => {
    const userId = await onboard();
    const t = today();
    const day = (date: string, over: Partial<HealthDay> = {}): HealthDay => ({
      date, weight_kg: null, height_cm: null, body_fat_pct: null, lean_mass_kg: null,
      active_kcal: null, resting_kcal: null, steps: null, exercise_minutes: null, workouts: null,
      distance_km: null, asleep_minutes: null, in_bed_minutes: null,
      resting_hr_bpm: null, hrv_ms: null, vo2max: null, ...over,
    });
    await store.putHealthDays(userId, [
      day(dateMinus(t, 1), { active_kcal: 400, workouts: 2 }),
      day(dateMinus(t, 2), { workouts: 3 }),
    ]);

    const tools = coachTools(deps, userId, t);
    const rows = await tools.get_health!({ days: 30 }) as Record<string, unknown>[];
    expect(rows).toEqual([
      { date: dateMinus(t, 1), active_kcal: 400, workouts: 2 },
      { date: dateMinus(t, 2), workouts: 3 },
    ]);
  });
});

describe("the coach reads workouts against the server's own day goal", () => {
  const healthDay = (date: string, over: Partial<HealthDay> = {}): HealthDay => ({
    date, weight_kg: null, height_cm: null, body_fat_pct: null, lean_mass_kg: null,
    active_kcal: null, resting_kcal: null, steps: null, exercise_minutes: null, workouts: null,
    distance_km: null, asleep_minutes: null, in_bed_minutes: null,
    resting_hr_bpm: null, hrv_ms: null, vo2max: null, ...over,
  });
  const runWorkout = (date: string, over: { kcal?: number | null; activeEnergy?: boolean } = {}) => ({
    id: crypto.randomUUID(),
    kind: 37,
    start: `${date}T17:42:00.000Z`,
    end: `${date}T18:14:00.000Z`,
    kcal: "kcal" in over ? over.kcal! : 231,
    activeEnergy: over.activeEnergy ?? true,
  });

  async function askRunCounted(userId: string) {
    const { llm, seen } = recordingCoach("Answered.");
    const d = makeDeps(llm);
    await handleText(d, userId, { text: "Did my run count?" });
    const turn = seen[0]!;
    const goal = (await dayRead(d, userId, today()))!;
    const context = buildCoachContext(turn.input.context, turn.input.text);
    const health = await turn.tools.get_health!({ days: 7 }) as Record<string, unknown>[];
    return { turn, goal, context, health };
  }

  it("row 1: movement added (burned > 0) and workout has active energy", async () => {
    const userId = await onboard();
    const profile = (await store.getProfile(userId))!;
    const usual = explainTargets(profile).basis.activityDeltaKcal!;
    const t = today();
    await store.insertMeal(meal(userId, { kcal: 500 }));
    await store.putHealthDays(userId, [healthDay(t, { active_kcal: usual + 187 })], [{ date: t, items: [runWorkout(t, { kcal: 231, activeEnergy: true })] }]);

    const { goal, context, health } = await askRunCounted(userId);
    expect(goal.goal.burned).toBe(187);
    expect(context).toContain(`today's goal is the plan of ${goal.goal.plan}kcal plus ${goal.goal.burned}kcal burned = ${goal.calories.target}kcal (${goal.calories.left}kcal left)`);
    expect(context).not.toContain("Today's target is the plan of");
    expect(health[0]).toMatchObject({
      date: t,
      active_kcal: usual + 187,
      workouts: [{ kind: "Run", minutes: 32, kcal: 231, activeEnergy: true }],
    });
  });

  it("row 2: movement added (burned > 0), but workout was saved without active energy", async () => {
    const userId = await onboard();
    const profile = (await store.getProfile(userId))!;
    const usual = explainTargets(profile).basis.activityDeltaKcal!;
    const t = today();
    await store.insertMeal(meal(userId, { kcal: 500 }));
    await store.putHealthDays(userId, [healthDay(t, { active_kcal: usual + 187 })], [{ date: t, items: [runWorkout(t, { kcal: null, activeEnergy: false })] }]);

    const { goal, context, health } = await askRunCounted(userId);
    expect(goal.goal.burned).toBe(187);
    expect(context).toContain(`today's goal is the plan of ${goal.goal.plan}kcal plus ${goal.goal.burned}kcal burned = ${goal.calories.target}kcal (${goal.calories.left}kcal left)`);
    expect(health[0]).toMatchObject({
      date: t,
      active_kcal: usual + 187,
      workouts: [{ kind: "Run", minutes: 32, activeEnergy: false }],
    });
  });

  it("row 3: add burned calories is off", async () => {
    const userId = await onboard();
    await patchProfile(deps, userId, { addback_burned: false });
    const profile = (await store.getProfile(userId))!;
    const usual = explainTargets(profile).basis.activityDeltaKcal!;
    const t = today();
    await store.insertMeal(meal(userId, { kcal: 500 }));
    await store.putHealthDays(userId, [healthDay(t, { active_kcal: usual + 187 })], [{ date: t, items: [runWorkout(t, { kcal: 231, activeEnergy: true })] }]);

    const { goal, context, health } = await askRunCounted(userId);
    expect(goal.goal.burned).toBe(0);
    expect(context).toContain(`Today's goal is the plan of ${goal.goal.plan}kcal (${goal.calories.left}kcal left). Adding burned calories is off, so movement and workouts do not change today's goal.`);
    expect(health[0]).toMatchObject({
      date: t,
      workouts: [{ kind: "Run", minutes: 32, kcal: 231, activeEnergy: true }],
    });
  });

  it("row 4: add burned calories is on, but today is within the plan's usual movement", async () => {
    const userId = await onboard();
    const profile = (await store.getProfile(userId))!;
    const usual = explainTargets(profile).basis.activityDeltaKcal!;
    const t = today();
    await store.insertMeal(meal(userId, { kcal: 500 }));
    await store.putHealthDays(userId, [healthDay(t, { active_kcal: usual - 50 })], [{ date: t, items: [runWorkout(t, { kcal: 150, activeEnergy: true })] }]);

    const { goal, context, health } = await askRunCounted(userId);
    expect(goal.goal.burned).toBe(0);
    expect(goal.goal.active).toBe(usual - 50);
    expect(context).toContain(`within the plan's usual movement (${usual}kcal)`);
    expect(context).toContain("nothing was added for movement today");
    expect(health[0]).toMatchObject({
      date: t,
      active_kcal: usual - 50,
      workouts: [{ kind: "Run", minutes: 32, kcal: 150, activeEnergy: true }],
    });
  });

  it("row 5: add burned calories is on, but Apple Health has no active energy for today", async () => {
    const userId = await onboard();
    const t = today();
    await store.insertMeal(meal(userId, { kcal: 500 }));
    await store.putHealthDays(userId, [], [{ date: t, items: [runWorkout(t, { kcal: null, activeEnergy: false })] }]);

    const { goal, context, health } = await askRunCounted(userId);
    expect(goal.goal.burned).toBe(0);
    expect(goal.goal.active).toBeNull();
    expect(context).toContain("Apple Health has no active energy for today, so nothing was added for movement");
    expect(health[0]).toMatchObject({
      date: t,
      workouts: [{ kind: "Run", minutes: 32, activeEnergy: false }],
    });
  });

  it("floor swallows all burned calories: goal stays at the floor and never claims burned was added", async () => {
    const userId = await onboard({ height_cm: 150, weight_kg: 48, target_weight_kg: 45, activity: "none", pace: "push" });
    const profile = (await store.getProfile(userId))!;
    const usual = explainTargets(profile).basis.activityDeltaKcal!;
    const t = today();
    await store.insertMeal(meal(userId, { kcal: 500 }));
    await store.putHealthDays(userId, [healthDay(t, { active_kcal: usual + 120 })], [{ date: t, items: [runWorkout(t, { kcal: 120, activeEnergy: true })] }]);

    const { goal, context } = await askRunCounted(userId);
    expect(goal.goal.burned).toBe(120);
    expect(goal.goal.plan).toBe(goal.goal.floor);
    expect(goal.calories.target).toBe(goal.goal.floor);
    expect(context).toContain(`it counts, but today's goal stays at the floor of ${goal.goal.floor}kcal (${goal.calories.left}kcal left)`);
    expect(context).toContain("did not move");
    expect(context).not.toContain(`plus ${goal.goal.burned}kcal burned`);
    expect(context).not.toContain("Today's target is the plan of");
  });

  it("floor swallows part of burned calories: states only the net rise above the floor, never the full burned figure as added", async () => {
    const userId = await onboard({ height_cm: 150, weight_kg: 48, target_weight_kg: 45, activity: "none", pace: "push" });
    const profile = (await store.getProfile(userId))!;
    const usual = explainTargets(profile).basis.activityDeltaKcal!;
    const t = today();
    await store.insertMeal(meal(userId, { kcal: 500 }));
    await store.putHealthDays(userId, [healthDay(t, { active_kcal: usual + 350 })], [{ date: t, items: [runWorkout(t, { kcal: 300, activeEnergy: true })] }]);

    const { goal, context } = await askRunCounted(userId);
    const netRise = goal.calories.target - goal.goal.plan;
    expect(goal.goal.burned).toBe(350);
    expect(goal.goal.plan).toBe(goal.goal.floor);
    expect(netRise).toBeGreaterThan(0);
    expect(netRise).toBeLessThan(goal.goal.burned);
    expect(context).toContain(`floor absorbed part of it and today's goal rose by +${netRise}kcal above the floor to ${goal.calories.target}kcal (${goal.calories.left}kcal left)`);
    expect(context).not.toContain(`plus ${goal.goal.burned}kcal burned`);
    expect(context).not.toContain("Today's target is the plan of");
  });

  it("cap reached: names MAX_BURNED_ADDBACK_KCAL as the most a day adds", async () => {
    const userId = await onboard();
    const profile = (await store.getProfile(userId))!;
    const usual = explainTargets(profile).basis.activityDeltaKcal!;
    const t = today();
    await store.insertMeal(meal(userId, { kcal: 500 }));
    await store.putHealthDays(userId, [healthDay(t, { active_kcal: usual + 900 })], [{ date: t, items: [runWorkout(t, { kcal: 700, activeEnergy: true })] }]);

    const { goal, context } = await askRunCounted(userId);
    expect(goal.goal.burned).toBe(MAX_BURNED_ADDBACK_KCAL);
    expect(goal.goal.active).toBe(usual + 900);
    expect(goal.calories.target).toBe(goal.goal.plan + MAX_BURNED_ADDBACK_KCAL);
    expect(context).toContain(`${usual + 900}kcal against ${usual}kcal usual movement`);
    expect(context).toContain(`capped at ${MAX_BURNED_ADDBACK_KCAL}kcal, the most a day adds`);
    expect(context).toContain(`today's goal is the plan of ${goal.goal.plan}kcal plus ${MAX_BURNED_ADDBACK_KCAL}kcal burned = ${goal.calories.target}kcal (${goal.calories.left}kcal left)`);
  });
});
