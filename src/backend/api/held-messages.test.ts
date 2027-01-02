import { describe, expect, it, setSystemTime } from "bun:test";
import {
  IDEMPOTENCY_KEY, OUTCOME_UNKNOWN, ROUTES,
  type ChatHistoryResponse, type MealAnalysis, type MealProposed, type MealUpdateLast, type PhotoJob,
} from "@eait/shared";
import { configDefaults, type Config } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import type { LlmPorts } from "../llm/port.ts";
import { memoryStore } from "../store.memory.ts";
import type { Store } from "../store.ts";
import { drainJobs, handleText, photoJob, queueMealUpdate, startJobs, type EngineDeps } from "../engine/index.ts";
import { createRouter } from "./routes.ts";
import { fakePush, type FakePush } from "../push/fake.ts";
import { logMail } from "../mail/log.ts";

const CONFIG: Config = {
  ...configDefaults(),
  port: 0, databaseUrl: "memory://test",
  llmProvider: "demo", llmModel: "demo", llmApiKey: "unused",
};
const url = (p: string) => `http://localhost${p}`;

interface Rig {
  store: Store;
  deps: EngineDeps;
  handle: (req: Request) => Promise<Response>;
  llm: LlmPorts;
}

function setup(over: Partial<Config> = {}, llm: LlmPorts = demoPorts()): Rig {
  const store = memoryStore();
  const deps: EngineDeps = {
    store, llm, push: fakePush(), mail: logMail(),
    config: { ...CONFIG, ...over },
  };
  return { store, deps, llm, handle: createRouter(deps, store, undefined as never) };
}

async function onboard(rig: Rig): Promise<{ token: string; userId: string }> {
  const res = await rig.handle(new Request(url(ROUTES.authDevice), {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en" }),
  }));
  expect(res.status).toBe(200);
  const { token } = await res.json() as { token: string };
  const patched = await rig.handle(new Request(url(ROUTES.profile), {
    method: "PATCH", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify({
      goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
      target_weight_kg: 65, activity: "some", pace: "steady", country: "gb",
      restrictions: [], complete_onboarding: true,
    }),
  }));
  expect(patched.status).toBe(200);
  return { token, userId: (await rig.store.userIdForToken(token))! };
}

function postJson(rig: Rig, path: string, token: string, body: unknown, clientId?: string): Promise<Response> {
  return rig.handle(new Request(url(path), {
    method: "POST",
    headers: {
      "content-type": "application/json", authorization: `Bearer ${token}`,
      ...(clientId ? { [IDEMPOTENCY_KEY]: clientId } : {}),
    },
    body: JSON.stringify(body),
  }));
}

function offerAnalysis(kcal: number): MealAnalysis {
  return {
    isFood: true,
    items: [{ name: "Rice with chicken", name_en: "rice with chicken", grams: 250, kcal, protein_g: 25, carbs_g: 50, fat_g: 20 }],
    kcal, protein_g: 25, carbs_g: 50, fat_g: 20,
    satfat_g: 5, fiber_g: 3, sugar_g: 2, sodium_mg: 300,
    verdicts: {}, healthScore: null, confidence: "high", notes: "",
  };
}

function note(rig: Rig, token: string, text: string, clientId: string = crypto.randomUUID(), extra: Record<string, unknown> = {}): Promise<Response> {
  return postJson(rig, ROUTES.mealUpdateQueue, token, { kind: "note", text, clientId, ...extra }, clientId);
}

function say(rig: Rig, token: string, text: string, clientId: string = crypto.randomUUID(), extra: Record<string, unknown> = {}): Promise<Response> {
  return postJson(rig, ROUTES.messages, token, { text, clientId, ...extra }, clientId);
}

async function thread(rig: Rig, token: string): Promise<ChatHistoryResponse> {
  const res = await rig.handle(new Request(url(ROUTES.messages), { headers: { authorization: `Bearer ${token}` } }));
  expect(res.status).toBe(200);
  return await res.json() as ChatHistoryResponse;
}

