import { beforeEach, describe, expect, it, setSystemTime, spyOn } from "bun:test";
import { grantEveryAccount } from "../dev/grant.ts";
import { OUTCOME_UNKNOWN } from "../../shared/contract.ts";
import { DEFAULT_ONBOARDING_CONTENT, MAX_APPEND_LINES_PER_BATCH, MAX_PROFILE_TEXT, MAX_USER_LINE, RESTRICTION_TAGS, isMeal, onboardingContentFor, proposalLive, scriptedLine, threadCopyFor, type ActivityLevel, type FoodRef, type MealAnalysis, type MealLogged, type MealUpdated, type PhotoEvent } from "@eait/shared";
import { configDefaults, type Config } from "../config.ts";
import { openRouterPorts } from "../llm/openrouter.ts";
import { demoPorts } from "../llm/demo.ts";
import { LeanSchema, widen } from "../llm/lean.ts";
import type { AnalyzedMeal, CorrectedMeal, LlmCallMetric, LlmPorts, TextInput } from "../llm/port.ts";
import { GatewayRefusal } from "../llm/port.ts";
import { memoryStore } from "../store.memory.ts";
import type { Store } from "../store.ts";
import { dateMinus, emptyHealthDay, localDate, localTime } from "@eait/shared";
import { fakePush } from "../push/fake.ts";
import { logMail } from "../mail/log.ts";
import { LANGS, LANGS_READY } from "@eait/shared";
import { dietsOf, medicalOptionsOf } from "@eait/shared";
import { charge } from "./caps.ts";
import { ALERT_EVERY_MS, alertProviderCredit } from "./alert.ts";
import { redeemReferral } from "./referral.ts";
import { modelCopy } from "./model-copy.ts";
import {
  appendLines, applyCorrection, attachPhotos, cancelPendingMeal, chatHistory, confirmPendingMeal, day, drainJobs, editMeal, handleText,
  logNumbersMeal, logPhotoMeal, patchProfile, photoJob, profileView, queuePhoto, queueMealUpdate, removePhotoJob, reanalyzeMeal, redateMeal, startJobs, stepApplies, week, type EngineDeps,
} from "./index.ts";
import { MAX_DAY_OFFSET } from "../llm/port.ts";

const CONFIG: Config = {
  ...configDefaults(),
  port: 0, databaseUrl: "memory://test",
  llmProvider: "demo", llmModel: "demo", llmApiKey: "unused",
  // Most tests chain several analyses on one account; the sample rule has its own describe.
  appleAudiences: ["com.eait.fit.ios"], googleAudiences: ["test.apps.googleusercontent.com"],
};

let store: Store;
let deps: EngineDeps;

function makeDeps(over: Partial<Config> = {}, llm: LlmPorts = demoPorts()): EngineDeps {
  return { store, config: { ...CONFIG, ...over }, llm, push: fakePush(), mail: logMail() };
}

/** A fully onboarded ANONYMOUS account — a device session alone, sign-in still owed. */
async function onboardAnonymous(over: Record<string, unknown> = {}): Promise<string> {
  const { userId } = await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
  const out = await patchProfile(deps, userId, {
    goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
    target_weight_kg: 65, activity: "some", pace: "steady", country: "de",
    restrictions: [], complete_onboarding: true, ...over,
  });
  if (!out || !out.ok) throw new Error(`onboarding failed: ${JSON.stringify(out)}`);
  return userId;
}

/** A fully onboarded user carrying a real identity. Returns the id. */
async function onboard(over: Record<string, unknown> = {}): Promise<string> {
  const userId = await onboardAnonymous(over);
  await store.addIdentity(userId, "google", "g-" + userId.slice(0, 8));
  return userId;
}

const photo = (bytes = 8) => ({ images: [async () => jpeg(bytes)] });
/** JPEG by magic bytes, which is what the engine now insists on. */
const jpeg = (bytes = 8) => { const b = new Uint8Array(2 + bytes).fill(1); b[0] = 0xff; b[1] = 0xd8; return b; };
/** `ftypheic` — what an iPhone set to High Efficiency captures. */
const heic = () => new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63, 1, 1, 1, 1]);

/** A live entitlement, as the RevenueCat webhook would have written it. Each call is a newer event. */
let eventSeq = 0;
async function entitle(userId: string, expiresInMs = 86_400_000): Promise<void> {
  await store.putEntitlement(userId, {
    expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
    productId: "com.eait.fit.ios.yearly",
    eventAt: new Date(Date.now() + ++eventSeq * 1000).toISOString(),
  });
}

beforeEach(() => {
  store = grantEveryAccount(memoryStore(), 1_000_000);
  deps = makeDeps();
});

describe("onboarding", () => {
  it("refuses every engine call until onboarding completes", async () => {
    const { userId } = await store.upsertDeviceUser("d".repeat(40), "en");
    expect((await logPhotoMeal(deps, userId, photo())).kind).toBe("not-onboarded");
    expect((await handleText(deps, userId, { text: "hi" })).kind).toBe("not-onboarded");
  });

  it("writes each answer, so the question to ask next is derived from the fields", async () => {
    // The conversation picks its next question with `resumeAt` over the PROFILE — never a counter —
    // so what the engine owes it is that a patch lands on exactly the fields it names.
    const { userId } = await store.upsertDeviceUser("e".repeat(40), "en");
    const blank = (await store.getProfile(userId))!;
    expect(blank.goal).toBeNull();

    await patchProfile(deps, userId, { goal: "lose" });
    expect((await store.getProfile(userId))!.goal).toBe("lose");
    expect((await store.getProfile(userId))!.sex).toBeNull();

    await patchProfile(deps, userId, { sex: "male", birth_year: 1988, height_cm: 180 });
    const p = (await store.getProfile(userId))!;
    expect([p.sex, p.birth_year, p.height_cm]).toEqual(["male", 1988, 180]);
    expect(p.weight_kg).toBeNull();
  });

  it("accepts 'other' as a sex", async () => {
    const { userId } = await store.upsertDeviceUser("k".repeat(40), "en");
    const out = await patchProfile(deps, userId, { sex: "other" });
    expect(out!.ok).toBe(true);
    expect((await store.getProfile(userId))!.sex).toBe("other");
  });

  it("stores a legacy activity level migrated rather than refused", async () => {
    // An installed build that still speaks the five-level vocabulary PATCHes "some"; the
    // stored value migrates with the enum (decision 7) instead of bouncing off the validator.
    const { userId } = await store.upsertDeviceUser("m".repeat(40), "en");
    const out = await patchProfile(deps, userId, { activity: "some" as ActivityLevel });
    expect(out!.ok).toBe(true);
    expect((await store.getProfile(userId))!.activity).toBe("some");
    // …and a value from no vocabulary still is refused.
    const junk = await patchProfile(deps, userId, { activity: "olympian" as ActivityLevel });
    expect(junk!.ok).toBe(false);
  });

  it("leaves target weight and pace unset for a maintaining user", async () => {
    const { userId } = await store.upsertDeviceUser("f".repeat(40), "en");
    await patchProfile(deps, userId, {
      goal: "maintain", sex: "male", birth_year: 1988, height_cm: 180, weight_kg: 80,
      activity: "few",
    });
    // `stepApplies` is what drops both questions from the conversation; nothing writes them here.
    const p = (await store.getProfile(userId))!;
    expect(stepApplies("target_weight_kg", p)).toBe(false);
    expect(stepApplies("pace", p)).toBe(false);
    expect(p.target_weight_kg).toBeNull();
    expect(p.pace).toBeNull();
  });

  it("REFUSES a target weight below the healthy BMI band, and says what it would accept", async () => {
    const { userId } = await store.upsertDeviceUser("g".repeat(40), "en");
    await patchProfile(deps, userId, { height_cm: 170 });
    const out = await patchProfile(deps, userId, { target_weight_kg: 42 });
    expect(out!.ok).toBe(false);
    if (!out!.ok) {
      expect(out!.rejected.reason).toBe("target-weight-below-healthy-bmi");
      expect(out!.rejected.minHealthyKg).toBe(54);
    }
    // And it did not write.
    expect((await store.getProfile(userId))!.target_weight_kg).toBeNull();
  });

  it("cannot be slipped past by sending height and target weight in the same patch", async () => {
    const { userId } = await store.upsertDeviceUser("h".repeat(40), "en");
    const out = await patchProfile(deps, userId, { height_cm: 170, target_weight_kg: 42 });
    expect(out!.ok).toBe(false);
  });

  it("refuses an under-16 rather than clamping them to an adult target", async () => {
    const { userId } = await store.upsertDeviceUser("i".repeat(40), "en");
    const out = await patchProfile(deps, userId, { birth_year: new Date().getUTCFullYear() - 14 });
    expect(out!.ok).toBe(false);
    if (!out!.ok) expect(out!.rejected.reason).toBe("age-below-minimum");
  });

  it("derives the year from a typed age with the server's own clock", async () => {
    // The device's clock can sit across a UTC year boundary from the server's; the server is the
    // authority, so the app sends the AGE and the subtraction happens here.
    const { userId } = await store.upsertDeviceUser("j".repeat(40), "en");
    const out = await patchProfile(deps, userId, { age: 36 });
    expect(out!.ok).toBe(true);
    expect((await store.getProfile(userId))!.birth_year).toBe(new Date().getUTCFullYear() - 36);
    const under = await patchProfile(deps, userId, { age: 15 });
    expect(under!.ok).toBe(false);
    if (!under!.ok) expect(under!.rejected.reason).toBe("age-below-minimum");
    const junk = await patchProfile(deps, userId, { age: 36.5 });
    expect(junk!.ok).toBe(false);
  });

  it("drops restriction tags outside the closed vocabulary instead of 422-ing", async () => {
    const userId = await onboard({ restrictions: ["ldl", "wizardry", "kidneys"] });
    expect((await store.getProfile(userId))!.restrictions).toEqual(RESTRICTION_TAGS.filter((t) => t === "ldl" || t === "kidneys"));
  });

  it("will not complete onboarding without a goal and a bodyweight", async () => {
    const { userId } = await store.upsertDeviceUser("j".repeat(40), "en");
    const out = await patchProfile(deps, userId, { sex: "male", complete_onboarding: true });
    expect(out!.ok).toBe(false);
  });

  it("surfaces the floor through the profile view", async () => {
    // A small, older, barely-active woman on the fastest pace — the shape that produced the
    // incumbent's 569kcal review.
    const userId = await onboard({
      sex: "female", birth_year: 1958, height_cm: 152, weight_kg: 48, target_weight_kg: 45,
      activity: "few", pace: "push", goal: "lose",
    });
    const view = (await profileView(deps, userId))!;
    expect(view.targets.kcal).toBe(1200);
    expect(view.basis.floorApplied).toBe(true);
  });

  it("tells the client THIS server's limits, so the two cannot disagree", async () => {
    // Both are env-configured and differ per environment. The app renders as many photo slots as
    // `limits.maxPhotosPerMeal` allows; if it used its own compiled constant instead, a user on an
    // instance with a lower limit would pick photos and only then be refused.
    const userId = await onboard();
    const view = (await profileView(deps, userId))!;
    expect(view.limits.maxPhotosPerMeal).toBe(CONFIG.maxPhotosPerMeal);
    // The bound the message and caption routes refuse over, so a client can say it before a send.
    expect(view.limits.maxTextChars).toBe(MAX_USER_LINE);
    expect(view.limits.maxUploadBytes).toBe(CONFIG.maxUploadBytes);

    // And it tracks the config rather than a constant that happens to match today.
    const tighter = { ...deps, config: { ...CONFIG, maxPhotosPerMeal: 1 } };
    expect((await profileView(tighter, userId))!.limits.maxPhotosPerMeal).toBe(1);
  });

  // The Subscription row's "free trial · day {n}" — `len − trialDaysLeft` (#97, ieat-app#1591).
  // The number is the SERVER's — a client that counted days itself would drift from the reminder
  // day `trialReminder` already sends.
  it("counts the trial's days left on the profile, null the moment the trial is not live", async () => {
    const userId = await onboard();
    expect((await profileView(deps, userId))!.entitlement.trialDaysLeft).toBeNull();
    // Expiry the day after tomorrow in the server's zone: two days are left.
    const expiry = dateMinus(localDate(deps.config.timezone), -2);
    await store.putEntitlement(userId, {
      expiresAt: `${expiry}T12:00:00.000Z`,
      productId: "com.eait.fit.ios.yearly",
      eventAt: new Date().toISOString(),
      trial: true,
    });
    expect((await profileView(deps, userId))!.entitlement.trialDaysLeft).toBe(2);
    // Converted to paid, there is no free trial left to count.
    await store.putEntitlement(userId, {
      expiresAt: dateMinus(localDate(deps.config.timezone), -365) + "T12:00:00.000Z",
      productId: "com.eait.fit.ios.yearly",
      eventAt: new Date(Date.now() + 60_000).toISOString(),
      trial: false,
    });
    expect((await profileView(deps, userId))!.entitlement.trialDaysLeft).toBeNull();
  });

  // The You surface's "Apple Health · connected" row (#97): drawn only while a sync is actually
  // arriving. The signal is a stored health row inside the last seven days — never a flag a
  // client could set for itself.
  it("reports healthConnected from recent health rows, and only recent ones", async () => {
    const userId = await onboard();
    expect((await profileView(deps, userId))!.healthConnected).toBe(false);
    const today = localDate(deps.config.timezone);
    await store.putHealthDays(userId, [{ ...emptyHealthDay(dateMinus(today, 6)), steps: 4000 }]);
    expect((await profileView(deps, userId))!.healthConnected).toBe(true);
    // Eight days back is a stale sync, not a connection.
    const stale = await onboard();
    await store.putHealthDays(stale, [{ ...emptyHealthDay(dateMinus(today, 7)), steps: 4000 }]);
    expect((await profileView(deps, stale))!.healthConnected).toBe(false);
  });

  // The You surface's fact line "32 · 172cm · …" (#97): the age is the SERVER's arithmetic —
  // the same `ageFrom` Mifflin-St Jeor feeds on, on the server's clock. A client doing the year
  // subtraction itself is off by one for the one hour a year the zones disagree.
  it("sends the account's age on the profile, and no invented number without a birth year", async () => {
    // The birth-year CHECK subtracts from UTC's year while the shown age counts the server
    // zone's — the two part for the hour a year the zones disagree (calodex#1503). The clock is
    // pinned mid-year, where both years agree, and the birth years derive from UTC's, the clock
    // the check uses.
    setSystemTime(new Date("2026-06-15T12:00:00Z"));
    try {
      const utcYear = new Date().getUTCFullYear();
      const userId = await onboard({ birth_year: utcYear - 32 });
      expect((await profileView(deps, userId))!.age).toBe(32);
      // The band is the engine's own: what Mifflin-St Jeor refuses is not an age the card may print.
      const young = await onboard({ birth_year: utcYear - 16 });
      expect((await profileView(deps, young))!.age).toBe(16);
      // One year under the minimum is refused, not clamped — both sides of the edge.
      const { userId: kid } = await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
      const under = await patchProfile(deps, kid, { birth_year: utcYear - 15 });
      expect(under!.ok).toBe(false);
      if (!under!.ok) expect(under!.rejected.reason).toBe("age-below-minimum");
      // Cleared is not "unknown age 0": the field goes null and the surface prints nothing.
      const cleared = await patchProfile(deps, userId, { birth_year: null });
      expect(cleared?.ok).toBe(true);
      if (cleared?.ok) expect(cleared.view.age).toBeNull();
      expect((await profileView(deps, userId))!.age).toBeNull();
    } finally {
      setSystemTime();
    }
  });

  it("reports the server's zone year, not UTC's, when the two disagree", async () => {
    // A fixed clock can fake New Year only through the zone: at a UTC instant one hour into
    // January, a server at +13 is already a year ahead of UTC — and so is the age.
    const ahead = { ...deps, config: { ...CONFIG, timezone: "Pacific/Kiritimati" } };
    const utcYear = new Date().getUTCFullYear();
    const localYear = Number(localDate("Pacific/Kiritimati").slice(0, 4));
    const userId = await onboard({ birth_year: utcYear - 32 });
    expect((await profileView(ahead, userId))!.age).toBe(32 + (localYear - utcYear));
  });

  it("sends the coach's name in the account's language, because the Lingui table cannot reach a bundle", async () => {
    const userId = await onboard();
    const view = (await profileView(deps, userId))!;
    expect(view.coachName).toBe(threadCopyFor(view.profile.lang).coach.name);
  });

  it("answers hasLoggedMeal over the whole diary, not the marking window (#92)", async () => {
    const userId = await onboard();
    expect((await profileView(deps, userId))!.hasLoggedMeal).toBe(false);
    const res = await logPhotoMeal(deps, userId, photo());
    if (!isMeal(res)) throw new Error("expected a meal");
    expect((await profileView(deps, userId))!.hasLoggedMeal).toBe(true);
  });

  // The "Support eait" row (#200): operator variables, SENT on the profile the way `limits` is —
  // the same bundle serves hosts that take no donations, so all three null is the default and no
  // link is drawn.
  it("sends the configured donation links on the profile — all null while none are set", async () => {
    const userId = await onboard();
    expect((await profileView(deps, userId))!.donate)
      .toEqual({ github: null, kofi: null, buyMeACoffee: null });
    const d = { ...deps, config: { ...CONFIG,
      donateKofiUrl: "https://ko-fi.com/kirmalyshev",
      donateGithubUrl: "https://github.com/sponsors/kirmalyshev" } };
    expect((await profileView(d, userId))!.donate).toEqual({
      github: "https://github.com/sponsors/kirmalyshev",
      kofi: "https://ko-fi.com/kirmalyshev",
      buyMeACoffee: null,
    });
  });
});

describe("photo logging", () => {
  it("logs a meal and returns totals for its own date", async () => {
    const userId = await onboard();
    const res = await logPhotoMeal(deps, userId, photo());
    expect(res.kind).toBe("logged");
    if (!isMeal(res)) throw new Error("expected a meal");
    expect(res.analysis.items.length).toBeGreaterThan(0);
    expect(res.totals.kcal).toBe(res.analysis.kcal);
    expect(res.date).toBe(localDate("Europe/Berlin"));
  });

  // ieat-app#3422. The model's own answer is kept per analysis, and the row gets its meal link
  // once the meal exists. The demo port hands over the same JSON it returns — a fake may be
  // poorer than the real thing, never different in a way a test can see.
  it("keeps the model's raw answer, linked to the meal it made", async () => {
    const userId = await onboard();
    const res = await logPhotoMeal(deps, userId, photo());
    if (!isMeal(res)) throw new Error("expected a meal");
    const rows = await store.adminRecognitions({});
    expect(rows.length).toBe(1);
    expect(rows[0]!.mealId).toBe(res.mealId);
    expect(rows[0]!.promptKey).toBe("analysis");
    const detail = await store.adminRecognition(rows[0]!.id);
    // The raw text is the model's own output; the items are the PREPARED ones — what the parse
    // and grounding kept, so the review sits the two beside each other.
    expect(JSON.parse(detail!.raw!)).toMatchObject({ isFood: true });
    expect(detail!.items.length).toBeGreaterThan(0);
    expect(detail!.meal?.date).toBe(res.date);
  });

  it("keeps a refused read's answer too — the review is for where the model was wrong", async () => {
    const llm: LlmPorts = {
      ...demoPorts(),
      analyzePhoto: async (input) => {
        const answer = { isFood: false, items: [], kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0 };
        input.onRaw?.({ text: JSON.stringify(answer), modelServed: "fake/model", promptKey: "analysis", promptVersion: null });
        return { ...answer, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0, confidence: "high", notes: "a cat" } as AnalyzedMeal;
      },
    };
    const userId = await onboard();
    expect((await logPhotoMeal(makeDeps({}, llm), userId, photo())).kind).toBe("not-food");
    const rows = await store.adminRecognitions({});
    expect(rows.length).toBe(1);
    expect(rows[0]!.mealId).toBeNull();
    expect(rows[0]!.model).toBe("fake/model");
  });

  // A step AFTER the model answered can still kill the turn — the read is recorded before it,
  // rather than lost with the answer. The malformed items stand in for any post-answer throw.
  it("keeps the read when the turn dies after the model answered", async () => {
    const llm: LlmPorts = {
      ...demoPorts(),
      analyzePhoto: async () => ({ isFood: true, items: null, kcal: 42, protein_g: 0, carbs_g: 0,
        fat_g: 0, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0, confidence: "high",
        notes: "" }) as unknown as AnalyzedMeal,
    };
    const userId = await onboard();
    await expect(logPhotoMeal(makeDeps({}, llm), userId, photo())).rejects.toThrow();
    const rows = await store.adminRecognitions({});
    expect(rows.length).toBe(1);
    expect(rows[0]!.mealId).toBeNull();
    expect(rows[0]!.kcal).toBe(42);
  });

  it("returns not-food without writing anything", async () => {
    const llm: LlmPorts = {
      ...demoPorts(),
      analyzePhoto: async () => ({
        isFood: false, items: [], kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, satfat_g: 0,
        fiber_g: 0, sugar_g: 0, sodium_mg: 0, verdicts: {}, confidence: "high",
        notes: "a cat",
      }),
    };
    const userId = await onboard();
    const res = await logPhotoMeal(makeDeps({}, llm), userId, photo());
    expect(res.kind).toBe("not-food");
    expect((await day(deps, userId))!.meals).toHaveLength(0);
  });

  it("turns an analyzer failure into a refusal, never an exception", async () => {
    const llm: LlmPorts = {
      ...demoPorts(),
      analyzePhoto: async () => { throw new Error("upstream exploded"); },
    };
    const userId = await onboard();
    expect((await logPhotoMeal(makeDeps({}, llm), userId, photo())).kind).toBe("analysis-failed");
  });

  it("refuses HEIC before anything is charged, so the next JPEG still goes through", async () => {
    const userId = await onboard();
    const d = makeDeps();
    expect((await logPhotoMeal(d, userId, { images: [async () => heic()] })).kind).toBe("unsupported-image");
    expect((await logPhotoMeal(d, userId, { images: [async () => jpeg(), async () => heic()] })).kind).toBe("unsupported-image");
    expect(await store.countUserAnalyses(userId)).toBe(0);
    expect((await logPhotoMeal(d, userId, photo())).kind).toBe("logged");
  });

  it("charges the cap even when the model call fails", async () => {
    // A cap that only counts successes is a cap a retry loop walks straight through.
    const llm: LlmPorts = {
      ...demoPorts(),
      analyzePhoto: async () => { throw new Error("nope"); },
    };
    const d = makeDeps({}, llm);
    const userId = await onboard();
    await logPhotoMeal(d, userId, photo());
    expect(await store.countUserPhotos(userId, localDate("Europe/Berlin"))).toBe(1);
  });

  it("never reads image bytes when the cap already refused", async () => {
    const userId = await onboard();
    await store.setFreeAnalyses(userId, null);
    const d = makeDeps();

    let read = false;
    const res = await logPhotoMeal(d, userId, {
      images: [async () => { read = true; return new Uint8Array(4); }],
    });
    expect(res.kind).toBe("subscription-required");
    expect(read).toBe(false); // thunks exist precisely for this
  });

  it("refuses an unpaid account with no sign-in identity for subscription, before the charge", async () => {
    // Anonymous is judged like any other account: no live entitlement and no grant is
    // `subscription-required`, photo AND text, with nothing charged.
    const userId = await onboardAnonymous();
    await store.setFreeAnalyses(userId, null);
    expect(await store.countUserAnalyses(userId)).toBe(0);
    expect(await logPhotoMeal(deps, userId, photo())).toEqual({ kind: "subscription-required" });
    expect((await handleText(deps, userId, { text: "two eggs and toast" })).kind).toBe("subscription-required");
    expect(await store.countUserAnalyses(userId)).toBe(0);
  });

  it("lets a NON-PAYING anonymous account spend the admin's grant like any other account", async () => {
    const userId = await onboardAnonymous();
    await store.setFreeAnalyses(userId, 1);
    expect((await logPhotoMeal(deps, userId, photo())).kind).toBe("logged");
    expect(await logPhotoMeal(deps, userId, photo())).toEqual({ kind: "subscription-required" });
  });

  it("lets a PAYING anonymous account analyse — purchase can come before sign-in (ieat-app#3202)", async () => {
    // Sign-in is optional, so a payer may stay anonymous — and must not be refused what they just
    // bought (App Review 3.1.2(a)). Photo and text alike, and the model-free logs (`checkFreeLog`).
    const userId = await onboardAnonymous();
    await entitle(userId);
    const d = makeDeps({ paidDailyPhotoCap: 2 });
    expect((await logPhotoMeal(d, userId, photo())).kind).toBe("logged");
    expect((await handleText(d, userId, { text: "two eggs and toast" })).kind).toBe("proposed");
    expect((await logNumbersMeal(d, userId, { name: "an apple", kcal: 95, protein_g: 0, fat_g: 0, carbs_g: 25 })).kind).toBe("logged");
    // The entitlement buys the bigger daily photo cap, not no cap: the third photo is refused.
    expect((await logPhotoMeal(d, userId, photo())).kind).toBe("logged");
    expect(await logPhotoMeal(d, userId, photo())).toEqual({ kind: "cap-exceeded", scope: "user" });
  });

  it("refuses an anonymous account for subscription again once its subscription has LAPSED", async () => {
    const userId = await onboardAnonymous();
    await store.setFreeAnalyses(userId, null);
    await entitle(userId, -1000);
    expect(await logPhotoMeal(deps, userId, photo())).toEqual({ kind: "subscription-required" });
    expect(await store.countUserAnalyses(userId)).toBe(0);
  });

  it("lets a REFERRAL week open the gate anonymously too — the week is the same live tier", async () => {
    // `entitlementFor`'s one answer covers the referral week beside the subscription: a friend who
    // redeems a code before signing in gets the week they were given, at the paid tier the profile
    // reports to them.
    const referrer = await onboard();
    const userId = await onboardAnonymous();
    await redeemReferral(deps, userId, (await store.referralOf(referrer))!.code);
    expect((await logPhotoMeal(deps, userId, photo())).kind).toBe("logged");
  });

  it("gives an entitled account the paid daily cap, photos only", async () => {
    const userId = await onboard();
    await entitle(userId);
    const d = makeDeps({ paidDailyPhotoCap: 2 });
    await logPhotoMeal(d, userId, photo());
    await logPhotoMeal(d, userId, photo());
    expect(await logPhotoMeal(d, userId, photo())).toEqual({ kind: "cap-exceeded", scope: "user" });
    // A question is not a photo: the paid cap is a photo allowance, chat still answers.
    expect((await handleText(d, userId, { text: "how much protein so far?" })).kind).not.toBe("cap-exceeded");
  });

  it("hints at correction, and says so louder when confidence is low", async () => {
    const userId = await onboard();
    const low: LlmPorts = {
      ...demoPorts(),
      analyzePhoto: async (i) => ({ ...(await demoPorts().analyzePhoto(i)), confidence: "low" }),
    };
    const res = await logPhotoMeal(makeDeps({}, low), userId, photo());
    if (!isMeal(res) || res.kind !== "logged") throw new Error("expected logged");
    expect(res.hint).toBe("lowConfidence");
  });
});

// ONE closed question, and only AFTER the estimate is on screen. The model is never allowed to
// withhold the numbers for something it would rather know first, so this is a continuation of a
// card the user already has — which is also why every condition below is about whether asking
// could possibly help, not about whether the model wanted to.
describe("the question after the card", () => {
  const QUESTION = { text: "Cooked in oil, or dry?", options: ["In oil", "Dry"] };

  /** An analyzer that asks on every plate. `over` bends one field of the answer. */
  const asks = (over: Partial<AnalyzedMeal> = {}): LlmPorts => ({
    ...demoPorts(),
    analyzePhoto: async (i) => ({
      ...(await demoPorts().analyzePhoto(i)), confidence: "low", question: QUESTION, ...over,
    }),
  });

  /** Log one photo past the account's first, and hand back what the second answered. */
  async function second(d: EngineDeps, userId: string) {
    await logPhotoMeal(d, userId, photo(4));
    const res = await logPhotoMeal(d, userId, photo(8));
    if (!isMeal(res) || res.kind !== "logged") throw new Error(`expected logged, got ${res.kind}`);
    return res;
  }

  it("asks it, stores it on the meal, and puts it in the thread under the card", async () => {
    const userId = await onboard();
    const d = makeDeps({}, asks());
    const res = await second(d, userId);
    expect(res.question).toEqual(QUESTION);
    // On the ROW, because the answer arrives as a separate turn and has to find the question again.
    expect((await store.getMeal(userId, res.mealId))!.question).toEqual(QUESTION);
    // Last in the thread, right after this meal's card — nothing sits between them, because
    // #1066 retired the day's-standing line. The estimate is delivered before it is queried.
    const { entries } = await chatHistory(d, userId, { limit: 10 });
    const last = entries[entries.length - 1]!;
    const beforeIt = entries[entries.length - 2]!;
    expect(last).toMatchObject({ role: "assistant", kind: "text", text: QUESTION.text, speaker: "gabie" });
    expect(beforeIt).toMatchObject({ role: "assistant", kind: "meal", mealId: res.mealId });
  });

  it("says nothing on the account's first meal", async () => {
    // The first card is the introduction — it carries the first verdict, and a question on top
    // of that is an interrogation before the product has shown what it does.
    const userId = await onboard();
    const d = makeDeps({}, asks());
    const res = await logPhotoMeal(d, userId, photo());
    if (!isMeal(res) || res.kind !== "logged") throw new Error("expected logged");
    expect(res.question).toBeUndefined();
    expect((await store.getMeal(userId, res.mealId))!.question).toBeNull();
    expect((await chatHistory(d, userId, { limit: 10 })).entries.some((e) => "text" in e && e.text === QUESTION.text)).toBe(false);
  });

  it("asks a medium-confidence question too — the question itself is the uncertainty signal", async () => {
    // #4628: a look-alike is capped at medium, and suppressing the question there asks nothing.
    // A raw high with a question reaches here as the same medium through `prepareAnalysis`.
    for (const confidence of ["low", "medium", "high"] as const) {
      const userId = await onboard();
      const res = await second(makeDeps({}, asks({ confidence })), userId);
      expect(res.question).toEqual(QUESTION);
    }
  });

  it("normalizes the question and its options before either becomes a line", async () => {
    // Model prose, on its way into the thread and back out into a later prompt. Same sink as every
    // other free text this app puts in front of a model.
    const userId = await onboard();
    const llm = asks({ question: { text: `Two "plates"?\nOr one?`, options: [`  In "oil" `, "Dry"] } });
    const res = await second(makeDeps({}, llm), userId);
    expect(res.question).toEqual({ text: "Two 'plates'? Or one?", options: ["In 'oil'", "Dry"] });
  });

  /** An analyzer that asks, plus a router that answers whatever it is given and keeps its input. */
  function watched(seen: TextInput[]): LlmPorts {
    return {
      ...asks(),
      routeText: async (i) => { seen.push(i); return { intent: "answer" }; },
    };
  }

  it("frames the turn that answers it — and only that turn", async () => {
    // THE FRAMING IS THE DANGEROUS HALF. "The user's message is the answer; treat it as a
    // correction" standing over every later message would turn "how much protein have I had
    // today?" into a silent edit of their lunch. A chip sends its option verbatim, so the message
    // being one of the options IS the test — case and stray whitespace aside.
    const userId = await onboard();
    const seen: TextInput[] = [];
    const d = makeDeps({}, watched(seen));
    const res = await second(d, userId);
    await handleText(d, userId, { text: "how much protein have I had today?", focusMealId: res.mealId });
    expect(seen[0]!.question).toBeUndefined();
    // Unanswered, so it still stands: a message that was not the answer must not spend it either.
    expect((await store.getMeal(userId, res.mealId))!.question).toEqual(QUESTION);

    await handleText(d, userId, { text: "  IN   OIL ", focusMealId: res.mealId });
    expect(seen[1]!.question).toEqual(QUESTION);
  });

  it("spends the question on the framed turn, whatever the router made of it", async () => {
    // The intent must not decide this. `editMeal` clears it on a correction, but a chip answer the
    // router read as a plain answer would otherwise leave the framing standing for good.
    const userId = await onboard();
    const seen: TextInput[] = [];
    const d = makeDeps({}, watched(seen));
    const res = await second(d, userId);
    expect((await handleText(d, userId, { text: "Dry", focusMealId: res.mealId })).kind).toBe("answered");
    expect((await store.getMeal(userId, res.mealId))!.question).toBeNull();
    // And the turn after it is an ordinary turn again.
    await handleText(d, userId, { text: "In oil", focusMealId: res.mealId });
    expect(seen[1]!.question).toBeUndefined();
  });

  it("clears the question once a correction lands, so it is asked exactly once", async () => {
    const userId = await onboard();
    const d = makeDeps({}, asks());
    const res = await second(d, userId);
    // The demo router reads "half" as a correction, which is `applyCorrection` — the same write a
    // manual edit makes, which is why one `question: null` in `editMeal` covers both. Not an
    // option, so nothing framed it; the write that changed the numbers is what spent it.
    expect((await handleText(d, userId, { text: "half of that", focusMealId: res.mealId })).kind).toBe("updated");
    expect((await store.getMeal(userId, res.mealId))!.question).toBeNull();
  });
});

