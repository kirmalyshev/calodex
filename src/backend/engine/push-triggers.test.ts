import { beforeEach, describe, expect, it } from "bun:test";
import { DEFAULT_MEAL_REMINDERS, dateMinus, localDate, type Barrier, type MealReminders } from "@eait/shared";
import { configDefaults, type Config } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { fakePush, type FakePush } from "../push/fake.ts";
import { logMail } from "../mail/log.ts";
import { memoryStore } from "../store.memory.ts";
import type { Store } from "../store.ts";
import { mealSlotTick, patchProfile, type EngineDeps } from "./index.ts";
import { instantOf, pushTick, sendTestPush, TEST_PUSH_DAILY_CAP, zoneOf } from "./notify.ts";
import { savePushTemplate } from "./push-templates.ts";

const ALL_REMINDERS_OFF: MealReminders = {
  breakfast: { on: false, time: "08:30" },
  lunch: { on: false, time: "12:30" },
  dinner: { on: false, time: "19:00" },
};
const PAID_UNTIL = "2028-01-01T00:00:00.000Z";

const ZONE = "Europe/Berlin";
const CONFIG: Config = {
  ...configDefaults(), port: 0, databaseUrl: "memory://test",
  llmProvider: "demo", llmModel: "demo", llmApiKey: "unused", timezone: ZONE,
};
const TODAY = localDate(ZONE);
/** Local `hour:minute` in `zone`, `n` local days after `TODAY` (or today in `zone`). */
const atLocal = (n: number, hour: number, minute: number, zone = ZONE) =>
  instantOf(zone, dateMinus(localDate(zone), -n), { hour, minute });
/** 20:30 Berlin, `n` local days after the day the accounts were made. */
const evening = (n: number, zone = ZONE) => atLocal(n, 20, 30, zone);
const lunch = (n: number, zone = ZONE) => atLocal(n, 12, 30, zone);
const dinner = (n: number, zone = ZONE) => atLocal(n, 19, 0, zone);

let store: Store;
let push: FakePush;
let deps: EngineDeps;
beforeEach(() => {
  store = memoryStore();
  push = fakePush();
  deps = { store, config: CONFIG, llm: demoPorts(), push, mail: logMail() };
});

let seq = 0;
async function account(
  opts: {
    onboarded?: boolean; lang?: "en" | "de"; tz?: string; barriers?: Barrier[] | null;
    reminders?: MealReminders; platform?: "ios" | "web"; paid?: boolean;
  } = {},
): Promise<string> {
  const { userId } = await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), opts.lang ?? "en");
  await store.addIdentity(userId, "google", "g-" + userId.slice(0, 8));
  if (opts.onboarded !== false) {
    const out = await patchProfile(deps, userId, {
      goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
      target_weight_kg: 65, activity: "some", pace: "steady", country: "de",
      ...(opts.barriers !== undefined ? { barriers: opts.barriers } : {}),
      restrictions: [], complete_onboarding: true,
    });
    if (!out || !out.ok) throw new Error("onboarding failed");
  }
  if (opts.paid) {
    await store.putEntitlement(userId, {
      expiresAt: PAID_UNTIL, productId: "com.eait.fit.ios.yearly", trial: false, eventAt: new Date().toISOString(),
    });
  }
  if (opts.reminders) await store.setMealReminders(userId, opts.reminders);
  const platform = opts.platform ?? "ios";
  const token = platform === "web" ? `https://push.example/sub/${++seq}` : `ExponentPushToken[t-${++seq}]`;
  await store.putPushToken(userId, token, platform);
  await store.setTimezone(userId, opts.tz ?? ZONE);
  return userId;
}

async function logOn(userId: string, date: string, kcal = 1600): Promise<void> {
  await store.insertMeal({
    id: crypto.randomUUID(), user_id: userId, ts: `${date}T12:00:00.000Z`, date,
    isFood: true, items: [{ name: "x", grams: 100 }], kcal, protein_g: 20,
    carbs_g: 50, fat_g: 10, satfat_g: 2, fiber_g: 3, sugar_g: 4, sodium_mg: 300,
    verdicts: {}, healthScore: null, confidence: "high", notes: "", corrected: false, model: "test",
  });
}

