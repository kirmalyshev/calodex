// The day ends by the clock of the phone (calodex_app#4899, F5). The instance runs on Berlin time.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import {
  APP_HEADER, DEFAULT_MEAL_REMINDERS, ROUTES, TIMEZONE_HEADER, dateMinus, type DayResponse, type DaysResponse, type DiaryFingerprintsResponse, type MilestonesResponse, type ProfileResponse,
} from "@eait/shared";
import { configDefaults, type Config } from "../config.ts";
import { grantEveryAccount } from "../dev/grant.ts";
import { pushTick, type EngineDeps } from "../engine/index.ts";
import { demoPorts } from "../llm/demo.ts";
import { logMail } from "../mail/log.ts";
import { fakePush } from "../push/fake.ts";
import { memoryStore } from "../store.memory.ts";
import { createRouter } from "./routes.ts";

const NY = "America/New_York";
const BERLIN = "Europe/Berlin";
const TOKYO = "Asia/Tokyo";
const CONFIG: Config = { ...configDefaults(), databaseUrl: "memory://test", llmProvider: "demo", llmModel: "demo", llmApiKey: "unused", timezone: BERLIN };

let deps: EngineDeps;
let push: ReturnType<typeof fakePush>;
let handle: (req: Request) => Promise<Response>;
let token: string;
let userId: string;

