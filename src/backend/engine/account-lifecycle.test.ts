// The account lifecycle (ieat-app#2696): onboarding completes once, a sign-in merge happens once,
// and an email code is not lost to a sign-in that failed after it.

import { beforeEach, describe, expect, it } from "bun:test";
import { configDefaults, type Config } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { fakePush } from "../push/fake.ts";
import type { MailPort } from "../mail/port.ts";
import { memoryStore } from "../store.memory.ts";
import type { MealRecord } from "@eait/shared";
import type { Store } from "../store.ts";
import { completeSignIn, patchProfile, sendEmailCode, verifyEmailCode, type EngineDeps } from "./index.ts";

const CONFIG: Config = {
  ...configDefaults(),
  port: 0, databaseUrl: "memory://test",
  llmProvider: "demo", llmModel: "demo", llmApiKey: "unused",
};
const CONSENT = { terms: true, marketing: false };

let store: Store;
let codes: string[];
const mail: MailPort = { async sendSignInCode(_to, code) { codes.push(code); }, async sendAlert() {} };
const depsFor = (s: Store): EngineDeps => ({ store: s, config: CONFIG, llm: demoPorts(), push: fakePush(), mail });
beforeEach(() => { store = memoryStore(); codes = []; });

const device = () => crypto.randomUUID() + crypto.randomUUID();
const anonymous = async () => (await store.upsertDeviceUser(device(), "en")).userId;
const meal = (userId: string): MealRecord => ({
  id: crypto.randomUUID(), user_id: userId, ts: new Date().toISOString(), date: "2026-08-01",
  isFood: true, items: [{ name: "Rice", grams: 200, name_en: "rice" }], kcal: 260, protein_g: 5,
  carbs_g: 56, fat_g: 1, satfat_g: 0.2, fiber_g: 1, sugar_g: 0.1, sodium_mg: 5,
  verdicts: { weight: "good" }, confidence: "high", notes: "", corrected: false, model: "test", healthScore: null,
});
const mealCount = async (userId: string) => (await store.mealsSince(userId, "2026-01-01", "2026-12-31", 100)).length;

/** Wraps one store method: `before` runs first, then the real call. */
function around(inner: Store, method: keyof Store, before: () => Promise<void>): Store {
  return new Proxy(inner, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (prop !== method || typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        await before();
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  }) as Store;
}

const onboarded = async () => {
  const id = await store.createUser("en");
  const r = await patchProfile(depsFor(store), id, { goal: "lose", weight_kg: 90, target_weight_kg: 80, pace: "steady", complete_onboarding: true });
  expect(r?.ok).toBe(true);
  return id;
};