const lastLog = async (userId: string) => (await store.sendLogFor(userId, 1))[0]!;

describe("onboarding trigger: day 1, 3 and 7, then stop", () => {
  it("onboarded with nothing logged: pushed on days 1, 3 and 7 under kind onboarding", async () => {
    const userId = await account();
    for (const n of [1, 3, 7]) {
      push.sent.length = 0;
      await pushTick(deps, { now: evening(n) });
      expect(push.sent, `day ${n}`).toHaveLength(1);
      expect(await lastLog(userId)).toMatchObject({ kind: "onboarding", templateKey: "onboarding-photo" });
    }
  });

  it("days 2, 4 and 8 get the ordinary evening line, not an onboarding push", async () => {
    const userId = await account();
    for (const n of [2, 4, 8]) {
      await pushTick(deps, { now: evening(n) });
      expect(await lastLog(userId), `day ${n}`).toMatchObject({ kind: "evening", templateKey: "nudge" });
    }
  });

  it("a day that gets the onboarding push gets no evening line", async () => {
    await account();
    await pushTick(deps, { now: evening(1) });
    await pushTick(deps, { now: evening(1) + 60_000 });
    expect(push.sent).toHaveLength(1);
  });

  it("a refused trigger claim is counted under the claim's own reason (calodex#843)", async () => {
    const capped = await account();
    await store.setPushDailyMax(capped, 0);
    const sent = await account();
    await pushTick(deps, { now: evening(1) });
    expect(await lastLog(sent)).toMatchObject({ kind: "onboarding" }); // the trigger path, not the evening line
    const again = await pushTick(deps, { now: evening(1) + 60_000 });
    expect(again.skipped).toMatchObject({ "account-cap": 1, "sender-taken": 1 });
  });

  it("anything logged ends it: day 3 is the evening line", async () => {
    const userId = await account();
    await logOn(userId, dateMinus(TODAY, -1));
    await pushTick(deps, { now: evening(3) });
    expect(await lastLog(userId)).not.toMatchObject({ kind: "onboarding" });
  });

  it("an unfinished onboarding gets its own key on day 1, and nothing on day 2", async () => {
    const userId = await account({ onboarded: false });
    await pushTick(deps, { now: evening(1) });
    expect(await lastLog(userId)).toMatchObject({ kind: "onboarding", templateKey: "onboarding-start" });
    push.sent.length = 0;
    await pushTick(deps, { now: evening(2) });
    expect(push.sent).toHaveLength(0);
  });
});

