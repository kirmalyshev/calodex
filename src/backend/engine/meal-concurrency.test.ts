// ieat-app#2695: concurrent edits, a redate over a correction, a re-shown proposal's verdicts,
// a confirm whose insert throws after committing, and a read that deletes.

import { beforeEach, describe, expect, it } from "bun:test";
import { configDefaults, type Config } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { memoryStore } from "../store.memory.ts";
import { fakePush } from "../push/fake.ts";
import { logMail } from "../mail/log.ts";
import { day } from "./diary.ts";
import { applyCorrection, confirmPendingMeal, editMeal, logPhotoMeal, pendingMeals, reanalyzeMeal } from "./meals.ts";
import { gatedVerdicts } from "./day-ledger.ts";
import { handleText } from "./text.ts";
import { chatHistory } from "./chat.ts";
import { streamEnd } from "../../shared/stream.ts";
import { localDate, type MealLogged } from "@eait/shared";
import { patchProfile, type EngineDeps } from "./index.ts";
import type { PendingMeal } from "../store.ts";

const CONFIG: Config = {
  ...configDefaults(),
  port: 0, databaseUrl: "memory://test",
  llmProvider: "demo", llmModel: "demo", llmApiKey: "unused",
  appleAudiences: ["com.eait.fit.ios"], googleAudiences: ["test.apps.googleusercontent.com"],
};
const TODAY = localDate(CONFIG.timezone);
let deps: EngineDeps;
let userId: string;

