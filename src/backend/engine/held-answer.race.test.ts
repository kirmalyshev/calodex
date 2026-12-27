// Held answers against the memory store and real Postgres: the deletion race, a failed answer
// write after an amendment, and the focus boundary of a turn written before access.

import { afterAll, describe, expect, it } from "bun:test";
import { configDefaults, type Config } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import type { LlmPorts } from "../llm/port.ts";
import { logMail } from "../mail/log.ts";
import { fakePush } from "../push/fake.ts";
import { memoryStore } from "../store.memory.ts";
import { postgresStore } from "../store.pg.ts";
import type { HeldMessage, Store } from "../store.ts";
import { confirmPendingMeal, handleText, type EngineDeps } from "./index.ts";

const PG_URL = process.env.TEST_DATABASE_URL;
const TEST_POOL = 2;
const CONFIG: Config = {
  ...configDefaults(),
  port: 0, databaseUrl: "memory://test",
  llmProvider: "demo", llmModel: "demo", llmApiKey: "unused",
};

const depsFor = (store: Store, llm: LlmPorts = demoPorts()): EngineDeps => ({
  store, llm, push: fakePush(), mail: logMail(), config: CONFIG,
});

async function account(store: Store): Promise<string> {
  const { userId } = await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
  await store.patchProfile(userId, {
    goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
    target_weight_kg: 65, activity: "some", pace: "steady", country: "gb", restrictions: [],
    onboarded_at: new Date().toISOString(),
  });
  return userId;
}

async function hold(store: Store, userId: string, clientId: string, text: string): Promise<void> {
  const held = await store.holdMessage(userId, {
    clientId, text, focusMealId: null, focusMealNote: false,
    capturedAt: "2026-08-01T12:30:00.000Z", timezone: "Europe/Berlin", maxActive: 4,
  });
  if (held === "cap") throw new Error("the test message hit the held cap");
}

async function release(store: Store, userId: string, clientId: string): Promise<HeldMessage> {
  const held = await store.releaseNextHeldMessage(userId);
  if (held === "busy" || held === null || held.clientId !== clientId) {
    throw new Error(`expected ${clientId} to release, got ${held === null ? "none" : held === "busy" ? "busy" : held.clientId}`);
  }
  return held;
}

async function loggedMeal(store: Store, deps: EngineDeps, userId: string): Promise<NonNullable<Awaited<ReturnType<Store["getMeal"]>>>> {
  const turn = await handleText(deps, userId, { text: "rice with chicken", clientId: crypto.randomUUID() });
  if (turn.kind !== "proposed") throw new Error(`the meal did not propose, got ${turn.kind}`);
  const confirmed = await confirmPendingMeal(deps, userId, turn.pendingId);
  if (confirmed.kind !== "logged") throw new Error(`the meal did not log, got ${confirmed.kind}`);
  const meal = await store.getMeal(userId, turn.pendingId);
  if (meal === null) throw new Error("the logged meal is not stored");
  return meal;
}

