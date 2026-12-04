// The durable job queue (#414) through the `Store` port, against BOTH stores: the memory one the
// engine tests run on, and Postgres, where pg-boss holds the job. Postgres is SKIPPED, loudly, when
// `TEST_DATABASE_URL` is unset; `./dev test` sets it.
//
// claimJob, releaseJobs and expireJobs are global by definition, so every job here is of a kind
// this run owns (`RUN`) and the registry names only that kind: another run's leftovers in the same
// database are never claimed.

import { afterAll, describe, expect, it } from "bun:test";
import { SQL } from "bun";
import { memoryStore } from "./store.memory.ts";
import { postgresStore } from "./store.pg.ts";
import type { NewJob, Store } from "./store.ts";
import type { MealRecord } from "@eait/shared";

const PG_URL = process.env.TEST_DATABASE_URL;
const RUN = crypto.randomUUID().slice(0, 8);
const KIND = `test${RUN}`;
const REGISTRY = [{ kind: KIND, version: 1 }];
const LEASE_MS = 30_000;
const UNKNOWN = { kind: "unknown" };

const device = () => crypto.randomUUID() + crypto.randomUUID();
const mealRecord = (userId: string): MealRecord => ({
  id: crypto.randomUUID(), user_id: userId, ts: new Date().toISOString(), date: "2026-08-01",
  isFood: true, items: [{ name: "Rice", grams: 200, name_en: "rice" }], kcal: 260, protein_g: 5,
  carbs_g: 56, fat_g: 1, satfat_g: 0.2, fiber_g: 1, sugar_g: 0.1, sodium_mg: 5,
  verdicts: { weight: "good" }, confidence: "high", notes: "", corrected: false, model: "test", healthScore: null,
});
const job = (over: Partial<NewJob> = {}): NewJob => ({
  clientId: crypto.randomUUID(), kind: KIND, requestVersion: 1, request: { n: 1 }, step: 2,
  photos: [{ mime: "image/jpeg", bytes: new Uint8Array([0xff, 0xd8, 0xff, 1]) }], ...over,
});

/** Claims until this run's queue is empty, so one test's job never leaks into the next one's claim. */
async function drain(s: Store, owner: string): Promise<void> {
  while (await s.claimJob(owner, REGISTRY, LEASE_MS)) { /* claimed */ }
  await s.expireJobs(Date.now() + 60_000, UNKNOWN);
}