async function settledFor(rig: Rig, userId: string, jobId: string): Promise<PhotoJob | null> {
  const until = Date.now() + 5_000;
  for (;;) {
    const job = await photoJob(rig.deps, userId, jobId);
    if (job !== null && (job.kind === "settled" || job.kind === "removed")) return job;
    if (Date.now() > until) throw new Error(job === null ? `job ${jobId} did not appear` : `job ${jobId} did not settle`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function releaseHeldMessages(rig: Rig, userId?: string): Promise<number> {
  const engine = await import("../engine/index.ts") as unknown as Record<string, unknown>;
  if (typeof engine.releaseHeldMessages !== "function") throw new Error("releaseHeldMessages is not implemented");
  return await (engine.releaseHeldMessages as (deps: EngineDeps, ...userIds: string[]) => Promise<number>)(rig.deps, ...(userId === undefined ? [] : [userId]));
}

function grantAccess(rig: Rig, userId: string, expiresAt = new Date(Date.now() + 86_400_000).toISOString()) {
  return rig.store.putEntitlement(userId, { expiresAt, productId: "yearly", eventAt: new Date().toISOString() });
}

async function stop(rig: Rig) {
  await drainJobs(rig.deps, 1_000);
}

describe("held unpaid messages", () => {
  it("keeps the quoted line of a reply held through the queue (calodex#1513)", async () => {
    const rig = setup();
    const { token } = await onboard(rig);
    await note(rig, token, "rice with chicken", crypto.randomUUID(), { holdUnpaid: true });
    const [first] = (await thread(rig, token)).entries.filter((e) => e.role === "user" && e.kind === "text");
    expect((await note(rig, token, "half of that", crypto.randomUUID(), { holdUnpaid: true, replyToLineId: first!.id })).status).toBe(202);
    const reply = (await thread(rig, token)).entries.find((e) => e.role === "user" && e.kind === "text" && e.text === "half of that");
    expect(reply).toMatchObject({ held: "waiting", quote: { lineId: first!.id, role: "user", text: "rice with chicken" } });
    await stop(rig);
  });

  it("holds without a model call, charge or analysis row, writes the line once, and does not count its replay again", async () => {
    const rig = setup({ analysisRateLimitPerDay: 1 });
    const { token, userId } = await onboard(rig);
    const clientId = crypto.randomUUID();
    const first = await note(rig, token, "rice with chicken", clientId, { holdUnpaid: true });
    expect(first.status).toBe(202);
    expect(await first.json()).toEqual({ kind: "held", clientId });

    expect(await rig.store.countUserAnalyses(userId)).toBe(0);
    expect((await thread(rig, token)).entries.filter((e) => e.role === "user" && e.kind === "text" && e.text === "rice with chicken")).toHaveLength(1);
    expect(await rig.store.getJob(userId, clientId)).toBeNull();

    const replay = await note(rig, token, "rice with chicken", clientId, { holdUnpaid: true });
    expect(replay.status).toBe(202);
    expect(await replay.json()).toEqual({ kind: "held", clientId });
    expect((await thread(rig, token)).entries.filter((e) => e.role === "user" && e.kind === "text" && e.text === "rice with chicken")).toHaveLength(1);
    expect(await rig.store.countUserAnalyses(userId)).toBe(0);

    // The replay was not a second spend of the one-per-address allowance: this fresh id meets it.
    const other = await note(rig, token, "a second plate", crypto.randomUUID(), { holdUnpaid: true });
    expect(other.status).toBe(429);
    expect(await other.json()).toEqual({ error: "cap-exceeded", scope: "address" });
  });

  it("leaves a shipped client without holdUnpaid on today's refusal path, byte for byte", async () => {
    const rig = setup();
    const { token } = await onboard(rig);
    const res = await say(rig, token, "rice with chicken");
    expect(res.status).toBe(402);
    expect(await res.text()).toBe('{"error":"subscription-required"}');
    // The queue's shipped answer is acceptance; the refusal is the job's outcome, as it was before.
    const clientId = crypto.randomUUID();
    const queued = await note(rig, token, "rice with chicken", clientId);
    expect(queued.status).toBe(202);
    expect((await queued.json() as { kind: string }).kind).toBe("queued");
    startJobs(rig.deps);
    expect(await settledFor(rig, (await rig.store.userIdForToken(token))!, clientId)).toMatchObject({
      kind: "settled", result: { kind: "subscription-required" },
    });
    await stop(rig);
  });

  it("answers a replay after access as the same held message rather than running it twice", async () => {
    const rig = setup();
    const { token, userId } = await onboard(rig);
    const clientId = crypto.randomUUID();
    expect((await note(rig, token, "rice with chicken", clientId, { holdUnpaid: true })).status).toBe(202);
    await grantAccess(rig, userId);

    const replay = await note(rig, token, "rice with chicken", clientId, { holdUnpaid: true });
    expect(replay.status).toBe(202);
    expect(await replay.json()).toEqual({ kind: "held", clientId });
    expect(await rig.store.getJob(userId, clientId)).toBeNull();
    expect(await rig.store.countUserAnalyses(userId)).toBe(0);
  });

  it("holds through the synchronous messages route too", async () => {
    const rig = setup();
    const { token, userId } = await onboard(rig);
    const clientId = crypto.randomUUID();
    const res = await say(rig, token, "rice with chicken", clientId, { holdUnpaid: true });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kind: "held", clientId });
    expect(await rig.store.countUserAnalyses(userId)).toBe(0);
    expect(await rig.store.getJob(userId, clientId)).toBeNull();
    expect((await rig.store.getHeldMessage(userId, clientId))?.state).toBe("held");
  });

  it("carries focusMealNote from the messages route only beside its meal", async () => {
    const base = demoPorts();
    const notes: (boolean | undefined)[] = [];
    const llm: LlmPorts = {
      ...base,
      routeText: async (input) => {
        notes.push(input.focusMealNote);
        return base.routeText(input);
      },
    };
    const rig = setup({}, llm);
    const { token, userId } = await onboard(rig);
    await grantAccess(rig, userId);

    const first = await say(rig, token, "rice with chicken", crypto.randomUUID());
    expect(first.status).toBe(200);
    const proposed = await first.json() as MealProposed;
    const correction = await say(rig, token, "half that", crypto.randomUUID(), {
      focusMealId: proposed.pendingId, focusMealNote: true,
    });
    expect(correction.status).toBe(200);
    expect(notes[1]).toBe(true);

    const bareFlag = await say(rig, token, "half that", crypto.randomUUID(), { focusMealNote: true });
    expect(bareFlag.status).toBe(200);
    expect(notes[2]).not.toBe(true);
  });

  it("takes replacesLineId on the messages route and deletes the failed line only with the new words", async () => {
    const rig = setup();
    const { token, userId } = await onboard(rig);
    const originalClientId = crypto.randomUUID();
    expect((await say(rig, token, "half that", originalClientId, { holdUnpaid: true })).status).toBe(200);
    const row = await rig.store.releaseNextHeldMessage(userId);
    if (row === "busy" || row === null || row.clientId !== originalClientId) throw new Error("the held line did not release");
    expect(await rig.store.settleHeldMessage(userId, originalClientId, "failed")).toBe(true);
    const oldLine = (await rig.store.chatBefore(userId, null, 20)).find((m) => m.clientId === originalClientId);
    if (oldLine === undefined) throw new Error("the failed line is not in the thread");
    await grantAccess(rig, userId);

    const resent = await say(rig, token, "rice with chicken", oldLine.id, { replacesLineId: oldLine.id });
    expect(resent.status).toBe(200);
    expect((await resent.json() as MealProposed).kind).toBe("proposed");
    const entries = (await thread(rig, token)).entries;
    expect(entries.some((e) => e.id === oldLine.id)).toBe(false);
    expect(entries.filter((e) => e.role === "user" && e.kind === "text" && e.clientId === oldLine.id)).toHaveLength(1);
  });

  it("returns the held mark on a held offer in the pending list and not on an ordinary one", async () => {
    const rig = setup();
    const { token, userId } = await onboard(rig);
    const heldId = crypto.randomUUID();
    expect((await note(rig, token, "rice with chicken", heldId, { holdUnpaid: true })).status).toBe(202);
    await grantAccess(rig, userId);
    await releaseHeldMessages(rig, userId);
    startJobs(rig.deps);
    expect(await settledFor(rig, userId, heldId)).toMatchObject({ kind: "settled", result: { kind: "proposed" } });
    await stop(rig);
    expect((await say(rig, token, "a salad with tuna", crypto.randomUUID())).status).toBe(200);

    const res = await rig.handle(new Request(url(ROUTES.pending), { headers: { authorization: `Bearer ${token}` } }));
    expect(res.status).toBe(200);
    const { proposals } = await res.json() as { proposals: MealProposed[] };
    expect(proposals).toHaveLength(2);
    expect(proposals.filter((p) => p.held === true)).toHaveLength(1);
    expect(proposals.filter((p) => !("held" in p))).toHaveLength(1);
  });

  it("refuses the message beyond the held cap exactly as today and stores nothing for it", async () => {
    const rig = setup({ heldMessagesCap: 2 } as Partial<Config>);
    const { token, userId } = await onboard(rig);
    for (const text of ["one plate", "two plates"]) {
      const res = await note(rig, token, text, crypto.randomUUID(), { holdUnpaid: true });
      expect(res.status).toBe(202);
    }
    const third = crypto.randomUUID();
    const res = await note(rig, token, "three plates", third, { holdUnpaid: true });
    expect(res.status).toBe(402);
    expect(await res.text()).toBe('{"error":"subscription-required"}');
    expect(await rig.store.getHeldMessage(userId, third)).toBeNull();
    expect((await thread(rig, token)).entries.filter((e) => e.role === "user" && e.kind === "text" && e.text === "three plates")).toHaveLength(0);
  });

  it("releases once under concurrent triggers, oldest first, and keeps each proposal its own", async () => {
    const rig = setup();
    const { token, userId } = await onboard(rig);
    const firstId = crypto.randomUUID();
    const secondId = crypto.randomUUID();
    expect((await note(rig, token, "rice with chicken", firstId, { holdUnpaid: true })).status).toBe(202);
    expect((await note(rig, token, "a salad with tuna", secondId, { holdUnpaid: true })).status).toBe(202);
    await grantAccess(rig, userId);

    const released = await Promise.all([releaseHeldMessages(rig, userId), releaseHeldMessages(rig, userId)]);
    expect(released.reduce((n, x) => n + x, 0)).toBe(1);
    expect((await rig.store.getHeldMessage(userId, firstId))?.state).toBe("released");
    expect((await rig.store.getHeldMessage(userId, secondId))?.state).toBe("held");

    startJobs(rig.deps);
    expect(await settledFor(rig, userId, firstId)).toMatchObject({ kind: "settled", result: { kind: "proposed" } });
    expect(await settledFor(rig, userId, secondId)).toMatchObject({ kind: "settled", result: { kind: "proposed" } });
    await stop(rig);

    expect((await rig.store.getHeldMessage(userId, firstId))?.state).toBe("answered");
    expect((await rig.store.getHeldMessage(userId, secondId))?.state).toBe("answered");
    expect((rig.deps.push as FakePush).sent).toHaveLength(0);
    const standing = await rig.store.pendingsFor(userId);
    expect(standing).toHaveLength(2);
    expect(standing.find((p) => p.heldClientId === firstId)).toBeDefined();
    expect(standing.find((p) => p.heldClientId === secondId)).toBeDefined();
    const entries = (await thread(rig, token)).entries;
    const firstLine = entries.find((e) => e.role === "user" && e.kind === "text" && e.clientId === firstId);
    const secondLine = entries.find((e) => e.role === "user" && e.kind === "text" && e.clientId === secondId);
    expect(firstLine?.role === "user" && firstLine.kind === "text" ? firstLine.pendingId : null).not.toBeNull();
    expect(secondLine?.role === "user" && secondLine.kind === "text" ? secondLine.pendingId : null).not.toBeNull();
    expect(firstLine?.role === "user" && firstLine.kind === "text" ? firstLine.pendingId : null)
      .not.toBe(secondLine?.role === "user" && secondLine.kind === "text" ? secondLine.pendingId : null);

    const firstPending = firstLine?.role === "user" && firstLine.kind === "text" ? firstLine.pendingId : null;
    const secondPending = secondLine?.role === "user" && secondLine.kind === "text" ? secondLine.pendingId : null;
    expect(firstPending).not.toBeNull();
    expect(secondPending).not.toBeNull();
    expect((await postJson(rig, ROUTES.pendingConfirm(firstPending!), token, {})).status).toBe(200);
    expect((await postJson(rig, ROUTES.pendingConfirm(secondPending!), token, {})).status).toBe(200);
    expect(await rig.store.getMeal(userId, firstPending!)).not.toBeNull();
    expect(await rig.store.getMeal(userId, secondPending!)).not.toBeNull();
  });

  it("applies a held correction to the offer its own held meal made before it", async () => {
    const rig = setup();
    const { token, userId } = await onboard(rig);
    const mealId = crypto.randomUUID();
    const correctionId = crypto.randomUUID();
    expect((await note(rig, token, "rice with chicken", mealId, { holdUnpaid: true })).status).toBe(202);
    expect((await note(rig, token, "half that", correctionId, { holdUnpaid: true })).status).toBe(202);

    await grantAccess(rig, userId);
    startJobs(rig.deps);
    const mealJob = await settledFor(rig, userId, mealId);
    const correctionJob = await settledFor(rig, userId, correctionId);
    await stop(rig);

    if (mealJob?.kind !== "settled" || correctionJob?.kind !== "settled") throw new Error("both held turns must settle");
    if (mealJob.result.kind !== "proposed") throw new Error(`expected the meal proposal, got ${mealJob.result.kind}`);
    expect(correctionJob.result).toMatchObject({ kind: "proposed", pendingId: mealJob.result.pendingId });
    expect(await rig.store.pendingsFor(userId)).toHaveLength(1);
    expect((await rig.store.getPending(userId, mealJob.result.pendingId))?.analysis.kcal)
      .toBeLessThan(mealJob.result.analysis.kcal);
  });

  it("never lets a held correction take a live offer typed after it", async () => {
    const rig = setup();
    const { token, userId } = await onboard(rig);
    const mealId = crypto.randomUUID();
    const correctionId = crypto.randomUUID();
    expect((await note(rig, token, "rice with chicken", mealId, { holdUnpaid: true })).status).toBe(202);
    expect((await note(rig, token, "half that", correctionId, { holdUnpaid: true })).status).toBe(202);

    // Access makes this an ordinary live turn, typed after the correction and standing newer than it.
    await grantAccess(rig, userId);
    expect((await say(rig, token, "a salad with tuna", crypto.randomUUID())).status).toBe(200);
    const live = (await rig.store.pendingsFor(userId)).find((p) => p.heldClientId == null);
    if (!live) throw new Error("the live turn made no offer");
    const liveBefore = live.analysis;

    // The first held meal's own offer, as its turn writes it. Make the live offer the later row in
    // `pendingsFor`: the regression being pinned is a focus read that takes whatever stands last.
    const heldOffer = {
      id: crypto.randomUUID(), userId, analysis: offerAnalysis(520), date: live.date,
      expiresAt: Date.now() + 600_000, capturedAt: new Date().toISOString(), heldClientId: mealId,
    };
    await rig.store.putPending(heldOffer);
    await rig.store.updatePending(userId, { ...live, expiresAt: heldOffer.expiresAt + 1_000 });

    const first = await rig.store.releaseNextHeldMessage(userId);
    if (first === "busy" || first === null || first.clientId !== mealId) throw new Error("the held meal did not release first");
    expect(await rig.store.settleHeldMessage(userId, mealId, "answered")).toBe(true);
    const correction = await rig.store.releaseNextHeldMessage(userId);
    if (correction === "busy" || correction === null || correction.clientId !== correctionId) throw new Error("the held correction did not release second");

    const result = await handleText(rig.deps, userId, { text: "half that", clientId: correctionId, held: correction });
    expect(result).toMatchObject({ kind: "proposed", pendingId: heldOffer.id });
    expect((await rig.store.getPending(userId, live.id))?.analysis).toEqual(liveBefore);
    expect((await rig.store.getPending(userId, heldOffer.id))?.analysis.kcal).toBeLessThan(heldOffer.analysis.kcal);
  });

  it("answers a question in the positions reserved under its own message", async () => {
    const rig = setup();
    const { token, userId } = await onboard(rig);
    const firstId = crypto.randomUUID();
    const secondId = crypto.randomUUID();
    await note(rig, token, "how much protein have I had today?", firstId, { holdUnpaid: true });
    await note(rig, token, "rice with chicken", secondId, { holdUnpaid: true });
    await grantAccess(rig, userId);
    await releaseHeldMessages(rig, userId);
    startJobs(rig.deps);
    expect(await settledFor(rig, userId, firstId)).toMatchObject({ kind: "settled", result: { kind: "answered" } });
    expect(await settledFor(rig, userId, secondId)).toMatchObject({ kind: "settled" });
    await stop(rig);

    const entries = (await thread(rig, token)).entries;
    const mine = entries.find((e) => e.role === "user" && e.kind === "text" && e.clientId === firstId);
    expect(mine).toBeDefined();
    if (!mine) return;
    const answer = entries.find((e) => e.role === "assistant" && e.kind === "text" && e.seq > mine.seq && e.seq < mine.seq + 8);
    expect(answer).toBeDefined();
    const nextUser = entries.find((e) => e.role === "user" && e.kind === "text" && e.clientId === secondId);
    expect(nextUser?.seq).toBe(mine.seq + 9);
  });

  it("keeps a held turn's history before its own line, never itself or later held messages", async () => {
    const base = demoPorts();
    const seen: string[][] = [];
    const llm: LlmPorts = {
      ...base,
      routeText: async (input) => {
        seen.push((input.recent ?? []).filter((l) => l.role === "user").map((l) => l.text));
        return base.routeText(input);
      },
    };
    const rig = setup({}, llm);
    const { token, userId } = await onboard(rig);
    const one = crypto.randomUUID();
    const two = crypto.randomUUID();
    const three = crypto.randomUUID();
    await note(rig, token, "how much protein?", one, { holdUnpaid: true });
    await note(rig, token, "rice with chicken", two, { holdUnpaid: true });
    await note(rig, token, "a tuna salad", three, { holdUnpaid: true });
    await grantAccess(rig, userId);
    await releaseHeldMessages(rig, userId);
    startJobs(rig.deps);
    await settledFor(rig, userId, one);
    await settledFor(rig, userId, two);
    await settledFor(rig, userId, three);
    await stop(rig);

    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(seen[0]).not.toContain("how much protein?");
    expect(seen[0]).not.toContain("rice with chicken");
    expect(seen[0]).not.toContain("a tuna salad");
    expect(seen[1]).toContain("how much protein?");
    expect(seen[1]).not.toContain("rice with chicken");
    expect(seen[1]).not.toContain("a tuna salad");
  });

  it("hides still-unanswered held lines from a live turn", async () => {
    const base = demoPorts();
    const seen: string[][] = [];
    const llm: LlmPorts = {
      ...base,
      routeText: async (input) => {
        seen.push((input.recent ?? []).filter((l) => l.role === "user").map((l) => l.text));
        return base.routeText(input);
      },
    };
    const rig = setup({}, llm);
    const { token, userId } = await onboard(rig);
    await note(rig, token, "rice with chicken", crypto.randomUUID(), { holdUnpaid: true });
    await grantAccess(rig, userId);
    const res = await say(rig, token, "how much protein?");
    expect(res.status).toBe(200);
    expect(seen.at(-1)).not.toContain("rice with chicken");
  });

  it("dates and times a meal by the day it was typed, not the day access arrived", async () => {
    const rig = setup();
    const { token, userId } = await onboard(rig);
    const typed = "2026-12-01T13:25:00.000Z";
    const clientId = crypto.randomUUID();
    expect((await note(rig, token, "rice with chicken", clientId, { holdUnpaid: true, capturedAt: typed })).status).toBe(202);
    // Access for a day from NOW, not a fixed date — a fixed expiry is already past when the
    // year turns, and the release rightly holds for an account whose access has ended.
    await grantAccess(rig, userId);
    await releaseHeldMessages(rig, userId);
    startJobs(rig.deps);
    const settled = await settledFor(rig, userId, clientId);
    await stop(rig);
    expect(settled).toMatchObject({ kind: "settled", result: { kind: "proposed" } });
    if (!settled || settled.kind !== "settled") throw new Error("not settled");
    const result = settled.result as MealUpdateLast;
    if (result.kind !== "proposed") throw new Error(`expected proposed, got ${result.kind}`);

    const confirmed = await postJson(rig, ROUTES.pendingConfirm(result.pendingId), token, {});
    expect(confirmed.status).toBe(200);
    const logged = await confirmed.json() as { kind: string; mealId: string };
    const meal = await rig.store.getMeal(userId, logged.mealId);
    expect(meal?.ts).toBe(typed);
    expect(meal?.date).toBe("2026-12-01");
  });

  it("finds a released row's queued job after a restart instead of duplicating or skipping it", async () => {
    const rig = setup();
    const { token, userId } = await onboard(rig);
    const firstId = crypto.randomUUID();
    const secondId = crypto.randomUUID();
    await note(rig, token, "rice with chicken", firstId, { holdUnpaid: true });
    await note(rig, token, "a tuna salad", secondId, { holdUnpaid: true });
    await grantAccess(rig, userId);
    expect(await releaseHeldMessages(rig, userId)).toBe(1);

    // The job row is the recovery: a scan on the next boot sees it waiting and neither enqueues a
    // copy nor releases the tail ahead of it.
    expect(await releaseHeldMessages(rig, userId)).toBe(0);
    expect(await rig.store.getJob(userId, firstId)).toMatchObject({ state: "queued" });
    expect((await rig.store.getHeldMessage(userId, secondId))?.state).toBe("held");

    startJobs(rig.deps);
    expect(await settledFor(rig, userId, firstId)).toMatchObject({ kind: "settled", result: { kind: "proposed" } });
    expect(await settledFor(rig, userId, secondId)).toMatchObject({ kind: "settled", result: { kind: "proposed" } });
    await stop(rig);
    expect((await rig.store.getHeldMessage(userId, firstId))?.state).toBe("answered");
    expect((await rig.store.getHeldMessage(userId, secondId))?.state).toBe("answered");
  });

  it("ends a dead worker's message failed with its words visible to the client, and the chain goes on", async () => {
    const rig = setup();
    const { token, userId } = await onboard(rig);
    const deadId = crypto.randomUUID();
    const nextId = crypto.randomUUID();
    await note(rig, token, "words that never ran", deadId, { holdUnpaid: true });
    await note(rig, token, "rice with chicken", nextId, { holdUnpaid: true });
    await grantAccess(rig, userId);
    await releaseHeldMessages(rig, userId);

    const claimed = await rig.store.claimJob("dead-worker", [{ kind: "meal-update", version: 1, grouped: true }], 30_000);
    expect(claimed?.clientId).toBe(deadId);
    expect(await rig.store.settleJob(userId, deadId, "dead-worker", { kind: OUTCOME_UNKNOWN, why: "worker-lost", text: "words that never ran" })).toBe(true);

    await releaseHeldMessages(rig, userId);
    startJobs(rig.deps);
    expect(await settledFor(rig, userId, nextId)).toMatchObject({ kind: "settled", result: { kind: "proposed" } });
    await stop(rig);

    expect((await rig.store.getHeldMessage(userId, deadId))?.state).toBe("failed");
    expect((await rig.store.getHeldMessage(userId, nextId))?.state).toBe("answered");
    const dead = await photoJob(rig.deps, userId, deadId);
    expect(dead).toMatchObject({ kind: "settled", result: { kind: OUTCOME_UNKNOWN, why: "worker-lost", text: "words that never ran" } });
    expect((await thread(rig, token)).entries.some((e) => e.role === "user" && e.kind === "text" && e.text === "words that never ran")).toBe(true);
  });

  it("runs nothing while access is gone again before release", async () => {
    const rig = setup();
    const { token, userId } = await onboard(rig);
    const clientId = crypto.randomUUID();
    await note(rig, token, "rice with chicken", clientId, { holdUnpaid: true });
    await grantAccess(rig, userId, new Date(Date.now() - 86_400_000).toISOString());
    expect(await releaseHeldMessages(rig, userId)).toBe(0);
    expect((await rig.store.getHeldMessage(userId, clientId))?.state).toBe("held");
    expect(await rig.store.getJob(userId, clientId)).toBeNull();
    expect(await rig.store.countUserAnalyses(userId)).toBe(0);
  });

  it("removes a held row when its line is deleted, and another account cannot touch it", async () => {
    const rig = setup();
    const mine = await onboard(rig);
    const other = await onboard(rig);
    const clientId = crypto.randomUUID();
    await note(rig, mine.token, "rice with chicken", clientId, { holdUnpaid: true });
    const entries = (await thread(rig, mine.token)).entries;
    const line = entries.find((e) => e.role === "user" && e.kind === "text" && e.clientId === clientId);
    expect(line).toBeDefined();
    if (!line) return;

    const foreign = await rig.handle(new Request(url(ROUTES.message(line.id)), {
      method: "DELETE", headers: { authorization: `Bearer ${other.token}` },
    }));
    expect(foreign.status).toBe(409);
    expect((await rig.store.getHeldMessage(mine.userId, clientId))?.state).toBe("held");

    const own = await rig.handle(new Request(url(ROUTES.message(line.id)), {
      method: "DELETE", headers: { authorization: `Bearer ${mine.token}` },
    }));
    expect(own.status).toBe(200);
    expect((await rig.store.getHeldMessage(mine.userId, clientId))?.state).toBe("removed");
  });

  it("releases from an access grant and again as a net when an entitled account opens the thread", async () => {
    const rig = setup();
    const { token, userId } = await onboard(rig);
    const clientId = crypto.randomUUID();
    await note(rig, token, "rice with chicken", clientId, { holdUnpaid: true });
    await rig.store.putPromoCode({
      code: "GIFT7", kind: "free", days: 7, discountCode: null, percent: null, checkoutUrl: null,
      expiresAt: null, maxRedemptions: null,
    });
    const redeemed = await postJson(rig, ROUTES.promoRedeem, token, { code: "GIFT7" });
    expect(redeemed.status).toBe(200);
    expect((await rig.store.getHeldMessage(userId, clientId))?.state).toBe("released");
    startJobs(rig.deps);
    expect(await settledFor(rig, userId, clientId)).toMatchObject({ kind: "settled", result: { kind: "proposed" } });
    await stop(rig);

    // The same scan is the thread-open net: with access already live it finds any row still waiting.
    const second = crypto.randomUUID();
    await rig.store.holdMessage(userId, {
      clientId: second, text: "a tuna salad", focusMealId: null, focusMealNote: false,
      capturedAt: null, timezone: null, maxActive: 20,
    });
    expect((await rig.store.getHeldMessage(userId, second))?.state).toBe("held");
    await thread(rig, token);
    expect((await rig.store.getHeldMessage(userId, second))?.state).toBe("released");
    startJobs(rig.deps);
    expect(await settledFor(rig, userId, second)).toMatchObject({ kind: "settled", result: { kind: "proposed" } });
    await stop(rig);
  });

  it("ends a message failed, never vanished, when access is gone again between the release and the run", async () => {
    const rig = setup();
    const { token, userId } = await onboard(rig);
    const clientId = crypto.randomUUID();
    const nextId = crypto.randomUUID();
    await note(rig, token, "rice with chicken", clientId, { holdUnpaid: true });
    await note(rig, token, "a tuna salad", nextId, { holdUnpaid: true });
    await grantAccess(rig, userId);
    expect(await releaseHeldMessages(rig, userId)).toBe(1);

    // The lapse lands after the row is released but before its job runs: the turn is refused in
    // the engine, nothing is written to the thread, and "answered" would be a lie — no answer
    // stands there. The later event ordering is what overwrites the live record, so the three
    // writes of this test carry explicit, increasing event times.
    await rig.store.putEntitlement(userId, {
      expiresAt: new Date(Date.now() - 1000).toISOString(), productId: "yearly",
      eventAt: new Date(Date.now() + 1000).toISOString(),
    });
    startJobs(rig.deps);
    expect(await settledFor(rig, userId, clientId)).toMatchObject({ kind: "settled" });
    await stop(rig);

    expect((await rig.store.getHeldMessage(userId, clientId))?.state).toBe("failed");
    expect(await rig.store.countUserAnalyses(userId)).toBe(0);
    // Nothing may stand in the thread as its answer, and the tail does not run while access is gone.
    const entries = (await thread(rig, token)).entries;
    const ownLine = entries.find((e) => e.role === "user" && e.kind === "text" && e.clientId === clientId);
    expect(ownLine).toBeDefined();
    expect(entries.filter((e) => e.role === "assistant")).toHaveLength(0);
    expect((await rig.store.getHeldMessage(userId, nextId))?.state).toBe("held");

    // Access back: the chain goes on from the table, and the tail is answered.
    await rig.store.putEntitlement(userId, {
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(), productId: "yearly",
      eventAt: new Date(Date.now() + 2000).toISOString(),
    });
    expect(await releaseHeldMessages(rig, userId)).toBe(1);
    startJobs(rig.deps);
    expect(await settledFor(rig, userId, nextId)).toMatchObject({ kind: "settled", result: { kind: "proposed" } });
    await stop(rig);
    expect((await rig.store.getHeldMessage(userId, nextId))?.state).toBe("answered");
  });

  it("makes no per-account access reads in a general scan of unpaid holders", async () => {
    const rig = setup();
    const holders: { token: string; userId: string }[] = [];
    for (const text of ["first held", "second held", "third held"]) {
      const account = await onboard(rig);
      holders.push(account);
      expect((await note(rig, account.token, text, crypto.randomUUID(), { holdUnpaid: true })).status).toBe(202);
    }
    let accessReads = 0;
    const counted = new Proxy(rig.store, {
      get(target, prop) {
        const value = Reflect.get(target, prop);
        if (typeof value !== "function") return value;
        if (prop !== "getEntitlement" && prop !== "bonusUntil" && prop !== "bankedDays") return value;
        return async (...args: unknown[]) => {
          accessReads++;
          return await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        };
      },
    });
    rig.deps.store = counted;

    expect(await releaseHeldMessages(rig)).toBe(0);
    expect(accessReads).toBe(0);

    // The same scan picks up a holder whose access IS live, still without a per-account read:
    // the one store read is what filtered by access.
    await grantAccess(rig, holders[1]!.userId);
    expect(await releaseHeldMessages(rig)).toBe(1);
    expect(accessReads).toBe(0);
  });

  it("runs the general scan at worker start, then no more often than configured", async () => {
    const rig = setup({ heldMessagesScanMs: 60_000 });
    const { userId } = await onboard(rig);
    let scans = 0;
    const counted = new Proxy(rig.store, {
      get(target, prop) {
        const value = Reflect.get(target, prop);
        if (typeof value !== "function") return value;
        if (prop !== "heldAccounts" && prop !== "accessibleHeldAccounts") return value;
        return async (...args: unknown[]) => {
          scans++;
          return await (value as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        };
      },
    });
    rig.deps.store = counted;
    const wakeOnce = async () => {
      await queueMealUpdate(rig.deps, userId, {
        kind: "ingredients", mealId: crypto.randomUUID(), clientId: crypto.randomUUID(), edit: { kcal: 100 },
      });
      await new Promise((r) => setTimeout(r, 30));
    };
    try {
      startJobs(rig.deps);
      const until = Date.now() + 1_000;
      while (scans === 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 5));
      expect(scans).toBe(1);

      await wakeOnce();
      expect(scans).toBe(1);

      setSystemTime(Date.now() + 61_000);
      await wakeOnce();
      expect(scans).toBeGreaterThan(1);
    } finally {
      setSystemTime();
      await stop(rig);
    }
  });

  it("times an ordinary proposal by its confirmation, not by when the words were typed", async () => {
    const rig = setup();
    const { token, userId } = await onboard(rig);
    await grantAccess(rig, userId);
    const typed = "2026-12-01T13:25:00.000Z";
    const clientId = crypto.randomUUID();
    const res = await say(rig, token, "rice with chicken", clientId, { capturedAt: typed });
    expect(res.status).toBe(200);
    const result = await res.json() as { kind: string; pendingId?: string };
    expect(result.kind).toBe("proposed");
    const confirmed = await postJson(rig, ROUTES.pendingConfirm(result.pendingId!), token, {});
    expect(confirmed.status).toBe(200);
    const logged = await confirmed.json() as { mealId: string };
    const meal = await rig.store.getMeal(userId, logged.mealId);
    expect(meal?.date).toBe("2026-12-01");
    expect(meal?.ts).not.toBe(typed);
  });

  it("says on a held user entry whether it is waiting or failed", async () => {
    const rig = setup();
    const { token, userId } = await onboard(rig);
    const clientId = crypto.randomUUID();
    expect((await note(rig, token, "rice with chicken", clientId, { holdUnpaid: true })).status).toBe(202);
    const waiting = (await thread(rig, token)).entries.find((e) => e.role === "user" && e.kind === "text" && e.clientId === clientId);
    expect(waiting).toMatchObject({ held: "waiting" });

    expect(await rig.store.releaseNextHeldMessage(userId)).not.toBe("busy");
    expect(await rig.store.settleHeldMessage(userId, clientId, "failed")).toBe(true);
    const failed = (await thread(rig, token)).entries.find((e) => e.role === "user" && e.kind === "text" && e.clientId === clientId);
    expect(failed).toMatchObject({ held: "failed" });

    await grantAccess(rig, userId);
    const ordinaryId = crypto.randomUUID();
    expect((await say(rig, token, "rice with chicken", ordinaryId)).status).toBe(200);
    const ordinary = (await thread(rig, token)).entries.find((e) => e.role === "user" && e.kind === "text" && e.clientId === ordinaryId);
    expect(ordinary).not.toHaveProperty("held");
  });


  it("replays an already answered turn instead of holding its retry once the free analysis is spent", async () => {
    const rig = setup({ freeAnalyses: 1 });
    const { token, userId } = await onboard(rig);
    const clientId = crypto.randomUUID();
    const first = await say(rig, token, "rice with chicken", clientId);
    expect(first.status).toBe(200);
    const firstBody = await first.json() as Record<string, unknown>;
    expect(firstBody.kind).toBe("proposed");
    expect(await rig.store.countUserAnalyses(userId)).toBe(1);

    const retry = await say(rig, token, "rice with chicken", clientId, { holdUnpaid: true });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(firstBody);
    expect(await rig.store.getHeldMessage(userId, clientId)).toBeNull();
    expect(await rig.store.countUserAnalyses(userId)).toBe(1);
    const entries = (await thread(rig, token)).entries;
    expect(entries.filter((e) => e.role === "user" && e.kind === "text" && e.clientId === clientId)).toHaveLength(1);
  });

  it("lets a held id decide on both typed routes, whether the retry asks for holding or not", async () => {
    const rig = setup();
    const { token, userId } = await onboard(rig);
    const queuedId = crypto.randomUUID();
    const directId = crypto.randomUUID();
    expect((await note(rig, token, "rice with chicken", queuedId, { holdUnpaid: true })).status).toBe(202);
    expect((await say(rig, token, "a tuna salad", directId, { holdUnpaid: true })).status).toBe(200);
    await grantAccess(rig, userId);

    const queuedRetry = await note(rig, token, "rice with chicken", queuedId);
    expect(queuedRetry.status).toBe(202);
    expect(await queuedRetry.json()).toEqual({ kind: "held", clientId: queuedId });
    expect(await rig.store.getTurn(userId, queuedId)).toBeNull();
    expect(await rig.store.getJob(userId, queuedId)).toBeNull();

    const directRetry = await say(rig, token, "a tuna salad", directId);
    expect(directRetry.status).toBe(200);
    expect(await directRetry.json()).toEqual({ kind: "held", clientId: directId });
    expect(await rig.store.getTurn(userId, directId)).toBeNull();
    expect(await rig.store.getJob(userId, directId)).toBeNull();
    expect(await rig.store.countUserAnalyses(userId)).toBe(0);
  });

  it.each([
    { declared: [], said: 0, released: "2026-12-27T10:00:00.000Z" },
    { declared: [], said: 0, released: "2026-12-24T18:00:00.000Z" },
    { declared: ["ldl"], said: 1, released: "2026-12-24T18:00:00.000Z" },
  ])("times a held send with no capturedAt by its receipt; released $released, as the first meal it says $said cap line and nothing else", async ({ declared, said, released }) => {
    const rig = setup();
    const { token, userId } = await onboard(rig);
    await rig.store.patchProfile(userId, { restrictions: [...declared] });
    const clientId = crypto.randomUUID();
    setSystemTime(new Date("2026-12-24T13:25:00.000Z").getTime());
    try {
      expect((await note(rig, token, "rice with chicken", clientId, { holdUnpaid: true })).status).toBe(202);
      const receivedAt = new Date().toISOString();

      // Released the same day where the thread is what is asked: we only ever say a line about a meal of today.
      setSystemTime(new Date(released).getTime());
      // Access for a day from NOW, not a fixed date — a fixed expiry is already past when the
    // year turns, and the release rightly holds for an account whose access has ended.
    await grantAccess(rig, userId);
      await releaseHeldMessages(rig, userId);
      startJobs(rig.deps);
      const settled = await settledFor(rig, userId, clientId);
      await stop(rig);
      expect(settled).toMatchObject({ kind: "settled", result: { kind: "proposed" } });
      if (!settled || settled.kind !== "settled") throw new Error("not settled");
      const result = settled.result as MealUpdateLast;
      if (result.kind !== "proposed") throw new Error(`expected proposed, got ${result.kind}`);

      const confirmed = await postJson(rig, ROUTES.pendingConfirm(result.pendingId), token, {});
      expect(confirmed.status).toBe(200);
      const logged = await confirmed.json() as { mealId: string };
      const meal = await rig.store.getMeal(userId, logged.mealId);
      expect(meal?.ts).toBe(receivedAt);
      expect(meal?.date).toBe("2026-12-24");
      const { entries } = await thread(rig, token);
      expect(entries.some((e) => e.role === "user" && e.kind === "text" && e.text === "rice with chicken")).toBe(true);
      expect(entries.some((e) => e.kind === "meal")).toBe(true);
      const ours = entries.flatMap((e) => e.role === "assistant" && e.kind === "text" ? [e.text] : []);
      expect(ours).toHaveLength(said);
      for (const line of ours) expect(line.toLowerCase()).toContain("saturated");
    } finally {
      setSystemTime();
      await stop(rig);
    }
  });

  it("removes a released row whose line is deleted before its job runs, with no call, charge or offer for it", async () => {
    const base = demoPorts();
    const seenTexts: string[] = [];
    const llm: LlmPorts = {
      ...base,
      routeText: async (input) => {
        seenTexts.push(input.text);
        return base.routeText(input);
      },
    };
    const rig = setup({}, llm);
    const { token, userId } = await onboard(rig);
    const firstId = crypto.randomUUID();
    const secondId = crypto.randomUUID();
    await note(rig, token, "rice with chicken", firstId, { holdUnpaid: true });
    await note(rig, token, "tuna salad", secondId, { holdUnpaid: true });
    await grantAccess(rig, userId);
    expect(await releaseHeldMessages(rig, userId)).toBe(1);

    const line = (await thread(rig, token)).entries.find((e) => e.role === "user" && e.kind === "text" && e.clientId === firstId);
    expect(line).toBeDefined();
    if (!line) return;
    const deleted = await rig.handle(new Request(url(ROUTES.message(line.id)), {
      method: "DELETE", headers: { authorization: `Bearer ${token}` },
    }));
    expect(deleted.status).toBe(200);

    startJobs(rig.deps);
    const first = await settledFor(rig, userId, firstId);
    const second = await settledFor(rig, userId, secondId);
    await stop(rig);

    expect(first?.kind).toBe("settled");
    expect(second).toMatchObject({ kind: "settled", result: { kind: "proposed" } });
    expect((await rig.store.getHeldMessage(userId, firstId))?.state).toBe("removed");
    expect((await rig.store.getHeldMessage(userId, secondId))?.state).toBe("answered");
    expect(seenTexts).toEqual(["tuna salad"]);
    expect(await rig.store.countUserAnalyses(userId)).toBe(1);
    const secondLine = (await thread(rig, token)).entries.find((e) => e.role === "user" && e.kind === "text" && e.clientId === secondId);
    const secondPending = secondLine?.role === "user" && secondLine.kind === "text" ? secondLine.pendingId : null;
    if (secondPending === null) throw new Error("the second held proposal is not on its line");
    expect((await rig.store.pendingsFor(userId)).map((p) => p.id)).toEqual([secondPending]);
  });

  it("writes no answer or offer when a released line is deleted while the model is running", async () => {
    const base = demoPorts();
    let openRoute!: () => void;
    let routeStarted!: () => void;
    let routeCalls = 0;
    const routeGate = new Promise<void>((resolve) => { openRoute = resolve; });
    const started = new Promise<void>((resolve) => { routeStarted = resolve; });
    const llm: LlmPorts = {
      ...base,
      routeText: async (input) => {
        routeCalls += 1;
        routeStarted();
        await routeGate;
        return base.routeText(input);
      },
    };
    const rig = setup({}, llm);
    const { token, userId } = await onboard(rig);
    const clientId = crypto.randomUUID();
    await note(rig, token, "rice with chicken", clientId, { holdUnpaid: true });
    await grantAccess(rig, userId);
    expect(await releaseHeldMessages(rig, userId)).toBe(1);

    startJobs(rig.deps);
    await started;
    const line = (await thread(rig, token)).entries.find((e) => e.role === "user" && e.kind === "text" && e.clientId === clientId);
    expect(line).toBeDefined();
    if (!line) return;
    const deleted = await rig.handle(new Request(url(ROUTES.message(line.id)), {
      method: "DELETE", headers: { authorization: `Bearer ${token}` },
    }));
    expect(deleted.status).toBe(200);
    openRoute();

    const settled = await settledFor(rig, userId, clientId);
    await stop(rig);
    expect(settled?.kind).toBe("settled");
    expect(routeCalls).toBe(1);
    expect(await rig.store.countUserAnalyses(userId)).toBe(1);
    expect((await rig.store.getHeldMessage(userId, clientId))?.state).toBe("removed");
    expect(await rig.store.pendingsFor(userId)).toHaveLength(0);
    const entries = (await thread(rig, token)).entries;
    expect(entries.some((e) => e.role === "user" && e.kind === "text" && e.clientId === clientId)).toBe(false);
    expect(entries.some((e) => e.role === "assistant")).toBe(false);
  });

});
