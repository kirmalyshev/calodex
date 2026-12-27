// Resending a failed held message as ONE send: the replacement delete rides the write that keeps
// the new words, and the contract carries what the client needs to rebuild that send.

import { afterAll, describe, expect, it } from "bun:test";
import { configDefaults, type Config } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import type { LlmPorts } from "../llm/port.ts";
import { logMail } from "../mail/log.ts";
import { fakePush } from "../push/fake.ts";
import { memoryStore } from "../store.memory.ts";
import { postgresStore } from "../store.pg.ts";
import type { Store } from "../store.ts";
import { chatHistory, handleText, pendingMeals, recentLines, type EngineDeps } from "./index.ts";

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

async function access(store: Store, userId: string): Promise<void> {
  expect(await store.putEntitlement(userId, {
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(), productId: "yearly", eventAt: new Date().toISOString(),
  })).toBe(true);
}

async function hold(store: Store, userId: string, clientId: string, text: string, extra: Record<string, unknown> = {}): Promise<void> {
  const held = await store.holdMessage(userId, {
    clientId, text, focusMealId: null, focusMealNote: false,
    capturedAt: "2026-08-01T12:30:00.000Z", timezone: "Europe/Berlin", maxActive: 4,
    ...extra,
  });
  if (held === "cap") throw new Error("the test message hit the held cap");
}

async function failedHeldLine(store: Store, userId: string, text = "half that"): Promise<{ id: string; clientId: string; text: string }> {
  const clientId = crypto.randomUUID();
  await hold(store, userId, clientId, text);
  const row = await store.releaseNextHeldMessage(userId);
  if (row === "busy" || row === null || row.clientId !== clientId) throw new Error("the held line did not release");
  expect(await store.settleHeldMessage(userId, clientId, "failed")).toBe(true);
  const line = (await store.chatBefore(userId, null, 20)).find((m) => m.clientId === clientId);
  if (line === undefined) throw new Error("the failed held line is not in the thread");
  return { id: line.id, clientId, text };
}