type Device = { zone?: string; web?: boolean };
async function call<T>(path: string, d: Device = {}, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await handle(new Request(`http://localhost${path}`, {
    method: init.method ?? "GET",
    headers: {
      authorization: `Bearer ${token}`, "content-type": "application/json",
      ...(d.web ? {} : { [APP_HEADER]: "eait" }), ...(d.zone === undefined ? {} : { [TIMEZONE_HEADER]: d.zone }),
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  }));
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
  return await res.json() as T;
}
const at = (iso: string) => setSystemTime(new Date(iso));
const eat = (d: Device, kcal = 1500) => call<{ mealId: string; date: string }>(ROUTES.numbersLog, d, {
  method: "POST", body: { name: "Dinner", kcal, protein_g: 30, fat_g: 20, carbs_g: 50, clientId: crypto.randomUUID() },
});
const day = (d: Device, date?: string) => call<DayResponse>(`${ROUTES.day}${date ? `?date=${date}` : ""}`, d);
const zoneSeen = async (d: Device) => (await call<ProfileResponse>(ROUTES.profile, d)).timezone;

beforeEach(async () => {
  at("2026-08-10T12:00:00Z");
  push = fakePush();
  deps = { store: grantEveryAccount(memoryStore(), 1_000_000), config: CONFIG, llm: demoPorts(), push, mail: logMail() };
  handle = createRouter(deps, deps.store, { verify: async () => { throw new Error("unused"); }, verifyAppleNotification: async () => { throw new Error("unused"); } });
  const res = await handle(new Request(`http://localhost${ROUTES.authDevice}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en" }),
  }));
  ({ token } = await res.json() as { token: string });
  userId = (await deps.store.userIdForToken(token))!;
  await call(ROUTES.profile, {}, {
    method: "PATCH", body: {
      goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70, target_weight_kg: 65,
      activity: "some", pace: "steady", country: "us", restrictions: [], complete_onboarding: true,
    },
  });
});
afterEach(() => { setSystemTime(); });

describe("where the day ends", () => {
  it("puts a New York dinner at 18:30 on today, and Home shows it", async () => {
    at("2026-08-20T22:30:00Z"); // 00:30 on the 21st in Berlin
    await eat({ zone: NY });
    const home = await day({ zone: NY });
    expect([home.date, home.meals.length]).toEqual(["2026-08-20", 1]);
    expect(home.meals[0]!.logged_zone).toBe(NY);
    expect(await zoneSeen({ zone: NY })).toBe(NY);
  });

  it("stays on the instance's clock until a device reports, then follows it with nothing re-dated", async () => {
    at("2026-08-20T22:30:00Z");
    await eat({});
    expect([(await day({})).date, await zoneSeen({})]).toEqual(["2026-08-21", BERLIN]);
    // The first request of a build that reports: today is the 20th again, and the dinner keeps its date.
    const home = await day({ zone: NY });
    expect([home.date, home.meals.length]).toEqual(["2026-08-20", 0]);
    expect((await day({ zone: NY }, "2026-08-21")).meals).toHaveLength(1);
    // Kept: a client that names no zone (an older build, a chat) is answered in the last one reported.
    expect((await day({})).date).toBe("2026-08-20");
  });

  it("ignores a value that is no zone", async () => {
    await zoneSeen({ zone: NY });
    for (const junk of ["", "Mars/Olympus", "x".repeat(500)]) expect(await zoneSeen({ zone: junk })).toBe(NY);
    expect(await deps.store.timezoneOf(userId)).toBe(NY);
  });

  it("follows travel west: the same evening twice, each meal on the day it was logged on", async () => {
    at("2026-08-20T23:00:00Z"); // 01:00 on the 21st in Berlin
    await eat({ zone: BERLIN });
    at("2026-08-21T02:00:00Z"); // 22:00 on the 20th in New York
    await eat({ zone: NY });
    expect((await day({ zone: NY })).date).toBe("2026-08-20");
    expect((await day({ zone: NY }, "2026-08-20")).meals).toHaveLength(1);
    expect((await day({ zone: NY }, "2026-08-21")).meals).toHaveLength(1);
  });

  it("follows travel east: the day moves on at once and yesterday's meals stay yesterday's", async () => {
    at("2026-08-20T16:00:00Z"); // noon in New York, 01:00 on the 21st in Tokyo
    await eat({ zone: NY });
    const landed = await day({ zone: TOKYO });
    expect([landed.date, landed.meals.length]).toEqual(["2026-08-21", 0]);
    expect((await day({ zone: TOKYO }, "2026-08-20")).meals).toHaveLength(1);
  });

  it("ends the day at the phone's midnight on both sides of a clock change", async () => {
    // New York leaves summer time on 2026-11-01 at 06:00Z.
    for (const [iso, date] of [
      ["2026-11-01T03:59:00Z", "2026-10-31"], ["2026-11-01T04:01:00Z", "2026-11-01"],
      ["2026-11-02T04:59:00Z", "2026-11-01"], ["2026-11-02T05:01:00Z", "2026-11-02"],
    ] as const) {
      at(iso);
      expect((await day({ zone: NY })).date).toBe(date);
    }
  });
});

describe("streaks and badges at the boundary", () => {
  it("keeps a streak of late dinners, which Berlin's midnight would have shifted by a day", async () => {
    for (const d of ["18", "19", "20"]) { at(`2026-08-${d}T22:30:00Z`); await eat({ zone: NY }); }
    const days = await call<DaysResponse>(`${ROUTES.days}?from=2026-08-17&to=2026-08-20`, { zone: NY });
    expect(days.streak).toBe(3);
    at("2026-08-21T02:00:00Z"); // still the 20th at home
    expect((await call<DaysResponse>(`${ROUTES.days}?from=2026-08-17&to=2026-08-20`, { zone: NY })).streak).toBe(3);
  });

  it("earns no night or backdating badge from travel, or from the first launch that reports a zone", async () => {
    const earned = async (d: Device) => (await call<MilestonesResponse>(ROUTES.milestones, d)).badges.filter((b) => b.earnedAt !== null).map((b) => b.id);
    const false_ = ["31-time-traveler", "32-gremlin"];
    at("2026-08-19T23:30:00Z");
    // 01:30 in Berlin, dated there: an account that had reported nothing. In Tokyo it is 08:30.
    await eat({});
    at("2026-08-20T00:30:00Z"); // 20:30 in New York
    await eat({ zone: NY });
    const before = await earned({ zone: NY });
    at("2026-08-21T12:00:00Z");
    const after = await earned({ zone: TOKYO });
    expect(after.filter((id) => false_.includes(id))).toEqual(before.filter((id) => false_.includes(id)));
    expect(after).not.toContain("31-time-traveler");
  });
});

describe("diary fingerprints at the boundary", () => {
  const fingerprints = (d: Device) => call<DiaryFingerprintsResponse>(ROUTES.diaryFingerprints, d);
  const windowOf = (out: DiaryFingerprintsResponse) =>
    Array.from({ length: 8 }, (_, i) => dateMinus(out.today, 7 - i));

  it("uses the phone's day on both sides of midnight in a zone behind the server", async () => {
    at("2026-08-21T03:59:00Z"); // 23:59 on the 20th in New York, already the 21st in Berlin
    const before = await fingerprints({ zone: NY });
    expect(before.today).toBe("2026-08-20");
    expect(Object.keys(before.days)).toEqual(windowOf(before));

    at("2026-08-21T04:01:00Z"); // 00:01 on the 21st in New York
    const after = await fingerprints({ zone: NY });
    expect(after.today).toBe("2026-08-21");
    expect(Object.keys(after.days)).toEqual(windowOf(after));
  });

  it("uses the phone's day on both sides of midnight in a zone ahead of the server", async () => {
    at("2026-08-20T14:59:00Z"); // 23:59 on the 20th in Tokyo, the evening of the 20th in Berlin
    const before = await fingerprints({ zone: TOKYO });
    expect(before.today).toBe("2026-08-20");
    expect(Object.keys(before.days)).toEqual(windowOf(before));

    at("2026-08-20T15:01:00Z"); // 00:01 on the 21st in Tokyo, still the 20th in Berlin
    const after = await fingerprints({ zone: TOKYO });
    expect(after.today).toBe("2026-08-21");
    expect(Object.keys(after.days)).toEqual(windowOf(after));
  });
});

describe("pushes", () => {
  it("sends the evening line at 20:30 on the phone's clock, about the phone's day", async () => {
    await deps.store.putPushToken(userId, "ExponentPushToken[abcdefghijklmnopqrstuv]", "ios");
    await deps.store.setMealReminders(userId, DEFAULT_MEAL_REMINDERS);
    await zoneSeen({ zone: NY });
    at("2026-08-20T22:30:00Z");
    await eat({ zone: NY });
    push.sent.length = 0;
    await pushTick(deps, { now: Date.parse("2026-08-20T18:31:00Z") }); // 20:31 in Berlin
    expect(push.sent).toHaveLength(0);
    await pushTick(deps, { now: Date.parse("2026-08-21T00:31:00Z") }); // 20:31 in New York
    expect(push.sent).toHaveLength(1);
  });

  it("follows the phone, not a browser on another continent", async () => {
    await zoneSeen({ zone: NY });
    expect(await zoneSeen({ zone: TOKYO, web: true })).toBe(TOKYO); // the page itself is on the browser's day
    expect(await deps.store.timezoneOf(userId)).toBe(NY);
    expect(await zoneSeen({})).toBe(NY);
  });
});

it("no handler after the sign-in check reaches past the account's own zone", () => {
  const src = readFileSync(new URL("./routes.ts", import.meta.url), "utf8");
  const mine = src.slice(src.indexOf("const own = await forAccount(")).split("\n").slice(1).filter((l) => !/^\s*(\/\/|\*)/.test(l)).join("\n");
  expect(mine.match(/(?<![\w.])deps\b/g)).toBeNull();
});