describe("complete_onboarding", () => {
  it("stamps onboarded_at once; a later completing PATCH leaves it alone", async () => {
    const id = await onboarded();
    const first = (await store.getProfile(id))!.onboarded_at;
    await new Promise((r) => setTimeout(r, 5));
    const again = await patchProfile(depsFor(store), id, { complete_onboarding: true });
    expect(again?.ok).toBe(true);
    expect((await store.getProfile(id))!.onboarded_at).toBe(first);
  });

  it("refuses to null goal or weight on an onboarded account, naming the field", async () => {
    const id = await onboarded();
    const goal = await patchProfile(depsFor(store), id, { goal: null });
    const weight = await patchProfile(depsFor(store), id, { weight_kg: null });
    expect(goal).toMatchObject({ ok: false, rejected: { field: "goal" } });
    expect(weight).toMatchObject({ ok: false, rejected: { field: "weight_kg" } });
    const p = (await store.getProfile(id))!;
    expect([p.goal, p.weight_kg]).toEqual(["lose", 90]);
  });

  it("lets an account still onboarding change its answers freely", async () => {
    const id = await store.createUser("en");
    const d = depsFor(store);
    expect((await patchProfile(d, id, { goal: "maintain" }))?.ok).toBe(true);
    expect((await patchProfile(d, id, { goal: "lose" }))?.ok).toBe(true);
    expect((await patchProfile(d, id, { weight_kg: 80 }))?.ok).toBe(true);
    expect((await patchProfile(d, id, { weight_kg: null }))?.ok).toBe(true);
  });

  it("lets an onboarded account with a null goal change an unrelated field", async () => {
    const id = await store.createUser("en");
    await store.patchProfile(id, { onboarded_at: new Date().toISOString(), goal: null, weight_kg: null });
    expect((await patchProfile(depsFor(store), id, { country: "DE" }))?.ok).toBe(true);
  });

  it("lets a maintainer leave maintain on the web's one-field PATCH, defaulting pace as system-filled", async () => {
    const id = await store.createUser("en");
    await patchProfile(depsFor(store), id, { goal: "maintain", weight_kg: 80, complete_onboarding: true });
    const r = await patchProfile(depsFor(store), id, { goal: "lose" });
    expect(r?.ok).toBe(true);
    const p = (await store.getProfile(id))!;
    expect([p.goal, p.pace, p.target_weight_kg]).toEqual(["lose", "steady", null]);
    expect(p.filled_fields).toContain("pace");
  });

  it("keeps a pace the request carries when the goal leaves maintain", async () => {
    const id = await store.createUser("en");
    await patchProfile(depsFor(store), id, { goal: "maintain", weight_kg: 80, complete_onboarding: true });
    const r = await patchProfile(depsFor(store), id, { goal: "lose", target_weight_kg: 72, pace: "easy" });
    expect(r?.ok).toBe(true);
    const p = (await store.getProfile(id))!;
    expect([p.pace, p.target_weight_kg]).toEqual(["easy", 72]);
    expect(p.filled_fields ?? []).not.toContain("pace");
  });
});

