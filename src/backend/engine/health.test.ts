import { beforeEach, describe, expect, it } from "bun:test";
import {
  HEALTH_RETENTION_DAYS, HEALTH_SYNC_LOOKBACK_DAYS, aggregateDays, dateMinus, emptyHealthDay,
  healthDayBatches, healthDaysFrom, healthSyncLanded, localDate, windowStart, zonedMidnight,
  type HealthDay, type HealthSample,
} from "@eait/shared";
import { configDefaults, type Config } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { memoryStore } from "../store.memory.ts";
import type { Store } from "../store.ts";
import { fakePush } from "../push/fake.ts";
import { logMail } from "../mail/log.ts";
import { healthTrend, pruneAgedHealthDays, recordHealthDays } from "./health.ts";
import { patchProfile, type EngineDeps } from "./index.ts";

const CONFIG: Config = {
  ...configDefaults(),
  port: 0, databaseUrl: "memory://test",
  llmProvider: "demo", llmModel: "demo", llmApiKey: "unused",
  appleAudiences: ["com.eait.fit.ios"], googleAudiences: ["test.apps.googleusercontent.com"],
};

let store: Store;
let deps: EngineDeps;

beforeEach(() => {
  store = memoryStore();
  deps = { store, config: CONFIG, llm: demoPorts(), push: fakePush(), mail: logMail() };
});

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
  if (!out || !out.ok) throw new Error(`onboarding failed: ${JSON.stringify(out)}`);
  return userId;
}

function day(date: string, over: Partial<HealthDay> = {}): HealthDay {
  return { ...emptyHealthDay(date), ...over };
}

// Dates are RELATIVE TO TODAY, not pinned to a month in 2026.
//
// Both matter. `healthTrend` computes its window from the current date, so a fixed date falls out
// of it the moment enough time passes. And the weight guard compares against a stamp written when
// the test onboarded its user — which is now — so a fixed measurement instant is permanently older
// than the profile it is meant to update. Two tests were written that way and failed for exactly
// those reasons; a test that only passes in March is not a test.
const ZONE = CONFIG.timezone;
const TODAY = localDate(ZONE);
const ago = (n: number) => dateMinus(TODAY, n);

/**
 * A measurement taken NOW, ordered strictly after whatever the server stamped a moment ago.
 *
 * These tests used to pass an instant a minute in the FUTURE to win that comparison, which the
 * server now refuses — a client cannot have measured something later than now, and honouring such a
 * stamp locked every honest reading after it out of the profile. So the ordering has to come from
 * real elapsed time instead, and two milliseconds is enough: `weight_measured_at` is stamped to the
 * millisecond and the comparison is strictly-greater.
 */
async function measuredNow(): Promise<string> {
  await Bun.sleep(2);
  return new Date().toISOString();
}