function jobs(name: string, make: () => Promise<Store>) {
  describe(`job queue — ${name}`, () => {
    let store: Store | null = null;
    const open = async () => (store ??= await make());
    afterAll(async () => { await store?.close(); });

    const fresh = async () => {
      const s = await open();
      await drain(s, `drain-${RUN}`);
      const { userId } = await s.upsertDeviceUser(device(), "en");
      return { s, userId };
    };

    it("enqueues once per turn and shows the job queued with its photos", async () => {
      const { s, userId } = await fresh();
      const j = job();
      expect(await s.enqueueJob(userId, j)).toBe(true);
      expect(await s.enqueueJob(userId, j)).toBe(false);
      const got = await s.getJob(userId, j.clientId);
      expect(got).toMatchObject({ userId, clientId: j.clientId, kind: KIND, requestVersion: 1, request: { n: 1 },
        state: "queued", attempts: 0, step: 2, items: [], mealId: null, outcome: null });
      expect((await s.jobPhotos(userId, j.clientId)).map((p) => [...p.bytes])).toEqual([[0xff, 0xd8, 0xff, 1]]);
    });

    it("lands a meal with its adopted photos as photo-state version 1 (#4091)", async () => {
      const { s, userId } = await fresh();
      const j = job();
      await s.enqueueJob(userId, j);
      expect((await s.claimJob("land-owner", REGISTRY, LEASE_MS))?.clientId).toBe(j.clientId);
      const m = mealRecord(userId);
      expect(await s.landJobMeal(userId, j.clientId, "land-owner", m)).toBe(true);
      expect(await s.getMeal(userId, m.id)).toMatchObject({ photos: 1, photos_version: 1 });
      expect(await s.getPhotos(userId, m.id)).toHaveLength(1);
      expect(await s.jobPhotos(userId, j.clientId)).toEqual([]);
      expect(await s.landJobMeal(userId, j.clientId, "land-owner", m)).toBe(false);
      expect((await s.getMeal(userId, m.id))?.photos_version).toBe(1);
    });

    it("lands a photoless job without inventing a photo-state write (#4091)", async () => {
      const { s, userId } = await fresh();
      const j = job({ photos: [] });
      await s.enqueueJob(userId, j);
      expect((await s.claimJob("land-owner", REGISTRY, LEASE_MS))?.clientId).toBe(j.clientId);
      const m = mealRecord(userId);
      expect(await s.landJobMeal(userId, j.clientId, "land-owner", m)).toBe(true);
      expect(await s.getMeal(userId, m.id)).toMatchObject({ photos: 0, photos_version: 0 });
    });

    it("a charge made under a running job and a merge of that account never deadlock", async () => {
      // `chargeAnalysis` locks the job row and then the account; `mergeUsers` must take them in the
      // same order. Ten rounds, because a lock cycle is a race and one round may pass by luck.
      const s = await open();
      for (let i = 0; i < 10; i++) {
        await drain(s, `drain-${RUN}`);
        const anon = (await s.upsertDeviceUser(device(), "en")).userId;
        const real = (await s.upsertDeviceUser(device(), "en")).userId;
        const j = job();
        await s.enqueueJob(anon, j);
        const claimed = await s.claimJob(`owner-${RUN}`, REGISTRY, LEASE_MS);
        expect(claimed?.clientId).toBe(j.clientId);
        const results = await Promise.allSettled([
          s.chargeAnalysis(anon, "2026-11-09", "photo", { job: { clientId: j.clientId, owner: `owner-${RUN}` } }),
          s.mergeUsers(anon, real),
        ]);
        expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
        await drain(s, `drain-${RUN}`);
      }
    });

    it("a job enqueued, claimed and charged while the account is merged never deadlocks", async () => {
      // The job does not exist when the merge starts, so no statement-order trick covers it: only
      // the per-account lock both sides take first does.
      const s = await open();
      for (let i = 0; i < 10; i++) {
        await drain(s, `drain-${RUN}`);
        const anon = (await s.upsertDeviceUser(device(), "en")).userId;
        const real = (await s.upsertDeviceUser(device(), "en")).userId;
        const j = job();
        const owner = `late-${RUN}-${i}`;
        const results = await Promise.allSettled([
          (async () => {
            await s.enqueueJob(anon, j);
            const c = await s.claimJob(owner, REGISTRY, LEASE_MS);
            if (c) await s.chargeAnalysis(anon, "2026-11-09", "photo", { job: { clientId: c.clientId, owner } });
          })(),
          s.mergeUsers(anon, real),
        ]);
        for (const r of results) {
          if (r.status === "rejected") expect(String(r.reason)).not.toMatch(/deadlock|40P01/);
        }
        await drain(s, `drain-${RUN}`);
      }
    });

    it("never shows one user's job to another", async () => {
      const { s, userId } = await fresh();
      const other = (await s.upsertDeviceUser(device(), "en")).userId;
      const j = job();
      await s.enqueueJob(userId, j);
      expect(await s.getJob(other, j.clientId)).toBeNull();
      expect((await s.listJobs(other, { state: "all", since: null, cursor: null, limit: 10 })).jobs).toEqual([]);
      expect(await s.removeJob(other, j.clientId)).toBe(false);
    });

    it("claims a job once, as running under the claimer", async () => {
      const { s, userId } = await fresh();
      const j = job();
      await s.enqueueJob(userId, j);
      const claimed = await s.claimJob("a", REGISTRY, LEASE_MS);
      expect(claimed).toMatchObject({ clientId: j.clientId, state: "running", attempts: 1, leaseOwner: "a" });
      expect(claimed!.leaseUntil).toBeGreaterThan(Date.now());
      expect(await s.claimJob("b", REGISTRY, LEASE_MS)).toBeNull();
    });

    it("claims only the request versions this build registers", async () => {
      const { s, userId } = await fresh();
      const j = job({ requestVersion: 2 });
      await s.enqueueJob(userId, j);
      expect(await s.claimJob("a", REGISTRY, LEASE_MS)).toBeNull();
      expect(await s.claimJob("a", [{ kind: KIND, version: 2 }], LEASE_MS)).toMatchObject({ clientId: j.clientId, requestVersion: 2 });
    });

    it("fences every write to the claimer that still holds the job", async () => {
      const { s, userId } = await fresh();
      const j = job();
      await s.enqueueJob(userId, j);
      await s.claimJob("a", REGISTRY, LEASE_MS);
      expect(await s.jobProgress(userId, j.clientId, "b", 3, [{ name: "x" }])).toBe(false);
      expect(await s.chargeAnalysis(userId, "2026-10-10", "photo", { job: { clientId: j.clientId, owner: "b" } })).toBe("lost");
      expect(await s.settleJob(userId, j.clientId, "b", { kind: "done" })).toBe(false);
      expect(await s.jobProgress(userId, j.clientId, "a", 3, [{ name: "x" }])).toBe(true);
      const charged = await s.chargeAnalysis(userId, "2026-10-10", "photo", { job: { clientId: j.clientId, owner: "a" } });
      expect(charged).toMatchObject({ fresh: true });
      expect(await s.getJob(userId, j.clientId)).toMatchObject({
        step: 3, items: [{ name: "x" }], analysisId: (charged as { analysisId: string }).analysisId, state: "running",
      });
    });

    it("charges once per job: a retried attempt is handed the dead one's charge, not a second row (#2679)", async () => {
      const { s, userId } = await fresh();
      const j = job();
      await s.enqueueJob(userId, j);
      await s.claimJob("w1", REGISTRY, LEASE_MS);
      const first = await s.chargeAnalysis(userId, "2026-10-10", "photo", { job: { clientId: j.clientId, owner: "w1" } });
      expect(first).toMatchObject({ fresh: true });
      const analysisId = (first as { analysisId: string }).analysisId;
      // The worker dies mid-run; another claims the retry. The charge it stamped comes back,
      // not a second analyses row.
      await s.releaseJobs("w1");
      await s.claimJob("w2", REGISTRY, LEASE_MS);
      const again = await s.chargeAnalysis(userId, "2026-10-10", "photo", { job: { clientId: j.clientId, owner: "w2" } });
      expect(again).toEqual({ analysisId, fresh: false });
      expect(await s.countUserPhotos(userId, "2026-10-10")).toBe(1);
      // A charge whose row was given back (undoAnalysis) is taken fresh and stamped again.
      await s.undoAnalysis(userId, analysisId);
      const recharged = await s.chargeAnalysis(userId, "2026-10-10", "photo", { job: { clientId: j.clientId, owner: "w2" } });
      expect(recharged).toMatchObject({ fresh: true });
      expect((recharged as { analysisId: string }).analysisId).not.toBe(analysisId);
      expect((await s.getJob(userId, j.clientId))!.analysisId).toBe((recharged as { analysisId: string }).analysisId);
      expect(await s.countUserPhotos(userId, "2026-10-10")).toBe(1);
    });

    it("enforces the cap inside the write: two racing charges cannot both pass (#2679)", async () => {
      const { s, userId } = await fresh();
      const [a, b] = await Promise.all([
        s.chargeAnalysis(userId, "2026-10-10", "photo", { limit: { over: "day", max: 1 } }),
        s.chargeAnalysis(userId, "2026-10-10", "photo", { limit: { over: "day", max: 1 } }),
      ]);
      expect([a, b].filter((r) => typeof r === "object")).toHaveLength(1);
      expect([a, b]).toContain("cap");
      expect(await s.countUserPhotos(userId, "2026-10-10")).toBe(1);
      // A capped refusal wrote nothing, so the next charge is free to try.
      expect(await s.chargeAnalysis(userId, "2026-10-10", "photo", { limit: { over: "day", max: 2 } }))
        .toMatchObject({ fresh: true });
      // And the lifetime limit reads the grant off the account's own row.
      expect(await s.chargeAnalysis(userId, "2026-10-10", "text", { limit: { over: "lifetime", floor: 0 } })).toBe("cap");
      // Two rows so far. A floor (T1's own-meal arm, ieat-app#3165) lifts a missing grant, never adds to one.
      expect(await s.chargeAnalysis(userId, "2026-10-10", "text", { limit: { over: "lifetime", floor: 3 } }))
        .toMatchObject({ fresh: true });
      expect(await s.chargeAnalysis(userId, "2026-10-10", "text", { limit: { over: "lifetime", floor: 3 } })).toBe("cap");
      await s.setFreeAnalyses(userId, 5);
      expect(await s.chargeAnalysis(userId, "2026-10-10", "text", { limit: { over: "lifetime", floor: 3 } }))
        .toMatchObject({ fresh: true });
    });

    it("engine caps with config.freeAnalyses = 3: 3rd allowed, 4th refused, freeAnalysesLeft tracks remainder (#3942)", async () => {
      const { s, userId } = await fresh();
      const { configDefaults } = await import("./config.ts");
      const { demoPorts } = await import("./llm/demo.ts");
      const { fakePush } = await import("./push/fake.ts");
      const { logMail } = await import("./mail/log.ts");
      const { logPhotoMeal, patchProfile, profileView } = await import("./engine/index.ts");
      const deps = { store: s, llm: demoPorts(), push: fakePush(), mail: logMail(), config: { ...configDefaults(), freeAnalyses: 3 } };
      await patchProfile(deps, userId, {
        goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
        target_weight_kg: 65, activity: "some", pace: "steady", country: "de",
        restrictions: [], complete_onboarding: true,
      });
      const photo = () => ({ images: [async () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10])] });
      expect((await profileView(deps, userId))!.limits).toMatchObject({ subscriptionRequired: false, freeAnalysesLeft: 3 });
      for (const expectedLeft of [2, 1, 0]) {
        const res = await logPhotoMeal(deps, userId, photo());
        expect(res.kind).toBe("logged");
        expect((await profileView(deps, userId))!.limits).toMatchObject({
          freeAnalysesLeft: expectedLeft,
          subscriptionRequired: expectedLeft === 0,
        });
      }
      expect(await logPhotoMeal(deps, userId, photo())).toEqual({ kind: "subscription-required" });
      expect(await s.countUserAnalyses(userId)).toBe(3);
    });

    it("settles once: the turn keeps the outcome and the unadopted photos go", async () => {
      const { s, userId } = await fresh();
      const j = job();
      await s.enqueueJob(userId, j);
      await s.claimJob("a", REGISTRY, LEASE_MS);
      expect(await s.settleJob(userId, j.clientId, "a", { kind: "done" })).toBe(true);
      expect(await s.settleJob(userId, j.clientId, "a", { kind: "again" })).toBe(false);
      expect(await s.getJob(userId, j.clientId)).toMatchObject({ state: "settled", outcome: { kind: "done" } });
      expect(await s.getTurn(userId, j.clientId)).toMatchObject({ outcome: { kind: "done" } });
      expect(await s.jobPhotos(userId, j.clientId)).toEqual([]);
      expect(await s.removeJob(userId, j.clientId)).toBe(false);
    });

    it("claims one grouped job at a time per group: a second one waits for the first to settle", async () => {
      const { s, userId } = await fresh();
      const GROUPED = [{ kind: KIND, version: 1, grouped: true }];
      const a1 = job({ group: `${userId}:m1` }), a2 = job({ group: `${userId}:m1` });
      const b = job({ group: `${userId}:m2` }), free = job();
      for (const j of [a1, a2, b, free]) expect(await s.enqueueJob(userId, j)).toBe(true);
      const claimed: string[] = [];
      for (;;) {
        const j = await s.claimJob("w", GROUPED, LEASE_MS);
        if (!j) break;
        claimed.push(j.clientId);
      }
      expect(claimed).toEqual(expect.arrayContaining([a1.clientId, b.clientId, free.clientId]));
      expect(claimed).not.toContain(a2.clientId);
      expect(await s.settleJob(userId, a1.clientId, "w", { kind: "done" })).toBe(true);
      expect(await s.claimJob("w", GROUPED, LEASE_MS)).toMatchObject({ clientId: a2.clientId });
    });

    it("hands a released job to the next claimer as a second attempt, and fences the first one out", async () => {
      const { s, userId } = await fresh();
      const j = job();
      const [a, b] = [`a-${crypto.randomUUID()}`, `b-${crypto.randomUUID()}`];
      await s.enqueueJob(userId, j);
      await s.claimJob(a, REGISTRY, LEASE_MS);
      expect(await s.heartbeatJobs(a, LEASE_MS)).toBe(1);
      expect(await s.releaseJobs(a)).toBe(1);
      expect(await s.getJob(userId, j.clientId)).toMatchObject({ state: "queued", leaseOwner: null });
      expect(await s.heartbeatJobs(a, LEASE_MS)).toBe(0);
      expect(await s.claimJob(b, REGISTRY, LEASE_MS)).toMatchObject({ clientId: j.clientId, attempts: 2, leaseOwner: b });
      expect(await s.jobProgress(userId, j.clientId, a, 3, [])).toBe(false);
      expect(await s.settleJob(userId, j.clientId, b, { kind: "done" })).toBe(true);
    });

    it("expires a job nobody ran: settled with the outcome given, its photos gone", async () => {
      const { s, userId } = await fresh();
      const j = job();
      await s.enqueueJob(userId, j);
      expect(await s.expireJobs(Date.now() - 60_000, UNKNOWN)).toEqual([]);
      const gone = await s.expireJobs(Date.now() + 60_000, UNKNOWN);
      expect(gone).toContainEqual({ userId, clientId: j.clientId });
      expect(await s.getJob(userId, j.clientId)).toMatchObject({ state: "settled", outcome: UNKNOWN });
      expect(await s.jobPhotos(userId, j.clientId)).toEqual([]);
      expect(await s.claimJob("a", REGISTRY, LEASE_MS)).toBeNull();
    });

    it("lists the caller's jobs by state, newest change first", async () => {
      const { s, userId } = await fresh();
      const a = job(), b = job();
      await s.enqueueJob(userId, a);
      await s.enqueueJob(userId, b);
      await s.claimJob("w", REGISTRY, LEASE_MS);
      const claimed = (await s.listJobs(userId, { state: "active", since: null, cursor: null, limit: 10 })).jobs.find((x) => x.state === "running")!;
      await s.settleJob(userId, claimed.clientId, "w", { kind: "done" });
      const active = await s.listJobs(userId, { state: "active", since: null, cursor: null, limit: 10 });
      const settled = await s.listJobs(userId, { state: "settled", since: null, cursor: null, limit: 10 });
      expect(active.jobs.map((x) => x.clientId)).toEqual([claimed.clientId === a.clientId ? b.clientId : a.clientId]);
      expect(settled.jobs.map((x) => x.clientId)).toEqual([claimed.clientId]);
      const all = await s.listJobs(userId, { state: "all", since: null, cursor: null, limit: 1 });
      expect(all.jobs).toHaveLength(1);
      expect(all.cursor).not.toBeNull();
      const next = await s.listJobs(userId, { state: "all", since: null, cursor: all.cursor, limit: 1 });
      expect(next.jobs.map((x) => x.clientId)).not.toContain(all.jobs[0]!.clientId);
    });

    it("binds a resolved meal under the lease, and only under it (#1347)", async () => {
      const { s, userId } = await fresh();
      const j = job();
      const [a, b] = [`a-${crypto.randomUUID()}`, `b-${crypto.randomUUID()}`];
      const mealId = crypto.randomUUID();
      await s.enqueueJob(userId, j);
      expect(await s.bindJobMeal(userId, j.clientId, a, mealId)).toBe(false);
      await s.claimJob(a, REGISTRY, LEASE_MS);
      expect(await s.bindJobMeal(userId, j.clientId, b, mealId)).toBe(false);
      expect(await s.bindJobMeal(userId, j.clientId, a, mealId)).toBe(true);
      expect((await s.getJob(userId, j.clientId))!.mealId).toBe(mealId);
      expect(await s.settleJob(userId, j.clientId, a, { kind: "done" })).toBe(true);
    });

    it("pushes once, and never for a removed or followed job", async () => {
      const { s, userId } = await fresh();
      const pushed = job(), removed = job(), followed = job();
      for (const j of [pushed, removed, followed]) await s.enqueueJob(userId, j);
      expect(await s.removeJob(userId, removed.clientId)).toBe(true);
      expect((await s.getJob(userId, removed.clientId))!.removedAt).not.toBeNull();
      await s.followJob(userId, followed.clientId, Date.now() + 60_000);
      expect(await s.claimPush(userId, pushed.clientId)).toBe(true);
      expect(await s.claimPush(userId, pushed.clientId)).toBe(false);
      expect(await s.claimPush(userId, removed.clientId)).toBe(false);
      expect(await s.claimPush(userId, followed.clientId)).toBe(false);
    });
  });
}

