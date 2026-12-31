// Attaching another angle of a logged meal under a repeat key (kirmalyshev-org/calodex_app#5893),
// against BOTH store implementations. The upload can lose its answer after the photos landed; the
// client then sends the same key again, and the meal must not gain the photos twice.

import { afterAll, describe, expect, it } from "bun:test";
import { configDefaults, type Config } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { logMail } from "../mail/log.ts";
import { fakePush } from "../push/fake.ts";
import { memoryStore } from "../store.memory.ts";
import { postgresStore } from "../store.pg.ts";
import type { Store } from "../store.ts";
import { attachPhotos, logPhotoMeal, patchProfile, type EngineDeps } from "./index.ts";

const PG_URL = process.env.TEST_DATABASE_URL;
const TEST_POOL = 2;
const CONFIG: Config = {
  ...configDefaults(),
  port: 0, databaseUrl: "memory://test",
  llmProvider: "demo", llmModel: "demo", llmApiKey: "unused",
  appleAudiences: ["com.eait.fit.ios"], googleAudiences: ["test.apps.googleusercontent.com"],
};

const jpeg = (bytes = 8) => { const b = new Uint8Array(2 + bytes).fill(1); b[0] = 0xff; b[1] = 0xd8; return b; };

function attachReplayContract(name: string, make: () => Promise<Store>) {
  describe(`attach replay — ${name}`, () => {
    let store: Store | null = null;
    const open = async () => (store ??= await make());
    afterAll(async () => { await store?.close(); });

    const depsFor = (s: Store): EngineDeps => ({
      store: s, config: CONFIG, llm: demoPorts(), push: fakePush(), mail: logMail(),
    });
    const onboard = async (s: Store): Promise<string> => {
      const deps = depsFor(s);
      const { userId } = await s.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
      const out = await patchProfile(deps, userId, {
        goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
        target_weight_kg: 65, activity: "some", pace: "steady", country: "de",
        restrictions: [], complete_onboarding: true,
      });
      if (!out || !out.ok) throw new Error(`onboarding failed: ${JSON.stringify(out)}`);
      await s.putEntitlement(userId, {
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(), productId: "yearly", eventAt: new Date().toISOString(),
      });
      return userId;
    };
    const mealWithOnePhoto = async (s: Store, userId: string): Promise<string> => {
      const meal = await logPhotoMeal(depsFor(s), userId, { images: [async () => jpeg(8)] });
      if (meal.kind !== "logged") throw new Error(`expected logged, got ${meal.kind}`);
      return meal.mealId;
    };

    it("the same key twice adds the photos once and charges nothing twice", async () => {
      const s = await open();
      const userId = await onboard(s);
      const mealId = await mealWithOnePhoto(s, userId);
      const spent = await s.countUserAnalyses(userId);
      const key = crypto.randomUUID();

      const first = await attachPhotos(depsFor(s), userId, mealId, [jpeg(9)], undefined, undefined, key);
      expect(first).toEqual({ kind: "attached", mealId, photos: 2 });
      // The answer lost on the wire: the client sends the same key again. The meal still holds two.
      const replay = await attachPhotos(depsFor(s), userId, mealId, [jpeg(9)], undefined, undefined, key);
      expect(replay).toEqual({ kind: "attached", mealId, photos: 2 });
      expect(await s.getPhotos(userId, mealId)).toHaveLength(2);
      expect(await s.countUserAnalyses(userId)).toBe(spent);
    });

    it("another user's same key is separate", async () => {
      const s = await open();
      const a = await onboard(s);
      const b = await onboard(s);
      const mealA = await mealWithOnePhoto(s, a);
      const mealB = await mealWithOnePhoto(s, b);
      const key = crypto.randomUUID();

      expect(await attachPhotos(depsFor(s), a, mealA, [jpeg(9)], undefined, undefined, key))
        .toEqual({ kind: "attached", mealId: mealA, photos: 2 });
      // The same string from ANOTHER account is its own turn, never a replay of the first.
      expect(await attachPhotos(depsFor(s), b, mealB, [jpeg(9)], undefined, undefined, key))
        .toEqual({ kind: "attached", mealId: mealB, photos: 2 });
      expect(await s.getPhotos(a, mealA)).toHaveLength(2);
      expect(await s.getPhotos(b, mealB)).toHaveLength(2);
    });

    it("the per-meal photo limit answers the same on a replay", async () => {
      const s = await open();
      const userId = await onboard(s);
      const mealId = await mealWithOnePhoto(s, userId);
      const key = crypto.randomUUID();
      const limit = CONFIG.maxPhotosPerMeal;

      // Fill the meal to its limit under the key.
      const fill = await attachPhotos(depsFor(s), userId, mealId, Array.from({ length: limit - 1 }, (_, i) => jpeg(30 + i)), undefined, undefined, key);
      expect(fill).toEqual({ kind: "attached", mealId, photos: limit });
      // A replay NOW would exceed the limit if it ran again — it must not run: the answer is the
      // settled one, never a fresh too-many for a turn that already landed.
      const replay = await attachPhotos(depsFor(s), userId, mealId, Array.from({ length: limit - 1 }, (_, i) => jpeg(30 + i)), undefined, undefined, key);
      expect(replay).toEqual({ kind: "attached", mealId, photos: limit });
      expect(await s.getPhotos(userId, mealId)).toHaveLength(limit);
    });

    it("a new key after a refusal runs again: too-many is not a wall the turn hides behind", async () => {
      const s = await open();
      const userId = await onboard(s);
      const mealId = await mealWithOnePhoto(s, userId);
      const limit = CONFIG.maxPhotosPerMeal;
      const refused = crypto.randomUUID();

      // The meal holds limit-1, so two more do not fit: the try is refused, and nothing is stored.
      await attachPhotos(depsFor(s), userId, mealId, Array.from({ length: limit - 2 }, (_, i) => jpeg(30 + i)), undefined, undefined, crypto.randomUUID());
      const over = await attachPhotos(depsFor(s), userId, mealId, [jpeg(60), jpeg(61)], undefined, undefined, refused);
      expect(over).toEqual({ kind: "too-many", limit });
      expect(await s.getPhotos(userId, mealId)).toHaveLength(limit - 1);

      // A replay of the refused key answers the REFUSAL again — it does not run, and a run here
      // would be the same refusal either way; what must not move is the store.
      const replayed = await attachPhotos(depsFor(s), userId, mealId, [jpeg(60), jpeg(61)], undefined, undefined, refused);
      expect(replayed).toEqual({ kind: "too-many", limit });
      expect(await s.getPhotos(userId, mealId)).toHaveLength(limit - 1);

      // The person removes a photo and the client mints a NEW key: the turn runs again, because
      // nothing about the refused one may hold it back. One more fits, and lands.
      const fresh = await attachPhotos(depsFor(s), userId, mealId, [jpeg(60)], undefined, undefined, crypto.randomUUID());
      expect(fresh).toEqual({ kind: "attached", mealId, photos: limit });
      expect(await s.getPhotos(userId, mealId)).toHaveLength(limit);
    });

    it("a send with no key behaves as today: no claim, no replay, photos land", async () => {
      const base = await open();
      let claims = 0;
      const s = new Proxy(base, {
        get(target, prop) {
          const fn = Reflect.get(target, prop);
          if (prop !== "claimTurn" || typeof fn !== "function") return fn;
          return async (...args: unknown[]) => {
            claims += 1;
            return (fn as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          };
        },
      });
      const userId = await onboard(s);
      const mealId = await mealWithOnePhoto(s, userId);
      claims = 0;

      // A keyed send claims once — the counter is live, or the keyless assertion below is noise.
      await attachPhotos(depsFor(s), userId, mealId, [jpeg(9)], undefined, undefined, crypto.randomUUID());
      expect(claims).toBe(1);

      // A keyless one must never reach the turns table: shipped iPhones send none, and a claim
      // here would be a row nobody can ever replay, one per attach.
      expect(await attachPhotos(depsFor(s), userId, mealId, [jpeg(9)]))
        .toEqual({ kind: "attached", mealId, photos: 3 });
      expect(claims).toBe(1);
    });
  });
}

attachReplayContract("memory", async () => memoryStore());
if (PG_URL) {
  attachReplayContract("postgres", () => postgresStore(PG_URL, { maxConnections: TEST_POOL }));
} else {
  describe("attach replay — postgres", () => {
    it.skip("SKIPPED: set TEST_DATABASE_URL to run against real Postgres", () => {});
  });
}

// The keyless half of the lead's contract: a send with no clientId behaves EXACTLY as before this
// route ever heard of once() — and once() arms a clock (calls budgets plus a margin) that abandons
// the turn's store calls when it fires. A slow write under a key is cut off at the bound; the same
// write with no key must run to its own end, because that is what shipped iPhones do today.
// Memory only: the bound is wall-clock, and one eleven-second proof is already the price of it.
import { it as standaloneIt } from "bun:test";

standaloneIt("a keyless attach is not touched by the turn's bound, a keyed one is", async () => {
  const base = await memoryStore();
  try {
    // appendPhotos that answers eleven seconds in — past the ten-second margin every turn gets here.
    const stall = new Proxy(base, {
      get(target, prop) {
        const fn = Reflect.get(target, prop);
        if (prop !== "appendPhotos" || typeof fn !== "function") return fn;
        return async (...args: unknown[]) => {
          await new Promise((r) => setTimeout(r, 11_000));
          return (fn as (...a: unknown[]) => Promise<unknown>).apply(target, args);
        };
      },
    });
    const deps = (s: Store): EngineDeps => ({
      store: s, config: CONFIG, llm: demoPorts(), push: fakePush(), mail: logMail(),
    });
    const onboardOne = async (s: Store): Promise<string> => {
      const { userId } = await s.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
      const out = await patchProfile(deps(s), userId, {
        goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
        target_weight_kg: 65, activity: "some", pace: "steady", country: "de",
        restrictions: [], complete_onboarding: true,
      });
      if (!out || !out.ok) throw new Error("onboarding failed");
      await s.putEntitlement(userId, {
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(), productId: "yearly", eventAt: new Date().toISOString(),
      });
      return userId;
    };
    const userA = await onboardOne(stall);
    const mealA = await logPhotoMeal(deps(stall), userA, { images: [async () => jpeg(8)] });
    if (mealA.kind !== "logged") throw new Error("expected logged");
    const userB = await onboardOne(stall);
    const mealB = await logPhotoMeal(deps(stall), userB, { images: [async () => jpeg(8)] });
    if (mealB.kind !== "logged") throw new Error("expected logged");

    // Both halves at once — the stall is wall-clock and the two turns share nothing, so the
    // eleven seconds are paid once rather than twice.
    const [keyed, keyless] = await Promise.allSettled([
      attachPhotos(deps(stall), userA, mealA.mealId, [jpeg(9)], undefined, undefined, crypto.randomUUID()),
      attachPhotos(deps(stall), userB, mealB.mealId, [jpeg(9)]),
    ]);

    // Keyed: the bound fires mid-write and the request settles the overrun.
    if (keyed.status !== "rejected") throw new Error(`keyed attach was not cut by the bound: ${JSON.stringify(keyed)}`);
    expect(String(keyed.reason)).toMatch(/outran|unknown/i);

    // Keyless: the same stalled write runs to its own end, as it always has — no clock owns it.
    expect(keyless).toEqual({ status: "fulfilled", value: { kind: "attached", mealId: mealB.mealId, photos: 2 } });
  } finally {
    await base.close();
  }
}, 30_000);