describe("recordHealthDays", () => {
  it("stores what it is given and reports the count", async () => {
    const userId = await onboard();
    const out = await recordHealthDays(deps, userId, [
      day(ago(1), { steps: 8000, asleep_minutes: 430 }),
      day(ago(0), { steps: 6000 }),
    ]);
    expect(out!.accepted).toBe(2);

    const stored = await store.healthDaysSince(userId, ago(30));
    expect(stored.map((d) => d.date)).toEqual([ago(0), ago(1)]);
    expect(stored[1]!.asleep_minutes).toBe(430);
  });

  it("re-sending a day corrects it rather than duplicating it", async () => {
    // The app re-reads a rolling window on every sync, so the same date arrives repeatedly. A
    // second row for one date would double every number the trend renders.
    const userId = await onboard();
    await recordHealthDays(deps, userId, [day(ago(1), { steps: 5000 })]);
    await recordHealthDays(deps, userId, [day(ago(1), { steps: 9000 })]);

    const stored = await store.healthDaysSince(userId, ago(30));
    expect(stored).toHaveLength(1);
    expect(stored[0]!.steps).toBe(9000);
  });

  it("drops a day that carries nothing usable, and does not count it", async () => {
    const userId = await onboard();
    const out = await recordHealthDays(deps, userId, [day(ago(1)), day("not-a-date", { steps: 1 })]);
    expect(out!.accepted).toBe(0);
    expect(await store.healthDaysSince(userId, ago(90))).toEqual([]);
  });

  it("nulls an implausible metric but keeps the rest of the day", async () => {
    const userId = await onboard();
    await recordHealthDays(deps, userId, [day(ago(1), { weight_kg: 4000, steps: 7000 })]);
    const [stored] = await store.healthDaysSince(userId, ago(30));
    expect(stored!.weight_kg).toBeNull();
    expect(stored!.steps).toBe(7000);
  });

  it("never reaches another user's rows", async () => {
    const mine = await onboard();
    const theirs = await onboard();
    await recordHealthDays(deps, mine, [day(ago(1), { steps: 1000 })]);
    expect(await store.healthDaysSince(theirs, ago(90))).toEqual([]);
  });

  it("refuses a day outside the window this product keeps", async () => {
    // Rows per user must be BOUNDED. Accounts are free and this route is not billed, so without a
    // window a client can write four hundred distinct dates per request, spanning centuries, for as
    // long as it likes. The upsert key stops a date being stored twice; it does nothing about a
    // client that never repeats one.
    const userId = await onboard();
    const out = await recordHealthDays(deps, userId, [
      day(ago(5_000), { steps: 1 }),   // long before this product existed
      day(ago(-30), { steps: 2 }),     // a month into the future
      day(ago(1), { steps: 3 }),       // fine
    ]);
    expect(out!.accepted).toBe(1);
    const stored = await store.healthDaysSince(userId, ago(9_000));
    expect(stored.map((d) => d.date)).toEqual([ago(1)]);
  });

  it("accepts today, and yesterday, and the far edge of the window", async () => {
    const userId = await onboard();
    const out = await recordHealthDays(deps, userId, [
      day(ago(0), { steps: 1 }), day(ago(1), { steps: 2 }),
      day(ago(HEALTH_RETENTION_DAYS - 1), { steps: 3 }),
      day(ago(HEALTH_RETENTION_DAYS), { steps: 4 }), // the day before it, which could never be served
    ]);
    expect(out!.accepted).toBe(3);
  });

  // THE READ WINDOW IS THE INGEST WINDOW, `windowStart(today, HEALTH_RETENTION_DAYS)`, so every day
  // accepted can be served on the day it is accepted.
  //
  // The assertion has to catch a WIDENING, and the obvious form does not: `healthTrend` asks the
  // store for rows at or after its own bound, so checking that every served row is inside that
  // bound is true by construction whatever the bound is. The out-of-window row therefore goes in
  // through the STORE, past the ingest guard, and the read is the only thing that can leave it out.
  it("serves from `windowStart`, and never the day before it", async () => {
    const userId = await onboard();
    const today = localDate(deps.config.timezone);
    const edge = windowStart(today, HEALTH_RETENTION_DAYS);
    await store.putHealthDays(userId, [
      day(edge, { steps: 3 }),
      day(dateMinus(edge, 1), { steps: 4 }),
    ]);

    const served = await healthTrend(deps, userId, HEALTH_RETENTION_DAYS);
    expect(served!.days.map((d) => d.date)).toContain(edge);
    expect(served!.days.map((d) => d.date)).not.toContain(dateMinus(edge, 1));
  });

  it("keeps five years, because the year view draws one point per stored year", async () => {
    const userId = await onboard();
    const out = await recordHealthDays(deps, userId, [
      day(ago(4 * 365), { weight_kg: 80 }),
      day(ago(HEALTH_RETENTION_DAYS), { weight_kg: 81 }), // one day past the edge
    ]);
    expect(out!.accepted).toBe(1);
    expect(HEALTH_RETENTION_DAYS).toBeGreaterThanOrEqual(5 * 365);
  });

  it("refuses an account that has not onboarded", async () => {
    const { userId } = await store.upsertDeviceUser("d".repeat(40), "en");
    expect(await recordHealthDays(deps, userId, [day(ago(1), { steps: 1 })])).toBeNull();
  });
});