beforeEach(async () => {
  deps = { store: memoryStore(), config: CONFIG, llm: demoPorts(), push: fakePush(), mail: logMail() };
  ({ userId } = await deps.store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en"));
  await deps.store.addIdentity(userId, "google", "g-" + userId.slice(0, 8));
  const out = await patchProfile(deps, userId, {
    goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
    target_weight_kg: 65, activity: "some", pace: "steady", country: "de",
    restrictions: [], complete_onboarding: true,
  });
  if (!out || !out.ok) throw new Error("onboarding failed");
  await deps.store.setFreeAnalyses(userId, 50);
});

const analysis = (kcal = 300) => ({
  isFood: true, confidence: "low", kcal, protein_g: 5, carbs_g: 60, fat_g: 2, satfat_g: 1, fiber_g: 1,
  sugar_g: 1, sodium_mg: 100, notes: "", verdicts: {}, healthScore: 5,
  items: [{ name: "rice", name_en: "rice", grams: 200, kcal, protein_g: 5, carbs_g: 60, fat_g: 2, kcal_per_100g: 150 }],
}) as never;

const pending = (over: Partial<PendingMeal> = {}): PendingMeal => ({
  id: crypto.randomUUID(), userId, analysis: analysis(), date: TODAY, expiresAt: Date.now() + 600_000, ...over,
});

describe("#2695", () => {
  it("hole 6: a re-shown proposal carries verdicts for the targets that hold NOW", async () => {
    const p = pending({ analysis: { ...(analysis() as object), verdicts: { kcal: "over" } } as never });
    await deps.store.putPending(p);
    const [shown] = await pendingMeals(deps, userId);
    expect(shown!.analysis.verdicts).toEqual(await gatedVerdicts(deps, userId, p.analysis, p.date));
  });

  it("hole 5: an insert that throws after committing leaves no live proposal", async () => {
    const p = pending();
    await deps.store.putPending(p);
    const real = deps.store.landPending.bind(deps.store);
    deps = { ...deps, store: { ...deps.store, landPending: async (u, m) => { await real(u, m); throw new Error("deadline"); } } };
    expect((await confirmPendingMeal(deps, userId, p.id)).kind).toBe("logged");
    expect(await deps.store.getMeal(userId, p.id)).not.toBeNull();
    expect(await deps.store.getPending(userId, p.id)).toBeNull();
  });

  it("hole 7: a read does not delete an expired proposal", async () => {
    const p = pending({ expiresAt: Date.now() - 1 });
    await deps.store.putPending(p);
    expect(await deps.store.getPending(userId, p.id)).toBeNull();
    expect(await deps.store.pruneExpiredPendings()).toBe(1);
  });

  it("hole 4: a redate is a column write and keeps an amended analysis", async () => {
    const p = pending();
    await deps.store.putPending(p);
    // The turn that read `p` is still holding the old analysis when the amend lands.
    await deps.store.updatePending(userId, { ...p, analysis: analysis(500) });
    expect(await deps.store.setPendingDate(userId, p.id, "2026-11-08")).toBe(true);
    const now = await deps.store.getPending(userId, p.id);
    expect(now!.date).toBe("2026-11-08");
    expect(now!.analysis.kcal).toBe(500);
  });

  it("hole 1: a write from a stale read is a conflict, not a silent overwrite", async () => {
    const m = await (async () => {
      const id = crypto.randomUUID();
      const p = pending({ id });
      await deps.store.putPending(p);
      await confirmPendingMeal(deps, userId, id);
      return (await deps.store.getMealVersioned(userId, id))!;
    })();
    const read = m.version;
    expect(await deps.store.updateMealIfVersion(userId, m.id, { notes: "a" }, read)).not.toBe("conflict");
    expect(await deps.store.updateMealIfVersion(userId, m.id, { notes: "b" }, read)).toBe("conflict");
    expect((await deps.store.getMeal(userId, m.id))!.notes).toBe("a");
  });

  it("hole 1: editMeal re-reads and re-merges when its read went stale", async () => {
    const id = crypto.randomUUID();
    await deps.store.putPending(pending({ id }));
    await confirmPendingMeal(deps, userId, id);
    let raced = false;
    const real = deps.store.updateMealIfVersion.bind(deps.store);
    deps = {
      ...deps,
      store: {
        ...deps.store,
        updateMealIfVersion: async (u, m, patch, v) => {
          if (!raced) { raced = true; await deps.store.updateMeal(u, m, { notes: "older build" }); }
          return real(u, m, patch, v);
        },
      },
    };
    const out = await editMeal(deps, userId, id, { protein_g: 9 });
    expect(out.kind).toBe("updated");
    const after = (await deps.store.getMeal(userId, id))!;
    expect(after.protein_g).toBe(9);
    expect(after.notes).toBe("older build");
    expect(raced).toBe(true);
  });

  it("hole 2: a stored question is not offered once the account cannot pay to answer it", async () => {
    const id = crypto.randomUUID();
    await deps.store.putPending(pending({ id, analysis: { ...(analysis() as object), question: { text: "Oil?", options: ["Yes", "No"] } } as never }));
    await confirmPendingMeal(deps, userId, id);
    await deps.store.updateMeal(userId, id, { question: { text: "Oil?", options: ["Yes", "No"] } });
    const paid: EngineDeps = { ...deps, config: { ...CONFIG, paywall: true } };
    await deps.store.setFreeAnalyses(userId, 5);
    expect((await day(paid, userId, TODAY))!.meals[0]!.question).not.toBeNull();
    await deps.store.setFreeAnalyses(userId, null);
    expect((await day(paid, userId, TODAY))!.meals[0]!.question).toBeNull();
  });

  // Runs `once` before the turn's FIRST model call: the window a PATCH or a second turn can land in.
  const duringModelCall = (once: () => Promise<unknown>): EngineDeps => {
    let fired = false;
    return {
      ...deps,
      llm: new Proxy(deps.llm, {
        get: (t, k) => {
          const v = (t as never as Record<string | symbol, unknown>)[k];
          return typeof v !== "function" ? v : async (...a: unknown[]) => {
            if (!fired) { fired = true; await once(); }
            return (v as (...x: unknown[]) => unknown).apply(t, a);
          };
        },
      }),
    };
  };
  const logged = async (): Promise<string> => {
    const id = crypto.randomUUID();
    await deps.store.putPending(pending({ id }));
    await confirmPendingMeal(deps, userId, id);
    return id;
  };

  for (const [name, items, keepCounts] of [
    ["all zero", [{ name: "peas", grams: 0 }], true],
    ["same food", [{ name: "rice", grams: 60 }], true],
    ["empty", [], false],
    ["mixed", [{ name: "peas", grams: 0 }, { name: "beans", grams: 80, ref: "fixture" }], false],
  ] as const) {
    it(`logged correction checks counts and takes the answer totals: ${name} (calodex_app#3697)`, async () => {
      const id = await logged();
      await deps.store.updateMeal(userId, id, {
        label: { servings: 2 }, portions: { count: 3 }, question: { text: "Size?", options: ["S", "L"] },
      });
      const before = (await deps.store.getMealVersioned(userId, id))!;
      const entries = (await chatHistory(deps, userId, {})).entries;
      const reply = { ...before, items: [...items], kcal: 111, notes: "changed", confidence: "high", label: null };
      const result = await applyCorrection(deps, userId, id, reply, before.version);
      expect(result).toMatchObject({ kind: "updated", via: "nl", totals: { kcal: 111 } });
      const after = (await deps.store.getMealVersioned(userId, id))!;
      expect(after).toMatchObject({
        items: name === "all zero" ? before.items : items, kcal: 111, corrected: true, question: null,
        label: keepCounts ? { servings: 2 } : null, portions: keepCounts ? { count: 3 } : null, confidence: before.confidence, notes: "changed",
        version: before.version + 1, date: before.date, ts: before.ts,
      });
      expect(after.verdicts).toEqual(await gatedVerdicts(deps, userId, after, before.date));
      expect((await chatHistory(deps, userId, {})).entries.map(e => e.id)).toEqual(entries.map(e => e.id));
    });
  }

  it("a correction reports a meal gone before or during the write", async () => {
    const id = await logged();
    const before = (await deps.store.getMealVersioned(userId, id))!;
    const gone = { kind: "target-gone", on: "correction" } as const;
    expect(await applyCorrection(deps, userId, crypto.randomUUID(), before, before.version)).toEqual(gone);
    const lost = { ...deps, store: { ...deps.store, updateMealIfVersion: async () => null } };
    expect(await applyCorrection(lost, userId, id, before, before.version)).toEqual(gone);
  });

  it("a proposal replaces the analysis, keeps its identity and renews expiry", async () => {
    const p = pending({ expiresAt: Date.now() + 30_000, capturedAt: new Date().toISOString() });
    p.analysis.label = { servings: 2 };
    await deps.store.putPending(p);
    const { label, verdicts, healthScore, ...base } = p.analysis;
    const reply = { ...base, confidence: "high", notes: "changed" };
    const d: EngineDeps = { ...deps, llm: { ...deps.llm, routeText: async () => ({ intent: "correction", analysis: reply }) } };
    const result = await handleText(d, userId, { text: "rice instead", focusMealId: p.id });
    if (result.kind !== "proposed") throw new Error(result.kind);
    const after = (await deps.store.getPending(userId, p.id))!;
    expect(after).toEqual({ ...p, analysis: result.analysis, expiresAt: after.expiresAt });
    expect(after.expiresAt).toBeGreaterThan(p.expiresAt);
    expect(after.analysis).toMatchObject({ confidence: "low", notes: "changed" });
    expect(after.analysis.label).toBeUndefined();
    expect(after.analysis.verdicts).toEqual(await gatedVerdicts(d, userId, after.analysis, p.date));
  });

  it("hole 1: a chat correction computed from an older read is refused, not laid over a PATCH", async () => {
    const id = await logged();
    const d = duringModelCall(() => editMeal(deps, userId, id, { kcal: 777 }));
    const out = await handleText(d, userId, { text: "only half of it", focusMealId: id });
    expect(out.kind).toBe("meal-changed");
    expect((await deps.store.getMeal(userId, id))!.kcal).toBe(777);
  });

  it("hole 1: a re-read that lost to an edit is refused and nothing is overwritten", async () => {
    const out0 = (await logPhotoMeal(deps, userId, { images: [async () => { const b = new Uint8Array(10).fill(1); b[0] = 0xff; b[1] = 0xd8; return b; }] })) as MealLogged;
    const d = duringModelCall(() => editMeal(deps, userId, out0.mealId, { kcal: 777 }));
    const out = await reanalyzeMeal(d, userId, out0.mealId);
    expect(out.kind).toBe("meal-changed");
    expect((await deps.store.getMeal(userId, out0.mealId))!.kcal).toBe(777);
  });

  it("a redate does not move the version, so it does not turn an edit into a conflict", async () => {
    const id = await logged();
    const read = (await deps.store.getMealVersioned(userId, id))!;
    await deps.store.updateMeal(userId, id, { date: "2026-11-01" });
    expect(await deps.store.updateMealIfVersion(userId, id, { kcal: 5 }, read.version)).not.toBe("conflict");
  });

  it("hole 4: an amend whose turn read the offer before a redate keeps the redate", async () => {
    const p = pending();
    await deps.store.putPending(p);
    const d = duringModelCall(() => deps.store.setPendingDate(userId, p.id, "2026-11-08"));
    const out = await handleText(d, userId, { text: "only half of it", focusMealId: p.id });
    expect(out.kind).toBe("proposed");
    expect((out as { date: string }).date).toBe("2026-11-08");
    expect((await deps.store.getPending(userId, p.id))!.date).toBe("2026-11-08");
  });

  it("hole 4: a redate whose turn read the offer before an amend keeps the amend, with today's verdicts", async () => {
    const p = pending({ analysis: { ...(analysis() as object), verdicts: { kcal: "over" } } as never });
    await deps.store.putPending(p);
    const d = duringModelCall(() => deps.store.updatePending(userId, { ...p, analysis: analysis(500) }));
    const out = await handleText(d, userId, { text: "that was yesterday", focusMealId: p.id });
    expect(out.kind).toBe("proposed");
    const shown = out as { analysis: { kcal: number; verdicts: unknown }; date: string };
    expect(shown.analysis.kcal).toBe(500);
    expect(shown.analysis.verdicts).toEqual(await gatedVerdicts(deps, userId, shown.analysis as never, shown.date));
  });

  it("hole 5: a proposal for a meal that is already logged cannot be stored", async () => {
    const id = await logged();
    await deps.store.putPending(pending({ id }));
    expect(await deps.store.getPending(userId, id)).toBeNull();
  });

  it("an edit that keeps losing is refused after three attempts, and a pinned one after one", async () => {
    const id = await logged();
    let calls = 0;
    const always: EngineDeps = { ...deps, store: { ...deps.store, updateMealIfVersion: async () => { calls++; return "conflict"; } } };
    expect((await editMeal(always, userId, id, { protein_g: 9 })).kind).toBe("meal-changed");
    expect(calls).toBe(3);
    calls = 0;
    const meal = (await deps.store.getMealVersioned(userId, id))!;
    if (false) {
      // @ts-expect-error A correction must name the version the model saw.
      await applyCorrection(always, userId, id, meal);
    }
    expect((await applyCorrection(always, userId, id, meal, meal.version)).kind).toBe("meal-changed");
    expect(calls).toBe(1);
  });

  it("a turn that lost to another write adds no line to the thread", async () => {
    const id = await logged();
    let mid = -1;
    const d = duringModelCall(async () => {
      await editMeal(deps, userId, id, { kcal: 777 });
      mid = (await chatHistory(deps, userId, {})).entries.length;
    });
    expect((await handleText(d, userId, { text: "only half of it", focusMealId: id })).kind).toBe("meal-changed");
    const after = (await chatHistory(deps, userId, {})).entries;
    expect(after.length).toBe(mid);
    expect(after.some((e) => e.role === "user")).toBe(false);
  });

  it("a streamed meal-changed ends as the 409 the JSON route sends", () => {
    expect(streamEnd({ kind: "meal-changed" })).toEqual({ status: 409, body: { error: "meal-changed" } });
  });

  it("a correction on a meal the router picked is held to the numbers it was computed from", async () => {
    const id = await logged();
    const d = duringModelCall(() => editMeal(deps, userId, id, { kcal: 777 }));
    expect((await handleText(d, userId, { text: "only half of it" })).kind).toBe("meal-changed");
    expect((await deps.store.getMeal(userId, id))!.kcal).toBe(777);
    // Nothing moved during the turn: it lands.
    const id2 = await logged();
    expect((await handleText(deps, userId, { text: "only half of it", focusMealId: id2 })).kind).toBe("updated");
  });

  it("a correction after a mid-turn confirm is refused when a manual edit came in between", async () => {
    const p = pending();
    await deps.store.putPending(p);
    const d = duringModelCall(async () => {
      await confirmPendingMeal(deps, userId, p.id);
      await editMeal(deps, userId, p.id, { kcal: 777 });
    });
    expect((await handleText(d, userId, { text: "only half of it", focusMealId: p.id })).kind).toBe("meal-changed");
    expect((await deps.store.getMeal(userId, p.id))!.kcal).toBe(777);
  });
});