// No free tier and no sample (ieat-app#2364): every analysis — photo, library or typed — is refused
// until the RevenueCat webhook has written an entitlement. The sheet in the app renders this
// refusal; it never decides it.
describe("the paywall", () => {
  let paid: EngineDeps;
  beforeEach(() => { paid = makeDeps(); });
  // An account as production creates it: the test store grants every account (`dev/grant.ts`).
  const unpaid = async (): Promise<string> => {
    const userId = await onboard();
    await store.setFreeAnalyses(userId, null);
    return userId;
  };

  it("refuses every analysis of an unentitled account, photo and typed alike, before charging", async () => {
    const userId = await unpaid();
    expect(await logPhotoMeal(paid, userId, photo())).toEqual({ kind: "subscription-required" });
    expect(await handleText(paid, userId, { text: "chicken rice bowl" })).toEqual({ kind: "subscription-required" });
    expect(await store.countUserAnalyses(userId)).toBe(0);
  });

  it("lets every account in when a self-hoster switched the paywall off", async () => {
    const userId = await unpaid();
    const free = makeDeps({ paywall: false });
    expect((await logPhotoMeal(free, userId, photo())).kind).toBe("logged");
    expect((await profileView(free, userId))!.limits.subscriptionRequired).toBe(false);
  });

  it("lets an account a development store created log meals, through the admin's own grant", async () => {
    const userId = await onboard();
    expect(await store.getFreeAnalyses(userId)).toBe(1_000_000);
    expect((await logPhotoMeal(paid, userId, photo())).kind).toBe("logged");
  });

  // Kirill (ieat-app#2364): no default sample, but the admin may grant one account N analyses.
  it("lets a granted account spend exactly its grant, and reports freeAnalysesLeft on the profile", async () => {
    const userId = await onboard();
    await store.setFreeAnalyses(userId, 2);
    expect((await profileView(paid, userId))!.limits).toMatchObject({ subscriptionRequired: false, freeAnalysesLeft: 2 });
    expect((await logPhotoMeal(paid, userId, photo())).kind).toBe("logged");
    expect((await profileView(paid, userId))!.limits).toMatchObject({ subscriptionRequired: false, freeAnalysesLeft: 1 });
    expect((await handleText(paid, userId, { text: "two eggs on toast" })).kind).not.toBe("subscription-required");
    expect((await profileView(paid, userId))!.limits).toMatchObject({ subscriptionRequired: true, freeAnalysesLeft: 0 });
    expect(await logPhotoMeal(paid, userId, photo())).toEqual({ kind: "subscription-required" });
  });

  // #3942: config.freeAnalyses gives unentitled accounts N free analyses (max of config, admin grant, T1 arm).
  it("honours EAIT__BACKEND__FREE_ANALYSES (3rd allowed, 4th refused) and sends freeAnalysesLeft (#3942)", async () => {
    const userId = await unpaid();
    const withThree = makeDeps({ freeAnalyses: 3 });
    expect((await profileView(withThree, userId))!.limits).toMatchObject({ subscriptionRequired: false, freeAnalysesLeft: 3 });
    expect((await logPhotoMeal(withThree, userId, photo())).kind).toBe("logged");
    expect((await profileView(withThree, userId))!.limits).toMatchObject({ subscriptionRequired: false, freeAnalysesLeft: 2 });
    expect((await logPhotoMeal(withThree, userId, photo())).kind).toBe("logged");
    expect((await profileView(withThree, userId))!.limits).toMatchObject({ subscriptionRequired: false, freeAnalysesLeft: 1 });
    expect((await logPhotoMeal(withThree, userId, photo())).kind).toBe("logged");
    expect((await profileView(withThree, userId))!.limits).toMatchObject({ subscriptionRequired: true, freeAnalysesLeft: 0 });
    expect(await logPhotoMeal(withThree, userId, photo())).toEqual({ kind: "subscription-required" });
    expect(await store.countUserAnalyses(userId)).toBe(3);
  });

  it("takes the largest of config freeAnalyses and admin grant, never sums them (#3942)", async () => {
    const userId = await unpaid();
    const withThree = makeDeps({ freeAnalyses: 3 });
    await store.setFreeAnalyses(userId, 1);
    expect((await profileView(withThree, userId))!.limits.freeAnalysesLeft).toBe(3);
    await store.setFreeAnalyses(userId, 5);
    expect((await profileView(withThree, userId))!.limits.freeAnalysesLeft).toBe(5);
    // Entitled accounts and paywall-off instances report 0 freeAnalysesLeft.
    await entitle(userId);
    expect((await profileView(withThree, userId))!.limits).toMatchObject({ subscriptionRequired: false, freeAnalysesLeft: 0 });
    const paywallOff = makeDeps({ paywall: false, freeAnalyses: 3 });
    const unentitled = await unpaid();
    expect((await profileView(paywallOff, unentitled))!.limits).toMatchObject({ subscriptionRequired: false, freeAnalysesLeft: 0 });
  });

  it("opens the account once an entitlement is written, and closes it again when it lapses", async () => {
    const userId = await unpaid();
    expect(await logPhotoMeal(paid, userId, photo())).toEqual({ kind: "subscription-required" });
    await entitle(userId);
    expect((await logPhotoMeal(paid, userId, photo())).kind).toBe("logged");
    await entitle(userId, -1000);
    expect(await logPhotoMeal(paid, userId, photo())).toEqual({ kind: "subscription-required" });
  });

  it("tells the app a subscription ENDED, so it can ask to resubscribe rather than to subscribe", async () => {
    const userId = await onboard();
    // Never bought: the ask is "subscribe".
    expect((await profileView(paid, userId))!.entitlement.lapsed).toBe(false);
    await entitle(userId);
    expect((await profileView(paid, userId))!.entitlement.lapsed).toBe(false);
    // Bought, and over — `expiresAt` is blanked by then, so this is the only thing that says so.
    await entitle(userId, -1000);
    const view = (await profileView(paid, userId))!;
    expect(view.entitlement).toMatchObject({ active: false, expiresAt: null, lapsed: true });
  });

  // Issue #32: an expired OpenRouter balance answered 402 seconds after onboarding. A gateway
  // refusal generated nothing and was billed nothing, so the charge is given back.
  it("gives the analysis back when the gateway refused before generating anything", async () => {
    const refused = makeDeps({}, {
      ...demoPorts(),
      analyzePhoto: async () => { throw new GatewayRefusal(402, "llm http 402: out of credits"); },
      routeText: async () => { throw new GatewayRefusal(503, "llm http 503: no provider"); },
    });
    const userId = await onboard();
    expect((await logPhotoMeal(refused, userId, photo())).kind).toBe("provider-down");
    expect((await handleText(refused, userId, { text: "two eggs on toast" })).kind).toBe("analysis-failed");
    expect(await store.countUserAnalyses(userId)).toBe(0);
  });

  it("marks analysis-failed retryable only for a refunded 429/503", async () => {
    const userId = await onboard();
    const failing = (e: Error) => makeDeps({}, { ...demoPorts(), analyzePhoto: async () => { throw e; } });
    expect(await logPhotoMeal(failing(new GatewayRefusal(429, "llm http 429")), userId, photo())).toEqual({ kind: "analysis-failed", retryable: true });
    expect(await logPhotoMeal(failing(new GatewayRefusal(503, "llm http 503")), userId, photo())).toEqual({ kind: "analysis-failed", retryable: true });
    expect(await logPhotoMeal(failing(new GatewayRefusal(402, "llm http 402")), userId, photo())).toEqual({ kind: "provider-down" });
    expect(await logPhotoMeal(failing(new Error("llm timeout after 60000 ms")), userId, photo())).toEqual({ kind: "analysis-failed" });
  });

  // A timeout may have been billed, so the charge stays and the day's count still sees it.
  it("keeps a timed-out analysis charged", async () => {
    const slow = makeDeps({}, {
      ...demoPorts(),
      analyzePhoto: async () => { throw new Error("llm timeout after 60000 ms"); },
      routeText: async () => { throw new Error("llm timeout after 60000 ms"); },
    });
    const userId = await onboard();
    expect((await logPhotoMeal(slow, userId, photo())).kind).toBe("analysis-failed");
    expect((await handleText(slow, userId, { text: "two eggs on toast" })).kind).toBe("analysis-failed");
    const m = await store.adminMetrics({ days: 1, today: localDate(slow.config.timezone), timezone: slow.config.timezone });
    expect(m.days[0]?.analyses).toBeGreaterThanOrEqual(2);
  });

  it("still words the failure when the refund itself cannot be written", async () => {
    // The refund runs inside the catch that turns a failed analysis into a refusal the screen can
    // word. A store that cannot delete must not escalate that into a 500 — the app would show
    // "couldn't reach eait" over an upstream that answered — and must not eat the log line either.
    const brokenStore: Store = {
      ...store,
      undoAnalysis: async () => { throw new Error("delete failed"); },
    };
    const refused: EngineDeps = {
      ...makeDeps({}, {
        ...demoPorts(),
        analyzePhoto: async () => { throw new GatewayRefusal(402, "llm http 402: out of credits"); },
      }),
      store: brokenStore,
    };
    const userId = await onboard();
    const today = localDate(refused.config.timezone);
    const spentOn = async () => (await store.adminMetrics({ days: 1, today, timezone: refused.config.timezone })).days[0]?.analyses ?? 0;
    const before = await spentOn();
    expect((await logPhotoMeal(refused, userId, photo())).kind).toBe("analysis-failed");
    // Nothing was given back, so the CHARGE stands — the safe direction when the store is broken.
    expect(await spentOn()).toBe(before + 1);
  });

  it("tells the app whether it is refused, beside the entitlement", async () => {
    const userId = await unpaid();
    expect((await profileView(paid, userId))!.limits.subscriptionRequired).toBe(true);
    await store.setFreeAnalyses(userId, 5);
    expect((await profileView(paid, userId))!.limits.subscriptionRequired).toBe(false);
    await store.setFreeAnalyses(userId, null);
    await entitle(userId);
    const view = (await profileView(paid, userId))!;
    expect(view.limits.subscriptionRequired).toBe(false);
    expect(view.limits.dailyPhotoCap).toBe(paid.config.paidDailyPhotoCap);
  });

  // Sign-in is optional. `identityOwed` stays on the response for shipped builds, but no
  // anonymous account is flagged into a sign-in ask anymore.
  it("never flags identityOwed on an anonymous account, even while its entitlement lives", async () => {
    const { userId } = await store.upsertDeviceUser(crypto.randomUUID(), "en");
    await patchProfile(deps, userId, {
      goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
      target_weight_kg: 65, activity: "some", pace: "steady", country: "de",
      restrictions: [], complete_onboarding: true,
    });
    // Anonymous and unpaid: nothing is owed, whatever the paywall would say about logging.
    expect((await profileView(paid, userId))!.limits.identityOwed).toBe(false);
    // The purchase lands first; the flag stays false because sign-in is not owed.
    await entitle(userId);
    expect((await profileView(paid, userId))!.limits.identityOwed).toBe(false);
    // A linked identity changes nothing about the flag.
    await store.addIdentity(userId, "apple", "a-" + userId.slice(0, 8));
    expect((await profileView(paid, userId))!.limits.identityOwed).toBe(false);
  });

  it("never flags identityOwed on a signed-in account, paying or not", async () => {
    const userId = await unpaid();
    expect((await profileView(paid, userId))!.limits.identityOwed).toBe(false);
    await entitle(userId);
    expect((await profileView(paid, userId))!.limits.identityOwed).toBe(false);
  });
});

describe("profile free text", () => {
  it("refuses the medical free text past its bound, on the server too", async () => {
    const userId = await onboard();
    const out = await patchProfile(deps, userId, { medical_limitations: "x".repeat(MAX_PROFILE_TEXT + 1) });
    expect(out && !out.ok && out.rejected.field).toBe("medical_limitations");
    const ok = await patchProfile(deps, userId, { medical_limitations: "x".repeat(MAX_PROFILE_TEXT) });
    expect(ok && ok.ok).toBe(true);
  });

  it("refuses a non-string in the medical free text: a body is a cast, not a validation", async () => {
    const userId = await onboard();
    const shaped = await patchProfile(deps, userId, { medical_limitations: ["x".repeat(5000)] as unknown as string });
    expect(shaped && !shaped.ok && shaped.rejected.field).toBe("medical_limitations");
    const cleared = await patchProfile(deps, userId, { medical_limitations: null });
    expect(cleared && cleared.ok).toBe(true);
  });

  it("refuses a non-number where a number belongs, and a non-array of restrictions", async () => {
    const userId = await onboard();
    const field = async (req: Record<string, unknown>) => {
      const out = await patchProfile(deps, userId, req as never);
      return out && !out.ok ? out.rejected.field : "accepted";
    };
    // NaN passes both sides of a range check; these must be refused, not stored or thrown on.
    expect(await field({ height_cm: "abc" })).toBe("height_cm");
    expect(await field({ target_weight_kg: {} })).toBe("target_weight_kg");
    expect(await field({ country: 5 })).toBe("country");
    expect(await field({ country: "x".repeat(65) })).toBe("country");
    expect(await field({ restrictions: "vegan" })).toBe("restrictions");
  });

  it("stores restrictions as the closed vocabulary's subset: deduped, canonical order, bounded", async () => {
    const userId = await onboard({ restrictions: ["kidneys", "ldl", "kidneys", ...Array.from({ length: 1000 }, () => "ldl")] });
    expect((await store.getProfile(userId))!.restrictions).toEqual(RESTRICTION_TAGS.filter((t) => t === "ldl" || t === "kidneys"));
  });

  // The v2 write views (#82): the client sends diet and medical, never the array. The server
  // rewrites exactly the tags each view owns and leaves every other entry alone.
  it("writes diet as a set swap: several picks survive, balanced clears, ldl untouched", async () => {
    const userId = await onboard({ restrictions: ["vegan", "ldl"] });
    await patchProfile(deps, userId, { diet: ["pescatarian", "vegetarian"] });
    expect((await store.getProfile(userId))!.restrictions).toEqual(["ldl", "pescatarian", "vegetarian"]);
    // And `balanced` removes the view's whole tag set.
    await patchProfile(deps, userId, { diet: ["balanced"] });
    expect((await store.getProfile(userId))!.restrictions).toEqual(["ldl"]);
  });

  it("keeps accepting one diet from an installed older client", async () => {
    const userId = await onboard({ restrictions: ["vegan"] });
    expect((await patchProfile(deps, userId, { diet: "pescatarian" }))?.ok).toBe(true);
    expect((await store.getProfile(userId))!.restrictions).toEqual(["pescatarian"]);
  });

  it("writes medical as a set swap: [] clears all three, the diet survives", async () => {
    const userId = await onboard({ restrictions: ["vegan", "kidneys", "ldl"] });
    await patchProfile(deps, userId, { medical: [] });
    expect((await store.getProfile(userId))!.restrictions).toEqual(["vegan"]);
  });

  it("a medical patch from the profile editor leaves a multi-diet set intact", async () => {
    const userId = await onboard({ restrictions: [] });
    await patchProfile(deps, userId, { diet: ["mediterranean", "vegetarian"] });
    const out = await patchProfile(deps, userId, { medical: ["lowsugar"], medical_limitations: "Gout" });
    expect(out?.ok).toBe(true);
    expect(dietsOf((await store.getProfile(userId))!.restrictions)).toEqual(["mediterranean", "vegetarian"]);
    expect(medicalOptionsOf((await store.getProfile(userId))!.restrictions)).toEqual(["lowsugar"]);
  });

  it("the profile editor's one PATCH swaps diet and medical together, neither overwrites the other", async () => {
    const userId = await onboard({ restrictions: ["vegan", "kidneys"] });
    const out = await patchProfile(deps, userId, { diet: ["mediterranean", "pescatarian"], medical: ["ldl"] });
    expect(out?.ok).toBe(true);
    const r = (await store.getProfile(userId))!.restrictions;
    expect(dietsOf(r)).toEqual(["mediterranean", "pescatarian"]);
    expect(medicalOptionsOf(r)).toEqual(["ldl"]);
  });

  it("balanced is the empty set only alone: picked with vegan, vegan is stored", async () => {
    const userId = await onboard({ restrictions: [] });
    await patchProfile(deps, userId, { diet: ["balanced", "vegan"] });
    expect(dietsOf((await store.getProfile(userId))!.restrictions)).toEqual(["vegan"]);
  });

  it("an id the admin has since removed may stay or go, and never blocks the patch", async () => {
    const userId = await onboard({ restrictions: ["ldl"] });
    await store.patchProfile(userId, { restrictions: ["ldl", "med_gone"] }); // stored when the admin still listed it
    expect((await patchProfile(deps, userId, { medical: ["med_gone", "kidneys"] }))?.ok).toBe(true);
    expect(medicalOptionsOf((await store.getProfile(userId))!.restrictions)).toEqual(["kidneys", "med_gone"]);
    expect((await patchProfile(deps, userId, { medical: ["constructor"] } as never))?.ok).toBe(false);
  });

  it("accepts a medical id from the experiment arm the user holds, as that arm showed it", async () => {
    const userId = await onboard({ restrictions: [] });
    const arm = structuredClone(DEFAULT_ONBOARDING_CONTENT);
    arm.version = 77;
    arm.screens.find((s) => s.id === "medical")!.options!.med_arm_only = { label: "Arm only" };
    const id = crypto.randomUUID();
    await store.putOnboardingExperiment({
      id, lang: "en", status: "draft", rules: {}, created_by: userId, created_at: new Date().toISOString(),
      started_at: null, stopped_at: null, revision: 1,
      variants: [{ control: true, weight: 0, content: structuredClone(DEFAULT_ONBOARDING_CONTENT) }, { weight: 1, content: arm }],
    } as never);
    await store.startOnboardingExperiment(id);
    await store.putOnboardingAssignment(userId, id, 77);
    expect((await patchProfile(deps, userId, { medical: ["med_arm_only"] }))?.ok).toBe(true);
    const other = await onboard({ restrictions: [] });
    expect((await patchProfile(deps, other, { medical: ["med_arm_only"] }))?.ok).toBe(false);
  });

  it("an older client's restrictions patch keeps the admin medical ids it cannot know", async () => {
    const userId = await onboard({ restrictions: ["ldl"] });
    await store.patchProfile(userId, { restrictions: ["ldl", "med_gone"] }); // stored when the admin still listed it
    await patchProfile(deps, userId, { restrictions: ["vegan"] });
    expect((await store.getProfile(userId))!.restrictions).toEqual(["vegan", "med_gone"]);
  });

  it("stores the admin medical choices and own text in one patch, and refuses unknown ids", async () => {
    const userId = await onboard({ restrictions: ["vegan", "ldl"] });
    const content = structuredClone(DEFAULT_ONBOARDING_CONTENT);
    content.screens.find((s) => s.id === "medical")!.options!.med_migraine = { label: "Migraine" };
    await store.putOnboardingContent("en", content, content.version);
    const out = await patchProfile(deps, userId, {
      medical: ["med_bp", "med_joints", "med_migraine"], medical_limitations: "Lactose intolerance",
    });
    expect(out?.ok).toBe(true);
    expect((await store.getProfile(userId))!.restrictions).toEqual(["vegan", "med_bp", "med_joints", "med_migraine"]);
    expect((await store.getProfile(userId))!.medical_limitations).toBe("Lactose intolerance");
    const bad = await patchProfile(deps, userId, { medical: ["med_unknown"] });
    expect(bad && !bad.ok ? bad.rejected.field : "accepted").toBe("medical");
  });

  it("refuses a PATCH that mixes the raw array with a view of it, as ambiguous", async () => {
    const userId = await onboard({ restrictions: ["vegan"] });
    const out = await patchProfile(deps, userId, { restrictions: ["kidneys"], diet: "vegan" } as never);
    expect(out && !out.ok ? out.rejected.field : "accepted").toBe("restrictions");
    expect((await store.getProfile(userId))!.restrictions).toEqual(["vegan"]);
  });

  it("stores the struggle picks in vocabulary order, and [] is not null", async () => {
    const userId = await onboard({ restrictions: [] });
    await patchProfile(deps, userId, { struggles: ["ideas", "busy"] });
    expect((await store.getProfile(userId))!.struggles).toEqual(["busy", "ideas"]);
    await patchProfile(deps, userId, { struggles: [] });
    expect((await store.getProfile(userId))!.struggles).toEqual([]);
  });
});

describe("verdict gating", () => {
  it("emits no medical verdict for a user who declared none", async () => {
    const userId = await onboard({ restrictions: [] });
    const res = await logPhotoMeal(deps, userId, photo());
    if (!isMeal(res)) throw new Error("expected a meal");
    expect(res.analysis.verdicts.ldl).toBeUndefined();
    expect(res.analysis.verdicts.kidneys).toBeUndefined();
    expect(res.analysis.verdicts.weight).toBeDefined();
  });

  it("emits only the declared dimension", async () => {
    const userId = await onboard({ restrictions: ["ldl"] });
    const res = await logPhotoMeal(deps, userId, photo());
    if (!isMeal(res)) throw new Error("expected a meal");
    expect(res.analysis.verdicts.ldl).toBeDefined();
    expect(res.analysis.verdicts.kidneys).toBeUndefined();
  });

  it("ignores verdicts the analyzer tried to author", async () => {
    const llm: LlmPorts = {
      ...demoPorts(),
      analyzePhoto: async (i) => ({
        ...(await demoPorts().analyzePhoto(i)),
        // A model doing what eait observed models doing in production.
        verdicts: { weight: "good", ldl: "good", kidneys: "good" },
      }),
    };
    const userId = await onboard({ restrictions: [] });
    const res = await logPhotoMeal(makeDeps({}, llm), userId, photo());
    if (!isMeal(res)) throw new Error("expected a meal");
    expect(res.analysis.verdicts).toEqual({ weight: res.analysis.verdicts.weight! });
  });
});

// The items are the working the model showed. A total that disagrees loudly with them is a card
// whose rows add up to one number under a header saying another — and the diary agrees with the
// header, so the whole day is wrong from a plate the user could see was right.
describe("reconciling what the model answered", () => {
  /** Itemised correctly, then totalled as something else. The rows come to 557kcal. */
  const DISAGREEING: AnalyzedMeal = {
    isFood: true,
    items: [
      { name: "Basmati rice", grams: 200, kcal: 260, protein_g: 5, carbs_g: 56, fat_g: 0.6, kcal_per_100g: 130 },
      { name: "Grilled chicken", grams: 180, kcal: 297, protein_g: 56, carbs_g: 0, fat_g: 6.5, kcal_per_100g: 165 },
    ],
    kcal: 1100, protein_g: 90, carbs_g: 120, fat_g: 40,
    satfat_g: 4, fiber_g: 3, sugar_g: 2, sodium_mg: 500,
    confidence: "high", notes: "",
  };

  it("stores a photo meal at the sum of its items, and says it is less sure", async () => {
    const llm: LlmPorts = { ...demoPorts(), analyzePhoto: async () => DISAGREEING };
    const userId = await onboard();
    const res = await logPhotoMeal(makeDeps({}, llm), userId, photo());
    if (res.kind !== "logged") throw new Error("expected logged");
    expect(res.analysis.kcal).toBe(557);
    expect(res.analysis.protein_g).toBe(61);
    // The row the diary reads, not just the one the camera drew.
    expect((await store.getMeal(userId, res.mealId))!.kcal).toBe(557);
    expect(res.analysis.confidence).toBe("medium");
  });

  it("proposes a typed meal at the sum of its items", async () => {
    const llm: LlmPorts = {
      ...demoPorts(),
      routeText: async () => ({ intent: "meal", analysis: DISAGREEING, dayOffset: 0 }),
    };
    const userId = await onboard();
    const res = await handleText(makeDeps({}, llm), userId, { text: "rice and chicken" });
    if (res.kind !== "proposed") throw new Error("expected proposed");
    expect(res.analysis.kcal).toBe(557);
  });

  it("leaves a demo correction alone when its items carry no numbers to sum", async () => {
    // `--demo`'s correction maps over the STORED items, so an item that never carried a kcal comes
    // back without one. Summed as zero, halving a 320kcal soup would delete its calories instead.
    const bare: LlmPorts = {
      ...demoPorts(),
      analyzePhoto: async () => ({ ...DISAGREEING, items: [{ name: "Soup", grams: 400 }], kcal: 320 }),
    };
    const userId = await onboard();
    const first = await logPhotoMeal(makeDeps({}, bare), userId, photo());
    if (first.kind !== "logged") throw new Error("expected logged");
    expect(first.analysis.kcal).toBe(320);

    const res = await handleText(deps, userId, { text: "half that", focusMealId: first.mealId });
    if (res.kind !== "updated") throw new Error("expected updated");
    expect(res.analysis.kcal).toBe(160);
  });

  it("applies a correction at the sum of its items", async () => {
    // The plate is DISAGREEING's own, so the corrected answer covers every stored item — an item
    // it dropped would be kept instead (calodex#1224), and the sum would be over a larger plate.
    const llm: LlmPorts = {
      ...demoPorts(),
      analyzePhoto: async () => DISAGREEING,
      routeText: async () => ({ intent: "correction", analysis: DISAGREEING }),
    };
    const d = makeDeps({}, llm);
    const userId = await onboard();
    const first = await logPhotoMeal(d, userId, photo());
    if (first.kind !== "logged") throw new Error("expected logged");
    const res = await handleText(d, userId, { text: "half that", focusMealId: first.mealId });
    if (res.kind !== "updated") throw new Error("expected updated");
    expect(res.analysis.kcal).toBe(557);
    expect((await store.getMeal(userId, first.mealId))!.kcal).toBe(557);
  });

  it("a correction that changes nothing still ends the thread on an assistant row (calodex_app#4630)", async () => {
    // The prod shape: intent `correction`, the user row written, no assistant row at all — the
    // change line computes null when the corrected meal carries the same numbers, and the cap
    // lines have nothing to say, so the turn kept the words and nothing else.
    const SAME: AnalyzedMeal = {
      isFood: true,
      items: [
        { name: "Basmati rice", name_en: "basmati rice", grams: 200, kcal: 260, protein_g: 5, carbs_g: 56, fat_g: 0.6, kcal_per_100g: 130 },
        { name: "Grilled chicken", name_en: "grilled chicken", grams: 180, kcal: 297, protein_g: 56, carbs_g: 0, fat_g: 6.5, kcal_per_100g: 165 },
      ],
      kcal: 557, protein_g: 61, carbs_g: 56, fat_g: 7.1,
      satfat_g: 2, fiber_g: 3, sugar_g: 2, sodium_mg: 300,
      confidence: "high", notes: "",
    };
    const llm: LlmPorts = {
      ...demoPorts(),
      analyzePhoto: async () => SAME,
      routeText: async () => ({ intent: "correction", analysis: SAME }),
    };
    const d = makeDeps({}, llm);
    const userId = await onboard();
    const first = await logPhotoMeal(d, userId, photo());
    if (first.kind !== "logged") throw new Error("expected logged");
    const res = await handleText(d, userId, { text: "it was chicken, not fish", focusMealId: first.mealId });
    if (res.kind !== "updated") throw new Error(`expected updated, got ${res.kind}`);
    const { entries } = await chatHistory(d, userId, { limit: 20 });
    const last = entries[entries.length - 1]!;
    expect(last).toMatchObject({ role: "assistant", kind: "text" });
    // And it says what happened and asks one thing — never a silent turn.
    expect("text" in last && last.text).toBe(scriptedLine("correction-no-change", "en"));
  });
});