describe("workouts", () => {
  const at = (date: string, minutes: number) =>
    new Date(zonedMidnight(ZONE, date).getTime() + minutes * 60_000).toISOString();
  const hk = (date: string, startMin = 17 * 60, lengthMin = 32, over: Record<string, unknown> = {}) => ({
    id: crypto.randomUUID(), kind: 37,
    start: at(date, startMin), end: at(date, startMin + lengthMin),
    kcal: 231, activeEnergy: true, ...over,
  });
  const send = (userId: string, days: HealthDay[] = [], workouts: { date: string; items: unknown[] }[] = []) =>
    recordHealthDays(deps, userId, days, undefined, workouts as never);
  const list = async (userId: string, date: string) => store.healthWorkoutsForDate(userId, date);
  const count = async (userId: string, date: string) =>
    (await store.healthDaysSince(userId, date)).find((d) => d.date === date)?.workouts ?? null;

  it("an old app's request, with no workouts field, changes no list and keeps its count", async () => {
    const userId = await onboard();
    const date = ago(1);
    const one = hk(date);
    await send(userId, [day(date, { steps: 1000 })], [{ date, items: [one] }]);
    await recordHealthDays(deps, userId, [day(date, { steps: 2000, workouts: 7 })]);
    expect((await list(userId, date)).map((w) => w.id)).toEqual([one.id]);
    expect(await count(userId, date)).toBe(1);
    expect((await store.healthDaysSince(userId, date))[0]!.steps).toBe(2000);
  });

  it("a day left out of workouts is untouched", async () => {
    const userId = await onboard();
    const [a, b] = [ago(2), ago(1)];
    const one = hk(a), two = hk(b);
    await send(userId, [], [{ date: a, items: [one] }, { date: b, items: [two] }]);
    await send(userId, [], [{ date: a, items: [] }]);
    expect(await list(userId, a)).toEqual([]);
    expect((await list(userId, b)).map((w) => w.id)).toEqual([two.id]);
  });

  it("an empty list empties that day and sets its count to 0", async () => {
    const userId = await onboard();
    const date = ago(1);
    await send(userId, [], [{ date, items: [hk(date)] }]);
    await send(userId, [], [{ date, items: [] }]);
    expect(await list(userId, date)).toEqual([]);
    expect(await count(userId, date)).toBe(0);
  });

  it("sending a day again replaces its list", async () => {
    const userId = await onboard();
    const date = ago(1);
    await send(userId, [], [{ date, items: [hk(date), hk(date, 19 * 60)] }]);
    const next = hk(date, 20 * 60);
    await send(userId, [], [{ date, items: [next] }]);
    expect((await list(userId, date)).map((w) => w.id)).toEqual([next.id]);
    expect(await count(userId, date)).toBe(1);
  });

  it("a workout whose start moved to another day moves there, and both counts follow", async () => {
    const userId = await onboard();
    const [oldDate, newDate] = [ago(2), ago(1)];
    const moved = hk(oldDate);
    await send(userId, [], [{ date: oldDate, items: [moved] }]);
    await send(userId, [], [{ date: newDate, items: [{ ...moved, start: at(newDate, 18 * 60), end: at(newDate, 18 * 60 + 32) }] }]);
    expect(await list(userId, oldDate)).toEqual([]);
    expect((await list(userId, newDate)).map((w) => w.id)).toEqual([moved.id]);
    expect(await count(userId, oldDate)).toBe(0);
    expect(await count(userId, newDate)).toBe(1);
  });

  it("the same id twice in one request is stored once, the last one", async () => {
    const userId = await onboard();
    const date = ago(1);
    const first = hk(date, 17 * 60, 32, { kind: 37 });
    const last = { ...first, start: at(date, 19 * 60), end: at(date, 19 * 60 + 32), kind: 46 };
    await send(userId, [], [{ date, items: [first, last] }]);
    const rows = await list(userId, date);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.kind).toBe(46);
  });

  it("a UUID is the same id in another case", async () => {
    const userId = await onboard();
    const date = ago(1);
    const id = "0a0b0c0d-1234-4abc-8def-0a1b2c3d4e5f";
    const first = hk(date, 17 * 60, 32, { id, kind: 37 });
    // Different, disjoint times: only the id itself can make these one row. Postgres stores a uuid
    // canonically, so treating the case as meaningful here is also a memory-store divergence.
    const last = { ...first, id: id.toUpperCase(), start: at(date, 19 * 60), end: at(date, 19 * 60 + 32), kind: 46 };
    await send(userId, [], [{ date, items: [first, last] }]);
    const rows = await list(userId, date);
    expect(rows).toHaveLength(1);
    expect(rows[0]!).toMatchObject({ id, kind: 46 });
  });

  it("an empty list for a day with no row creates no row", async () => {
    const userId = await onboard();
    const date = ago(1);
    await send(userId, [day(ago(2), { steps: 1 })], [{ date, items: [] }]);
    expect((await store.healthDaysSince(userId, ago(7))).map((d) => d.date)).toEqual([ago(2)]);
  });

  it("workouts for a day with no row create a row with only the count", async () => {
    const userId = await onboard();
    const date = ago(1);
    await send(userId, [day(ago(2), { steps: 1 })], [{ date, items: [hk(date)] }]);
    const row = (await store.healthDaysSince(userId, date)).find((d) => d.date === date)!;
    expect(row.workouts).toBe(1);
    for (const key of Object.keys(row).filter((k) => k !== "date" && k !== "workouts")) {
      expect(row[key as keyof HealthDay]).toBeNull();
    }
  });

  it("a request with workouts and no days is stored", async () => {
    const userId = await onboard();
    const date = ago(1);
    const out = await send(userId, [], [{ date, items: [hk(date)] }]);
    expect(out).not.toBeNull();
    expect(await list(userId, date)).toHaveLength(1);
    expect(await count(userId, date)).toBe(1);
  });

  it("two recordings of one workout are one, the longer, in the list and the count", async () => {
    const userId = await onboard();
    const date = ago(1);
    const long = hk(date, 17 * 60, 60);
    const short = hk(date, 17 * 60 + 10, 30);
    await send(userId, [], [{ date, items: [short, long] }]);
    const rows = await list(userId, date);
    expect(rows.map((w) => w.id)).toEqual([long.id]);
    expect(await count(userId, date)).toBe(1);
  });

  it("overlap under half of the shorter recording is two workouts, and exactly half is one", async () => {
    const userId = await onboard();
    const date = ago(1);
    const long = hk(date, 10 * 60, 60);
    const touching = hk(date, 10 * 60 + 51, 20); // 9 minutes of overlap: less than half of 20
    const half = hk(date, 12 * 60 + 50, 20);
    const halfLong = hk(date, 12 * 60, 60); // 12:50-13:00 is exactly half of the 20-minute recording
    await send(userId, [], [{ date, items: [touching, half, halfLong, long] }]);
    const rows = await list(userId, date);
    expect(rows.map((w) => w.id)).toEqual([halfLong.id, touching.id, long.id]);
    expect(rows.map((w) => w.id)).not.toContain(half.id);
    expect(await count(userId, date)).toBe(3);
  });

  it("a workout across midnight belongs to the day it starts", async () => {
    const userId = await onboard();
    const date = ago(2);
    const overnight = hk(date, 23 * 60 + 30, 60);
    await send(userId, [], [{ date, items: [overnight] }]);
    expect(await list(userId, date)).toHaveLength(1);
    expect(await list(userId, ago(1))).toEqual([]);
  });

  it("a bad id, a bad time or more than 24 hours drops the workout", async () => {
    const userId = await onboard();
    const date = ago(1);
    const good = hk(date, 8 * 60, 30);
    const badId = hk(date, 10 * 60, 30, { id: "not-a-uuid" });
    const backwards = hk(date, 12 * 60, 30, { start: at(date, 13 * 60), end: at(date, 12 * 60) });
    const malformed = hk(date, 13 * 60, 30, { start: "not-a-time" });
    const tooLong = hk(date, 14 * 60, 24 * 60 + 1);
    const wrongDay = { ...hk(date, 18 * 60, 30), start: at(ago(2), 18 * 60), end: at(ago(2), 18 * 60 + 30) };
    const futureStart = new Date(Date.now() - 30 * 60_000);
    const future = hk(date, 20 * 60, 30, {
      start: futureStart.toISOString(),
      end: new Date(Date.now() + 30 * 60_000).toISOString(),
    });
    const futureDate = localDate(ZONE, futureStart);
    const workoutDays = [{ date, items: [good, badId, backwards, malformed, tooLong, wrongDay] }];
    if (futureDate === date) workoutDays[0]!.items.push(future);
    else workoutDays.push({ date: futureDate, items: [future] });
    await send(userId, [], workoutDays);
    expect((await list(userId, date)).map((w) => w.id)).toEqual([good.id]);
    expect((await list(userId, futureDate)).map((w) => w.id)).not.toContain(future.id);
  });

  it("calories outside the limit are stored as none", async () => {
    const userId = await onboard();
    const date = ago(1);
    const high = hk(date, 17 * 60, 32, { kcal: 20_001 });
    const negative = hk(date, 19 * 60, 32, { kcal: -1 });
    await send(userId, [], [{ date, items: [high, negative] }]);
    expect((await list(userId, date)).map((w) => w.kcal)).toEqual([null, null]);
  });

  it("an unknown kind is stored as sent", async () => {
    const userId = await onboard();
    const date = ago(1);
    await send(userId, [], [{ date, items: [hk(date, 17 * 60, 32, { kind: 9876 })] }]);
    expect((await list(userId, date))[0]!.kind).toBe(9876);
  });

  it("the 51st workout of a day is dropped, the shortest first, after second recordings", async () => {
    const userId = await onboard();
    const date = ago(1);
    const shortest = hk(date, 0, 5);
    const survivor = hk(date, 10, 9);
    const items = [shortest, survivor];
    for (let i = 1; i <= 49; i++) items.push(hk(date, i * 20, 10));
    // Twelve minutes overlapping the first ten-minute one is a second recording. If the cap were
    // measured before dropping it, it would take the fiftieth place and the nine-minute workout
    // below would be gone; after second recordings are dropped there are exactly fifty longer ones.
    items.push({ ...hk(date, 21, 12) });
    await send(userId, [], [{ date, items }]);
    const rows = await list(userId, date);
    expect(rows).toHaveLength(50);
    expect(rows.map((w) => w.id)).toContain(survivor.id);
    expect(rows.map((w) => w.id)).not.toContain(shortest.id);
    expect(await count(userId, date)).toBe(50);
  });

  it("a day with many raw recordings is bounded before overlap comparison", async () => {
    const userId = await onboard();
    const date = ago(1);
    const items = [];
    // Forty-nine long workouts never reach the stop at fifty survivors while every short duplicate
    // is compared with them. This is the worst shape for a reduction that parses the same ISO
    // strings inside every comparison; distinct one-second rows, the round-1 shape, stop at fifty.
    for (let i = 0; i < 49; i++) items.push(hk(date, i * 20, 10));
    for (let i = 0; i < 40_000; i++) {
      items.push({
        ...hk(date, 16 * 60, 10),
        id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
        start: at(date, 16 * 60 + 1),
        end: at(date, 16 * 60 + 3),
      });
    }
    // Not a latency budget: reparsing four instants for every comparison takes seconds here, while
    // parsing each workout once is dominated by reading the input. A wide margin keeps a loaded shard green.
    const started = performance.now();
    await send(userId, [], [{ date, items }]);
    expect(performance.now() - started).toBeLessThan(750);
    expect(await list(userId, date)).toHaveLength(49);
  });
});