function resendSuite(name: string, openStore: () => Promise<Store> | Store) {
  describe(`held resend — ${name}`, () => {
    const stores = new Set<Store>();
    afterAll(async () => { await Promise.all([...stores].map((s) => s.close())); });
    const open = async () => {
      const store = await openStore();
      stores.add(store);
      return store;
    };

    it("deletes the failed line in the same write that holds its resend", async () => {
      const store = await open();
      const userId = await account(store);
      const old = await failedHeldLine(store, userId);

      const row = await store.holdMessage(userId, {
        clientId: old.id, text: old.text, focusMealId: null, focusMealNote: false,
        capturedAt: "2026-08-01T12:35:00.000Z", timezone: "Europe/Berlin", maxActive: 4,
        replacesLineId: old.id,
      });
      if (row === "cap") throw new Error("the resend hit the held cap");

      const lines = await store.chatBefore(userId, null, 20);
      expect(lines.some((m) => m.id === old.id)).toBe(false);
      expect(lines.filter((m) => m.clientId === old.id && m.text === old.text)).toHaveLength(1);
      expect((await store.getHeldMessage(userId, old.clientId))?.state).toBe("failed");
      expect((await store.getHeldMessage(userId, old.id))?.state).toBe("held");
    });

    it("leaves the failed line when the resent turn keeps no line", async () => {
      const base = demoPorts();
      const llm: LlmPorts = {
        ...base,
        routeText: async (input) => {
          const routed = await base.routeText(input);
          return routed.intent === "meal"
            ? { ...routed, analysis: { ...routed.analysis, isFood: false, items: [] } }
            : routed;
        },
      };
      const store = await open();
      const deps = depsFor(store, llm);
      const userId = await account(store);
      await access(store, userId);
      const old = await failedHeldLine(store, userId);

      const result = await handleText(deps, userId, {
        text: old.text, clientId: old.id, replacesLineId: old.id,
      });

      expect(result.kind).toBe("not-food");
      const lines = await store.chatBefore(userId, null, 20);
      expect(lines.some((m) => m.id === old.id)).toBe(true);
      expect(lines.filter((m) => m.clientId === old.id)).toHaveLength(0);
    });

    it("deletes the failed line in the same write that keeps a live resend's words", async () => {
      const store = await open();
      const deps = depsFor(store);
      const userId = await account(store);
      await access(store, userId);
      const old = await failedHeldLine(store, userId);

      const result = await handleText(deps, userId, {
        text: "rice with chicken", clientId: old.id, replacesLineId: old.id,
      });

      expect(result.kind).toBe("proposed");
      const lines = await store.chatBefore(userId, null, 20);
      expect(lines.some((m) => m.id === old.id)).toBe(false);
      expect(lines.filter((m) => m.clientId === old.id && m.text === "rice with chicken")).toHaveLength(1);
    });

    it("keeps a failed line out of the recent lines a live resend routes with", async () => {
      const base = demoPorts();
      const recents: string[][] = [];
      const llm: LlmPorts = {
        ...base,
        routeText: async (input) => {
          recents.push((input.recent ?? []).map((line) => line.text));
          return base.routeText(input);
        },
      };
      const store = await open();
      const deps = depsFor(store, llm);
      const userId = await account(store);
      await access(store, userId);
      await store.appendChat(userId, Array.from({ length: 25 }, (_, i) =>
        ({ role: "user" as const, kind: "text" as const, text: `visible ${i + 1}` })));
      const old = await failedHeldLine(store, userId, "rice with chicken");
      const tail = Array.from({ length: 6 }, (_, i) => `visible ${i + 20}`);

      expect((await recentLines(deps, userId, 6)).lines.map((line) => line.text)).toEqual(tail);
      const twenty = await recentLines(deps, userId, 20);
      expect(twenty.lines).toHaveLength(20);
      expect(twenty.lines[0]!.text).toBe("visible 6");
      expect(twenty.lines.some((line) => line.text === "rice with chicken")).toBe(false);

      const result = await handleText(deps, userId, {
        text: old.text, clientId: old.id, replacesLineId: old.id,
      });

      expect(result.kind).toBe("proposed");
      expect(recents).toHaveLength(1);
      expect(recents[0]).toEqual(tail);
    });

    it("keeps a failed line out of the recent lines an ordinary turn routes with", async () => {
      const base = demoPorts();
      const recents: string[][] = [];
      const llm: LlmPorts = {
        ...base,
        routeText: async (input) => {
          recents.push((input.recent ?? []).map((line) => line.text));
          return base.routeText(input);
        },
      };
      const store = await open();
      const deps = depsFor(store, llm);
      const userId = await account(store);
      await access(store, userId);
      await failedHeldLine(store, userId, "half that");

      const result = await handleText(deps, userId, { text: "rice with chicken", clientId: crypto.randomUUID() });

      expect(result.kind).toBe("proposed");
      expect(recents).toHaveLength(1);
      expect(recents[0]).not.toContain("half that");
    });

    it("never replaces another account's failed line", async () => {
      const store = await open();
      const deps = depsFor(store);
      const userId = await account(store);
      const otherId = await account(store);
      await access(store, userId);
      const foreign = await failedHeldLine(store, otherId);

      const result = await handleText(deps, userId, {
        text: "rice with chicken", clientId: crypto.randomUUID(), replacesLineId: foreign.id,
      });

      expect(result.kind).toBe("proposed");
      expect((await store.chatBefore(otherId, null, 20)).some((m) => m.id === foreign.id)).toBe(true);
    });

    it("leaves the failed line when the write of the resent words fails", async () => {
      const store = await open();
      const failing: Store = {
        ...store,
        appendChat: async () => { throw new Error("disk full"); },
      };
      const failingDeps = depsFor(failing, demoPorts());
      const userId = await account(store);
      await access(store, userId);
      const old = await failedHeldLine(store, userId);

      const result = await handleText(failingDeps, userId, {
        text: "rice with chicken", clientId: old.id, replacesLineId: old.id,
      });

      expect(result.kind).toBe("proposed");
      const lines = await store.chatBefore(userId, null, 20);
      expect(lines.some((m) => m.id === old.id)).toBe(true);
      expect(lines.filter((m) => m.clientId === old.id && m.text === "rice with chicken")).toHaveLength(0);
    });

    it("never replaces a line whose held message is still waiting", async () => {
      const store = await open();
      const deps = depsFor(store);
      const userId = await account(store);
      await access(store, userId);
      const waitingId = crypto.randomUUID();
      await hold(store, userId, waitingId, "half that");
      const waiting = (await store.chatBefore(userId, null, 20)).find((m) => m.clientId === waitingId);
      if (waiting === undefined) throw new Error("the waiting line is not in the thread");

      const result = await handleText(deps, userId, {
        text: "rice with chicken", clientId: crypto.randomUUID(), replacesLineId: waiting.id,
      });

      expect(result.kind).toBe("proposed");
      expect((await store.chatBefore(userId, null, 20)).some((m) => m.id === waiting.id)).toBe(true);
    });

    it("answers two sequential sends of one resend as one turn, one line and one charge", async () => {
      const store = await open();
      const deps = depsFor(store);
      const userId = await account(store);
      await access(store, userId);
      const old = await failedHeldLine(store, userId);

      const first = await handleText(deps, userId, {
        text: "rice with chicken", clientId: old.id, replacesLineId: old.id,
      });
      const again = await handleText(deps, userId, {
        text: "rice with chicken", clientId: old.id, replacesLineId: old.id,
      });

      expect(again).toEqual(first);
      expect(await store.countUserAnalyses(userId)).toBe(1);
      const lines = await store.chatBefore(userId, null, 20);
      expect(lines.filter((m) => m.clientId === old.id && m.text === "rice with chicken")).toHaveLength(1);
    });

    it("answers two simultaneous sends of one resend as one turn, one line and one charge", async () => {
      const base = demoPorts();
      let calls = 0;
      let openRoute!: () => void;
      const gate = new Promise<void>((resolve) => { openRoute = resolve; });
      const llm: LlmPorts = {
        ...base,
        routeText: async (input) => {
          calls++;
          await gate;
          return base.routeText(input);
        },
      };
      const store = await open();
      const deps = depsFor(store, llm);
      const userId = await account(store);
      await access(store, userId);
      const old = await failedHeldLine(store, userId);
      const input = { text: "rice with chicken", clientId: old.id, replacesLineId: old.id };

      const first = handleText(deps, userId, input);
      const second = handleText(deps, userId, input);
      await new Promise((r) => setTimeout(r, 20));
      openRoute();
      const [a, b] = await Promise.all([first, second]);

      expect(b).toEqual(a);
      expect(calls).toBe(1);
      expect(await store.countUserAnalyses(userId)).toBe(1);
      const lines = await store.chatBefore(userId, null, 20);
      expect(lines.filter((m) => m.clientId === old.id && m.text === "rice with chicken")).toHaveLength(1);
    });

    it("carries the held line's send fields while waiting and after failure", async () => {
      const store = await open();
      const deps = depsFor(store);
      const userId = await account(store);
      const clientId = crypto.randomUUID();
      const focusMealId = crypto.randomUUID();
      await hold(store, userId, clientId, "half that", { focusMealId, focusMealNote: true });

      const waiting = (await chatHistory(deps, userId, {})).entries.find((e) =>
        e.role === "user" && e.kind === "text" && e.clientId === clientId);
      expect(waiting).toMatchObject({
        held: "waiting", capturedAt: "2026-08-01T12:30:00.000Z", focusMealId, focusMealNote: true,
      });

      const row = await store.releaseNextHeldMessage(userId);
      if (row === "busy" || row === null || row.clientId !== clientId) throw new Error("the held line did not release");
      expect(await store.settleHeldMessage(userId, clientId, "failed")).toBe(true);
      const failed = (await chatHistory(deps, userId, {})).entries.find((e) =>
        e.role === "user" && e.kind === "text" && e.clientId === clientId);
      expect(failed).toMatchObject({
        held: "failed", capturedAt: "2026-08-01T12:30:00.000Z", focusMealId, focusMealNote: true,
      });
    });

    it("marks only held offers in the pending list", async () => {
      const store = await open();
      const deps = depsFor(store);
      const userId = await account(store);
      const now = Date.now() + 600_000;
      const analysis = {
        isFood: true,
        items: [{ name: "Rice", name_en: "rice", grams: 200, kcal: 260, protein_g: 5, carbs_g: 56, fat_g: 1 }],
        kcal: 260, protein_g: 5, carbs_g: 56, fat_g: 1,
        satfat_g: 0, fiber_g: 1, sugar_g: 0, sodium_mg: 1,
        verdicts: {}, healthScore: null, confidence: "high", notes: "",
      };
      await store.putPending({ id: crypto.randomUUID(), userId, analysis, date: "2026-08-01", expiresAt: now });
      await store.putPending({
        id: crypto.randomUUID(), userId, analysis, date: "2026-08-01", expiresAt: now,
        capturedAt: "2026-08-01T12:30:00.000Z", heldClientId: crypto.randomUUID(),
      });

      const proposals = await pendingMeals(deps, userId);
      expect(proposals).toHaveLength(2);
      expect(proposals.filter((p) => p.held === true)).toHaveLength(1);
      expect(proposals.filter((p) => !("held" in p))).toHaveLength(1);
    });
  });
}

resendSuite("memory", () => memoryStore());

if (PG_URL !== undefined) {
  resendSuite("postgres", () => postgresStore(PG_URL, { maxConnections: TEST_POOL }));
} else {
  describe("held resend — postgres", () => {
    it.skip("SKIPPED: run `./dev test` to run against real Postgres", () => {});
  });
}