// When the routing call fails, nobody has said whether the words are a new meal or a correction
// (calodex#1244). The analysis fired beside it reads "the rice was 200 g" as a plate of rice, and
// offering that after the rice was logged counts it twice. The REAL port runs here, over a fetch
// that cuts the routing reply at its cap, because the fault was in what the two decide together.
describe("a routing call that fails (calodex#1244)", () => {
  const RICE: AnalyzedMeal = {
    isFood: true,
    items: [{ name: "Rice", name_en: "white rice, cooked", grams: 200, kcal: 224, protein_g: 4.6, carbs_g: 49, fat_g: 0.4, kcal_per_100g: 112 }],
    kcal: 224, protein_g: 4.6, carbs_g: 49, fat_g: 0.4, satfat_g: 0.1, fiber_g: 0.6, sugar_g: 0.1, sodium_mg: 2,
    confidence: "high", notes: "",
  };
  const cut = () => makeDeps({}, openRouterPorts({
    apiKey: "test-key-not-a-secret", model: "m", chatModel: "c", baseUrl: "https://example.invalid/v1/chat/completions",
    timeoutMs: 5000, maxTokens: 16_000, routeMaxTokens: 400,
    fetchImpl: (async (_url: string, init: RequestInit) => {
      const route = JSON.parse(String(init.body)).response_format.json_schema.name === "route";
      return new Response(JSON.stringify({ choices: [{
        finish_reason: route ? "length" : "stop",
        message: { content: route ? '{"intent":"correction","analysis":{"isFood":tr' : JSON.stringify(RICE) },
      }] }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch,
  }));

  it("never offers a possible correction as a new meal: the turn fails, writes nothing, and can be sent again", async () => {
    const userId = await onboard();
    await logPhotoMeal(deps, userId, photo());
    const before = await store.mealsForDate(userId, localDate(CONFIG.timezone));
    expect(await handleText(cut(), userId, { text: "the rice was 200 g", clientId: crypto.randomUUID() })).toEqual({ kind: "analysis-failed" });
    expect(await store.pendingsFor(userId)).toEqual([]);
    expect(await store.mealsForDate(userId, localDate(CONFIG.timezone))).toEqual(before);
    // The resend, under the new id a client gives it, is a turn of its own.
    expect((await handleText(deps, userId, { text: "two eggs and toast", clientId: crypto.randomUUID() })).kind).toBe("proposed");
  });

  it("nor when the meal the thread shows is not today's — a correction typed after midnight", async () => {
    const userId = await onboard();
    const logged = await logPhotoMeal(deps, userId, photo());
    if (logged.kind !== "logged") throw new Error(logged.kind);
    await store.updateMeal(userId, logged.mealId, { date: dateMinus(localDate(CONFIG.timezone), 1) });
    expect(await store.mealsForDate(userId, localDate(CONFIG.timezone))).toEqual([]);
    expect((await handleText(cut(), userId, { text: "the rice was 200 g" })).kind).toBe("analysis-failed");
    expect(await store.pendingsFor(userId)).toEqual([]);
  });

  it("still offers the typed meal when there is nothing it could correct (calodex#1225)", async () => {
    const userId = await onboard();
    expect((await handleText(cut(), userId, { text: "a bowl of rice, 200 g" })).kind).toBe("proposed");
  });

  it("still offers it on a turn that may only propose a new meal, whatever is logged", async () => {
    const userId = await onboard();
    await logPhotoMeal(deps, userId, photo());
    expect((await handleText(cut(), userId, { text: "a bowl of rice, 200 g", newMealOnly: true })).kind).toBe("proposed");
  });
});

// An amount for one food is not a removal of the others (calodex#1224). The correction call
// answers the whole corrected plate — and a model that returns only the item the words named had
// that answer written over the meal whole: "the rice was 200 g" turned 693 kcal into 240, the
// other three foods gone from the diary. The fix is positional: each returned item names the
// logged item it corrects (`from_index`), each logged item the words took off goes in
// `removed_item_indexes`, and a stored item the answer neither claims nor lists is KEPT.
describe("a correction that re-emits less than the plate (calodex#1224)", () => {
  const SALMON = { name: "Salmon", name_en: "salmon", grams: 150, kcal: 285, protein_g: 33, carbs_g: 0, fat_g: 16, kcal_per_100g: 190 };
  const RICE = { name: "White rice", name_en: "white rice", grams: 220, kcal: 264, protein_g: 5, carbs_g: 58, fat_g: 0.7, kcal_per_100g: 120 };
  const BROCCOLI = { name: "Broccoli", name_en: "broccoli", grams: 180, kcal: 54, protein_g: 5, carbs_g: 11, fat_g: 0.6, kcal_per_100g: 30 };
  const OIL = { name: "Olive oil", name_en: "olive oil", grams: 10, kcal: 90, protein_g: 0, carbs_g: 0, fat_g: 10, kcal_per_100g: 900 };
  const PLATE: AnalyzedMeal = {
    isFood: true,
    items: [SALMON, RICE, BROCCOLI, OIL],
    kcal: 693, protein_g: 43, carbs_g: 69, fat_g: 27.3,
    satfat_g: 4, fiber_g: 6, sugar_g: 2, sodium_mg: 120,
    confidence: "high", notes: "",
  };
  /** The answer the production call returned: the item the words named, alone — and a lone
   *  item's micros, which must never stand in for the meal's. */
  const RICE_ONLY: AnalyzedMeal = {
    ...PLATE,
    items: [{ ...RICE, grams: 200, kcal: 240, protein_g: 5, carbs_g: 56, fat_g: 0.6 }],
    kcal: 240, protein_g: 5, carbs_g: 56, fat_g: 0.6,
    satfat_g: 0.2, fiber_g: 0.6, sugar_g: 0.1, sodium_mg: 30,
  };
  const correcting = (analysis: CorrectedMeal): LlmPorts => ({
    ...demoPorts(),
    analyzePhoto: async () => PLATE,
    routeText: async () => ({ intent: "correction", analysis }),
  });
  /** The plate logged, and the correction the issue describes applied over it. */
  async function logged(d: EngineDeps, userId: string) {
    const res = await logPhotoMeal(d, userId, photo());
    if (!isMeal(res) || res.kind !== "logged") throw new Error(`expected logged, got ${res.kind}`);
    return res;
  }

  for (const change of [{ sodium_mg: 693 }, { notes: "edited during the turn" }]) {
    it(`refuses a router-picked correction after a concurrent ${Object.keys(change)[0]} edit (calodex_app#2720)`, async () => {
      const userId = await onboard();
      const d = makeDeps({}, correcting(RICE_ONLY));
      const first = await logged(d, userId);
      const during = makeDeps({}, {
        ...correcting(RICE_ONLY),
        routeText: async () => {
          if (change.sodium_mg !== undefined) await editMeal(d, userId, first.mealId, { sodium_mg: change.sodium_mg });
          else await store.updateMeal(userId, first.mealId, { notes: change.notes });
          return { intent: "correction", mealIndex: 0, analysis: RICE_ONLY };
        },
      });
      expect((await handleText(during, userId, { text: "the rice was 200 g" })).kind).toBe("meal-changed");
      expect(await store.getMeal(userId, first.mealId)).toMatchObject({ ...change, kcal: 693, items: first.analysis.items });
    });
  }

  it("keeps the items a one-item correction does not name — 'the rice was 200 g'", async () => {
    const d = makeDeps({}, correcting(RICE_ONLY));
    const userId = await onboard();
    const first = await logged(d, userId);
    expect(first.analysis.kcal).toBe(693);

    const res = await handleText(d, userId, { text: "the rice was 200 g", focusMealId: first.mealId });
    if (res.kind !== "updated") throw new Error(`expected updated, got ${res.kind}`);
    const meal = (await store.getMeal(userId, first.mealId))!;
    expect(meal.items.map((i) => i.name)).toEqual(["Salmon", "White rice", "Broccoli", "Olive oil"]);
    expect(meal.items[1]!.grams).toBe(200);
    // 285 + 240 + 54 + 90 — the rice moved, nothing left the plate.
    expect(meal.kcal).toBe(669);
    // The answer's own micros described only the rice; the kept items' share is the stored figure
    // scaled by the kcal move — the same estimate `editMeal` makes of an items-only patch.
    expect(meal.sodium_mg).toBe(115.8); // 120 × 669/693
    expect(meal.fiber_g).toBe(5.8); // 6 × 669/693
  });

  it("keeps them over an offer still standing too", async () => {
    // The pending path is a second way in: "Wrong? Just say so" amends the proposal itself, and a
    // rice-only answer there emptied the offer the same way.
    let turn = 0;
    const llm: LlmPorts = {
      ...demoPorts(),
      routeText: async () => ++turn === 1
        ? { intent: "meal", analysis: PLATE, dayOffset: 0 }
        : { intent: "correction", analysis: RICE_ONLY },
    };
    const d = makeDeps({}, llm);
    const userId = await onboard();
    const proposed = await handleText(d, userId, { text: "salmon, rice, broccoli and olive oil" });
    if (proposed.kind !== "proposed") throw new Error(`expected proposed, got ${proposed.kind}`);

    const res = await handleText(d, userId, { text: "the rice was 200 g" });
    if (res.kind !== "proposed") throw new Error(`expected proposed, got ${res.kind}`);
    expect(res.analysis.items.map((i) => i.name)).toEqual(["Salmon", "White rice", "Broccoli", "Olive oil"]);
    expect(res.analysis.kcal).toBe(669);
  });

  it("applies a clear whole-meal total to the stored plate, including kept foods", async () => {
    const userId = await onboard();
    const d = makeDeps({}, correcting({ ...PLATE, items: [RICE], statedTotalKcal: 500 }));
    const first = await logged(d, userId);
    const out = await handleText(d, userId, { text: "the whole meal was 500 kcal", focusMealId: first.mealId });
    if (out.kind !== "updated") throw new Error(out.kind);
    const written = (await store.getMeal(userId, first.mealId))!;
    expect(written.items.map(i => i.kcal)).toEqual([206, 190, 39, 65]);
    expect(written.kcal).toBe(500);
    expect(written.sodium_mg).toBe(86.6);
    expect(out.totals.kcal).toBe(500);
  });

  it("accepts a removal alone on a router-picked meal and refuses to empty it", async () => {
    const userId = await onboard();
    const d = makeDeps({}, correcting(RICE_ONLY));
    const meal = await logged(d, userId);
    const remove = (indices: number[]) => handleText(makeDeps({}, {
      ...correcting(RICE_ONLY),
      routeText: async () => ({ intent: "correction", mealIndex: 0,
        analysis: { ...PLATE, items: [], removed_item_indexes: indices } }),
    }), userId, { text: "no oil" });
    expect((await remove([3])).kind).toBe("updated");
    const after = await store.getMealVersioned(userId, meal.mealId);
    expect(after?.kcal).toBe(603);
    expect((await remove([0, 1, 2])).kind).toBe("analysis-failed");
    expect(await store.getMealVersioned(userId, meal.mealId)).toEqual(after);
  });

  it("refuses conflicting duplicate weights without rewriting a proposal", async () => {
    const userId = await onboard();
    const d = makeDeps({}, { ...demoPorts(), routeText: async () => ({ intent: "meal", analysis: PLATE, dayOffset: 0 }) });
    const first = await handleText(d, userId, { text: "salmon and rice" });
    if (first.kind !== "proposed") throw new Error(first.kind);
    const before = await store.getPending(userId, first.pendingId);
    const row = { ...RICE, from_index: 1 };
    const conflict = makeDeps({}, correcting({ ...PLATE, items: [row, { ...row, grams: 200 }] }));
    expect((await handleText(conflict, userId, { text: "less rice" })).kind).toBe("analysis-failed");
    expect(await store.getPending(userId, first.pendingId)).toEqual(before);
  });

  it("refuses a contradictory keyed row without rewriting the meal", async () => {
    const userId = await onboard();
    const d = makeDeps({}, correcting({ ...PLATE, items: [{ ...RICE, grams: 200, from_index: 2 }] }));
    const first = await logged(d, userId);
    const before = await store.getMealVersioned(userId, first.mealId);
    expect((await handleText(d, userId, { text: "the rice was 200 g", focusMealId: first.mealId })).kind).toBe("analysis-failed");
    expect(await store.getMealVersioned(userId, first.mealId)).toEqual(before);
  });

  it("drops an item only when the answer says it was removed", async () => {
    // The answer keys the removal by position: "no broccoli" lands broccoli in
    // `removed_item_indexes`, and that list is the whole warrant for a drop — never the answer's
    // own brevity.
    const d = makeDeps({}, correcting({ ...PLATE, items: [SALMON, RICE, OIL], kcal: 639, removed_item_indexes: [2] }));
    const userId = await onboard();
    const first = await logged(d, userId);
    const res = await handleText(d, userId, { text: "no broccoli", focusMealId: first.mealId });
    if (res.kind !== "updated") throw new Error(`expected updated, got ${res.kind}`);
    expect(res.analysis.items.map((i) => i.name)).toEqual(["Salmon", "White rice", "Olive oil"]);
    expect(res.analysis.kcal).toBe(639);
  });

  it("keeps an item the answer forgot without claiming it removed", async () => {
    // Same words, answer not keyed: the person said "no broccoli" but the model's reply never
    // declared the removal — so the plate it returned replaces nothing and the item stays.
    // An answer cannot take food off a meal it does not name by position.
    const d = makeDeps({}, correcting({ ...PLATE, items: [SALMON, RICE, OIL], kcal: 639 }));
    const userId = await onboard();
    const first = await logged(d, userId);
    const res = await handleText(d, userId, { text: "no broccoli", focusMealId: first.mealId });
    if (res.kind !== "updated") throw new Error(`expected updated, got ${res.kind}`);
    expect(res.analysis.items.map((i) => i.name)).toEqual(["Salmon", "White rice", "Broccoli", "Olive oil"]);
  });

  it("replaces by position, so a renamed item swaps rather than duplicating", async () => {
    // "It was chicken, not salmon": name matching could never land this — the foods share no
    // name — so the old merge kept the salmon AND appended the chicken. `from_index: 0` keys the
    // new row to the salmon's slot.
    const CHICKEN: CorrectedMeal = {
      ...PLATE,
      items: [{ name: "Chicken breast", name_en: "chicken breast", grams: 150, kcal: 248,
        protein_g: 35, carbs_g: 0, fat_g: 11, kcal_per_100g: 165, from_index: 0 }],
      kcal: 248, protein_g: 35, carbs_g: 0, fat_g: 11,
    };
    const d = makeDeps({}, correcting(CHICKEN));
    const userId = await onboard();
    const first = await logged(d, userId);
    const res = await handleText(d, userId, { text: "it was chicken, not salmon", focusMealId: first.mealId });
    if (res.kind !== "updated") throw new Error(`expected updated, got ${res.kind}`);
    const meal = (await store.getMeal(userId, first.mealId))!;
    expect(meal.items.map((i) => i.name)).toEqual(["Chicken breast", "White rice", "Broccoli", "Olive oil"]);
    expect(meal.kcal).toBe(656); // 248 + 264 + 54 + 90 — salmon's slot went to the chicken.
  });

  it("replaces the zeros an old lean write left on the four micros (#1363)", async () => {
    // A meal written while the lean schema still hardcoded the four carries 0s. A correction
    // that re-keys every item leaves nothing kept, so the answer's own figures land — the stored
    // zeros scaled by the kcal move is only the estimate for a KEPT row's share.
    const ZEROS: AnalyzedMeal = { ...PLATE, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0 };
    const ALL_KEYED: CorrectedMeal = {
      ...PLATE,
      items: PLATE.items.map((it, i) => ({ ...it, from_index: i })),
    };
    const d = makeDeps({}, { ...demoPorts(), analyzePhoto: async () => ZEROS,
      routeText: async () => ({ intent: "correction" as const, analysis: ALL_KEYED }) });
    const userId = await onboard();
    const first = await logged(d, userId);
    expect(await store.getMeal(userId, first.mealId)).toMatchObject({ satfat_g: 0, sodium_mg: 0 });

    const res = await handleText(d, userId, { text: "it was that plate", focusMealId: first.mealId });
    if (res.kind !== "updated") throw new Error(`expected updated, got ${res.kind}`);
    expect(await store.getMeal(userId, first.mealId)).toMatchObject({
      satfat_g: 4, fiber_g: 6, sugar_g: 2, sodium_mg: 120,
    });
  });

  it("keys a correction to the right item when two share a name", async () => {
    // Rice AND fried rice on one plate, "the fried rice was 50 g": a first-match name merge handed
    // the answer to the plain rice and deleted the fried one. `from_index: 1` says which.
    const TWO_RICES: AnalyzedMeal = {
      ...PLATE,
      items: [
        { name: "Rice", name_en: "white rice", grams: 200, kcal: 240, protein_g: 4, carbs_g: 56, fat_g: 0.6, kcal_per_100g: 120 },
        { name: "Fried rice", name_en: "fried rice", grams: 300, kcal: 450, protein_g: 9, carbs_g: 60, fat_g: 18, kcal_per_100g: 150 },
      ],
      kcal: 690,
    };
    const FRIED_FIFTY: CorrectedMeal = {
      ...TWO_RICES,
      items: [{ ...TWO_RICES.items[1]!, grams: 50, kcal: 75, protein_g: 1.5, carbs_g: 10, fat_g: 3, from_index: 1 }],
      kcal: 75,
    };
    const d = makeDeps({}, { ...demoPorts(), analyzePhoto: async () => TWO_RICES,
      routeText: async () => ({ intent: "correction" as const, analysis: FRIED_FIFTY }) });
    const userId = await onboard();
    const res0 = await logPhotoMeal(d, userId, photo());
    if (!isMeal(res0) || res0.kind !== "logged") throw new Error(`expected logged, got ${res0.kind}`);
    const res = await handleText(d, userId, { text: "the fried rice was 50 g", focusMealId: res0.mealId });
    if (res.kind !== "updated") throw new Error(`expected updated, got ${res.kind}`);
    const meal = (await store.getMeal(userId, res0.mealId))!;
    expect(meal.items.map((i) => i.name)).toEqual(["Rice", "Fried rice"]);
    expect(meal.items[1]!.grams).toBe(50);
    expect(meal.kcal).toBe(315); // 240 + 75 — the plain rice stayed.
  });

  it("lands an UNKEYED row on its exact name before a containing one", async () => {
    // The name fallback, with no from_index to lean on: an unkeyed "Fried rice" used to claim the
    // plain "Rice" — the first row its name tokens contain — and overwrite it. Exact name over the
    // whole plate first; containment only after.
    const TWO_RICES: AnalyzedMeal = {
      ...PLATE,
      items: [
        { name: "Rice", name_en: "white rice", grams: 200, kcal: 240, protein_g: 4, carbs_g: 56, fat_g: 0.6, kcal_per_100g: 120 },
        { name: "Fried rice", name_en: "fried rice", grams: 300, kcal: 450, protein_g: 9, carbs_g: 60, fat_g: 18, kcal_per_100g: 150 },
      ],
      kcal: 690,
    };
    const UNKEYED_FIFTY: CorrectedMeal = {
      ...TWO_RICES,
      items: [{ ...TWO_RICES.items[1]!, grams: 50, kcal: 75, protein_g: 1.5, carbs_g: 10, fat_g: 3 }],
      kcal: 75,
    };
    const d = makeDeps({}, { ...demoPorts(), analyzePhoto: async () => TWO_RICES,
      routeText: async () => ({ intent: "correction" as const, analysis: UNKEYED_FIFTY }) });
    const userId = await onboard();
    const res0 = await logPhotoMeal(d, userId, photo());
    if (!isMeal(res0) || res0.kind !== "logged") throw new Error(`expected logged, got ${res0.kind}`);
    const res = await handleText(d, userId, { text: "the fried rice was 50 g", focusMealId: res0.mealId });
    if (res.kind !== "updated") throw new Error(`expected updated, got ${res.kind}`);
    const meal = (await store.getMeal(userId, res0.mealId))!;
    expect(meal.items.map((i) => i.name)).toEqual(["Rice", "Fried rice"]);
    expect(meal.items[1]!.grams).toBe(50);
    expect(meal.kcal).toBe(315);
  });

  it("still lets an identity correction replace the plate", async () => {
    // "This is laksa" is the prompt's own rule: the answer names the dish and lists every logged
    // item the new identity drops — positions, not brevity, carry the removal.
    const LAKSA: CorrectedMeal = {
      ...PLATE,
      items: [{ name: "Laksa", name_en: "laksa", grams: 400, kcal: 440, protein_g: 20, carbs_g: 40, fat_g: 22, kcal_per_100g: 110, from_index: null }],
      removed_item_indexes: [0, 1, 2, 3],
      kcal: 440, protein_g: 20, carbs_g: 40, fat_g: 22,
    };
    const d = makeDeps({}, correcting(LAKSA));
    const userId = await onboard();
    const first = await logged(d, userId);
    await store.updateMeal(userId, first.mealId, { label: { servings: 2 }, portions: { count: 3 } });
    const res = await handleText(d, userId, { text: "this is laksa", focusMealId: first.mealId });
    if (res.kind !== "updated") throw new Error(`expected updated, got ${res.kind}`);
    expect(res.analysis.items.map((i) => i.name)).toEqual(["Laksa"]);
    expect(res.analysis.kcal).toBe(440);
    expect(await store.getMeal(userId, first.mealId)).toMatchObject({ label: null, portions: null, kcal: 440 });
  });
});

// The repertoire is an IDENTIFICATION prior — the twenty things this person actually eats, handed
// to the model so "rice" can become "the bulgur he has four times a week".
describe("the repertoire", () => {
  const FATTY: AnalyzedMeal = {
    isFood: true,
    items: [
      { name: "Basmati rice", name_en: "basmati rice", grams: 200, kcal: 260, protein_g: 5, carbs_g: 56, fat_g: 0.6, kcal_per_100g: 130 },
      { name: "Olive oil (cooking)", name_en: "cooking oil", grams: 10, kcal: 88, protein_g: 0, carbs_g: 0, fat_g: 10, kcal_per_100g: 884, role: "cooking-fat" },
    ],
    kcal: 348, protein_g: 5, carbs_g: 56, fat_g: 10.6,
    satfat_g: 2, fiber_g: 1, sugar_g: 1, sodium_mg: 200,
    confidence: "high", notes: "",
  };

  it("never offers cooking fat back as something this person eats", async () => {
    // Fat inferred from a sheen is in every meal by construction and in none of them because the
    // user chose it. Fed back as a frequent food it becomes the most-eaten thing on the list, and
    // the prior starts arguing for oil on plates that have none.
    const userId = await onboard();
    await logPhotoMeal(makeDeps({}, { ...demoPorts(), analyzePhoto: async () => FATTY }), userId, photo());

    let seen: readonly string[] | undefined;
    const spy: LlmPorts = {
      ...demoPorts(),
      analyzePhoto: async (i) => { seen = i.repertoire; return FATTY; },
    };
    await logPhotoMeal(makeDeps({}, spy), userId, photo(9));
    expect(seen).toContain("basmati rice");
    expect(seen).not.toContain("cooking oil");
  });

  it("still feeds the prior from rows written while the mark failed open", async () => {
    // #317 — qwen3-vl marked every item on every read it made, and those rows stay stored that
    // way. The read applies the same test `prepareAnalysis` now applies on the write: the mark is
    // believed only where the row's own numbers make the item essentially a fat, so the poisoned
    // rows feed the prior again without a migration.
    const userId = await onboard();
    const { scale: _s, question: _q, ...analysis } = FATTY;
    await store.insertMeal({
      ...analysis, id: crypto.randomUUID(), user_id: userId, ts: new Date().toISOString(),
      date: localDate(CONFIG.timezone), verdicts: {}, healthScore: null, corrected: false,
      model: "test",
      items: FATTY.items.map((i) => ({ ...i, role: "cooking-fat" as const })),
    });

    let seen: readonly string[] | undefined;
    const spy: LlmPorts = {
      ...demoPorts(),
      analyzePhoto: async (i) => { seen = i.repertoire; return FATTY; },
    };
    await logPhotoMeal(makeDeps({}, spy), userId, photo(9));
    expect(seen).toContain("basmati rice");
    expect(seen).not.toContain("cooking oil");
  });
});

// A window under a constant named N must be N days long, and nothing asserted that until now —
// which is exactly how `CONTEXT_DAYS = 7` came to produce eight and `buildRepertoire`'s thirty to
// produce thirty-one. Both feed a prompt: the router's and coach's context, and the analyzer's
// identification prior. The assertion is on the LENGTH rather than on the expression, because the
// expression is the thing that was wrong.
describe("the windows a prompt sees are as long as their constants say", () => {
  /** Days from `since` to `today` inclusive — what "a seven-day window" means to anyone reading it. */
  function windowDays(since: string, today: string): number {
    for (let n = 1; n <= 400; n++) if (dateMinus(today, n - 1) === since) return n;
    throw new Error(`${since} is not within 400 days of ${today}`);
  }

  /** Every `since` the engine asks the store for, in order. */
  function watchTotalsSince(): string[] {
    const seen: string[] = [];
    const real = store.totalsSince.bind(store);
    store.totalsSince = async (userId, since) => { seen.push(since); return real(userId, since); };
    return seen;
  }

  it("hands the router and the coach seven days of context, not eight", async () => {
    const userId = await onboard();
    const seen = watchTotalsSince();
    await handleText(deps, userId, { text: "how much protein have I had today?" });
    // The day's own calories read yesterday; the week the prompt sees is the longest window.
    expect(Math.max(...seen.map((s) => windowDays(s, localDate(CONFIG.timezone))))).toBe(7);
  });

  it("builds the repertoire from thirty days, not thirty-one", async () => {
    const userId = await onboard();
    const seen = watchTotalsSince();
    await logPhotoMeal(deps, userId, photo());
    expect(Math.max(...seen.filter((s) => s > "2000").map((s) => windowDays(s, localDate(CONFIG.timezone))))).toBe(30);
  });
});

// Every edit to an item's grams is a measurement: this person's portion against the model's first
// read of it. Recorded on the way past, summarised as a median, and handed back to the analyzer.
describe("the correction-learned portion prior", () => {
  const PLATE: AnalyzedMeal = {
    isFood: true,
    items: [
      { name: "Basmati rice", name_en: "basmati rice", grams: 100, kcal: 130, protein_g: 2.7, carbs_g: 28, fat_g: 0.3, kcal_per_100g: 130 },
      { name: "Olive oil (cooking)", name_en: "cooking oil", grams: 10, kcal: 88, protein_g: 0, carbs_g: 0, fat_g: 10, kcal_per_100g: 884, role: "cooking-fat" },
    ],
    kcal: 218, protein_g: 2.7, carbs_g: 28, fat_g: 10.3,
    satfat_g: 2, fiber_g: 1, sugar_g: 1, sodium_mg: 200,
    confidence: "high", notes: "",
  };
  const rice = PLATE.items[0]!;
  const oil = PLATE.items[1]!;

  /** That plate, logged. A fixed analysis, so the grams a correction is measured against are known. */
  async function plated(userId: string, bytes = 8) {
    const res = await logPhotoMeal(
      makeDeps({}, { ...demoPorts(), analyzePhoto: async () => PLATE }), userId, photo(bytes));
    if (res.kind !== "logged") throw new Error("expected logged");
    return res;
  }

  it("records the ratio for an item whose grams the user changed", async () => {
    const userId = await onboard();
    const meal = await plated(userId);
    await editMeal(deps, userId, meal.mealId, { items: [{ ...rice, grams: 150 }, oil] });
    // Read at minCount 1: the evidence bar belongs to the prior, not to the recording.
    expect(await store.portionPriors(userId, 1)).toEqual([{ name: "basmati rice", ratio: 1.5, n: 1 }]);
  });

  it("does not train the prior on a cut that offsets a dry catalog row's density (#2189)", async () => {
    const userId = await onboard();
    const dry = { ...rice, name: "Couscous", name_en: "couscous", grams: 180, ref: "usda-sr:1", food: { name: "Couscous, dry", source: "usda-sr" as const, per100: { kcal: 376, protein_g: 12, carbs_g: 77, fat_g: 0.6 }, attribution: [] } };
    const res = await logPhotoMeal(
      makeDeps({}, { ...demoPorts(), analyzePhoto: async () => ({ ...PLATE, items: [dry, oil] }) }), userId, photo(9));
    if (res.kind !== "logged") throw new Error("expected logged");
    await editMeal(deps, userId, res.mealId, { items: [{ ...dry, grams: 80 }, oil] });
    expect(await store.portionPriors(userId, 1)).toEqual([]);
  });

  it("records the cooking fat the user took off, which is the rate worth watching", async () => {
    // Fat inferred from a sheen is the item most often wrong and the one a user is most likely to
    // zero. A prior that never learned that would keep adding it to plates that have none.
    const userId = await onboard();
    const meal = await plated(userId);
    await editMeal(deps, userId, meal.mealId, { items: [rice, { ...oil, grams: 0 }] });
    expect(await store.portionPriors(userId, 1)).toEqual([{ name: "cooking oil", ratio: 0, n: 1 }]);
  });

  it("matches on the display name when an item carries no canonical one", async () => {
    const userId = await onboard();
    const bare: AnalyzedMeal = {
      ...PLATE, items: [{ name: "Soup", grams: 400, kcal: 320, protein_g: 5, carbs_g: 30, fat_g: 10, kcal_per_100g: 80 }],
      kcal: 320, protein_g: 5, carbs_g: 30, fat_g: 10,
    };
    const res = await logPhotoMeal(
      makeDeps({}, { ...demoPorts(), analyzePhoto: async () => bare }), userId, photo());
    if (res.kind !== "logged") throw new Error("expected logged");
    await editMeal(deps, userId, res.mealId, { items: [{ ...bare.items[0]!, grams: 200 }] });
    expect(await store.portionPriors(userId, 1)).toEqual([{ name: "Soup", ratio: 0.5, n: 1 }]);
  });

  it("records nothing for the items an edit left alone", async () => {
    const userId = await onboard();
    const meal = await plated(userId);
    await editMeal(deps, userId, meal.mealId, { items: [{ ...rice, grams: 150 }, oil] });
    expect(await store.portionPriors(userId, 1)).toHaveLength(1);
  });

  it("learns nothing from a natural-language correction, which is another estimator", async () => {
    // "no oil" comes back as a whole re-analysis from the TEXT model, against a plate the PHOTO
    // model read. The oil going to zero is the user; the rice moving 100 -> 115g in the same reply
    // is one estimator disagreeing with the other, and stored as a portion it would teach the
    // prompt to move grams that nobody ever weighed.
    const userId = await onboard();
    const meal = await plated(userId);
    await applyCorrection(deps, userId, meal.mealId, {
      ...PLATE,
      items: [{ ...rice, grams: 115 }, { ...oil, grams: 0 }],
    }, (await store.getMealVersioned(userId, meal.mealId))!.version);
    expect(await store.portionPriors(userId, 1)).toEqual([]);
    // The correction itself still landed.
    expect((await store.getMeal(userId, meal.mealId))!.items[0]!.grams).toBe(115);
  });

  it("records nothing when the edit does not touch the items at all", async () => {
    // The manual editor sends the numbers it changed. A kcal correction says nothing about a
    // portion, and counting it as one would teach the prior from an edit that never weighed
    // anything.
    const userId = await onboard();
    const meal = await plated(userId);
    await editMeal(deps, userId, meal.mealId, { kcal: 300 });
    expect(await store.portionPriors(userId, 1)).toEqual([]);
  });

  it("hands the analyzer what this person's corrections say, once there are enough of them", async () => {
    const userId = await onboard();
    let seen: readonly { name: string; ratio: number; n: number }[] | undefined;
    const spy: LlmPorts = {
      ...demoPorts(),
      analyzePhoto: async (i) => { seen = i.portionPriors; return PLATE; },
    };

    // Two corrections is not yet evidence, and the prompt says nothing about the food.
    for (const bytes of [1, 2]) {
      const meal = await plated(userId, bytes);
      await editMeal(deps, userId, meal.mealId, { items: [{ ...rice, grams: 150 }, oil] });
    }
    await logPhotoMeal(makeDeps({}, spy), userId, photo(3));
    expect(seen).toEqual([]);

    const third = await plated(userId, 4);
    await editMeal(deps, userId, third.mealId, { items: [{ ...rice, grams: 150 }, oil] });
    await logPhotoMeal(makeDeps({}, spy), userId, photo(5));
    expect(seen).toEqual([{ name: "basmati rice", ratio: 1.5, n: 3 }]);
  });

  it("still applies the correction when the measurement cannot be stored", async () => {
    // The edit is what the user asked for; the measurement is what we get out of it. Losing the
    // second must never cost the first.
    const userId = await onboard();
    const meal = await plated(userId);
    const failing = { ...store, recordPortionCorrections: async () => { throw new Error("boom"); } };

    const lines: string[] = [];
    const err = console.error;
    console.error = (...args: unknown[]) => { lines.push(args.join(" ")); };
    let out;
    try {
      out = await editMeal({ ...deps, store: failing }, userId, meal.mealId, {
        items: [{ ...rice, grams: 150 }, oil],
      });
    } finally {
      console.error = err;
    }
    expect(out.kind).toBe("updated");
    expect(lines.join("\n")).toContain("portion correction not recorded");
    expect((await store.getMeal(userId, meal.mealId))!.items[0]!.grams).toBe(150);
  });
});

describe("editing the answer", () => {
  async function logged(userId: string) {
    const res = await logPhotoMeal(deps, userId, photo());
    if (res.kind !== "logged") throw new Error("expected logged");
    return res;
  }

  it("applies a manual edit, flags it corrected, and recomputes totals", async () => {
    const userId = await onboard();
    const meal = await logged(userId);
    const out = await editMeal(deps, userId, meal.mealId, { kcal: 250, protein_g: 12 });
    expect(out.kind).toBe("updated");
    if (out.kind !== "updated") throw new Error("expected updated");
    expect(out.analysis.kcal).toBe(250);
    expect(out.totals.kcal).toBe(250);
    expect(out.via).toBe("manual");
    expect((await store.getMeal(userId, meal.mealId))!.corrected).toBe(true);
  });

  it("recomputes the verdict after an edit rather than leaving a stale one", async () => {
    // The whole reason verdicts are computed and not stored from the model: an edit changes the
    // numbers, and a verdict beside them must change too or it is describing something else.
    const userId = await onboard({ restrictions: ["ldl"] });
    const meal = await logged(userId);
    const before = (await store.getMeal(userId, meal.mealId))!.verdicts.ldl;
    const out = await editMeal(deps, userId, meal.mealId, { satfat_g: 40 });
    if (out.kind !== "updated") throw new Error("expected updated");
    expect(out.analysis.verdicts.ldl).toBe("bad");
    expect(out.analysis.verdicts.ldl).not.toBe(before);
  });

  it("leaves unspecified fields alone", async () => {
    const userId = await onboard();
    const meal = await logged(userId);
    const out = await editMeal(deps, userId, meal.mealId, { kcal: 111 });
    if (out.kind !== "updated") throw new Error("expected updated");
    expect(out.analysis.protein_g).toBe(meal.analysis.protein_g);
  });

  it("derives the totals from an items-only patch — the ingredient editor's write", async () => {
    // The phone's (#960) and web's (#188) editors send `{ items }` alone. Until this test the meal
    // kept the OLD totals on top of the new items; now the items are the truth and the totals are
    // their sum.
    const userId = await onboard();
    const meal = await logged(userId);
    const items = meal.analysis.items.map((i, ix) =>
      ix === 0 ? { ...i, kcal: (i.kcal ?? 0) + 100 } : i);
    const out = await editMeal(deps, userId, meal.mealId, { items });
    if (out.kind !== "updated") throw new Error("expected updated");
    const sum = (f: "kcal" | "protein_g" | "carbs_g" | "fat_g") =>
      items.reduce((s, i) => s + (i[f] ?? 0), 0);
    expect(out.analysis.kcal).toBe(sum("kcal"));
    expect(out.analysis.kcal).toBe(meal.analysis.kcal + 100);
    expect(out.analysis.protein_g).toBeCloseTo(sum("protein_g"), 5);
    expect(out.analysis.carbs_g).toBeCloseTo(sum("carbs_g"), 5);
    expect(out.analysis.fat_g).toBeCloseTo(sum("fat_g"), 5);
    expect((await store.getMeal(userId, meal.mealId))!.kcal).toBe(sum("kcal"));
  });

  it("lets an explicit total beat the derivation, and a field no item reports stands", async () => {
    const userId = await onboard();
    const meal = await logged(userId);
    const items = meal.analysis.items.map((i, ix) =>
      ix === 0 ? { ...i, kcal: (i.kcal ?? 0) + 100 } : i);
    const out = await editMeal(deps, userId, meal.mealId, { items, kcal: 999 });
    if (out.kind !== "updated") throw new Error("expected updated");
    expect(out.analysis.kcal).toBe(999);
  });

  it("scales the item-less macros by the edit's kcal ratio — the verdict follows the plate (#196)", async () => {
    // satfat_g, fiber_g, sugar_g, sodium_mg live on the MEAL, not the items — a grams change used
    // to leave them describing the plate that was. They scale with the kcal the edit produced.
    const userId = await onboard({ restrictions: ["ldl"] });
    const meal = await logged(userId);
    const items = meal.analysis.items.map((i) => ({
      ...i, grams: i.grams * 2, kcal: (i.kcal ?? 0) * 2,
      protein_g: i.protein_g !== undefined ? i.protein_g * 2 : undefined,
      carbs_g: i.carbs_g !== undefined ? i.carbs_g * 2 : undefined,
      fat_g: i.fat_g !== undefined ? i.fat_g * 2 : undefined,
    }));
    const out = await editMeal(deps, userId, meal.mealId, { items });
    if (out.kind !== "updated") throw new Error("expected updated");
    const ratio = out.analysis.kcal / meal.analysis.kcal;
    for (const f of ["satfat_g", "fiber_g", "sugar_g", "sodium_mg"] as const) {
      expect(out.analysis[f], f).toBeCloseTo(meal.analysis[f] * ratio, 1);
    }
    // And the verdict moved with it — this is the rule the scaling exists for.
    expect(out.analysis.verdicts.ldl).not.toBe("good");
  });

  it("a macro only some items report scales rather than counting the silent ones zero (#196)", async () => {
    const userId = await onboard();
    const meal = await logged(userId);
    // One item stops reporting protein — that item's protein is UNKNOWN, not zero: the total
    // tracks the kcal ratio instead of dropping the silent item's share.
    const items = meal.analysis.items.map((i, ix) => {
      const kcal = ix === 0 ? (i.kcal ?? 0) * 2 : i.kcal;
      const row = { ...i, kcal };
      if (ix === 0) delete row.protein_g;
      return row;
    });
    const out = await editMeal(deps, userId, meal.mealId, { items });
    if (out.kind !== "updated") throw new Error("expected updated");
    const ratio = out.analysis.kcal / meal.analysis.kcal;
    expect(out.analysis.protein_g).toBeCloseTo(meal.analysis.protein_g * ratio, 1);
    // NOT the zero-counted sum the items could name.
    const partial = items.reduce((s, i) => s + (i.protein_g ?? 0), 0);
    expect(out.analysis.protein_g).not.toBe(partial);
  });

  it("an explicit capped-nutrient figure still wins over the scaling", async () => {
    const userId = await onboard();
    const meal = await logged(userId);
    const items = meal.analysis.items.map((i) => ({ ...i, kcal: (i.kcal ?? 0) * 2 }));
    const out = await editMeal(deps, userId, meal.mealId, { items, satfat_g: 42 });
    if (out.kind !== "updated") throw new Error("expected updated");
    expect(out.analysis.satfat_g).toBe(42);
  });

  it("scales any meal into one of the portions its recipe makes, and back", async () => {
    const userId = await onboard();
    const meal = await logged(userId);
    const whole = meal.analysis;

    const out = await editMeal(deps, userId, meal.mealId, { portions: 4 });
    if (out.kind !== "updated") throw new Error("expected updated");
    expect(out.analysis.kcal).toBe(Math.round(whole.kcal / 4));
    expect(out.analysis.protein_g).toBeCloseTo(whole.protein_g / 4, 0);
    expect(out.analysis.items[0]!.grams).toBeCloseTo(whole.items[0]!.grams / 4, 1);
    expect(out.totals.kcal).toBe(out.analysis.kcal);
    expect((await store.getMeal(userId, meal.mealId))!.portions).toEqual({ count: 4 });

    const two = await editMeal(deps, userId, meal.mealId, { portions: 2 });
    if (two.kind !== "updated") throw new Error("expected updated");
    expect(two.analysis.kcal).toBe(Math.round(whole.kcal / 2));

    const one = await editMeal(deps, userId, meal.mealId, { portions: 1 });
    if (one.kind !== "updated") throw new Error("expected updated");
    expect(Math.abs(one.analysis.kcal - whole.kcal)).toBeLessThanOrEqual(2);
    expect((await store.getMeal(userId, meal.mealId))!.portions).toBeNull();
  });

  it("leaves the default one portion unchanged and stores no portions metadata", async () => {
    const userId = await onboard();
    const meal = await logged(userId);
    const out = await editMeal(deps, userId, meal.mealId, { portions: 1 });
    if (out.kind !== "updated") throw new Error("expected updated");
    expect(out.analysis.kcal).toBe(meal.analysis.kcal);
    expect(out.analysis.items.map((i) => i.grams)).toEqual(meal.analysis.items.map((i) => i.grams));
    expect((await store.getMeal(userId, meal.mealId))!.portions).toBeNull();
  });

  it("keeps recipe portions independent from label servings", async () => {
    const userId = await onboard();
    const meal = await logged(userId);
    await store.updateMeal(userId, meal.mealId, { label: { servings: 2 } });

    const out = await editMeal(deps, userId, meal.mealId, { portions: 4 });
    if (out.kind !== "updated") throw new Error("expected updated");
    const stored = (await store.getMeal(userId, meal.mealId))!;
    expect(stored.label).toEqual({ servings: 2 });
    expect(stored.portions).toEqual({ count: 4 });
    expect(stored.kcal).toBe(Math.round(meal.analysis.kcal / 4));

    const servings = await editMeal(deps, userId, meal.mealId, { servings: 1 });
    if (servings.kind !== "updated") throw new Error("expected updated");
    expect((await store.getMeal(userId, meal.mealId))!.portions).toEqual({ count: 4 });
  });

  it("cannot edit another user's meal", async () => {
    const a = await onboard();
    const b = await onboard();
    const meal = await logged(a);
    const out = await editMeal(deps, b, meal.mealId, { kcal: 1 });
    // Indistinguishable from a deleted meal — a probe learns nothing about whether it exists.
    expect(out).toEqual({ kind: "target-gone", on: "correction" });
    expect((await store.getMeal(a, meal.mealId))!.kcal).toBe(meal.analysis.kcal);
  });

  it("reports target-gone when the meal was deleted first", async () => {
    const userId = await onboard();
    const out = await editMeal(deps, userId, crypto.randomUUID(), { kcal: 1 });
    expect(out).toEqual({ kind: "target-gone", on: "correction" });
  });

  it("moves a meal by offset — the surface's 'Move to yesterday' (#150)", async () => {
    const userId = await onboard();
    const meal = await logged(userId);
    const yesterday = dateMinus(meal.date, 1);
    const out = await redateMeal(deps, userId, meal.mealId, 1, { thread: true });
    if (out.kind !== "redated") throw new Error("expected redated");
    // The result and the row name the NEW day, and its totals are the day it landed on.
    expect(out.date).toBe(yesterday);
    expect(out.totals.kcal).toBe(meal.analysis.kcal);
    const moved = (await store.getMeal(userId, meal.mealId))!;
    expect(moved.date).toBe(yesterday);
    expect((await store.mealsForDate(userId, meal.date)).map((m) => m.id)).not.toContain(meal.mealId);
    // A move corrects nothing: the numbers and the flag are untouched, and the thread holds the
    // same card a chatted re-date writes.
    expect(moved.corrected).toBe(false);
    expect(moved.kcal).toBe(meal.analysis.kcal);
    const t = await chatHistory(deps, userId, {});
    expect(t.entries.at(-1)).toMatchObject({ role: "assistant", kind: "meal", event: "redated" });
  });

  it("clamps an out-of-range offset to the bound, the same answer the model's misparse gets", async () => {
    const userId = await onboard();
    const meal = await logged(userId);
    const out = await redateMeal(deps, userId, meal.mealId, 99);
    if (out.kind !== "redated") throw new Error("expected redated");
    expect(out.date).toBe(dateMinus(meal.date, MAX_DAY_OFFSET));
    // And nothing below today — a negative offset cannot move a meal into the future.
    const back = await redateMeal(deps, userId, meal.mealId, -3);
    if (back.kind !== "redated") throw new Error("expected redated");
    expect(back.date).toBe(meal.date);
  });

  it("a move reaches only the caller's meal — another account's id is the same not-found", async () => {
    const a = await onboard();
    const b = await onboard();
    const meal = await logged(a);
    const out = await redateMeal(deps, b, meal.mealId, 1);
    // Indistinguishable from a deleted meal — a probe learns nothing about whether it exists.
    expect(out).toEqual({ kind: "target-gone", on: "redate" });
    expect((await store.getMeal(a, meal.mealId))!.date).toBe(meal.date);
  });

  it("applies a natural-language correction through the same write path", async () => {
    const userId = await onboard();
    const meal = await logged(userId);
    const half: MealAnalysis = { ...meal.analysis, kcal: Math.round(meal.analysis.kcal / 2) };
    const out = await applyCorrection(deps, userId, meal.mealId, half, (await store.getMealVersioned(userId, meal.mealId))!.version);
    if (out.kind !== "updated") throw new Error("expected updated");
    expect(out.via).toBe("nl");
    expect(out.analysis.kcal).toBe(half.kcal);
    expect((await store.getMeal(userId, meal.mealId))!.corrected).toBe(true);
  });

  it("rewrites the meal notes with the correction's own notes", async () => {
    const userId = await onboard();
    const meal = await logged(userId);
    const corrected: MealAnalysis = { ...meal.analysis, notes: "Now read as laksa, not the first identification." };
    const out = await applyCorrection(deps, userId, meal.mealId, corrected, (await store.getMealVersioned(userId, meal.mealId))!.version);
    if (out.kind !== "updated") throw new Error("expected updated");
    expect((await store.getMeal(userId, meal.mealId))!.notes).toBe("Now read as laksa, not the first identification.");
  });

  it("clears stale meal notes when the correction has nothing useful to add", async () => {
    const userId = await onboard();
    const meal = await logged(userId);
    const corrected: MealAnalysis = { ...meal.analysis, notes: "" };
    const out = await applyCorrection(deps, userId, meal.mealId, corrected, (await store.getMealVersioned(userId, meal.mealId))!.version);
    if (out.kind !== "updated") throw new Error("expected updated");
    expect((await store.getMeal(userId, meal.mealId))!.notes).toBe("");
  });

  it("routes a correction from chat when a meal is in focus", async () => {
    const userId = await onboard();
    const meal = await logged(userId);
    const res = await handleText(deps, userId, { text: "half that", focusMealId: meal.mealId });
    expect(res.kind).toBe("updated");
    if (res.kind !== "updated") throw new Error("expected updated");
    expect(res.analysis.kcal).toBeLessThan(meal.analysis.kcal);
  });

  it("does not let a focusMealId reach another user's meal", async () => {
    const a = await onboard();
    const b = await onboard();
    const meal = await logged(a);
    // b names a's meal. It resolves to nothing, so no correction is available and the turn
    // degrades to an ordinary answer — a's row is untouched.
    const res = await handleText(deps, b, { text: "half that", focusMealId: meal.mealId });
    expect(res.kind).not.toBe("updated");
    expect((await store.getMeal(a, meal.mealId))!.kcal).toBe(meal.analysis.kcal);
  });
});

describe("chat", () => {
  it("answers a question from the diary without logging anything", async () => {
    const userId = await onboard();
    await logPhotoMeal(deps, userId, photo());
    const res = await handleText(deps, userId, { text: "how much protein have I had?" });
    expect(res.kind).toBe("answered");
    expect((await day(deps, userId))!.meals).toHaveLength(1);
  });

  it("proposes a text meal instead of writing it, and names the date", async () => {
    const userId = await onboard();
    const res = await handleText(deps, userId, { text: "two eggs and toast" });
    expect(res.kind).toBe("proposed");
    if (res.kind !== "proposed") throw new Error("expected proposed");
    expect(res.date).toBe(localDate("Europe/Berlin"));
    expect((await day(deps, userId))!.meals).toHaveLength(0);
  });

  it("tells the client when the estimate dies, so the card stops offering a button it cannot honour", async () => {
    // #367: the TTL is a limit the SERVER enforces, so the moment travels rather than being
    // compiled into both sides — the same rule `PairCodeResponse.expiresAt` states, and for the
    // same reason: a client carrying its own copy of the number eventually disagrees with the one
    // doing the refusing.
    const userId = await onboard();
    const before = Date.now();
    const res = await handleText(deps, userId, { text: "two eggs and toast" });
    if (res.kind !== "proposed") throw new Error("expected proposed");
    const at = Date.parse(res.expiresAt);
    expect(at).toBeGreaterThanOrEqual(before + deps.config.pendingTtlMs);
    expect(at).toBeLessThanOrEqual(Date.now() + deps.config.pendingTtlMs);
    expect(proposalLive(res.expiresAt, Date.now())).toBe(true);

    // And it is the configured moment, not a constant: the one the store was given to refuse by.
    const gone = await handleText(makeDeps({ pendingTtlMs: -1 }), userId, { text: "a banana" });
    if (gone.kind !== "proposed") throw new Error("expected proposed");
    expect(proposalLive(gone.expiresAt, Date.now())).toBe(false);
    expect((await confirmPendingMeal(deps, userId, gone.pendingId)).kind).toBe("expired");
  });

  it("computes the proposal's verdicts rather than shipping the analyzer's output raw", async () => {
    const userId = await onboard();
    const res = await handleText(deps, userId, { text: "two eggs and toast" });
    if (res.kind !== "proposed") throw new Error("expected proposed");

    // An analyzer is NEVER asked for verdicts, so its output has no such field. Every other result
    // repairs that before it reaches a client — `logged` and `updated` overwrite it, the day view
    // reads it from a column that defaults to `{}`. `proposed` did not, and it is the ONE analysis
    // the app renders straight from the model. `VerdictRow` then indexed into `undefined`, which in
    // a Release build is a process abort rather than a red box.
    expect(res.analysis.verdicts).toBeDefined();
    expect(res.analysis.verdicts.weight).toBeDefined();

    // The stored pending carries them too, so the card the user confirms describes the same
    // judgement as the card they were shown.
    const confirmed = await confirmPendingMeal(deps, userId, res.pendingId);
    if (confirmed.kind !== "logged") throw new Error("expected logged");
    expect(confirmed.analysis.verdicts.weight).toBeDefined();
  });

  it("writes only on confirm, and confirm is idempotent-safe", async () => {
    const userId = await onboard();
    const res = await handleText(deps, userId, { text: "two eggs and toast" });
    if (res.kind !== "proposed") throw new Error("expected proposed");

    const ok = await confirmPendingMeal(deps, userId, res.pendingId);
    expect(ok.kind).toBe("logged");
    expect((await day(deps, userId))!.meals).toHaveLength(1);

    // The pending is dropped with the write, so a duplicate confirm cannot log the meal twice — it
    // answers with the meal already logged (the meal took the proposal's id), never "expired".
    const again = await confirmPendingMeal(deps, userId, res.pendingId);
    expect(again.kind).toBe("logged");
    if (again.kind === "logged") expect(again.mealId).toBe(res.pendingId);
    expect((await day(deps, userId))!.meals).toHaveLength(1);
  });

  it("attaches another angle of a meal already logged, without charging for it (#304)", async () => {
    // The pending screen's second photo cannot join the request that is already on the wire, so it
    // arrives after the card. Storing it costs nothing — the analyzer is not asked again — and the
    // numbers do not move under the user. Re-reading them is the meal screen's existing "Re-read",
    // which is charged, says so, and is the user's own deliberate tap.
    const userId = await onboard();
    const meal = await logPhotoMeal(deps, userId, photo());
    if (meal.kind !== "logged") throw new Error("expected logged");
    const spent = await store.countUserAnalyses(userId);

    const res = await attachPhotos(deps, userId, meal.mealId, [jpeg(9)]);
    expect(res).toEqual({ kind: "attached", mealId: meal.mealId, photos: 2 });
    expect((await store.getPhotos(userId, meal.mealId))).toHaveLength(2);
    // Not a single analysis more, and the meal's numbers are exactly what they were.
    expect(await store.countUserAnalyses(userId)).toBe(spent);
    const after = (await store.getMeal(userId, meal.mealId))!;
    expect(after.kcal).toBe(meal.analysis.kcal);
    expect(after.corrected).toBe(false);
  });

  it("refuses a photo that is not one, and never past the meal's limit", async () => {
    const userId = await onboard();
    const meal = await logPhotoMeal(deps, userId, photo());
    if (meal.kind !== "logged") throw new Error("expected logged");
    // The sniff that already guards the charge guards this too: a HEIC never reaches the store.
    expect((await attachPhotos(deps, userId, meal.mealId, [heic()])).kind).toBe("unsupported-image");
    expect(await store.getPhotos(userId, meal.mealId)).toHaveLength(1);
    // Counted against what is ALREADY stored, which is the whole reason the server decides it.
    const limit = deps.config.maxPhotosPerMeal;
    expect(await attachPhotos(deps, userId, meal.mealId, Array.from({ length: limit }, () => jpeg(9))))
      .toEqual({ kind: "too-many", limit });
    expect(await store.getPhotos(userId, meal.mealId)).toHaveLength(1);
  });

  it("cannot attach to another user's meal, or to one that is gone", async () => {
    const a = await onboard();
    const b = await onboard();
    const meal = await logPhotoMeal(deps, a, photo());
    if (meal.kind !== "logged") throw new Error("expected logged");
    // The scoping rule, asserted rather than assumed: another account's id resolves to nothing.
    expect(await attachPhotos(deps, b, meal.mealId, [jpeg(9)])).toEqual({ kind: "target-gone", on: "correction" });
    expect(await store.getPhotos(a, meal.mealId)).toHaveLength(1);
    expect(await attachPhotos(deps, a, "no-such-meal", [jpeg(9)])).toEqual({ kind: "target-gone", on: "correction" });
  });

  it("cancels a proposal without writing", async () => {
    const userId = await onboard();
    const res = await handleText(deps, userId, { text: "a bowl of pasta" });
    if (res.kind !== "proposed") throw new Error("expected proposed");
    expect((await cancelPendingMeal(deps, userId, res.pendingId)).kind).toBe("cancelled");
    expect((await day(deps, userId))!.meals).toHaveLength(0);
  });

  it("cannot confirm another user's pending meal", async () => {
    const a = await onboard();
    const b = await onboard();
    const res = await handleText(deps, a, { text: "a bowl of pasta" });
    if (res.kind !== "proposed") throw new Error("expected proposed");
    expect((await confirmPendingMeal(deps, b, res.pendingId)).kind).toBe("expired");
  });

  it("refuses a text meal whose items cannot physically be what they claim (calodex#1213)", async () => {
    const userId = await onboard();
    const mk = (analysis: AnalyzedMeal): LlmPorts => ({
      ...demoPorts(),
      routeText: async () => ({ intent: "meal", dayOffset: 0, analysis }),
    });
    // 100 g of fat inside a 20 g smear of butter — the macros outweigh the portion itself.
    const butter: AnalyzedMeal = {
      isFood: true,
      items: [{ name: "Масло", name_en: "butter", grams: 20, kcal: 900, protein_g: 0, carbs_g: 0, fat_g: 100, kcal_per_100g: 4500 }],
      kcal: 900, protein_g: 0, carbs_g: 0, fat_g: 100, satfat_g: 60, fiber_g: 0, sugar_g: 0, sodium_mg: 0,
      confidence: "low", notes: "",
    };
    expect((await handleText(makeDeps({}, mk(butter)), userId, { text: "масло на хлебе" })).kind).toBe("analysis-failed");

    // 300 kcal in a 20 g item — 15 kcal/g, denser than pure fat; the macros can even agree with it.
    const dense: AnalyzedMeal = {
      isFood: true,
      items: [{ name: "Sauce", name_en: "sauce", grams: 20, kcal: 300, protein_g: 10, carbs_g: 10, fat_g: 25, kcal_per_100g: 1500 }],
      kcal: 300, protein_g: 10, carbs_g: 10, fat_g: 25, satfat_g: 5, fiber_g: 0, sugar_g: 0, sodium_mg: 100,
      confidence: "low", notes: "",
    };
    expect((await handleText(makeDeps({}, mk(dense)), userId, { text: "a spoon of sauce" })).kind).toBe("analysis-failed");

    // A kcal density claim on an unreported kcal: `kcal_per_100g` alone can be the impossible number.
    const densityOnly: AnalyzedMeal = {
      isFood: true,
      items: [{ name: "Sauce", name_en: "sauce", grams: 20, kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, kcal_per_100g: 1200 }],
      kcal: 240, protein_g: 0, carbs_g: 0, fat_g: 0, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0,
      confidence: "low", notes: "",
    };
    expect((await handleText(makeDeps({}, mk(densityOnly)), userId, { text: "a spoon of sauce" })).kind).toBe("analysis-failed");

    // One macro reported on its own, heavier than the portion it claims to be inside: an
    // incomplete row is still judged on what it reported — 60 g of fat in 50 g of anything is
    // impossible however plausible the kcal looks.
    const partialRow: AnalyzedMeal = {
      isFood: true,
      items: [{ name: "Spread", name_en: "spread", grams: 50, kcal: 270, fat_g: 60, kcal_per_100g: 540 }],
      kcal: 270, protein_g: 0, carbs_g: 0, fat_g: 60, satfat_g: 20, fiber_g: 0, sugar_g: 0, sodium_mg: 0,
      confidence: "low", notes: "",
    };
    expect((await handleText(makeDeps({}, mk(partialRow)), userId, { text: "some spread" })).kind).toBe("analysis-failed");

    // Pure oil at ~8.8 kcal/g is the REAL ceiling and stays loggable.
    const oil: AnalyzedMeal = {
      isFood: true,
      items: [{ name: "Oil", name_en: "oil", grams: 10, kcal: 88, protein_g: 0, carbs_g: 0, fat_g: 10, kcal_per_100g: 884 }],
      kcal: 88, protein_g: 0, carbs_g: 0, fat_g: 10, satfat_g: 1, fiber_g: 0, sugar_g: 0, sodium_mg: 0,
      confidence: "high", notes: "",
    };
    expect((await handleText(makeDeps({}, mk(oil)), userId, { text: "a spoon of oil" })).kind).toBe("proposed");

    // A drizzle of the same oil: 1 g rounds to 10 kcal in the model's report. The bound is for
    // impossible physics, not reported rounding — 9.5 kcal/g gets the same slack the macros' 2 g do.
    const drizzle: AnalyzedMeal = {
      isFood: true,
      items: [{ name: "Oil", name_en: "oil", grams: 1, kcal: 10, protein_g: 0, carbs_g: 0, fat_g: 1, kcal_per_100g: 1000 }],
      kcal: 10, protein_g: 0, carbs_g: 0, fat_g: 1, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0,
      confidence: "low", notes: "",
    };
    expect((await handleText(makeDeps({}, mk(drizzle)), userId, { text: "a drizzle of oil" })).kind).toBe("proposed");
  });

  it("corrects a meal typed in as numbers — the storage grams are not a measured weight (calodex#1212)", async () => {
    const userId = await onboard();
    // Numbers the person typed, stored as one `typed` item on the 100 g storage unit: 130 g of
    // macros on 100 g is their claim, not an impossible read of a plate.
    const typed = await logNumbersMeal(deps, userId, { name: "Lunch", kcal: 700, protein_g: 40, fat_g: 30, carbs_g: 60 });
    if (typed.kind !== "logged") throw new Error("expected logged");
    // The correction echoes the stored item untouched and adds the coffee it was told about.
    const corrected: AnalyzedMeal = {
      isFood: true,
      items: [
        { name: "Lunch", name_en: "lunch", grams: 100, kcal: 700, protein_g: 40, carbs_g: 60, fat_g: 30, kcal_per_100g: 700 },
        { name: "Coffee", name_en: "coffee", grams: 240, kcal: 2, protein_g: 0.3, carbs_g: 0, fat_g: 0, kcal_per_100g: 1 },
      ],
      kcal: 702, protein_g: 40.3, carbs_g: 60, fat_g: 30,
      satfat_g: 5, fiber_g: 0, sugar_g: 1, sodium_mg: 50,
      confidence: "high", notes: "",
    };
    const llm: LlmPorts = {
      ...demoPorts(),
      routeText: async () => ({ intent: "correction", analysis: corrected }),
    };
    const res = await handleText(makeDeps({}, llm), userId, { text: "and a coffee", focusMealId: typed.mealId });
    expect(res.kind).toBe("updated");
    if (res.kind !== "updated") throw new Error("expected updated");
    expect(res.analysis.kcal).toBe(702);
  });

  it("corrects a typed meal's numbers — a from_index-keyed change scales the person's own claim (calodex#1212)", async () => {
    const userId = await onboard();
    // 1200 kcal typed on the 100 g storage unit: halving it lands 600 kcal on 50 g — denser than
    // food can be, but these are the person's own numbers scaled, not a weighed estimate.
    const typed = await logNumbersMeal(deps, userId, { name: "Lunch", kcal: 1200, protein_g: 80, fat_g: 60, carbs_g: 80 });
    if (typed.kind !== "logged") throw new Error("expected logged");
    const corrected: CorrectedMeal = {
      isFood: true,
      items: [
        { name: "Lunch", name_en: "lunch", grams: 50, kcal: 600, protein_g: 40, carbs_g: 40, fat_g: 30, kcal_per_100g: 1200, from_index: 0 },
      ],
      kcal: 600, protein_g: 40, carbs_g: 40, fat_g: 30,
      satfat_g: 10, fiber_g: 0, sugar_g: 2, sodium_mg: 100,
      confidence: "high", notes: "",
    };
    const llm: LlmPorts = {
      ...demoPorts(),
      routeText: async () => ({ intent: "correction", analysis: corrected }),
    };
    const res = await handleText(makeDeps({}, llm), userId, { text: "I only ate half of it", focusMealId: typed.mealId });
    expect(res.kind).toBe("updated");
    if (res.kind !== "updated") throw new Error("expected updated");
    expect(res.analysis.kcal).toBe(600);
  });

  // calodex#1213's rule: a correction's rows are matched to the stored items they answer over —
  // `from_index`, else the merge's name match — and a MATCHED row is the person's own arithmetic,
  // exempt from the impossibility checks however dense it claims (a typed meal stays correctable
  // after the first correction drops the `typed` mark). Only a row matched to NO stored item is
  // judged on its numbers; a stated total needs no special case because a total-raising row is
  // matched and lands.
  const coffee = { name: "Coffee", name_en: "coffee", grams: 240, kcal: 2, protein_g: 0.3, carbs_g: 0, fat_g: 0, kcal_per_100g: 1 };
  const correctingWith = (answer: (input: TextInput) => CorrectedMeal): LlmPorts => ({
    ...demoPorts(), routeText: async (input) => ({ intent: "correction" as const, analysis: answer(input) }),
  });
  const lunchRow = (over: object, keyed = true): CorrectedMeal["items"][number] => ({
    name: "Lunch", name_en: "lunch", grams: 100, kcal: 1200,
    protein_g: 80, carbs_g: 80, fat_g: 60, kcal_per_100g: 1200, ...(keyed ? { from_index: 0 } : {}), ...over,
  });

  it("halving a typed meal then adding a coffee both land — the stored row is the baseline, not the mark", async () => {
    const userId = await onboard();
    const typed = await logNumbersMeal(deps, userId, { name: "Lunch", kcal: 1200, protein_g: 80, fat_g: 60, carbs_g: 80 });
    if (typed.kind !== "logged") throw new Error("expected logged");
    const llm = correctingWith((input) => input.text.includes("half")
      // The halved item comes back keyed to the stored row — and UNMARKED into the meal, its
      // storage-unit grams a real-looking 50 g at 12 kcal/g.
      ? { isFood: true, items: [lunchRow({ grams: 50, kcal: 600, protein_g: 40, carbs_g: 40, fat_g: 30 })],
          kcal: 600, protein_g: 40, carbs_g: 40, fat_g: 30, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0, confidence: "high", notes: "" }
      : { isFood: true, items: [lunchRow({ grams: 50, kcal: 600, protein_g: 40, carbs_g: 40, fat_g: 30 }), coffee],
          kcal: 602, protein_g: 40.3, carbs_g: 40, fat_g: 30, satfat_g: 0, fiber_g: 0, sugar_g: 1, sodium_mg: 0, confidence: "high", notes: "" });
    const first = await handleText(makeDeps({}, llm), userId, { text: "I only ate half of it", focusMealId: typed.mealId });
    expect(first.kind).toBe("updated");
    const second = await handleText(makeDeps({}, llm), userId, { text: "and a coffee", focusMealId: typed.mealId });
    expect(second.kind).toBe("updated");
  });

  it("stating 900 kcal then adding a coffee both land", async () => {
    const userId = await onboard();
    const typed = await logNumbersMeal(deps, userId, { name: "Lunch", kcal: 1200, protein_g: 80, fat_g: 60, carbs_g: 80 });
    if (typed.kind !== "logged") throw new Error("expected logged");
    const llm = correctingWith((input) => input.text.includes("900")
      // The person states the total; the row the answer re-emits at a smaller grams loses the mark.
      ? { isFood: true, items: [lunchRow({ grams: 75, kcal: 900 })], statedTotalKcal: 900,
          kcal: 900, protein_g: 60, carbs_g: 60, fat_g: 45, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0, confidence: "high", notes: "" }
      : { isFood: true, items: [lunchRow({ grams: 75, kcal: 900 }), coffee],
          kcal: 902, protein_g: 60.3, carbs_g: 60, fat_g: 45, satfat_g: 0, fiber_g: 0, sugar_g: 1, sodium_mg: 0, confidence: "high", notes: "" });
    const first = await handleText(makeDeps({}, llm), userId, { text: "it was 900 kcal", focusMealId: typed.mealId });
    expect(first.kind).toBe("updated");
    const second = await handleText(makeDeps({}, llm), userId, { text: "and a coffee", focusMealId: typed.mealId });
    expect(second.kind).toBe("updated");
  });

  it("a half answer carrying no from_index still lands — the name match keys it (calodex#1212)", async () => {
    const userId = await onboard();
    const typed = await logNumbersMeal(deps, userId, { name: "Lunch", kcal: 1200, protein_g: 80, fat_g: 60, carbs_g: 80 });
    if (typed.kind !== "logged") throw new Error("expected logged");
    const llm = correctingWith(() => ({
      isFood: true, items: [lunchRow({ grams: 50, kcal: 600, protein_g: 40, carbs_g: 40, fat_g: 30 }, false)],
      kcal: 600, protein_g: 40, carbs_g: 40, fat_g: 30, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0, confidence: "high", notes: "",
    }));
    const res = await handleText(makeDeps({}, llm), userId, { text: "I only ate half of it", focusMealId: typed.mealId });
    expect(res.kind).toBe("updated");
  });

  it("a stored item this dense WITHOUT the mark still takes 'and a coffee' (calodex#1212)", async () => {
    const userId = await onboard();
    const typed = await logNumbersMeal(deps, userId, { name: "Lunch", kcal: 1200, protein_g: 80, fat_g: 60, carbs_g: 80 });
    if (typed.kind !== "logged") throw new Error("expected logged");
    // The dense item arrives unmarked by hand — the shape every pre-deploy correction leaves.
    const edited = await editMeal(deps, userId, typed.mealId, {
      items: [lunchRow({ grams: 50, kcal: 600, protein_g: 40, carbs_g: 40, fat_g: 30 }, false)],
    });
    expect(edited.kind).toBe("updated");
    const llm = correctingWith(() => ({
      isFood: true, items: [lunchRow({ grams: 50, kcal: 600, protein_g: 40, carbs_g: 40, fat_g: 30 }), coffee],
      kcal: 602, protein_g: 40.3, carbs_g: 40, fat_g: 30, satfat_g: 0, fiber_g: 0, sugar_g: 1, sodium_mg: 0, confidence: "high", notes: "",
    }));
    const res = await handleText(makeDeps({}, llm), userId, { text: "and a coffee", focusMealId: typed.mealId });
    expect(res.kind).toBe("updated");
  });

  it("a stated total wins even when it raises the density — 'it was 1500 kcal' (calodex#1212)", async () => {
    const userId = await onboard();
    const typed = await logNumbersMeal(deps, userId, { name: "Lunch", kcal: 1200, protein_g: 80, fat_g: 60, carbs_g: 80 });
    if (typed.kind !== "logged") throw new Error("expected logged");
    const llm = correctingWith(() => ({
      isFood: true, items: [lunchRow({ kcal: 1500 })], statedTotalKcal: 1500,
      kcal: 1500, protein_g: 80, carbs_g: 80, fat_g: 60, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0, confidence: "high", notes: "",
    }));
    const res = await handleText(makeDeps({}, llm), userId, { text: "it was 1500 kcal", focusMealId: typed.mealId });
    expect(res.kind).toBe("updated");
  });

  it("a matched row lands however dense it claims — raising a stored figure on purpose is theirs (calodex#1213)", async () => {
    const userId = await onboard();
    const typed = await logNumbersMeal(deps, userId, { name: "Lunch", kcal: 1200, protein_g: 80, fat_g: 60, carbs_g: 80 });
    if (typed.kind !== "logged") throw new Error("expected logged");
    // "I had two of those" doubles the person's own numbers at 24 kcal/g — impossible for food,
    // but a claim about the stored item, so the gate does not judge it.
    const llm = correctingWith(() => ({
      isFood: true, items: [lunchRow({ kcal: 2400, kcal_per_100g: 2400 })],
      kcal: 2400, protein_g: 160, carbs_g: 160, fat_g: 120, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0, confidence: "high", notes: "",
    }));
    const res = await handleText(makeDeps({}, llm), userId, { text: "I had two of those", focusMealId: typed.mealId });
    expect(res.kind).toBe("updated");
  });

  it("an impossible row matching NO stored item still fails inside a correction (calodex#1213)", async () => {
    const userId = await onboard();
    const typed = await logNumbersMeal(deps, userId, { name: "Lunch", kcal: 1200, protein_g: 80, fat_g: 60, carbs_g: 80 });
    if (typed.kind !== "logged") throw new Error("expected logged");
    const llm = correctingWith(() => ({
      isFood: true, items: [lunchRow({}), { name: "Motor oil", name_en: "motor oil", grams: 20, kcal: 900, protein_g: 0, carbs_g: 0, fat_g: 100, kcal_per_100g: 4500 }],
      kcal: 2100, protein_g: 80, carbs_g: 80, fat_g: 160, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0, confidence: "high", notes: "",
    }));
    const res = await handleText(makeDeps({}, llm), userId, { text: "and some motor oil", focusMealId: typed.mealId });
    expect(res.kind).toBe("analysis-failed");
  });

  it("adds to a typed meal — 'about 200 kcal more sauce' lands (calodex#1213)", async () => {
    const userId = await onboard();
    const typed = await logNumbersMeal(deps, userId, { name: "Lunch", kcal: 1200, protein_g: 80, fat_g: 60, carbs_g: 80 });
    if (typed.kind !== "logged") throw new Error("expected logged");
    const llm = correctingWith(() => ({
      isFood: true, items: [lunchRow({}), { name: "Sauce", name_en: "sauce", grams: 50, kcal: 200, protein_g: 2, carbs_g: 8, fat_g: 18, kcal_per_100g: 400 }],
      kcal: 1400, protein_g: 82, carbs_g: 88, fat_g: 78, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0, confidence: "high", notes: "",
    }));
    const res = await handleText(makeDeps({}, llm), userId, { text: "there was a sauce in it too, about 200 kcal more", focusMealId: typed.mealId });
    expect(res.kind).toBe("updated");
  });

  it("halving a typed meal then 'plus 200 kcal of sauce in it' both land (calodex#1213)", async () => {
    const userId = await onboard();
    const typed = await logNumbersMeal(deps, userId, { name: "Lunch", kcal: 1200, protein_g: 80, fat_g: 60, carbs_g: 80 });
    if (typed.kind !== "logged") throw new Error("expected logged");
    const llm = correctingWith((input) => input.text.includes("half")
      ? { isFood: true, items: [lunchRow({ grams: 50, kcal: 600, protein_g: 40, carbs_g: 40, fat_g: 30 })],
          kcal: 600, protein_g: 40, carbs_g: 40, fat_g: 30, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0, confidence: "high", notes: "" }
      : { isFood: true, items: [lunchRow({ grams: 50, kcal: 600, protein_g: 40, carbs_g: 40, fat_g: 30 }), { name: "Sauce", name_en: "sauce", grams: 50, kcal: 200, protein_g: 2, carbs_g: 8, fat_g: 18, kcal_per_100g: 400 }],
          kcal: 800, protein_g: 42, carbs_g: 48, fat_g: 48, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0, confidence: "high", notes: "" });
    const first = await handleText(makeDeps({}, llm), userId, { text: "I only ate half of it", focusMealId: typed.mealId });
    expect(first.kind).toBe("updated");
    const second = await handleText(makeDeps({}, llm), userId, { text: "plus 200 kcal of sauce in it", focusMealId: typed.mealId });
    expect(second.kind).toBe("updated");
  });

  it("a proposal corrected to 'it was 1100 kcal' still logs on confirm (calodex#1213)", async () => {
    const userId = await onboard();
    let turn = 0;
    const cake = { name: "Cake", name_en: "cake", grams: 100, kcal: 400, protein_g: 4, carbs_g: 60, fat_g: 16, kcal_per_100g: 400 };
    const llm: LlmPorts = {
      ...demoPorts(),
      routeText: async () => ++turn === 1
        ? { intent: "meal" as const, analysis: { isFood: true, items: [cake], kcal: 400, protein_g: 4, carbs_g: 60, fat_g: 16, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0, confidence: "high" as const, notes: "" }, dayOffset: 0 }
        // The correction claims the stated total with no complete macros — `reconcileKcal` has
        // nothing to rebuild `kcal` from, so the person's 1100 survives into the proposal.
        : { intent: "correction" as const, analysis: { isFood: true, items: [{ name: "Cake", name_en: "cake", grams: 100, kcal: 1100, kcal_per_100g: 1100, from_index: 0 }], statedTotalKcal: 1100, kcal: 1100, protein_g: 4, carbs_g: 60, fat_g: 16, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0, confidence: "high" as const, notes: "" } },
    };
    const d = makeDeps({}, llm);
    const proposed = await handleText(d, userId, { text: "a piece of cake" });
    if (proposed.kind !== "proposed") throw new Error(`expected proposed, got ${proposed.kind}`);
    // 1100 kcal on the same 100 g proposal is impossible density — but a total the person stated,
    // so the card shows it and Log it must take it rather than re-judging the numbers.
    const corrected = await handleText(d, userId, { text: "it was 1100 kcal" });
    if (corrected.kind !== "proposed") throw new Error(`expected proposed, got ${corrected.kind}`);
    expect(corrected.analysis.kcal).toBe(1100);
    const confirmed = await confirmPendingMeal(d, userId, corrected.pendingId);
    expect(confirmed.kind).toBe("logged");
  });

  it("refuses a text meal whose food items came back at 0 g and 0 kcal while total > 0 (calodex_app#4663)", async () => {
    const userId = await onboard();
    const broken: AnalyzedMeal = {
      isFood: true,
      items: [
        { name: "Тарелка борща", name_en: "borscht", grams: 0, kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, kcal_per_100g: 30 },
        { name: "Кусок хлеба", name_en: "bread", grams: 0, kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, kcal_per_100g: 260 },
      ],
      kcal: 250, protein_g: 8, carbs_g: 36, fat_g: 6,
      satfat_g: 2, fiber_g: 4, sugar_g: 5, sodium_mg: 700,
      confidence: "low", notes: "",
    };
    const llm: LlmPorts = {
      ...demoPorts(),
      routeText: async () => ({ intent: "meal", dayOffset: 0, analysis: broken }),
    };
    const res = await handleText(makeDeps({}, llm), userId, { text: "Тарелка борща и большой кусок хлеба" });
    expect(res.kind).toBe("analysis-failed");
    expect(await store.pendingsFor(userId)).toHaveLength(0);
    expect((await day(deps, userId))!.meals).toHaveLength(0);
  });

  it("derives item kcal when grams and density are present, refuses un-derivable 0 kcal meals, and keeps water/garnishes (calodex_app#4663)", async () => {
    const userId = await onboard();
    const mk = (analysis: AnalyzedMeal): LlmPorts => ({
      ...demoPorts(),
      routeText: async () => ({ intent: "meal", dayOffset: 0, analysis }),
    });
    // Exact live-probe reply shape: positive grams + density, item kcal 0, meal total 520 -> derived and proposed.
    const computable: AnalyzedMeal = {
      isFood: true,
      items: [
        { name: "Тарелка борща", name_en: "borscht", grams: 350, kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, kcal_per_100g: 50 },
        { name: "Кусок хлеба", name_en: "bread", grams: 120, kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, kcal_per_100g: 260 },
      ],
      kcal: 520, protein_g: 18, carbs_g: 75, fat_g: 14, satfat_g: 3, fiber_g: 6, sugar_g: 5, sodium_mg: 900,
      confidence: "low", notes: "",
    };
    const derived = await handleText(makeDeps({}, mk(computable)), userId, { text: "тарелка борща и большой кусок хлеба" });
    expect(derived.kind).toBe("proposed");
    if (derived.kind !== "proposed") throw new Error("expected proposed");
    expect(derived.analysis.items.map((i) => i.kcal)).toEqual([175, 312]);
    expect(derived.analysis.kcal).toBe(487);

    // A stray statedTotalKcal on a fresh text meal (not a correction) is ignored, never scaling items down.
    const strayStated: AnalyzedMeal = {
      isFood: true,
      statedTotalKcal: 15,
      items: [
        { name: "Тарелка борща", name_en: "borscht", grams: 350, kcal: 175, protein_g: 8, carbs_g: 20, fat_g: 7, kcal_per_100g: 50 },
        { name: "Кусок хлеба", name_en: "bread", grams: 120, kcal: 312, protein_g: 10, carbs_g: 60, fat_g: 2, kcal_per_100g: 260 },
      ],
      kcal: 487, protein_g: 18, carbs_g: 80, fat_g: 9, satfat_g: 2, fiber_g: 5, sugar_g: 4, sodium_mg: 800,
      confidence: "low", notes: "",
    };
    const freshMeal = await handleText(makeDeps({}, mk(strayStated)), userId, { text: "тарелка борща и большой кусок хлеба" });
    expect(freshMeal.kind).toBe("proposed");
    if (freshMeal.kind !== "proposed") throw new Error("expected proposed");
    expect(freshMeal.analysis.kcal).toBe(487);
    expect(freshMeal.analysis.items.map((i) => i.grams)).toEqual([350, 120]);

    // All items 0 kcal with 0 density (un-derivable) while meal total is 250 -> refused.
    const allZeroWithTotal: AnalyzedMeal = {
      isFood: true,
      items: [{ name: "Soup", name_en: "soup", grams: 300, kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, kcal_per_100g: 0 }],
      kcal: 250, protein_g: 0, carbs_g: 0, fat_g: 0, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0,
      confidence: "low", notes: "",
    };
    expect((await handleText(makeDeps({}, mk(allZeroWithTotal)), userId, { text: "soup" })).kind).toBe("analysis-failed");

    // Legitimate zero-kcal drink with positive grams and meal total 0 -> accepted.
    const water: AnalyzedMeal = {
      isFood: true,
      items: [{ name: "Water", name_en: "water", grams: 250, kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, kcal_per_100g: 0 }],
      kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0,
      confidence: "high", notes: "",
    };
    expect((await handleText(makeDeps({}, mk(water)), userId, { text: "a glass of water" })).kind).toBe("proposed");

    // Legitimate tiny garnish whose grams * density / 100 rounds to 0 alongside a real dish -> accepted.
    const withGarnish: AnalyzedMeal = {
      isFood: true,
      items: [
        { name: "Chicken", name_en: "chicken breast", grams: 200, kcal: 330, protein_g: 62, carbs_g: 0, fat_g: 7, kcal_per_100g: 165 },
        { name: "Parsley", name_en: "parsley", grams: 1, kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, kcal_per_100g: 36 },
      ],
      kcal: 330, protein_g: 62, carbs_g: 0, fat_g: 7, satfat_g: 2, fiber_g: 0, sugar_g: 0, sodium_mg: 120,
      confidence: "medium", notes: "",
    };
    expect((await handleText(makeDeps({}, mk(withGarnish)), userId, { text: "chicken with parsley" })).kind).toBe("proposed");
  });

  it("refuses zero-gram food items on photo, correction, and stale pending confirm (calodex_app#4663)", async () => {
    const userId = await onboard();
    const broken: AnalyzedMeal = {
      isFood: true,
      items: [
        { name: "Тарелка борща", name_en: "borscht", grams: 0, kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, kcal_per_100g: 30 },
        { name: "Кусок хлеба", name_en: "bread", grams: 0, kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, kcal_per_100g: 260 },
      ],
      kcal: 250, protein_g: 8, carbs_g: 36, fat_g: 6,
      satfat_g: 2, fiber_g: 4, sugar_g: 5, sodium_mg: 700,
      confidence: "low", notes: "",
    };
    // Photo path
    const photoLlm: LlmPorts = { ...demoPorts(), analyzePhoto: async () => broken };
    expect((await logPhotoMeal(makeDeps({}, photoLlm), userId, photo())).kind).toBe("analysis-failed");
    expect((await day(deps, userId))!.meals).toHaveLength(0);

    // Correction path (must leave existing meal untouched)
    const logged = await logPhotoMeal(deps, userId, photo(2));
    if (logged.kind !== "logged") throw new Error("expected logged");
    const corrLlm: LlmPorts = {
      ...demoPorts(),
      routeText: async () => ({ intent: "correction", analysis: broken }),
    };
    expect((await handleText(makeDeps({}, corrLlm), userId, { text: "half portion", focusMealId: logged.mealId })).kind).toBe("analysis-failed");
    expect((await store.getMeal(userId, logged.mealId))!.kcal).toBe(logged.analysis.kcal);

    // Stale pending meal written before the guard
    const pendingId = crypto.randomUUID();
    await store.putPending({
      id: pendingId, userId,
      analysis: { ...broken, verdicts: {}, healthScore: null },
      date: localDate(deps.config.timezone),
      expiresAt: Date.now() + 60_000,
    });
    expect((await confirmPendingMeal(deps, userId, pendingId)).kind).toBe("analysis-failed");
    expect(await store.getMeal(userId, pendingId)).toBeNull();
  });

  it("back-dates a proposal when the user said yesterday", async () => {
    const userId = await onboard();
    const res = await handleText(deps, userId, { text: "I had ramen yesterday" });
    if (res.kind !== "proposed") throw new Error("expected proposed");
    expect(res.date).not.toBe(localDate("Europe/Berlin"));
  });

  it("moves a logged meal to another day, macros untouched", async () => {
    const userId = await onboard();
    const meal = await logPhotoMeal(deps, userId, photo());
    if (meal.kind !== "logged") throw new Error("expected logged");
    const res = await handleText(deps, userId, { text: "move to yesterday", focusMealId: meal.mealId });
    expect(res.kind).toBe("redated");
    if (res.kind !== "redated") throw new Error("expected redated");
    expect(res.analysis.kcal).toBe(meal.analysis.kcal);
    expect((await day(deps, userId))!.meals).toHaveLength(0); // no longer today's
  });

  it("a chatted re-date writes the card exactly once — keep's, not the engine's twice (#150)", async () => {
    const userId = await onboard();
    const meal = await logPhotoMeal(deps, userId, photo());
    if (meal.kind !== "logged") throw new Error("expected logged");
    await handleText(deps, userId, { text: "move to yesterday", focusMealId: meal.mealId });
    const t = await chatHistory(deps, userId, {});
    expect(t.entries.filter((e) => e.kind === "meal" && e.event === "redated")).toHaveLength(1);
  });

  it("does not charge chat against the per-user photo allowance", async () => {
    const userId = await onboard();
    await entitle(userId);
    const d = makeDeps({ paidDailyPhotoCap: 1 });
    await handleText(d, userId, { text: "how am I doing?" });
    await handleText(d, userId, { text: "and yesterday?" });
    // Chat did not eat the photo the user could still log.
    expect((await logPhotoMeal(d, userId, photo())).kind).toBe("logged");
  });
});

// The conversation is stored on the server. The Chat tab is its continuation — the onboarding's
// verdict, every question, every meal since, from any device — so the app never has a thread the
// server does not, and a reinstall does not open on an empty screen.
describe("the thread", () => {
  const thread = async (userId: string) => (await chatHistory(deps, userId, {})).entries;
  const text = (e: { kind: string }) => ("text" in e ? (e as { text: string | null }).text : null);

  // #49/#119: the change line is the arithmetic of a change, so an edit that changed no number
  // (a rename) writes no line; the card still updates.
  it("names a change only when an edit changed a number", async () => {
    const userId = await onboard();
    const res = await logPhotoMeal(deps, userId, photo());
    if (res.kind !== "logged") throw new Error("expected logged");
    const before = (await thread(userId)).length;
    const renamed = res.analysis.items.map((it, i) => (i === 0 ? { ...it, name: "Salmon bowl" } : it));
    expect((await editMeal(deps, userId, res.mealId, { items: renamed })).kind).toBe("updated");
    const t = await thread(userId);
    expect(t.slice(before).map(text).filter((x) => x?.includes("→"))).toEqual([]);
    expect(t.slice(before).some((e) => e.kind === "meal")).toBe(false);
    await editMeal(deps, userId, res.mealId, { kcal: res.analysis.kcal + 100 });
    expect((await thread(userId)).map(text).some((x) => x?.includes(`→ ${res.analysis.kcal + 100}kcal`))).toBe(true);
  });

  it("keeps a question and its answer, oldest first", async () => {
    const userId = await onboard();
    await handleText(deps, userId, { text: "how much protein have I had?" });
    const t = await thread(userId);
    expect(t.map((e) => [e.role, e.kind])).toEqual([["user", "text"], ["assistant", "text"]]);
    expect(text(t[0]!)).toBe("how much protein have I had?");
    expect(text(t[1]!)!.length).toBeGreaterThan(0);
  });

  it("keeps a photo as a bubble without bytes, and its verdict as the meal itself", async () => {
    const userId = await onboard();
    const res = await logPhotoMeal(deps, userId, { ...photo(), caption: "with extra rice" });
    if (res.kind !== "logged") throw new Error("expected logged");
    const t = await thread(userId);
    expect(t[0]).toMatchObject({ role: "user", kind: "photo", text: "with extra rice" });
    expect(t[1]).toMatchObject({ role: "assistant", kind: "meal", event: "logged" });
    const card = t[1];
    if (!card || card.kind !== "meal") throw new Error("expected meal");
    expect(card.meal?.id).toBe(res.mealId);
    expect(card.meal?.kcal).toBe(res.analysis.kcal);
    expect(JSON.stringify(t)).not.toContain("image");
  });

  it("keeps the words when they are said, and the meal when it is confirmed — in that order", async () => {
    const userId = await onboard();
    const res = await handleText(deps, userId, { text: "two eggs and toast" });
    if (res.kind !== "proposed") throw new Error("expected proposed");
    expect((await thread(userId)).map((e) => [e.role, e.kind])).toEqual([["user", "text"]]);
    // A question asked while the card sits lands AFTER the words that produced the card.
    await handleText(deps, userId, { text: "how much protein today?" });
    await confirmPendingMeal(deps, userId, res.pendingId);
    const t = await thread(userId);
    expect(t.map((e) => [e.role, e.kind])).toEqual([
      ["user", "text"], ["user", "text"], ["assistant", "text"], ["assistant", "meal"],
    ]);
    expect(text(t[0]!)).toBe("two eggs and toast");
    // Every assistant line the engine wrote is Gabie's (S9, overseer): the answer and the card.
    expect(t[2]).toMatchObject({ kind: "text", speaker: "gabie" });
    for (const e of t.slice(2)) expect(e).toMatchObject({ speaker: "gabie" });
  });

  it("names its proposal on the user line, and a racing confirm answers with the meal the other one logged", async () => {
    const userId = await onboard();
    const res = await handleText(deps, userId, { text: "two eggs and toast" });
    if (res.kind !== "proposed") throw new Error("expected proposed");
    expect((await thread(userId))[0]).toMatchObject({ role: "user", pendingId: res.pendingId });
    // The card names its meal by id, beside the record: the id is what "was it logged" reads.
    await confirmPendingMeal(deps, userId, res.pendingId);
    expect((await thread(userId)).find((e) => e.kind === "meal")).toMatchObject({ mealId: res.pendingId });
    // A FRESH proposal whose insert reports "already there": the last guard on one id, two rows.
    const second = await handleText(deps, userId, { text: "a banana" });
    if (second.kind !== "proposed") throw new Error("expected proposed");
    const beaten: Store = { ...store, landPending: async (u, m) => { await store.dropPending(u, m.id); return false; } };
    const again = await confirmPendingMeal({ ...deps, store: beaten }, userId, second.pendingId);
    expect(again.kind).toBe("expired");
    expect((await thread(userId)).filter((e) => e.kind === "meal")).toHaveLength(1);
  });

  it("does not put a proposal back when the meal is already there and only the answer failed", async () => {
    // The restore is right for "nothing was written"; a meal that IS logged must not get a live
    // proposal again, or a later "no" would write "Dropped it." beside it.
    const userId = await onboard();
    const res = await handleText(deps, userId, { text: "two eggs and toast" });
    if (res.kind !== "proposed") throw new Error("expected proposed");
    const beaten: Store = {
      ...store,
      landPending: async (u, m) => { await store.landPending(u, m); return false; },
      getMeal: async () => { throw new Error("connection reset"); },
    };
    await expect(confirmPendingMeal({ ...deps, store: beaten }, userId, res.pendingId)).rejects.toThrow("connection reset");
    expect(await store.getPending(userId, res.pendingId)).toBeNull();
  });

  it("keeps the proposal when its write fails, so the retry the screen offers can log it", async () => {
    const userId = await onboard();
    const res = await handleText(deps, userId, { text: "two eggs and toast" });
    if (res.kind !== "proposed") throw new Error("expected proposed");
    let once = true;
    const flaky: Store = {
      ...store,
      landPending: async (u, m) => { if (once) { once = false; throw new Error("connection reset"); } return store.landPending(u, m); },
    };
    await expect(confirmPendingMeal({ ...deps, store: flaky }, userId, res.pendingId)).rejects.toThrow("connection reset");
    const retry = await confirmPendingMeal(deps, userId, res.pendingId);
    expect(retry.kind).toBe("logged");
    expect((await day(deps, userId))!.meals).toHaveLength(1);
  });

  it("proposes a typed meal as a rough one: the portions are a guess, and the card says so", async () => {
    const userId = await onboard();
    const res = await handleText(deps, userId, { text: "two eggs and toast" });
    if (res.kind !== "proposed") throw new Error("expected proposed");
    expect(res.analysis.confidence).toBe("low");
  });

  it("confirms the same proposal twice without logging twice — a lost response is answered again", async () => {
    const userId = await onboard();
    const res = await handleText(deps, userId, { text: "two eggs and toast" });
    if (res.kind !== "proposed") throw new Error("expected proposed");
    const first = await confirmPendingMeal(deps, userId, res.pendingId);
    const second = await confirmPendingMeal(deps, userId, res.pendingId);
    if (first.kind !== "logged" || second.kind !== "logged") throw new Error("expected logged twice");
    expect(second.mealId).toBe(first.mealId);
    expect((await day(deps, userId))!.meals).toHaveLength(1);
    // Nothing new in the thread either: the second answer is a repeat, not a turn.
    expect((await thread(userId)).filter((e) => e.kind === "meal")).toHaveLength(1);
  });

  it("answers a 'no' after a lost confirm response with the meal it logged, not 'expired'", async () => {
    const userId = await onboard();
    const res = await handleText(deps, userId, { text: "two eggs and toast" });
    if (res.kind !== "proposed") throw new Error("expected proposed");
    const logged = await confirmPendingMeal(deps, userId, res.pendingId);
    const no = await cancelPendingMeal(deps, userId, res.pendingId);
    expect(no.kind).toBe("logged");
    if (no.kind === "logged" && logged.kind === "logged") expect(no.mealId).toBe(logged.mealId);
    expect((await day(deps, userId))!.meals).toHaveLength(1);
    expect((await thread(userId)).some((e) => e.kind === "text" && e.text === "Dropped it.")).toBe(false);
  });

  it("lets a confirm and a cancel race to ONE outcome: never a logged meal beside 'Dropped it.'", async () => {
    const userId = await onboard();
    const res = await handleText(deps, userId, { text: "two eggs and toast" });
    if (res.kind !== "proposed") throw new Error("expected proposed");
    const [yes, no] = await Promise.all([
      confirmPendingMeal(deps, userId, res.pendingId),
      cancelPendingMeal(deps, userId, res.pendingId),
    ]);
    const logged = (await day(deps, userId))!.meals.length;
    const dropped = (await thread(userId)).some((e) => e.kind === "text" && e.text === "Dropped it.");
    if (yes.kind === "logged") {
      expect(logged).toBe(1);
      expect(dropped).toBe(false);
      expect(no.kind).not.toBe("cancelled");
    } else {
      expect(no.kind).toBe("cancelled");
      expect(logged).toBe(0);
      expect(dropped).toBe(true);
    }
  });

  it("keeps a cancelled proposal as the words and 'Dropped it.'; an expired one keeps only the words", async () => {
    const userId = await onboard();
    const res = await handleText(deps, userId, { text: "two eggs and toast" });
    if (res.kind !== "proposed") throw new Error("expected proposed");
    await cancelPendingMeal(deps, userId, res.pendingId);
    expect((await thread(userId)).map(text)).toEqual(["two eggs and toast", "Dropped it."]);

    const gone = await handleText(makeDeps({ pendingTtlMs: -1 }), userId, { text: "a banana" });
    if (gone.kind !== "proposed") throw new Error("expected proposed");
    // Cancel and confirm agree about an expired proposal, and neither writes a line for it.
    expect((await cancelPendingMeal(deps, userId, gone.pendingId)).kind).toBe("expired");
    expect((await confirmPendingMeal(deps, userId, gone.pendingId)).kind).toBe("expired");
    expect((await thread(userId)).map(text)).toEqual(["two eggs and toast", "Dropped it.", "a banana"]);
  });

  it("keeps a manual edit from the editor on the one card, like a correction from chat", async () => {
    const userId = await onboard();
    const meal = await logPhotoMeal(deps, userId, photo());
    if (meal.kind !== "logged") throw new Error("expected logged");
    await editMeal(deps, userId, meal.mealId, { kcal: 100 });
    const cards = (await thread(userId)).flatMap((e) => (e.kind === "meal" ? [e] : []));
    expect(cards.map((c) => c.event)).toEqual(["logged"]);
    expect(cards[0]!.meal!.kcal).toBe(100);
  });

  it("says nothing of its own after the first meal, photographed or typed", async () => {
    const userId = await onboard();
    expect((await logPhotoMeal(deps, userId, photo())).kind).toBe("logged");
    expect((await thread(userId)).map((e) => [e.role, e.kind])).toEqual([["user", "photo"], ["assistant", "meal"]]);

    const typist = await onboard({ device: "t".repeat(40) });
    const typed = await handleText(deps, typist, { text: "an apple" });
    if (typed.kind !== "proposed") throw new Error("expected proposed");
    expect((await confirmPendingMeal(deps, typist, typed.pendingId)).kind).toBe("logged");
    expect((await thread(typist)).at(-1)!.kind).toBe("meal");
  });

  it("does not fail a turn because the thread could not be written — nor because its lines could not be built", async () => {
    const userId = await onboard();
    const broken: Store = { ...store, appendChat: async () => { throw new Error("disk full"); } };
    const res = await logPhotoMeal({ ...deps, store: broken }, userId, photo());
    expect(res.kind).toBe("logged");
    expect((await day(deps, userId))!.meals).toHaveLength(1);

    // The cap line needs the day; a store that fails to read it must not fail the meal either.
    const flaky: Store = { ...store, countUserChat: async () => { throw new Error("timeout"); } };
    expect((await logPhotoMeal({ ...deps, store: flaky }, userId, photo())).kind).toBe("logged");
    const typed = await handleText(deps, userId, { text: "an apple" });
    if (typed.kind !== "proposed") throw new Error("expected proposed");
    expect((await confirmPendingMeal({ ...deps, store: flaky }, userId, typed.pendingId)).kind).toBe("logged");
  });

  it("keeps a correction's words, its card, and the computed change line, from chat and from the editor alike (#119)", async () => {
    const userId = await onboard();
    const meal = await logPhotoMeal(deps, userId, photo());
    if (meal.kind !== "logged") throw new Error("expected logged");
    await handleText(deps, userId, { text: "half that", focusMealId: meal.mealId });
    let t = await thread(userId);
    expect(t.slice(-2).map((e) => [e.role, e.kind])).toEqual([["user", "text"], ["assistant", "text"]]);
    expect(t.at(-1)!).toMatchObject({ role: "assistant", kind: "text", speaker: "gabie" });
    expect(text(t.at(-1)!)).toContain("→");
    await editMeal(deps, userId, meal.mealId, { kcal: 100 });
    t = await thread(userId);
    expect(t.filter((e) => e.kind === "meal")).toHaveLength(1);
    expect(t.at(-1)!).toMatchObject({ role: "assistant", kind: "text", speaker: "gabie" });
    expect(text(t.at(-1)!)).toContain("→ 100kcal");
  });

  it("says nothing about the day after a landed meal — the card carries the numbers (#1066)", async () => {
    const userId = await onboard();
    const first = await logPhotoMeal(deps, userId, photo());
    if (first.kind !== "logged") throw new Error("expected logged");

    const second = await logPhotoMeal(deps, userId, photo());
    if (second.kind !== "logged") throw new Error("expected logged");
    const t = await thread(userId);
    expect(t.at(-1)!.kind).toBe("meal");

    // A confirmed text meal is a landed meal too, and reads the same.
    const typed = await handleText(deps, userId, { text: "an apple" });
    if (typed.kind !== "proposed") throw new Error("expected proposed");
    const third = await confirmPendingMeal(deps, userId, typed.pendingId);
    if (third.kind !== "logged") throw new Error("expected logged");
    const after = await thread(userId);
    expect(after.at(-1)!.kind).toBe("meal");
  });

  it("says nothing about today for a meal logged to another day", async () => {
    // A back-dated meal gets no cap lines either — `dayStanding` still gates on today; #119's
    // change line speaks of the edit instead, not the day.
    const userId = await onboard();
    await logPhotoMeal(deps, userId, photo());
    const back = await handleText(deps, userId, { text: "a banana yesterday" });
    if (back.kind !== "proposed") throw new Error("expected proposed");
    expect(back.date).not.toBe(localDate("Europe/Berlin"));
    const logged = await confirmPendingMeal(deps, userId, back.pendingId);
    expect(logged.kind).toBe("logged");
    const t = await thread(userId);
    expect(t.at(-1)!.kind).toBe("meal");
  });

  it("says nothing about today for a meal that is not today's", async () => {
    const userId = await onboard();
    const meal = await logPhotoMeal(deps, userId, photo());
    if (meal.kind !== "logged") throw new Error("expected logged");
    const moved = await handleText(deps, userId, { text: "that was yesterday", focusMealId: meal.mealId });
    expect(moved.kind).toBe("redated");
    await handleText(deps, userId, { text: "half that", focusMealId: meal.mealId });
    const t = await thread(userId);
    // words, updated card, and #119's change line — which names the EDIT and says nothing about
    // today's budget, so a yesterday meal earns it like any other.
    expect(t.slice(-2).map((e) => [e.role, e.kind])).toEqual([["user", "text"], ["assistant", "text"]]);
    expect(text(t.at(-1)!)).toContain("→");
    expect(text(t.at(-1)!)).not.toContain("left today");
  });

  it("keeps a full thread from growing on ANY path, and never fails the turn for it", async () => {
    const userId = await onboard();
    const full: Store = { ...store, countUserChat: async () => 10_000 };
    const before = (await thread(userId)).length;
    expect((await logPhotoMeal({ ...deps, store: full }, userId, photo())).kind).toBe("logged");
    expect(await thread(userId)).toHaveLength(before);
    // The editor's PATCH is the path behind no cap and no limiter; the bound holds there too.
    const meal = await logPhotoMeal(deps, userId, photo());
    if (meal.kind !== "logged") throw new Error("expected logged");
    const after = (await thread(userId)).length;
    expect((await editMeal({ ...deps, store: full }, userId, meal.mealId, { kcal: 100 })).kind).toBe("updated");
    expect(await thread(userId)).toHaveLength(after);
  });

  it("refuses to grow a thread past its bound, and says which refusal it is", async () => {
    const userId = await onboard();
    const full: Store = { ...store, countUserChat: async () => 10_000 };
    expect(await appendLines({ ...deps, store: full }, userId, [{ role: "user", text: "one more" }])).toEqual({ appended: 0, reason: "thread-full" });
    expect(await appendLines(deps, userId, [{ role: "user", text: "x".repeat(MAX_USER_LINE + 1) }])).toEqual({ appended: 0, reason: "bad-line" });
  });

  it("still proposes when the sweep of expired proposals fails — housekeeping never fails a billed turn", async () => {
    const userId = await onboard();
    const stuck: Store = { ...store, pruneExpiredPendings: async () => { throw new Error("deadlock detected"); } };
    const res = await handleText({ ...deps, store: stuck }, userId, { text: "two eggs and toast" });
    expect(res.kind).toBe("proposed");
  });

  it("keeps nothing of a correction routed with no meal in focus, and refuses it as target-gone", async () => {
    const userId = await onboard();
    // Never an empty 200: the analysis is charged by now, and a turn that renders nothing leaves
    // the user with a spent sample and no idea why. The thread must not carry it either.
    const before = (await thread(userId)).length;
    const empty: LlmPorts = { ...demoPorts(), routeText: async (i) => ({ ...(await demoPorts().routeText(i)), intent: "correction" as const, analysis: (await demoPorts().analyzePhoto({ images: [], profile: i.profile, targets: i.targets, localTime: "12:00", repertoire: [] })) }) };
    const res = await handleText(makeDeps({}, empty), userId, { text: "half that" });
    expect(res).toEqual({ kind: "target-gone", on: "correction" });
    expect(await thread(userId)).toHaveLength(before);
  });

  it("echoes the phone's id for a turn on the stored user line, and drops an over-long one", async () => {
    const userId = await onboard();
    await handleText(deps, userId, { text: "how much protein?", clientId: "phone-1" });
    const t = await thread(userId);
    expect(t[0]).toMatchObject({ role: "user", kind: "text", clientId: "phone-1" });
    expect(t[1]).toMatchObject({ role: "assistant", kind: "text" });
    await handleText(deps, userId, { text: "and carbs?" });
    expect((await thread(userId))[2]).toMatchObject({ role: "user", clientId: null });
  });

  it("keeps nothing when the meal a correction named is gone", async () => {
    const userId = await onboard();
    const meal = await logPhotoMeal(deps, userId, photo());
    if (meal.kind !== "logged") throw new Error("expected logged");
    const before = (await thread(userId)).length;
    const gone: Store = { ...store, updateMeal: async () => null, updateMealIfVersion: async () => null };
    const res = await handleText({ ...deps, store: gone }, userId, { text: "half that", focusMealId: meal.mealId });
    expect(res.kind).toBe("target-gone");
    expect(await thread(userId)).toHaveLength(before);
  });

  it("appends the user's own words and a scripted line by id, never assistant prose from the client", async () => {
    const userId = await onboard();
    expect(await appendLines(deps, userId, [
      { role: "user", text: "Lose weight" },
      { role: "assistant", scripted: "camera-closed" },
    ])).toEqual({ appended: 2 });
    const t = await thread(userId);
    expect(t.map(text)).toEqual(["Lose weight", expect.stringContaining("No rush.")]);
    expect(await appendLines(deps, userId, [{ role: "assistant", scripted: "not-a-line" } as never])).toEqual({ appended: 0, reason: "bad-line" });
    expect(await appendLines(deps, userId, [{ role: "assistant", text: "prose" } as never])).toEqual({ appended: 0, reason: "bad-line" });
    expect(await appendLines(deps, userId, [{ role: "user", text: "   " }])).toEqual({ appended: 0, reason: "bad-line" });
    // Parameters are the one place client text reaches an assistant line: only declared keys, short.
    expect(await appendLines(deps, userId, [{ role: "assistant", scripted: "trial-started", params: { price: "€39.99 a year" } }])).toEqual({ appended: 1 });
    expect(await appendLines(deps, userId, [{ role: "assistant", scripted: "trial-started", params: { price: "x".repeat(65) } }])).toEqual({ appended: 0, reason: "bad-line" });
    expect(await appendLines(deps, userId, [{ role: "assistant", scripted: "camera-closed", params: { price: "prose" } }])).toEqual({ appended: 0, reason: "bad-line" });
    expect(await appendLines(deps, userId, Array.from({ length: MAX_APPEND_LINES_PER_BATCH + 1 }, () => ({ role: "user" as const, text: "x" })))).toEqual({ appended: 0, reason: "bad-line" });
    expect(await thread(userId)).toHaveLength(3);
  });

  it("appends an onboarding question by coordinate, worded from the server's own copy", async () => {
    // The chat flow asks in the app; the thread has to hold the same conversation, and the phone
    // still may not send prose. So it names a prompt and a bubble index, and the words come from
    // here — which also means an admin edit lands in the thread rather than a stale app's cache.
    const userId = await onboard();
    expect(await appendLines(deps, userId, [
      { role: "assistant", ask: { prompt: "goal", line: 0 } },
      { role: "user", text: "Lose weight" },
    ])).toEqual({ appended: 2 });
    const t = await thread(userId);
    expect(t.map(text)).toEqual([
      DEFAULT_ONBOARDING_CONTENT.screens.find((x) => x.id === "goal")!.asks.goal!.lines[0]!,
      "Lose weight",
    ]);

    // A coordinate that does not exist is a client and a server that disagree about the copy, and
    // guessing which sentence was meant would put a question in the thread nobody was asked.
    for (const ref of [{ prompt: "goal", line: 9 }, { prompt: "nope", line: 0 }, { prompt: "goal", line: -1 }, { prompt: "goal", line: 1.5 }]) {
      expect(await appendLines(deps, userId, [{ role: "assistant", ask: ref } as never]))
        .toEqual({ appended: 0, reason: "bad-line" });
    }
    expect(await thread(userId)).toHaveLength(2);
  });

  it("writes every line it composes in the ACCOUNT'S language, never the server's default (#358)", async () => {
    // The thread is composed HERE and read by the phone and by `/start`, so this is the one place a
    // German account can be handed English without any surface being able to notice. Asserted
    // against the tables rather than against prose: what is being proven is that the language
    // reaches the composer, not what German says.
    const userId = await onboard({ lang: "de" });
    const de = threadCopyFor("de");

    // A scripted line, named by the client, worded by the server.
    expect(await appendLines(deps, userId, [{ role: "assistant", scripted: "camera-closed" }]))
      .toEqual({ appended: 1 });
    expect((await thread(userId)).map(text)).toContain(scriptedLine("camera-closed", "de", {}));

    // An onboarding question by coordinate — the words come from this server's copy, in ITS language.
    await appendLines(deps, userId, [{ role: "assistant", ask: { prompt: "goal", line: 0 } }]);
    const askedInGerman = onboardingContentFor("de").screens.find((x) => x.id === "goal")!.asks.goal!.lines[0]!;
    expect((await thread(userId)).map(text)).toContain(askedInGerman);

    // A meal adds no words of ours, the first one included: the card carries the numbers.
    const first = await logPhotoMeal(deps, userId, photo());
    if (first.kind !== "logged") throw new Error("expected logged");
    expect((await thread(userId)).at(-1)!.kind).toBe("meal");

    const second = await logPhotoMeal(deps, userId, photo(9));
    if (second.kind !== "logged") throw new Error("expected logged");
    const after = await thread(userId);
    expect(after.at(-1)!.kind).toBe("meal");
  });

  it("words the goal-weight question for the goal that was chosen", async () => {
    // Rule 1 of copy.md's context model, enforced on the STORED line too: "faster isn't better" is
    // a warning about losing weight, and the thread must not show it to somebody who is gaining.
    const userId = await onboard();
    await patchProfile(deps, userId, { goal: "gain" });
    await appendLines(deps, userId, [{ role: "assistant", ask: { prompt: "target_weight_kg", line: 0 } }]);
    const stored = (await thread(userId)).map(text).join(" ");
    expect(stored).toContain("What weight are you aiming for");
    // v2's target ask carries no per-goal tail at all — a gainer reads the same neutral question.
    expect(stored).not.toContain("{loseTail}");
  });

  it("keeps a correction on the one card, which reads the meal as it is now", async () => {
    const userId = await onboard();
    const meal = await logPhotoMeal(deps, userId, photo());
    if (meal.kind !== "logged") throw new Error("expected logged");
    await handleText(deps, userId, { text: "half that", focusMealId: meal.mealId });
    const cards = (await thread(userId)).flatMap((e) => (e.kind === "meal" ? [e] : []));
    expect(cards.map((c) => c.event)).toEqual(["logged"]);
    // One message, read on request: a stored verdict would describe numbers since changed.
    expect(cards[0]!.meal!.kcal).toBeLessThan(meal.analysis.kcal);
  });

  it("keeps nothing from a refused turn", async () => {
    const userId = await onboard();
    await handleText(deps, userId, { text: "how much protein?" });
    await store.setFreeAnalyses(userId, null);
    expect((await handleText(deps, userId, { text: "and carbs?" })).kind).toBe("subscription-required");
    expect(await thread(userId)).toHaveLength(2);
    // The verdict prose is the design's; an ordinary question gets the model's answer and no more.
    expect((await thread(userId)).map((e) => e.kind)).toEqual(["text", "text"]);
  });

  it("is scoped, and erased with the account", async () => {
    const a = await onboard();
    const b = await onboard();
    await handleText(deps, a, { text: "how much protein?" });
    expect(await thread(b)).toEqual([]);
    await store.deleteUser(a);
    expect(await thread(a)).toEqual([]);
  });

  it("pages backwards from the newest, and says when the start is reached", async () => {
    const userId = await onboard();
    for (const q of ["how much one?", "how much two?", "how much three?"]) {
      await handleText(deps, userId, { text: q });
    }
    const last = await chatHistory(deps, userId, { limit: 4 });
    expect(last.entries).toHaveLength(4);
    expect(text(last.entries[0]!)).toBe("how much two?");
    expect(last.before).not.toBeNull();
    const older = await chatHistory(deps, userId, { before: last.before!, limit: 4 });
    expect(older.entries.map((e) => e.role)).toEqual(["user", "assistant"]);
    expect(text(older.entries[0]!)).toBe("how much one?");
    expect(older.before).toBeNull();
  });
});

describe("diary", () => {
  it("sums a day and reports the user's targets alongside", async () => {
    const userId = await onboard();
    await logPhotoMeal(deps, userId, photo(8));
    await logPhotoMeal(deps, userId, photo(16));
    const view = (await day(deps, userId))!;
    expect(view.meals).toHaveLength(2);
    expect(view.totals.kcal).toBe(view.meals.reduce((n, m) => n + m.kcal, 0));
    expect(view.targets.kcal).toBeGreaterThan(0);
  });

  it("lists a day newest first by the clock times its rows show, not the instants they were logged", async () => {
    // A meal logged for yesterday ("I had ramen yesterday", or "move to yesterday") keeps the instant
    // it was logged, so ordering by instant put this morning's 09:00 after last night's dinner.
    const userId = await onboard();
    const logged = await logPhotoMeal(deps, userId, photo());
    if (logged.kind !== "logged") throw new Error("expected logged");
    const template = (await day(deps, userId))!.meals[0]!;
    const on = "2026-08-01";
    const at = async (ts: string) => {
      await store.insertMeal({ ...template, id: crypto.randomUUID(), ts, date: on });
    };
    await at("2026-08-01T06:00:00.000Z"); // 08:00 in Berlin
    await at("2026-08-02T07:00:00.000Z"); // 09:00 the NEXT morning, logged for this day
    await at("2026-08-01T17:00:00.000Z"); // 19:00
    await at("2026-07-31T20:30:00.000Z"); // 22:30 the evening BEFORE, moved onto this day
    await at("2026-07-31T22:15:00.000Z"); // 00:15 — this day in Berlin, still the previous one in UTC
    const view = (await day(deps, userId, on))!;
    expect(view.meals.map((m) => localTime("Europe/Berlin", new Date(m.ts))))
      .toEqual(["22:30", "19:00", "09:00", "08:00", "00:15"]);
  });

  it("never shows one user another's meals", async () => {
    const a = await onboard();
    const b = await onboard();
    await logPhotoMeal(deps, a, photo());
    expect((await day(deps, b))!.meals).toHaveLength(0);
  });

  it("carries the score on each meal and the kcal-weighted mean on the day (#118)", async () => {
    // The pinned persona: porridge scores 8, the flat white 5, and 312/214kcal of them weigh the
    // day to 6.8 — which is 7 rounded.
    const userId = await onboard();
    const date = localDate(CONFIG.timezone);
    const put = (ts: string, m: {
      kcal: number; protein_g: number; carbs_g: number; fat_g: number;
      satfat_g: number; fiber_g: number; sugar_g: number; sodium_mg: number;
    }) => store.insertMeal({
      id: crypto.randomUUID(), user_id: userId, ts, date,
      isFood: true, items: [], verdicts: {}, healthScore: null, confidence: "high", notes: "",
      corrected: false, model: "test", ...m,
    });
    await put(`${date}T08:00:00.000Z`, { kcal: 312, protein_g: 11, carbs_g: 52, fat_g: 7, satfat_g: 1.8, fiber_g: 7, sugar_g: 18, sodium_mg: 160 });
    await put(`${date}T17:00:00.000Z`, { kcal: 214, protein_g: 9, carbs_g: 34, fat_g: 5, satfat_g: 3, fiber_g: 3, sugar_g: 26, sodium_mg: 120 });
    const view = (await day(deps, userId))!;
    expect(view.meals.map((m) => m.healthScore?.score)).toEqual([5, 8]);
    expect(view.healthScore).toBe(7);
  });

  it("puts the score on the logged card and on its thread entry (#118)", async () => {
    const userId = await onboard();
    const res = await logPhotoMeal(deps, userId, photo());
    if (res.kind !== "logged") throw new Error("expected logged");
    expect(res.analysis.healthScore).not.toBeNull();
    expect(res.analysis.healthScore!.parts).toHaveLength(5);
    const entry = (await chatHistory(deps, userId, { limit: 10 })).entries.find((e) => e.kind === "meal");
    if (entry === undefined || entry.kind !== "meal") throw new Error("no meal entry");
    expect(entry.meal?.healthScore?.score).toBe(res.analysis.healthScore!.score);
  });

  it("returns per-day sums for the week", async () => {
    const userId = await onboard();
    await logPhotoMeal(deps, userId, photo());
    const days = (await week(deps, userId, 7))!;
    expect(days).toHaveLength(1);
    expect(days[0]!.date).toBe(localDate("Europe/Berlin"));
  });
});

describe("erasure", () => {
  it("deletes everything, not a flag", async () => {
    const userId = await onboard();
    await logPhotoMeal(deps, userId, photo());
    await store.deleteUser(userId);
    expect(await store.getProfile(userId)).toBeNull();
    expect(await store.mealsForDate(userId, localDate("Europe/Berlin"))).toHaveLength(0);
  });
});

describe("the streamed photo turn", () => {
  it("streams every item to onEvent before returning the result", async () => {
    const userId = await onboard();
    const events: PhotoEvent[] = [];
    const res = await logPhotoMeal(deps, userId, photo(), (e) => events.push(e));
    expect(res.kind).toBe("logged");
    const kinds = events.map((e) => e.kind);
    expect(kinds).toContain("reading");
    expect(kinds.filter((k) => k === "item").length).toBe((res as MealLogged).analysis.items.length);
    // The streamed rows are the rows the card carries, in order.
    const streamed = events.flatMap((e) => (e.kind === "item" ? [e.item.name] : []));
    expect(streamed).toEqual((res as MealLogged).analysis.items.map((i) => i.name));
  });

  // The write is deliberately not awaited in the turn — a latency reading is not worth a millisecond
  // on the card's path — so the read poll for it rather than racing it.
  const latencyOf = async () => {
    const today = localDate(deps.config.timezone);
    for (let i = 0; i < 50; i++) {
      const { latency } = await deps.store.adminMetrics({ days: 1, today, timezone: deps.config.timezone });
      if (latency.n > 0) return latency;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("timing never landed on the analysis row");
  };

  it("records the turn's timing on the analysis row, first item included when one streamed", async () => {
    const userId = await onboard();
    await logPhotoMeal(deps, userId, photo(), () => {});
    const latency = await latencyOf();
    // The demo analyzer is faster than a clock tick, so these are PRESENT, not positive.
    expect(latency.total.p50).not.toBeNull();
    expect(latency.firstItem.p50).not.toBeNull();
    // Eaten a moment ago: queue is receipt-to-call, small but present.
    expect(latency.queue.p50).toBeGreaterThanOrEqual(0);
  });

  it("records a firstItem of null on the JSON path, which never streams one", async () => {
    const userId = await onboard();
    await logPhotoMeal(deps, userId, photo());
    const latency = await latencyOf();
    expect(latency.total.p50).not.toBeNull();
    expect(latency.firstItem.p50).toBeNull();
  });
});

describe("photo storage", () => {
  it("keeps a logged meal's photos, in order, and puts the meal id on the photo bubble", async () => {
    const userId = await onboard();
    const res = await logPhotoMeal(deps, userId, { images: [async () => jpeg(8), async () => jpeg(12)] });
    expect(res.kind).toBe("logged");
    const mealId = (res as MealLogged).mealId;
    const stored = await store.getPhotos(userId, mealId);
    expect(stored.map((p) => p.position)).toEqual([0, 1]);
    expect(stored[0]!.mime).toBe("image/jpeg");
    expect(stored[1]!.bytes.byteLength).toBe(14);
    expect((await store.getMeal(userId, mealId))?.photos).toBe(2);
    const { entries } = await chatHistory(deps, userId, {});
    const bubble = entries.find((e) => e.role === "user" && e.kind === "photo");
    expect(bubble && bubble.role === "user" && bubble.kind === "photo" ? bubble.mealId : null).toBe(mealId);
  });

  it("stores nothing when the analysis is not food or fails", async () => {
    const userId = await onboard();
    const base = demoPorts();
    const notFood: LlmPorts = { ...base, analyzePhoto: async (i, d) => ({ ...(await base.analyzePhoto(i, d)), isFood: false }) };
    expect((await logPhotoMeal(makeDeps({}, notFood), userId, photo())).kind).toBe("not-food");
    const failing: LlmPorts = { ...base, analyzePhoto: async () => { throw new Error("boom"); } };
    expect((await logPhotoMeal(makeDeps({}, failing), userId, photo())).kind).toBe("analysis-failed");
    const today = localDate(deps.config.timezone);
    expect(await store.mealsForDate(userId, today)).toEqual([]);
  });

  it("still logs the meal when the photo store fails", async () => {
    const userId = await onboard();
    const broken: Store = { ...store, putPhotos: async () => { throw new Error("disk full"); } };
    const res = await logPhotoMeal({ ...deps, store: broken }, userId, photo());
    expect(res.kind).toBe("logged");
    expect((await store.getMeal(userId, (res as MealLogged).mealId))?.photos ?? 0).toBe(0);
    // And the bubble names no meal, so the app draws no frame for a photo that is not there.
    const { entries } = await chatHistory(deps, userId, {});
    const bubble = entries.find((e) => e.role === "user" && e.kind === "photo");
    expect(bubble && bubble.role === "user" && bubble.kind === "photo" ? bubble.mealId : "missing").toBeNull();
  });
});

describe("corrections re-see the photo", () => {
  it("hands the stored photos to the router for a correction, and nothing for a text meal", async () => {
    const userId = await onboard();
    const seen: (Uint8Array[] | undefined)[] = [];
    const spy: LlmPorts = { ...demoPorts(), routeText: async (i) => { seen.push(i.loadFocusImages ? await i.loadFocusImages() : undefined); return demoPorts().routeText(i); } };
    const d = makeDeps({}, spy);
    const logged = await logPhotoMeal(d, userId, photo(8)) as MealLogged;
    await handleText(d, userId, { text: "half that", focusMealId: logged.mealId });
    expect(seen[0]?.length).toBe(1);
    expect(seen[0]?.[0]?.byteLength).toBe(10);

    const proposed = await handleText(d, userId, { text: "a bowl of rice" });
    const textMeal = await confirmPendingMeal(d, userId, (proposed as { pendingId: string }).pendingId) as MealLogged;
    await handleText(d, userId, { text: "half that", focusMealId: textMeal.mealId });
    expect(seen[2]).toBeUndefined();
  });
});

describe("re-analysis", () => {
  it("re-reads the stored photo, charged like a photo, and replaces the numbers without marking a correction", async () => {
    const userId = await onboard();
    const logged = await logPhotoMeal(deps, userId, photo(8)) as MealLogged;
    await editMeal(deps, userId, logged.mealId, { kcal: 999 });
    expect((await store.getMeal(userId, logged.mealId))!.corrected).toBe(true);

    const res = await reanalyzeMeal(makeDeps({ llmModel: "demo-2" }), userId, logged.mealId);
    expect(res.kind).toBe("updated");
    expect((res as MealUpdated).via).toBe("reanalysis");
    const after = (await store.getMeal(userId, logged.mealId))!;
    expect(after.kcal).not.toBe(999);
    expect(after.corrected).toBe(false);
    expect(after.model).toBe("demo-2");
    expect(after.photos).toBe(1);
  });

  it("a re-read changes the numbers in place and appends nothing (#608)", async () => {
    const userId = await onboard();
    const meal = await logPhotoMeal(deps, userId, photo());
    if (meal.kind !== "logged") throw new Error(meal.kind);
    const before = (await chatHistory(deps, userId, {})).entries;
    const out = await reanalyzeMeal(deps, userId, meal.mealId);
    expect(out.kind).toBe("updated");
    const after = (await chatHistory(deps, userId, {})).entries;
    expect(after.map((e) => e.id)).toEqual(before.map((e) => e.id));
  });

  it("a re-read hands the analyzer the photo line's words as the caption", async () => {
    const seen: (string | undefined)[] = [];
    const llm: LlmPorts = { ...demoPorts(), analyzePhoto: async (input) => { seen.push(input.caption); return demoPorts().analyzePhoto(input); } };
    const d = makeDeps({}, llm);
    const userId = await onboard();
    const meal = await logPhotoMeal(d, userId, { ...photo(), caption: "rice, not couscous" });
    if (meal.kind !== "logged") throw new Error(meal.kind);
    await reanalyzeMeal(d, userId, meal.mealId);
    expect(seen).toEqual(["rice, not couscous", "rice, not couscous"]);
  });

  it("is charged before the call, and behind the paywall", async () => {
    const userId = await onboard();
    const logged = await logPhotoMeal(deps, userId, photo(8)) as MealLogged;
    expect((await reanalyzeMeal(deps, userId, logged.mealId)).kind).toBe("updated");
    expect(await store.countUserAnalyses(userId)).toBe(2);
    await store.setFreeAnalyses(userId, null);
    expect((await reanalyzeMeal(deps, userId, logged.mealId)).kind).toBe("subscription-required");
  });

  it("refuses a meal with no photo and another user's meal", async () => {
    const userId = await onboard();
    const proposed = await handleText(deps, userId, { text: "a bowl of rice" });
    const textMeal = await confirmPendingMeal(deps, userId, (proposed as { pendingId: string }).pendingId) as MealLogged;
    expect((await reanalyzeMeal(deps, userId, textMeal.mealId)).kind).toBe("no-photo");

    const other = await onboard();
    const logged = await logPhotoMeal(deps, userId, photo(8)) as MealLogged;
    expect((await reanalyzeMeal(deps, other, logged.mealId)).kind).toBe("target-gone");
  });

  it("leaves the meal alone when the analyzer fails or sees no food", async () => {
    const userId = await onboard();
    const logged = await logPhotoMeal(deps, userId, photo(8)) as MealLogged;
    const before = (await store.getMeal(userId, logged.mealId))!;
    const base = demoPorts();
    const failing: LlmPorts = { ...base, analyzePhoto: async () => { throw new Error("boom"); } };
    expect((await reanalyzeMeal(makeDeps({}, failing), userId, logged.mealId)).kind).toBe("analysis-failed");
    const notFood: LlmPorts = { ...base, analyzePhoto: async (i, d) => ({ ...(await base.analyzePhoto(i, d)), isFood: false }) };
    expect((await reanalyzeMeal(makeDeps({}, notFood), userId, logged.mealId)).kind).toBe("not-food");
    expect((await store.getMeal(userId, logged.mealId))!.kcal).toBe(before.kcal);
  });

  it("replaces the confidence with the new read's, so the pill describes the numbers on the card", async () => {
    const userId = await onboard();
    const base = demoPorts();
    const logged = await logPhotoMeal(deps, userId, photo(8)) as MealLogged;
    const unsure: LlmPorts = { ...base, analyzePhoto: async (i, d) => ({ ...(await base.analyzePhoto(i, d)), confidence: "low" }) };
    expect((await reanalyzeMeal(makeDeps({}, unsure), userId, logged.mealId)).kind).toBe("updated");
    expect((await store.getMeal(userId, logged.mealId))!.confidence).toBe("low");
  });

  it("gives the analysis back when the gateway refused before routing", async () => {
    const userId = await onboard();
    const logged = await logPhotoMeal(deps, userId, photo(8)) as MealLogged;
    const refused: LlmPorts = { ...demoPorts(), analyzePhoto: async () => { throw new GatewayRefusal(402, "llm http 402: out of credits"); } };
    expect((await reanalyzeMeal(makeDeps({}, refused), userId, logged.mealId)).kind).toBe("provider-down");
    // Refunded: only the photo's own charge is left.
    expect(await store.countUserAnalyses(userId)).toBe(1);
  });
});

// ── What each analysis cost (#484) ───────────────────────────────────────────────────────────

describe("what each analysis cost", () => {
  const spend = async () => {
    const zone = deps.config.timezone;
    return (await store.adminMetrics({ days: 1, today: localDate(zone), timezone: zone })).days[0]!;
  };

  it("adds every call a photo turn made to the analysis it charged", async () => {
    const userId = await onboard();
    const llm: LlmPorts = {
      ...demoPorts(),
      analyzePhoto: async (i) => { i.onCost?.(0.25); i.onCost?.(0.5); return await demoPorts().analyzePhoto(i); },
    };
    expect((await logPhotoMeal(makeDeps({}, llm), userId, photo())).kind).toBe("logged");
    const d = await spend();
    expect(d.analyses).toBe(1);
    expect(d.costUsd).toBeCloseTo(0.75, 9);
    expect(d.unpriced).toBe(0);
  });

  it("prices a question as the router's calls and the coach's, on one analysis", async () => {
    const userId = await onboard();
    const llm: LlmPorts = {
      ...demoPorts(),
      routeText: async (i) => { i.onCost?.(0.25); return { intent: "answer" }; },
      coach: async (i) => { i.onCost?.(0.5); return { reply: "From the coach.", suggestions: [] }; },
    };
    expect((await handleText(makeDeps({}, llm), userId, { text: "how is my week?" })).kind).toBe("answered");
    const d = await spend();
    expect(d.analyses).toBe(1);
    expect(d.costUsd).toBeCloseTo(0.75, 9);
  });

  it("keeps a failed turn charged, and its cost marked as a floor", async () => {
    const userId = await onboard();
    const llm: LlmPorts = {
      ...demoPorts(),
      analyzePhoto: async (i) => { i.onCost?.(0.25); i.onCost?.(null); throw new Error("llm timeout after 90000ms"); },
    };
    expect((await logPhotoMeal(makeDeps({}, llm), userId, photo())).kind).toBe("analysis-failed");
    const d = await spend();
    expect(d.analyses).toBe(1);
    expect(d.costUsd).toBeCloseTo(0.25, 9);
    expect(d.unpriced).toBe(1);
  });

  it("says so in the log when a cost finds no analysis left to land on", async () => {
    const userId = await onboard();
    const today = localDate(deps.config.timezone);
    const charged = await charge(deps, userId, today, "photo");
    if (!("analysisId" in charged)) throw new Error(`expected a charge, got ${charged.kind}`);
    const { analysisId, onCost } = charged;
    // Refunded while a call was still out — a schema retry beside a refunded analysis, or a merge.
    await store.undoAnalysis(userId, analysisId);
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      onCost(0.125);
      await new Promise((r) => setTimeout(r, 0));
      expect(errors).toHaveBeenCalledTimes(1);
      expect(String(errors.mock.calls[0]![0])).toContain("cost not recorded");
    } finally {
      errors.mockRestore();
    }
  });

  it("refunds the refused turn's own analysis, never a concurrent turn's (#537)", async () => {
    const userId = await onboard();
    let secondCharged!: () => void;
    const charged = new Promise<void>((r) => { secondCharged = r; });
    let calls = 0;
    const llm: LlmPorts = {
      ...demoPorts(),
      analyzePhoto: async (i) => {
        if (++calls === 1) { await charged; throw new GatewayRefusal(429, "llm http 429: rate limited"); }
        secondCharged();
        i.onCost?.(0.5);
        return await demoPorts().analyzePhoto(i);
      },
    };
    const d = makeDeps({}, llm);
    const turns = await Promise.all([logPhotoMeal(d, userId, photo()), logPhotoMeal(d, userId, photo())]);
    expect(turns.map((t) => t.kind).sort()).toEqual(["analysis-failed", "logged"]);
    const day = await spend();
    expect(day.analyses).toBe(1);
    expect(day.costUsd).toBeCloseTo(0.5, 9);
  });

  it("prices a re-read like the photo it re-reads", async () => {
    const userId = await onboard();
    const logged = await logPhotoMeal(deps, userId, photo()) as MealLogged;
    const llm: LlmPorts = { ...demoPorts(), analyzePhoto: async (i) => { i.onCost?.(0.5); return await demoPorts().analyzePhoto(i); } };
    expect((await reanalyzeMeal(makeDeps({}, llm), userId, logged.mealId)).kind).toBe("updated");
    const d = await spend();
    expect(d.analyses).toBe(2);
    expect(d.costUsd).toBeCloseTo(0.5, 9);
  });

  // One llm_calls ROW PER PROVIDER CALL (#602) — the metric beside the cost, on the same analysis.
  const metric = (call: string): LlmCallMetric => ({
    call, modelRequested: "m", modelServed: "m", provider: "p",
    promptTokens: 1, completionTokens: 1, reasoningTokens: 0, costUsd: 0.1,
    msFirstByte: 1, msFirstItem: null, msTotal: 2,
    status: "ok", attempt: 0, fallbackUsed: false, generationId: "gen-x",
    images: 1, imageBytes: 10, errorBody: null,
  });

  it("writes the calls a photo turn made on the analysis it charged", async () => {
    const userId = await onboard();
    const llm: LlmPorts = {
      ...demoPorts(),
      analyzePhoto: async (i) => {
        i.onCall?.(metric("meal_analysis"));
        i.onCall?.(metric("meal_analysis"));
        return await demoPorts().analyzePhoto(i);
      },
    };
    expect((await logPhotoMeal(makeDeps({}, llm), userId, photo())).kind).toBe("logged");
    // Fired and forgotten like the cost — the rows land on the next microtask.
    await new Promise((r) => setTimeout(r, 0));
    const calls = await store.llmCalls(userId);
    // The two the fake emitted, plus the canned one the demo port emits like a real port would.
    expect(calls.length).toBe(3);
    expect(calls.every((c) => c.kind === "photo" && c.status === "ok")).toBe(true);
    expect(calls.filter((c) => c.generationId === "gen-x").length).toBe(2);
    expect(calls.every((c) => typeof c.analysisId === "string")).toBe(true);
  });

  // #3435: a credit-class answer (401/402 — the account or the key, not a model that ran) writes
  // its provider body on the call's row, mails the operator once, and reads as `provider-down` —
  // our side, retriable in a bit — rather than a bare analysis-failed.
  it("a provider 402 stores its body, alerts the operator once, and answers provider-down", async () => {
    const mails: { to: string; subject: string; text: string }[] = [];
    const mail = {
      sendSignInCode: async () => {},
      sendAlert: async (to: string, subject: string, text: string) => { mails.push({ to, subject, text }); },
    };
    const failed402 = (call: string): LlmCallMetric => ({
      ...metric(call), status: "http_402",
      errorBody: '{"error":{"message":"Insufficient credits","code":402}}',
    });
    const refused: EngineDeps = {
      ...makeDeps({ alertEmail: "ops@example.com" }, {
        ...demoPorts(),
        analyzePhoto: async (i) => { i.onCall?.(failed402("meal_analysis")); throw new GatewayRefusal(402, "llm http 402: insufficient credits"); },
        routeText: async (i) => { i.onCall?.(failed402("route")); throw new GatewayRefusal(402, "llm http 402: insufficient credits"); },
      }),
      mail,
    };
    const userId = await onboard();
    expect(await logPhotoMeal(refused, userId, photo())).toEqual({ kind: "provider-down" });
    expect(await handleText(refused, userId, { text: "two eggs on toast" })).toEqual({ kind: "provider-down" });
    await new Promise((r) => setTimeout(r, 0));
    // The charge came back (402 generated nothing), and BOTH calls' rows keep what the provider said.
    expect(await store.countUserAnalyses(userId)).toBe(0);
    const calls = await store.llmCalls(userId);
    expect(calls.map((c) => c.status)).toEqual(["http_402", "http_402"]);
    expect(calls.every((c) => c.errorBody?.includes("Insufficient credits"))).toBe(true);
    // One alert for the burst, not one per call — a down provider fails every turn until it is fixed.
    expect(mails.length).toBe(1);
    expect(mails[0]).toMatchObject({ to: "ops@example.com" });
    expect(mails[0]!.subject + mails[0]!.text).toContain("402");
    expect(mails[0]!.subject + mails[0]!.text).toContain("Insufficient credits");
  });

  it("a non-credit provider failure mails nobody", async () => {
    const mails: string[] = [];
    const mail = {
      sendSignInCode: async () => {},
      sendAlert: async (to: string) => { mails.push(to); },
    };
    const refused: EngineDeps = {
      ...makeDeps({ alertEmail: "ops@example.com" }, {
        ...demoPorts(),
        analyzePhoto: async (i) => {
          i.onCall?.({ ...metric("meal_analysis"), status: "http_500", errorBody: '{"error":"upstream"}' });
          throw new GatewayRefusal(500, "llm http 500");
        },
      }),
      mail,
    };
    const userId = await onboard();
    expect(await logPhotoMeal(refused, userId, photo())).toEqual({ kind: "analysis-failed" });
    await new Promise((r) => setTimeout(r, 0));
    expect(mails).toEqual([]);
  });

  // The credit-class alert fires on the METRIC, so a 402 on a billed call (the schema retry, the
  // router's second call — anything after a completion that was charged) still reaches the
  // operator, while the turn keeps its charge and its plain failure: only an unbilled GatewayRefusal
  // earns provider-down.
  it("a 402 on a billed call still alerts, and the turn stays charged", async () => {
    const mails: string[] = [];
    const mail = {
      sendSignInCode: async () => {},
      sendAlert: async (to: string) => { mails.push(to); },
    };
    const refused: EngineDeps = {
      ...makeDeps({ alertEmail: "ops@example.com" }, {
        ...demoPorts(),
        analyzePhoto: async (i) => {
          i.onCall?.(metric("meal_analysis"));
          i.onCall?.({ ...metric("meal_analysis"), status: "http_402", attempt: 1, errorBody: '{"error":{"message":"Insufficient credits"}}' });
          throw new Error("llm http 402: insufficient credits");
        },
      }),
      mail,
    };
    const userId = await onboard();
    expect(await logPhotoMeal(refused, userId, photo())).toEqual({ kind: "analysis-failed" });
    await new Promise((r) => setTimeout(r, 0));
    expect(await store.countUserAnalyses(userId)).toBe(1);
    expect(mails.length).toBe(1);
  });

  // "Never throws" is the whole contract: a mail port that dies — synchronously or on the wire —
  // must not take the turn it rode in on down with it.
  it("a mail port that throws cannot break the turn the alert rode in on", async () => {
    for (const sendAlert of [
      () => { throw new Error("smtp down"); },
      async () => { throw new Error("smtp down"); },
    ]) {
      const mail = { sendSignInCode: async () => {}, sendAlert };
      const refused: EngineDeps = {
        ...makeDeps({ alertEmail: "ops@example.com" }, {
          ...demoPorts(),
          analyzePhoto: async (i) => {
            i.onCall?.({ ...metric("meal_analysis"), status: "http_402", errorBody: "{}" });
            throw new GatewayRefusal(402, "llm http 402");
          },
        }),
        mail: mail as EngineDeps["mail"],
      };
      const userId = await onboard();
      expect(await logPhotoMeal(refused, userId, photo())).toEqual({ kind: "provider-down" });
    }
  });

  // No alert address configured: the feature degrades to the (unthrottled) log line, not silence —
  // the metric row and the honest state are unaffected.
  it("an unset alert address logs every credit-class call and mails nobody", async () => {
    const mails: string[] = [];
    const errs: string[] = [];
    const spy = spyOn(console, "error").mockImplementation((...a: unknown[]) => { errs.push(a.map(String).join(" ")); });
    try {
      const mail = {
        sendSignInCode: async () => {},
        sendAlert: async (to: string) => { mails.push(to); },
      };
      const refused: EngineDeps = {
        ...makeDeps({}, {
          ...demoPorts(),
          analyzePhoto: async (i) => {
            i.onCall?.({ ...metric("meal_analysis"), status: "http_402", errorBody: "{}" });
            throw new GatewayRefusal(402, "llm http 402");
          },
        }),
        mail,
      };
      const userId = await onboard();
      expect(await logPhotoMeal(refused, userId, photo())).toEqual({ kind: "provider-down" });
      await new Promise((r) => setTimeout(r, 0));
      expect(mails).toEqual([]);
      expect(errs.some((l) => l.includes("ALERT provider http_402"))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  // One mail per window, keyed on the mail port: a burst is one incident, and the "still down"
  // re-alert waits the window out.
  it("the alert mails once per window, then again when the provider stays down", async () => {
    const mails: string[] = [];
    const mail = {
      sendSignInCode: async () => {},
      sendAlert: async (to: string) => { mails.push(to); },
    };
    const d: EngineDeps = { ...makeDeps({ alertEmail: "ops@example.com" }), mail };
    const m = { ...metric("meal_analysis"), status: "http_402", errorBody: "{}" };
    const t = Date.now();
    alertProviderCredit(d, m, t);
    alertProviderCredit(d, m, t + 60_000);
    alertProviderCredit(d, m, t + ALERT_EVERY_MS + 1);
    await new Promise((r) => setTimeout(r, 0));
    expect(mails.length).toBe(2);
  });

  it("names a question turn's calls by what they were — the route, then the coach", async () => {
    const userId = await onboard();
    const llm: LlmPorts = {
      ...demoPorts(),
      routeText: async (i) => { i.onCall?.(metric("route")); return { intent: "answer" }; },
      coach: async (i) => { i.onCall?.(metric("coach")); return { reply: "From the coach.", suggestions: [] }; },
    };
    expect((await handleText(makeDeps({}, llm), userId, { text: "how is my week?" })).kind).toBe("answered");
    await new Promise((r) => setTimeout(r, 0));
    expect((await store.llmCalls(userId)).map((c) => c.kind)).toEqual(["route", "coach"]);
  });
});

// ── How a turn was produced (#486) ────────────────────────────────────────────────────────────

describe("how a turn was produced", () => {
  const MODELS = { llmModel: "vision-model", llmChatModel: "chat-model" };
  const lines = async (userId: string) => (await store.chatBefore(userId, null, 50)).reverse();

  it("keeps the router's intent on the words and the coach's model on the answer", async () => {
    const userId = await onboard();
    expect((await handleText(makeDeps(MODELS), userId, { text: "how much protein have I had?" })).kind).toBe("answered");
    const [asked, answered] = await lines(userId);
    expect([asked!.intent, asked!.model]).toEqual(["answer", null]);
    expect([answered!.intent, answered!.model]).toEqual([null, "chat-model"]);
  });

  it("a failed coach fails the turn — never answers from the router's uncomputed sentence (calodex#1220)", async () => {
    const userId = await onboard();
    const llm: LlmPorts = { ...demoPorts(), coach: async () => { throw new Error("the coach is down"); } };
    expect((await handleText(makeDeps(MODELS, llm), userId, { text: "how much protein have I had?" })).kind).toBe("analysis-failed");
  });

  it("keeps a described meal's intent on its words, and none on words no router read", async () => {
    const userId = await onboard();
    expect((await handleText(makeDeps(MODELS), userId, { text: "two eggs and toast" })).kind).toBe("proposed");
    await appendLines(deps, userId, [{ role: "user", text: "typed during onboarding" }]);
    expect((await lines(userId)).map((m) => m.intent)).toEqual(["meal", null]);
  });

  it("names the analyzer's model on the question it asked, and none on the scripted lines", async () => {
    const userId = await onboard();
    const asks: LlmPorts = {
      ...demoPorts(),
      analyzePhoto: async (i) => ({
        ...(await demoPorts().analyzePhoto(i)), confidence: "low",
        question: { text: "Cooked in oil, or dry?", options: ["In oil", "Dry"] },
      }),
    };
    const d = makeDeps(MODELS, asks);
    await logPhotoMeal(d, userId, photo());
    await logPhotoMeal(d, userId, photo(9));
    const said = (await lines(userId)).filter((m) => m.role === "assistant" && m.kind === "text");
    expect(said.at(-1)).toMatchObject({ text: "Cooked in oil, or dry?", model: "vision-model" });
    // Nothing of ours stands beside it: the question is the only line.
    expect(said).toHaveLength(1);
  });
});

// ── The analysis behind a turn (#525) ─────────────────────────────────────────────────────────

describe("the analysis behind a turn", () => {
  const said = async (userId: string) => (await store.chatBefore(userId, null, 50)).reverse();

  it("names the analysis a question was charged to, on the words that asked it", async () => {
    const userId = await onboard();
    const llm: LlmPorts = {
      ...demoPorts(),
      routeText: async (i) => { i.onCost?.(0.25); return { intent: "answer" }; },
      coach: async (i) => { i.onCost?.(0.5); return { reply: "From the coach.", suggestions: [] }; },
    };
    expect((await handleText(makeDeps({}, llm), userId, { text: "how is my week?" })).kind).toBe("answered");
    const [asked] = await said(userId);
    expect(asked!.analysisId).not.toBeNull();
    expect(await store.analysisCosts(userId, [asked!.analysisId!]))
      .toEqual([{ id: asked!.analysisId!, costUsd: 0.75, unpricedCalls: 0 }]);
  });

  it("names it on the photo bubble and on a described meal's words, and on no line no charge opened", async () => {
    const userId = await onboard();
    await logPhotoMeal(deps, userId, photo());
    expect((await handleText(deps, userId, { text: "two eggs and toast" })).kind).toBe("proposed");
    await appendLines(deps, userId, [{ role: "user", text: "typed during onboarding" }]);
    const lines = await said(userId);
    const opened = lines.filter((m) => m.role === "user");
    expect(opened.map((m) => m.kind)).toEqual(["photo", "text", "text"]);
    expect(opened[0]!.analysisId).not.toBeNull();
    expect(opened[1]!.analysisId).not.toBeNull();
    expect(opened[1]!.analysisId).not.toBe(opened[0]!.analysisId);
    expect(opened[2]!.analysisId).toBeNull();
    // The assistant's side of a turn carries none: the line that opened it is the one that does.
    expect(lines.filter((m) => m.role === "assistant").every((m) => m.analysisId === null)).toBe(true);
  });
});

describe("the language on the profile", () => {
  // `PATCH /v1/profile { lang }` is the write EVERY picker in this product performs — the web
  // app's and the phone's — and nothing tested it. `/start`'s picker posts to its own route and is
  // covered in a browser; this is the one the two typed clients use.

  it("stores a language the reader picked, and reports it back", async () => {
    const id = await store.createUser("en");
    const out = await patchProfile(deps, id, { lang: "de" });
    expect(out?.ok).toBe(true);
    expect((await store.getProfile(id))?.lang).toBe("de");
  });

  it("accepts every language LANGS_READY offers, because the picker offers them", async () => {
    for (const lang of LANGS_READY) {
      const id = await store.createUser("en");
      expect((await patchProfile(deps, id, { lang }))?.ok, lang).toBe(true);
      expect((await store.getProfile(id))?.lang, lang).toBe(lang);
    }
  });

  it("refuses a language this server does not store, and changes nothing", async () => {
    const id = await store.createUser("de");
    const out = await patchProfile(deps, id, { lang: "xx" as never });
    expect(out?.ok).toBe(false);
    expect(out?.ok === false && out.rejected.field).toBe("lang");
    // The refusal is total: a rejected patch must not have written the fields beside it.
    expect((await store.getProfile(id))?.lang).toBe("de");
  });

  it("validates against LANGS and NOT LANGS_READY, which is the wider claim", async () => {
    // `LANGS` is what the server stores and what the model answers in; `LANGS_READY` is the
    // smaller claim about what a client can render end to end. Narrowing the write to the second
    // would create a state device auth can reach and the user cannot re-set. They are equal today,
    // so this asserts the RELATIONSHIP rather than a value.
    expect(LANGS_READY.every((l) => (LANGS as readonly string[]).includes(l))).toBe(true);
  });
});

// A typed meal and a typed correction are grounded in the catalog like a photo is (#558).
describe("text turns are grounded in the food catalog", () => {
  const oats = {
    id: "usda-sr:oat-porridge", source: "usda-sr", name: "oat porridge", name_de: null, name_en: "oat porridge",
    names: {}, category: null, kcal_per_100g: 70, protein_g_per_100g: 2.5, carbs_g_per_100g: 12, fat_g_per_100g: 1.5,
    satfat_g_per_100g: null, fiber_g_per_100g: null, sugar_g_per_100g: null, sodium_mg_per_100g: null,
    nutrients: {}, portions: [], source_url: null, attribution: [],
  } as unknown as FoodRef;
  const item = (name_en: string) => ({
    name: name_en, name_en, grams: 200, kcal: 160, protein_g: 5, carbs_g: 26, fat_g: 4, kcal_per_100g: 80,
  });
  const plate = (name_en: string): AnalyzedMeal => ({
    isFood: true, items: [item(name_en)], kcal: 160, protein_g: 5, carbs_g: 26, fat_g: 4,
    satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0, confidence: "high", notes: "",
  });
  const typed = (name_en: string): LlmPorts => ({
    ...demoPorts(), routeText: async () => ({ intent: "meal", analysis: plate(name_en), dayOffset: 0 }),
  });
  const corrected = (name_en: string): LlmPorts => ({
    ...demoPorts(),
    // "It was X" keys the swap by position and lists the rest of the plate as taken off —
    // the shape a real correction answer carries since calodex#1224.
    routeText: async (input) => ({
      intent: "correction" as const,
      analysis: {
        ...plate(name_en),
        items: [{ ...item(name_en), from_index: 0 }],
        removed_item_indexes: input.focusMeal?.items.map((_, i) => i).filter((i) => i > 0) ?? null,
      },
    }),
  });

  it("a typed meal whose item matches a catalog row takes the row's numbers", async () => {
    await store.putFoodRefs([oats]);
    const res = await handleText(makeDeps({}, typed("oat porridge")), await onboard(), { text: "porridge" });
    if (res.kind !== "proposed") throw new Error(`expected proposed, got ${res.kind}`);
    expect(res.analysis.kcal).toBe(140);
    expect(res.analysis.items[0]).toMatchObject({
      kcal: 140, protein_g: 5, carbs_g: 24, fat_g: 3, kcal_per_100g: 70,
      ref: "usda-sr:oat-porridge",
      food: { name: "oat porridge", source: "usda-sr", per100: { kcal: 70, protein_g: 2.5, carbs_g: 12, fat_g: 1.5 }, attribution: [] },
    });
  });

  it("a typed meal with no catalog match keeps the model's numbers", async () => {
    await store.putFoodRefs([oats]);
    const res = await handleText(makeDeps({}, typed("dragonfruit sorbet")), await onboard(), { text: "sorbet" });
    if (res.kind !== "proposed") throw new Error(`expected proposed, got ${res.kind}`);
    expect(res.analysis.kcal).toBe(160);
  });

  it("a typed correction whose item matches a catalog row takes the row's numbers", async () => {
    await store.putFoodRefs([oats]);
    const userId = await onboard();
    const first = await logPhotoMeal(deps, userId, photo());
    if (first.kind !== "logged") throw new Error("expected logged");
    const res = await handleText(makeDeps({}, corrected("oat porridge")), userId, { text: "it was porridge", focusMealId: first.mealId });
    if (res.kind !== "updated") throw new Error(`expected updated, got ${res.kind}`);
    expect(res.analysis.kcal).toBe(140);
    expect((await store.getMeal(userId, first.mealId))!.kcal).toBe(140);
  });

  it("a typed correction with no catalog match keeps the model's numbers", async () => {
    await store.putFoodRefs([oats]);
    const userId = await onboard();
    const first = await logPhotoMeal(deps, userId, photo());
    if (first.kind !== "logged") throw new Error("expected logged");
    const res = await handleText(makeDeps({}, corrected("dragonfruit sorbet")), userId, { text: "it was sorbet", focusMealId: first.mealId });
    if (res.kind !== "updated") throw new Error(`expected updated, got ${res.kind}`);
    expect(res.analysis.kcal).toBe(160);
  });

  it("a typed correction keeps the provenance it was grounded with; a client's PATCH is reconciled (#562)", async () => {
    await store.putFoodRefs([oats]);
    const userId = await onboard();
    const first = await logPhotoMeal(deps, userId, photo());
    if (first.kind !== "logged") throw new Error("expected logged");
    // The correction's item is new to this meal AND the server grounded it this turn: ref+food
    // must survive applyCorrection, or a renamed item would show "Estimate" over catalog numbers.
    const res = await handleText(makeDeps({}, corrected("oat porridge")), userId, { text: "it was porridge", focusMealId: first.mealId });
    if (res.kind !== "updated") throw new Error(`expected updated, got ${res.kind}`);
    const stored = (await store.getMeal(userId, first.mealId))!;
    expect(stored.items[0]).toMatchObject({ ref: "usda-sr:oat-porridge", food: { source: "usda-sr", name: "oat porridge" } });

    // The SAME items sent as a client's PATCH on a meal that never had them are claims, not
    // provenance: ref and food drop, and the item is an estimate.
    const second = await logPhotoMeal(deps, userId, photo());
    if (second.kind !== "logged") throw new Error("expected logged");
    const patched = await editMeal(deps, userId, second.mealId, { items: stored.items });
    if (patched.kind !== "updated") throw new Error(`expected updated, got ${patched.kind}`);
    const after = (await store.getMeal(userId, second.mealId))!;
    expect(after.items[0]).not.toHaveProperty("ref");
    expect(after.items[0]).not.toHaveProperty("food");
    expect(after.items[0]!.kcal).toBe(140);
  });

  it("an edit recomputes satfat, fibre, sugar and sodium from the stored snapshots (#566)", async () => {
    await store.putFoodRefs([{ ...oats, satfat_g_per_100g: 1, fiber_g_per_100g: 2, sugar_g_per_100g: 3, sodium_mg_per_100g: 40 }]);
    const userId = await onboard();
    const first = await logPhotoMeal(deps, userId, photo());
    if (first.kind !== "logged") throw new Error("expected logged");
    const res = await handleText(makeDeps({}, corrected("oat porridge")), userId, { text: "it was porridge", focusMealId: first.mealId });
    if (res.kind !== "updated") throw new Error(`expected updated, got ${res.kind}`);
    const stored = (await store.getMeal(userId, first.mealId))!;
    expect(stored).toMatchObject({ satfat_g: 2, fiber_g: 4, sugar_g: 6, sodium_mg: 80 });

    const edited = await editMeal(deps, userId, first.mealId, { items: stored.items.map((i) => ({ ...i, grams: 100 })) });
    if (edited.kind !== "updated") throw new Error(`expected updated, got ${edited.kind}`);
    expect((await store.getMeal(userId, first.mealId))!).toMatchObject({ satfat_g: 1, fiber_g: 2, sugar_g: 3, sodium_mg: 40 });
  });

  it("an edit over a partly grounded meal never presents a partial catalog sum as the total (#1363)", async () => {
    await store.putFoodRefs([{ ...oats, satfat_g_per_100g: 1, fiber_g_per_100g: 2, sugar_g_per_100g: 3, sodium_mg_per_100g: 40 }]);
    const userId = await onboard();
    // A plate the catalog half-covers — the porridge grounds, the stew does not — keeps the
    // model's own figures for the whole meal (#566's rule: the base only when all matched).
    const half: AnalyzedMeal = {
      isFood: true,
      items: [
        item("oat porridge"),
        { name: "stew", name_en: "mystery stew", grams: 100, kcal: 150, protein_g: 6, carbs_g: 10, fat_g: 9, kcal_per_100g: 150 },
      ],
      kcal: 290, protein_g: 11, carbs_g: 34, fat_g: 12, satfat_g: 4, fiber_g: 5, sugar_g: 9, sodium_mg: 240,
      confidence: "high", notes: "",
    };
    const res = await logPhotoMeal(makeDeps({}, { ...demoPorts(), analyzePhoto: async () => half }), userId, photo());
    if (res.kind !== "logged") throw new Error(`expected logged, got ${res.kind}`);
    const stored = (await store.getMeal(userId, res.mealId))!;
    expect(stored).toMatchObject({ satfat_g: 4, fiber_g: 5, sugar_g: 9, sodium_mg: 240 });

    // Re-weighing the grounded item: the stew still carries no snapshot, so no nutrient is
    // catalog-known — the stored figures scale by the kcal ratio (220/290), they do not become
    // the porridge's 1/2/3/40 alone. A meal holding old zeros scales them the same way: an edit
    // is not the fix for stored zeros, and it cannot make a partial sum look like the total.
    const edited = await editMeal(deps, userId, res.mealId, {
      items: stored.items.map((i) => (i.ref ? { ...i, grams: 100 } : i)),
    });
    if (edited.kind !== "updated") throw new Error(`expected updated, got ${edited.kind}`);
    expect((await store.getMeal(userId, res.mealId))!).toMatchObject({
      kcal: 220, satfat_g: 3, fiber_g: 3.8, sugar_g: 6.8, sodium_mg: 182.1,
    });
  });
});

// The admin's grounding switches (#563): separate per path, default on, read per request.
describe("the grounding switches", () => {
  const oats = {
    id: "usda-sr:oat-porridge", source: "usda-sr", name: "oat porridge", name_de: null, name_en: "oat porridge",
    names: {}, category: null, kcal_per_100g: 70, protein_g_per_100g: 2.5, carbs_g_per_100g: 12, fat_g_per_100g: 1.5,
    satfat_g_per_100g: null, fiber_g_per_100g: null, sugar_g_per_100g: null, sodium_mg_per_100g: null,
    nutrients: {}, portions: [], source_url: null, attribution: [],
  } as unknown as FoodRef;
  const plate: AnalyzedMeal = {
    isFood: true,
    items: [{ name: "oat porridge", name_en: "oat porridge", grams: 200, kcal: 160, protein_g: 5, carbs_g: 26, fat_g: 4, kcal_per_100g: 80 }],
    kcal: 160, protein_g: 5, carbs_g: 26, fat_g: 4, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0, confidence: "high", notes: "",
  };
  const llm: LlmPorts = {
    ...demoPorts(),
    analyzePhoto: async () => plate,
    routeText: async () => ({ intent: "meal", analysis: plate, dayOffset: 0 }),
  };
  const photoKcal = async () => {
    const res = await logPhotoMeal(makeDeps({}, llm), await onboard(), photo());
    if (res.kind !== "logged") throw new Error(`expected logged, got ${res.kind}`);
    return res.analysis.kcal;
  };
  const textKcal = async () => {
    const res = await handleText(makeDeps({}, llm), await onboard(), { text: "porridge" });
    if (res.kind !== "proposed") throw new Error(`expected proposed, got ${res.kind}`);
    return res.analysis.kcal;
  };
  const ADMIN = "00000000-0000-4000-8000-000000000001";

  it("no stored row grounds both paths", async () => {
    await store.putFoodRefs([oats]);
    expect(await photoKcal()).toBe(140);
    expect(await textKcal()).toBe(140);
  });

  it("grounding.photo off keeps the model's numbers on a photo and leaves text grounded", async () => {
    await store.putFoodRefs([oats]);
    await store.setSwitch("grounding.photo", false, ADMIN);
    expect(await photoKcal()).toBe(160);
    expect(await textKcal()).toBe(140);
  });

  it("a switch off is a plain estimate: the items carry neither ref nor food", async () => {
    await store.putFoodRefs([oats]);
    await store.setSwitch("grounding.photo", false, ADMIN);
    const res = await logPhotoMeal(makeDeps({}, llm), await onboard(), photo());
    if (res.kind !== "logged") throw new Error(`expected logged, got ${res.kind}`);
    expect(res.analysis.items[0]).not.toHaveProperty("ref");
    expect(res.analysis.items[0]).not.toHaveProperty("food");
  });

  it("grounding.text off keeps the model's numbers on a typed meal and leaves photo grounded", async () => {
    await store.putFoodRefs([oats]);
    await store.setSwitch("grounding.text", false, ADMIN);
    expect(await textKcal()).toBe(160);
    expect(await photoKcal()).toBe(140);
  });

  it("is read per request: flipping back on grounds the next meal", async () => {
    await store.putFoodRefs([oats]);
    await store.setSwitch("grounding.photo", false, ADMIN);
    expect(await photoKcal()).toBe(160);
    await store.setSwitch("grounding.photo", true, ADMIN);
    expect(await photoKcal()).toBe(140);
  });

  it("a read that throws counts as on and never fails the meal", async () => {
    await store.putFoodRefs([oats]);
    store.switchEnabled = async () => { throw new Error("db down"); };
    expect(await photoKcal()).toBe(140);
  });
});

// The lean photo prompt's switch (#607): default OFF — a never-set key means the full prompt —
// read per request, and a throwing read is off here rather than on, the mirror of grounding's.
describe("the lean photo switch", () => {
  const ADMIN = "00000000-0000-4000-8000-000000000001";
  const LEAN_DOC = JSON.stringify({
    isFood: true, scale: { reference: "plate" },
    items: [{ name: "Rice", name_en: "white rice, cooked", grams: 200, kcal_per_100g: 130 }],
    kcal: 400, protein_g: 30, carbs_g: 60, fat_g: 10,
    satfat_g: 4, fiber_g: 5, sugar_g: 9, sodium_mg: 240,
    confidence: "high", notes: "", question: null,
  });
  /** An analyzer answering the lean shape, which records whether it was asked for it. */
  const leanLlm = (seen: (boolean | undefined)[]): LlmPorts => ({
    ...demoPorts(),
    analyzePhoto: async (input, onDelta) => {
      seen.push(input.lean);
      if (onDelta) for (let i = 0; i < LEAN_DOC.length; i += 20) onDelta(LEAN_DOC.slice(i, i + 20));
      return widen(LeanSchema.parse(JSON.parse(LEAN_DOC)));
    },
  });

  it("is off by default: the analyzer is not asked for the lean shape", async () => {
    const seen: (boolean | undefined)[] = [];
    const res = await logPhotoMeal(makeDeps({}, leanLlm(seen)), await onboard(), photo());
    expect(res.kind).toBe("logged");
    expect(seen).toEqual([false]);
  });

  it("prompt.photo-lean on asks for the lean shape, and flipping back stops asking", async () => {
    const seen: (boolean | undefined)[] = [];
    const d = makeDeps({}, leanLlm(seen));
    const userId = await onboard();
    await store.setSwitch("prompt.photo-lean", true, ADMIN);
    expect((await logPhotoMeal(d, userId, photo())).kind).toBe("logged");
    await store.setSwitch("prompt.photo-lean", false, ADMIN);
    await logPhotoMeal(d, userId, photo());
    expect(seen).toEqual([true, false]);
  });

  it("a lean stream still yields the item events the pending card draws", async () => {
    const seen: (boolean | undefined)[] = [];
    const userId = await onboard();
    await store.setSwitch("prompt.photo-lean", true, ADMIN);
    const events: PhotoEvent[] = [];
    const res = await logPhotoMeal(makeDeps({}, leanLlm(seen)), userId, photo(), (e) => events.push(e));
    expect(res.kind).toBe("logged");
    expect(events.filter((e) => e.kind === "item")).toEqual([
      { kind: "item", index: 0, line: expect.any(String), item: { name: "Rice", name_en: "white rice, cooked", grams: 200, kcal_per_100g: 130, kcal: 260 } },
    ]);
  });

  it("a read that throws keeps the lean prompt OFF and still logs the meal", async () => {
    const seen: (boolean | undefined)[] = [];
    const d = makeDeps({}, leanLlm(seen));
    d.store.switchEnabled = async () => { throw new Error("db down"); };
    expect((await logPhotoMeal(d, await onboard(), photo())).kind).toBe("logged");
    expect(seen).toEqual([false]);
  });

  it("the lean answer's four meal-level micros land on the stored meal (#1363)", async () => {
    const userId = await onboard();
    await store.setSwitch("prompt.photo-lean", true, ADMIN);
    const res = await logPhotoMeal(makeDeps({}, leanLlm([])), userId, photo());
    if (res.kind !== "logged") throw new Error(`expected logged, got ${res.kind}`);
    expect(await store.getMeal(userId, res.mealId)).toMatchObject({
      satfat_g: 4, fiber_g: 5, sugar_g: 9, sodium_mg: 240,
    });
  });

  it("a scanned label stays on the full shape; a label the model finds itself reads the lean one (#1363)", async () => {
    // label:true is a deliberate scan — its printed-figure read moves kcal and keeps the full
    // prompt. An ordinary photo whose answer carries labelRead "read" is the lean turn, and its
    // printed per-serving figures — the four included — land as the label read they are.
    const seen: (boolean | undefined)[] = [];
    const labelDoc = JSON.stringify({
      isFood: true,
      items: [{ name: "Corn flakes", name_en: "corn flakes", grams: 30, kcal_per_100g: 379 }],
      kcal: 114, protein_g: 2, carbs_g: 25, fat_g: 0.4,
      satfat_g: 0.1, fiber_g: 1, sugar_g: 8, sodium_mg: 220,
      confidence: "high", notes: "", question: null, labelRead: "read",
    });
    const llm: LlmPorts = {
      ...demoPorts(),
      analyzePhoto: async (input) => {
        seen.push(input.lean);
        return widen(LeanSchema.parse(JSON.parse(labelDoc)));
      },
    };
    const d = makeDeps({}, llm);
    const userId = await onboard();
    await store.setSwitch("prompt.photo-lean", true, ADMIN);
    expect((await logPhotoMeal(d, userId, { ...photo(), label: true })).kind).toBe("logged");
    const res = await logPhotoMeal(d, userId, photo());
    expect(res.kind).toBe("logged");
    expect(seen).toEqual([false, true]);
    if (res.kind !== "logged") throw new Error("unreachable");
    expect(await store.getMeal(userId, res.mealId)).toMatchObject({
      label: { servings: 1 }, satfat_g: 0.1, fiber_g: 1, sugar_g: 8, sodium_mg: 220,
    });
  });

  it("a declared ldl/kidneys verdict lands on the model's figures and stays absent on its zeros (#1363, #2190)", async () => {
    const userId = await onboard({ restrictions: ["ldl", "kidneys"] });
    await store.setSwitch("prompt.photo-lean", true, ADMIN);
    const llm = (doc: string): LlmPorts => ({
      ...demoPorts(),
      analyzePhoto: async () => widen(LeanSchema.parse(JSON.parse(doc))),
    });
    const res = await logPhotoMeal(makeDeps({}, llm(LEAN_DOC)), userId, photo());
    if (!isMeal(res)) throw new Error(`expected a meal, got ${res.kind}`);
    expect(res.analysis.verdicts).toMatchObject({ ldl: "good", kidneys: "good" });

    // The same lean answer with 0s is "unknown", never "none": nothing judges the plate.
    const zeros = JSON.stringify({ ...JSON.parse(LEAN_DOC), satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0 });
    const res0 = await logPhotoMeal(makeDeps({}, llm(zeros)), userId, photo());
    if (!isMeal(res0)) throw new Error(`expected a meal, got ${res0.kind}`);
    expect(res0.analysis.verdicts.ldl).toBeUndefined();
    expect(res0.analysis.verdicts.kidneys).toBeUndefined();
    expect(res0.analysis.verdicts.weight).toBeDefined();
  });
});

// A send into the update queue that names no meal is a CHAT SEND (#1347): the same router
// `/v1/messages` runs decides what the words mean — a correction of the meal they mean lands on it
// as `updated`, a new food is the new-meal proposal it always was, and nothing ever settles as a
// refusal of a different meal, because the job never picks a meal itself.
describe("a note job that names no meal (#1347)", () => {
  const settle = async (userId: string, clientId: string) => {
    const until = Date.now() + 10_000;
    for (;;) {
      const j = await photoJob(deps, userId, clientId);
      if (!j || j.kind === "settled") return j;
      if (Date.now() > until) throw new Error("job never settled");
      await new Promise((r) => setTimeout(r, 15));
    }
  };
  const logged = async (d: EngineDeps, userId: string) => {
    const res = await logPhotoMeal(d, userId, photo(4));
    if (!isMeal(res) || res.kind !== "logged") throw new Error(`expected logged, got ${res.kind}`);
    return res;
  };

  it("a correction of the day's meal lands on it — bound mid-run, settled updated", async () => {
    const userId = await onboard();
    const res = await logged(deps, userId);
    startJobs(deps);
    const clientId = crypto.randomUUID();
    expect(await queueMealUpdate(deps, userId, { kind: "note", text: "half that", clientId })).toEqual({ kind: "queued", jobId: clientId });
    const j = await settle(userId, clientId);
    expect(j).toMatchObject({ kind: "settled", result: { kind: "updated", mealId: res.mealId } });
    expect(await store.getJob(userId, clientId)).toMatchObject({ mealId: res.mealId });
    // The row it landed on carries the halved numbers the context correction computed.
    expect((await store.getMeal(userId, res.mealId))!.kcal).toBe(Math.round(res.analysis.kcal / 2));
    await drainJobs(deps, 1000);
  });

  it("a new food is the new meal it always was — a proposal, never a refusal of the logged one", async () => {
    const userId = await onboard();
    await logged(deps, userId);
    startJobs(deps);
    const clientId = crypto.randomUUID();
    await queueMealUpdate(deps, userId, { kind: "note", text: "an espresso and a croissant", clientId });
    const j = await settle(userId, clientId);
    expect(j).toMatchObject({ kind: "settled", result: { kind: "proposed" } });
    expect(await store.getJob(userId, clientId)).toMatchObject({ mealId: null });
    await drainJobs(deps, 1000);
  });

  it("a question settles `answered` — the same outcome `/v1/messages` returns", async () => {
    const userId = await onboard();
    await logged(deps, userId);
    startJobs(deps);
    const clientId = crypto.randomUUID();
    await queueMealUpdate(deps, userId, { kind: "note", text: "how much protein have I had today?", clientId });
    const j = await settle(userId, clientId);
    expect(j).toMatchObject({ kind: "settled", result: { kind: "answered" } });
    expect(await store.getJob(userId, clientId)).toMatchObject({ mealId: null });
    await drainJobs(deps, 1000);
  });

  it("a note meal's items reach the durable job while the analysis is still running (#4532)", async () => {
    const userId = await onboard();
    const base = demoPorts();
    let release!: () => void;
    let entered!: () => void;
    const hold = new Promise<void>((r) => { release = r; });
    const entering = new Promise<void>((r) => { entered = r; });
    const item = { name: "Rice", name_en: "rice", grams: 150, kcal: 195, protein_g: 4, carbs_g: 42, fat_g: 0.4, kcal_per_100g: 130 };
    const llm: LlmPorts = {
      ...base,
      routeText: async (input) => {
        input.onDelta?.(`{"items":[${JSON.stringify(item)}`);
        entered();
        await hold;
        return base.routeText(input);
      },
    };
    const d = makeDeps({}, llm);
    startJobs(d);
    const clientId = crypto.randomUUID();
    try {
      await queueMealUpdate(d, userId, { kind: "note", text: "rice with chicken", clientId });
      await entering;
      const until = Date.now() + 1_000;
      let running = await photoJob(d, userId, clientId);
      while (Date.now() < until && (running?.kind !== "running" || running.step < 2 || running.items.length === 0)) {
        await new Promise((r) => setTimeout(r, 10));
        running = await photoJob(d, userId, clientId);
      }
      expect(running).toMatchObject({ kind: "running", step: 2, items: [{ name: "Rice", grams: 150 }] });
    } finally {
      release();
      await drainJobs(d, 1_000);
    }
  });

  it("bound or not, one account's updates share the group — a send's meal is named mid-run", async () => {
    const userId = await onboard();
    const res = await logged(deps, userId);
    const bound = crypto.randomUUID(), unbound = crypto.randomUUID();
    await queueMealUpdate(deps, userId, { kind: "note", mealId: res.mealId, text: "half that", clientId: bound });
    await queueMealUpdate(deps, userId, { kind: "note", text: "half that", clientId: unbound });
    const registry = [{ kind: "meal-update", version: 1, grouped: true }];
    expect((await store.claimJob("w1", registry, 30_000))?.clientId).toBe(bound);
    // The send's target is the router's to name — its group can't be a meal nobody has named,
    // so it waits where a bound update on that same meal would wait (#1347).
    expect(await store.claimJob("w2", registry, 30_000)).toBeNull();
    expect(await store.settleJob(userId, bound, "w1", { kind: "done" })).toBe(true);
    expect((await store.claimJob("w2", registry, 30_000))?.clientId).toBe(unbound);
    await store.releaseJobs("w2");
  });

  it("a bound note is unchanged: a different meal's words still come back `proposed`", async () => {
    const userId = await onboard();
    const res = await logged(deps, userId);
    startJobs(deps);
    const clientId = crypto.randomUUID();
    await queueMealUpdate(deps, userId, { kind: "note", mealId: res.mealId, text: "a coffee", clientId });
    const j = await settle(userId, clientId);
    // Server semantics identical to the unbound send — the refusal a bound job shows is the
    // CLIENT's reading of `proposed` against the meal it named, not a different result.
    expect(j).toMatchObject({ kind: "settled", result: { kind: "proposed" } });
    await drainJobs(deps, 1000);
  });

  it("a topping correction of the bound photo meal lands on that meal", async () => {
    const userId = await onboard();
    const base = demoPorts();
    let sawBoundNote = false;
    const llm: LlmPorts = {
      ...base,
      routeText: async (input) => {
        if (input.text !== "Хлеб со сгущёнкой") return base.routeText(input);
        // The test double models the router's contract: the correction shape is available only on
        // a note bound to the meal. Without that signal it misroutes exactly as the report did.
        if (!input.focusMealNote || !input.focusMeal) {
          const analysis = await base.analyzePhoto({ images: [], profile: input.profile, targets: input.targets, localTime: "12:00", repertoire: [] });
          return { intent: "meal", analysis, dayOffset: 0 };
        }
        sawBoundNote = true;
        const { verdicts: _drop, healthScore: _dropScore, ...meal } = input.focusMeal;
        const items = meal.items.map((item, index) => index === 0
          ? { ...item, name: "Bread with condensed milk", name_en: "bread with condensed milk" }
          : item);
        return { intent: "correction", analysis: { ...meal, items } };
      },
    };
    const d = makeDeps({}, llm);
    const res = await logged(d, userId);
    startJobs(d);
    const clientId = crypto.randomUUID();
    await queueMealUpdate(d, userId, { kind: "note", mealId: res.mealId, text: "Хлеб со сгущёнкой", clientId });
    const j = await settle(userId, clientId);
    expect(j).toMatchObject({ kind: "settled", result: { kind: "updated", mealId: res.mealId } });
    expect(sawBoundNote).toBe(true);
    expect((await store.getMeal(userId, res.mealId))!.items.some((i) => i.name_en === "bread with condensed milk")).toBe(true);
    await drainJobs(d, 1000);
  });
});

// A photo job that ended unknown after it wrote its meal names that meal, so a client resolves it by the job's id and never by guessing from the day's meals.
describe("a settled-unknown photo job names its meal (ieat-app#2674)", () => {
  const unknownJob = async (bindMeal: boolean) => {
    const userId = await onboard();
    const clientId = crypto.randomUUID();
    await queuePhoto(deps, userId, { ...photo(1), clientId });
    const registry = [{ kind: "photo", version: 1, grouped: false }];
    expect((await store.claimJob("w1", registry, 30_000))?.clientId).toBe(clientId);
    const mealId = crypto.randomUUID();
    if (bindMeal) expect(await store.bindJobMeal(userId, clientId, "w1", mealId)).toBe(true);
    expect(await store.settleJob(userId, clientId, "w1", { kind: OUTCOME_UNKNOWN, why: "error" })).toBe(true);
    return { job: await photoJob(deps, userId, clientId), mealId };
  };

  it("carries mealId when the job wrote one", async () => {
    const { job, mealId } = await unknownJob(true);
    expect(job).toMatchObject({ kind: "settled", result: { kind: OUTCOME_UNKNOWN, why: "error", mealId } });
  });

  it("carries none when the job never wrote a meal", async () => {
    const { job } = await unknownJob(false);
    expect(job).toMatchObject({ kind: "settled", result: { kind: OUTCOME_UNKNOWN } });
    expect((job as { result: object }).result).not.toHaveProperty("mealId");
  });
});

// The send's coefficient rides the job's stored request, so a meal landing minutes after the
// send still records what its bytes were encoded at — not whatever the admin sets by then.
describe("the queued send's compression (ieat-app#3421)", () => {
  it("lands on the meal the job writes", async () => {
    const userId = await onboard();
    startJobs(deps);
    const clientId = crypto.randomUUID();
    await queuePhoto(deps, userId, { ...photo(1), clientId, compression: 0.3 });
    const until = Date.now() + 10_000;
    for (;;) {
      const j = await photoJob(deps, userId, clientId);
      if (!j || j.kind === "settled") break;
      if (Date.now() > until) throw new Error("job never settled");
      await new Promise((r) => setTimeout(r, 15));
    }
    const meals = await store.mealsForDate(userId, localDate(deps.config.timezone));
    expect(meals).toHaveLength(1);
    expect(meals[0]!.photo_compression).toBe(0.3);
  });

  it("carries the max edge too, as its own value", async () => {
    const userId = await onboard();
    startJobs(deps);
    const clientId = crypto.randomUUID();
    await queuePhoto(deps, userId, { ...photo(1), clientId, compression: 0.3, maxEdge: 1280 });
    const until = Date.now() + 10_000;
    for (;;) {
      const j = await photoJob(deps, userId, clientId);
      if (!j || j.kind === "settled") break;
      if (Date.now() > until) throw new Error("job never settled");
      await new Promise((r) => setTimeout(r, 15));
    }
    const meals = await store.mealsForDate(userId, localDate(deps.config.timezone));
    expect(meals[0]).toMatchObject({ photo_compression: 0.3, photo_max_edge: 1280 });
  });
});

// A remove can reach the server before the job exists (the upload is still streaming): it is remembered, and the enqueue that follows logs nothing (ieat-app#2684).
describe("a remove that arrives before its job (ieat-app#2684)", () => {
  it("tombstones the id: the later enqueue never logs a meal", async () => {
    const userId = await onboard();
    startJobs(deps);
    const clientId = crypto.randomUUID();
    expect(await removePhotoJob(deps, userId, clientId)).toEqual({ kind: "removed", jobId: clientId });
    await queuePhoto(deps, userId, { ...photo(1), clientId });
    await drainJobs(deps, 1000);
    expect(await photoJob(deps, userId, clientId)).toEqual({ kind: "removed", jobId: clientId });
    expect(await store.getJob(userId, clientId)).toBeNull();
    expect(await store.mealsForDate(userId, localDate(deps.config.timezone))).toEqual([]);
  });

  it("is per account: another user's remove of the id tombstones nothing of mine", async () => {
    const mine = await onboard(), theirs = await onboard();
    startJobs(deps);
    const clientId = crypto.randomUUID();
    await removePhotoJob(deps, theirs, clientId);
    await queuePhoto(deps, mine, { ...photo(1), clientId });
    expect((await store.getJob(mine, clientId))).not.toBeNull();
    await drainJobs(deps, 5000);
  });
});

describe("a split proposal from a correction note", () => {
  const settle = async (userId: string, clientId: string) => {
    const until = Date.now() + 10_000;
    for (;;) {
      const j = await photoJob(deps, userId, clientId);
      if (j?.kind === "settled") return j;
      if (Date.now() > until) throw new Error("job never settled");
      await new Promise((r) => setTimeout(r, 15));
    }
  };

  it("logs without the bound meal's photos", async () => {
    const userId = await onboard();
    const first = await logPhotoMeal(deps, userId, photo(4));
    if (first.kind !== "logged") throw new Error("expected logged");
    startJobs(deps);
    const clientId = crypto.randomUUID();
    await queueMealUpdate(deps, userId, { kind: "note", mealId: first.mealId, text: "Хлеб со сгущёнкой", clientId });
    const j = await settle(userId, clientId);
    if (!j || j.kind !== "settled" || j.result.kind !== "proposed") throw new Error(`expected proposed, got ${JSON.stringify(j)}`);
    const confirmed = await confirmPendingMeal(deps, userId, j.result.pendingId);
    if (confirmed.kind !== "logged") throw new Error(`expected logged, got ${confirmed.kind}`);
    // A correction edits its meal in place. A proposal is a separate meal, and the plate's
    // photograph stays with the meal it was taken of.
    expect((await store.getMeal(userId, confirmed.mealId))?.photos ?? 0).toBe(0);
    expect(await store.getPhotos(userId, confirmed.mealId)).toEqual([]);
    expect((await store.getMeal(userId, first.mealId))?.photos).toBe(1);
    await drainJobs(deps, 1000);
  });

  it("does not give a plain chat meal the automatically focused meal's photos", async () => {
    const userId = await onboard();
    const first = await logPhotoMeal(deps, userId, photo(4));
    if (first.kind !== "logged") throw new Error("expected logged");
    const split = await handleText(deps, userId, { text: "a coffee", focusMealId: first.mealId });
    if (split.kind !== "proposed") throw new Error(`expected proposed, got ${split.kind}`);
    const confirmed = await confirmPendingMeal(deps, userId, split.pendingId);
    if (confirmed.kind !== "logged") throw new Error(`expected logged, got ${confirmed.kind}`);
    expect((await store.getMeal(userId, confirmed.mealId))?.photos ?? 0).toBe(0);
    expect(await store.getPhotos(userId, confirmed.mealId)).toEqual([]);
  });
});

/** A real, decodable JPEG: the model-copy step needs pixels, which the magic-byte fakes lack. */
const picture = async (width: number, height: number) => new Bun.Image(await Bun.file(new URL("../../shared/assets/img/salmon.webp", import.meta.url)).bytes())
  .resize(width, height, { fit: "fill" }).jpeg({ quality: 90 }).bytes();
const edges = async (b: Uint8Array) => { const m = await new Bun.Image(b).metadata(); return [m.width, m.height]; };

describe("the model gets a compressed copy, the store keeps the original (#4309)", () => {
  it("resizes only what the analyzer reads and records the size it was given", async () => {
    const seen: Uint8Array[] = [];
    const real = demoPorts();
    deps = makeDeps({}, { ...real, analyzePhoto: (i, d) => { seen.push(...i.images); return real.analyzePhoto(i, d); } });
    const userId = await onboard();
    const original = await picture(1500, 2000);
    const res = await logPhotoMeal(deps, userId, { images: [async () => original] });
    if (res.kind !== "logged") throw new Error(res.kind);
    expect(await edges(seen[0]!)).toEqual([576, 768]);
    const [stored] = await store.getPhotos(userId, res.mealId);
    expect(stored!.bytes).toEqual(original);
    const meal = (await store.getMeal(userId, res.mealId))!;
    expect([meal.photo_max_edge, meal.photo_compression]).toEqual([768, 0.8]);
  });

  it("sends a photo already inside the edge untouched, with the client's own record", async () => {
    const seen: Uint8Array[] = [];
    const real = demoPorts();
    deps = makeDeps({}, { ...real, analyzePhoto: (i, d) => { seen.push(...i.images); return real.analyzePhoto(i, d); } });
    const userId = await onboard();
    const small = await picture(576, 768);
    const res = await logPhotoMeal(deps, userId, { images: [async () => small], compression: 0.7, maxEdge: 768 });
    if (res.kind !== "logged") throw new Error(res.kind);
    expect(seen[0]).toEqual(small);
    const meal = (await store.getMeal(userId, res.mealId))!;
    expect([meal.photo_max_edge, meal.photo_compression]).toEqual([768, 0.7]);
  });
});

describe("a correction re-reads stored originals as copies too (#4309)", () => {
  it("shrinks the focus meal's photos before the router can send them", async () => {
    let focus: Uint8Array[] = [];
    const real = demoPorts();
    deps = makeDeps({}, { ...real, routeText: async (i) => { focus = (await i.loadFocusImages?.()) ?? []; return real.routeText(i); } });
    const userId = await onboard();
    const res = await logPhotoMeal(deps, userId, { images: [async () => picture(1500, 2000)] });
    if (res.kind !== "logged") throw new Error(res.kind);
    await handleText(deps, userId, { text: "that was in oil", focusMealId: res.mealId });
    expect(await edges(focus[0]!)).toEqual([576, 768]);
  });
});

describe("the model copy's bounds (#4309 review)", () => {
  /** A PNG header claiming 16000x16000, with no pixels behind it: refused from the header alone. */
  const bomb = () => {
    const b = new Uint8Array(33);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
    const v = new DataView(b.buffer);
    v.setUint32(16, 16000); v.setUint32(20, 16000); b.set([8, 6], 24);
    return b;
  };

  it("refuses an image over the pixel ceiling before decoding or charging", async () => {
    let calls = 0;
    const real = demoPorts();
    deps = makeDeps({}, { ...real, analyzePhoto: (i, d) => { calls++; return real.analyzePhoto(i, d); } });
    const userId = await onboard();
    const charged = spyOn(store, "recordAnalysis");
    const res = await logPhotoMeal(deps, userId, { images: [async () => bomb()] });
    expect([res.kind, calls, charged.mock.calls.length]).toEqual(["unsupported-image", 0, 0]);
  });

  it("decodes a resolved meal's photos only when asked, and hands over the copy", async () => {
    let got: Uint8Array[] = [];
    const real = demoPorts();
    deps = makeDeps({}, { ...real, routeText: async (i) => { got = (await (await i.resolveMeal?.(0))?.loadImages()) ?? got; return real.routeText(i); } });
    const userId = await onboard();
    await logPhotoMeal(deps, userId, { images: [async () => picture(1500, 2000)] });
    await handleText(deps, userId, { text: "that was in oil" });
    expect(await edges(got[0]!)).toEqual([576, 768]);
  });

  it("refuses an over-ceiling attached photo and never forwards a stored one to the model", async () => {
    const userId = await onboard();
    const res = await logPhotoMeal(deps, userId, photo());
    if (res.kind !== "logged") throw new Error(res.kind);
    expect((await attachPhotos(deps, userId, res.mealId, [bomb()])).kind).toBe("unsupported-image");
    expect((await modelCopy(deps, [bomb()])).images).toEqual([]);
  });

  it("re-reads a meal around a stored photo that is over the ceiling", async () => {
    const userId = await onboard();
    const res = await logPhotoMeal(deps, userId, { images: [async () => picture(600, 800)] });
    if (res.kind !== "logged") throw new Error(res.kind);
    // As a `/start` upload from before the ceiling existed would sit.
    await store.appendPhotos(userId, res.mealId, [{ mime: "image/png", bytes: bomb() }]);
    expect((await reanalyzeMeal(deps, userId, res.mealId)).kind).toBe("updated");
  });

  it("turns an EXIF-rotated JPEG upright in the model's copy", async () => {
    const jpg = await picture(2000, 1000);
    const exif = [0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
    const rotated = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, exif.length + 2, ...exif, ...jpg.slice(2)]);
    expect(await edges((await modelCopy(deps, [rotated])).images[0]!)).toEqual([384, 768]);
  });
});