// `syncHealth` reads wide until a sync lands in full. A first sync the server shortens for any
// reason but the race is therefore never done, and every sync after it reads five years again.
describe("counting a first sync as landed", () => {
  it("lands a first sync built the way the phone builds it", async () => {
    const userId = await onboard();
    const oldest = windowStart(TODAY, HEALTH_RETENTION_DAYS);
    const from = zonedMidnight(ZONE, oldest);
    const samples: HealthSample[] = [];
    for (let d = 0; d < HEALTH_RETENTION_DAYS; d++) {
      const noon = new Date(zonedMidnight(ZONE, ago(d)).getTime() + 12 * 3_600_000).toISOString();
      samples.push({ metric: "steps", start: noon, end: noon, value: 5000 });
    }
    // Across the window's first midnight. The read passes no strict-start option, so HealthKit
    // returns it, and it dates by its START to the day before the window.
    samples.push({
      metric: "workouts", value: 1,
      start: new Date(from.getTime() - 30 * 60_000).toISOString(),
      end: new Date(from.getTime() + 15 * 60_000).toISOString(),
    });

    const days = aggregateDays(samples, ZONE);
    let accepted = 0;
    for (const batch of healthDayBatches(days)) {
      accepted += (await recordHealthDays(deps, userId, batch))!.accepted;
    }
    expect(days).toHaveLength(HEALTH_RETENTION_DAYS + 1);
    expect(accepted).toBe(HEALTH_RETENTION_DAYS);
    expect(healthSyncLanded(days, oldest, accepted)).toBe(true);
  });

  it("does not land one that lost the midnight race", async () => {
    // Read before midnight, landed after it: the server's today, and its bound, moved a day.
    const userId = await onboard();
    const phoneToday = ago(1);
    const oldest = windowStart(phoneToday, HEALTH_RETENTION_DAYS);
    const days = [day(phoneToday, { steps: 2 }), day(oldest, { steps: 1 })];
    const out = await recordHealthDays(deps, userId, days);
    expect(out!.accepted).toBe(1);
    expect(healthSyncLanded(days, oldest, out!.accepted)).toBe(false);
  });
});