jobs("memory", async () => memoryStore());

if (PG_URL) {
  jobs("postgres", () => postgresStore(PG_URL, { maxConnections: 2 }));

  // What only Postgres has: pg-boss's own states, and a row no foreign key reaches.
  describe("job queue — pg-boss", () => {
    let store: Store | null = null;
    const raw = new SQL(PG_URL, { max: 1 });
    const open = async () => (store ??= await postgresStore(PG_URL, { maxConnections: 2 }));
    afterAll(async () => { await store?.close(); await raw.end(); });

    it("keeps the job in pgboss.job, on the queue of its kind and version", async () => {
      const s = await open();
      await drain(s, `drain-${RUN}`);
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const j = job();
      await s.enqueueJob(userId, j);
      const rows = await raw`select name, state from pgboss.job where data->>'userId' = ${userId} and data->>'clientId' = ${j.clientId}`;
      expect(rows).toEqual([{ name: `${KIND}-v1`, state: "created" }]);
    });

    it("settles UNKNOWN a job pg-boss failed after its last attempt", async () => {
      const s = await open();
      await drain(s, `drain-${RUN}`);
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const j = job();
      await s.enqueueJob(userId, j);
      await s.claimJob("a", REGISTRY, LEASE_MS);
      // What pg-boss's monitor does once a job's heartbeat lapsed on its last attempt.
      await raw`update pgboss.job set state = 'failed', completed_on = now() where data->>'userId' = ${userId}`;
      expect(await s.expireJobs(Date.now() - 60_000, UNKNOWN)).toContainEqual({ userId, clientId: j.clientId });
      expect(await s.getJob(userId, j.clientId)).toMatchObject({ state: "settled", outcome: UNKNOWN });
      expect(await s.expireJobs(Date.now() - 60_000, UNKNOWN)).not.toContainEqual({ userId, clientId: j.clientId });
    });

    it("deletes a user's jobs with the user", async () => {
      const s = await open();
      await drain(s, `drain-${RUN}`);
      const { userId } = await s.upsertDeviceUser(device(), "en");
      await s.enqueueJob(userId, job());
      await s.deleteUser(userId);
      expect((await raw`select id from pgboss.job where data->>'userId' = ${userId}`).length).toBe(0);
    });
  });
} else {
  describe("job queue — postgres", () => {
    it.skip("SKIPPED: run `./dev test` to run against real Postgres", () => {});
  });
}
