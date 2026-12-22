// Workout ingestion through the engine, against BOTH store implementations. The rules being pinned
// here are engine rules, but two of the failures they close only exist when Postgres is the store.
import { afterAll, describe, expect, it } from "bun:test";
import { dateMinus, emptyHealthDay, localDate, zonedMidnight, type HealthDay } from "@eait/shared";
import { configDefaults, type Config } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { logMail } from "../mail/log.ts";
import { fakePush } from "../push/fake.ts";
import { memoryStore } from "../store.memory.ts";
import { postgresStore } from "../store.pg.ts";
import type { Store } from "../store.ts";
import { recordHealthDays } from "./health.ts";
import { patchProfile, type EngineDeps } from "./index.ts";

const PG_URL = process.env.TEST_DATABASE_URL;
const TEST_POOL = 2;
const CONFIG: Config = {
  ...configDefaults(),
  port: 0, databaseUrl: "memory://test",
  llmProvider: "demo", llmModel: "demo", llmApiKey: "unused",
  appleAudiences: ["com.eait.fit.ios"], googleAudiences: ["test.apps.googleusercontent.com"],
};
const ZONE = CONFIG.timezone;
const TODAY = localDate(ZONE);
const ago = (n: number) => dateMinus(TODAY, n);
const at = (date: string, minutes: number, ms = 0) =>
  new Date(zonedMidnight(ZONE, date).getTime() + minutes * 60_000 + ms).toISOString();
const hk = (date: string, startMin = 17 * 60, lengthMin = 32, over: Record<string, unknown> = {}) => ({
  id: crypto.randomUUID(), kind: 37,
  start: at(date, startMin), end: at(date, startMin + lengthMin),
  kcal: 231, activeEnergy: true, ...over,
});
const day = (date: string, over: Partial<HealthDay> = {}) => ({ ...emptyHealthDay(date), ...over });

function workoutIngestContract(name: string, make: () => Promise<Store>) {
  describe(`workout ingest — ${name}`, () => {
    let store: Store | null = null;
    const open = async () => (store ??= await make());
    afterAll(async () => { await store?.close(); });

    const depsFor = (s: Store): EngineDeps => ({
      store: s, config: CONFIG, llm: demoPorts(), push: fakePush(), mail: logMail(),
    });
    const onboard = async (s: Store): Promise<string> => {
      const deps = depsFor(s);
      const { userId } = await s.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
      await s.addIdentity(userId, "google", `g-workouts-${crypto.randomUUID()}`);
      const out = await patchProfile(deps, userId, {
        goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
        target_weight_kg: 65, activity: "some", pace: "steady", country: "de",
        restrictions: [], complete_onboarding: true,
      });
      if (!out || !out.ok) throw new Error(`onboarding failed: ${JSON.stringify(out)}`);
      return userId;
    };
    const send = async (s: Store, userId: string, days: HealthDay[], workouts: { date: string; items: unknown[] }[]) =>
      recordHealthDays(depsFor(s), userId, days, undefined, workouts as never);
    const list = (s: Store, userId: string, date: string) => s.healthWorkoutsForDate(userId, date);
    const count = async (s: Store, userId: string, date: string) =>
      (await s.healthDaysSince(userId, date)).find((d) => d.date === date)?.workouts ?? null;

    it("an explicit empty list empties the day", async () => {
      const s = await open();
      const userId = await onboard(s);
      const date = ago(1);
      await send(s, userId, [], [{ date, items: [hk(date)] }]);
      await send(s, userId, [], [{ date, items: [] }]);
      expect(await list(s, userId, date)).toEqual([]);
      expect(await count(s, userId, date)).toBe(0);
    });

    it("a day whose items are all invalid is left as it is", async () => {
      const s = await open();
      const userId = await onboard(s);
      const date = ago(1);
      const original = hk(date);
      const wrongDay = {
        ...hk(date, 20 * 60, 30),
        start: at(dateMinus(date, 1), 20 * 60), end: at(dateMinus(date, 1), 20 * 60 + 30),
      };
      await send(s, userId, [], [{ date, items: [original] }]);
      await send(s, userId, [], [{ date, items: [wrongDay] }]);
      expect((await list(s, userId, date)).map((w) => w.id)).toEqual([original.id]);
      expect(await count(s, userId, date)).toBe(1);
    });

    it("a partly invalid day replaces it with the valid items", async () => {
      const s = await open();
      const userId = await onboard(s);
      const date = ago(1);
      const original = hk(date);
      const replacement = hk(date, 20 * 60, 30);
      const wrongDay = {
        ...hk(date, 22 * 60, 30),
        start: at(dateMinus(date, 1), 22 * 60), end: at(dateMinus(date, 1), 22 * 60 + 30),
      };
      await send(s, userId, [], [{ date, items: [original] }]);
      await send(s, userId, [], [{ date, items: [replacement, wrongDay] }]);
      expect((await list(s, userId, date)).map((w) => w.id)).toEqual([replacement.id]);
      expect(await count(s, userId, date)).toBe(1);
    });

    it("a kind outside the integer range drops only that workout, never the sync", async () => {
      const s = await open();
      const userId = await onboard(s);
      const date = ago(1);
      const valid = hk(date, 8 * 60, 30, { kind: 2_147_483_647 });
      const high = hk(date, 10 * 60, 30, { kind: 2_147_483_648 });
      const negative = hk(date, 12 * 60, 30, { kind: -1 });
      await send(s, userId, [day(date, { steps: 321 })], [{ date, items: [valid, high, negative] }]);
      expect((await list(s, userId, date)).map((w) => w.id)).toEqual([valid.id]);
      expect((await list(s, userId, date))[0]!.kind).toBe(2_147_483_647);
      expect(await count(s, userId, date)).toBe(1);
      expect((await s.healthDaysSince(userId, date)).find((d) => d.date === date)?.steps).toBe(321);
    });

    it("ids are lower-cased before they are compared and stored; the last equal id wins", async () => {
      const s = await open();
      const userId = await onboard(s);
      const date = ago(1);
      const lower = "abcdefab-1234-4abc-8def-abcdefabcdef";
      const upper = lower.toUpperCase();
      const first = hk(date, 8 * 60, 30, { id: lower, kind: 37 });
      const last = hk(date, 10 * 60, 30, { id: upper, kind: 46 });
      await send(s, userId, [], [{ date, items: [first, last] }]);
      const rows = await list(s, userId, date);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ id: lower, kind: 46 });
    });

    it("start and end keep their milliseconds in both stores", async () => {
      const s = await open();
      const userId = await onboard(s);
      const date = ago(1);
      const one = hk(date, 8 * 60, 30, {
        start: at(date, 8 * 60, 123), end: at(date, 8 * 60 + 30, 456),
      });
      await send(s, userId, [], [{ date, items: [one] }]);
      const rows = await list(s, userId, date);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ start: one.start, end: one.end });
    });
  });
}

workoutIngestContract("memory", async () => memoryStore());
if (PG_URL) {
  workoutIngestContract("postgres", () => postgresStore(PG_URL, { maxConnections: TEST_POOL }));
} else {
  describe("workout ingest — postgres", () => {
    it.skip("SKIPPED: set TEST_DATABASE_URL to run against real Postgres", () => {});
  });
}