describe("weight sync", () => {
  // Onboarded yesterday: the weigh-in typed at onboarding outranks an import dated the same day.
  async function onboardYesterday(): Promise<string> {
    const typed = deps.store;
    deps = { ...deps, store: { ...store, putWeight: (u, _d, kg) => store.putWeight(u, ago(1), kg) } };
    try { return await onboard(); } finally { deps = { ...deps, store: typed }; }
  }

  it("moves the profile weight, and therefore the calorie target", async () => {
    const userId = await onboardYesterday();
    const before = (await store.getProfile(userId))!.weight_kg;
    expect(before).toBe(70);

    const out = await recordHealthDays(deps, userId, [
      day(ago(0), { weight_kg: 67 }),
    ], await measuredNow());

    expect((await store.getProfile(userId))!.weight_kg).toBe(67);
    // Returned rather than left for the client to re-fetch: a new weight is a new target, and the
    // plan on screen would otherwise show the old one until something else refreshed it.
    expect(out!.profile).toBeDefined();
    expect(out!.profile!.profile.weight_kg).toBe(67);
  });

  it("takes the weight from the MOST RECENT day in the batch", async () => {
    const userId = await onboardYesterday();
    await recordHealthDays(deps, userId, [
      day(ago(2), { weight_kg: 72 }),
      day(ago(0), { weight_kg: 69 }),
      day(ago(1), { weight_kg: 71 }),
    ], await measuredNow());
    expect((await store.getProfile(userId))!.weight_kg).toBe(69);
  });

  it("does NOT overwrite a weight the user typed more recently", async () => {
    // The clobber this guard exists for: a user corrects their weight by hand, a sync fires
    // seconds later carrying this morning's scale reading, and the correction silently disappears.
    const userId = await onboard();
    await patchProfile(deps, userId, { weight_kg: 66 });
    const typedAt = (await store.getProfile(userId))!.weight_measured_at!;
    expect(typedAt).not.toBeNull();

    const earlier = new Date(Date.parse(typedAt) - 60_000).toISOString();
    await recordHealthDays(deps, userId, [day(ago(0), { weight_kg: 71 })], earlier);

    expect((await store.getProfile(userId))!.weight_kg).toBe(66);
  });

  it("does NOT overwrite a weight typed the same day, however new the import's stamp", async () => {
    // ieat-app#1233: a scale sample of 70.2kg replaced a typed 96kg the same day.
    const userId = await onboard();
    await patchProfile(deps, userId, { weight_kg: 66 });

    await recordHealthDays(deps, userId, [day(ago(0), { weight_kg: 67 })], await measuredNow());

    expect((await store.getProfile(userId))!.weight_kg).toBe(66);
  });

  it("refuses to stamp a measurement in the future, so a bad clock cannot lock the sync out", async () => {
    // `weightMeasuredAt` arrives from the CLIENT — it is read off the sample by the phone, and the
    // phone's clock is the phone's business. Stored verbatim, a stamp a year ahead beats every real
    // measurement that follows it, so Apple Health weight sync stops working from that moment on,
    // silently, with nothing on any screen to say why. A measurement cannot have been taken later
    // than now; the server holds it to that.
    const userId = await onboardYesterday();
    const wayAhead = new Date(Date.now() + 365 * 86_400_000).toISOString();
    await Bun.sleep(2);
    await recordHealthDays(deps, userId, [day(ago(0), { weight_kg: 71 })], wayAhead);

    const stamped = (await store.getProfile(userId))!.weight_measured_at!;
    expect(Date.parse(stamped)).toBeLessThanOrEqual(Date.now());

    // And the point of all that: the next honest reading still lands.
    await recordHealthDays(deps, userId, [day(ago(0), { weight_kg: 69 })], await measuredNow());
    expect((await store.getProfile(userId))!.weight_kg).toBe(69);
  });

  it("ignores a measurement stamp that is not a time at all", async () => {
    // Falls back to the day's own end rather than to `now()`: a batch replayed later must not be
    // able to beat a correction the user typed in the meantime.
    const userId = await onboardYesterday();
    await Bun.sleep(2); // so the fallback instant is strictly after the stamp onboarding wrote
    await recordHealthDays(deps, userId, [day(ago(0), { weight_kg: 68 })], "whenever");
    expect((await store.getProfile(userId))!.weight_kg).toBe(68);
  });

  it("leaves the profile alone when no day carries a weight", async () => {
    const userId = await onboard();
    const out = await recordHealthDays(deps, userId, [day(ago(1), { steps: 9000 })]);
    expect(out!.profile).toBeUndefined();
    expect((await store.getProfile(userId))!.weight_kg).toBe(70);
  });

  it("does not move the calorie target for activity, energy or sleep", async () => {
    // The activity multiplier already prices activity into TDEE. Adding active energy on top
    // double-counts it, inflates the target, and quietly erases the deficit the user asked for.
    const userId = await onboard();
    const before = (await store.getProfile(userId))!;
    await recordHealthDays(deps, userId, [
      day(ago(1), { active_kcal: 1200, steps: 30_000, asleep_minutes: 300 }),
    ]);
    const after = (await store.getProfile(userId))!;
    expect(after.weight_kg).toBe(before.weight_kg);
    expect(after.activity).toBe(before.activity);
  });

  it("ignores a weight the profile validator would have refused", async () => {
    // Range enforcement lives server-side on BOTH paths. A client that skipped it on the manual
    // form would simply be told no; a client that skipped it here must be told no too.
    const userId = await onboard();
    await recordHealthDays(deps, userId, [day(ago(0), { weight_kg: 25 })], await measuredNow());
    expect((await store.getProfile(userId))!.weight_kg).toBe(70);
  });
});