describe("streak-at-risk trigger at local meal times (#4534)", () => {
  it("with default reminders (lunch on, dinner off): skips lunch to avoid colliding with meal-lunch, fires at dinner, NOT 20:30", async () => {
    const userId = await account({ platform: "web" });
    const tonight = 10;
    for (const k of [1, 2, 3]) await logOn(userId, dateMinus(TODAY, -(tonight - k)));

    // At 12:30 lunch: mealSlotTick sends meal-lunch; pushTick stays silent so the user never gets two pushes in one minute.
    await pushTick(deps, { now: lunch(tonight) });
    await mealSlotTick(deps, { now: lunch(tonight) });
    expect(push.sent).toHaveLength(1);
    expect(await lastLog(userId)).toMatchObject({ kind: "meal", templateKey: "meal-lunch" });

    // At 19:00 dinner (dinner reminder is off): mealSlotTick stays silent; pushTick sends streak-risk.
    push.sent.length = 0;
    await pushTick(deps, { now: dinner(tonight) });
    await mealSlotTick(deps, { now: dinner(tonight) });
    expect(push.sent).toHaveLength(1);
    expect(await lastLog(userId)).toMatchObject({ kind: "streak", templateKey: "streak-risk" });

    // Already claimed scheduled for the day: 20:30 evening stays silent.
    await pushTick(deps, { now: evening(tonight) });
    expect(push.sent).toHaveLength(1);
  });

  it("suppresses streak-risk when both lunch and dinner meal reminders are already on", async () => {
    const userId = await account({
      reminders: { ...DEFAULT_MEAL_REMINDERS, lunch: { on: true, time: "12:30" }, dinner: { on: true, time: "19:00" } },
    });
    const tonight = 10;
    for (const k of [1, 2, 3]) await logOn(userId, dateMinus(TODAY, -(tonight - k)));
    await pushTick(deps, { now: lunch(tonight) });
    await pushTick(deps, { now: dinner(tonight) });
    expect(push.sent).toHaveLength(0);
  });

  it("does not fire streak-risk at 20:30 evening even if meal windows were never ticked", async () => {
    const userId = await account();
    const tonight = 10;
    for (const k of [1, 2, 3]) await logOn(userId, dateMinus(TODAY, -(tonight - k)));
    await pushTick(deps, { now: evening(tonight) });
    expect(await lastLog(userId)).not.toMatchObject({ templateKey: "streak-risk" });
  });

  it("fires at each user's own local meal time, not a fixed UTC hour (e.g. MYT vs NY)", async () => {
    const myt = "Asia/Kuala_Lumpur";
    const ny = "America/New_York";
    const uMyt = await account({ tz: myt });
    const uNy = await account({ tz: ny });
    const tonight = 10;
    const mytBase = localDate(myt);
    const nyBase = localDate(ny);
    for (const k of [1, 2, 3]) {
      await logOn(uMyt, dateMinus(mytBase, -(tonight - k)));
      await logOn(uNy, dateMinus(nyBase, -(tonight - k)));
    }
    // 19:00 MYT = 11:00 UTC (06:00 NY): MYT gets streak-risk at its dinner slot, NY does not.
    await pushTick(deps, { now: dinner(tonight, myt) });
    expect(push.sent).toHaveLength(1);
    expect(await lastLog(uMyt)).toMatchObject({ kind: "streak", templateKey: "streak-risk" });
    expect(await store.sendLogFor(uNy, 1)).toHaveLength(0);

    // 19:00 NY: NY gets streak-risk at its dinner slot.
    await pushTick(deps, { now: dinner(tonight, ny) });
    expect(push.sent).toHaveLength(2);
    expect(await lastLog(uNy)).toMatchObject({ kind: "streak", templateKey: "streak-risk" });
  });

  it("uses the user's configured meal reminder times when customized (off slot)", async () => {
    const userId = await account({
      reminders: { ...DEFAULT_MEAL_REMINDERS, lunch: { on: false, time: "13:30" }, dinner: { on: true, time: "19:30" } },
    });
    const tonight = 10;
    for (const k of [1, 2, 3]) await logOn(userId, dateMinus(TODAY, -(tonight - k)));
    await pushTick(deps, { now: lunch(tonight) }); // default 12:30 -> not due
    expect(push.sent).toHaveLength(0);
    await pushTick(deps, { now: atLocal(tonight, 13, 30) });
    expect(push.sent).toHaveLength(1);
    expect(await lastLog(userId)).toMatchObject({ kind: "streak", templateKey: "streak-risk" });
  });

  it("with both lunch and dinner reminders off: fires at lunch, or falls back to dinner if lunch was missed", async () => {
    const userId = await account({ reminders: ALL_REMINDERS_OFF });
    const tonight = 10;
    for (const k of [1, 2, 3]) await logOn(userId, dateMinus(TODAY, -(tonight - k)));
    // Past the 30-min lunch catch-up window: silent.
    await pushTick(deps, { now: lunch(tonight) + 31 * 60_000 });
    expect(push.sent).toHaveLength(0);
    // At local dinner time (19:00): fires streak-risk.
    await pushTick(deps, { now: dinner(tonight) });
    expect(push.sent).toHaveLength(1);
    expect(await lastLog(userId)).toMatchObject({ kind: "streak", templateKey: "streak-risk" });
  });

  it("a meal logged today under the floor is not 'nothing today': no streak-risk", async () => {
    const userId = await account();
    const tonight = 10;
    for (const k of [1, 2, 3]) await logOn(userId, dateMinus(TODAY, -(tonight - k)));
    await logOn(userId, dateMinus(TODAY, -tonight), 400);
    await pushTick(deps, { now: lunch(tonight) });
    await pushTick(deps, { now: dinner(tonight) });
    expect(push.sent).toHaveLength(0);
  });

  it("a streak of 2 never triggers", async () => {
    const userId = await account();
    const tonight = 10;
    for (const k of [1, 2]) await logOn(userId, dateMinus(TODAY, -(tonight - k)));
    await pushTick(deps, { now: lunch(tonight) });
    await pushTick(deps, { now: dinner(tonight) });
    expect(push.sent).toHaveLength(0);
  });

  it("logged today: nothing is at risk", async () => {
    const userId = await account();
    const tonight = 10;
    for (const k of [0, 1, 2, 3]) await logOn(userId, dateMinus(TODAY, -(tonight - k)));
    await pushTick(deps, { now: lunch(tonight) });
    await pushTick(deps, { now: dinner(tonight) });
    expect(push.sent).toHaveLength(0);
  });

  it("a scheduled message already claimed that day means no second one from the tick", async () => {
    const userId = await account();
    const tonight = 10;
    for (const k of [1, 2, 3]) await logOn(userId, dateMinus(TODAY, -(tonight - k)));
    const zone = zoneOf(deps, await store.timezoneOf(userId));
    expect(await store.claimPushSlot(userId, localDate(zone, new Date(dinner(tonight))), "evening", "evening"))
      .toEqual({ claimed: true });
    await pushTick(deps, { now: dinner(tonight) });
    expect(push.sent).toHaveLength(0);
  });

  it("the admin test push is a different sender: the tick's message goes alongside it", async () => {
    const userId = await account();
    const tonight = 10;
    for (const k of [1, 2, 3]) await logOn(userId, dateMinus(TODAY, -(tonight - k)));
    expect(await sendTestPush(deps, userId, dinner(tonight))).toMatchObject({ ok: true });
    push.sent.length = 0;
    await pushTick(deps, { now: dinner(tonight) });
    expect(push.sent).toHaveLength(1);
  });

  it("two at-risk days within a week use different variants", async () => {
    const userId = await account();
    for (const d of [1, 2, 3]) await logOn(userId, dateMinus(TODAY, -d));
    await pushTick(deps, { now: dinner(4) });
    const first = (await lastLog(userId)).variant;
    await logOn(userId, dateMinus(TODAY, -4));
    await pushTick(deps, { now: dinner(5) });
    const second = (await lastLog(userId)).variant;
    expect(first).not.toBeNull();
    expect(second).not.toBe(first);
  });
});