describe("the sign-in merge", () => {
  const target = async () => {
    const real = await store.createUser("en");
    await store.addIdentity(real, "apple", "racer");
    return real;
  };
  const verified = { provider: "apple" as const, subject: "racer" };

  it("runs once when two sign-ins race from one anonymous session", async () => {
    const anon = await anonymous();
    const real = await target();
    await store.insertMeal(meal(anon));
    const deps = depsFor(store);
    const [a, b] = await Promise.all([
      completeSignIn(deps, "apple", verified, anon, "en", CONSENT),
      completeSignIn(deps, "apple", verified, anon, "en", CONSENT),
    ]);
    expect([a.userId, b.userId]).toEqual([real, real]);
    // Both say `merged`: the phone retags its outbox on `merged` and clears it on `switched`.
    expect([a.outcome, b.outcome]).toEqual(["merged", "merged"]);
    expect([a.mergedMeals, b.mergedMeals].sort()).toEqual([0, 1]);
    expect(await mealCount(real)).toBe(1);
  });

  it("answers `merged` with 0 meals when the anonymous account is already gone", async () => {
    const anon = await anonymous();
    const real = await target();
    await store.insertMeal(meal(anon));
    await store.mergeUsers(anon, real);
    const out = await completeSignIn(depsFor(store), "apple", verified, anon, "en", CONSENT);
    expect([out.outcome, out.mergedMeals, out.userId]).toEqual(["merged", 0, real]);
    expect(await mealCount(real)).toBe(1);
  });

  it("refuses the merge when the session gains a real identity between the read and the merge", async () => {
    const anon = await anonymous();
    const real = await target();
    await store.patchProfile(anon, { goal: "gain" });
    await store.insertMeal(meal(anon));
    const racing = around(store, "mergeUsers", async () => {
      await store.addIdentity(anon, "google", "linked-meanwhile");
    });
    const out = await completeSignIn(depsFor(racing), "apple", verified, anon, "en", CONSENT);
    expect(out.outcome).toBe("switched");
    expect(out.mergedMeals).toBeUndefined();
    expect(await store.userIdForIdentity("google", "linked-meanwhile")).toBe(anon);
    expect(await mealCount(anon)).toBe(1);
    expect(await mealCount(real)).toBe(0);
    expect((await store.getProfile(real))!.goal).toBeNull();
  });

  it("keeps the turn row that has an outcome when both sides claimed one client id", async () => {
    const anon = await anonymous();
    const real = await store.createUser("en");
    await store.claimTurn(real, "c1");
    await store.claimTurn(anon, "c1");
    await store.settleTurn(anon, "c1", { kind: "logged" });
    await store.mergeUsers(anon, real);
    expect((await store.getTurn(real, "c1"))?.outcome).toEqual({ kind: "logged" });
  });

  // #1343: the identity's account is deleted between the sign-in's resolve and mergeUsers —
  // "into-gone" re-runs the whole decision on a fresh lookup, whichever way it now lands.
  const deletedInsideMerge = (before: () => Promise<void>) => {
    let done = false;
    return around(store, "mergeUsers", async () => {
      if (done) return;
      done = true;
      await before();
    });
  };

  it("links the identity to the anonymous session when its account died mid-sign-in", async () => {
    const anon = await anonymous();
    const real = await target();
    await store.insertMeal(meal(anon));
    const racing = deletedInsideMerge(() => store.deleteUser(real));
    const out = await completeSignIn(depsFor(racing), "apple", verified, anon, "en", CONSENT);
    // The cascade took the identity row with the account, so the re-resolve lands on nobody —
    // the existing `linked` path: A keeps its meals and gains the identity.
    expect([out.outcome, out.userId]).toEqual(["linked", anon]);
    expect(out.mergedMeals).toBeUndefined();
    expect(await mealCount(anon)).toBe(1);
    expect(await store.userIdForIdentity("apple", "racer")).toBe(anon);
  });

  it("answers 'already' when a parallel sign-in attached the identity to this very session", async () => {
    const anon = await anonymous();
    const real = await target();
    const racing = deletedInsideMerge(async () => {
      await store.deleteUser(real);
      await store.addIdentity(anon, "apple", "racer");
    });
    const out = await completeSignIn(depsFor(racing), "apple", verified, anon, "en", CONSENT);
    expect([out.outcome, out.userId]).toEqual(["already", anon]);
    expect(out.mergedMeals).toBeUndefined();
  });

  it("merges into the account the identity belongs to now, when it re-resolved to another", async () => {
    const anon = await anonymous();
    const real = await target();
    await store.insertMeal(meal(anon));
    const racing = deletedInsideMerge(async () => {
      await store.deleteUser(real);
      const later = await store.createUser("en");
      await store.addIdentity(later, "apple", "racer");
    });
    const out = await completeSignIn(depsFor(racing), "apple", verified, anon, "en", CONSENT);
    const later = await store.userIdForIdentity("apple", "racer");
    if (later === null) throw new Error("the identity was never re-attached");
    expect([out.outcome, out.userId]).toEqual(["merged", later]);
    expect(out.mergedMeals).toBe(1);
    expect(await mealCount(later)).toBe(1);
  });

  it("throws after the third 'into-gone' — the bound — and names no account", async () => {
    // calodex#1410: the re-decision is bounded at three tries; the error says what looped,
    // not who. mergeUsers answering "into-gone" every time is a bug to hear about.
    const anon = await anonymous();
    const real = await target();
    let tries = 0;
    const always = new Proxy(store, {
      get(t, p, r) {
        const v = Reflect.get(t, p, r);
        if (p !== "mergeUsers") return v;
        return async () => { tries++; return "into-gone"; };
      },
    }) as Store;
    const err = await completeSignIn(depsFor(always), "apple", verified, anon, "en", CONSENT).then(
      () => { throw new Error("the sign-in settled on a target gone every try"); },
      (e: unknown) => e,
    );
    expect(tries).toBe(3);
    expect((err as Error).message).toBe("completeSignIn: the identity's account was gone on every try");
    for (const id of [anon, real]) expect((err as Error).message).not.toContain(id);
  });
});