// A day dated before the window the phone read is partial by construction, and the upsert replaces
// a whole row, so sending it would wipe what is already stored for that day.
describe("what the phone sends", () => {
  it("leaves the day before a steady-state window whole", async () => {
    const userId = await onboard();
    const oldest = windowStart(TODAY, HEALTH_SYNC_LOOKBACK_DAYS + 1);
    const before = dateMinus(oldest, 1);
    await recordHealthDays(deps, userId, [day(before, { steps: 9000, asleep_minutes: 420 })]);

    const from = zonedMidnight(ZONE, oldest);
    const noon = new Date(from.getTime() + 12 * 3_600_000).toISOString();
    const samples: HealthSample[] = [
      { metric: "steps", start: noon, end: noon, value: 5000 },
      // Across the window's first midnight: the read returns it, and its START dates it to `before`.
      {
        metric: "workouts", value: 1,
        start: new Date(from.getTime() - 30 * 60_000).toISOString(),
        end: new Date(from.getTime() + 15 * 60_000).toISOString(),
      },
    ];
    await recordHealthDays(deps, userId, healthDaysFrom(aggregateDays(samples, ZONE), oldest));

    const stored = (await store.healthDaysSince(userId, before)).find((d) => d.date === before);
    expect(stored).toMatchObject({ steps: 9000, asleep_minutes: 420, workouts: null });
  });
});