describe("week-one meal reminders offer for 'forgot' barrier (#4534)", () => {
  it("sends reminder-offer once in week one at local meal time with route 'reminders' when all meal reminders are off, and keeps the paid 20:30 evening line", async () => {
    const userId = await account({ barriers: ["forgot"], reminders: ALL_REMINDERS_OFF, paid: true });
    await logOn(userId, TODAY);
    // Day 0: not sent on onboarding day.
    await pushTick(deps, { now: lunch(0) });
    expect(push.sent).toHaveLength(0);

    // Day 1 at local lunch: sends reminder-offer pointing to Reminders settings under its own claim.
    await pushTick(deps, { now: lunch(1) });
    expect(push.sent).toHaveLength(1);
    expect(push.sent[0]!.data?.route).toBe("reminders");
    expect(push.sent[0]!.categoryId).toBeUndefined();
    expect(await lastLog(userId)).toMatchObject({ kind: "onboarding", templateKey: "reminder-offer", variant: "default" });

    // Does NOT cancel the paid 20:30 evening line on the same day.
    await pushTick(deps, { now: evening(1) });
    expect(push.sent).toHaveLength(2);
    expect(await lastLog(userId)).toMatchObject({ kind: "streak", templateKey: "evening" });

    // Never repeats on subsequent days of week one.
    push.sent.length = 0;
    await pushTick(deps, { now: dinner(1) });
    await pushTick(deps, { now: lunch(2) });
    await pushTick(deps, { now: lunch(5) });
    expect(push.sent).toHaveLength(0);
  });

  it("allows at most one meal-time push on day 3 across streak-risk and reminder-offer (even if the user logs right after), waiting until the next day", async () => {
    const userId = await account({ barriers: ["forgot"], reminders: ALL_REMINDERS_OFF });
    for (const d of [0, 1, 2]) await logOn(userId, dateMinus(TODAY, -d));

    // Day 3 at 12:30 lunch: 3-day streak (days 0–2) -> streak-risk fires and claims scheduled.
    await pushTick(deps, { now: lunch(3) });
    expect(push.sent).toHaveLength(1);
    expect(await lastLog(userId)).toMatchObject({ kind: "streak", templateKey: "streak-risk" });

    // User logs lunch 2 minutes later; ticking again inside lunch and at dinner must NOT send reminder-offer today.
    await logOn(userId, dateMinus(TODAY, -3));
    await pushTick(deps, { now: lunch(3) + 2 * 60_000 });
    await pushTick(deps, { now: dinner(3) });
    expect(push.sent).toHaveLength(1);

    // Day 4 at lunch (still in week one): reminder-offer goes out cleanly.
    await logOn(userId, dateMinus(TODAY, -4));
    await pushTick(deps, { now: lunch(4) });
    expect(push.sent).toHaveLength(2);
    expect(await lastLog(userId)).toMatchObject({ kind: "onboarding", templateKey: "reminder-offer" });
  });

  it("does not offer reminders to users on default reminders (breakfast and lunch are already on) or with any slot on", async () => {
    const defaultUser = await account({ barriers: ["forgot"] }); // savedReminders === null -> DEFAULT_MEAL_REMINDERS
    const dinnerOnly = await account({
      barriers: ["forgot"],
      reminders: { ...ALL_REMINDERS_OFF, dinner: { on: true, time: "19:00" } },
    });
    for (const u of [defaultUser, dinnerOnly]) await logOn(u, TODAY);
    await pushTick(deps, { now: lunch(1) });
    await pushTick(deps, { now: dinner(1) });
    await pushTick(deps, { now: lunch(2) });
    expect(push.sent).toHaveLength(0);
  });

  it("does not preempt day-1 onboarding-photo when nothing is logged yet, and offers reminders on day 2", async () => {
    const userId = await account({ barriers: ["forgot"], reminders: ALL_REMINDERS_OFF });
    await pushTick(deps, { now: lunch(1) });
    expect(push.sent).toHaveLength(0);
    await pushTick(deps, { now: evening(1) });
    expect(await lastLog(userId)).toMatchObject({ kind: "onboarding", templateKey: "onboarding-photo" });

    push.sent.length = 0;
    await pushTick(deps, { now: lunch(2) });
    expect(push.sent).toHaveLength(1);
    expect(await lastLog(userId)).toMatchObject({ kind: "onboarding", templateKey: "reminder-offer" });
  });

  it("respects the user's local timezone (MYT) and falls back to dinner if lunch was missed", async () => {
    const myt = "Asia/Kuala_Lumpur";
    const userId = await account({ tz: myt, barriers: ["forgot"], reminders: ALL_REMINDERS_OFF });
    await logOn(userId, localDate(myt));
    await pushTick(deps, { now: dinner(1, myt) });
    expect(push.sent).toHaveLength(1);
    expect(await lastLog(userId)).toMatchObject({ kind: "onboarding", templateKey: "reminder-offer" });
  });

  it("never sends to users whose barrier does not include 'forgot'", async () => {
    const a = await account({ barriers: ["too_long"], reminders: ALL_REMINDERS_OFF });
    const b = await account({ barriers: [], reminders: ALL_REMINDERS_OFF });
    const c = await account({ barriers: null, reminders: ALL_REMINDERS_OFF });
    for (const u of [a, b, c]) await logOn(u, TODAY);
    await pushTick(deps, { now: lunch(1) });
    await pushTick(deps, { now: lunch(2) });
    expect(push.sent).toHaveLength(0);
  });

  it("still sends on day 7 (last day of week one) and stops on day 8+", async () => {
    const day7User = await account({ barriers: ["forgot"], reminders: ALL_REMINDERS_OFF });
    const day8User = await account({ barriers: ["forgot"], reminders: ALL_REMINDERS_OFF });
    await logOn(day7User, TODAY);
    await logOn(day8User, TODAY);

    await pushTick(deps, { now: lunch(7) });
    expect(push.sent).toHaveLength(2); // both accounts eligible on day 7
    expect(await lastLog(day7User)).toMatchObject({ kind: "onboarding", templateKey: "reminder-offer" });

    // A fresh account first ticked on day 8 gets nothing.
    push.sent.length = 0;
    const lateUser = await account({ barriers: ["forgot"], reminders: ALL_REMINDERS_OFF });
    await logOn(lateUser, TODAY);
    await pushTick(deps, { now: lunch(8) });
    expect(push.sent).toHaveLength(0);
  });

  it("refuses to send when any language of reminder-offer is still a draft", async () => {
    const userId = await account({ barriers: ["forgot"], reminders: ALL_REMINDERS_OFF });
    await logOn(userId, TODAY);
    const res = await savePushTemplate(deps, {
      key: "reminder-offer", lang: "de", variant: "default", title: "Draft", body: "Draft body",
    }, "draft", "kirill");
    expect(res.ok).toBe(true);
    await pushTick(deps, { now: lunch(1) });
    expect(push.sent).toHaveLength(0);
  });
});