describe("the email code", () => {
  const failingConsent = (inner: Store): Store => new Proxy(inner, {
    get(t, p, r) {
      const v = Reflect.get(t, p, r);
      return p === "recordConsent" ? async () => { throw new Error("connection reset"); } : v;
    },
  });

  it("is still usable when the sign-in that spent it failed", async () => {
    await sendEmailCode(depsFor(store), "a@example.com", "en");
    await expect(verifyEmailCode(depsFor(failingConsent(store)), "a@example.com", codes[0]!, null, "en", CONSENT)).rejects.toThrow();
    const again = await verifyEmailCode(depsFor(store), "a@example.com", codes[0]!, null, "en", CONSENT);
    expect("token" in again).toBe(true);
  });

  it("is still usable when the sign-in failed AFTER the merge, and the retry lands on `merged`", async () => {
    const email = "b@example.com";
    const real = await store.createUser("en");
    await store.addIdentity(real, "email", email);
    const anon = await anonymous();
    await store.insertMeal(meal(anon));
    await sendEmailCode(depsFor(store), email, "en");
    await expect(verifyEmailCode(depsFor(failingConsent(store)), email, codes[0]!, anon, "en", CONSENT)).rejects.toThrow();
    expect(await mealCount(real)).toBe(1);
    const again = await verifyEmailCode(depsFor(store), email, codes[0]!, anon, "en", CONSENT);
    expect(again).toMatchObject({ userId: real, outcome: "merged", mergedMeals: 0 });
  });

  // calodex_app#3917: a send whose mail never left held the resend window and an hourly send, so
  // every retry was a 429 for a code nobody received — new users looped sign-in ↔ email and left.
  it("a send whose mail failed costs nothing: the retry sends at once", async () => {
    const down: MailPort = { async sendSignInCode() { throw new Error("resend answered 500"); }, async sendAlert() {} };
    const deps = depsFor(store);
    await expect(sendEmailCode({ ...deps, mail: down }, "c@example.com", "fr")).rejects.toThrow();
    expect(await sendEmailCode(deps, "c@example.com", "fr")).toBeNull();
    expect(codes.length).toBe(1);
    const signedIn = await verifyEmailCode(deps, "c@example.com", codes[0]!, null, "fr", CONSENT);
    expect("token" in signedIn).toBe(true);
  });

  it("failed sends never use up the hour's allowance", async () => {
    const down: MailPort = { async sendSignInCode() { throw new Error("resend answered 500"); }, async sendAlert() {} };
    const deps = depsFor(store);
    for (let i = 0; i < CONFIG.emailCodesPerHour + 1; i++) {
      await expect(sendEmailCode({ ...deps, mail: down }, "d@example.com", "cs")).rejects.toThrow();
    }
    expect(await sendEmailCode(deps, "d@example.com", "cs")).toBeNull();
  });

  it("a failed resend leaves the code already delivered usable", async () => {
    const deps = depsFor(store);
    await sendEmailCode(deps, "e@example.com", "en");
    const down: MailPort = { async sendSignInCode() { throw new Error("resend answered 500"); }, async sendAlert() {} };
    // Past the resend window, so the second send is admitted and then fails in the mailer.
    const later: Store = new Proxy(store, {
      get(t, p, r) {
        const v = Reflect.get(t, p, r);
        return p === "putEmailCode"
          ? (email: string, hash: string, exp: number, limits: { perHour: number; perDay: number; resendSec: number }) =>
            t.putEmailCode(email, hash, exp, { ...limits, resendSec: 0 })
          : v;
      },
    });
    await expect(sendEmailCode({ ...deps, store: later, mail: down }, "e@example.com", "en")).rejects.toThrow();
    const signedIn = await verifyEmailCode(deps, "e@example.com", codes[0]!, null, "en", CONSENT);
    expect("token" in signedIn).toBe(true);
  });
});