describe("healthTrend", () => {
  it("returns the window, most recent first", async () => {
    const userId = await onboard();
    await recordHealthDays(deps, userId, [
      day(ago(2), { steps: 1 }), day(ago(1), { steps: 2 }), day(ago(0), { steps: 3 }),
    ]);
    const out = await healthTrend(deps, userId, 30);
    expect(out!.days.map((d) => d.date)).toEqual([ago(0), ago(1), ago(2)]);
  });

  it("is scoped to the caller", async () => {
    const mine = await onboard();
    const theirs = await onboard();
    await recordHealthDays(deps, mine, [day(ago(1), { steps: 3 })]);
    expect((await healthTrend(deps, theirs, 30))!.days).toEqual([]);
  });
});

describe("pruneAgedHealthDays", () => {
  it("deletes what the ingest bound would now refuse, and keeps the window's first day (#562)", async () => {
    // The bound is the SAME expression `recordHealthDays` refuses on, which is the whole reason
    // this lives beside it: two places computing `windowStart(today, HEALTH_RETENTION_DAYS)` is a
    // window that eventually serves a day it has already deleted.
    const userId = await onboard();
    const oldest = windowStart(TODAY, HEALTH_RETENTION_DAYS);
    // Written PAST the bound, which the engine cannot do — that is the point. Rows dated inside
    // the window on the day they arrived are what age out of it later.
    await store.putHealthDays(userId, [
      emptyHealthDay(dateMinus(oldest, 1)), emptyHealthDay(oldest),
    ].map((d) => ({ ...d, steps: 1 })));

    expect(await pruneAgedHealthDays(deps)).toBe(1);
    expect((await store.healthDaysSince(userId, "0000-01-01")).map((d) => d.date)).toEqual([oldest]);
  });

  it("reaches an account nobody is signed in to, because retention is not a per-user read", async () => {
    const dormant = await onboard();
    await store.putHealthDays(dormant, [
      { ...emptyHealthDay(dateMinus(windowStart(TODAY, HEALTH_RETENTION_DAYS), 400)), steps: 1 },
    ]);
    expect(await pruneAgedHealthDays(deps)).toBe(1);
    expect(await store.healthDaysSince(dormant, "0000-01-01")).toEqual([]);
  });
});