function answerRace(name: string, openStore: () => Promise<Store> | Store) {
  describe(`held answer deletion race — ${name}`, () => {
    const stores = new Set<Store>();
    afterAll(async () => { await Promise.all([...stores].map((s) => s.close())); });
    const open = async () => {
      const store = await openStore();
      stores.add(store);
      return store;
    };

    it("keeps the corrected offer confirmable when its correction line is deleted mid-run", async () => {
      const base = demoPorts();
      let openRoute!: () => void;
      let routeStarted!: () => void;
      const routeGate = new Promise<void>((resolve) => { openRoute = resolve; });
      const started = new Promise<void>((resolve) => { routeStarted = resolve; });
      const llm: LlmPorts = {
        ...base,
        routeText: async (input) => {
          if (input.text === "half that") {
            routeStarted();
            await routeGate;
          }
          return base.routeText(input);
        },
      };
      const store = await open();
      const deps = depsFor(store, llm);
      const userId = await account(store);
      const mealId = crypto.randomUUID();
      const correctionId = crypto.randomUUID();
      await hold(store, userId, mealId, "rice with chicken");
      await hold(store, userId, correctionId, "half that");
      expect(await store.putEntitlement(userId, {
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(), productId: "yearly", eventAt: new Date().toISOString(),
      })).toBe(true);

      const mealHeld = await release(store, userId, mealId);
      const mealTurn = await handleText(deps, userId, { text: "rice with chicken", clientId: mealId, held: mealHeld });
      if (mealTurn.kind !== "proposed") throw new Error(`the held meal did not propose, got ${mealTurn.kind}`);
      const original = await store.getPending(userId, mealTurn.pendingId);
      if (original === null) throw new Error("the held meal made no offer");

      const correction = await release(store, userId, correctionId);
      const running = handleText(deps, userId, { text: "half that", clientId: correctionId, held: correction });
      await started;
      const line = (await store.chatBefore(userId, null, 20)).find((m) => m.clientId === correctionId);
      if (line === undefined) throw new Error("the correction's line is not in the thread");
      expect(await store.deleteLine(userId, line.id)).toBe(true);
      openRoute();
      const result = await running;

      expect(result.kind).toBe("meal-changed");
      const standing = await store.getPending(userId, mealTurn.pendingId);
      expect(standing).not.toBeNull();
      expect(standing?.analysis).toEqual(original.analysis);
      expect((await store.carrierLineFor(userId, mealTurn.pendingId))?.clientId).toBe(mealId);
      const confirmed = await confirmPendingMeal(deps, userId, mealTurn.pendingId);
      expect(confirmed.kind).toBe("logged");
      expect((await store.getMeal(userId, mealTurn.pendingId))?.kcal).toBe(original.analysis.kcal);
    });

    it("does not drop the earlier offer when the answer write fails after a correction amended it", async () => {
      const store = await open();
      const userId = await account(store);
      const mealId = crypto.randomUUID();
      const correctionId = crypto.randomUUID();
      await hold(store, userId, mealId, "rice with chicken");
      await hold(store, userId, correctionId, "half that");
      expect(await store.putEntitlement(userId, {
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(), productId: "yearly", eventAt: new Date().toISOString(),
      })).toBe(true);

      const mealHeld = await release(store, userId, mealId);
      const mealTurn = await handleText(depsFor(store), userId, { text: "rice with chicken", clientId: mealId, held: mealHeld });
      if (mealTurn.kind !== "proposed") throw new Error(`the held meal did not propose, got ${mealTurn.kind}`);

      const refusing = new Proxy(store, {
        get(target, prop) {
          const value = Reflect.get(target, prop);
          if (prop !== "writeHeldAnswer" || typeof value !== "function") return value;
          return async () => false;
        },
      });
      const correction = await release(store, userId, correctionId);
      const result = await handleText(depsFor(refusing), userId, { text: "half that", clientId: correctionId, held: correction });

      expect(result.kind).toBe("proposed");
      expect((await store.getHeldMessage(userId, correctionId))?.state).toBe("failed");
      expect(await store.getPending(userId, mealTurn.pendingId)).not.toBeNull();
      expect((await store.carrierLineFor(userId, mealTurn.pendingId))?.clientId).toBe(mealId);
      const confirmed = await confirmPendingMeal(depsFor(store), userId, mealTurn.pendingId);
      expect(confirmed.kind).toBe("logged");
    });

    it("keeps a re-dated offer on its own day when the held re-date line is deleted mid-run", async () => {
      const base = demoPorts();
      let openRoute!: () => void;
      let routeStarted!: () => void;
      const routeGate = new Promise<void>((resolve) => { openRoute = resolve; });
      const started = new Promise<void>((resolve) => { routeStarted = resolve; });
      const llm: LlmPorts = {
        ...base,
        routeText: async (input) => {
          if (input.text === "move to yesterday") {
            routeStarted();
            await routeGate;
          }
          return base.routeText(input);
        },
      };
      const store = await open();
      const deps = depsFor(store, llm);
      const userId = await account(store);
      const mealId = crypto.randomUUID();
      const redateId = crypto.randomUUID();
      await hold(store, userId, mealId, "rice with chicken");
      await hold(store, userId, redateId, "move to yesterday");
      expect(await store.putEntitlement(userId, {
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(), productId: "yearly", eventAt: new Date().toISOString(),
      })).toBe(true);

      const mealHeld = await release(store, userId, mealId);
      const mealTurn = await handleText(deps, userId, { text: "rice with chicken", clientId: mealId, held: mealHeld });
      if (mealTurn.kind !== "proposed") throw new Error(`the held meal did not propose, got ${mealTurn.kind}`);
      const original = await store.getPending(userId, mealTurn.pendingId);
      if (original === null) throw new Error("the held meal made no offer");

      const redate = await release(store, userId, redateId);
      const running = handleText(deps, userId, { text: "move to yesterday", clientId: redateId, held: redate });
      await started;
      const line = (await store.chatBefore(userId, null, 20)).find((m) => m.clientId === redateId);
      if (line === undefined) throw new Error("the re-date's line is not in the thread");
      expect(await store.deleteLine(userId, line.id)).toBe(true);
      openRoute();
      const result = await running;

      expect(result.kind).toBe("meal-changed");
      const standing = await store.getPending(userId, mealTurn.pendingId);
      expect(standing).not.toBeNull();
      expect(standing?.date).toBe(original.date);
      expect(standing?.analysis).toEqual(original.analysis);
      expect((await store.carrierLineFor(userId, mealTurn.pendingId))?.clientId).toBe(mealId);
      const confirmed = await confirmPendingMeal(deps, userId, mealTurn.pendingId);
      expect(confirmed.kind).toBe("logged");
      expect((await store.getMeal(userId, mealTurn.pendingId))?.date).toBe(original.date);
    });

    it("leaves a logged meal's numbers untouched when its held correction line is deleted mid-run", async () => {
      const base = demoPorts();
      let openRoute!: () => void;
      let routeStarted!: () => void;
      const routeGate = new Promise<void>((resolve) => { openRoute = resolve; });
      const started = new Promise<void>((resolve) => { routeStarted = resolve; });
      const llm: LlmPorts = {
        ...base,
        routeText: async (input) => {
          if (input.text === "half that") {
            routeStarted();
            await routeGate;
          }
          return base.routeText(input);
        },
      };
      const store = await open();
      const deps = depsFor(store, llm);
      const userId = await account(store);
      expect(await store.putEntitlement(userId, {
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(), productId: "yearly", eventAt: new Date().toISOString(),
      })).toBe(true);
      const meal = await loggedMeal(store, deps, userId);

      const correctionId = crypto.randomUUID();
      await hold(store, userId, correctionId, "half that");
      const correction = await release(store, userId, correctionId);
      const running = handleText(deps, userId, { text: "half that", clientId: correctionId, held: correction });
      await started;
      const line = (await store.chatBefore(userId, null, 20)).find((m) => m.clientId === correctionId);
      if (line === undefined) throw new Error("the correction's line is not in the thread");
      expect(await store.deleteLine(userId, line.id)).toBe(true);
      openRoute();
      const result = await running;

      expect(result.kind).toBe("meal-changed");
      const after = await store.getMeal(userId, meal.id);
      expect(after).not.toBeNull();
      expect(after?.kcal).toBe(meal.kcal);
      expect(after?.protein_g).toBe(meal.protein_g);
      expect(after?.carbs_g).toBe(meal.carbs_g);
      expect(after?.fat_g).toBe(meal.fat_g);
      expect(after?.items).toEqual(meal.items);
      expect(after?.date).toBe(meal.date);
    });

    it("leaves a logged meal's date untouched when its held re-date line is deleted mid-run", async () => {
      const base = demoPorts();
      let openRoute!: () => void;
      let routeStarted!: () => void;
      const routeGate = new Promise<void>((resolve) => { openRoute = resolve; });
      const started = new Promise<void>((resolve) => { routeStarted = resolve; });
      const llm: LlmPorts = {
        ...base,
        routeText: async (input) => {
          if (input.text === "move to yesterday") {
            routeStarted();
            await routeGate;
          }
          return base.routeText(input);
        },
      };
      const store = await open();
      const deps = depsFor(store, llm);
      const userId = await account(store);
      expect(await store.putEntitlement(userId, {
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(), productId: "yearly", eventAt: new Date().toISOString(),
      })).toBe(true);
      const meal = await loggedMeal(store, deps, userId);

      const redateId = crypto.randomUUID();
      await hold(store, userId, redateId, "move to yesterday");
      const redate = await release(store, userId, redateId);
      const running = handleText(deps, userId, {
        text: "move to yesterday", clientId: redateId, focusMealId: meal.id, held: redate,
      });
      await started;
      const line = (await store.chatBefore(userId, null, 20)).find((m) => m.clientId === redateId);
      if (line === undefined) throw new Error("the re-date's line is not in the thread");
      expect(await store.deleteLine(userId, line.id)).toBe(true);
      openRoute();
      const result = await running;

      expect(result.kind).toBe("meal-changed");
      const after = await store.getMeal(userId, meal.id);
      expect(after).not.toBeNull();
      expect(after?.date).toBe(meal.date);
      expect(after?.kcal).toBe(meal.kcal);
      expect(after?.items).toEqual(meal.items);
    });

    it("gives a held turn naming a live offer no focus rather than an older held offer", async () => {
      const store = await open();
      const deps = depsFor(store);
      const userId = await account(store);
      const mealId = crypto.randomUUID();
      const correctionId = crypto.randomUUID();
      await hold(store, userId, mealId, "rice with chicken");
      await hold(store, userId, correctionId, "half that");
      expect(await store.putEntitlement(userId, {
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(), productId: "yearly", eventAt: new Date().toISOString(),
      })).toBe(true);

      const liveTurn = await handleText(deps, userId, { text: "a salad with tuna", clientId: crypto.randomUUID() });
      if (liveTurn.kind !== "proposed") throw new Error(`the live meal did not propose, got ${liveTurn.kind}`);
      const liveBefore = await store.getPending(userId, liveTurn.pendingId);
      if (liveBefore === null) throw new Error("the live meal made no offer");

      const mealHeld = await release(store, userId, mealId);
      const mealTurn = await handleText(deps, userId, { text: "rice with chicken", clientId: mealId, held: mealHeld });
      if (mealTurn.kind !== "proposed") throw new Error(`the held meal did not propose, got ${mealTurn.kind}`);
      const heldBefore = await store.getPending(userId, mealTurn.pendingId);
      if (heldBefore === null) throw new Error("the held meal made no offer");

      const correction = await release(store, userId, correctionId);
      const result = await handleText(deps, userId, {
        text: "half that", clientId: correctionId, focusMealId: liveTurn.pendingId, held: correction,
      });

      if (result.kind !== "proposed") throw new Error(`the unfocused held words did not propose, got ${result.kind}`);
      expect(result.pendingId).not.toBe(mealTurn.pendingId);
      expect(result.pendingId).not.toBe(liveTurn.pendingId);
      expect((await store.getPending(userId, mealTurn.pendingId))?.analysis).toEqual(heldBefore.analysis);
      expect((await store.getPending(userId, liveTurn.pendingId))?.analysis).toEqual(liveBefore.analysis);
    });
  });
}

answerRace("memory", () => memoryStore());

if (PG_URL !== undefined) {
  answerRace("postgres", () => postgresStore(PG_URL, { maxConnections: TEST_POOL }));
} else {
  describe("held answer deletion race — postgres", () => {
    it.skip("SKIPPED: run `./dev test` to run against real Postgres", () => {});
  });
}