describe("the trial-ends day is not silent on the server", () => {
  const trialEndingAfter = (userId: string, n: number) =>
    store.putEntitlement(userId, {
      expiresAt: `${dateMinus(TODAY, -(n + 1))}T10:00:00.000Z`, productId: "com.eait.fit.ios.yearly",
      trial: true, eventAt: new Date().toISOString(),
    });

  it("onboarding day 1/3/7 on the reminder day still sends its push", async () => {
    for (const n of [1, 3, 7]) {
      const userId = await account();
      await trialEndingAfter(userId, n);
      await pushTick(deps, { now: evening(n) });
      expect(await store.sendLogFor(userId, 5), `day ${n}`).toHaveLength(1);
    }
  });

  it("a streak at risk on the reminder day sends the streak push at local meal time", async () => {
    const userId = await account();
    for (const k of [1, 2, 3]) await logOn(userId, dateMinus(TODAY, -(10 - k)));
    await trialEndingAfter(userId, 10);
    await pushTick(deps, { now: dinner(10) });
    expect(push.sent).toHaveLength(1);
  });
});

describe("admin test push for a staff account", () => {
  const staffDeps = (userId: string): EngineDeps => ({ ...deps, config: { ...CONFIG, campaignStaffIds: [userId] } });

  it("sends again the same day, neither reading nor claiming the slot", async () => {
    const userId = await account();
    const sd = staffDeps(userId);
    expect(await sendTestPush(sd, userId)).toMatchObject({ ok: true });
    expect(await sendTestPush(sd, userId)).toMatchObject({ ok: true });
    expect(push.sent).toHaveLength(2);
    expect(await store.claimPushSlot(userId, localDate(ZONE), "evening", "x")).toMatchObject({ claimed: true });
  });

  it("does not block the real senders that day", async () => {
    const userId = await account();
    const tonight = 10;
    for (const k of [1, 2, 3]) await logOn(userId, dateMinus(TODAY, -(tonight - k)));
    await sendTestPush(staffDeps(userId), userId, dinner(tonight));
    push.sent.length = 0;
    await pushTick(staffDeps(userId), { now: dinner(tonight) });
    expect(push.sent).toHaveLength(1);
  });

  it("is decided by the server's staff list: a non-staff account keeps slot-taken", async () => {
    const userId = await account();
    expect(await sendTestPush(deps, userId)).toMatchObject({ ok: true });
    expect(await sendTestPush(deps, userId)).toMatchObject({ ok: false, reason: "slot-taken" });
  });

  it("stops at the daily test cap", async () => {
    const userId = await account();
    const sd = staffDeps(userId);
    for (let i = 0; i < TEST_PUSH_DAILY_CAP; i++) expect(await sendTestPush(sd, userId)).toMatchObject({ ok: true });
    expect(await sendTestPush(sd, userId)).toEqual({ ok: false, reason: "test-cap" });
  });

  it("is logged as a test and left out of the push stats", async () => {
    const userId = await account();
    await sendTestPush(staffDeps(userId), userId);
    expect(await lastLog(userId)).toMatchObject({ kind: "campaign", ref: "admin-test", variant: "admin-test" });
    expect(await store.pushOpenStats({ from: null, to: null }, ZONE)).toEqual([]);
  });
});
