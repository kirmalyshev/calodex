// One suite, run against BOTH store implementations.
//
// The memory store is what the engine tests run against, and Postgres is what production runs. A
// divergence between them is a bug that every test passes and every user hits — which already
// happened once: the two disagreed about whether a merge repoints or drops the anonymous device
// identity, and the Postgres side would have let a signed-out user walk back into their account.
//
// So the assertions live here once and both implementations answer them.
//
// Postgres is SKIPPED, loudly, when `TEST_DATABASE_URL` is unset — a silently skipped test is a
// test that reads as passing. `./dev test` is what sets it:
//   ./dev test                                  these suites, against real Postgres
//   ./dev test ./src/backend/store.contract.test.ts    this file alone
//
// THAT VARIABLE IS DERIVED, NEVER TYPED. `src/scripts/dev-env.ts` computes this worktree's test
// database from its dev one — `eait__test` in a single checkout, `eait_<branch>__test` in a linked
// worktree — and `./dev test` passes it in. (The double underscore is load-bearing: a branch name
// cannot produce one, so no branch's DEV database can ever be another branch's TEST database.)
// Setting it by hand is
// how this suite used to be run, and it was wrong in a way nothing reported: the documented value
// was one fixed `eait_test`, so every worktree following the instructions ran a MIGRATING, WRITING
// suite against one database. Three branches in flight meant three test runs in each other's rows.
//
// AND THAT URL NAMES `eait_app`, NOT `eait`. The container's POSTGRES_USER is a superuser and a
// superuser reads every row whatever a policy says, so the row-level-security suite at the bottom
// asserts the connecting role bypasses nothing before it asserts anything else — an RLS test that
// passes as a superuser passed because nothing was ever asked.
//
// A DATABASE OF ITS OWN, and NOT this worktree's dev one. Two assertions here are about a database
// with NO admin in it (`hasAdmin`), and `./dev seed` writes one — so pointing this at the database
// you develop against fails those two and nothing else, which reads like a broken store rather
// than like seeded data.

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { SQL } from "bun";
import { DEFAULT_EXAMPLE_TABLE, DEFAULT_NOTIFICATION_COPY, DEFAULT_ONBOARDING_CONTENT, LANGS, ONBOARDING_PLACES, ONBOARDING_CONTENT, emptyHealthDay, referralBonusEnd, type ActivityLevel, type FoodRef, type FunnelFilters, type MealRecord, type OffProduct } from "@eait/shared";
import { PROMPT_DEFAULTS, PROMPT_KEYS } from "./llm/prompt.ts";
import { hashToken } from "./auth/tokens.ts";
import { memoryStore, SEED_CLOCKLESS_FREE_DAYS } from "./store.memory.ts";
import { configDefaults } from "./config.ts";
import { demoPorts } from "./llm/demo.ts";
import { logMail } from "./mail/log.ts";
import { fakePush } from "./push/fake.ts";
import { promoStats as promoStatsEngine, type EngineDeps } from "./engine/index.ts";
import { RLS_TABLES, SCOPE, postgresStore } from "./store.pg.ts";
import { SWITCH_KEYS, type CampaignRow, type LlmCall, type RecognitionWrite, type RevenueCatEventRow, type Store, type StoreOptions } from "./store.ts";

const PG_URL = process.env.TEST_DATABASE_URL;

/**
 * Connections per pool, in tests only.
 *
 * This file opens several stores — one per suite, plus the two that inspect the table directly —
 * and each holds its own pool for as long as its suite runs. At the shipped size that is more than
 * Postgres allows at once, and the failure is not a slow test: it is FATAL "sorry, too many clients
 * already" on a connection mid-query, reported against whichever assertion happened to be running.
 */
const TEST_POOL = 2;

const meal = (userId: string, over: Partial<MealRecord> = {}): MealRecord => ({
  id: crypto.randomUUID(), user_id: userId, ts: new Date().toISOString(), date: "2026-08-01",
  isFood: true, items: [{ name: "Rice", grams: 200, name_en: "rice" }], kcal: 260, protein_g: 5,
  carbs_g: 56, fat_g: 1, satfat_g: 0.2, fiber_g: 1, sugar_g: 0.1, sodium_mg: 5,
  verdicts: { weight: "good" }, confidence: "high", notes: "", corrected: false, model: "test",
  ...over,
  healthScore: over.healthScore ?? null,
});

const device = () => crypto.randomUUID() + crypto.randomUUID();

/**
 * A raw connection for the handful of tests that look at the TABLE rather than through the store.
 *
 * ONE connection, and it declares `app.unscoped` for the whole session. Under the deny-by-default
 * policies a direct `select` declares nobody and is answered with nothing — which is the point of
 * them, since an operator holding psql is exactly the reader they refuse. These tests are asserting
 * what a DUMP would contain, so they ask the question a dump asks.
 */
const rawSql = async (): Promise<SQL> => {
  // ONE connection, always. A session-level setting lands on the connection that ran it, so on a
  // pool of two the next statement gets an even chance of a connection that never heard it — which
  // shows up as a write that silently affected no rows.
  const sql = new SQL(PG_URL!, { max: 1 });
  // Session-level, not `local`: this pool belongs to one test and is ended with it, so there is no
  // later caller for it to leak to — the thing `set_config(…, true)` exists to prevent everywhere
  // else in this codebase.
  await sql`select set_config('app.unscoped', 'on', false)`;
  return sql;
};

/**
 * Postgres persists between runs, so every fixture that is not scoped to a fresh user must be
 * unique per run. Identity subjects collide on a UNIQUE constraint; the GLOBAL analysis count is
 * cross-user by definition and cannot assume an empty table. Both bit on the first real-Postgres
 * run — with the memory store they had passed for free.
 */
const RUN = crypto.randomUUID().slice(0, 8);
const subject = (name: string) => `${name}-${RUN}`;
/** A date this run owns exclusively, for the cross-user counting test. */
const RUN_DATE = `2026-${String((Number(RUN.charCodeAt(0)) % 12) + 1).padStart(2, "0")}-${String((Number(RUN.charCodeAt(1)) % 28) + 1).padStart(2, "0")}`;
const RUN_TIMING_DATE = `19${String(10 + (Number.parseInt(RUN.slice(2, 4), 16) % 80)).padStart(2, "0")}-${String((Number.parseInt(RUN.slice(4, 5), 16) % 12) + 1).padStart(2, "0")}-${String((Number.parseInt(RUN.slice(5, 6), 16) % 28) + 1).padStart(2, "0")}`;

/** Every implementation must satisfy this. */
function contract(name: string, make: () => Promise<Store>) {
  describe(`store contract — ${name}`, () => {
    // ONE store for the whole suite, not one per test. A Postgres store owns a connection pool, and
    // opening one per test exhausts `max_connections` — which fails as "too many clients already"
    // and looks exactly like a product bug until you count the pools.
    //
    // Isolation comes from every test minting its own users and device ids instead.
    let store: Store | null = null;
    const open = async () => (store ??= await make());

    describe("promo codes (S4, kirmalyshev-org/calodex_app#3695)", () => {
      const code = () => `T${crypto.randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase()}`;
      const spec = { days: null, discountCode: null, percent: null, checkoutUrl: null, expiresAt: null, maxRedemptions: null };
      const account = async (s: Store) => (await s.upsertDeviceUser(device(), "en")).userId;

      it("round-trips a code, answers null for an unknown one, and keeps the redemption count on a replace", async () => {
        const s = await open();
        const c = code();
        expect(await s.promoCode(c)).toBeNull();
        await s.putPromoCode({ ...spec, code: c, kind: "free", days: 30, maxRedemptions: 5, expiresAt: "2099-01-01T00:00:00.000Z" });
        expect(await s.promoCode(c)).toEqual({ ...spec, code: c, kind: "free", days: 30, maxRedemptions: 5, expiresAt: "2099-01-01T00:00:00.000Z", redeemed: 0 });
        expect(await s.redeemPromoCampaign(await account(s), c, Date.now())).toBe("ok");
        await s.putPromoCode({ ...spec, code: c, kind: "free", days: 14 });
        expect(await s.promoCode(c)).toMatchObject({ days: 14, maxRedemptions: null, redeemed: 1 });
        const d = code();
        await s.putPromoCode({ ...spec, code: d, kind: "discount", discountCode: "RC_X", percent: 25 });
        expect(await s.promoCode(d)).toMatchObject({ kind: "discount", discountCode: "RC_X", percent: 25, days: null });
      });

      it("issues one sponsor code per kind, upgrades, and redeems it once (calodex_app#4521)", async () => {
        const s = await open();
        const id = code();
        const row = (days: number) => ({ sponsorId: id, login: "octo", days, code: code() });
        const two = (await s.issueSponsorCode(row(60)))!;
        expect((await s.issueSponsorCode(row(60)))!.code).toBe(two.code);
        const year = (await s.issueSponsorCode(row(365)))!;
        expect(await s.issueSponsorCode(row(60))).toBeNull();
        const u = await account(s);
        expect(await s.redeemSponsorCode(u, two.code, Date.now())).toBe("unknown");
        await s.sponsorCodeSent(year.code, "a@example.com");
        expect(await s.redeemSponsorCode(u, year.code, Date.now())).toBe("ok");
        expect(await s.redeemSponsorCode(await account(s), year.code, Date.now())).toBe("already");
        expect(Date.parse((await s.bonusUntil(u))!)).toBeGreaterThan(Date.now() + 364 * 86_400_000);
        expect((await s.sponsorCodes()).find((r) => r.code === year.code)).toMatchObject({ sentTo: "a@example.com", days: 365 });
      });

      it("a sponsor code answers 'gone' on a merged-away or deleted account — and stays unspent (calodex#1412)", async () => {
        // The account probe answers before the code is even looked at: a dead account is 'gone',
        // never 'already' — nothing was redeemed and the code is left for the survivor.
        const s = await open();
        const [a, b] = [await account(s), await account(s)];
        const row = await s.issueSponsorCode({ sponsorId: code(), login: "octo", days: 7, code: code() });
        const dead = await account(s);
        await s.deleteUser(dead);
        expect(await s.redeemSponsorCode(dead, row!.code, Date.now())).toBe("gone");
        expect(await s.redeemSponsorCode(dead, code(), Date.now())).toBe("gone"); // before the code lookup
        expect(typeof (await s.mergeUsers(a, b))).toBe("number");
        expect(await s.redeemSponsorCode(a, row!.code, Date.now())).toBe("gone");
        expect((await s.sponsorCodes()).find((r) => r.code === row!.code)!.redeemedAt).toBeNull();
        expect(await s.redeemSponsorCode(b, row!.code, Date.now())).toBe("ok"); // the survivor takes it
        expect(await s.bonusUntil(b)).not.toBeNull();
      });

      it("creates without overwriting, lists every code with its redemption count, and disables in place", async () => {
        const s = await open();
        const [a, b] = [code(), code()];
        expect(await s.createPromoCode({ ...spec, code: a, kind: "free", days: 30, maxRedemptions: 2 })).toBe(true);
        expect(await s.createPromoCode({ ...spec, code: a, kind: "trial", days: 90, checkoutUrl: "https://pay.rev.cat/x/{userId}" })).toBe(false);
        expect(await s.promoCode(a)).toMatchObject({ kind: "free", days: 30, checkoutUrl: null });
        expect(await s.createPromoCode({ ...spec, code: b, kind: "discount", discountCode: "RC_X", percent: 25 })).toBe(true);
        const u = await account(s);
        expect(await s.redeemPromoCampaign(u, a, Date.now())).toBe("ok");

        const rows = await s.promoCodes();
        expect(Object.fromEntries(rows.filter((r) => [a, b].includes(r.code)).map((r) => [r.code, r.redeemed]))).toEqual({ [a]: 1, [b]: 0 });

        const before = Date.now();
        const disabled = await s.disablePromoCode(a, before);
        expect(disabled).toMatchObject({ code: a, redeemed: 1 });
        expect(Date.parse(disabled!.expiresAt!)).toBeLessThanOrEqual(before);
        expect(await s.redeemPromoCampaign(await account(s), a, Date.now())).toBe("expired");
        expect(await s.disablePromoCode("NOPE", before)).toBeNull();
      });

      it("round-trips a trial code and redeems it with no bonus, once per account and under the cap", async () => {
        const s = await open();
        const c = code();
        const checkoutUrl = "https://pay.rev.cat/trial/{userId}";
        await s.putPromoCode({ ...spec, code: c, kind: "trial", days: 90, checkoutUrl, maxRedemptions: 1 });
        expect(await s.promoCode(c)).toMatchObject({ kind: "trial", days: 90, checkoutUrl, redeemed: 0 });
        const first = await account(s);
        const second = await account(s);
        const at = Date.now();
        expect(await s.hasPromoRedemption(first, c)).toBe(false);
        expect(await s.redeemPromoCampaign(first, c, at)).toBe("ok");
        expect(await s.hasPromoRedemption(first, c)).toBe(true);
        expect(await s.hasPromoRedemption(second, c)).toBe(false);
        expect(await s.hasPromoRedemption(first, "NOPE")).toBe(false);
        expect(await s.bonusUntil(first)).toBeNull();
        expect((await s.promoCode(c))!.redeemed).toBe(1);
        expect(await s.redeemPromoCampaign(first, c, at)).toBe("already");
        expect(await s.redeemPromoCampaign(second, c, at)).toBe("exhausted");
        expect(await s.bonusUntil(second)).toBeNull();
      });

      it("a free redemption moves bonus_until by its days, once per account across codes", async () => {
        const s = await open();
        const [a, b] = [code(), code()];
        await s.putPromoCode({ ...spec, code: a, kind: "free", days: 10 });
        await s.putPromoCode({ ...spec, code: b, kind: "free", days: 10 });
        const u = await account(s);
        const at = Date.now();
        expect(await s.redeemPromoCampaign(u, a, at)).toBe("ok");
        const until = Date.parse((await s.bonusUntil(u))!);
        expect(Math.abs(until - (at + 10 * 86_400_000))).toBeLessThan(1000);
        expect(await s.redeemPromoCampaign(u, b, at)).toBe("already");
        expect(await s.redeemPromoCampaign(u, a, at)).toBe("already");
        expect(Date.parse((await s.bonusUntil(u))!)).toBe(until);
      });

      it("stacks onto a week already running, and refuses an ended code and a spent one, writing nothing", async () => {
        const s = await open();
        const [open_, old, capped] = [code(), code(), code()];
        await s.putPromoCode({ ...spec, code: open_, kind: "free", days: 10 });
        await s.putPromoCode({ ...spec, code: old, kind: "free", days: 10, expiresAt: "2020-01-01T00:00:00.000Z" });
        await s.putPromoCode({ ...spec, code: capped, kind: "free", days: 10, maxRedemptions: 1 });
        const referrer = await account(s);
        const friend = await account(s);
        expect(await s.redeemReferral(friend, (await s.referralOf(referrer))!.code, 7)).toBe("ok");
        const week = Date.parse((await s.bonusUntil(friend))!);
        expect(await s.redeemPromoCampaign(friend, open_, Date.now())).toBe("ok");
        expect(Math.abs(Date.parse((await s.bonusUntil(friend))!) - (week + 10 * 86_400_000))).toBeLessThan(1000);

        const u = await account(s);
        expect(await s.redeemPromoCampaign(u, old, Date.now())).toBe("expired");
        expect(await s.bonusUntil(u)).toBeNull();
        expect(await s.redeemPromoCampaign(await account(s), capped, Date.now())).toBe("ok");
        expect(await s.redeemPromoCampaign(u, capped, Date.now())).toBe("exhausted");
        expect(await s.bonusUntil(u)).toBeNull();
        // The refusal left the account free to redeem another code.
        expect(await s.redeemPromoCampaign(u, open_, Date.now())).toBe("ok");
      });

      it("a merge carries the redemption to the survivor, so a second code is still refused", async () => {
        const s = await open();
        const [a, b] = [code(), code()];
        await s.putPromoCode({ ...spec, code: a, kind: "free", days: 10, maxRedemptions: 1 });
        await s.putPromoCode({ ...spec, code: b, kind: "free", days: 10 });
        const [anon, real] = [await account(s), await account(s)];
        expect(await s.redeemPromoCampaign(anon, a, Date.now())).toBe("ok");
        expect(typeof (await s.mergeUsers(anon, real))).toBe("number");
        expect((await s.promoCode(a))!.redeemed).toBe(1);
        expect(await s.redeemPromoCampaign(real, b, Date.now())).toBe("already");
      });

      it("two accounts racing for the last slot apply exactly one", async () => {
        const s = await open();
        const c = code();
        await s.putPromoCode({ ...spec, code: c, kind: "free", days: 10, maxRedemptions: 1 });
        const [x, y] = [await account(s), await account(s)];
        const out = await Promise.all([s.redeemPromoCampaign(x, c, Date.now()), s.redeemPromoCampaign(y, c, Date.now())]);
        expect(out.slice().sort()).toEqual(["exhausted", "ok"]);
        expect((await s.promoCode(c))!.redeemed).toBe(1);
      });

      it("answers 'gone' for an account that is not there — merged away or deleted (#1342)", async () => {
        const s = await open();
        const c = code();
        await s.putPromoCode({ ...spec, code: c, kind: "free", days: 10 });
        const [anon, real, dead] = [await account(s), await account(s), await account(s)];
        expect(typeof (await s.mergeUsers(anon, real))).toBe("number");
        expect(await s.redeemPromoCampaign(anon, c, Date.now())).toBe("gone");
        await s.deleteUser(dead);
        expect(await s.redeemPromoCampaign(dead, c, Date.now())).toBe("gone");
        expect((await s.promoCode(c))!.redeemed).toBe(0); // nothing was redeemed on either try
      });

      it("a code redeemed before the merge counts once on the survivor: the retry is 'already'", async () => {
        const s = await open();
        const c = code();
        await s.putPromoCode({ ...spec, code: c, kind: "free", days: 10 });
        const [anon, real] = [await account(s), await account(s)];
        const at = Date.now();
        expect(await s.redeemPromoCampaign(anon, c, at)).toBe("ok");
        const until = Date.parse((await s.bonusUntil(anon))!);
        expect(Math.abs(until - (at + 10 * 86_400_000))).toBeLessThan(1000);
        expect(typeof (await s.mergeUsers(anon, real))).toBe("number");
        // The engine's retry on the survivor meets the moved row — one grant, not two (#1342).
        expect(await s.redeemPromoCampaign(real, c, Date.now())).toBe("already");
        expect((await s.promoCode(c))!.redeemed).toBe(1);
        expect(Date.parse((await s.bonusUntil(real))!)).toBe(until);
      });
    });

    describe("the closed-day evaluation stamp (calodex_app#4591)", () => {
      it("answers null before the first stamp, then the day it was stamped with", async () => {
        const s = await open();
        const userId = (await s.upsertDeviceUser(device(), "en")).userId;
        expect(await s.closedDayEvaluatedOn(userId)).toBeNull();
        await s.stampClosedDayEvaluated(userId, "2026-12-18");
        expect(await s.closedDayEvaluatedOn(userId)).toBe("2026-12-18");
        await s.stampClosedDayEvaluated(userId, "2026-12-19");
        expect(await s.closedDayEvaluatedOn(userId)).toBe("2026-12-19");
      });
    });

    describe("account lifecycle (ieat-app#2696)", () => {
      const anonAndReal = async (s: Store) => ({
        anon: (await s.upsertDeviceUser(device(), "en")).userId,
        real: (await s.upsertDeviceUser(device(), "en")).userId,
      });

      it("answers 'gone' when the anonymous account was already merged away", async () => {
        const s = await open();
        const { anon, real } = await anonAndReal(s);
        expect(typeof (await s.mergeUsers(anon, real))).toBe("number");
        expect(await s.mergeUsers(anon, real)).toBe("gone");
      });

      it("answers 'into-gone' when the target was deleted since the caller resolved it (#1343)", async () => {
        const s = await open();
        const { anon, real } = await anonAndReal(s);
        await s.deleteUser(real);
        // An empty anonymous account was the case a sign-in actually hit: "gone" there read as
        // "the source was already merged" and the session was told its data moved into a dead id.
        expect(await s.mergeUsers(anon, real)).toBe("into-gone");
        expect(await s.getProfile(anon)).not.toBeNull();
      });

      it("answers 'into-gone' with meals on the source — no foreign-key error, nothing moved", async () => {
        const s = await open();
        const { anon, real } = await anonAndReal(s);
        await s.insertMeal(meal(anon));
        await s.deleteUser(real);
        // Before #1343 the repoint reached `update meals set user_id = <dead id>` and the
        // foreign key turned the answer into a 500 with the whole merge rolled back.
        expect(await s.mergeUsers(anon, real)).toBe("into-gone");
        expect((await s.mealsSince(anon, "2026-01-01", "2026-12-31", 100)).length).toBe(1);
      });

      it("checks the source first: both accounts gone still answers 'gone'", async () => {
        const s = await open();
        const { anon, real } = await anonAndReal(s);
        await s.deleteUser(anon);
        await s.deleteUser(real);
        // Both stores answer in the same order — gone, into-gone, not-anonymous (#1343).
        expect(await s.mergeUsers(anon, real)).toBe("gone");
      });

      it("answers 'into-gone' before 'not-anonymous' — a real source against a dead target", async () => {
        const s = await open();
        const { anon, real } = await anonAndReal(s);
        await s.addIdentity(anon, "apple", `linked-${crypto.randomUUID()}`);
        await s.deleteUser(real);
        expect(await s.mergeUsers(anon, real)).toBe("into-gone");
      });

      it("merges once when two merges of one account run at the same time", async () => {
        const s = await open();
        const { anon, real } = await anonAndReal(s);
        await s.insertMeal(meal(anon));
        const results = await Promise.all([s.mergeUsers(anon, real), s.mergeUsers(anon, real)]);
        expect(results.map(String).sort()).toEqual(["1", "gone"]);
        expect((await s.mealsSince(real, "2026-01-01", "2026-12-31", 100)).length).toBe(1);
      });

      it("refuses to merge an account that gained a real identity, and keeps that identity", async () => {
        const s = await open();
        const { anon, real } = await anonAndReal(s);
        const subject = `linked-${crypto.randomUUID()}`;
        await s.addIdentity(anon, "apple", subject);
        expect(await s.mergeUsers(anon, real)).toBe("not-anonymous");
        expect(await s.userIdForIdentity("apple", subject)).toBe(anon);
        expect(await s.getProfile(anon)).not.toBeNull();
      });

      it("applies the profile overlay with the merge, and not when the merge is refused", async () => {
        const s = await open();
        const { anon, real } = await anonAndReal(s);
        await s.mergeUsers(anon, real, {
          goal: "gain", weight_kg: 71, restrictions: ["ldl"], struggles: ["habits"], filled_fields: ["sex"],
        });
        const p = (await s.getProfile(real))!;
        expect([p.goal, p.weight_kg]).toEqual(["gain", 71]);
        expect([p.restrictions, p.struggles, p.filled_fields]).toEqual([["ldl"], ["habits"], ["sex"]]);

        const { anon: a2, real: r2 } = await anonAndReal(s);
        await s.addIdentity(a2, "google", `linked-${crypto.randomUUID()}`);
        await s.mergeUsers(a2, r2, { goal: "gain", weight_kg: 71 });
        expect((await s.getProfile(r2))!.goal).not.toBe("gain");
      });

      it("keeps the settled turn outcome when both accounts claimed one client id", async () => {
        const s = await open();
        const { anon, real } = await anonAndReal(s);
        await s.claimTurn(real, "c1");
        await s.claimTurn(anon, "c1");
        await s.settleTurn(anon, "c1", { kind: "logged" });
        await s.mergeUsers(anon, real);
        expect((await s.getTurn(real, "c1"))?.outcome).toEqual({ kind: "logged" });

        const { anon: a2, real: r2 } = await anonAndReal(s);
        await s.claimTurn(r2, "c2");
        await s.settleTurn(r2, "c2", { kind: "survivor" });
        await s.claimTurn(a2, "c2");
        await s.settleTurn(a2, "c2", { kind: "anon" });
        await s.mergeUsers(a2, r2);
        expect((await s.getTurn(r2, "c2"))?.outcome).toEqual({ kind: "survivor" });
      });

      it("restores a spent email code once, and gives back exactly the attempt the spend cost", async () => {
        const s = await open();
        const email = `restore-${crypto.randomUUID()}@example.com`;
        const limits = { perHour: 100, perDay: 100, resendSec: 0 };
        await s.putEmailCode(email, "hash-a", Date.now() + 600_000, limits);
        expect(await s.spendEmailCode(email, "hash-a", 5)).toBe("ok");
        expect(await s.spendEmailCode(email, "hash-a", 5)).toBe("dead");
        await s.restoreEmailCode(email, "hash-a");
        expect(await s.spendEmailCode(email, "hash-a", 5)).toBe("ok");

        // Four wrong guesses, the right code, a restore: four attempts used, so ONE more wrong guess
        // burns it. Both stores count the correct spend, or this differs between them.
        const counted = `counted-${crypto.randomUUID()}@example.com`;
        await s.putEmailCode(counted, "hash-c", Date.now() + 600_000, limits);
        for (let i = 0; i < 4; i++) expect(await s.spendEmailCode(counted, "wrong", 5)).toBe("wrong");
        expect(await s.spendEmailCode(counted, "hash-c", 5)).toBe("ok");
        await s.restoreEmailCode(counted, "hash-c");
        expect(await s.spendEmailCode(counted, "wrong", 5)).toBe("wrong");
        expect(await s.spendEmailCode(counted, "hash-c", 5)).toBe("dead");
      });

      // calodex_app#3917: a send whose mail never left is taken back whole — no window, no count,
      // and the code it superseded is live again.
      it("unsends an email code: the resend window and the count go, the superseded code comes back", async () => {
        const s = await open();
        const email = `unsend-${crypto.randomUUID()}@example.com`;
        const limits = { perHour: 2, perDay: 100, resendSec: 0 };
        expect(await s.putEmailCode(email, "hash-1", Date.now() + 600_000, limits)).toBeNull();
        expect(await s.putEmailCode(email, "hash-2", Date.now() + 600_000, limits)).toBeNull();
        await s.unsendEmailCode(email, "hash-2");
        // Two sends were admitted against a cap of two; the third is, because the second is gone.
        expect(await s.putEmailCode(email, "hash-3", Date.now() + 600_000, limits)).toBeNull();
        await s.unsendEmailCode(email, "hash-3");
        expect(await s.spendEmailCode(email, "hash-1", 5)).toBe("ok");

        const windowed = `window-${crypto.randomUUID()}@example.com`;
        const slow = { perHour: 100, perDay: 100, resendSec: 60 };
        expect(await s.putEmailCode(windowed, "hash-w", Date.now() + 600_000, slow)).toBeNull();
        await s.unsendEmailCode(windowed, "hash-w");
        expect(await s.putEmailCode(windowed, "hash-x", Date.now() + 600_000, slow)).toBeNull();
        // A spent code is not live, so an unsend cannot take it.
        expect(await s.spendEmailCode(windowed, "hash-x", 5)).toBe("ok");
        await s.unsendEmailCode(windowed, "hash-x");
        expect(await s.putEmailCode(windowed, "hash-y", Date.now() + 600_000, slow)).not.toBeNull();
      });
    });
    // Set once a test below flips a switch: the table is global and persists, so they go back ON.
    let touchedSwitches = false;
    afterAll(async () => {
      if (store && touchedSwitches) {
        for (const key of SWITCH_KEYS) await store.setSwitch(key, true, crypto.randomUUID());
      }
      // The shipped prompts go back HERE, not at the end of each prompt test: an assertion that
      // throws skips everything after it, and `stored coach <run>` left behind IS what a server
      // pointed at this database would then be sending. `finally`, so a restore that fails still
      // closes the pool.
      try { if (store) await restorePrompts(store); } finally { await store?.close(); }
    });

    it("creates a device user once and finds it again", async () => {
      const s = await open();
      const id = device();
      const first = await s.upsertDeviceUser(id, "en");
      const second = await s.upsertDeviceUser(id, "en");
      expect(first.created).toBe(true);
      expect(second.created).toBe(false);
      expect(second.userId).toBe(first.userId);
      expect((await s.listIdentities(first.userId)).map((i) => i.provider)).toEqual(["device"]);
    });

    // ── The role ───────────────────────────────────────────────────────────────────────────
    //
    // #391a. The admin stops being a shared secret and becomes something an ACCOUNT carries, so
    // every one of these is a rule about who can become one. Both implementations answer them for
    // the usual reason: the memory store is what every engine test runs against, so a rule it
    // enforces and Postgres does not is a rule that passes everywhere and fails in production only.

    it("makes every new account a plain user", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      // Not `undefined`, and this is the point rather than tidiness: a gate written
      // `role !== "user"` would read an absent field as an admin. There is nothing absent.
      expect(await s.roleOf(userId)).toBe("user");
    });

    it("has no admin until one is made, which is what switches the surface off", async () => {
      const s = await open();
      await s.upsertDeviceUser(device(), "en");
      expect(await s.hasAdmin()).toBe(false);
    });

    it("grants and revokes, idempotently, and says so", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      expect(await s.setRole(userId, "admin")).toBe(true);
      expect(await s.setRole(userId, "admin")).toBe(true);
      expect(await s.roleOf(userId)).toBe("admin");
      expect(await s.hasAdmin()).toBe(true);

      expect(await s.setRole(userId, "user")).toBe(true);
      expect(await s.roleOf(userId)).toBe("user");
      expect(await s.hasAdmin()).toBe(false);
    });

    it("refuses to grant to an account that does not exist", async () => {
      const s = await open();
      // The bootstrap names a UUID from a config file. A typo in it must not create anything, and
      // must not report success — an admin nobody can sign in as reads exactly like a working one.
      expect(await s.setRole("00000000-0000-4000-8000-000000000000", "admin")).toBe(false);
      expect(await s.roleOf("00000000-0000-4000-8000-000000000000")).toBeNull();
    });

    it("does not carry a role through a merge", async () => {
      // `mergeUsers` copies an explicit column list, and the role is deliberately not on it: a
      // merge is anonymous→real, so the account that survives is the real one and its own role is
      // the answer. This is here so that nobody adds the role to the `coalesce` block six lines
      // from the entitlement's — which WOULD let an anonymous session carry an admin grant into
      // somebody else's account.
      const s = await open();
      const { userId: anon } = await s.upsertDeviceUser(device(), "en");
      const { userId: real } = await s.upsertDeviceUser(device(), "en");
      await s.setRole(anon, "admin");

      await s.mergeUsers(anon, real);
      expect(await s.roleOf(real)).toBe("user");
      expect(await s.roleOf(anon)).toBeNull();
    });

    it("cannot be written through the profile", async () => {
      // The structural half of the same rule. Postgres allowlists the columns `patchProfile` may
      // touch; the memory store writes every key it is handed. Keeping the role OUT of `Profile`
      // entirely is what makes those two agree — a role that lived on the profile object would be
      // settable by a PATCH on one implementation and not the other.
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      await s.patchProfile(userId, { role: "admin" } as never);
      expect(await s.roleOf(userId)).toBe("user");
      expect((await s.getProfile(userId)) as unknown as Record<string, unknown>).not.toHaveProperty("role");
    });

    // ── Consent (S8) ───────────────────────────────────────────────────────────────────────
    //
    // Two columns on `users`, written ONLY by `recordConsent` — sign-up's `terms` tick and the
    // optional marketing box. They are timestamps rather than booleans because "agreed" without a
    // when is not an audit trail, and null is the only honest way to say "never asked".

    it("starts with no consent and stamps what the tick said", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      // Null stamps rather than false ones — never asked, and nobody may read "did not agree"
      // out of "was not asked yet".
      expect(await s.consentOf(userId)).toEqual({ termsAcceptedAt: null, marketingConsentAt: null });

      await s.recordConsent(userId, { terms: true, marketing: true });
      const stamped = await s.consentOf(userId);
      expect(stamped?.termsAcceptedAt).not.toBeNull();
      expect(stamped?.marketingConsentAt).not.toBeNull();
    });

    it("push offers: own column, first moment stands, off clears, never touches the sign-up consent", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const other = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.recordConsent(userId, { terms: true, marketing: true });
      expect(await s.pushOffersOf(userId)).toBeNull(); // the sign-up tick is not an opt-in
      await s.setPushOffers(userId, true);
      const first = await s.pushOffersOf(userId);
      expect(first).not.toBeNull();
      await s.setPushOffers(userId, true);
      expect(await s.pushOffersOf(userId)).toEqual(first);
      expect(await s.pushOffersOf(other)).toBeNull();
      await s.setPushOffers(userId, false);
      expect(await s.pushOffersOf(userId)).toBeNull();
      expect((await s.consentOf(userId))?.marketingConsentAt).not.toBeNull();
    });

    it("meal reminders: what is saved is read back, per user (ieat-app#3489)", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const other = (await s.upsertDeviceUser(device(), "en")).userId;
      expect(await s.mealRemindersOf(userId)).toBeNull();
      const saved = {
        breakfast: { on: false, time: "07:15" },
        lunch: { on: true, time: "13:00" },
        dinner: { on: true, time: "20:00" },
        evening: false,
      };
      await s.setMealReminders(userId, saved);
      expect(await s.mealRemindersOf(userId)).toEqual(saved);
      expect(await s.mealRemindersOf(other)).toBeNull();
    });

    // The read repairs a string row, so only the column's own type proves the WRITE binds an object.
    (name === "postgres" ? it : it.skip)("meal reminders: the column holds a jsonb object after a save (ieat-app#3489)", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      await s.setMealReminders(userId, { breakfast: { on: true, time: "08:00" }, lunch: { on: true, time: "12:00" }, dinner: { on: false, time: "19:00" } });
      const raw = await rawSql();
      try {
        expect((await raw`select jsonb_typeof(meal_reminders) as t from users where id = ${userId}`)[0].t).toBe("object");
      } finally {
        await raw.end();
      }
    });

    (name === "postgres" ? it : it.skip)("meal reminders: a row written as a jsonb STRING before #3489 still reads as the object (ieat-app#3489)", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const legacy = { breakfast: { on: true, time: "08:00" }, lunch: { on: false, time: "12:00" }, dinner: { on: true, time: "19:30" } };
      const raw = await rawSql();
      try {
        await raw`update users set meal_reminders = to_jsonb(${JSON.stringify(legacy)}::text) where id = ${userId}`;
        expect((await raw`select jsonb_typeof(meal_reminders) as t from users where id = ${userId}`)[0].t).toBe("string");
        expect(await s.mealRemindersOf(userId)).toEqual(legacy);
        await raw`update users set meal_reminders = to_jsonb('not json'::text) where id = ${userId}`;
        expect(await s.mealRemindersOf(userId)).toBeNull(); // garbage reads as never saved, never throws
      } finally {
        await raw.end();
      }
    });

    it("treats an unticked box as 'no stamp', never as 'take it back'", async () => {
      // The marketing box starts empty on every screen, so an unticked answer is the absence of a
      // NEW consent, not a withdrawal of a stored one — a returning sign-in must not un-consent
      // the person. (Overseer review on #105: this rule stands; the 05:48 line it replaced had
      // unticked writing null.)
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      await s.recordConsent(userId, { terms: true, marketing: true });
      await s.recordConsent(userId, { terms: true, marketing: false });
      const consent = await s.consentOf(userId);
      expect(consent?.termsAcceptedAt).not.toBeNull();
      expect(consent?.marketingConsentAt).not.toBeNull();
    });

    it("cannot be written through the profile, for the same reason the role cannot", async () => {
      // Consent is audit data, not profile data: a PATCH on it would let a client consent itself.
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      await s.patchProfile(userId, { terms_accepted_at: "2026-01-01" } as never);
      expect(await s.consentOf(userId)).toEqual({ termsAcceptedAt: null, marketingConsentAt: null });
    });

    it("erases the stamps with the account", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      await s.recordConsent(userId, { terms: true, marketing: true });
      await s.deleteUser(userId);
      expect(await s.consentOf(userId)).toBeNull();
    });

    // ── The admin's user list ──────────────────────────────────────────────────────────────
    //
    // #374, and it is the ONE READ IN THIS PORT THAT IS NOT SCOPED TO A USER. That makes it a
    // deliberate widening with a name of its own rather than a relaxed `WHERE` on something the
    // product calls: `AGENTS.md` says every read is scoped by a userId resolved from credentials,
    // and the way to add an exception is to make it visible in the interface, test it here, and
    // put it behind the admin role. Nothing on the product's own paths may call this.

    it("lists the accounts newest first, with what the admin came to see", async () => {
      const s = await open();
      const d = device();
      const { userId } = await s.upsertDeviceUser(d, "en");
      await s.addIdentity(userId, "google", subject("list-one"));
      await s.setIdentityEmail(userId, "google", subject("list-one"), "Listed@Example.test");
      await s.setFreeAnalyses(userId, 7);
      await s.recordAnalysis(userId, RUN_DATE, "photo");
      await s.recordAnalysis(userId, RUN_DATE, "text");
      await s.issueToken(userId);

      // Clock-travelling suites below leave future-dated accounts in a persistent Postgres
      // database; bounded at now, the real-time account this test just made is the newest one again.
      const page = await s.adminListUsers({ limit: 50, today: RUN_DATE, to: new Date() });
      const row = page.rows.find((r) => r.userId === userId)!;
      expect(row).toBeDefined();
      expect(row.createdAt).toBeTruthy();
      // Every provider on the account, and `device` is one: an anonymous install is a fact about
      // the account, not the absence of one.
      expect([...row.providers].sort()).toEqual(["device", "google"]);
      expect(row.email).toBe("Listed@Example.test");
      expect(row.freeAnalyses).toBe(7);
      // Both scopes, because the sample is spent by a typed meal as much as by a photograph.
      expect(row.analysesToday).toBe(2);
      expect(row.spent).toBe(2);
      expect(row.lastSeen).toBeTruthy();
    });

    it("says nothing an account does not have, rather than guessing", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const row = (await s.adminListUsers({ limit: 50, today: RUN_DATE, to: new Date() })).rows
        .find((r) => r.userId === userId)!;
      expect(row.email).toBeNull();
      // Null is "no grant" (ieat-app#2364), which is a different fact from a number.
      expect(row.freeAnalyses).toBeNull();
      expect(row.analysesToday).toBe(0);
      expect(row.spent).toBe(0);
      // Never signed in on any device, so there is no session to have been seen in.
      expect(row.lastSeen).toBeNull();
      expect(row.entitlement).toBeNull();
      expect(row.onboardedAt).toBeNull();
    });

    it("carries the entitlement as stored, and computes nothing about it", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const expires = new Date(Date.now() + 86_400_000).toISOString();
      await s.putEntitlement(userId, { expiresAt: expires, productId: "monthly", eventAt: new Date().toISOString() });
      const row = (await s.adminListUsers({ limit: 50, today: RUN_DATE, to: new Date() })).rows
        .find((r) => r.userId === userId)!;
      // The store hands back the record; whether it is LIVE is `entitlementLive`'s answer and the
      // engine's to ask. Two places deciding what "paid" means is how the panel and the refusal
      // come to disagree.
      expect(row.entitlement?.expiresAt).toBe(expires);
      expect(row.entitlement?.productId).toBe("monthly");
    });

    it("pages with a cursor rather than an offset, and says when there is no more", async () => {
      const s = await open();
      const mine: string[] = [];
      for (let i = 0; i < 3; i++) {
        mine.push((await s.upsertDeviceUser(device(), "en")).userId);
        // A REAL PAUSE, because the order under test is by creation time. Three accounts made in
        // one millisecond are ordered by their ids, which are random — so without this the
        // assertion below is a coin toss rather than a check on the sort.
        await new Promise((r) => setTimeout(r, 2));
      }

      // An OFFSET pages wrong the moment a row is inserted mid-walk — which on this table is
      // somebody signing up. The cursor is the last row's own position.
      const beforePaging = new Date();
      const first = await s.adminListUsers({ limit: 1, today: RUN_DATE, to: beforePaging });
      expect(first.rows).toHaveLength(1);
      expect(first.nextCursor).not.toBeNull();
      const second = await s.adminListUsers({ limit: 1, cursor: first.nextCursor!, today: RUN_DATE, to: beforePaging });
      expect(second.rows).toHaveLength(1);
      expect(second.rows[0]!.userId).not.toBe(first.rows[0]!.userId);

      // Newest first, so the three just made come back in the reverse of the order they were made.
      const all = await s.adminListUsers({ limit: 100, today: RUN_DATE, to: beforePaging });
      const seen = all.rows.map((r) => r.userId).filter((id) => mine.includes(id));
      expect(seen).toEqual([...mine].reverse());
    });

    it("finds one account by its exact address, case-folded", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const sub = subject("find-by-email");
      await s.addIdentity(userId, "apple", sub);
      await s.setIdentityEmail(userId, "apple", sub, `Person.${RUN}@Example.test`);

      const found = await s.adminListUsers({ q: `person.${RUN}@example.TEST`, limit: 50, today: RUN_DATE });
      expect(found.rows.map((r) => r.userId)).toEqual([userId]);
    });

    it("finds one account by its exact id or an id prefix, and NEVER by a substring of one", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");

      expect((await s.adminListUsers({ q: userId, limit: 50, today: RUN_DATE }))
        .rows.map((r) => r.userId)).toEqual([userId]);
      expect((await s.adminListUsers({ q: userId.slice(0, 8), limit: 50, today: RUN_DATE }))
        .rows.map((r) => r.userId)).toEqual([userId]);
      // A prefix is an index seek; a substring is a scan of every account in the table, and it is
      // the shape that turns a support question into a table scan on the box that serves the app.
      expect((await s.adminListUsers({ q: userId.slice(9, 17), limit: 50, today: RUN_DATE })).rows)
        .toEqual([]);
    });

    it("answers a query that is neither with no rows, never with everything", async () => {
      const s = await open();
      await s.upsertDeviceUser(device(), "en");
      // The failure this is against: a `q` the implementation does not recognise falling through to
      // an unfiltered list, so a typo in a support ticket dumps the user table.
      expect((await s.adminListUsers({ q: "not an id or an address", limit: 50, today: RUN_DATE })).rows)
        .toEqual([]);
    });

    it("bounds the page whatever it is asked for", async () => {
      const s = await open();
      await s.upsertDeviceUser(device(), "en");
      // The route clamps too, and this is the half that holds when something else calls it.
      expect((await s.adminListUsers({ limit: 10_000, today: RUN_DATE })).rows.length)
        .toBeLessThanOrEqual(200);
    });

    // ── The numbers past the funnel ────────────────────────────────────────────────────────
    //
    // #377, and the SECOND unscoped read in this port. Every assertion here is about a number an
    // operator would act on, so each one is about what the number MEANS as much as what it is.

    it("counts signups, activations and analyses on the instance's own calendar", async () => {
      const s2 = await open();
      const today = new Date().toISOString().slice(0, 10);
      const on = (m: { days: { date: string; analyses: number }[] }) =>
        m.days.find((d) => d.date === RUN_DATE)?.analyses ?? 0;
      // EACH READ ENDS ON THE DAY IT ASSERTS ABOUT (#506). One window ending at the real today used
      // to serve both, so whenever `RUN_DATE` fell after today — about 30% of runs on 2026-09-10 —
      // the analyses were outside it and the delta read 0, in both stores. From 2027 it would have
      // come back the other way, as early-2026 dates fell off the far end. What day a window ends
      // on is the point; its size never was.
      const runDay = () => s2.adminMetrics({ days: 400, today: RUN_DATE, timezone: "UTC" });
      // A DELTA, not an absolute. This suite shares one store and Postgres persists between runs,
      // so the day's total belongs to whatever else has run — measuring the change is the only
      // version of this that is about the method rather than about the database.
      const before = on(await runDay());

      const { userId } = await s2.upsertDeviceUser(device(), "en");
      await s2.patchProfile(userId, { onboarded_at: new Date().toISOString() });
      await s2.recordAnalysis(userId, RUN_DATE, "photo");
      await s2.recordAnalysis(userId, RUN_DATE, "text");

      // BOTH SCOPES. A typed meal costs money and spends the sample exactly as a photograph does —
      // so a per-day number that dropped the text turns would be a bill missing a line.
      expect(on(await runDay()) - before).toBe(2);
      const m = await s2.adminMetrics({ days: 400, today, timezone: "UTC" });
      const now = m.days.find((d) => d.date === today)!;
      expect(now.signups).toBeGreaterThanOrEqual(1);
      expect(now.activations).toBeGreaterThanOrEqual(1);
    });

    it("gives every day in the window a row, including the empty ones", async () => {
      const s2 = await open();
      const today = "2026-06-15";
      const m = await s2.adminMetrics({ days: 7, today, timezone: "UTC" });
      // `totalsSince` groups by date and a day with nothing produces NO ROW — the trap
      // `AGENTS.md` names. A chart with holes in it is read as a drop rather than as silence, so
      // this one fills them.
      expect(m.days).toHaveLength(7);
      expect(m.days[m.days.length - 1]!.date).toBe(today);
      expect(m.days[0]!.date).toBe("2026-06-09");
      expect(m.days.every((d) => Number.isInteger(d.analyses))).toBe(true);
    });

    it("counts a return as an analysis on the day after signing up", async () => {
      const s2 = await open();
      const today = new Date().toISOString().slice(0, 10);
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      // The account signed up today and logged something "tomorrow", so from a vantage point two
      // days on it is a D1 return.
      const after = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
      // A BASELINE AT THAT VANTAGE, because `adminMetrics` counts the WHOLE database and this suite
      // shares one (#17): every earlier run's accounts are still in it, so each number below is a
      // delta and never an absolute — the `d7.returned === 0` this replaces was the same flake the
      // `eligible` baseline in the next test was put in for.
      const before = await s2.adminMetrics({ days: 30, today: after, timezone: "UTC" });

      const { userId } = await s2.upsertDeviceUser(device(), "en");
      await s2.recordAnalysis(userId, tomorrow, "photo");
      const m = await s2.adminMetrics({ days: 30, today: after, timezone: "UTC" });
      expect(m.d1.returned - before.d1.returned).toBe(1);
      expect(m.d1.eligible - before.d1.eligible).toBe(1);
      expect(m.d1.returned).toBeLessThanOrEqual(m.d1.eligible);
      // Its seventh day has not ARRIVED at this vantage, so the run adds no day-7 return.
      expect(m.d7.returned).toBe(before.d7.returned);
    });

    it("does not count an account that has not HAD its second day yet", async () => {
      const s2 = await open();
      const today = new Date().toISOString().slice(0, 10);
      // A BASELINE, because `adminMetrics` counts the WHOLE database and this suite shares one.
      //
      // It asserted `eligible === 0` outright, which held only on a database with no yesterday in
      // it — so it passed on CI's fresh Postgres and failed on any developer machine from its
      // second day onward (measured: 1530 accounts, `eligible` 1190). A gate that fails for a
      // reason the change under test cannot affect is a gate people learn to ignore. Pre-existing;
      // fixed here because this PR extends this suite and needs it to mean something.
      const before = await s2.adminMetrics({ days: 30, today, timezone: "UTC" });
      await s2.upsertDeviceUser(device(), "en");
      const after = await s2.adminMetrics({ days: 30, today, timezone: "UTC" });
      // Signed up today. Counting it as "did not return" is what drags a retention number down as
      // a product grows, and it is the most common way one is reported wrong.
      expect(after.d1.eligible).toBe(before.d1.eligible);
      expect(after.d7.eligible).toBe(before.d7.eligible);
    });

    it("bounds the window whatever it is asked for", async () => {
      const s2 = await open();
      const m = await s2.adminMetrics({ days: 10_000, today: "2026-06-15", timezone: "UTC" });
      expect(m.days.length).toBeLessThanOrEqual(400);
    });

    it("reports the analysis timings the window holds, as percentiles", async () => {
      const s2 = await open();
      const { userId } = await s2.upsertDeviceUser(device(), "en");
      const before = (await s2.adminMetrics({ days: 1, today: RUN_TIMING_DATE, timezone: "UTC" })).latency.n;

      const a = await s2.recordAnalysis(userId, RUN_TIMING_DATE, "photo");
      const b = await s2.recordAnalysis(userId, RUN_TIMING_DATE, "photo");
      expect(await s2.recordTiming(userId, a, { queue: 100, firstItem: 1000, total: 3000 })).toBe(true);
      // A JSON-path turn never streamed an item: queue and total, no firstItem.
      expect(await s2.recordTiming(userId, b, { queue: 300, firstItem: null, total: 5000 })).toBe(true);
      // A write to a row that is not there (or not this user's) lands nowhere.
      expect(await s2.recordTiming(userId, "999999999", { queue: 1, firstItem: 1, total: 1 })).toBe(false);

      const m = await s2.adminMetrics({ days: 1, today: RUN_TIMING_DATE, timezone: "UTC" });
      expect(m.latency.n).toBe(before + 2);
      expect(m.latency.queue.p50).toBe(100);
      expect(m.latency.firstItem.p50).toBe(1000);
      expect(m.latency.total.p95).toBe(5000);
    });

    // ── The paid tier ──────────────────────────────────────────────────────────────────────
    //
    // Both implementations must agree here for the same reason they must agree about merging: the
    // memory store is what every engine test runs against, so a rule it enforces and Postgres does
    // not is a rule that passes everywhere and fails in production only.

    it("has no entitlement until one is written", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      expect(await s.getEntitlement(userId)).toBeNull();
    });

    // THE TWO GRANTS ARE SEPARATE, and every test below is about that. A customer can hold a
    // subscription and the lifetime unlock at once, because both grant the same entitlement. One
    // column carrying both is not a shortcut, it is a bug with a receipt: it revoked a monthly
    // plan that was still paid for the moment the lifetime was refunded.
    it("stores a lifetime unlock, and it is not the same as having no record", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      expect(await s.putEntitlement(userId, {
        lifetimeProductId: "lifetime", productId: "lifetime",
        eventAt: "2026-08-24T10:00:00.000Z",
      })).toBe(true);
      expect(await s.getEntitlement(userId)).toEqual({
        expiresAt: null, lifetimeProductId: "lifetime", productId: "",
        eventAt: "2026-08-24T10:00:00.000Z", trial: false,
      });

      const { userId: other } = await s.upsertDeviceUser(device(), "en");
      expect(await s.getEntitlement(other)).toBeNull();
    });

    // #2694: RevenueCat keeps naming the anonymous id after a sign-in merged it away, so the merge
    // records where it went, and erasing the survivor forgets it.
    it("records which account a merge folded an anonymous one into", async () => {
      const s = await open();
      const { userId: anon } = await s.upsertDeviceUser(device(), "en");
      const { userId: real } = await s.upsertDeviceUser(device(), "en");
      expect(await s.mergedInto(anon)).toBeNull();
      await s.mergeUsers(anon, real);
      expect(await s.mergedInto(anon)).toBe(real);
      expect(await s.mergedInto(real)).toBeNull();
      await s.deleteUser(real);
      expect(await s.mergedInto(anon)).toBeNull();
    });

    // #3201: a chain A→B→C resolves A straight to C.
    it("follows a chain of merges to the last survivor", async () => {
      const s = await open();
      const { userId: a } = await s.upsertDeviceUser(device(), "en");
      const { userId: b } = await s.upsertDeviceUser(device(), "en");
      const { userId: c } = await s.upsertDeviceUser(device(), "en");
      await s.mergeUsers(a, b);
      await s.mergeUsers(b, c);
      expect(await s.mergedInto(a)).toBe(c);
      expect(await s.mergedInto(b)).toBe(c);
    });

    // A TRANSFER (#687): the grants move per grant, newer clock wins; the source keeps its record
    // with both cleared and stamped at the transfer, so an older delivery cannot write them back.
    it("moves both grants on a transfer, and fences the source at the transfer's clock", async () => {
      const s = await open();
      const { userId: from } = await s.upsertDeviceUser(device(), "en");
      const { userId: into } = await s.upsertDeviceUser(device(), "en");
      await s.putEntitlement(from, { expiresAt: "2026-09-24T10:00:00.000Z", productId: "monthly", eventAt: "2026-08-14T10:00:00.000Z" });
      await s.putEntitlement(from, { lifetimeProductId: "lifetime", productId: "lifetime", eventAt: "2026-08-15T10:00:00.000Z" });
      expect(await s.moveEntitlement(from, crypto.randomUUID(), "2026-08-20T10:00:00.000Z")).toBe(false);
      expect(await s.moveEntitlement(from, into, "2026-08-20T10:00:00.000Z")).toBe(true);
      expect(await s.getEntitlement(into)).toEqual({
        expiresAt: "2026-09-24T10:00:00.000Z", lifetimeProductId: "lifetime", productId: "monthly",
        eventAt: "2026-08-20T10:00:00.000Z", trial: false,
      });
      expect(await s.getEntitlement(from)).toMatchObject({ expiresAt: null, lifetimeProductId: null });
      expect(await s.putEntitlement(from, { expiresAt: "2026-09-24T10:00:00.000Z", productId: "monthly", eventAt: "2026-08-19T10:00:00.000Z" })).toBe(false);
      expect(await s.moveEntitlement(from, into, "2026-08-21T10:00:00.000Z")).toBe(false);
    });

    // Review of eait#761: a sign-out and sign-back on one device is A→B→A, and it must leave the
    // tier on A, not on neither. Delivered twice, a transfer moves nothing the second time.
    it("survives a round trip A→B→A and a duplicate delivery", async () => {
      const s = await open();
      const { userId: a } = await s.upsertDeviceUser(device(), "en");
      const { userId: b } = await s.upsertDeviceUser(device(), "en");
      const live = "2027-09-24T10:00:00.000Z";
      await s.putEntitlement(a, { expiresAt: live, productId: "yearly", eventAt: "2026-08-14T10:00:00.000Z" });
      expect(await s.moveEntitlement(a, b, "2026-08-20T10:00:00.000Z")).toBe(true);
      expect(await s.moveEntitlement(a, b, "2026-08-20T10:00:00.000Z")).toBe(false);
      expect((await s.getEntitlement(b))?.expiresAt).toBe(live);
      expect(await s.moveEntitlement(b, a, "2026-08-21T10:00:00.000Z")).toBe(true);
      expect((await s.getEntitlement(a))?.expiresAt).toBe(live);
      expect((await s.getEntitlement(b))?.expiresAt).toBeNull();
    });

    // A lapsed grant on the destination, however new its clock, never blocks a live one; a LIVE
    // newer one does, and then the source keeps what it holds.
    it("moves a live grant over a lapsed newer one, and leaves the source alone when it does not move", async () => {
      const s = await open();
      const { userId: a } = await s.upsertDeviceUser(device(), "en");
      const { userId: b } = await s.upsertDeviceUser(device(), "en");
      const { userId: c } = await s.upsertDeviceUser(device(), "en");
      const live = "2027-09-24T10:00:00.000Z";
      await s.putEntitlement(a, { expiresAt: live, productId: "yearly", eventAt: "2026-08-14T10:00:00.000Z" });
      await s.putEntitlement(b, { expiresAt: "2026-08-15T10:00:00.000Z", productId: "monthly", eventAt: "2026-08-16T10:00:00.000Z" });
      expect(await s.moveEntitlement(a, b, "2026-08-20T10:00:00.000Z")).toBe(true);
      expect(await s.getEntitlement(b)).toMatchObject({ expiresAt: live, productId: "yearly" });
      await s.putEntitlement(c, { expiresAt: "2028-01-01T10:00:00.000Z", productId: "yearly", eventAt: "2026-08-13T10:00:00.000Z" });
      expect(await s.moveEntitlement(b, c, "2026-08-26T10:00:00.000Z")).toBe(false);
      expect((await s.getEntitlement(b))?.expiresAt).toBe(live);
      expect((await s.getEntitlement(c))?.expiresAt).toBe("2028-01-01T10:00:00.000Z");
    });

    // Both LIVE: the later end wins, whatever the clocks say. A monthly bought last week must not
    // push out an annual that runs another ten months.
    it("keeps the later-ending of two live subscriptions, not the newer clock", async () => {
      const s = await open();
      const { userId: a } = await s.upsertDeviceUser(device(), "en");
      const { userId: b } = await s.upsertDeviceUser(device(), "en");
      const annual = "2027-09-24T10:00:00.000Z";
      const monthly = "2026-12-01T10:00:00.000Z";
      await s.putEntitlement(a, { expiresAt: annual, productId: "yearly", eventAt: "2026-08-14T10:00:00.000Z" });
      await s.putEntitlement(b, { expiresAt: monthly, productId: "monthly", eventAt: "2026-08-25T10:00:00.000Z" });
      expect(await s.moveEntitlement(a, b, "2026-08-26T10:00:00.000Z")).toBe(true);
      expect(await s.getEntitlement(b)).toMatchObject({ expiresAt: annual, productId: "yearly" });
      expect(await s.moveEntitlement(b, a, "2026-08-27T10:00:00.000Z")).toBe(true);
      await s.putEntitlement(b, { expiresAt: monthly, productId: "monthly", eventAt: "2026-08-28T10:00:00.000Z" });
      expect(await s.moveEntitlement(a, b, "2026-08-29T10:00:00.000Z")).toBe(true);
      expect((await s.getEntitlement(b))?.expiresAt).toBe(annual);
    });

    // The subscription's product travels with the subscription only: moving a lifetime alone
    // leaves the destination's product, in both stores.
    it("moves a lifetime alone without touching the destination's subscription product", async () => {
      const s = await open();
      const { userId: a } = await s.upsertDeviceUser(device(), "en");
      const { userId: b } = await s.upsertDeviceUser(device(), "en");
      await s.putEntitlement(a, { lifetimeProductId: "lifetime", productId: "lifetime", eventAt: "2026-08-14T10:00:00.000Z" });
      await s.putEntitlement(b, { expiresAt: "2027-01-01T10:00:00.000Z", productId: "monthly", eventAt: "2026-08-15T10:00:00.000Z" });
      expect(await s.moveEntitlement(a, b, "2026-08-20T10:00:00.000Z")).toBe(true);
      expect(await s.getEntitlement(b)).toMatchObject({
        expiresAt: "2027-01-01T10:00:00.000Z", lifetimeProductId: "lifetime", productId: "monthly",
      });
      expect(await s.getEntitlement(a)).toMatchObject({ expiresAt: null, lifetimeProductId: null, productId: "" });
    });

    it("keeps a subscription's end date when the lifetime unlock is granted, and vice versa", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");

      await s.putEntitlement(userId, {
        expiresAt: "2026-09-24T10:00:00.000Z", productId: "monthly",
        eventAt: "2026-08-14T10:00:00.000Z",
      });
      // The unlock arrives. It says nothing about the monthly plan, so the plan's end survives.
      await s.putEntitlement(userId, {
        lifetimeProductId: "lifetime", productId: "lifetime",
        eventAt: "2026-08-19T10:00:00.000Z",
      });
      expect(await s.getEntitlement(userId)).toEqual({
        expiresAt: "2026-09-24T10:00:00.000Z", lifetimeProductId: "lifetime",
        productId: "monthly", eventAt: "2026-08-19T10:00:00.000Z", trial: false,
      });

      // The plan renews. It says nothing about the unlock, so the unlock survives.
      await s.putEntitlement(userId, {
        expiresAt: "2026-10-24T10:00:00.000Z", productId: "monthly",
        eventAt: "2026-08-24T10:00:00.000Z",
      });
      const after = await s.getEntitlement(userId);
      expect(after?.lifetimeProductId).toBe("lifetime");
      expect(after?.expiresAt).toBe("2026-10-24T10:00:00.000Z");
    });

    it("clears the unlock only for the product that granted it", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      await s.putEntitlement(userId, {
        lifetimeProductId: "lifetime", productId: "lifetime",
        eventAt: "2026-08-14T10:00:00.000Z",
      });

      // A monthly plan's cancellation must not revoke something bought outright.
      expect(await s.putEntitlement(userId, {
        lifetimeProductId: null, productId: "monthly", eventAt: "2026-08-19T10:00:00.000Z",
      })).toBe(false);
      expect((await s.getEntitlement(userId))?.lifetimeProductId).toBe("lifetime");

      // Its own refund does.
      expect(await s.putEntitlement(userId, {
        lifetimeProductId: null, productId: "lifetime", eventAt: "2026-08-24T10:00:00.000Z",
      })).toBe(true);
      expect((await s.getEntitlement(userId))?.lifetimeProductId).toBeNull();
    });

    it("refuses to clear an unlock that was never granted", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      expect(await s.putEntitlement(userId, {
        lifetimeProductId: null, productId: "lifetime", eventAt: "2026-08-24T10:00:00.000Z",
      })).toBe(false);
      // And nothing was written, so the account is still one that never bought anything — rather
      // than one whose ordering key now refuses the purchase that is about to arrive.
      expect(await s.getEntitlement(userId)).toBeNull();
    });

    // The merge is where a purchase is most easily lost: the entitlement lives on the users row,
    // the merged-away row is deleted, and the account that BOUGHT is usually the anonymous one —
    // the paywall sells from onboarding and from the camera refusal, both before anybody signs in.
    it("carries a purchase across a merge, and never over the surviving account's own", async () => {
      const s = await open();
      const anon = (await s.upsertDeviceUser(device(), "en")).userId;
      const real = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.putEntitlement(anon, {
        lifetimeProductId: "lifetime", productId: "lifetime",
        eventAt: "2026-08-20T00:00:00.000Z",
      });

      await s.mergeUsers(anon, real);
      expect((await s.getEntitlement(real))?.lifetimeProductId).toBe("lifetime");

      // The other direction: a surviving account that already holds something keeps its own.
      const anon2 = (await s.upsertDeviceUser(device(), "en")).userId;
      const real2 = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.putEntitlement(anon2, {
        expiresAt: "2026-09-01T00:00:00.000Z", productId: "monthly",
        eventAt: "2026-08-20T00:00:00.000Z",
      });
      await s.putEntitlement(real2, {
        expiresAt: "2026-12-01T00:00:00.000Z", productId: "yearly",
        eventAt: "2026-08-21T00:00:00.000Z",
      });
      await s.mergeUsers(anon2, real2);
      expect((await s.getEntitlement(real2))?.expiresAt).toBe("2026-12-01T00:00:00.000Z");
    });

    // The survivor's own is not automatically the true one: a lapsed subscription is still a stored
    // grant, and gap-filling kept it over the purchase made minutes earlier on the anonymous session.
    it("takes the newer grant across a merge, not merely the survivor's", async () => {
      const s = await open();
      const anon = (await s.upsertDeviceUser(device(), "en")).userId;
      const real = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.putEntitlement(real, {
        expiresAt: "2026-09-14T07:12:46.000Z", productId: "yearly",
        eventAt: "2026-09-13T07:13:22.000Z",
      });
      await s.putEntitlement(anon, {
        expiresAt: "2027-09-14T07:12:46.000Z", productId: "monthly", trial: true,
        eventAt: "2026-09-14T07:18:30.000Z",
      });

      await s.mergeUsers(anon, real);
      const merged = await s.getEntitlement(real);
      expect(merged?.expiresAt).toBe("2027-09-14T07:12:46.000Z");
      // The whole grant travels, not the date alone.
      expect(merged?.productId).toBe("monthly");
      expect(merged?.trial).toBe(true);

      // And the clock travelled with it, so the grant it replaced cannot be re-applied.
      expect(await s.putEntitlement(real, {
        expiresAt: "2026-09-14T07:12:46.000Z", productId: "yearly",
        eventAt: "2026-09-13T07:13:22.000Z",
      })).toBe(false);
    });

    // #4899 D1: the account signed into holds a lapsed monthly whose expiry event is NEWER than the
    // live yearly bought on the anonymous session. Event order alone deleted the yearly.
    it("keeps a live subscription across a merge over a lapsed one with a newer event", async () => {
      const s = await open();
      const anon = (await s.upsertDeviceUser(device(), "en")).userId;
      const real = (await s.upsertDeviceUser(device(), "en")).userId;
      const day = 86_400_000;
      const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
      const yearly = { expiresAt: iso(300 * day), productId: "yearly", eventAt: iso(-65 * day) };
      const lapsed = { expiresAt: iso(-2 * day), productId: "monthly", eventAt: iso(-1 * day) };
      await s.putEntitlement(anon, yearly);
      await s.putEntitlement(real, lapsed);
      await s.mergeUsers(anon, real);
      expect(await s.getEntitlement(real)).toMatchObject({ expiresAt: yearly.expiresAt, productId: "yearly" });
      // The clock moved forward only, so the lapse cannot be applied again.
      expect(await s.putEntitlement(real, lapsed)).toBe(false);

      // Two live ones: the later end, whichever side holds it and whichever event is newer.
      const anon2 = (await s.upsertDeviceUser(device(), "en")).userId;
      const real2 = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.putEntitlement(real2, yearly);
      await s.putEntitlement(anon2, { expiresAt: iso(20 * day), productId: "monthly", eventAt: iso(-1 * day) });
      await s.mergeUsers(anon2, real2);
      expect((await s.getEntitlement(real2))?.productId).toBe("yearly");
    });

    // Same rule on the other grant, which has its own clock.
    it("takes the newer unlock across a merge", async () => {
      const s = await open();
      const anon = (await s.upsertDeviceUser(device(), "en")).userId;
      const real = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.putEntitlement(real, {
        lifetimeProductId: "lifetime", productId: "lifetime",
        eventAt: "2026-08-20T00:00:00.000Z",
      });
      await s.putEntitlement(anon, {
        lifetimeProductId: "lifetime", productId: "lifetime",
        eventAt: "2026-08-21T00:00:00.000Z",
      });
      await s.putEntitlement(anon, {
        lifetimeProductId: null, productId: "lifetime",
        eventAt: "2026-08-22T00:00:00.000Z",
      });

      await s.mergeUsers(anon, real);
      expect((await s.getEntitlement(real))?.lifetimeProductId).toBeNull();
    });

    it("has no sample size of its own until the admin sets one, and the merge carries it", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      expect(await s.getFreeAnalyses(userId)).toBeNull();
      expect(await s.setFreeAnalyses(userId, 1)).toBe(true);
      expect(await s.getFreeAnalyses(userId)).toBe(1);
      expect(await s.setFreeAnalyses(userId, null)).toBe(true);
      expect(await s.getFreeAnalyses(userId)).toBeNull();
      expect(await s.setFreeAnalyses(crypto.randomUUID(), 1)).toBe(false);

      const anon = (await s.upsertDeviceUser(device(), "en")).userId;
      const real = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.setFreeAnalyses(anon, 1);
      await s.mergeUsers(anon, real);
      expect(await s.getFreeAnalyses(real)).toBe(1);

      // And never over the survivor's own.
      const anon2 = (await s.upsertDeviceUser(device(), "en")).userId;
      const real2 = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.setFreeAnalyses(anon2, 1);
      await s.setFreeAnalyses(real2, 2);
      await s.mergeUsers(anon2, real2);
      expect(await s.getFreeAnalyses(real2)).toBe(2);
    });

    // THE CLOCKS HAVE TO CROSS TOO, and `getEntitlement` hides them — so the only way to see one is
    // to write against it. Without this, deleting both clock lines from the merge leaves the suite
    // green while a stale post-merge delivery silently becomes applicable again.
    it("carries each grant's clock across a merge, so a stale delivery stays stale", async () => {
      const s = await open();
      const anon = (await s.upsertDeviceUser(device(), "en")).userId;
      const real = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.putEntitlement(anon, {
        expiresAt: "2026-09-24T00:00:00.000Z", productId: "monthly",
        eventAt: "2026-08-20T00:00:00.000Z",
      });
      await s.mergeUsers(anon, real);

      // Older than the clock that came with the grant. It was stale before the merge and the merge
      // is not an excuse to apply it.
      expect(await s.putEntitlement(real, {
        expiresAt: "2026-08-25T00:00:00.000Z", productId: "monthly",
        eventAt: "2026-08-19T00:00:00.000Z",
      })).toBe(false);
      expect((await s.getEntitlement(real))?.expiresAt).toBe("2026-09-24T00:00:00.000Z");

      // And a genuinely newer one still lands.
      expect(await s.putEntitlement(real, {
        expiresAt: "2026-10-24T00:00:00.000Z", productId: "monthly",
        eventAt: "2026-08-21T00:00:00.000Z",
      })).toBe(true);
    });

    // Two grants, two clocks. A late event about one must not be refused by a newer event about
    // the other: they are separate streams and RevenueCat orders neither.
    it("orders each grant against its own stream and not the other's", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");

      await s.putEntitlement(userId, {
        lifetimeProductId: "lifetime", productId: "lifetime",
        eventAt: "2026-08-24T00:00:00.000Z",
      });
      // OLDER than the unlock's event, and about the subscription. It must land.
      expect(await s.putEntitlement(userId, {
        expiresAt: "2026-09-24T00:00:00.000Z", productId: "monthly",
        eventAt: "2026-08-20T00:00:00.000Z",
      })).toBe(true);

      const both = await s.getEntitlement(userId);
      expect(both?.lifetimeProductId).toBe("lifetime");
      expect(both?.expiresAt).toBe("2026-09-24T00:00:00.000Z");

      // But within the subscription's own stream, an older event is still stale.
      expect(await s.putEntitlement(userId, {
        expiresAt: "2026-08-25T00:00:00.000Z", productId: "monthly",
        eventAt: "2026-08-19T00:00:00.000Z",
      })).toBe(false);
      expect((await s.getEntitlement(userId))?.expiresAt).toBe("2026-09-24T00:00:00.000Z");
    });

    it("stores what a purchase said and reads it back", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const e = {
        expiresAt: "2027-01-01T00:00:00.000Z",
        productId: "eait_pro_yearly",
        eventAt: "2026-08-24T10:00:00.000Z",
        trial: false,
      };
      expect(await s.putEntitlement(userId, e)).toBe(true);
      expect(await s.getEntitlement(userId)).toEqual({ ...e, lifetimeProductId: null });

      // The trial flag round-trips, and an event that omits it reads back as false in BOTH
      // implementations — a row written before the column existed must not read as a trial.
      const trial = { ...e, eventAt: "2026-08-24T11:00:00.000Z", trial: true };
      expect(await s.putEntitlement(userId, trial)).toBe(true);
      expect((await s.getEntitlement(userId))?.trial).toBe(true);
      const legacy = { expiresAt: e.expiresAt, productId: e.productId, eventAt: "2026-08-24T12:00:00.000Z" };
      expect(await s.putEntitlement(userId, legacy)).toBe(true);
      expect((await s.getEntitlement(userId))?.trial).toBe(false);
    });

    // Webhook delivery is not ordered. A cancellation generated BEFORE a renewal can arrive after
    // it, and applying it would revoke a subscription somebody is paying for — with nothing in the
    // app to say why. The newer EVENT wins, never the later write.
    it("refuses an event older than the one already applied", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const renewal = {
        expiresAt: "2027-01-01T00:00:00.000Z", productId: "eait_pro_yearly",
        eventAt: "2026-08-24T10:00:00.000Z", trial: false,
      };
      const staleCancellation = {
        expiresAt: "2026-08-24T09:00:00.000Z", productId: "eait_pro_yearly",
        eventAt: "2026-08-24T09:30:00.000Z",
      };
      expect(await s.putEntitlement(userId, renewal)).toBe(true);
      expect(await s.putEntitlement(userId, staleCancellation)).toBe(false);
      expect(await s.getEntitlement(userId)).toEqual({ ...renewal, lifetimeProductId: null });
    });

    // RevenueCat redelivers. The same event twice must not be treated as new information.
    it("treats a redelivery of the same event as already applied", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const e = {
        expiresAt: "2027-01-01T00:00:00.000Z", productId: "eait_pro_yearly",
        eventAt: "2026-08-24T10:00:00.000Z",
      };
      expect(await s.putEntitlement(userId, e)).toBe(true);
      expect(await s.putEntitlement(userId, e)).toBe(false);
    });

    // A later event revoking access IS applied — that is how a cancellation reaches this server.
    it("applies a newer event that expires the entitlement", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      await s.putEntitlement(userId, {
        expiresAt: "2027-01-01T00:00:00.000Z", productId: "eait_pro_yearly",
        eventAt: "2026-08-24T10:00:00.000Z",
      });
      const revoked = {
        expiresAt: "2026-08-24T11:00:00.000Z", productId: "eait_pro_yearly",
        eventAt: "2026-08-24T11:00:00.000Z", trial: false,
      };
      expect(await s.putEntitlement(userId, revoked)).toBe(true);
      expect(await s.getEntitlement(userId)).toEqual({ ...revoked, lifetimeProductId: null });
    });

    // RevenueCat can name an id this server never issued — its own anonymous ids, or an account
    // that has since been deleted. Writing one would create paid state belonging to nobody.
    it("will not write an entitlement for an unknown account", async () => {
      const s = await open();
      expect(await s.putEntitlement(crypto.randomUUID(), {
        expiresAt: "2027-01-01T00:00:00.000Z", productId: "eait_pro_yearly",
        eventAt: "2026-08-24T10:00:00.000Z",
      })).toBe(false);
    });

    it("erases the entitlement with the account", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      await s.putEntitlement(userId, {
        expiresAt: "2027-01-01T00:00:00.000Z", productId: "eait_pro_yearly",
        eventAt: "2026-08-24T10:00:00.000Z",
      });
      await s.deleteUser(userId);
      expect(await s.getEntitlement(userId)).toBeNull();
    });

    // ── Acquisition and the RevenueCat event log (ieat-app#3196) ───────────────────────────
    const rcEvent = (userId: string | null, over: Partial<RevenueCatEventRow> = {}): RevenueCatEventRow => ({
      id: `rc-${crypto.randomUUID()}`, userId, type: "INITIAL_PURCHASE", productId: "eait_pro_yearly",
      periodType: "TRIAL", presentedOfferingId: "default", price: 0, currency: "EUR",
      priceInPurchasedCurrency: 0, store: "APP_STORE", countryCode: "DE", environment: "PRODUCTION",
      eventAt: "2026-11-19T10:00:00.000Z", offerCode: "NEWYEAR",
      acquisition: { source: "apple_search_ads", campaign: "c1", adGroup: "g1", keyword: "k1" },
      ...over,
    });

    it("logs a RevenueCat event once per event id, and reads it back for its account only", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const b = (await s.upsertDeviceUser(device(), "en")).userId;
      const e = rcEvent(a);
      expect(await s.recordRevenueCatEvent(e)).toBe(true);
      // A redelivery is the same event: nothing is written twice.
      expect(await s.recordRevenueCatEvent({ ...e, type: "RENEWAL" })).toBe(false);
      expect(await s.revenueCatEventsOf(a)).toEqual([e]);
      expect(await s.revenueCatEventsOf(b)).toEqual([]);
    });

    it("logs an event naming no account of ours with no owner, and never creates a user", async () => {
      const s = await open();
      const stranger = crypto.randomUUID();
      expect(await s.recordRevenueCatEvent(rcEvent(stranger))).toBe(true);
      expect(await s.recordRevenueCatEvent(rcEvent(null, { acquisition: null, price: null, currency: null, offerCode: null }))).toBe(true);
      expect(await s.getProfile(stranger)).toBeNull();
      expect(await s.revenueCatEventsOf(stranger)).toEqual([]);
    });

    it("erases the event log and the acquisition with the account, and moves both on a merge", async () => {
      const s = await open();
      const gone = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.recordRevenueCatEvent(rcEvent(gone));
      await s.putAcquisition(gone, { source: "organic", campaign: null, adGroup: null, keyword: null, via: "adservices" });
      await s.deleteUser(gone);
      expect(await s.revenueCatEventsOf(gone)).toEqual([]);
      expect(await s.acquisitionOf(gone)).toBeNull();

      const anon = (await s.upsertDeviceUser(device(), "en")).userId;
      const real = (await s.upsertDeviceUser(device(), "en")).userId;
      const e = rcEvent(anon);
      await s.recordRevenueCatEvent(e);
      const asa = { source: "apple_search_ads", campaign: "1", adGroup: "2", keyword: "3", via: "adservices" } as const;
      await s.putAcquisition(anon, asa);
      await s.mergeUsers(anon, real);
      expect(await s.revenueCatEventsOf(real)).toEqual([{ ...e, userId: real }]);
      expect(await s.acquisitionOf(real)).toEqual(asa);
    });

    it("builds promo-code cohort rows over the event log, distinct per account", async () => {
      const s = await open();
      const now = Date.now();
      const day = 86_400_000;
      const stamp = (daysAgo: number) => new Date(now - daysAgo * day).toISOString();
      const alpha = `PROMO-A-${RUN}`, beta = `PROMO-B-${RUN}`;
      const account = async () => (await s.upsertDeviceUser(device(), "en")).userId;

      const live = await account();
      await s.putEntitlement(live, {
        expiresAt: new Date(now + 20 * day).toISOString(), productId: "eait_pro_yearly", eventAt: stamp(2),
      });
      const lapsed = await account();
      await s.putEntitlement(lapsed, {
        expiresAt: stamp(1), productId: "eait_pro_yearly", eventAt: stamp(3),
      });
      const bonus = await account();
      const referrer = await account();
      expect(await s.redeemReferral(bonus, (await s.referralOf(referrer))!.code, 7)).toBe("ok");
      // The banked half of the same rule: this referrer's reward waited behind a live subscription,
      // and the subscription has since lapsed inside it. Raw `bonus_until` is null for them; only
      // `referralBonusEnd` over the bank keeps them active.
      const banked = await account();
      const bankedFriend = await account();
      expect(await s.redeemReferral(bankedFriend, (await s.referralOf(banked))!.code, 7)).toBe("ok");
      await s.putEntitlement(banked, {
        expiresAt: new Date(now + day).toISOString(), productId: "eait_pro_yearly", eventAt: stamp(10),
      });
      expect(await s.grantReferralWeek(bankedFriend, new Date().toISOString(), 7, `tx-${RUN}`, `orig-${RUN}`)).toBe(true);
      await s.putEntitlement(banked, {
        expiresAt: new Date(now - 2 * day).toISOString(), productId: "eait_pro_yearly", eventAt: stamp(1),
      });
      const oldOnly = await account();
      const betaOnly = await account();

      // Three redeemers of ALPHA, four coded rows: the renewal carrying the same code does not
      // redeem its account twice. `paid` is any priced event at or after the account's FIRST coded
      // event — the discounted initial purchase counts on the spot, the earlier payment of the
      // referral-bonus account does not.
      await s.recordRevenueCatEvent(rcEvent(live, { offerCode: alpha, eventAt: stamp(4), price: 0 }));
      await s.recordRevenueCatEvent(rcEvent(live, { offerCode: null, type: "RENEWAL", eventAt: stamp(2), price: 9.99 }));
      await s.recordRevenueCatEvent(rcEvent(live, { offerCode: alpha, type: "RENEWAL", eventAt: stamp(1), price: 9.99 }));
      await s.recordRevenueCatEvent(rcEvent(lapsed, { offerCode: alpha, eventAt: stamp(3), price: 4.99 }));
      await s.recordRevenueCatEvent(rcEvent(bonus, { offerCode: null, eventAt: stamp(5), price: 9.99 }));
      await s.recordRevenueCatEvent(rcEvent(bonus, { offerCode: alpha, eventAt: stamp(2), price: 0 }));
      await s.recordRevenueCatEvent(rcEvent(banked, { offerCode: null, eventAt: stamp(6), price: 9.99 }));
      await s.recordRevenueCatEvent(rcEvent(banked, { offerCode: alpha, eventAt: stamp(2), price: 0 }));
      await s.recordRevenueCatEvent(rcEvent(oldOnly, { offerCode: alpha, eventAt: stamp(40), price: 0 }));
      await s.recordRevenueCatEvent(rcEvent(betaOnly, { offerCode: beta, eventAt: stamp(1), price: 0 }));
      // A priced PRODUCT_CHANGE is a payment, but it is not the start of a paid period: the spec
      // counts a RENEWAL, or the priced INITIAL_PURCHASE a discount code itself is.
      await s.recordRevenueCatEvent(rcEvent(betaOnly, { offerCode: null, type: "PRODUCT_CHANGE", eventAt: stamp(0.5), price: 19.99 }));
      await s.recordRevenueCatEvent(rcEvent(null, { offerCode: alpha, eventAt: stamp(1) }));
      await s.recordRevenueCatEvent(rcEvent(crypto.randomUUID(), { offerCode: alpha, eventAt: stamp(1) }));
      await s.recordRevenueCatEvent(rcEvent(live, { offerCode: null, eventAt: stamp(1), price: 0 }));

      // This suite shares one store, and other fixtures log NEWYEAR at a fixed date — and Postgres
      // keeps rows across runs besides. The store's rows are INTERNAL per (code, account); the
      // engine owns entitlement aggregation. Here the contract is the cohort, conversion and window
      // shape those rows carry, regrouped so account order does not matter.
      const rows = (await s.promoStats(new Date(now - 30 * day), "PRODUCTION"))
        .filter((r) => r.offerCode === alpha || r.offerCode === beta);
      const grouped = new Map<string, { redeemed: number; paid: number; firstSeenAt: string; lastSeenAt: string }>();
      for (const r of rows) {
        const g = grouped.get(r.offerCode) ?? { redeemed: 0, paid: 0, firstSeenAt: r.firstSeenAt, lastSeenAt: r.lastSeenAt };
        g.redeemed += 1;
        if (r.paid) g.paid += 1;
        if (r.firstSeenAt < g.firstSeenAt) g.firstSeenAt = r.firstSeenAt;
        if (r.lastSeenAt > g.lastSeenAt) g.lastSeenAt = r.lastSeenAt;
        grouped.set(r.offerCode, g);
      }
      expect(grouped.get(alpha)).toEqual({ redeemed: 4, paid: 2, firstSeenAt: stamp(4), lastSeenAt: stamp(1) });
      expect(grouped.get(beta)).toEqual({ redeemed: 1, paid: 0, firstSeenAt: stamp(1), lastSeenAt: stamp(1) });
      expect(new Set(rows.filter((r) => r.offerCode === alpha).map((r) => r.userId))).toEqual(new Set([live, lapsed, bonus, banked]));

      // The public counts stay an ENGINE assertion over these rows: the store names accounts
      // internally, while `promoStats` resolves each one's live tier through `entitlementFor` and
      // then erases the ids. Live subscription, referral week and banked referral all count active.
      const deps: EngineDeps = { store: s, config: configDefaults(), llm: demoPorts(), push: fakePush(), mail: logMail() };
      const view = (await promoStatsEngine(deps, 30)).codes.filter((r) => r.offerCode === alpha || r.offerCode === beta);
      expect(view).toEqual([
        { offerCode: alpha, redeemed: 4, active: 3, paid: 2, firstSeenAt: stamp(4), lastSeenAt: stamp(1) },
        { offerCode: beta, redeemed: 1, active: 0, paid: 0, firstSeenAt: stamp(1), lastSeenAt: stamp(1) },
      ]);
      expect(JSON.stringify(view)).not.toContain(live);
      expect(JSON.stringify(view)).not.toContain(lapsed);
      expect(JSON.stringify(view)).not.toContain(bonus);
      expect(JSON.stringify(view)).not.toContain(banked);
    });


    it("reads PRODUCTION coded events by default and SANDBOX only when asked", async () => {
      const s = await open();
      const userId = (await s.upsertDeviceUser(device(), "en")).userId;
      const code = `PROMO-SANDBOX-${RUN}`;
      const at = new Date().toISOString();
      await s.recordRevenueCatEvent(rcEvent(userId, { offerCode: code, eventAt: at, environment: "SANDBOX" }));
      await s.recordRevenueCatEvent(rcEvent(userId, { offerCode: null, type: "RENEWAL", eventAt: at, price: 9.99, environment: "SANDBOX" }));

      expect((await s.promoStats(new Date(Date.now() - 86_400_000), "PRODUCTION")).filter((r) => r.offerCode === code)).toEqual([]);
      const sandboxRows = (await s.promoStats(new Date(Date.now() - 86_400_000), "SANDBOX")).filter((r) => r.offerCode === code);
      expect(sandboxRows).toMatchObject([{ offerCode: code, userId, paid: true, firstSeenAt: at, lastSeenAt: at }]);
    });

    it("a merge keeps the surviving account's AdServices answer, and fills a gap or a RevenueCat one", async () => {
      const s = await open();
      const pair = async () => ({
        anon: (await s.upsertDeviceUser(device(), "en")).userId,
        real: (await s.upsertDeviceUser(device(), "en")).userId,
      });
      const ads = { source: "organic", campaign: null, adGroup: null, keyword: null, via: "adservices" } as const;
      const rc = { source: "apple_search_ads", campaign: "Brand", adGroup: "G", keyword: "kw", via: "revenuecat" } as const;

      const kept = await pair();
      await s.putAcquisition(kept.real, ads);
      await s.putAcquisition(kept.anon, rc);
      await s.mergeUsers(kept.anon, kept.real);
      expect(await s.acquisitionOf(kept.real)).toEqual(ads);

      const upgraded = await pair();
      await s.putAcquisition(upgraded.real, rc);
      await s.putAcquisition(upgraded.anon, ads);
      await s.mergeUsers(upgraded.anon, upgraded.real);
      expect(await s.acquisitionOf(upgraded.real)).toEqual(ads);
    });

    it("an AdServices answer is never replaced; RevenueCat's fills only until it arrives", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      expect(await s.acquisitionOf(u)).toBeNull();
      const rc = { source: "apple_search_ads", campaign: "Brand", adGroup: "G", keyword: "kw", via: "revenuecat" } as const;
      expect(await s.putAcquisition(u, rc)).toBe(true);
      expect(await s.acquisitionOf(u)).toEqual(rc);
      // A later RevenueCat delivery refreshes its own answer.
      const rc2 = { ...rc, keyword: "kw2" };
      expect(await s.putAcquisition(u, rc2)).toBe(true);
      expect(await s.acquisitionOf(u)).toEqual(rc2);
      // Apple's own answer replaces RevenueCat's, and then nothing replaces it — not even Apple's.
      const ads = { source: "apple_search_ads", campaign: "11", adGroup: "22", keyword: "33", via: "adservices" } as const;
      expect(await s.putAcquisition(u, ads)).toBe(true);
      expect(await s.putAcquisition(u, rc)).toBe(false);
      expect(await s.putAcquisition(u, { ...ads, source: "organic" })).toBe(false);
      expect(await s.acquisitionOf(u)).toEqual(ads);
      // No such account: nothing written.
      expect(await s.putAcquisition(crypto.randomUUID(), ads)).toBe(false);
    });

    it("holds one row per AdServices token and walks its claim state machine", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const other = (await s.upsertDeviceUser(device(), "en")).userId;
      const token = `asa-token-${crypto.randomUUID()}`;

      await s.putPendingAttribution(u, token, 1_000, 10_000);
      // The client's retry of the same token is the same row, not a queue of duplicates.
      await s.putPendingAttribution(u, token, 2_000, 11_000);
      // No such account: nothing written, as with every account-scoped write.
      await s.putPendingAttribution(crypto.randomUUID(), `${token}-stranger`, 1_000, 10_000);
      const held = await s.pendingAttributionsOf(u);
      expect(held).toHaveLength(1);
      expect(held[0]).toMatchObject({
        userId: u, status: "pending", token, attempts: 0, nextAttemptAt: 1_000, expiresAt: 10_000, claimId: null,
      });
      expect(await s.pendingAttributionsOf(other)).toEqual([]);

      expect(await s.claimPendingAttributions(999, 1_500, 10)).toEqual([]);
      const [claim] = await s.claimPendingAttributions(1_000, 1_500, 10);
      expect(claim).toMatchObject({ id: held[0]!.id, userId: u, token, attempts: 0, nextAttemptAt: 1_500 });
      expect(claim!.claimId).toEqual(expect.any(String));
      // The lease owns the row until 1.5 s: a second worker cannot take the same attempt.
      expect(await s.claimPendingAttributions(1_000, 1_600, 10)).toEqual([]);
      expect(await s.reschedulePendingAttribution(other, claim!.id, claim!.claimId!, 2_000)).toBe(false);
      expect(await s.reschedulePendingAttribution(u, claim!.id, crypto.randomUUID(), 2_000)).toBe(false);
      expect(await s.reschedulePendingAttribution(u, claim!.id, claim!.claimId!, 2_000)).toBe(true);

      const [afterRetry] = await s.pendingAttributionsOf(u);
      expect(afterRetry).toMatchObject({ status: "pending", token, attempts: 1, nextAttemptAt: 2_000, claimId: null });
      // The stale claim's late answer is refused after the attempt has been rescheduled.
      expect(await s.settlePendingAttribution(u, claim!.id, claim!.claimId!, "invalid")).toBe(false);

      const [second] = await s.claimPendingAttributions(2_000, 2_500, 10);
      expect(second).toMatchObject({ id: claim!.id, attempts: 1 });
      expect(await s.settlePendingAttribution(u, second!.id, second!.claimId!, "invalid")).toBe(true);
      const [terminal] = await s.pendingAttributionsOf(u);
      expect(terminal).toMatchObject({ status: "invalid", token: null, claimId: null });
      expect(await s.claimPendingAttributions(20_000, 21_000, 10)).toEqual([]);
      // A redelivery after the terminal transition does not resurrect the token.
      await s.putPendingAttribution(u, token, 20_000, 30_000);
      expect(await s.pendingAttributionsOf(u)).toEqual([terminal!]);

      // The requesting call can settle its own token before the retry loop ever claims it.
      const direct = `${token}-direct`;
      await s.putPendingAttribution(u, direct, 1_000, 10_000);
      expect(await s.settlePendingAttributionByToken(other, direct, "expired")).toBe(false);
      expect(await s.settlePendingAttributionByToken(u, direct, "expired")).toBe(true);

      // A claimed attempt owns its row: the unclaimed write is the stale one while it is in flight.
      const claimedToken = `${token}-claimed`;
      await s.putPendingAttribution(u, claimedToken, 1_000, 10_000);
      const [claimed] = await s.claimPendingAttributions(1_000, 1_500, 10);
      expect(claimed).toMatchObject({ token: claimedToken });
      expect(await s.settlePendingAttributionByToken(u, claimedToken, "expired")).toBe(false);
      expect(await s.settlePendingAttribution(u, claimed!.id, claimed!.claimId!, "expired")).toBe(true);
      expect((await s.pendingAttributionsOf(u)).find((row) => row.token !== null)).toBeUndefined();
    });

    it("moves a held AdServices token on a merge and erases it with the account", async () => {
      const s = await open();
      const anon = (await s.upsertDeviceUser(device(), "en")).userId;
      const real = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.putPendingAttribution(anon, `asa-token-${crypto.randomUUID()}`, 1_000, 10_000);
      expect(typeof (await s.mergeUsers(anon, real))).toBe("number");
      const moved = await s.pendingAttributionsOf(real);
      expect(moved).toHaveLength(1);
      expect(moved[0]!.userId).toBe(real);
      expect(await s.pendingAttributionsOf(anon)).toEqual([]);

      await s.deleteUser(real);
      expect(await s.pendingAttributionsOf(real)).toEqual([]);
    });

    it("keeps the /start consent banner's answer per account, null until asked (ieat-app#3621)", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const b = (await s.upsertDeviceUser(device(), "en")).userId;
      expect(await s.webAttributionConsentOf(a)).toBeNull();
      await s.setWebAttributionConsent(a, true);
      expect(await s.webAttributionConsentOf(a)).toBe(true);
      await s.setWebAttributionConsent(a, false);
      expect(await s.webAttributionConsentOf(a)).toBe(false);
      // Another account's answer is not this one's, and no account is no answer.
      await s.setWebAttributionConsent(b, true);
      expect(await s.webAttributionConsentOf(a)).toBe(false);
      expect(await s.webAttributionConsentOf(crypto.randomUUID())).toBeNull();
      // It is not on the profile, so no PATCH can write it.
      expect(Object.keys(await s.getProfile(a) ?? {})).not.toContain("web_attribution_consent");
    });

    it("adopts a sign-in's consent answer in one guarded statement: a Decline always, an Accept only onto null", async () => {
      const s = await open();
      const holding = async (held: boolean | null) => {
        const id = (await s.upsertDeviceUser(device(), "en")).userId;
        if (held !== null) await s.setWebAttributionConsent(id, held);
        return id;
      };
      const unasked = await holding(null);
      expect(await s.adoptWebAttributionConsent(unasked, true)).toBe(true);
      expect(await s.webAttributionConsentOf(unasked)).toBe(true);
      const declined = await holding(false);
      expect(await s.adoptWebAttributionConsent(declined, true)).toBe(false);
      expect(await s.webAttributionConsentOf(declined)).toBe(false);
      const accepted = await holding(true);
      expect(await s.adoptWebAttributionConsent(accepted, false)).toBe(false);
      expect(await s.webAttributionConsentOf(accepted)).toBe(false);
      expect(await s.adoptWebAttributionConsent(crypto.randomUUID(), true)).toBeNull();
    });

    it("merges the consent answers so a Decline on either side wins, and a lone answer carries over", async () => {
      const s = await open();
      const pair = async (from: boolean | null, into: boolean | null) => {
        const anon = (await s.upsertDeviceUser(device(), "en")).userId;
        const real = (await s.upsertDeviceUser(device(), "en")).userId;
        if (from !== null) await s.setWebAttributionConsent(anon, from);
        if (into !== null) await s.setWebAttributionConsent(real, into);
        expect(typeof (await s.mergeUsers(anon, real))).toBe("number");
        return s.webAttributionConsentOf(real);
      };
      expect(await pair(true, null)).toBe(true);
      expect(await pair(false, null)).toBe(false);
      expect(await pair(true, false)).toBe(false);
      expect(await pair(false, true)).toBe(false);
      expect(await pair(null, null)).toBeNull();
    });

    it("forgets the consent answer with the account", async () => {
      const s = await open();
      const gone = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.setWebAttributionConsent(gone, true);
      await s.deleteUser(gone);
      expect(await s.webAttributionConsentOf(gone)).toBeNull();
    });

    // ── Photos ─────────────────────────────────────────────────────────────────────────────
    //
    // The bytes live with the meal and are read by `meal_id AND user_id`, never by a guessable
    // path. Another user's meal id is empty here for the same reason it is null in `getMeal`.
    const jpeg = (fill: number) => { const b = new Uint8Array(16).fill(fill); b[0] = 0xff; b[1] = 0xd8; return b; };

    it("stores a meal's photos in order, counts them on the row, and scopes every read", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const b = (await s.upsertDeviceUser(device(), "en")).userId;
      const m = meal(a);
      await s.insertMeal(m);
      await s.putPhotos(a, m.id, [{ mime: "image/jpeg", bytes: jpeg(1) }, { mime: "image/png", bytes: jpeg(2) }]);

      const got = await s.getPhotos(a, m.id);
      expect(got.map((p) => p.position)).toEqual([0, 1]);
      expect(got[0]!.mime).toBe("image/jpeg");
      expect(Array.from(got[1]!.bytes)).toEqual(Array.from(jpeg(2)));
      expect((await s.getPhoto(a, m.id, 1))?.mime).toBe("image/png");
      expect((await s.getMeal(a, m.id))?.photos).toBe(2);

      expect(await s.getPhotos(b, m.id)).toEqual([]);
      expect(await s.getPhoto(b, m.id, 0)).toBeNull();
      expect(await s.getPhoto(a, m.id, 2)).toBeNull();
    });

    it("writes nothing for a meal that is not the caller's", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const b = (await s.upsertDeviceUser(device(), "en")).userId;
      const m = meal(a);
      await s.insertMeal(m);
      await s.putPhotos(b, m.id, [{ mime: "image/jpeg", bytes: jpeg(1) }]);
      expect(await s.getPhotos(a, m.id)).toEqual([]);
      expect((await s.getMeal(a, m.id))?.photos ?? 0).toBe(0);
    });

    it("is idempotent per position: a second write changes neither the count nor the bytes", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const m = meal(a);
      await s.insertMeal(m);
      await s.putPhotos(a, m.id, [{ mime: "image/jpeg", bytes: jpeg(1) }]);
      await s.putPhotos(a, m.id, [{ mime: "image/jpeg", bytes: jpeg(9) }]);
      const got = await s.getPhotos(a, m.id);
      expect(got.length).toBe(1);
      expect(Array.from(got[0]!.bytes)).toEqual(Array.from(jpeg(1)));
      expect((await s.getMeal(a, m.id))?.photos).toBe(1);
    });

    it("appends another angle AFTER the ones a meal holds, and is scoped like every other write", async () => {
      // #304: the pending screen's second photo cannot join the request already on the wire, so it
      // arrives after the card. `putPhotos` numbers from 0 and is idempotent per position, so it
      // silently does nothing here — this is the other operation, and it is not idempotent by
      // design: two photos of one plate mean two rows.
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const b = (await s.upsertDeviceUser(device(), "en")).userId;
      const m = meal(a);
      await s.insertMeal(m);
      await s.putPhotos(a, m.id, [{ mime: "image/jpeg", bytes: jpeg(1) }]);

      expect(await s.appendPhotos(a, m.id, [{ mime: "image/png", bytes: jpeg(2) }])).toBe(2);
      const got = await s.getPhotos(a, m.id);
      expect(got.map((p) => p.position)).toEqual([0, 1]);
      expect(got[1]!.mime).toBe("image/png");
      expect(Array.from(got[0]!.bytes)).toEqual(Array.from(jpeg(1)));
      expect((await s.getMeal(a, m.id))?.photos).toBe(2);

      // Appending again keeps going rather than overwriting: this is the non-idempotent one.
      expect(await s.appendPhotos(a, m.id, [{ mime: "image/jpeg", bytes: jpeg(3) }])).toBe(3);
      expect((await s.getPhotos(a, m.id)).map((p) => p.position)).toEqual([0, 1, 2]);

      // Another account's meal id writes nothing and says so with 0.
      expect(await s.appendPhotos(b, m.id, [{ mime: "image/jpeg", bytes: jpeg(4) }])).toBe(0);
      expect((await s.getMeal(a, m.id))?.photos).toBe(3);
      expect(await s.appendPhotos(a, "no-such-meal", [{ mime: "image/jpeg", bytes: jpeg(4) }])).toBe(0);
    });

    it("erases photos with the account and moves them with a merge", async () => {
      const s = await open();
      const anon = (await s.upsertDeviceUser(device(), "en")).userId;
      const real = (await s.upsertDeviceUser(device(), "en")).userId;
      const m = meal(anon);
      await s.insertMeal(m);
      await s.putPhotos(anon, m.id, [{ mime: "image/jpeg", bytes: jpeg(3) }]);

      await s.mergeUsers(anon, real);
      expect((await s.getPhotos(real, m.id)).length).toBe(1);
      expect(await s.getPhotos(anon, m.id)).toEqual([]);

      await s.deleteUser(real);
      expect(await s.getPhotos(real, m.id)).toEqual([]);
      expect(await s.getPhoto(real, m.id, 0)).toBeNull();
    });

    // ── Push tokens ────────────────────────────────────────────────────────────────────────
    //
    // One row per DEVICE, keyed on the token itself. A token is an installation, not an account:
    // the same phone signing into a second account must move it, or the evening sweep keeps
    // pushing one person's day to somebody else's lock screen.

    it("registers a push token, reads it back, and is idempotent about it", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const token = `ExponentPushToken[${RUN}-idem]`;
      await s.putPushToken(userId, token, "ios");
      await s.putPushToken(userId, token, "ios");
      expect(await s.pushTokensFor(userId)).toEqual([{ token, platform: "ios", app: "eait" }]);
    });

    it("scopes tokens to their owner", async () => {
      const s = await open();
      const mine = (await s.upsertDeviceUser(device(), "en")).userId;
      const theirs = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.putPushToken(theirs, `ExponentPushToken[${RUN}-theirs]`, "ios");
      expect(await s.pushTokensFor(mine)).toEqual([]);
    });

    it("moves a token to the account that registered it last", async () => {
      const s = await open();
      const first = (await s.upsertDeviceUser(device(), "en")).userId;
      const second = (await s.upsertDeviceUser(device(), "en")).userId;
      const token = `ExponentPushToken[${RUN}-handover]`;
      await s.putPushToken(first, token, "ios");
      await s.putPushToken(second, token, "ios");
      expect(await s.pushTokensFor(first)).toEqual([]);
      expect(await s.pushTokensFor(second)).toEqual([{ token, platform: "ios", app: "eait" }]);
    });

    it("drops a token, and refuses to drop one that is not this account's", async () => {
      const s = await open();
      const mine = (await s.upsertDeviceUser(device(), "en")).userId;
      const theirs = (await s.upsertDeviceUser(device(), "en")).userId;
      const token = `ExponentPushToken[${RUN}-drop]`;
      await s.putPushToken(theirs, token, "ios");
      expect(await s.dropPushToken(mine, token)).toBe(false);
      expect(await s.pushTokensFor(theirs)).toHaveLength(1);
      expect(await s.dropPushToken(theirs, token)).toBe(true);
      expect(await s.dropPushToken(theirs, token)).toBe(false);
      expect(await s.pushTokensFor(theirs)).toEqual([]);
    });

    it("lists the accounts the push tick has to visit, once each, with their zone", async () => {
      const s = await open();
      const withToken = (await s.upsertDeviceUser(device(), "en")).userId;
      const without = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.putPushToken(withToken, `ExponentPushToken[${RUN}-sweep-a]`, "ios");
      await s.putPushToken(withToken, `ExponentPushToken[${RUN}-sweep-b]`, "ios");
      const rows = await s.pushAudience();
      expect(rows.filter((r) => r.userId === withToken)).toEqual([
        { userId: withToken, timezone: null, createdAt: expect.any(String), onboardedAt: null, deviceAt: expect.any(String) },
      ]);
      expect(rows.map((r) => r.userId)).not.toContain(without);
      await s.setTimezone(withToken, "Asia/Tokyo");
      expect((await s.pushAudience()).find((r) => r.userId === withToken)?.timezone).toBe("Asia/Tokyo");
    });

    describe("campaigns", () => {
      const row = (id: string, over: Partial<CampaignRow> = {}): CampaignRow => ({
        id, name: `${RUN}-camp`, templateKey: "campaign:win-back", segment: { langs: ["en"] }, status: "draft",
        localSendTime: "18:30", rolloutPct: 10, promotional: true, variants: 1, holdoutPct: 0, createdBy: null,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), ...over,
      });

      it("stores a campaign and reads it back, segment and all", async () => {
        const s = await open();
        const id = crypto.randomUUID();
        await s.createCampaign(row(id));
        const got = await s.getCampaign(id);
        expect(got).toMatchObject({ id, templateKey: "campaign:win-back", segment: { langs: ["en"] }, status: "draft", rolloutPct: 10 });
        expect((await s.listCampaigns()).map((c) => c.id)).toContain(id);
        expect(await s.getCampaign(crypto.randomUUID())).toBeNull();
      });

      it("updates only what the patch names", async () => {
        const s = await open();
        const id = crypto.randomUUID();
        await s.createCampaign(row(id));
        const up = await s.updateCampaign(id, { rolloutPct: 50, status: "scheduled" });
        expect(up).toMatchObject({ rolloutPct: 50, status: "scheduled", name: `${RUN}-camp`, localSendTime: "18:30" });
        expect(await s.updateCampaign(crypto.randomUUID(), { rolloutPct: 1 })).toBeNull();
      });

      it("marks running only from scheduled, so a kill is never overwritten", async () => {
        const s = await open();
        const id = crypto.randomUUID();
        await s.createCampaign(row(id, { status: "scheduled" }));
        expect(await s.markCampaignRunning(id)).toBe(true);
        expect((await s.getCampaign(id))?.status).toBe("running");
        await s.updateCampaign(id, { status: "killed" });
        // A write from a status it has since left changes nothing (calodex_app#4899, E9).
        expect(await s.updateCampaign(id, { status: "paused" }, "running")).toBeNull();
        expect((await s.getCampaign(id))!.status).toBe("killed");
        expect(await s.markCampaignRunning(id)).toBe(false);
        expect((await s.getCampaign(id))?.status).toBe("killed");
      });

      it("hands each account a campaign once", async () => {
        const s = await open();
        const id = crypto.randomUUID();
        await s.createCampaign(row(id));
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        const other = (await s.upsertDeviceUser(device(), "en")).userId;
        expect(await s.hasCampaignSend(u, id)).toBe(false);
        expect(await s.claimCampaignSend(u, id)).toBe(true);
        expect(await s.claimCampaignSend(u, id)).toBe(false);
        expect(await s.hasCampaignSend(u, id)).toBe(true);
        expect(await s.hasCampaignSend(other, id)).toBe(false);
      });

      it("keeps the global kill switch where every replica reads it", async () => {
        const s = await open();
        const before = await s.campaignsKilled();
        await s.setCampaignsKilled(true);
        expect(await s.campaignsKilled()).toBe(true);
        await s.setCampaignsKilled(false);
        expect(await s.campaignsKilled()).toBe(false);
        await s.setCampaignsKilled(before);
      });

      it("reports a campaign's sends, opens and dry rows, and leaves test sends out", async () => {
        const s = await open();
        const id = crypto.randomUUID();
        await s.createCampaign(row(id));
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        const mk = async (state: "accepted" | "dead" | "dry", variant: string | null) => {
          const sid = crypto.randomUUID();
          await s.createSend(u, {
            id: sid, kind: "campaign", ref: id, templateKey: "nudge", lang: "en", variant,
            token: `ExponentPushToken[${RUN}-${sid}]`, state,
          });
          return sid;
        };
        const real = await mk("accepted", null);
        await mk("dead", null);
        await mk("dry", "dry");
        await mk("accepted", "test");
        await s.recordPushOpen(u, real, "tap");
        expect(await s.campaignReport(id, { from: null, to: null })).toEqual({
          sent: 2, accepted: 1, dead: 1, dry: 1, opened: 1, test: 1, held: 0,
          groups: [{ group: "default", users: 1, opened: 1, converted: 0 }],
        });
      });

      it("reads whether a claim would win without taking it", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        expect(await s.pushSlotFree(u, "2026-10-08", "streak", null)).toBe(true);
        expect(await s.pushSlotFree(u, "2026-10-08", "streak", null)).toBe(true); // reading twice claimed nothing
        expect(await s.claimPushSlot(u, "2026-10-08", "streak", null)).toEqual({ claimed: true });
        expect(await s.pushSlotFree(u, "2026-10-08", "evening", "evening")).toBe(false); // same scheduled sender
        expect(await s.pushSlotFree(u, "2026-10-08", "campaign", "c1")).toBe(true); // another sender
        expect(await s.pushSlotFree(u, "2026-10-09", "streak", null)).toBe(true);
        const other = (await s.upsertDeviceUser(device(), "en")).userId;
        expect(await s.pushSlotFree(other, "2026-10-08", "streak", null)).toBe(true); // scoped: another account's day
      });

    });

    describe("push_claim and send_log", () => {
      it("keys a claim by sender: two senders both go, the same sender twice does not", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        expect(await s.claimPushSlot(u, "2026-10-08", "streak", "evening")).toEqual({ claimed: true });
        expect(await s.claimPushSlot(u, "2026-10-08", "campaign", "c1")).toEqual({ claimed: true });
        expect(await s.claimPushSlot(u, "2026-10-08", "campaign", "c2")).toEqual({ claimed: true });
        expect(await s.claimPushSlot(u, "2026-10-08", "campaign", "c1")).toEqual({ claimed: false, reason: "sender-taken" });
        expect(await s.claimPushSlot(u, "2026-10-08", "evening", "nudge")).toEqual({ claimed: false, reason: "sender-taken" });
        expect(await s.claimPushSlot(u, "2026-10-09", "campaign", "c1")).toEqual({ claimed: true });
      });

      it("gives reminder-offer its own sender so it never blocks the scheduled evening line (#4534)", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        expect(await s.claimPushSlot(u, "2026-10-08", "onboarding", "reminder-offer")).toEqual({ claimed: true });
        expect(await s.claimPushSlot(u, "2026-10-08", "onboarding", "reminder-offer")).toEqual({ claimed: false, reason: "sender-taken" });
        expect(await s.claimPushSlot(u, "2026-10-08", "streak", "evening")).toEqual({ claimed: true });
        // Reverse order: scheduled claimed first must not block reminder-offer on the read gate either.
        const u2 = (await s.upsertDeviceUser(device(), "en")).userId;
        expect(await s.claimPushSlot(u2, "2026-10-08", "streak", "evening")).toEqual({ claimed: true });
        expect(await s.claimPushSlot(u2, "2026-10-08", "onboarding", "reminder-offer")).toEqual({ claimed: true });
      });

      it("lets exactly one of two concurrent claims win a bound of one, and never throws", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        await s.setPushDailyMax(u, 1);
        const r = await Promise.all([
          s.claimPushSlot(u, "2026-10-08", "campaign", "c1"),
          s.claimPushSlot(u, "2026-10-08", "campaign", "c2"),
        ]);
        expect(r.filter((x) => x.claimed).length).toBe(1);
        const same = await Promise.all([
          s.claimPushSlot(u, "2026-10-09", "campaign", "c1"),
          s.claimPushSlot(u, "2026-10-09", "campaign", "c1"),
        ]);
        expect(same.filter((x) => x.claimed).length).toBe(1);
        expect(same.find((x) => !x.claimed)).toEqual({ claimed: false, reason: "sender-taken" });
      });

      it("refuses past the account's own bound, which beats the instance default, and null clears it", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        expect(await s.getPushDailyMax(u)).toBeNull();
        expect(await s.setPushDailyMax(u, 1)).toBe(true);
        expect(await s.claimPushSlot(u, "2026-10-08", "streak", "evening", 5)).toEqual({ claimed: true });
        expect(await s.claimPushSlot(u, "2026-10-08", "campaign", "c1", 5)).toEqual({ claimed: false, reason: "account-cap" });
        expect(await s.pushSlotFree(u, "2026-10-08", "campaign", "c1", 5)).toBe(false);
        expect(await s.claimPushSlot(u, "2026-10-09", "campaign", "c1", 5)).toEqual({ claimed: true }); // a new day
        await s.setPushDailyMax(u, null);
        expect(await s.claimPushSlot(u, "2026-10-08", "campaign", "c1", 5)).toEqual({ claimed: true });
        expect(await s.claimPushSlot(u, "2026-10-08", "campaign", "c2", 2)).toEqual({ claimed: false, reason: "account-cap" });
        expect(await s.setPushDailyMax(crypto.randomUUID(), 1)).toBe(false);
      });

      it("lets exactly one of two racing claims win", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        const r = await Promise.all([
          s.claimPushSlot(u, "2026-10-08", "streak", null),
          s.claimPushSlot(u, "2026-10-08", "streak", null),
        ]);
        expect(r.filter((x) => x.claimed).length).toBe(1);
      });

      it("keeps the surviving account's own claim on a merge, and gives it the merged-away one's otherwise", async () => {
        const s = await open();
        const anon = (await s.upsertDeviceUser(device(), "en")).userId;
        const real = (await s.upsertDeviceUser(device(), "en")).userId;
        await s.claimPushSlot(anon, "2026-10-08", "evening", "evening");
        await s.claimPushSlot(anon, "2026-10-09", "campaign", "c1");
        await s.claimPushSlot(real, "2026-10-09", "streak", "evening");
        await s.setTimezone(anon, "Asia/Tokyo");

        await s.mergeUsers(anon, real);

        // today's line was already sent to the phone that is now `real`: no second one
        expect(await s.claimPushSlot(real, "2026-10-08", "streak", null)).toEqual({ claimed: false, reason: "sender-taken" });
        // and the campaign the merged-away account was handed is not sent again either
        expect(await s.claimPushSlot(real, "2026-10-09", "campaign", "c1")).toEqual({ claimed: false, reason: "sender-taken" });
        expect(await s.timezoneOf(real)).toBe("Asia/Tokyo");
        // It is still a phone's zone after the merge.
        await s.setTimezone(real, "Europe/Berlin", "web");
        expect(await s.timezoneOf(real)).toBe("Asia/Tokyo");
      });

      it("keeps the zone a meal was logged in, and names none on a meal that has none", async () => {
        const s = await open();
        const { userId } = await s.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
        const base = {
          user_id: userId, ts: "2026-08-20T22:30:00.000Z", date: "2026-08-20", isFood: true, items: [], kcal: 500, protein_g: 1, carbs_g: 1,
          fat_g: 1, satfat_g: 1, fiber_g: 1, sugar_g: 1, sodium_mg: 1, verdicts: {}, healthScore: null, confidence: "high" as const, notes: "",
          corrected: false, model: null,
        };
        const [here, older] = [crypto.randomUUID(), crypto.randomUUID()];
        await s.insertMeal({ ...base, id: here, logged_zone: "America/New_York" });
        await s.insertMeal({ ...base, id: older });
        expect((await s.getMeal(userId, here))?.logged_zone).toBe("America/New_York");
        expect((await s.getMeal(userId, older))?.logged_zone).toBeUndefined();
      });

      it("keeps a phone's zone over a browser's, and a browser's until a phone reports", async () => {
        const s = await open();
        const { userId } = await s.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
        await s.setTimezone(userId, "Europe/Paris", "web");
        await s.setTimezone(userId, "Europe/Berlin", "web");
        expect(await s.timezoneOf(userId)).toBe("Europe/Berlin");
        await s.setTimezone(userId, "America/New_York", "app");
        await s.setTimezone(userId, "Europe/Berlin", "web");
        expect(await s.timezoneOf(userId)).toBe("America/New_York");
        await s.setTimezone(userId, "Asia/Tokyo", "app");
        expect(await s.timezoneOf(userId)).toBe("Asia/Tokyo");
      });

      it("refuses a claim for an account that does not exist", async () => {
        const s = await open();
        await expect(s.claimPushSlot(crypto.randomUUID(), "2026-10-08", "streak", null)).rejects.toThrow();
      });

      it("ends a send its process never settled, and leaves a settled one alone (calodex_app#4899, E7)", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        const [stuck, done] = [crypto.randomUUID(), crypto.randomUUID()];
        for (const id of [stuck, done]) {
          await s.createSend(u, { id, kind: "streak", ref: "evening", templateKey: "evening", lang: "en", variant: null, token: `tok-${id}`, state: "queued" });
        }
        await s.settleSend(u, done, { state: "accepted", ticketId: `t-${done}` });
        await s.expireStuckSends(Date.now() - 60_000);
        const states = async () => Object.fromEntries((await s.sendLogFor(u, 5)).map((r) => [r.id, [r.state, r.receiptError]]));
        expect(await states()).toEqual({ [stuck]: ["queued", null], [done]: ["accepted", null] });
        expect(await s.expireStuckSends(Date.now() + 60_000)).toBeGreaterThan(0);
        expect(await states()).toEqual({ [stuck]: ["expired", "interrupted"], [done]: ["accepted", null] });
      });

      it("records a send, settles it from the ticket, then from the receipt", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        const id = crypto.randomUUID();
        await s.createSend(u, {
          id, kind: "streak", ref: "evening", templateKey: "evening", lang: "en", variant: null,
          token: `ExponentPushToken[${RUN}-log]`, state: "queued",
        });
        await s.settleSend(u, id, { state: "accepted", ticketId: `t-${RUN}` });
        expect((await s.sendsAwaitingReceipt(100)).map((r) => r.id)).toContain(id);
        await s.settleSend(u, id, { state: "delivered-to-apns", receipt: true });
        expect((await s.sendsAwaitingReceipt(100)).map((r) => r.id)).not.toContain(id);
        const [row] = await s.sendLogFor(u, 5);
        expect(row).toMatchObject({
          id, userId: u, kind: "streak", state: "delivered-to-apns", ticketId: `t-${RUN}`, receiptError: null,
        });
        expect(row!.receiptAt).not.toBeNull();
      });

      it("keeps one account's send log out of another's", async () => {
        const s = await open();
        const a = (await s.upsertDeviceUser(device(), "en")).userId;
        const b = (await s.upsertDeviceUser(device(), "en")).userId;
        const id = crypto.randomUUID();
        await s.createSend(a, {
          id, kind: "transactional", ref: null, templateKey: "photo", lang: "en", variant: null,
          token: `ExponentPushToken[${RUN}-scope]`, state: "queued",
        });
        await s.settleSend(b, id, { state: "refused" }); // not b's row: must change nothing
        expect((await s.sendLogFor(b, 5)).length).toBe(0);
        expect((await s.sendLogFor(a, 5))[0]?.state).toBe("queued");
      });

      it("stores the text as sent and lists the newest sends across accounts (#844)", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        const id = crypto.randomUUID();
        await s.createSend(u, {
          id, kind: "campaign", ref: "c", templateKey: "t", lang: "en", variant: null,
          token: `ExponentPushToken[${RUN}-text]`, state: "queued", title: "Hi", body: "There",
        });
        const mine = (await s.recentSends(500)).find((r) => r.id === id);
        expect(mine).toMatchObject({ userId: u, title: "Hi", body: "There" });
        expect((await s.sendLogFor(u, 5))[0]).toMatchObject({ title: "Hi", body: "There" });
        const dry = crypto.randomUUID();
        await s.createSend(u, {
          id: dry, kind: "campaign", ref: "c", templateKey: "t", lang: "en", variant: null,
          token: "dry", state: "dry",
        });
        expect((await s.recentSends(500)).map((r) => r.id)).not.toContain(dry);
      });

      // ── Opens (#1759) ────────────────────────────────────────────────────────────────────
      const send = async (s: Awaited<ReturnType<typeof open>>, u: string, tag: string, state: "queued" | "accepted" | "dead" | "refused" | "dry" | "expired" = "accepted") => {
        const id = crypto.randomUUID();
        await s.createSend(u, {
          id, kind: "campaign", ref: null, templateKey: `${RUN}-${tag}`, lang: "en", variant: null,
          token: `ExponentPushToken[${RUN}-${tag}]`, state,
        });
        return id;
      };
      const statsFor = async (s: Awaited<ReturnType<typeof open>>, tag: string) =>
        (await s.pushOpenStats({ from: null, to: null }, "UTC")).filter((r) => r.templateKey === `${RUN}-${tag}`);

      it("records an open once per send, however many times the phone reports it", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        const id = await send(s, u, "once");
        expect(await s.recordPushOpen(u, id, "tap")).toBe(true);
        expect(await s.recordPushOpen(u, id, "reply")).toBe(false);
        const [row] = await statsFor(s, "once");
        expect(row).toMatchObject({ sent: 1, opened: 1 });
      });

      it("records nothing for another account's send, or for an id that was never sent", async () => {
        const s = await open();
        const a = (await s.upsertDeviceUser(device(), "en")).userId;
        const b = (await s.upsertDeviceUser(device(), "en")).userId;
        const id = await send(s, a, "foreign");
        expect(await s.recordPushOpen(b, id, "tap")).toBe(false);
        expect(await s.recordPushOpen(a, crypto.randomUUID(), "tap")).toBe(false);
        expect((await statsFor(s, "foreign"))[0]).toMatchObject({ sent: 1, opened: 0 });
        // b's attempt must not have used up a's open.
        expect(await s.recordPushOpen(a, id, "tap")).toBe(true);
      });

      it("records a delivery once per send, for its own account only, and leaves the receipt state alone", async () => {
        const s = await open();
        const a = (await s.upsertDeviceUser(device(), "en")).userId;
        const b = (await s.upsertDeviceUser(device(), "en")).userId;
        const id = await send(s, a, "deliv");
        expect(await s.recordPushDelivered(b, id)).toBe(false);
        expect(await s.recordPushDelivered(a, crypto.randomUUID())).toBe(false);
        expect((await statsFor(s, "deliv"))[0]).toMatchObject({ sent: 1, delivered: 0 });
        expect(await s.recordPushDelivered(a, id)).toBe(true);
        expect(await s.recordPushDelivered(a, id)).toBe(false);
        // The beacon can beat the receipt: settling afterwards must keep the delivery.
        await s.settleSend(a, id, { state: "delivered-to-apns" });
        const [row] = await statsFor(s, "deliv");
        expect(row).toMatchObject({ sent: 1, accepted: 1, delivered: 1, opened: 0 });
        expect((await s.sendLogFor(a, 5)).find((r) => r.id === id)!.deliveredAt).not.toBeNull();
      });

      it("counts sent, accepted and dead per template", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        await send(s, u, "states", "accepted");
        await send(s, u, "states", "dead");
        await send(s, u, "states", "queued");
        expect((await statsFor(s, "states"))[0]).toMatchObject({ sent: 3, accepted: 1, dead: 1, opened: 0 });
      });

      it("counts a send as converted when a meal was logged within 24 h AFTER it, and not otherwise", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        const id = await send(s, u, "conv");
        const at = new Date((await s.sendLogFor(u, 1))[0]!.createdAt).getTime();
        const at_ = (ms: number) => new Date(at + ms).toISOString();
        const MIN = 60_000, DAY = 24 * 60 * MIN;
        // Before the send, and a minute past the window: neither counts.
        await s.insertMeal(meal(u, { ts: at_(-MIN) }));
        await s.insertMeal(meal(u, { ts: at_(DAY + MIN) }));
        expect((await statsFor(s, "conv"))[0]).toMatchObject({ sent: 1, converted: 0 });
        // Another account's meal inside the window does not count either.
        const other = (await s.upsertDeviceUser(device(), "en")).userId;
        await s.insertMeal(meal(other, { ts: at_(MIN) }));
        expect((await statsFor(s, "conv"))[0]!.converted).toBe(0);
        // A minute before the window closes does.
        await s.insertMeal(meal(u, { ts: at_(DAY - MIN) }));
        expect((await statsFor(s, "conv"))[0]).toMatchObject({ sent: 1, converted: 1, opened: 0 });
        expect(id).toBeTruthy();
      });

      it("converts on the send's own instant and not on the instant 24 h later: [send, send + 24 h)", async () => {
        const s = await open();
        const edge = async (tag: string, offsetMs: number) => {
          const u = (await s.upsertDeviceUser(device(), "en")).userId;
          await send(s, u, tag);
          const at = Date.parse((await s.sendLogFor(u, 1))[0]!.createdAt);
          await s.insertMeal(meal(u, { ts: new Date(at + offsetMs).toISOString() }));
          return (await statsFor(s, tag))[0]!.converted;
        };
        expect(await edge("edge0", 0)).toBe(1);
        expect(await edge("edge24", 24 * 60 * 60_000)).toBe(0);
        expect(await edge("edge24m", 24 * 60 * 60_000 - 1)).toBe(1);
      });

      it("counts neither opens nor conversions for a send that never reached a phone", async () => {
        const s = await open();
        for (const state of ["dead", "refused", "dry"] as const) {
          const u = (await s.upsertDeviceUser(device(), "en")).userId;
          const id = await send(s, u, `never-${state}`, state);
          await s.recordPushOpen(u, id, "tap");
          const at = Date.parse((await s.sendLogFor(u, 1))[0]!.createdAt);
          await s.insertMeal(meal(u, { ts: new Date(at + 60_000).toISOString() }));
          expect((await statsFor(s, `never-${state}`))[0]).toMatchObject({ sent: 1, opened: 0, converted: 0 });
        }
      });

      it("counts an expired send (no receipt in 24 h) as accepted, never dead", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        await send(s, u, "expired", "expired");
        expect((await statsFor(s, "expired"))[0]).toMatchObject({ sent: 1, accepted: 1, dead: 0 });
      });

      it("keeps an open when an anonymous session merges into the account that survives", async () => {
        const s = await open();
        const anon = (await s.upsertDeviceUser(device(), "en")).userId;
        const real = (await s.upsertDeviceUser(device(), "en")).userId;
        const opened = await send(s, anon, "merge-open");
        const unopened = await send(s, anon, "merge-unopened");
        expect(await s.recordPushOpen(anon, opened, "tap")).toBe(true);

        await s.mergeUsers(anon, real);

        const rows = (await s.pushOpenStats({ from: null, to: null }, "UTC")).filter((r) => r.templateKey.startsWith(`${RUN}-merge-`));
        expect(rows.find((r) => r.templateKey === `${RUN}-merge-open`)).toMatchObject({ sent: 1, opened: 1 });
        // Already recorded stays recorded under the survivor; an unopened send is the survivor's to open.
        expect(await s.recordPushOpen(real, opened, "tap")).toBe(false);
        expect(await s.recordPushOpen(real, unopened, "tap")).toBe(true);
      });
    });

    it("MOVES a device to the account an anonymous session merged into", async () => {
      const s = await open();
      const anon = (await s.upsertDeviceUser(device(), "en")).userId;
      const real = (await s.upsertDeviceUser(device(), "en")).userId;
      const token = `ExponentPushToken[${RUN}-merged]`;
      await s.putPushToken(anon, token, "ios");

      await s.mergeUsers(anon, real);

      // The same physical phone, and the person is now signed into the real account. A push token
      // is a device ADDRESS, not a credential — unlike the bearer tokens above it, which are
      // deleted precisely because moving one would let a signed-out session back in. Deleting this
      // instead would cost the user their evening line until their next launch; leaving it on the
      // dead account would send it to a phone whose owner is now somebody else.
      expect(await s.pushTokensFor(real)).toEqual([{ token, platform: "ios", app: "eait" }]);
      expect(await s.pushTokensFor(anon)).toEqual([]);
      expect((await s.pushAudience()).map((r) => r.userId)).not.toContain(anon);
    });

    it("erases push tokens when removing the last identity deletes the account", async () => {
      const s = await open();
      const deviceId = device();
      const { userId } = await s.upsertDeviceUser(deviceId, "en");
      await s.putPushToken(userId, `ExponentPushToken[${RUN}-revoked]`, "ios");

      // The path Apple's server-to-server notification drives: removing the LAST identity erases
      // the account. It shares `eraseUser` with `deleteUser`, which is why the push sweep lives in
      // there rather than beside the one caller that came first — an account erased this way must
      // not leave behind a device this server would go on pushing to every night.
      expect(await s.removeIdentity(userId, "device", deviceId)).toBe("account-deleted");
      expect(await s.pushTokensFor(userId)).toEqual([]);
      expect((await s.pushAudience()).map((r) => r.userId)).not.toContain(userId);
    });

    it("erases push tokens with the account", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      await s.putPushToken(userId, `ExponentPushToken[${RUN}-erased]`, "ios");
      await s.deleteUser(userId);
      expect(await s.pushTokensFor(userId)).toEqual([]);
      expect((await s.pushAudience()).map((r) => r.userId)).not.toContain(userId);
    });

    it("resolves a token to its user, and stops after revocation", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const token = await s.issueToken(userId);
      expect(await s.userIdForToken(token)).toBe(userId);
      await s.revokeToken(token);
      expect(await s.userIdForToken(token)).toBeNull();
      expect(await s.userIdForToken("never-issued")).toBeNull();
    });

    it("inserts a meal once: a second insert with the same id is refused, not duplicated", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const m = meal(u);
      expect(await s.insertMeal(m)).toBe(true);
      expect(await s.insertMeal({ ...m, kcal: 1 })).toBe(false);
      expect((await s.getMeal(u, m.id))!.kcal).toBe(260);
    });

    it("scopes a meal read to its owner", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const b = (await s.upsertDeviceUser(device(), "en")).userId;
      const m = meal(a);
      await s.insertMeal(m);
      expect((await s.getMeal(a, m.id))?.id).toBe(m.id);
      // Indistinguishable from a meal that does not exist.
      expect(await s.getMeal(b, m.id)).toBeNull();
      expect(await s.updateMeal(b, m.id, { kcal: 1 })).toBeNull();
      expect((await s.getMeal(a, m.id))!.kcal).toBe(260);
    });

    it("round-trips a meal's recipe portions and clears them at the default count", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const m = meal(u);
      await s.insertMeal(m);
      expect((await s.updateMeal(u, m.id, { portions: { count: 4 } }))!.portions).toEqual({ count: 4 });
      expect((await s.getMeal(u, m.id))!.portions).toEqual({ count: 4 });
      expect((await s.updateMeal(u, m.id, { portions: null }))!.portions).toBeNull();
      expect((await s.getMeal(u, m.id))!.portions).toBeNull();
    });

    it("computes the health score at read, and recomputes it after an edit (#118)", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const m = meal(u);
      await s.insertMeal(m);
      const got = (await s.getMeal(u, m.id))!;
      // The fixture's numbers are all within band: base 6, five parts read, none past a threshold.
      expect(got.healthScore).not.toBeNull();
      expect(got.healthScore!.score).toBe(6);
      expect(got.healthScore!.parts.map((p) => p.factor))
        .toEqual(["protein", "fibre", "satfat", "sugar", "salt"]);
      // 3000mg on 260kcal is past the salt band's top: −2, and the score moves with the numbers.
      const updated = (await s.updateMeal(u, m.id, { sodium_mg: 3000 }))!;
      expect(updated.healthScore!.parts.find((p) => p.factor === "salt")!.points).toBe(-2);
      expect(updated.healthScore!.score).toBe(4);
    });

    it("swaps restrictions only from the list the caller read (calodex_app#4899)", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      expect(await s.swapRestrictions(u, [], ["ldl", "kidneys"])).toBe(true);
      expect(await s.swapRestrictions(u, [], ["vegan"])).toBe(false);
      expect(await s.swapRestrictions(u, ["ldl", "kidneys"], [])).toBe(true);
      expect((await s.getProfile(u))!.restrictions).toEqual([]);
    });

    it("personalises a part off the account's declared restrictions (#118)", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const m = meal(u, { verdicts: { weight: "good", ldl: "bad" } });
      await s.insertMeal(m);
      // Undeclared, the stored verdict does not reach the part — the band alone stands.
      expect((await s.getMeal(u, m.id))!.healthScore!.parts.find((p) => p.factor === "satfat")!.points).toBe(0);
      await s.patchProfile(u, { restrictions: ["ldl"] });
      const satfat = (await s.getMeal(u, m.id))!.healthScore!.parts.find((p) => p.factor === "satfat")!;
      expect(satfat.points).toBe(-2);
      expect(satfat.limit).toBe("ldl");
    });

    it("keeps the chat in order, scoped, newest page first", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const b = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.appendChat(a, [
        { role: "user", kind: "text", text: "hi", clientId: "phone-1", pendingId: "0b0a3f3e-2c3a-4d4e-9f1a-1c2d3e4f5a6b" },
        { role: "assistant", kind: "text", text: "hello" },
        { role: "user", kind: "photo", text: null },
      ]);
      await s.appendChat(b, [{ role: "user", kind: "text", text: "not yours" }]);

      const page = await s.chatBefore(a, null, 2);
      expect(page.map((m) => m.kind)).toEqual(["photo", "text"]); // newest first
      expect(page[0]!.seq).toBeGreaterThan(page[1]!.seq);
      const older = await s.chatBefore(a, page[1]!.seq, 2);
      expect(older.map((m) => m.text)).toEqual(["hi"]);
      expect(older[0]!.clientId).toBe("phone-1");
      // The proposal's id rides on the line too: it is what "was this proposal logged" reads.
      expect(older[0]!.pendingId).toBe("0b0a3f3e-2c3a-4d4e-9f1a-1c2d3e4f5a6b");
      expect(page[1]!.clientId).toBeNull();
      expect(await s.chatBefore(b, null, 10)).toHaveLength(1);
      expect((await s.chatBefore(b, null, 10))[0]!.userId).toBe(b);
      // A page is a copy. Mutating it must not reach the store — Postgres could never do that.
      page[0]!.text = "tampered";
      expect((await s.chatBefore(a, null, 1))[0]!.text).toBeNull();
    });

    describe("a reply's quoted line (calodex#1510)", () => {
      it("is read back with the reply, and never across accounts", async () => {
        const s = await open();
        const user = async () => (await s.upsertDeviceUser(device(), "en")).userId;
        const [u, other] = [await user(), await user()];
        await s.appendChat(u, [{ role: "assistant", kind: "text", text: "Try skyr." }]);
        const quoted = (await s.chatBefore(u, null, 1))[0]!;
        await s.appendChat(u, [{ role: "user", kind: "text", text: "how much?", replyTo: quoted.id }]);
        expect((await s.chatBefore(u, null, 1))[0]!.quote).toEqual({ lineId: quoted.id, role: "assistant", text: "Try skyr." });

        // Even a row that names another account's line reads as a plain one.
        await s.appendChat(other, [{ role: "user", kind: "text", text: "peek", replyTo: quoted.id }]);
        expect((await s.chatBefore(other, null, 1))[0]!.quote).toBeUndefined();

        await s.deleteLine(u, quoted.id);
        expect((await s.chatBefore(u, null, 1))[0]!.quote).toBeUndefined();
      });
    });

    describe("held messages", () => {
      const user = async () => (await (await open()).upsertDeviceUser(device(), "en")).userId;
      const hold = (clientId: string, over: Record<string, unknown> = {}) => ({
        clientId, text: `held ${clientId}`, capturedAt: "2026-08-01T12:30:00.000Z", timezone: "Europe/Berlin",
        maxActive: 2, ...over,
      });

      it("holds once per client id, writes the user's line once, and reserves eight thread positions", async () => {
        const s = await open();
        const u = await user();
        const other = await user();
        const first = await s.holdMessage(u, hold("h1"));
        expect(first).not.toBe("cap");
        if (first === "cap") throw new Error("cap");
        expect(first.state).toBe("held");
        expect(first.answerSeqs).toHaveLength(8);
        expect(Math.min(...first.answerSeqs)).toBeGreaterThan(first.lineSeq);

        const correction = await s.holdMessage(u, hold("hc", { focusMealId: crypto.randomUUID(), focusMealNote: true, maxActive: 3 }));
        if (correction === "cap") throw new Error("cap");
        expect(correction.focusMealNote).toBe(true);

        const again = await s.holdMessage(u, hold("h1", { text: "a replay may differ on the wire" }));
        expect(again).not.toBe("cap");
        if (again === "cap") throw new Error("cap");
        expect(again.clientId).toBe("h1");
        const lines = await s.chatBefore(u, null, 10);
        const own = lines.filter((m) => m.clientId === "h1");
        expect(own).toHaveLength(1);
        expect(own[0]!.seq).toBe(first.lineSeq);
        expect(own[0]!.text).toBe("held h1");
        expect(own[0]!.heldState).toBe("held");
        expect(await s.getHeldMessage(other, "h1")).toBeNull();
      });

      it("counts active held messages against the cap and stores nothing past it", async () => {
        const s = await open();
        const u = await user();
        expect(await s.holdMessage(u, hold("h1"))).not.toBe("cap");
        expect(await s.holdMessage(u, hold("h2"))).not.toBe("cap");
        expect(await s.holdMessage(u, hold("h3"))).toBe("cap");
        expect((await s.chatBefore(u, null, 10)).filter((m) => m.clientId === "h3")).toHaveLength(0);
        expect(await s.getHeldMessage(u, "h3")).toBeNull();
      });

      it("releases once under a race, oldest first, and only after the previous one settled", async () => {
        const s = await open();
        const u = await user();
        await s.holdMessage(u, hold("h1"));
        await s.holdMessage(u, hold("h2"));

        const race = await Promise.all([s.releaseNextHeldMessage(u), s.releaseNextHeldMessage(u)]);
        expect(race.filter((r) => r !== "busy" && r !== null)).toHaveLength(1);
        const first = race.find((r) => typeof r === "object" && r !== null);
        if (first === undefined) throw new Error("no release");
        expect(first.clientId).toBe("h1");
        expect(first.state).toBe("released");
        expect(await s.releaseNextHeldMessage(u)).toBe("busy");

        expect(await s.settleHeldMessage(u, "h1", "answered")).toBe(true);
        const second = await s.releaseNextHeldMessage(u);
        expect(second).not.toBe("busy");
        if (!second || second === "busy") throw new Error("no second release");
        expect(second.clientId).toBe("h2");
      });

      it("writes the answer in the reserved positions, under its own message and before later lines", async () => {
        const s = await open();
        const u = await user();
        const held = await s.holdMessage(u, hold("h1"));
        if (held === "cap") throw new Error("cap");
        await s.appendChat(u, [{ role: "user", kind: "text", text: "live after it" }]);
        expect(await s.releaseNextHeldMessage(u)).not.toBe("busy");
        const pendingId = crypto.randomUUID();
        await s.putPending({
          id: pendingId, userId: u, analysis: meal(u), date: "2026-08-01", expiresAt: Date.now() + 600_000,
          capturedAt: "2026-08-01T12:30:00.000Z", heldClientId: "h1",
        });
        expect(await s.writeHeldAnswer(u, "h1", { pendingId, mealId: null, intent: "meal", analysisId: "42" }, [
          { role: "assistant", kind: "text", text: "answer one", speaker: "gabie" },
          { role: "assistant", kind: "text", text: "answer two", speaker: "gabie" },
        ])).toBe(true);

        const thread = (await s.chatBefore(u, null, 10)).reverse();
        expect(thread.map((m) => m.text)).toEqual(["held h1", "answer one", "answer two", "live after it"]);
        expect(thread[0]!.pendingId).toBe(pendingId);
        expect(thread[0]!.intent).toBe("meal");
        expect(thread[0]!.analysisId).toBe("42");
        expect(thread[1]!.seq).toBe(held.answerSeqs[0]!);
        expect(thread[2]!.seq).toBe(held.answerSeqs[1]!);
        const beforeSecondAnswer = await s.chatBefore(u, thread[2]!.seq, 10);
        expect(beforeSecondAnswer.reverse().map((m) => m.text)).toEqual(["held h1", "answer one"]);
        // The answer and the terminal state are one write: a worker cannot die between them and
        // leave a visible answer on a row still marked as running. The words are no longer needed
        // in the held row once that answer stands: the thread line is their one copy.
        expect((await s.getHeldMessage(u, "h1"))!).toMatchObject({ state: "answered", text: "" });
        // The delete API may have read the line before the answer patched it. The store write
        // itself therefore drops an offer this held message made, or a delete in that race would
        // leave a confirmable card with no line behind it.
        expect(await s.getPending(u, pendingId)).not.toBeNull();
        expect(await s.deleteLine(u, thread[0]!.id)).toBe(true);
        expect(await s.getPending(u, pendingId)).toBeNull();
      });

      it("clears the words when the row settles or its line is deleted, in every state", async () => {
        const s = await open();
        const u = await user();
        const lineOf = async (clientId: string) =>
          (await s.chatBefore(u, null, 30)).find((m) => m.clientId === clientId)?.id;

        await s.holdMessage(u, hold("answered"));
        expect(await s.releaseNextHeldMessage(u)).not.toBe("busy");
        expect(await s.settleHeldMessage(u, "answered", "answered")).toBe(true);
        expect((await s.getHeldMessage(u, "answered"))?.text).toBe("");

        await s.holdMessage(u, hold("failed"));
        expect(await s.releaseNextHeldMessage(u)).not.toBe("busy");
        expect(await s.settleHeldMessage(u, "failed", "failed")).toBe(true);
        expect((await s.getHeldMessage(u, "failed"))).toMatchObject({ state: "failed", text: "" });
        expect(await s.deleteLine(u, (await lineOf("failed"))!)).toBe(true);
        expect((await s.getHeldMessage(u, "failed"))).toMatchObject({ state: "failed", text: "" });

        await s.holdMessage(u, hold("running"));
        expect(await s.releaseNextHeldMessage(u)).not.toBe("busy");
        expect(await s.deleteLine(u, (await lineOf("running"))!)).toBe(true);
        expect((await s.getHeldMessage(u, "running"))).toMatchObject({ state: "removed", text: "" });

        await s.holdMessage(u, hold("waiting"));
        expect(await s.deleteLine(u, (await lineOf("waiting"))!)).toBe(true);
        expect((await s.getHeldMessage(u, "waiting"))).toMatchObject({ state: "removed", text: "" });
      });

      it("names the holders whose access is live, in one read", async () => {
        const s = await open();
        const unpaid = await user();
        const subscribed = await user();
        const lifetime = await user();
        const freeWeek = await user();
        const banked = await user();
        const lapsed = await user();
        const answered = await user();
        for (const u of [unpaid, subscribed, lifetime, freeWeek, banked, lapsed, answered]) {
          expect(await s.holdMessage(u, { clientId: `scan-${u}`, text: "scan", maxActive: 1 })).not.toBe("cap");
        }

        const now = Date.now();
        const iso = (ms: number) => new Date(ms).toISOString();
        expect(await s.putEntitlement(subscribed, { expiresAt: iso(now + 86_400_000), productId: "monthly", eventAt: iso(now) })).toBe(true);
        expect(await s.putEntitlement(lifetime, { lifetimeProductId: "lifetime", productId: "lifetime", eventAt: iso(now) })).toBe(true);
        expect(await s.putEntitlement(lapsed, { expiresAt: iso(now - 1_000), productId: "monthly", eventAt: iso(now) })).toBe(true);
        expect(await s.putEntitlement(answered, { expiresAt: iso(now + 86_400_000), productId: "monthly", eventAt: iso(now) })).toBe(true);
        expect(await s.releaseNextHeldMessage(answered)).not.toBe("busy");
        expect(await s.settleHeldMessage(answered, `scan-${answered}`, "answered")).toBe(true);

        // The dated week is access without a purchase record, and the scan must read it too.
        expect(await s.redeemReferral(freeWeek, (await s.referralOf(subscribed))!.code, 7)).toBe("ok");

        // A reward banked behind a subscription becomes access when the lapse folds it: the query
        // cannot stop at `entitlement_expires_at` or it misses exactly the holder a grant was for.
        expect(await s.putEntitlement(banked, { expiresAt: iso(now + 30 * 86_400_000), productId: "monthly", eventAt: iso(now - 40_000) })).toBe(true);
        const bankedFriend = await user();
        expect(await s.redeemReferral(bankedFriend, (await s.referralOf(banked))!.code, 7)).toBe("ok");
        expect(await s.grantReferralWeek(bankedFriend, iso(now + 2_000), 7, `scan-tx-${RUN}`, "")).toBe(true);
        expect(await s.putEntitlement(banked, { expiresAt: iso(now - 2_000), productId: "monthly", eventAt: iso(now + 3_000) })).toBe(true);

        // Postgres persists across the whole contract suite, and this read is deliberately cross-account:
        // exact equality would measure other tests' fixtures, not access. Inclusion is the assertion —
        // the entitled holders are there, and the three without live access are not.
        const accessible = await s.accessibleHeldAccounts(now + 500);
        for (const u of [subscribed, lifetime, freeWeek, banked]) expect(accessible).toContain(u);
        for (const u of [unpaid, lapsed, answered]) expect(accessible).not.toContain(u);
      });

      it("follows the transition table and no other move", async () => {
        const s = await open();
        const u = await user();
        await s.holdMessage(u, hold("h1"));
        expect(await s.settleHeldMessage(u, "h1", "answered")).toBe(false);
        expect((await s.getHeldMessage(u, "h1"))!.state).toBe("held");
        expect(await s.removeHeldMessage(u, "h1")).toBe(true);
        expect((await s.getHeldMessage(u, "h1"))!.state).toBe("removed");
        expect(await s.removeHeldMessage(u, "h1")).toBe(false);
        expect(await s.releaseNextHeldMessage(u)).toBeNull();

        await s.holdMessage(u, hold("h2"));
        expect(await s.releaseNextHeldMessage(u)).not.toBe("busy");
        expect(await s.removeHeldMessage(u, "h2")).toBe(true);
        expect((await s.getHeldMessage(u, "h2"))!.state).toBe("removed");
        expect(await s.settleHeldMessage(u, "h2", "failed")).toBe(false);

        await s.holdMessage(u, hold("h2b"));
        expect(await s.releaseNextHeldMessage(u)).not.toBe("busy");
        expect(await s.settleHeldMessage(u, "h2b", "failed")).toBe(true);
        expect((await s.chatBefore(u, null, 10)).find((m) => m.clientId === "h2b")?.heldState).toBe("failed");
        expect(await s.settleHeldMessage(u, "h2b", "answered")).toBe(false);
      });

      it("moves with a merge, goes with account deletion, and never reads across users", async () => {
        const s = await open();
        const anon = await user();
        const real = await user();
        await s.holdMessage(anon, hold("h1"));
        expect(await s.mergeUsers(anon, real)).not.toBe("gone");
        expect((await s.getHeldMessage(real, "h1"))?.text).toBe("held h1");
        expect(await s.getHeldMessage(anon, "h1")).toBeNull();
        await s.deleteUser(real);
        expect(await s.getHeldMessage(real, "h1")).toBeNull();
      });
    });

    it("keeps who spoke an assistant line, and Calodex is the default", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.appendChat(u, [
        { role: "assistant", kind: "text", text: "Hi, I'm Gabie.", speaker: "gabie" },
        { role: "assistant", kind: "text", text: "Logged." },
        { role: "user", kind: "text", text: "thanks" },
      ]);
      expect((await s.chatBefore(u, null, 3)).map((m) => m.speaker)).toEqual([null, null, "gabie"]);
    });

    // #486. Nullable and never invented: a line no router read has no intent, and a line code wrote
    // has no model — so "null" means "nothing produced this", never "we forgot".
    it("keeps how a line was produced: the router's intent on the words, the model on the reply", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.appendChat(u, [
        { role: "user", kind: "text", text: "how is my week?", intent: "answer" },
        { role: "assistant", kind: "text", text: "Fine.", speaker: "gabie", model: "x-ai/grok-4.6" },
        { role: "assistant", kind: "text", text: "Logged." },
        { role: "user", kind: "text", text: "thanks" },
      ]);
      const lines = (await s.chatBefore(u, null, 4)).reverse();
      expect(lines.map((m) => [m.intent, m.model])).toEqual([
        ["answer", null], [null, "x-ai/grok-4.6"], [null, null], [null, null],
      ]);
    });

    // #525. The line that opened a charged turn names the analysis that paid for it, and the cost
    // is read back through that id — scoped, so another account's analysis is never a row here, and
    // a refunded one is simply absent rather than a zero.
    it("links the line that opened a charged turn to its analysis, and reads the cost through it", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const b = (await s.upsertDeviceUser(device(), "en")).userId;
      const typed = await s.recordAnalysis(a, RUN_DATE, "text");
      const snapped = await s.recordAnalysis(a, RUN_DATE, "photo");
      const refunded = await s.recordAnalysis(a, RUN_DATE, "photo");
      const theirs = await s.recordAnalysis(b, RUN_DATE, "text");
      await s.addCost(a, typed, 0.25);
      await s.addCost(a, snapped, 0.5);
      await s.addCost(a, snapped, null);
      expect(await s.undoAnalysis(a, refunded)).toBe(true);
      await s.appendChat(a, [
        { role: "user", kind: "text", text: "how is my week?", analysisId: typed },
        { role: "assistant", kind: "text", text: "Fine." },
        { role: "user", kind: "photo", text: null, analysisId: snapped },
        { role: "user", kind: "text", text: "typed during onboarding" },
      ]);
      const lines = (await s.chatBefore(a, null, 4)).reverse();
      expect(lines.map((m) => m.analysisId)).toEqual([typed, null, snapped, null]);

      const costs = await s.analysisCosts(a, [typed, snapped, refunded, theirs]);
      expect(costs.sort((x, y) => Number(x.id) - Number(y.id))).toEqual([
        { id: typed, costUsd: 0.25, unpricedCalls: 0 },
        { id: snapped, costUsd: 0.5, unpricedCalls: 1 },
      ]);
      expect(await s.analysisCosts(b, [typed])).toEqual([]);
      expect(await s.analysisCosts(a, [])).toEqual([]);
    });

    // #602. ONE ROW PER PROVIDER CALL — the call's metrics and never its content, scoped to the
    // account whose turn made it. Moved by a merge, erased with the account, and a refund drops
    // the analysis link rather than the row: the call happened whether or not it stayed billed.
    const llmCall = (over: Partial<LlmCall> = {}): LlmCall => ({
      analysisId: null, kind: "photo",
      modelRequested: "qwen/qwen3-vl-235b-a22b-instruct",
      modelServed: "qwen/qwen3-vl-235b-a22b-instruct", provider: "deepinfra",
      promptTokens: 1200, completionTokens: 400, reasoningTokens: 0,
      costUsd: 0.0014, msFirstByte: 8200, msFirstItem: 9100, msTotal: 33000,
      status: "ok", attempt: 0, fallbackUsed: false,
      generationId: "gen-abc", images: 1, imageBytes: 2_000_000, errorBody: null, ...over,
    });

    it("keeps one metrics row per provider call, scoped to the account that made it", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const b = (await s.upsertDeviceUser(device(), "en")).userId;
      const analysisId = await s.recordAnalysis(a, RUN_DATE, "photo");
      expect(await s.recordLlmCall(a, llmCall({ analysisId }))).toBe(true);
      // A failed call is a row too — the status is its whole reason for being, and (#3435) the
      // provider's own words, kept truncated and scrubbed, are the diagnosis that status cannot be.
      expect(await s.recordLlmCall(a, llmCall({
        analysisId, attempt: 1, status: "http_402",
        errorBody: '{"error":{"message":"Insufficient credits"}}',
        modelServed: null, provider: null, promptTokens: null, completionTokens: null,
        reasoningTokens: null, costUsd: null, generationId: null,
      }))).toBe(true);
      // A call nobody was charged for — the link is nullable by design.
      expect(await s.recordLlmCall(a, llmCall({ kind: "coach" }))).toBe(true);
      expect(await s.recordLlmCall(b, llmCall({ kind: "route" }))).toBe(true);

      const rows = await s.llmCalls(a);
      expect(rows.length).toBe(3);
      expect(rows[0]).toMatchObject({
        analysisId, kind: "photo",
        modelRequested: "qwen/qwen3-vl-235b-a22b-instruct",
        modelServed: "qwen/qwen3-vl-235b-a22b-instruct", provider: "deepinfra",
        promptTokens: 1200, completionTokens: 400, reasoningTokens: 0,
        costUsd: 0.0014, msFirstByte: 8200, msFirstItem: 9100, msTotal: 33000,
        status: "ok", attempt: 0, fallbackUsed: false,
        generationId: "gen-abc", images: 1, imageBytes: 2_000_000,
      });
      expect(rows[1]).toMatchObject({
        status: "http_402", attempt: 1, modelServed: null,
        errorBody: '{"error":{"message":"Insufficient credits"}}',
      });
      expect(rows[2]).toMatchObject({ kind: "coach", analysisId: null });
      // Scoped: b's row is never one of a's.
      expect((await s.llmCalls(b)).map((r) => r.kind)).toEqual(["route"]);
    });

    it("moves an account's call rows on merge, drops the link — not the row — on refund", async () => {
      const s = await open();
      const anon = (await s.upsertDeviceUser(device(), "en")).userId;
      const real = (await s.upsertDeviceUser(device(), "en")).userId;
      const analysisId = await s.recordAnalysis(anon, RUN_DATE, "photo");
      await s.recordLlmCall(anon, llmCall({ analysisId }));
      await s.recordLlmCall(anon, llmCall({ kind: "route", attempt: 0 }));
      await s.mergeUsers(anon, real);
      expect((await s.llmCalls(real)).length).toBe(2);
      expect(await s.llmCalls(anon)).toEqual([]);

      // `undoAnalysis` deletes the analysis row; the call it paid for still happened.
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const refunded = await s.recordAnalysis(u, RUN_DATE, "photo");
      await s.recordLlmCall(u, llmCall({ analysisId: refunded }));
      expect(await s.undoAnalysis(u, refunded)).toBe(true);
      const after = await s.llmCalls(u);
      expect(after.length).toBe(1);
      expect(after[0]!.analysisId).toBeNull();
    });

    it("erases an account's call rows with the account", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      await s.recordLlmCall(userId, llmCall());
      await s.deleteUser(userId);
      expect(await s.llmCalls(userId)).toEqual([]);
    });

    // ieat-app#3422. The model's own answer, kept per analysis: llm_calls is metrics and never
    // content; this row IS the content. Scoped like the calls, moved by a merge, erased with the
    // account. The meal link is written when the turn's meal lands, and a refund drops the
    // analysis link rather than the row — the answer was given whether or not it stayed billed.
    const recognition = (analysisId: string, over: Partial<RecognitionWrite> = {}): RecognitionWrite => ({
      analysisId, model: "qwen/qwen3-vl-235b-a22b-instruct", promptKey: "analysis",
      promptVersion: 3, raw: `{"isFood":true,"items":[{"name":"Rice","grams":200}]}`,
      items: [{ name: "Rice", grams: 200, name_en: "rice" }], kcal: 260,
      ...over,
    });

    it("stores the recognizer's raw answer per analysis, then links it to the meal it made", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const analysisId = await s.recordAnalysis(a, RUN_DATE, "photo");
      expect(await s.recordRecognition(a, recognition(analysisId))).toBe(true);

      const mine = (await s.adminRecognitions({})).filter((r) => r.userId === a);
      expect(mine.length).toBe(1);
      expect(mine[0]).toMatchObject({
        analysisId, mealId: null, model: "qwen/qwen3-vl-235b-a22b-instruct",
        promptKey: "analysis", promptVersion: 3, kcal: 260, meal: null,
      });
      // The list stays light — the raw text and the parsed items belong to the detail read.
      expect("raw" in mine[0]!).toBe(false);
      expect("items" in mine[0]!).toBe(false);
      const detail = await s.adminRecognition(mine[0]!.id);
      expect(detail).toMatchObject({
        raw: `{"isFood":true,"items":[{"name":"Rice","grams":200}]}`,
        items: [{ name: "Rice", grams: 200, name_en: "rice" }],
      });

      // The meal lands after the read: the link is written then, and the detail gains it.
      const m = meal(a);
      await s.insertMeal(m);
      expect(await s.attachRecognitionMeal(a, analysisId, m.id)).toBe(true);
      const linked = await s.adminRecognition(mine[0]!.id);
      expect(linked?.mealId).toBe(m.id);
      expect(linked?.meal).toMatchObject({ date: "2026-08-01", kcal: 260, corrected: false, photos: 0 });
    });

    it("scopes the attach: another account's analysis id links nothing", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const b = (await s.upsertDeviceUser(device(), "en")).userId;
      const analysisId = await s.recordAnalysis(a, RUN_DATE, "photo");
      await s.recordRecognition(a, recognition(analysisId));
      const m = meal(b);
      await s.insertMeal(m);
      // b holds a's analysis id and names its own meal: the row must still be a's to touch.
      expect(await s.attachRecognitionMeal(b, analysisId, m.id)).toBe(false);
      const mine = (await s.adminRecognitions({})).filter((r) => r.userId === a);
      expect(mine[0]!.mealId).toBeNull();
    });

    it("filters the admin list by time and model, newest first", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const one = await s.recordAnalysis(a, RUN_DATE, "photo");
      const two = await s.recordAnalysis(a, RUN_DATE, "photo");
      await s.recordRecognition(a, recognition(one, { model: "old/model" }));
      await s.recordRecognition(a, recognition(two, { model: "new/model" }));

      const all = (await s.adminRecognitions({})).filter((r) => r.userId === a);
      expect(all.map((r) => r.model)).toEqual(["new/model", "old/model"]);
      expect((await s.adminRecognitions({ model: "old/model" })).filter((r) => r.userId === a).map((r) => r.model)).toEqual(["old/model"]);
      // A free-text match: the admin types a piece of the served id ("qwen"), never the whole.
      expect((await s.adminRecognitions({ model: "model" })).filter((r) => r.userId === a).length).toBe(2);
      expect((await s.adminRecognitions({ model: "old" })).filter((r) => r.userId === a).map((r) => r.model)).toEqual(["old/model"]);
      const later = await s.adminRecognitions({ from: new Date(Date.now() + 86_400_000) });
      expect(later.filter((r) => r.userId === a)).toEqual([]);

      // The meal's photo_compression bounds the filter; a read with no meal carries no
      // coefficient and never matches either side.
      const m = meal(a, { photo_compression: 0.5 });
      await s.insertMeal(m);
      await s.attachRecognitionMeal(a, one, m.id);
      const atMin = (await s.adminRecognitions({ compressionMin: 0.8 })).filter((r) => r.userId === a);
      expect(atMin.map((r) => r.model)).toEqual([]);
      const atMax = (await s.adminRecognitions({ compressionMax: 0.8 })).filter((r) => r.userId === a);
      expect(atMax.map((r) => r.model)).toEqual(["old/model"]);
    });

    it("writes a recognition only against a charge that is THEIRS", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const b = (await s.upsertDeviceUser(device(), "en")).userId;
      const analysisId = await s.recordAnalysis(a, RUN_DATE, "photo");
      // b holds a's analysis id — a foreign key proves it exists, not whose it is.
      expect(await s.recordRecognition(b, recognition(analysisId))).toBe(false);
      expect((await s.adminRecognitions({})).filter((r) => r.analysisId === analysisId)).toEqual([]);
      expect(await s.recordRecognition(b, recognition("999999999"))).toBe(false);
    });

    it("keeps ONE row per analysis — a retried job's second read replaces the first", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const analysisId = await s.recordAnalysis(a, RUN_DATE, "photo");
      await s.recordRecognition(a, recognition(analysisId, { raw: `{"isFood":false}`, kcal: 90 }));
      // The retry re-read under the charge it kept: the newest resolved answer is the row.
      expect(await s.recordRecognition(a, recognition(analysisId))).toBe(true);
      const mine = (await s.adminRecognitions({})).filter((r) => r.userId === a);
      expect(mine.length).toBe(1);
      expect(mine[0]!.kcal).toBe(260);
      // And the meal lands on the ONE row, deterministically.
      const m = meal(a);
      await s.insertMeal(m);
      expect(await s.attachRecognitionMeal(a, analysisId, m.id)).toBe(true);
      expect((await s.adminRecognition(mine[0]!.id))?.mealId).toBe(m.id);
      // `on delete set null`: the meal going away drops the link, never the read.
      await s.deleteMeal(a, m.id);
      const after = await s.adminRecognition(mine[0]!.id);
      expect(after?.mealId).toBeNull();
      expect(after?.meal).toBeNull();
    });

    it("moves the rows on merge, drops the analysis link — not the row — on refund, erases with the account", async () => {
      const s = await open();
      const anon = (await s.upsertDeviceUser(device(), "en")).userId;
      const real = (await s.upsertDeviceUser(device(), "en")).userId;
      const analysisId = await s.recordAnalysis(anon, RUN_DATE, "photo");
      await s.recordRecognition(anon, recognition(analysisId));
      await s.mergeUsers(anon, real);
      expect((await s.adminRecognitions({})).filter((r) => r.userId === real).length).toBe(1);

      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const refunded = await s.recordAnalysis(u, RUN_DATE, "photo");
      await s.recordRecognition(u, recognition(refunded));
      const rowId = (await s.adminRecognitions({})).find((r) => r.userId === u)!.id;
      expect(await s.undoAnalysis(u, refunded)).toBe(true);
      expect((await s.adminRecognition(rowId))?.analysisId).toBeNull();

      await s.deleteUser(u);
      expect(await s.adminRecognition(rowId)).toBeNull();
    });

    // #708. A billed turn is claimed by the phone's id for it before anything runs, so a request
    // that reached the server and lost its answer is replayed from what it settled, never re-run.
    it("claims a turn once per account and hands back what it settled", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const b = (await s.upsertDeviceUser(device(), "en")).userId;
      const id = crypto.randomUUID();
      expect(await s.claimTurn(a, id)).toBe(true);
      expect(await s.claimTurn(a, id)).toBe(false);
      // Scoped: the same id on another account is that account's own turn.
      expect(await s.claimTurn(b, id)).toBe(true);
      expect((await s.getTurn(a, id))?.outcome).toBeNull();
      await s.settleTurn(a, id, { kind: "logged", mealId: "m1" });
      expect((await s.getTurn(a, id))?.outcome).toEqual({ kind: "logged", mealId: "m1" });
      expect((await s.getTurn(b, id))?.outcome).toBeNull();
      expect(await s.getTurn(a, crypto.randomUUID())).toBeNull();
    });

    it("forgets an old turn's answer and keeps its claim", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const id = crypto.randomUUID();
      await s.claimTurn(a, id);
      await s.settleTurn(a, id, { kind: "answered", text: "Fine." });
      const claimedAt = (await s.getTurn(a, id))!.claimedAt;
      expect(Math.abs(claimedAt - Date.now())).toBeLessThan(60_000);
      await s.forgetTurnOutcomes(claimedAt - 1_000);
      expect((await s.getTurn(a, id))?.outcome).toEqual({ kind: "answered", text: "Fine." });
      expect(await s.forgetTurnOutcomes(claimedAt + 1_000)).toBeGreaterThanOrEqual(1);
      expect((await s.getTurn(a, id))?.outcome).toBeNull();
      // The claim outlives its answer: a replay then is an unknown, never a second run.
      expect(await s.claimTurn(a, id)).toBe(false);
    });

    it("moves turns with a merge, and a turn goes with its account", async () => {
      const s = await open();
      const anon = (await s.upsertDeviceUser(device(), "en")).userId;
      const real = (await s.upsertDeviceUser(device(), "en")).userId;
      const id = crypto.randomUUID();
      const both = crypto.randomUUID();
      await s.claimTurn(anon, id);
      await s.settleTurn(anon, id, { kind: "logged", mealId: "m1" });
      // The same id on both sides cannot happen from one phone, and must not fail a sign-in if it does.
      await s.claimTurn(anon, both);
      await s.claimTurn(real, both);
      await s.settleTurn(real, both, { kind: "answered", text: "theirs" });
      await s.mergeUsers(anon, real);
      expect((await s.getTurn(real, id))?.outcome).toEqual({ kind: "logged", mealId: "m1" });
      expect(await s.claimTurn(real, id)).toBe(false);
      expect((await s.getTurn(real, both))?.outcome).toEqual({ kind: "answered", text: "theirs" });
      await s.deleteUser(real);
      expect(await s.getTurn(real, id)).toBeNull();
    });

    it("sweeps expired proposals, which carry the user's words", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const live = { id: crypto.randomUUID(), userId: u, analysis: meal(u), date: "2026-08-01", expiresAt: Date.now() + 60_000 };
      const dead = { ...live, id: crypto.randomUUID(), expiresAt: Date.now() - 1_000 };
      await s.putPending(live);
      await s.putPending(dead);
      expect(await s.pruneExpiredPendings()).toBeGreaterThanOrEqual(1);
      expect((await s.getPending(u, live.id))?.id).toBe(live.id);
      expect(await s.pruneExpiredPendings()).toBe(0);
    });

    it("a read never deletes an expired proposal (#2695)", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const dead = { id: crypto.randomUUID(), userId: u, analysis: meal(u), date: "2026-08-01", expiresAt: Date.now() - 1_000 };
      await s.putPending(dead);
      expect(await s.getPending(u, dead.id)).toBeNull();
      expect(await s.pruneExpiredPendings()).toBeGreaterThanOrEqual(1);
    });

    it("moves a live proposal's day as a column write, leaving an amended analysis alone (#2695)", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const other = (await s.upsertDeviceUser(device(), "en")).userId;
      const p = { id: crypto.randomUUID(), userId: u, analysis: meal(u), date: "2026-08-01", expiresAt: Date.now() + 60_000 };
      await s.putPending(p);
      await s.updatePending(u, { ...p, analysis: meal(u, { kcal: 999 }) });
      expect(await s.setPendingDate(other, p.id, "2026-07-31")).toBe(false);
      expect(await s.setPendingDate(u, p.id, "2026-07-31")).toBe(true);
      const got = (await s.getPending(u, p.id))!;
      expect([got.date, got.analysis.kcal]).toEqual(["2026-07-31", 999]);
      const dead = { ...p, id: crypto.randomUUID(), expiresAt: Date.now() - 1_000 };
      await s.putPending(dead);
      expect(await s.setPendingDate(u, dead.id, "2026-07-30")).toBe(false);
    });

    it("a meal write from a stale read is a conflict and changes nothing (#2695)", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const other = (await s.upsertDeviceUser(device(), "en")).userId;
      const m = meal(u);
      await s.insertMeal(m);
      const read = (await s.getMealVersioned(u, m.id))!;
      expect(await s.getMealVersioned(other, m.id)).toBeNull();
      expect(await s.updateMealIfVersion(u, m.id, { kcal: 111 }, read.version)).toMatchObject({ kcal: 111 });
      expect(await s.updateMealIfVersion(u, m.id, { kcal: 222 }, read.version)).toBe("conflict");
      // The day read carries it, one higher than before the write (calodex_app#4899).
      expect((await s.mealsForDate(u, m.date)).find((x) => x.id === m.id)!.version).toBe(read.version + 1);
      expect((await s.getMeal(u, m.id))!.kcal).toBe(111);
      // A number-changing write moves the version, the unconditional one included.
      const mid = (await s.getMealVersioned(u, m.id))!.version;
      await s.updateMeal(u, m.id, { kcal: 333 });
      expect((await s.getMealVersioned(u, m.id))!.version).toBe(mid + 1);
      expect(await s.updateMealIfVersion(other, m.id, { kcal: 1 }, mid + 1)).toBeNull();
    });

    it("refuses a proposal for a meal that is already logged under its id, and only for that account (#2695)", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const other = (await s.upsertDeviceUser(device(), "en")).userId;
      const m = meal(u);
      await s.insertMeal(m);
      await s.putPending({ id: m.id, userId: u, analysis: meal(u), date: "2026-08-01", expiresAt: Date.now() + 60_000 });
      expect(await s.getPending(u, m.id)).toBeNull();
      expect(await s.pendingsFor(u)).toEqual([]);
      // The guard looks at the account's own meals only.
      await s.putPending({ id: m.id, userId: other, analysis: meal(other), date: "2026-08-01", expiresAt: Date.now() + 60_000 });
      expect((await s.getPending(other, m.id))?.id).toBe(m.id);
    });

    it("reads meal mirror rows scoped, inclusive, and in date and id order", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const other = (await s.upsertDeviceUser(device(), "en")).userId;
      const ids = [crypto.randomUUID(), crypto.randomUUID()].sort();
      const first = meal(u, {
        id: ids[0]!, date: "2026-08-02", ts: "2026-08-02T08:00:00.000Z", logged_zone: "Europe/Berlin",
      });
      const second = meal(u, {
        id: ids[1]!, date: "2026-08-02", ts: "2026-08-02T09:00:00.000Z", logged_zone: "Europe/Berlin",
      });
      const oldest = meal(u, { date: "2026-08-01", ts: "2026-08-01T09:00:00.000Z" });
      await s.insertMeal(second);
      await s.insertMeal(first);
      await s.insertMeal(oldest);
      await s.insertMeal(meal(u, { date: "2026-07-31" }));
      await s.insertMeal(meal(u, { date: "2026-08-03" }));
      await s.insertMeal(meal(other, { date: "2026-08-02" }));

      const rows = await s.mealMirrorRows(u, "2026-08-01", "2026-08-02");
      expect(rows.map((r) => [r.date, r.id])).toEqual([
        ["2026-08-01", oldest.id],
        ["2026-08-02", first.id],
        ["2026-08-02", second.id],
      ]);
      expect(Object.keys(rows[1]!).sort()).toEqual([
        "carbs_g", "date", "fat_g", "fiber_g", "id", "kcal", "logged_zone", "protein_g", "satfat_g", "sodium_mg", "sugar_g", "ts", "version",
      ].sort());
      expect(rows[1]).toMatchObject({
        version: 0, ts: first.ts, logged_zone: "Europe/Berlin", kcal: first.kcal, protein_g: first.protein_g,
        carbs_g: first.carbs_g, fat_g: first.fat_g, satfat_g: first.satfat_g, fiber_g: first.fiber_g,
        sugar_g: first.sugar_g, sodium_mg: first.sodium_mg,
      });
    });

    it("moves a meal's version only on a write that changes the numbers (#2695)", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const m = meal(u);
      await s.insertMeal(m);
      const v0 = (await s.getMealVersioned(u, m.id))!.version;
      await s.updateMeal(u, m.id, { date: "2026-07-01" });
      await s.updateMeal(u, m.id, { question: null });
      expect((await s.getMealVersioned(u, m.id))!.version).toBe(v0);
      expect((await s.mealMirrorRows(u, "2026-07-01", "2026-07-01")).find((r) => r.id === m.id)).toMatchObject({ date: "2026-07-01", version: v0 });
      expect(await s.updateMealIfVersion(u, m.id, { kcal: 5 }, v0)).toMatchObject({ kcal: 5 });
      expect((await s.getMealVersioned(u, m.id))!.version).toBe(v0 + 1);
    });

    it("answers a conflict for an empty patch at a stale version, and null for a malformed id (#2695)", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const m = meal(u);
      await s.insertMeal(m);
      const v0 = (await s.getMealVersioned(u, m.id))!.version;
      await s.updateMeal(u, m.id, { kcal: 9 });
      expect(await s.updateMealIfVersion(u, m.id, {}, v0)).toBe("conflict");
      expect(await s.updateMealIfVersion(u, m.id, {}, v0 + 1)).toMatchObject({ kcal: 9 });
      expect(await s.updateMealIfVersion(u, "not-a-uuid", { kcal: 1 }, 0)).toBeNull();
      expect(await s.getMealVersioned(u, "not-a-uuid")).toBeNull();
    });

    it("updatePending never writes the day, and refuses an expired row (#2695)", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const p = { id: crypto.randomUUID(), userId: u, analysis: meal(u), date: "2026-08-01", expiresAt: Date.now() + 60_000 };
      await s.putPending(p);
      expect(await s.updatePending(u, { ...p, date: "1999-01-01", analysis: meal(u, { kcal: 42 }) })).toBe(true);
      const got = (await s.getPending(u, p.id))!;
      expect([got.date, got.analysis.kcal]).toEqual(["2026-08-01", 42]);
      const dead = { ...p, id: crypto.randomUUID(), expiresAt: Date.now() - 1_000 };
      await s.putPending(dead);
      expect(await s.updatePending(u, { ...dead, expiresAt: Date.now() + 60_000 })).toBe(false);
    });

    it("counts the thread per account", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.appendChat(a, [{ role: "user", kind: "text", text: "one" }, { role: "assistant", kind: "text", text: "two" }]);
      expect(await s.countUserChat(a)).toBe(2);
      expect(await s.countUserChat((await s.upsertDeviceUser(device(), "en")).userId)).toBe(0);
    });

    it("erases the thread with the account", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.appendChat(u, [{ role: "user", kind: "text", text: "my kidneys" }]);
      await s.deleteUser(u);
      expect(await s.chatBefore(u, null, 10)).toEqual([]);
    });

    it("reads several meals at once, scoped, in one call", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const b = (await s.upsertDeviceUser(device(), "en")).userId;
      const m1 = meal(a); const m2 = meal(a); const theirs = meal(b);
      await s.insertMeal(m1); await s.insertMeal(m2); await s.insertMeal(theirs);
      const got = await s.getMeals(a, [m1.id, theirs.id, m2.id, crypto.randomUUID()]);
      expect(got.map((m) => m.id).sort()).toEqual([m1.id, m2.id].sort());
      expect(await s.getMeals(a, [])).toEqual([]);
    });

    it("answers the day each asked meal sits on, scoped and case-insensitive (#1543)", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const b = (await s.upsertDeviceUser(device(), "en")).userId;
      const m1 = meal(a, { date: "2026-07-30" });
      const m2 = meal(a, { date: "2026-08-01" });
      const theirs = meal(b);
      await s.insertMeal(m1); await s.insertMeal(m2); await s.insertMeal(theirs);
      await s.updateMeal(a, m2.id, { date: "2026-08-02" });

      // Asks for its own (one upper-cased), somebody else's, an absent id and a malformed one —
      // which must not break the query rather than read as "deleted".
      const got = await s.mealDates(a, [m1.id, m2.id.toUpperCase(), theirs.id, crypto.randomUUID(), "not-a-uuid"]);
      expect(got.sort((x, y) => x.id.localeCompare(y.id))).toEqual([
        { id: m1.id, date: "2026-07-30" },
        { id: m2.id, date: "2026-08-02" },
      ].sort((x, y) => x.id.localeCompare(y.id)));
      expect(await s.mealDates(a, [])).toEqual([]);

      // The route's mid-read 403 rests on this: merged away, the account has NO profile, and the
      // meals — which asked the question — now answer to the survivor.
      expect(typeof (await s.mergeUsers(a, b))).toBe("number");
      expect(await s.getProfile(a)).toBeNull();
      expect(await s.mealDates(a, [m1.id])).toEqual([]);
      expect((await s.mealDates(b, [m1.id])).map((r) => r.id)).toEqual([m1.id]);
    });

    it("moves the chat with an anonymous → real merge", async () => {
      const s = await open();
      const anon = (await s.upsertDeviceUser(device(), "en")).userId;
      const real = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.appendChat(anon, [{ role: "user", kind: "text", text: "before signing in" }]);
      await s.mergeUsers(anon, real);
      expect((await s.chatBefore(real, null, 10)).map((m) => m.text)).toEqual(["before signing in"]);
      expect(await s.chatBefore(anon, null, 10)).toEqual([]);
    });

    it("patches only the fields given", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const m = meal(u);
      await s.insertMeal(m);
      const updated = await s.updateMeal(u, m.id, { kcal: 999, corrected: true });
      expect(updated!.kcal).toBe(999);
      expect(updated!.protein_g).toBe(5); // untouched
      expect(updated!.corrected).toBe(true);
      expect(updated!.items).toEqual(m.items); // jsonb round-trips
    });

    // #608. Lines by id, scoped; a delete takes exactly what the engine asked for and nothing else.
    describe("lines by id", () => {
      const user = async () => (await (await open()).upsertDeviceUser(device(), "en")).userId;
      const lines = async (u: string) => (await (await open()).chatBefore(u, null, 50)).reverse();

      it("reads a line by id for its owner only", async () => {
        const s = await open();
        const u = await user(); const other = await user();
        await s.appendChat(u, [{ role: "user", kind: "text", text: "hi" }]);
        const [l] = await lines(u);
        expect((await s.getLine(u, l!.id))?.text).toBe("hi");
        expect(await s.getLine(other, l!.id)).toBeNull();
        expect(await s.getLine(u, "not-a-uuid")).toBeNull();
      });

      it("finds the photo line of a meal", async () => {
        const s = await open();
        const u = await user(); const other = await user();
        const m = meal(u); await s.insertMeal(m);
        await s.appendChat(u, [
          { role: "user", kind: "photo", text: "rice", mealId: m.id },
          { role: "assistant", kind: "meal", mealId: m.id, event: "logged" },
        ]);
        expect((await s.photoLineFor(u, m.id))?.text).toBe("rice");
        expect(await s.photoLineFor(u, crypto.randomUUID())).toBeNull();
        expect(await s.photoLineFor(other, m.id)).toBeNull();
      });

      it("finds the user line that carried a meal — the photo line, or the typed line whose proposal became it", async () => {
        const s = await open();
        const u = await user(); const other = await user();
        const m = meal(u); await s.insertMeal(m);
        await s.appendChat(u, [
          { role: "user", kind: "photo", text: "rice", mealId: m.id },
          { role: "assistant", kind: "meal", mealId: m.id, event: "logged" },
        ]);
        expect((await s.carrierLineFor(u, m.id))?.kind).toBe("photo");
        // A card NAMING the meal is not the line that carried it, and another account carries nothing.
        expect(await s.carrierLineFor(other, m.id)).toBeNull();
        expect(await s.carrierLineFor(u, crypto.randomUUID())).toBeNull();
        expect(await s.carrierLineFor(u, "not-a-uuid")).toBeNull();
      });

      it("finds the typed line whose confirmed proposal became the meal", async () => {
        const s = await open();
        const u = await user(); const other = await user();
        const m = meal(u); await s.insertMeal(m);
        // A confirmed proposal is stored under the proposal's id, so the typed line names its meal
        // through `pendingId` — the same rule `deleteLine` reads.
        await s.appendChat(u, [
          { role: "user", kind: "text", text: "two eggs and toast", pendingId: m.id },
          { role: "assistant", kind: "meal", mealId: m.id, event: "logged" },
        ]);
        const line = await s.carrierLineFor(u, m.id);
        expect(line?.kind).toBe("text");
        expect(line!.pendingId).toBe(m.id);
        expect(await s.carrierLineFor(other, m.id)).toBeNull();
      });

      it("deletes one line, for its owner only", async () => {
        const s = await open();
        const u = await user(); const other = await user();
        await s.appendChat(u, [{ role: "user", kind: "text", text: "a" }, { role: "user", kind: "text", text: "b" }]);
        const [a] = await lines(u);
        expect(await s.deleteLine(other, a!.id)).toBe(false);
        expect(await s.deleteLine(u, a!.id)).toBe(true);
        expect(await s.deleteLine(u, a!.id)).toBe(false);
        expect((await lines(u)).map((l) => l.text)).toEqual(["b"]);
      });

      it("deletes every card of a meal and no other line", async () => {
        const s = await open();
        const u = await user(); const other = await user();
        const m = meal(u); const n = meal(u); await s.insertMeal(m); await s.insertMeal(n);
        const om = meal(other); await s.insertMeal(om);
        await s.appendChat(u, [
          { role: "user", kind: "photo", text: null, mealId: m.id },
          { role: "assistant", kind: "meal", mealId: m.id, event: "logged" },
          { role: "user", kind: "text", text: "half that" },
          { role: "assistant", kind: "meal", mealId: m.id, event: "updated" },
          { role: "assistant", kind: "meal", mealId: n.id, event: "logged" },
        ]);
        await s.appendChat(other, [
          { role: "user", kind: "photo", text: null, mealId: om.id },
          { role: "assistant", kind: "meal", mealId: om.id, event: "logged" },
        ]);
        expect(await s.deleteMealLines(other, m.id)).toBe(0);
        expect(await s.deleteMealLines(u, m.id)).toBe(2);
        expect((await lines(u)).map((l) => [l.kind, l.mealId])).toEqual([["photo", m.id], ["text", null], ["meal", n.id]]);
        expect((await lines(other)).map((l) => [l.kind, l.mealId])).toEqual([["photo", om.id], ["meal", om.id]]);
      });

      it("deletes the assistant's comments on a meal and neither its cards nor the user's words (#1752)", async () => {
        const s = await open();
        const u = await user(); const other = await user();
        const m = meal(u); await s.insertMeal(m);
        await s.appendChat(u, [
          { role: "assistant", kind: "meal", mealId: m.id, event: "logged" },
          { role: "assistant", kind: "text", text: "Sodium is high", mealId: m.id },
          { role: "user", kind: "text", text: "half that", mealId: m.id },
          { role: "assistant", kind: "text", text: "unrelated" },
        ]);
        expect(await s.deleteMealComments(other, m.id)).toBe(0);
        expect(await s.deleteMealComments(u, m.id)).toBe(1);
        expect((await lines(u)).map((l) => [l.kind, l.text])).toEqual([["meal", null], ["text", "half that"], ["text", "unrelated"]]);
      });

      it("replaces a line's text, for its owner only", async () => {
        const s = await open();
        const u = await user(); const other = await user();
        const m = meal(u); await s.insertMeal(m);
        await s.appendChat(u, [{ role: "user", kind: "photo", text: "rice", mealId: m.id }]);
        const [l] = await lines(u);
        expect(await s.updateLineText(other, l!.id, "x")).toBe(false);
        expect(await s.updateLineText(u, l!.id, "rice, and an egg")).toBe(true);
        expect((await s.getLine(u, l!.id))?.text).toBe("rice, and an egg");
        expect(await s.updateLineText(u, l!.id, null)).toBe(true);
        expect((await s.getLine(u, l!.id))?.text).toBeNull();
      });

      it("deletes a meal with its photos, for its owner only", async () => {
        const s = await open();
        const u = await user(); const other = await user();
        const m = meal(u); await s.insertMeal(m);
        await s.putPhotos(u, m.id, [{ mime: "image/jpeg", bytes: new Uint8Array([0xff, 0xd8, 1]) }]);
        expect(await s.deleteMeal(other, m.id)).toBe(false);
        expect(await s.getMeal(u, m.id)).not.toBeNull();
        expect(await s.deleteMeal(u, m.id)).toBe(true);
        expect(await s.getMeal(u, m.id)).toBeNull();
        expect(await s.getPhotos(u, m.id)).toEqual([]);
        expect(await s.deleteMeal(u, m.id)).toBe(false);
      });
    });

    it("holds the question asked about a meal, and lets one write clear it", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const asked = meal(u, { question: { text: "Cooked in oil, or dry?", options: ["In oil", "Dry"] } });
      await s.insertMeal(asked);
      expect((await s.getMeal(u, asked.id))!.question).toEqual(asked.question!);
      // One question per meal, asked once: the correction that answers it carries `question: null`
      // in the same patch that changes the numbers, so a re-render cannot offer the chips again.
      expect((await s.updateMeal(u, asked.id, { question: null }))!.question).toBeNull();
      expect((await s.getMeal(u, asked.id))!.question).toBeNull();
      // Nothing asked reads back as nothing — null on both, never absent on one and null on the
      // other, because that difference is a key the app sees on one deployment and not the other.
      const plain = meal(u);
      await s.insertMeal(plain);
      expect((await s.getMeal(u, plain.id))!.question).toBeNull();
    });

    it("sums a day and a window per user", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.insertMeal(meal(u, { kcal: 100, protein_g: 10, date: "2026-08-01" }));
      await s.insertMeal(meal(u, { kcal: 200, protein_g: 20, date: "2026-08-01" }));
      await s.insertMeal(meal(u, { kcal: 50, protein_g: 5, date: "2026-07-30" }));
      expect(await s.mealsForDate(u, "2026-08-01")).toHaveLength(2);
      const totals = await s.totalsSince(u, "2026-07-31");
      expect(totals).toHaveLength(1);
      expect(totals[0]!.kcal).toBe(300);
    });

    it("sums every macro the days read answers with, not only the two the old week view drew", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.insertMeal(meal(u, {
        kcal: 100, protein_g: 10, carbs_g: 20, fat_g: 5, satfat_g: 2, date: "2026-08-01",
      }));
      await s.insertMeal(meal(u, {
        kcal: 200, protein_g: 20, carbs_g: 30, fat_g: 6, satfat_g: 1, date: "2026-08-01",
      }));
      const totals = await s.totalsSince(u, "2026-08-01");
      expect(totals).toHaveLength(1);
      expect(totals[0]).toEqual({
        date: "2026-08-01", kcal: 300, protein_g: 30, carbs_g: 50, fat_g: 11, satfat_g: 3, guessed: false,
      });
      await s.insertMeal(meal(u, { confidence: "low", date: "2026-08-01" }));
      expect((await s.totalsSince(u, "2026-08-01"))[0]!.guessed).toBe(true);
    });

    // ── The manual weigh-in log (`weights`) ──────────────────────────────────────────────────
    //
    // What `PATCH /v1/profile`'s weight writes land in: one row per (user, day), the last write of
    // a day winning. The engine merges these with `health_days.weight_kg`; these tests pin the
    // table's own rules — scoping, the upsert, the merge's never-overwrite — so both stores prove
    // them and neither needs a route to do it.

    it("keeps one weight per day, the last write winning, scoped to the account", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const other = (await s.upsertDeviceUser(device(), "en")).userId;

      await s.putWeight(u, "2026-08-01", 80.5);
      await s.putWeight(u, "2026-08-01", 80.1); // a same-day correction replaces, never appends
      await s.putWeight(u, "2026-07-30", 81.0);
      await s.putWeight(other, "2026-08-01", 60.0);

      expect(await s.weightsSince(u, "2026-07-01")).toEqual([
        { date: "2026-08-01", kg: 80.1 },
        { date: "2026-07-30", kg: 81.0 },
      ]);
      expect(await s.weightsSince(u, "2026-08-01")).toEqual([{ date: "2026-08-01", kg: 80.1 }]);
      expect(await s.weightsSince(other, "2026-07-01")).toEqual([{ date: "2026-08-01", kg: 60.0 }]);
    });

    it("moves a merge's weights into gaps only, never over a day the survivor already logged", async () => {
      const s = await open();
      const anon = (await s.upsertDeviceUser(device(), "en")).userId;
      const real = (await s.upsertDeviceUser(device(), "en")).userId;

      await s.putWeight(anon, "2026-08-01", 75.0); // a day the survivor has too
      await s.putWeight(anon, "2026-08-02", 74.8); // a gap the survivor never weighed on
      await s.putWeight(real, "2026-08-01", 74.2); // the deliberate entry — wins

      await s.mergeUsers(anon, real);

      // Same rule as health_days: filling a gap is a gift, overwriting a deliberate number is
      // data loss. The anonymous account's weigh-in on a day the real account already has is the
      // duplicate, not the truth.
      expect(await s.weightsSince(real, "2026-07-01")).toEqual([
        { date: "2026-08-02", kg: 74.8 },
        { date: "2026-08-01", kg: 74.2 },
      ]);
    });

    it("erases the weigh-in log with the account", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.putWeight(u, "2026-08-01", 80.0);
      await s.deleteUser(u);
      expect(await s.weightsSince(u, "2020-01-01")).toEqual([]);
    });

    it("lists the meals in a window, newest first, bounded, and only this user's", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const other = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.insertMeal(meal(u, { date: "2026-08-01", ts: "2026-08-01T08:00:00.000Z", kcal: 1 }));
      await s.insertMeal(meal(u, { date: "2026-08-01", ts: "2026-08-01T13:00:00.000Z", kcal: 2 }));
      await s.insertMeal(meal(u, { date: "2026-07-30", ts: "2026-07-30T13:00:00.000Z", kcal: 3 }));
      await s.insertMeal(meal(u, { date: "2026-08-03", ts: "2026-08-03T13:00:00.000Z", kcal: 4 }));
      await s.insertMeal(meal(other, { date: "2026-08-01", kcal: 99 }));
      // Both ends inclusive; the day after the window is out, the day before it is out.
      const rows = await s.mealsSince(u, "2026-07-31", "2026-08-02", 10);
      expect(rows.map((m) => m.kcal)).toEqual([2, 1]);
      // The bound keeps the NEWEST, because "what did I eat lately" is what the window is asked for.
      const all = await s.mealsSince(u, "2026-07-01", "2026-08-31", 2);
      expect(all.map((m) => m.kcal)).toEqual([4, 2]);
      expect(await s.mealsSince(other, "2026-07-01", "2026-08-31", 10)).toHaveLength(1);
    });

    it("keeps a profile patch's absent fields untouched", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.patchProfile(u, { goal: "lose", weight_kg: 90 });
      const p = await s.patchProfile(u, { weight_kg: 88 });
      expect(p.goal).toBe("lose");
      expect(p.weight_kg).toBe(88);
      expect(p.restrictions).toEqual([]);
    });

    it("stores filled_fields as an array, replaces it whole, and starts it empty (ieat-app#2676)", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      expect((await s.getProfile(u))!.filled_fields).toEqual([]);
      expect((await s.patchProfile(u, { country: "de", filled_fields: ["country"] })).filled_fields).toEqual(["country"]);
      expect((await s.patchProfile(u, { goal: "lose" })).filled_fields).toEqual(["country"]);
      expect((await s.patchProfile(u, { filled_fields: [] })).filled_fields).toEqual([]);
    });

    it("round-trips every profile shape, including nulls and arrays", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const p = await s.patchProfile(u, {
        goal: "gain", sex: "male", birth_year: 1990, height_cm: 183, weight_kg: 93.5,
        target_weight_kg: 92, activity: "some", pace: "push", country: "de",
        restrictions: ["ldl", "kidneys"], medical_limitations: "gastritis",
        food_allergies: null, onboarded_at: "2026-01-01T00:00:00.000Z",
      });
      expect(p.weight_kg).toBe(93.5);
      expect(p.restrictions).toEqual(["ldl", "kidneys"]);
      expect(p.medical_limitations).toBe("gastritis");
      expect(p.food_allergies).toBeNull();
      expect(p.onboarded_at).toBe("2026-01-01T00:00:00.000Z");
    });

    it("reads a stored legacy activity level migrated to the nearest of the four", async () => {
      // The five-level vocabulary became three in targets v2 (decision 7), four in #1078. The
      // write path is typed — the cast is what a row written by an older binary looks like — and
      // the read must answer the new vocabulary either way, because a legacy row can outlive the
      // boot-time backfill by being written while an old build is still up.
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.patchProfile(u, { activity: "sedentary" as ActivityLevel });
      expect((await s.getProfile(u))!.activity).toBe("none");
      await s.patchProfile(u, { activity: "athlete" as ActivityLevel });
      expect((await s.getProfile(u))!.activity).toBe("many");
      await s.patchProfile(u, { activity: "some" });
      expect((await s.getProfile(u))!.activity).toBe("some");
    });

    it("expires a pending meal rather than returning it", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const live = { id: crypto.randomUUID(), userId: u, analysis: meal(u), date: "2026-08-01", expiresAt: Date.now() + 60_000 };
      const dead = { ...live, id: crypto.randomUUID(), expiresAt: Date.now() - 1_000 };
      await s.putPending(live);
      await s.putPending(dead);
      expect((await s.getPending(u, live.id))?.id).toBe(live.id);
      expect(await s.getPending(u, dead.id)).toBeNull();
    });

    it("lists an account's live proposals, oldest first, and nobody else's (#530)", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const other = (await s.upsertDeviceUser(device(), "en")).userId;
      const first = { id: crypto.randomUUID(), userId: u, analysis: meal(u), date: "2026-08-01", expiresAt: Date.now() + 60_000 };
      const second = { ...first, id: crypto.randomUUID(), expiresAt: Date.now() + 120_000 };
      const dead = { ...first, id: crypto.randomUUID(), expiresAt: Date.now() - 1_000 };
      const theirs = { ...first, id: crypto.randomUUID(), userId: other };
      for (const p of [second, dead, theirs, first]) await s.putPending(p);
      const mine = await s.pendingsFor(u);
      expect(mine.map((p) => p.id)).toEqual([first.id, second.id]);
      expect(mine[0]!.analysis).toEqual(first.analysis);
      // A claimed proposal is no longer offered.
      expect(await s.dropPending(u, first.id)).toBe(true);
      expect((await s.pendingsFor(u)).map((p) => p.id)).toEqual([second.id]);
      expect((await s.pendingsFor(other)).map((p) => p.id)).toEqual([theirs.id]);
    });

    it("answers an id that is not a uuid as absent, never as an error, in both implementations", async () => {
      // A client-supplied id reaches these four; Postgres would refuse a non-uuid at the column and
      // turn a 404-shaped question into a 500 — after the analysis was charged, on `/v1/messages`.
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      expect(await s.getMeal(u, "not-a-uuid")).toBeNull();
      expect(await s.updateMeal(u, "not-a-uuid", { kcal: 1 })).toBeNull();
      expect(await s.getPending(u, "not-a-uuid")).toBeNull();
      expect(await s.dropPending(u, "not-a-uuid")).toBe(false);
    });

    it("drops a pending once: the first drop says so, a second one says it was already gone", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const other = (await s.upsertDeviceUser(device(), "en")).userId;
      const live = { id: crypto.randomUUID(), userId: u, analysis: meal(u), date: "2026-08-01", expiresAt: Date.now() + 60_000 };
      await s.putPending(live);
      expect(await s.dropPending(other, live.id)).toBe(false);
      expect(await s.dropPending(u, live.id)).toBe(true);
      expect(await s.dropPending(u, live.id)).toBe(false);
      // An expired row cannot be claimed either: a "no" to a proposal that timed out is not a cancel.
      const dead = { ...live, id: crypto.randomUUID(), expiresAt: Date.now() - 1_000 };
      await s.putPending(dead);
      expect(await s.dropPending(u, dead.id)).toBe(false);
    });

    it("carries what the session chose about notifications into a gap, and never over the account's own (calodex_app#4899)", async () => {
      const s = await open();
      const session = async () => (await s.upsertDeviceUser(device(), "en")).userId;
      const times = (time: string) => ({ breakfast: { on: true, time }, lunch: { on: false, time: "13:00" }, dinner: { on: false, time: "19:00" } });
      const [anon, real] = [await session(), await s.createUser("en")];
      await s.setPushOff(anon, true);
      await s.setPushOffers(anon, true);
      await s.setMealReminders(anon, times("07:10"));
      await s.mergeUsers(anon, real);
      expect(await s.pushOffOf(real)).not.toBeNull();
      expect(await s.pushOffersOf(real)).not.toBeNull();
      expect(await s.mealRemindersOf(real)).toEqual(times("07:10"));

      const again = await session();
      await s.setMealReminders(again, times("09:00"));
      await s.mergeUsers(again, real);
      expect(await s.mealRemindersOf(real)).toEqual(times("07:10"));
    });

    it("stores when a weight was measured, which the import guard reads (calodex_app#4899)", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const at = "2026-08-01T07:00:00.000Z";
      expect((await s.patchProfile(u, { weight_kg: 70, weight_measured_at: at })).weight_measured_at).toBe(at);
      expect((await s.patchProfile(u, { weight_measured_at: null })).weight_measured_at).toBeNull();
    });

    it("lands a proposal whole: the meal in, this offer and every other one out, or nothing (calodex_app#4899)", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const offer = () => ({ id: crypto.randomUUID(), userId: u, analysis: meal(u), date: "2026-08-17", expiresAt: Date.now() + 600_000 });
      const [a, b] = [offer(), offer()];
      await s.putPending(a);
      await s.putPending(b);
      // A write that fails keeps the offer: the claim and the meal are one transaction. The memory store refuses no row.
      if (name !== "memory") await expect(s.landPending(u, { ...meal(u), id: a.id, date: null as never, ts: "not-a-time" })).rejects.toThrow();
      expect(await s.getPending(u, a.id)).not.toBeNull();
      expect(await s.landPending(u, { ...meal(u), id: a.id })).toBe(true);
      expect(await s.getMeal(u, a.id)).not.toBeNull();
      expect(await s.pendingsFor(u)).toEqual([]);
      expect(await s.landPending(u, { ...meal(u), id: b.id })).toBe(false);
      expect(await s.getMeal(u, b.id)).toBeNull();
    });

    it("keeps another held message's offer when one proposal lands, and carries the typing time", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const typed = "2026-08-01T12:30:00.000Z";
      const offer = (heldClientId: string | null) => ({
        id: crypto.randomUUID(), userId: u, analysis: meal(u), date: "2026-08-17", expiresAt: Date.now() + 600_000,
        capturedAt: typed, heldClientId,
      });
      const ordinary = offer(null);
      const first = offer("held-one");
      const second = offer("held-two");
      await s.putPending(ordinary);
      await s.putPending(first);
      await s.putPending(second);
      expect((await s.getPending(u, first.id))?.capturedAt).toBe(typed);
      expect((await s.getPending(u, first.id))?.heldClientId).toBe("held-one");

      expect(await s.landPending(u, { ...meal(u), id: first.id })).toBe(true);
      expect((await s.pendingsFor(u)).map((p) => p.id)).toEqual([second.id]);
      expect(await s.landPending(u, { ...meal(u), id: second.id })).toBe(true);
      expect(await s.pendingsFor(u)).toEqual([]);
    });

    it("counts photo analyses per user and every analysis in the day's metrics", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const b = (await s.upsertDeviceUser(device(), "en")).userId;
      // A delta, not an absolute: the Postgres suite runs against a database other runs have used.
      const dayCount = async () =>
        (await s.adminMetrics({ days: 1, today: RUN_DATE, timezone: "UTC" })).days[0]?.analyses ?? 0;
      const before = await dayCount();
      await s.recordAnalysis(a, RUN_DATE, "photo");
      await s.recordAnalysis(a, RUN_DATE, "text");
      await s.recordAnalysis(b, RUN_DATE, "photo");
      expect(await s.countUserPhotos(a, RUN_DATE)).toBe(1); // text excluded
      // Lifetime, both scopes, every date: the sample is spent by whichever came first.
      expect(await s.countUserAnalyses(a)).toBe(2);
      await s.recordAnalysis(a, "2020-01-01", "photo");
      expect(await s.countUserAnalyses(a)).toBe(3);
      expect(await s.countUserAnalyses(b)).toBe(1);
      expect(await dayCount()).toBe(before + 3);
    });

    it("gives back the analysis it is named, once, and never another account's", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const b = (await s.upsertDeviceUser(device(), "en")).userId;
      const refused = await s.recordAnalysis(a, RUN_DATE, "photo");
      const concurrent = await s.recordAnalysis(a, RUN_DATE, "photo");
      const theirs = await s.recordAnalysis(b, RUN_DATE, "photo");
      await s.addCost(a, concurrent, 0.5);
      expect(await s.undoAnalysis(b, refused)).toBe(false);
      expect(await s.undoAnalysis(a, theirs)).toBe(false);
      expect(await s.undoAnalysis(a, refused)).toBe(true);
      expect(await s.analysisCosts(a, [refused, concurrent])).toEqual([{ id: concurrent, costUsd: 0.5, unpricedCalls: 0 }]);
      expect(await s.countUserAnalyses(b)).toBe(1);
      expect(await s.undoAnalysis(a, refused)).toBe(false);
      expect(await s.countUserAnalyses(a)).toBe(1);
    });

    // #484. One charge pays for several calls, so what the provider reported for each is ADDED to
    // the analysis — and a call that ended without a price is counted, so a day's sum reads as the
    // floor it is rather than as the bill.
    it("adds what each call cost to the analysis that paid for it, scoped by account", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const b = (await s.upsertDeviceUser(device(), "en")).userId;
      const day = async () => (await s.adminMetrics({ days: 1, today: RUN_DATE, timezone: "UTC" })).days[0]!;
      const before = await day();

      const whole = await s.recordAnalysis(a, RUN_DATE, "text");
      const floor = await s.recordAnalysis(a, RUN_DATE, "photo");
      await s.recordAnalysis(b, RUN_DATE, "photo");
      expect(await s.addCost(a, whole, 0.25)).toBe(true);
      expect(await s.addCost(a, whole, 0.5)).toBe(true);
      expect(await s.addCost(a, floor, 0.125)).toBe(true);
      expect(await s.addCost(a, floor, null)).toBe(true);
      // Another account's analysis is not a row this account can write to.
      expect(await s.addCost(b, whole, 100)).toBe(false);
      expect(await s.addCost(b, whole, null)).toBe(false);

      const after = await day();
      expect(after.analyses - before.analyses).toBe(3);
      expect((after.costUsd ?? 0) - (before.costUsd ?? 0)).toBeCloseTo(0.875, 9);
      // `floor` and b's never-reported one. `whole` is known to the last call.
      expect(after.unpriced - before.unpriced).toBe(2);
    });

    it("reports a day with no priced analysis as unknown, never as free", async () => {
      const s = await open();
      const [d] = (await s.adminMetrics({ days: 1, today: "2019-03-03", timezone: "UTC" })).days;
      expect(d!.costUsd).toBeNull();
      expect(d!.unpriced).toBe(0);
    });

    // ── identities ────────────────────────────────────────────────────────────────────────────

    it("links an identity and finds the account behind it", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.addIdentity(u, "apple", subject("apple-sub"));
      expect(await s.userIdForIdentity("apple", subject("apple-sub"))).toBe(u);
      expect(await s.userIdForIdentity("google", subject("apple-sub"))).toBeNull(); // separate namespaces
    });

    // The Telegram connector's identity: the numeric `from.id` as a string, and nothing else.
    it("drops a telegram link with the rest of the merged-away account's identities", async () => {
      // A merge moves the DATA and repoints no credential: a device identity dropped rather than
      // repointed is the rule, and a telegram link is the same kind of thing — whoever holds that
      // Telegram would otherwise be handed the real account the anonymous one merged into.
      const s = await open();
      const anon = (await s.upsertDeviceUser(device(), "en")).userId;
      const real = await s.createUser("en");
      await s.addIdentity(real, "apple", subject("merge-target"));
      const tg = String(5_000_000_000 + Math.floor(Math.random() * 1_000_000_000));
      await s.moveIdentity(anon, "telegram", tg);

      await s.mergeUsers(anon, real);
      expect(await s.userIdForIdentity("telegram", tg)).toBeNull();
      expect((await s.listIdentities(real)).map((i) => i.provider)).toEqual(["apple"]);
    });

    it("links a Telegram id like any other identity, in a namespace of its own", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const other = (await s.upsertDeviceUser(device(), "en")).userId;
      const id = String(1_000_000_000 + Math.floor(Math.random() * 1_000_000_000));
      await s.addIdentity(u, "telegram", id);
      expect(await s.userIdForIdentity("telegram", id)).toBe(u);
      expect(await s.userIdForIdentity("apple", id)).toBeNull();
      expect((await s.listIdentities(u)).map((i) => i.provider)).toContain("telegram");
      // AWAITED, and on the MESSAGE. An un-awaited `.rejects` asserts nothing at all, and a bare
      // `toThrow()` is satisfied by the `TypeError` that a policy-filtered read-back produces --
      // which is how this refusal broke once without a test noticing.
      await expect(s.addIdentity(other, "telegram", id)).rejects.toThrow("identity already linked to another account");
    });

    // #205's `telegram` provider is a TRANSPORT, not a way in: nothing about it can put somebody
    // into an account. So it must not count as one when the last sign-in identity is removed.
    it("dies with its last SIGN-IN identity, and takes a telegram row with it", async () => {
      const s = await open();
      const web = await s.createUser("en");               // a /start sign-up: no device identity
      const tg = String(3_000_000_000 + Math.floor(Math.random() * 1_000_000_000));
      await s.addIdentity(web, "google", subject("only-way-in"));
      await s.moveIdentity(web, "telegram", tg);

      expect(await s.removeIdentity(web, "google", subject("only-way-in"))).toBe("account-deleted");
      expect(await s.getProfile(web)).toBeNull();
      // The transport goes with the account it served. Left behind, it is a row naming a user that
      // no longer exists — and, before this rule, an account nobody could sign into, pair to, or erase.
      expect(await s.userIdForIdentity("telegram", tg)).toBeNull();
    });

    it("survives while any sign-in identity is left, telegram or not", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const tg = String(4_000_000_000 + Math.floor(Math.random() * 1_000_000_000));
      await s.addIdentity(u, "google", subject("second-way-in"));
      await s.moveIdentity(u, "telegram", tg);

      expect(await s.removeIdentity(u, "google", subject("second-way-in"))).toBe("removed");
      expect(await s.getProfile(u)).not.toBeNull();
      expect(await s.userIdForIdentity("telegram", tg)).toBe(u);
    });

    it("moves a claimed identity to the account that claimed it, and erases nothing on the way", async () => {
      // The recovery path for a Telegram link made with somebody else's pairing code: the id moves,
      // and the account it moves OFF keeps everything, even when that identity was its last way in.
      const s = await open();
      const from = (await s.upsertDeviceUser(device(), "en")).userId;
      const to = (await s.upsertDeviceUser(device(), "en")).userId;
      const id = String(1_000_000_000 + Math.floor(Math.random() * 1_000_000_000));

      expect(await s.moveIdentity(to, "telegram", id)).toBe("linked");
      expect(await s.moveIdentity(to, "telegram", id)).toBe("linked"); // the same pair again: nothing to move
      await s.addIdentity(from, "apple", subject("mover"));

      // Onto the other account, with the old one still there, still holding its own identity.
      expect(await s.moveIdentity(from, "telegram", id)).toBe("moved");
      expect(await s.userIdForIdentity("telegram", id)).toBe(from);
      expect((await s.listIdentities(to)).map((i) => i.provider)).toEqual(["device"]);
      expect(await s.getProfile(to)).not.toBeNull();

      // And back, as often as the person who holds that Telegram wants. A move never deletes the
      // account it comes off — and there is no longer an account for which a telegram row is the
      // last identity, because `removeIdentity` takes the account with the last SIGN-IN one.
      expect(await s.moveIdentity(to, "telegram", id)).toBe("moved");
      expect(await s.getProfile(from)).not.toBeNull();
    });

    it("gives back the subject it holds at one provider, and only to that account", async () => {
      const s2 = await open();
      const { userId } = await s2.upsertDeviceUser(device(), "en");
      const other = (await s2.upsertDeviceUser(device(), "en")).userId;
      const sub = subject("unlink-me");
      await s2.addIdentity(userId, "google", sub);

      expect(await s2.identitySubject(userId, "google")).toBe(sub);
      // Scoped like every other read: another account's link is not this account's business, and
      // the unlink route hands whatever comes back to `removeIdentity`.
      expect(await s2.identitySubject(other, "google")).toBeNull();
      expect(await s2.identitySubject(userId, "apple")).toBeNull();
    });

    it("refuses to move an identity to a second account", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const b = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.addIdentity(a, "apple", subject("contested"));
      await expect(s.addIdentity(b, "apple", subject("contested"))).rejects.toThrow("identity already linked to another account");
      expect(await s.userIdForIdentity("apple", subject("contested"))).toBe(a);
    });

    it("is idempotent when relinking the same identity to the same account", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.addIdentity(u, "google", subject("g1"));
      await s.addIdentity(u, "google", subject("g1"));
      expect((await s.listIdentities(u)).filter((i) => i.provider === "google")).toHaveLength(1);
    });

    it("reports when an identity was linked, alongside the account it belongs to", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const before = Date.now();
      await s.addIdentity(u, "apple", subject("dated"));

      const found = await s.identityFor("apple", subject("dated"));
      expect(found?.userId).toBe(u);
      // The link time is what tells a revocation whether it predates the link it names.
      expect(Date.parse(found?.linkedAt ?? "")).toBeGreaterThanOrEqual(before - 1000);
      expect(await s.identityFor("apple", subject("never-linked"))).toBeNull();
    });

    it("stores the address against the identity that carried it", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.addIdentity(u, "apple", subject("mail"));
      expect((await s.identityFor("apple", subject("mail")))?.email).toBeNull();

      await s.setIdentityEmail(u, "apple", subject("mail"), "a@example.com");
      expect((await s.identityFor("apple", subject("mail")))?.email).toBe("a@example.com");
    });

    it("hands back one address for the account, the oldest that has one", async () => {
      // `/start` reads this to guess a country before it asks for one (#365). Two identities is the
      // ordinary shape of an account that signed in twice, and Apple's relay means the one with an
      // address is often not the first one linked — so "the oldest that HAS one" is the rule, and
      // an account with none answers null rather than throwing.
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      expect(await s.emailForUser(u)).toBeNull();

      await s.addIdentity(u, "apple", subject("relay"));
      expect(await s.emailForUser(u)).toBeNull();

      await s.addIdentity(u, "google", subject("addressed"));
      await s.setIdentityEmail(u, "google", subject("addressed"), "someone@gmx.de");
      expect(await s.emailForUser(u)).toBe("someone@gmx.de");

      // Another account's address is another account's, on the one lookup whose whole purpose is
      // to read a stranger's personal data if it is scoped wrong.
      const other = (await s.upsertDeviceUser(device(), "en")).userId;
      expect(await s.emailForUser(other)).toBeNull();
    });

    it("lets a later address replace the one stored", async () => {
      // Google sends an address in EVERY token, so a changed one catches up on the next sign-in.
      // The other half of that rule — an ABSENT address must never overwrite a stored one — is not
      // testable here and is not the store's to keep: this port takes no null, and the caller that
      // decides is `signInWithProvider`, where `identity.test.ts` pins it.
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.addIdentity(u, "apple", subject("once"));
      await s.setIdentityEmail(u, "apple", subject("once"), "first@example.com");
      await s.setIdentityEmail(u, "apple", subject("once"), "second@example.com");
      expect((await s.identityFor("apple", subject("once")))?.email).toBe("second@example.com");
    });

    it("never CREATES an identity for a subject nobody has linked", async () => {
      // The rule the other three tests here do not reach, and the one a rewrite would break:
      // "record the address" reads like an upsert, and an upsert would fabricate an identity row
      // whose user id came from a request. Postgres satisfies this because the update matches
      // nothing and the memory store because a find returns undefined — neither is a guarantee
      // until something asserts it on both.
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;

      await s.setIdentityEmail(u, "apple", subject("never-linked-at-all"), "ghost@example.com");

      expect(await s.identityFor("apple", subject("never-linked-at-all"))).toBeNull();
      expect((await s.listIdentities(u)).some((i) => i.provider === "apple")).toBe(false);
    });

    it("refuses to write an address onto another account's identity", async () => {
      // The same scoping rule every other write here follows. The subject arrives from a verified
      // token, but the account is the caller's, and the two must agree.
      const s = await open();
      const mine = (await s.upsertDeviceUser(device(), "en")).userId;
      const theirs = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.addIdentity(theirs, "google", subject("not-mine"));

      await s.setIdentityEmail(mine, "google", subject("not-mine"), "attacker@example.com");
      expect((await s.identityFor("google", subject("not-mine")))?.email).toBeNull();
    });

    it("erases the address with the account", async () => {
      const s = await open();
      const u = await s.createUser("en");
      await s.addIdentity(u, "apple", subject("erased"));
      await s.setIdentityEmail(u, "apple", subject("erased"), "gone@example.com");

      await s.deleteUser(u);
      expect(await s.identityFor("apple", subject("erased"))).toBeNull();
    });

    it("deletes the account in the SAME step when the identity was the last way in", async () => {
      // Not two calls. Two deliveries for one subject interleave between a read and a write, and
      // the account that gets erased is one a device could still have reached.
      const s = await open();
      const alone = await s.createUser("en");
      await s.addIdentity(alone, "apple", subject("last-way-in"));

      expect(await s.removeIdentity(alone, "apple", subject("last-way-in"))).toBe("account-deleted");
      expect(await s.getProfile(alone)).toBeNull();
      expect(await s.userIdForIdentity("apple", subject("last-way-in"))).toBeNull();
    });

    it("restores a device identity row that went missing under the account", async () => {
      // `users.device_id` is what device auth resolves through, and the `identities` row is what
      // "is anything else still linked" counts. They are two writes, so they can disagree — and
      // once they do, revoking Apple deletes an account whose device could still open it. Every
      // device auth re-asserts the row rather than only the first one.
      const s = await open();
      const dev = device();
      const u = (await s.upsertDeviceUser(dev, "en")).userId;
      await s.addIdentity(u, "apple", subject("still-here"));
      expect(await s.removeIdentity(u, "device", dev)).toBe("removed");
      expect((await s.listIdentities(u)).map((i) => i.provider)).toEqual(["apple"]);

      const back = await s.upsertDeviceUser(dev, "en");

      expect(back.userId).toBe(u);
      expect(back.created).toBe(false);
      expect((await s.listIdentities(u)).map((i) => i.provider).sort()).toEqual(["apple", "device"]);
    });

    it("deletes the account when two identities are removed at the same moment", async () => {
      // The other direction of the same race, and the one no serial test can see. Each removal
      // must not conclude "something else is still linked" from a row the other has already
      // deleted: an account left with no identity at all cannot be signed into by any path and
      // cannot be deleted by any path either, so it keeps its owner's medical free text forever.
      const s = await open();
      const u = await s.createUser("en");
      await s.addIdentity(u, "apple", subject("both-at-once-1"));
      await s.addIdentity(u, "apple", subject("both-at-once-2"));

      const outcomes = await Promise.all([
        s.removeIdentity(u, "apple", subject("both-at-once-1")),
        s.removeIdentity(u, "apple", subject("both-at-once-2")),
      ]);

      expect(outcomes.filter((o) => o === "account-deleted")).toHaveLength(1);
      expect(await s.getProfile(u)).toBeNull();
    });

    it("does not touch the account when nothing matched", async () => {
      // The account behind a stranger's id must not be deleted because it happens to have no
      // identity of its own yet — the conditional delete runs only when a row was really removed.
      const s = await open();
      const bare = await s.createUser("en");
      expect(await s.removeIdentity(bare, "apple", subject("not-linked-here"))).toBe("not-found");
      expect(await s.getProfile(bare)).not.toBeNull();
    });

    it("removes ONE identity and leaves the account and its other identities alone", async () => {
      // Sign in with Apple revoked on an account that also has a device: the account survives, the
      // Apple subject is released, and everything the person logged is still theirs.
      const s = await open();
      const dev = device();
      const u = (await s.upsertDeviceUser(dev, "en")).userId;
      await s.addIdentity(u, "apple", subject("revoked-apple"));
      await s.insertMeal(meal(u, { kcal: 444 }));

      expect(await s.removeIdentity(u, "apple", subject("revoked-apple"))).toBe("removed");

      expect(await s.userIdForIdentity("apple", subject("revoked-apple"))).toBeNull();
      expect((await s.listIdentities(u)).map((i) => i.provider)).toEqual(["device"]);
      expect(await s.userIdForIdentity("device", dev)).toBe(u);
      expect(await s.mealsForDate(u, "2026-08-01")).toHaveLength(1);
    });

    it("refuses to remove an identity that belongs to another account", async () => {
      // The scoping rule, on the one write a third party's message can reach. Apple names a
      // subject; the account is resolved FROM that subject, so a removal that ignored `userId`
      // would be a delete keyed on an argument nobody checked.
      const s = await open();
      const owner = (await s.upsertDeviceUser(device(), "en")).userId;
      const stranger = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.addIdentity(owner, "apple", subject("not-yours"));

      expect(await s.removeIdentity(stranger, "apple", subject("not-yours"))).toBe("not-found");

      expect(await s.userIdForIdentity("apple", subject("not-yours"))).toBe(owner);
      expect(await s.getProfile(stranger)).not.toBeNull();
    });

    it("is idempotent when the identity is already gone", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.addIdentity(u, "apple", subject("twice-removed"));
      expect(await s.removeIdentity(u, "apple", subject("twice-removed"))).toBe("removed");
      expect(await s.removeIdentity(u, "apple", subject("twice-removed"))).toBe("not-found");
      expect(await s.userIdForIdentity("apple", subject("twice-removed"))).toBeNull();
    });

    it("revokes every session of one account and nobody else's", async () => {
      // Revoking Sign in with Apple is a sign-out everywhere, which means every device — so this
      // is the whole account's tokens, not the one that happens to be in front of us.
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const other = (await s.upsertDeviceUser(device(), "en")).userId;
      const phone = await s.issueToken(u);
      const tablet = await s.issueToken(u);
      const untouched = await s.issueToken(other);

      await s.revokeTokensFor(u);

      expect(await s.userIdForToken(phone)).toBeNull();
      expect(await s.userIdForToken(tablet)).toBeNull();
      expect(await s.userIdForToken(untouched)).toBe(other);
      // The account itself is untouched — this is a sign-out, not an erasure.
      expect(await s.getProfile(u)).not.toBeNull();
    });

    it("ends ONE browser session — its cookie, its bearers and the legacy unmigrated ones — and nothing else (calodex_app#5534)", async () => {
      // THE PROMISE: "Sign out of this browser" ends THIS browser. The cookie is the session, the
      // bearers are minted from it with `BROWSER_SESSION_TTL_MS`, and a bearer minted before the
      // deploy has no parent recorded — it is still this account's, and the browser re-mints it
      // from the cookie on the next 401, so losing it is invisible while the cookie lives.
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const other = (await s.upsertDeviceUser(device(), "en")).userId;

      const phone = await s.issueToken(u);
      const cookieA = await s.issueToken(u);
      // Two tabs of browser A: one session, a bearer each, both minted FROM the cookie.
      const bearerA1 = await s.issueToken(u, 3_600_000, cookieA);
      const bearerA2 = await s.issueToken(u, 3_600_000, cookieA);
      // Browser B of the same account, signed in on its own.
      const cookieB = await s.issueToken(u);
      const bearerB = await s.issueToken(u, 3_600_000, cookieB);
      // A bearer minted before the deploy: a browser lifetime and no parent.
      const legacy = await s.issueToken(u, 3_600_000);
      // Another account, in every shape the first one has.
      const otherPhone = await s.issueToken(other);
      const otherCookie = await s.issueToken(other);
      const otherBearer = await s.issueToken(other, 3_600_000, otherCookie);
      const otherLegacy = await s.issueToken(other, 3_600_000);

      await s.revokeBrowserSession(u, cookieA);

      // Browser A is over, all of it.
      expect(await s.userIdForToken(cookieA)).toBeNull();
      expect(await s.userIdForToken(bearerA1)).toBeNull();
      expect(await s.userIdForToken(bearerA2)).toBeNull();
      // The legacy bearer goes too — see the header. Nobody can tell which browser it belonged to,
      // and keeping it would be a live credential "sign out of this browser" failed to end.
      expect(await s.userIdForToken(legacy)).toBeNull();

      // The phone, browser B, and the other account — in every shape — are untouched.
      expect(await s.userIdForToken(phone)).toBe(u);
      expect(await s.userIdForToken(cookieB)).toBe(u);
      expect(await s.userIdForToken(bearerB)).toBe(u);
      expect(await s.userIdForToken(otherPhone)).toBe(other);
      expect(await s.userIdForToken(otherCookie)).toBe(other);
      expect(await s.userIdForToken(otherBearer)).toBe(other);
      expect(await s.userIdForToken(otherLegacy)).toBe(other);
    });

    it("a bearer with no parent survives the ending of a session it was never minted from", async () => {
      // The phone's shape, pinned directly: no browser lifetime, no parent, so neither half of the
      // sweep can reach it — not the children of the cookie, and not the legacy bearers.
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const phone = await s.issueToken(u);
      const cookie = await s.issueToken(u);
      await s.revokeBrowserSession(u, cookie);
      expect(await s.userIdForToken(phone)).toBe(u);
    });

    it("signing out everywhere still ends every session of the account, children included", async () => {
      // `revokeTokensFor` is the lost-phone answer and stays the whole sweep: a bearer is a row of
      // this account like any other, parent or not.
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const cookie = await s.issueToken(u);
      const bearer = await s.issueToken(u, 3_600_000, cookie);
      const phone = await s.issueToken(u);

      await s.revokeTokensFor(u);

      expect(await s.userIdForToken(cookie)).toBeNull();
      expect(await s.userIdForToken(bearer)).toBeNull();
      expect(await s.userIdForToken(phone)).toBeNull();
    });

    it("a repeated sign-out and a merge of accounts break nothing", async () => {
      // Ending an already-ended session is the second click of a double-clicker: nothing left of
      // it, and nothing else taken with it.
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const cookie = await s.issueToken(u);
      const bearer = await s.issueToken(u, 3_600_000, cookie);
      await s.revokeBrowserSession(u, cookie);
      await s.revokeBrowserSession(u, cookie);
      expect(await s.userIdForToken(bearer)).toBeNull();

      // A merge deletes the anonymous account's tokens with the account, so a browser session
      // ending afterwards belongs to the SURVIVOR — and still ends only its own browser.
      const anon = (await s.upsertDeviceUser(device(), "en")).userId;
      const real = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.mergeUsers(anon, real);
      const realCookie = await s.issueToken(real);
      const realBearer = await s.issueToken(real, 3_600_000, realCookie);
      const realPhone = await s.issueToken(real);
      await s.revokeBrowserSession(real, realCookie);
      expect(await s.userIdForToken(realCookie)).toBeNull();
      expect(await s.userIdForToken(realBearer)).toBeNull();
      expect(await s.userIdForToken(realPhone)).toBe(real);
    });

    it("MERGES meals across and DROPS the anonymous device identity", async () => {
      // The exact divergence that shipped between these two implementations. Dropping is required:
      // repointing would let plain device auth walk back in after a sign-out.
      const s = await open();
      const anonDevice = device();
      const anon = (await s.upsertDeviceUser(anonDevice, "en")).userId;
      const real = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.addIdentity(real, "apple", subject("real-sub"));

      await s.insertMeal(meal(anon, { kcal: 111 }));
      await s.insertMeal(meal(anon, { kcal: 222 }));
      await s.insertMeal(meal(real, { kcal: 333 }));
      const anonToken = await s.issueToken(anon);

      const moved = await s.mergeUsers(anon, real);
      expect(moved).toBe(2);

      const meals = await s.mealsForDate(real, "2026-08-01");
      expect(meals).toHaveLength(3);
      expect(meals.map((m) => m.kcal).sort((x, y) => x - y)).toEqual([111, 222, 333]);

      // The merged-away account is gone, its token is dead, and its device identity was dropped.
      expect(await s.getProfile(anon)).toBeNull();
      expect(await s.userIdForToken(anonToken)).toBeNull();
      expect(await s.userIdForIdentity("device", anonDevice)).toBeNull();

      // And re-authenticating with that device id lands on a NEW empty account.
      const back = await s.upsertDeviceUser(anonDevice, "en");
      expect(back.created).toBe(true);
      expect(back.userId).not.toBe(real);
      expect(await s.mealsForDate(back.userId, "2026-08-01")).toHaveLength(0);
    });

    it("erases everything on delete, releasing the provider subject", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.addIdentity(u, "apple", subject("to-be-released"));
      await s.insertMeal(meal(u));
      const token = await s.issueToken(u);

      await s.deleteUser(u);

      expect(await s.getProfile(u)).toBeNull();
      expect(await s.mealsForDate(u, "2026-08-01")).toHaveLength(0);
      expect(await s.userIdForToken(token)).toBeNull();
      // Released, so signing in again is a NEW account rather than a resurrection.
      expect(await s.userIdForIdentity("apple", subject("to-be-released"))).toBeNull();
    });

    // ── Portion corrections ────────────────────────────────────────────────────────────────
    //
    // The prior these produce is fed to the analyzer and is allowed to change its grams, so a
    // divergence between the implementations is a difference in the numbers a user is shown. The
    // median is the part most likely to drift — `percentile_cont` interpolates and a reducer that
    // took the lower of two middles would not — which is why neither store computes it in its own
    // idiom and both hand their rows to `portionPriorsFrom`.

    it("learns a portion prior as the median of a food's corrected ratios", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      await s.recordPortionCorrections(userId, [
        { name_en: "rice", grams_before: 100, grams_after: 125 },
        { name_en: "rice", grams_before: 200, grams_after: 300 },
      ]);
      // A second edit, so the rows do not all arrive in one call.
      await s.recordPortionCorrections(userId, [
        { name_en: "rice", grams_before: 100, grams_after: 175 },
        { name_en: "rice", grams_before: 100, grams_after: 200 },
      ]);
      // 1.25, 1.5, 1.75, 2 — an even sample, so the answer is the mean of the two middles and not
      // either of them. Every ratio here is exact in binary on purpose: this asserts the rule, not
      // the last bit of a float.
      expect(await s.portionPriors(userId)).toEqual([{ name: "rice", ratio: 1.625, n: 4 }]);
    });

    it("keeps a food out of the prior until it has been corrected enough times", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      await s.recordPortionCorrections(userId, [
        { name_en: "bread", grams_before: 100, grams_after: 150 },
        { name_en: "bread", grams_before: 100, grams_after: 150 },
      ]);
      // Two corrections is one afternoon, not a habit.
      expect(await s.portionPriors(userId)).toEqual([]);
      expect(await s.portionPriors(userId, 2)).toEqual([{ name: "bread", ratio: 1.5, n: 2 }]);
    });

    it("orders by how often a food was corrected and honours the limit", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const rows = [
        ...Array.from({ length: 4 }, () => ({ name_en: "pasta", grams_before: 100, grams_after: 150 })),
        ...Array.from({ length: 3 }, () => ({ name_en: "salad", grams_before: 100, grams_after: 50 })),
      ];
      await s.recordPortionCorrections(userId, rows);
      expect((await s.portionPriors(userId)).map((p) => p.name)).toEqual(["pasta", "salad"]);
      expect((await s.portionPriors(userId, 3, 1)).map((p) => p.name)).toEqual(["pasta"]);
    });

    it("never records a correction there is nothing to learn from", async () => {
      // A zero before is not a small portion, it is a division by zero — and one Infinity in the
      // sample takes the median with it.
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      await s.recordPortionCorrections(userId, [
        { name_en: "soup", grams_before: 0, grams_after: 300 },
        { name_en: "soup", grams_before: 100, grams_after: 150 },
        { name_en: "soup", grams_before: 100, grams_after: 150 },
        { name_en: "soup", grams_before: 100, grams_after: 150 },
      ]);
      expect(await s.portionPriors(userId)).toEqual([{ name: "soup", ratio: 1.5, n: 3 }]);
    });

    it("scopes the prior to the account that was corrected", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const { userId: other } = await s.upsertDeviceUser(device(), "en");
      await s.recordPortionCorrections(userId, Array.from({ length: 3 }, () => ({
        name_en: "rice", grams_before: 100, grams_after: 200,
      })));
      expect(await s.portionPriors(other)).toEqual([]);
    });

    it("carries portion corrections through an anonymous → real merge", async () => {
      // They are learned before anybody signs in — the camera is the first screen after onboarding
      // — so a merge that dropped them would throw away every measurement the app has of this
      // person's portions, at the moment they finally have an account to keep it on.
      const s = await open();
      const anon = (await s.upsertDeviceUser(device(), "en")).userId;
      const real = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.recordPortionCorrections(anon, Array.from({ length: 3 }, () => ({
        name_en: "rice", grams_before: 100, grams_after: 150,
      })));
      await s.mergeUsers(anon, real);
      expect(await s.portionPriors(real)).toEqual([{ name: "rice", ratio: 1.5, n: 3 }]);
    });

    it("erases portion corrections with the account", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      await s.recordPortionCorrections(userId, Array.from({ length: 3 }, () => ({
        name_en: "rice", grams_before: 100, grams_after: 150,
      })));
      await s.deleteUser(userId);
      expect(await s.portionPriors(userId)).toEqual([]);
    });

    // ── Onboarding ─────────────────────────────────────────────────────────────────────────
    //
    // The funnel is aggregated in JS by one implementation and in SQL by the other, so "both
    // produce the same numbers" is a claim that has to be tested rather than assumed. The median
    // is the one most likely to diverge: `percentile_cont` interpolates, and a hand-written median
    // that picked the lower of two middles would disagree on every even-sized sample.

    it("stores onboarding content and reads it back whole", async () => {
      const s = await open();
      // No assertion that it STARTS null. This is a single pinned row and Postgres keeps it
      // between runs, so "nothing has been saved yet" is true exactly once per database — the
      // same trap as the identity subjects above. The null case is covered in the engine tests,
      // which get a fresh store every time.
      // A SET, one revision per language (#358), written ONE LANGUAGE AT A TIME.
      const content = { ...DEFAULT_ONBOARDING_CONTENT, version: 7 };
      const german = { ...ONBOARDING_CONTENT.de!, version: 7 };
      const enV = await s.putOnboardingContent("en", content, 7);
      const deV = await s.putOnboardingContent("de", german, 7);
      const back = await s.getOnboardingContent();
      // Deep equality, not "it returned something". A jsonb column that stored the JSON as a
      // STRING round-trips without error and comes back unusable — the same bug the meal items
      // column had.
      expect(back).toEqual({ en: { ...content, version: enV }, de: { ...german, version: deV } });

      // THE MERGE IS THE STORE'S. Writing English must leave the German exactly where it was —
      // this used to be the engine's job, done by reading the set and writing the whole thing back,
      // which loses a language whenever two admins save at once.
      await s.putOnboardingContent("en", content, 7);
      expect((await s.getOnboardingContent())?.de).toEqual({ ...german, version: deV });

      // ONE COUNTER ACROSS ALL EIGHT, assigned against the row rather than against a read: three
      // saves are three numbers, whichever languages they were made in.
      expect(new Set([enV, deV, (await s.getOnboardingContent())!.en!.version]).size).toBe(3);
      expect(deV).toBeGreaterThan(enV);
      // And the floor is a floor, not the answer — a save asking for a number already taken gets
      // the next free one instead of colliding with it.
      expect(await s.putOnboardingContent("en", content, 1)).toBeGreaterThan(deV);
    });

    // ── The stored prompts ─────────────────────────────────────────────────────────────────
    //
    // GLOBAL ROWS, in a port whose every other read and write is scoped to one account. That is
    // safe for one reason and it is worth stating: a prompt is not anybody's data. It is the
    // instruction this server sends on behalf of every user, the same text for all of them, and
    // it is written only by the admin role and read only by the LLM transport. No `userId` reaches
    // these three methods, so there is no query here that could be widened past one — the failure
    // mode the scoping rule exists to prevent cannot be expressed. A per-user prompt would be a
    // different feature, and it would need the scoping.

    /**
     * Put the shipped text back as the newest revision.
     *
     * THE ONE FIXTURE IN THIS FILE THAT IS GLOBAL AND LIVE. Everything else here is scoped to a
     * user or made unique per run, so Postgres keeping it between runs costs nothing. A prompt row
     * is what the server SENDS: left behind, `stored coach <uuid>` is the live coach prompt of
     * whatever database this suite was pointed at, and the next person to run the backend against
     * it gets a model answering from a test fixture with nothing on screen to say so.
     *
     * Appended rather than deleted, because the table is append-only and this is exactly the event
     * it records: the text changed, and then it changed back. Called from the suite's `afterAll`,
     * which a failing assertion cannot skip.
     */
    const restorePrompts = async (s: Store) => {
      for (const key of PROMPT_KEYS) await s.putPrompt(key, PROMPT_DEFAULTS[key], "shipped");
    };

    it("comes up holding the shipped text for every prompt", async () => {
      // The invariant both implementations owe, by different means: `memoryStore` writes these rows
      // in its constructor, `postgresStore` runs `syncShippedPrompts` at boot. If they ever stop
      // agreeing, every test in this repo is reading prompts out of a store that production does
      // not resemble.
      //
      // Asserted over the HISTORY rather than the live row, so the test does not depend on running
      // before the ones below that write an admin revision. What it pins is that the shipped text
      // is in this store and is marked as the shipper's.
      const s = await open();
      for (const key of PROMPT_KEYS) {
        const shipped = (await s.promptRevisions(key))
          .filter((r) => r.source === "shipped" && r.text === PROMPT_DEFAULTS[key]);
        expect(shipped.length, `no shipped revision of "${key}" — this store did not seed itself`)
          .toBeGreaterThan(0);
      }
    });

    it("stores and reads back every prompt key the code expects", async () => {
      const s = await open();
      // The divergence check with a database behind it: Postgres refuses a key its check
      // constraint does not carry, so a seventh prompt added to PROMPT_KEYS and not to the schema
      // fails HERE, naming itself, rather than in production on an admin's first save.
      for (const key of PROMPT_KEYS) {
        const text = `stored ${key} ${RUN}`;
        const version = await s.putPrompt(key, text, "admin").catch((e: unknown) => {
          throw new Error(`the store refused prompt key "${key}", which the code sends: ${(e as Error)?.message ?? e}`);
        });
        expect(version).toBeGreaterThan(0);
        const live = (await s.getPrompts()).find((p) => p.key === key);
        expect(live, `prompt key "${key}" did not survive a round trip through the store`).toBeDefined();
        expect(live!.text).toBe(text);
      }
    });

    it("keeps every revision, and serves the newest as live", async () => {
      const s = await open();
      // The whole reason this table is append-only. "What prompt produced this analysis" is
      // unanswerable the moment an edit overwrites its predecessor, and a prompt edit that changes
      // model behaviour with no record is the failure this storage exists to prevent.
      const first = await s.putPrompt("route", `first ${RUN}`, "admin");
      const second = await s.putPrompt("route", `second ${RUN}`, "admin");
      expect(second).toBe(first + 1);

      const live = (await s.getPrompts()).find((p) => p.key === "route");
      expect(live!.text).toBe(`second ${RUN}`);
      expect(live!.version).toBe(second);

      const history = await s.promptRevisions("route");
      expect(history[0]!.version).toBe(second);
      expect(history.map((r) => r.text)).toContain(`first ${RUN}`);
      // Newest first, and each revision carries when it went live.
      expect(history[0]!.updated_at >= history[1]!.updated_at).toBe(true);
    });

    it("gives one prompt per key, and a write to one leaves the others alone", async () => {
      const s = await open();
      await s.putPrompt("coach", `coach ${RUN}`, "admin");
      await s.putPrompt("analysis", `analysis ${RUN}`, "admin");
      const live = await s.getPrompts();
      expect(live.filter((p) => p.key === "coach")).toHaveLength(1);
      expect(live.find((p) => p.key === "coach")!.text).toBe(`coach ${RUN}`);
      expect(live.find((p) => p.key === "analysis")!.text).toBe(`analysis ${RUN}`);
    });

    it("stores notification copy in its own row, not the onboarding one", async () => {
      const s = await open();
      const edited = {
        ...DEFAULT_NOTIFICATION_COPY,
        evening: { ...DEFAULT_NOTIFICATION_COPY.evening, title: `Evening ${RUN}` },
      };
      await s.putNotificationCopy("en", edited);
      expect((await s.getNotificationCopy())?.en?.evening.title).toBe(`Evening ${RUN}`);
      // Saving one must not disturb the other: two admin screens, two rows.
      await s.putOnboardingContent("en", { ...DEFAULT_ONBOARDING_CONTENT, version: 99 }, 99);
      expect((await s.getNotificationCopy())?.en?.evening.title).toBe(`Evening ${RUN}`);
      // And here too the store merges rather than replaces: German survives an English save.
      const german = { ...DEFAULT_NOTIFICATION_COPY, evening: { title: `Abend ${RUN}`, body: "{plan}" } };
      await s.putNotificationCopy("de", german);
      await s.putNotificationCopy("en", edited);
      expect((await s.getNotificationCopy())?.de?.evening.title).toBe(`Abend ${RUN}`);
    });

    it("stores the example meal table whole, as an object, in one row (#4021)", async () => {
      const s = await open();
      const table = { ...DEFAULT_EXAMPLE_TABLE, default: { ...DEFAULT_EXAMPLE_TABLE.default, title: { en: `Plate ${RUN}` } } };
      const read = (await s.getOnboardingExamples())?.version ?? 0;
      const saved = await s.putOnboardingExamples(table, read);
      expect(saved).toBe(read + 1);
      expect(await s.getOnboardingExamples()).toEqual({ table, version: read + 1 });
      // A save against the version it read, and only that one: the stale one writes nothing.
      expect(await s.putOnboardingExamples(DEFAULT_EXAMPLE_TABLE, read)).toBeNull();
      // A second save replaces, it does not merge: a removed country row is gone.
      const { br: _br, ...withoutBr } = table;
      expect(await s.putOnboardingExamples(withoutBr, saved!)).toBe(saved! + 1);
      expect((await s.getOnboardingExamples())?.table.br).toBeUndefined();
    });

    it("seeds push templates once, never over an edit, and lists what it holds", async () => {
      const s = await open();
      const at = new Date().toISOString();
      const row = (variant: string, body: string) => ({
        key: `probe-${RUN}` as never, lang: "vi" as const, variant, title: `T ${RUN}`, body, status: "reviewed" as const,
        reviewed_by: "migration", reviewed_at: at, updated_at: at,
      });
      await s.seedPushTemplates([row("default", `seed ${RUN}`), row("empty", `seed-empty ${RUN}`)]);
      // An admin's edit lands; a second boot's seed must not take it back.
      await s.putPushTemplate({ ...row("default", `edited ${RUN}`), status: "draft", reviewed_by: null, reviewed_at: null });
      await s.seedPushTemplates([row("default", `seed ${RUN}`)]);
      const mine = (await s.listPushTemplates()).filter((r) => r.key === (`probe-${RUN}` as never));
      const byVariant = Object.fromEntries(mine.map((r) => [r.variant, r]));
      expect(byVariant.default!.body).toBe(`edited ${RUN}`);
      expect(byVariant.default!.status).toBe("draft");
      expect(byVariant.default!.reviewed_by).toBeNull();
      expect(byVariant.default!.reviewed_at).toBeNull();
      expect(byVariant.empty!.body).toBe(`seed-empty ${RUN}`);
      expect(byVariant.empty!.reviewed_by).toBe("migration");
      expect(new Date(byVariant.empty!.reviewed_at!).toISOString()).toBe(at);
    });

    it("ignores an onboarding event id it has already stored", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const at = new Date().toISOString();
      const e = { id: `dup-${RUN}`, sessionId: `sess-${RUN}`, place: "sex" as const, action: "view" as const, contentVersion: 1, at };

      expect(await s.recordOnboardingEvents(u, [e])).toBe(1);
      expect(await s.recordOnboardingEvents(u, [e])).toBe(0);
    });

    it("stores an onboarding event's context columns, null where none was stamped (ieat-app#3196)", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const at = new Date().toISOString();
      const ev = (id: string, ms: number) => ({ id: `${id}-${RUN}`, sessionId: `ctx-${RUN}`, place: "goal" as const, action: "view" as const, contentVersion: 1, at: new Date(Date.parse(at) + ms).toISOString() });
      const context = {
        surface: "app" as const, brand: "eait" as const, app_version: "1.4.2", build: "187", ota_update_id: "u-1",
        channel: "testflight" as const, lang: "de" as const, country: "de", experiment_id: "exp-1", arm: "42",
        template: "hero@3", paywall_offering: null,
      };
      await s.recordOnboardingEvents(u, [ev("stamped", 0)], context);
      // The offering is the row's own too (ieat-app#3401): the device reports what it drew.
      await s.recordOnboardingEvents(u, [{ ...ev("own", 500), template: "plate@2", paywallOffering: "exit_offer" }], context);
      await s.recordOnboardingEvents(u, [ev("bare", 1000)]);
      const [row] = (await s.adminOnboardingFlow({ userId: u, range: { from: null, to: null } })).rows;
      expect(row!.events!.map((e) => e.context)).toEqual([
        context,
        { ...context, template: "plate@2", paywall_offering: "exit_offer" },
        { surface: null, brand: null, app_version: null, build: null, ota_update_id: null, channel: null,
          lang: null, country: null, experiment_id: null, arm: null, template: null, paywall_offering: null },
      ]);
    });

    it("aggregates the funnel identically in both implementations", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const at = new Date().toISOString();
      const sid = `funnel-${RUN}`;
      const ev = (n: number, over: Record<string, unknown>) => ({
        id: `${sid}-${n}`, sessionId: sid, place: "goal" as const, action: "view" as const,
        contentVersion: 1, at, ...over,
      });

      // Measured as a DELTA. The funnel is instance-wide by definition — it is the admin's view of
      // every user — so it carries rows from the other tests in this suite, and against real
      // Postgres it carries rows from every earlier run today. Absolute counts here would pass
      // exactly once per database.
      const before = await s.onboardingFunnel({ from: null, to: null });
      await s.recordOnboardingEvents(u, [
        ev(1, {}),
        ev(2, { action: "answer", field: "goal", value: "lose", ms: 1000 }),
        ev(3, { action: "answer", field: "goal", value: "gain", ms: 3000 }),
        ev(4, { action: "back" }),
        ev(5, { action: "reject", field: "goal" }),
        ev(6, { place: "summary", action: "complete" }),
        // The same person back on the screen: a second view, not a second person.
        ev(7, {}),
      ] as never);
      const after = await s.onboardingFunnel({ from: null, to: null });

      const delta = (key: "views" | "people" | "answers" | "backs" | "rejects") =>
        (after.rows.find((r) => r.place === "goal")?.[key] ?? 0)
        - (before.rows.find((r) => r.place === "goal")?.[key] ?? 0);

      expect(delta("views")).toBe(2);
      expect(delta("people")).toBe(1);
      expect(delta("answers")).toBe(2);
      expect(delta("backs")).toBe(1);
      expect(delta("rejects")).toBe(1);
      expect(after.sessions - before.sessions).toBe(1);
      expect(after.completed - before.completed).toBe(1);
      // Two samples, so the median is their mean. Both implementations must say 2000 — and they
      // must agree on it: `percentile_cont` interpolates, and a hand-written median that took the
      // lower of two middles would answer 1000 on every even-sized sample.
      expect(after.rows.find((r) => r.place === "goal")!.medianMs).toBe(2000);
    });

    it("erases a user's funnel rows with the account", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const sid = `erase-${RUN}`;
      // `pace` is used by no other test here, so its count is this test's alone.
      const views = async () =>
        (await s.onboardingFunnel({ from: null, to: null })).rows.find((r) => r.place === "pace")?.views ?? 0;

      const before = await views();
      await s.recordOnboardingEvents(u, [{
        id: `${sid}-1`, sessionId: sid, place: "pace", action: "view", contentVersion: 1,
        at: new Date().toISOString(),
      }] as never);
      expect(await views()).toBe(before + 1);

      await s.deleteUser(u);

      // Back to where it started. Onboarding promises erasure while asking about the user's
      // kidneys; the analytics table is not an exception to that sentence.
      expect(await views()).toBe(before);
    });

    // ── The per-account funnel (calodex#812) ──────────────────────────────────────────────────

    it("adminOnboardingFlow lists accounts newest first, staff out, and reads one account's journal", async () => {
      const s = await open();
      const u1 = (await s.upsertDeviceUser(device(), "en")).userId;
      const u2 = (await s.upsertDeviceUser(device(), "de")).userId;
      const staff = (await s.upsertDeviceUser(device(), "en")).userId;
      const run = `flow-${RUN}`;
      // u1's run is the OLDER one; u2's is newest — the list must order u2 first.
      const older = new Date(Date.now() - 60000).toISOString();
      const newer = new Date().toISOString();
      const ev = (sid: string, n: number, over: Record<string, unknown>) => ({
        id: `${run}-${sid}-${n}`, sessionId: `${run}-${sid}`, place: "goal" as const,
        action: "view" as const, contentVersion: 1, at: older, ...over,
      });
      await s.recordOnboardingEvents(u1, [
        ev("one", 1, {}),
        ev("one", 2, { place: "summary", action: "view", at: older }),
        ev("one", 3, { action: "complete", at: older }),
      ] as never);
      await s.recordOnboardingEvents(u2, [ev("two", 1, { at: newer })] as never);
      await s.recordOnboardingEvents(staff, [ev("staff", 1, { at: newer })] as never);
      await s.setStaff(staff, true);
      // u1 paid AFTER starting: the earliest recorded grant lands at or after the run's start.
      const grantAt = new Date(Date.now() - 30000).toISOString();
      await s.putEntitlement(u1, {
        expiresAt: new Date(Date.now() + 86400000 * 30).toISOString(),
        productId: "monthly_499", eventAt: grantAt,
      });

      const page = await s.adminOnboardingFlow({ range: { from: null, to: null } });
      const r1 = page.rows.find((r) => r.userId === u1);
      const r2 = page.rows.find((r) => r.userId === u2);
      expect(r1).toBeDefined(); expect(r2).toBeDefined();
      // Newest first: u2's run started later, so it must sit ahead of u1's wherever they land.
      expect(page.rows.findIndex((r) => r.userId === u2)).toBeLessThan(page.rows.findIndex((r) => r.userId === u1));
      // A staff-flagged account stays out of the list — `onboardingFunnel`'s population.
      expect(page.rows.some((r) => r.userId === staff)).toBe(false);
      expect(r1!.sessions).toBe(1);
      expect(r1!.completed).toBe(true);
      expect(r1!.lastPlace).toBe("goal");
      expect(r1!.sawPaywallAt).not.toBeNull();
      expect(r1!.entitlement?.productId).toBe("monthly_499");
      expect(r1!.entitledAt).toBe(grantAt);
      expect(r2!.entitlement).toBeNull();

      // ONE account's journal, scoped by the argument — the staff one answers too.
      const one = await s.adminOnboardingFlow({ userId: u1, range: { from: null, to: null } });
      expect(one.rows.length).toBe(1);
      expect(one.rows[0]!.events!.map((e) => `${e.place}:${e.action}`))
        .toEqual(["goal:view", "summary:view", "goal:complete"]);
      const staffOne = await s.adminOnboardingFlow({ userId: staff, range: { from: null, to: null } });
      expect(staffOne.rows.length).toBe(1);
      expect(staffOne.rows[0]!.events!.length).toBe(1);

      // Keyset paging: the first page's tail continues, and an unknown cursor is an empty page.
      const first = await s.adminOnboardingFlow({ range: { from: null, to: null }, limit: 1 });
      expect(first.rows.length).toBe(1);
      if (first.nextCursor !== null) {
        const rest = await s.adminOnboardingFlow({ range: { from: null, to: null }, limit: 1, cursor: first.nextCursor });
        expect(rest.rows.length).toBe(1);
        expect(rest.rows[0]!.userId).not.toBe(first.rows[0]!.userId);
      }
      const gone = await s.adminOnboardingFlow({ range: { from: null, to: null }, cursor: "not-a-cursor" });
      expect(gone.rows).toEqual([]);

      // A half-formed cursor — good uuid half, unusable stamp half — is the same empty page on
      // both stores, never a 500 at Postgres' `::timestamptz` cast.
      const halfFormed = await s.adminOnboardingFlow({
        range: { from: null, to: null }, cursor: `garbage~${u2}` });
      expect(halfFormed.rows).toEqual([]);
      expect(halfFormed.nextCursor).toBeNull();

      // The cursor is a POSITION, not a row lookup: a cursor naming u2's start continues the
      // walk after that position even with u2 out of the population (here through `staffIds`),
      // where an exact-match store would answer the empty page.
      const rest2 = await s.adminOnboardingFlow({
        range: { from: null, to: null }, limit: 50, cursor: `${newer}~${u2}`, staffIds: [u2] });
      expect(rest2.rows.some((r) => r.userId === u2)).toBe(false);
      expect(rest2.rows.some((r) => r.userId === u1)).toBe(true);

      // A named account with no events in the window still answers: the row, empty journal.
      const quiet = (await s.upsertDeviceUser(device(), "en")).userId;
      const none = await s.adminOnboardingFlow({ userId: quiet, range: { from: null, to: null } });
      expect(none.rows.length).toBe(1);
      expect(none.rows[0]!.startedAt).toBeNull();
      expect(none.rows[0]!.sessions).toBe(0);
      expect(none.rows[0]!.events).toEqual([]);
      // And a userId naming nobody is an empty answer, not an error — both stores.
      expect((await s.adminOnboardingFlow({
        userId: crypto.randomUUID(), range: { from: null, to: null } })).rows).toEqual([]);
      expect((await s.adminOnboardingFlow({
        userId: "not-a-uuid", range: { from: null, to: null } })).rows).toEqual([]);
    });

    // ieat-app#3136: the plans sheet is an onboarding place. A decline used to leave the run's
    // last screen reading "sign-up", because the paywall was never a place the journal could name.
    it("adminOnboardingFlow reports a paywall decline as last place paywall, in its run", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const t0 = Date.now();
      const isoAt = (ms: number) => new Date(t0 + ms).toISOString();
      const sid = `paywall-${RUN}`;
      // The journal a declining build 131+ user sends: questions done, the plan seen, the sign-up
      // linked, the sheet shown and closed without a purchase — one run, one session.
      const ev = (n: number, over: Record<string, unknown>) => ({
        id: `${sid}-${n}`, sessionId: sid, place: "summary" as const, action: "view" as const,
        contentVersion: 1, at: isoAt(n * 1000), ...over,
      });
      await s.recordOnboardingEvents(u, [
        ev(1, { action: "complete" }),
        ev(2, { place: "signup" }),
        ev(3, { place: "paywall" }),
        ev(4, { place: "paywall", action: "answer", field: "paywall", value: "declined" }),
      ] as never);

      const { rows } = await s.adminOnboardingFlow({ userId: u, range: { from: null, to: null } });
      expect(rows.length).toBe(1);
      expect(rows[0]!.lastPlace).toBe("paywall");
      expect(rows[0]!.paywallResult).toBe("declined");
      expect(rows[0]!.sessions).toBe(1);
      expect(rows[0]!.completed).toBe(true);
      // The journal line keeps the answer's word, so the row can read "paywall · declined".
      expect(rows[0]!.events!.at(-1)).toMatchObject({ place: "paywall", action: "answer", value: "declined" });

      // And the LATEST paywall answer is the result — a decline later purchased reads purchased.
      await s.recordOnboardingEvents(u, [
        ev(5, { place: "paywall", action: "answer", field: "paywall", value: "purchased" }),
      ] as never);
      const after = (await s.adminOnboardingFlow({ userId: u, range: { from: null, to: null } })).rows;
      expect(after[0]!.paywallResult).toBe("purchased");
    });

    it("adminOnboardingFlow's list narrows by the funnel dimensions", async () => {
      const s = await open();
      const app = (await s.upsertDeviceUser(device(), "en")).userId;
      const web = (await s.upsertDeviceUser(device(), "en")).userId;
      const t0 = Date.now();
      const ev = (userId: string, surface: string) => s.recordOnboardingEvents(userId, [{
        id: `${RUN}-${surface}`, sessionId: `${RUN}-${surface}`, place: "goal", action: "view",
        contentVersion: 1, at: new Date(t0).toISOString(),
      } as never], { surface, app_version: "3.1", lang: "en", country: "DE", experiment_id: "x1", arm: "7" } as never);
      await ev(app, "app");
      await ev(web, "web");
      const ids = async (filters: FunnelFilters) => (await s.adminOnboardingFlow({
        range: { from: null, to: null }, includeTesters: true, filters,
      })).rows.map((r) => r.userId);
      expect(await ids({ surface: "web" })).toContain(web);
      expect(await ids({ surface: "web" })).not.toContain(app);
      expect(await ids({ app_version: "3.1", experiment_id: "x1", arm: "7" })).toEqual(expect.arrayContaining([app, web]));
      expect(await ids({ lang: "de" })).not.toContain(web);
    });

    it("adminOnboardingFlow carries exit-offer evidence and the server's exit-offer purchase", async () => {
      const s = await open();
      const legacy = (await s.upsertDeviceUser(device(), "en")).userId;
      const explicit = (await s.upsertDeviceUser(device(), "en")).userId;
      const none = (await s.upsertDeviceUser(device(), "en")).userId;
      const t0 = Date.now();
      const isoAt = (ms: number) => new Date(t0 + ms).toISOString();
      const sid = `exit-offer-${RUN}`;
      const ev = (userRun: string, n: number, over: Record<string, unknown>) => ({
        id: `${sid}-${userRun}-${n}`, sessionId: `${sid}-${userRun}`, place: "paywall" as const,
        action: "view" as const, contentVersion: 1, at: isoAt(n * 1000), ...over,
      });
      // The 1.1.52 shape: no paywall_offer place yet, but the sheet's result row carries the
      // offering the device had actually drawn when it closed.
      await s.recordOnboardingEvents(legacy, [
        ev("legacy", 1, {}),
        ev("legacy", 2, { action: "answer", field: "paywall", value: "declined", paywallOffering: "exit_offer" }),
      ] as never);
      // The newer shape names the interstitial itself.
      await s.recordOnboardingEvents(explicit, [
        ev("explicit", 1, {}),
        ev("explicit", 2, { place: "paywall_offer" }),
      ] as never);

      const row = async (u: string) => (await s.adminOnboardingFlow({ userId: u, range: { from: null, to: null } })).rows[0]!;
      expect((await row(legacy)).exitOfferSeen).toBe(true);
      expect((await row(legacy)).exitOfferBoughtAt).toBeNull();
      // A build that names the paywall view itself is evidence it stood in the run's path —
      // the web surface's rows are these, never a summary/health view.
      expect((await row(legacy)).sawPaywallAt).toBe(isoAt(1000));
      expect((await row(legacy)).exitOfferSeenAt).toBe(isoAt(2000));
      expect((await row(explicit)).exitOfferSeen).toBe(true);
      expect((await row(explicit)).sawPaywallAt).toBe(isoAt(1000));
      expect((await row(explicit)).exitOfferSeenAt).toBe(isoAt(2000));
      expect((await row(none)).exitOfferSeen).toBe(false);
      expect((await row(none)).exitOfferBoughtAt).toBeNull();

      const boughtAt = isoAt(10_000);
      await s.recordRevenueCatEvent(rcEvent(legacy, {
        presentedOfferingId: "exit_offer", eventAt: boughtAt, acquisition: null, offerCode: null,
      }));
      expect((await row(legacy)).exitOfferBoughtAt).toBe(boughtAt);
      // A purchase of the ordinary plans is not the exit offer's outcome.
      await s.recordRevenueCatEvent(rcEvent(explicit, {
        presentedOfferingId: "default", eventAt: boughtAt, acquisition: null, offerCode: null,
      }));
      expect((await row(explicit)).exitOfferBoughtAt).toBeNull();
      // List mode carries the same fields, not only the single-account journal read.
      const page = await s.adminOnboardingFlow({ range: { from: null, to: null }, includeTesters: true });
      expect(page.rows.find((r) => r.userId === legacy)).toMatchObject({ exitOfferSeen: true, exitOfferBoughtAt: boughtAt });
    });

    it("adminOnboardingFlow's leftAt keeps only accounts whose run's last screen it is (#814)", async () => {
      const s = await open();
      const t0 = Date.now();
      const isoAt = (ms: number) => new Date(t0 + ms).toISOString();
      const run = `left-${RUN}`;
      const mk = async () => (await s.upsertDeviceUser(device(), "en")).userId;
      // `barrier` is a screen no other fixture leaves anybody on, so the filtered population
      // is this test's alone — the unfiltered list stays instance-wide.
      const ev = (who: string, n: number, over: Record<string, unknown>) => ({
        id: `${run}-${who}-${n}`, sessionId: `${run}-${who}`, place: "barrier" as const,
        action: "view" as const, contentVersion: 42, at: isoAt(0), ...over,
      });
      // A and A2 stopped ON barrier — the drill-down's rows, A2's run the newer one. B went
      // on to finish; C's last screen is barrier too but a `complete` closed the run on it —
      // a finished run is not a drop, whatever screen it ended on.
      const uA = await mk(), uA2 = await mk(), uB = await mk(), uC = await mk();
      await s.recordOnboardingEvents(uA, [ev("a", 1, { at: isoAt(1000) })] as never);
      await s.recordOnboardingEvents(uA2, [ev("a2", 1, { at: isoAt(2000) })] as never);
      await s.recordOnboardingEvents(uB, [
        ev("b", 1, { at: isoAt(3000) }),
        ev("b", 2, { place: "summary", action: "complete", at: isoAt(4000) }),
      ] as never);
      await s.recordOnboardingEvents(uC, [
        ev("c", 1, { at: isoAt(5000) }),
        ev("c", 2, { action: "complete", at: isoAt(6000) }),
      ] as never);

      // The window opens at this test's own start: `barrier` rows left by earlier runs on a
      // database that is not fresh were RECEIVED before it, so they are outside the answer.
      const range = { from: new Date(t0), to: null };
      const page = await s.adminOnboardingFlow({ range, leftAt: "barrier" });
      const ids = page.rows.map((r) => r.userId);
      expect(ids).toContain(uA);
      expect(ids).toContain(uA2);
      expect(ids).not.toContain(uB);
      expect(ids).not.toContain(uC);

      // A place no screen has is an empty page, not an error.
      expect((await s.adminOnboardingFlow({ range, leftAt: "nowhere" })).rows).toEqual([]);

      // The filter composes with the keyset: limit 1 pages A2 then A, nobody skipped.
      const first = await s.adminOnboardingFlow({ range, leftAt: "barrier", limit: 1 });
      expect(first.rows.length).toBe(1);
      expect(first.rows[0]!.userId).toBe(uA2);
      expect(first.nextCursor).not.toBeNull();
      const rest = await s.adminOnboardingFlow({
        range, leftAt: "barrier", limit: 1, cursor: first.nextCursor! });
      expect(rest.rows.map((r) => r.userId)).toEqual([uA]);
      expect(rest.nextCursor).toBeNull();

      // The journal's events carry the revision the run was stamped with — the run header's
      // "content vN" reads this field, and the Postgres select names the column now.
      const one = await s.adminOnboardingFlow({ userId: uA, range });
      expect(one.rows[0]!.events!.map((e) => e.contentVersion)).toEqual([42]);
    });

    it("carries the bonus fields and a lapsed record RAW — liveness is the engine's call", async () => {
      const s = await open();
      const referrer = (await s.upsertDeviceUser(device(), "en")).userId;
      const bonus = (await s.upsertDeviceUser(device(), "en")).userId;
      const lapsed = (await s.upsertDeviceUser(device(), "en")).userId;
      const at = new Date().toISOString();
      const ev = (tag: string) => [{ id: `${tag}-${RUN}`, sessionId: `${tag}-${RUN}`,
        place: "goal" as const, action: "view" as const, contentVersion: 1, at }] as never;
      await s.recordOnboardingEvents(bonus, ev(`bon-${RUN}`));
      await s.recordOnboardingEvents(lapsed, ev(`lap-${RUN}`));
      expect(await s.redeemReferral(bonus, (await s.referralOf(referrer))!.code, 7)).toBe("ok");
      // A grant whose expiry already ran out: the record still exists, and the row must carry
      // it — `hasRecord` is the event stamp's presence, not the clock's position; the engine
      // reads "cancelled" off what this row returns.
      await s.putEntitlement(lapsed, {
        expiresAt: new Date(Date.now() - 86400000).toISOString(),
        productId: "monthly_499", eventAt: new Date(Date.now() - 2 * 86400000).toISOString() });
      const page = await s.adminOnboardingFlow({ range: { from: null, to: null } });
      const rb = page.rows.find((r) => r.userId === bonus)!;
      const rl = page.rows.find((r) => r.userId === lapsed)!;
      expect(rb.bonusUntil).not.toBeNull();
      expect(rb.bankedDays).toBe(0);
      expect(rl.bonusUntil).toBeNull();
      expect(rl.bankedDays).toBe(0);
      expect(rl.entitlement).not.toBeNull();
      expect(rl.entitlement!.expiresAt).not.toBeNull();
    });

    it("counts conversion to paid off the entitlement record, per run (#812)", async () => {
      const s = await open();
      const t0 = Date.now();
      const isoAt = (ms: number) => new Date(t0 + ms).toISOString();
      const run = `paid-${RUN}`;
      const ev = (sid: string, n: number, over: Record<string, unknown>) => ({
        id: `${run}-${sid}-${n}`, sessionId: `${run}-${sid}`, place: "goal" as const,
        action: "view" as const, contentVersion: 1, at: isoAt(0), ...over,
      });
      // Window on `received_at` from this test's start: every earlier test's events arrived
      // before it, so the funnel's `paid` block here is this fixture's alone — absolute counts.
      const range = { from: new Date(t0), to: null };

      const mk = async () => (await s.upsertDeviceUser(device(), "en")).userId;
      const uConv = await mk(), uTrial = await mk(), uLife = await mk(),
        uEdge = await mk(), uPre = await mk(), uTwo = await mk(),
        uStaff = await mk(), uCfg = await mk();

      await s.recordOnboardingEvents(uConv, [ev("conv", 1, {})] as never);
      await s.recordOnboardingEvents(uTrial, [ev("trial", 1, {})] as never);
      await s.recordOnboardingEvents(uLife, [ev("life", 1, {})] as never);
      await s.recordOnboardingEvents(uEdge, [ev("edge", 1, {})] as never);
      await s.recordOnboardingEvents(uPre, [ev("pre", 1, {})] as never);
      // ONE account, TWO runs — conversion counts per run, not per account.
      await s.recordOnboardingEvents(uTwo, [
        ev("two-a", 1, {}), ev("two-b", 1, { at: isoAt(600000) }),
      ] as never);
      await s.recordOnboardingEvents(uStaff, [ev("stf", 1, {})] as never);
      await s.recordOnboardingEvents(uCfg, [ev("cfg", 1, {})] as never);
      await s.setStaff(uStaff, true);

      const sub = (pid: string, eventAt: string, extra: Record<string, unknown> = {}) => ({
        expiresAt: isoAt(86400000), productId: pid, eventAt, ...extra,
      });
      // Grants at or after the run's start convert it; one before does not.
      await s.putEntitlement(uConv, sub(`m-${RUN}`, isoAt(1800000)));
      await s.putEntitlement(uTrial, sub(`t-${RUN}`, isoAt(3600000), { trial: true }));
      await s.putEntitlement(uLife, {
        lifetimeProductId: `l-${RUN}`, productId: `l-${RUN}`, eventAt: isoAt(7200000) });
      await s.putEntitlement(uEdge, sub(`e-${RUN}`, isoAt(0)));   // exactly at start — `>=` converts
      await s.putEntitlement(uPre, sub(`p-${RUN}`, isoAt(-3600000))); // predates the run — not caused by it
      await s.putEntitlement(uTwo, sub(`m-${RUN}`, isoAt(2400000)));
      await s.putEntitlement(uStaff, sub(`s-${RUN}`, isoAt(1800000)));
      await s.putEntitlement(uCfg, sub(`c-${RUN}`, isoAt(1800000)));

      const f = await s.onboardingFunnel(range, [uCfg]);
      // uConv + uTwo(×2 runs) + uTrial + uLife + uEdge convert; uPre, uStaff and uCfg do not.
      expect(f.paid.converted).toBe(6);
      // `trial` is an overlay: the trialing run counts here AND in its product's row.
      expect(f.paid.trial).toBe(1);
      const products = Object.fromEntries(f.paid.products.map((p) => [`${p.lifetime}|${p.productId}`, p.n]));
      expect(products[`false|m-${RUN}`]).toBe(3);   // uConv + uTwo's two runs, one product id
      expect(products[`false|t-${RUN}`]).toBe(1);
      expect(products[`true|l-${RUN}`]).toBe(1);
      expect(products[`false|e-${RUN}`]).toBe(1);
      // Deltas to grant: [0, 1800000, 1800000, 2400000, 3600000, 7200000] — even count, so the
      // two middles' mean. `percentile_cont` and the hand median must both say 2100000.
      expect(f.paid.medianMs).toBe(2100000);
    });

    // ── Distribution channel and testers (ieat-app#2899) ─────────────────────────────────────
    //
    // A TestFlight install or a sandbox purchase was counted beside App Store users; a tester is an
    // account whose app LAST reported testflight or dev, or whose latest grant was sandbox. Both
    // stores must agree on who that is, because Postgres holds it as a generated column and the
    // memory store as a function.
    describe("distribution channel and testers (ieat-app#2899)", () => {
      const row = async (s: Store, id: string, channel?: "appstore" | "testflight" | "dev" | "unknown") =>
        (await s.adminListUsers({ q: id, limit: 10, today: "2026-11-15", ...(channel ? { channel } : {}) })).rows[0];

      it("keeps the latest channel and the first, and writes nothing for an unknown account", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        expect(await row(s, u)).toMatchObject({ channel: null, channelFirst: null });
        await s.setChannel(u, "testflight");
        expect(await row(s, u)).toMatchObject({ channel: "testflight", channelFirst: "testflight" });
        await s.setChannel(u, "appstore");
        expect(await row(s, u)).toMatchObject({ channel: "appstore", channelFirst: "testflight" });
        // Unchanged: still the same pair.
        await s.setChannel(u, "appstore");
        expect(await row(s, u)).toMatchObject({ channel: "appstore", channelFirst: "testflight" });
        const nobody = crypto.randomUUID();
        await s.setChannel(nobody, "dev");
        expect(await row(s, nobody)).toBeUndefined();
      });

      it("filters the accounts list by latest channel, `unknown` being none reported", async () => {
        const s = await open();
        const since = new Date();
        const mk = async () => (await s.upsertDeviceUser(device(), "en")).userId;
        // These five accounts and the independent list reads below are parallel on purpose: they
        // share no state, and serialising every round trip made the test itself a loaded-host
        // timeout rather than a check of the filter.
        const [app, tf, dv, none, moved] = await Promise.all([mk(), mk(), mk(), mk(), mk()]);
        // Accounts other suites create in the same database after `since` are newer than these five,
        // so they come first in the list. Twelve of them push these past any single page.
        await Promise.all(Array.from({ length: 12 }, mk));
        await Promise.all([
          s.setChannel(app, "appstore"),
          s.setChannel(tf, "testflight"),
          s.setChannel(dv, "dev"),
          (async () => { await s.setChannel(moved, "testflight"); await s.setChannel(moved, "appstore"); })(),
        ]);
        // Every page, not the first: the store is shared with other suites, so one page of ten can
        // hold none of these accounts. The walk ends on the null cursor, never on a count, and it
        // is BOUNDED ABOVE — the history suites leave accounts the store clock dates far ahead, so
        // an unbounded walk pages them all before reaching these five (#1400).
        const until = new Date();
        const listed = async (channel?: "appstore" | "testflight" | "dev" | "unknown") => {
          const ids = new Set<string>();
          let cursor: string | undefined;
          do {
            const page = await s.adminListUsers({
              limit: 10, today: "2026-11-15", from: since, to: until, ...(channel ? { channel } : {}), ...(cursor ? { cursor } : {}),
            });
            for (const r of page.rows) ids.add(r.userId);
            cursor = page.nextCursor ?? undefined;
          } while (cursor !== undefined);
          return ids;
        };
        const [appstore, testflight, dev, unknown, all] = await Promise.all([
          listed("appstore"), listed("testflight"), listed("dev"), listed("unknown"), listed(),
        ]);
        const where = (id: string) => [
          appstore.has(id) ? "appstore" : null,
          testflight.has(id) ? "testflight" : null,
          dev.has(id) ? "dev" : null,
          unknown.has(id) ? "unknown" : null,
        ].filter((c) => c !== null);
        const ids = [app, tf, dv, none, moved];
        expect(ids.map(where)).toEqual([
          ["appstore"], ["testflight"], ["dev"], ["unknown"],
          // The LATEST channel decides, not the first.
          ["appstore"],
        ]);
        // No filter: every one of them.
        expect(ids.every((id) => all.has(id))).toBe(true);
      });

      it("keeps the store a subscription was bought in, through a transfer and a merge (calodex_app#4899, F8)", async () => {
        const s = await open();
        const mk = async () => (await s.upsertDeviceUser(device(), "en")).userId;
        const [a, b, c] = [await mk(), await mk(), await mk()];
        const sub = { expiresAt: new Date(Date.now() + 86_400_000).toISOString(), productId: "yearly", eventAt: "2026-11-15T10:00:00.000Z" };
        await s.putEntitlement(a, { ...sub, store: "RC_BILLING" });
        // An unlock says nothing about where the subscription is cancelled.
        await s.putEntitlement(a, { lifetimeProductId: "lifetime", productId: "lifetime", eventAt: "2026-11-15T11:00:00.000Z", store: "APP_STORE" });
        expect((await s.getEntitlement(a))!.store).toBe("RC_BILLING");
        await s.moveEntitlement(a, b, "2026-11-16T10:00:00.000Z");
        expect((await s.getEntitlement(b))!.store).toBe("RC_BILLING");
        await s.mergeUsers(b, c);
        expect((await s.getEntitlement(c))!.store).toBe("RC_BILLING");
      });

      it("stores a sandbox grant as `sandbox: true` and a production one as no key, per grant", async () => {
        const s = await open();
        const mk = async () => (await s.upsertDeviceUser(device(), "en")).userId;
        const sub = { expiresAt: "2026-11-16T10:00:00.000Z", productId: "yearly", eventAt: "2026-11-15T10:00:00.000Z" };
        const life = { lifetimeProductId: "lifetime", productId: "lifetime", eventAt: "2026-11-15T10:00:00.000Z" };

        const a = await mk();
        await s.putEntitlement(a, { ...sub, sandbox: true });
        expect(await s.getEntitlement(a)).toEqual({
          expiresAt: sub.expiresAt, lifetimeProductId: null, productId: "yearly", eventAt: sub.eventAt, trial: false, sandbox: true,
        });
        const b = await mk();
        await s.putEntitlement(b, { ...sub, sandbox: false });
        expect("sandbox" in (await s.getEntitlement(b))!).toBe(false);
        const c = await mk();
        await s.putEntitlement(c, { ...life, sandbox: true });
        expect((await s.getEntitlement(c))?.sandbox).toBe(true);
        const d = await mk();
        await s.putEntitlement(d, life);
        expect("sandbox" in (await s.getEntitlement(d))!).toBe(false);

        // The flag describes the most recently applied grant, whichever of the two it was.
        await s.putEntitlement(a, { ...life, eventAt: "2026-11-15T11:00:00.000Z" });
        expect("sandbox" in (await s.getEntitlement(a))!).toBe(false);
        await s.putEntitlement(d, { ...sub, sandbox: true, eventAt: "2026-11-15T11:00:00.000Z" });
        expect((await s.getEntitlement(d))?.sandbox).toBe(true);
        // The admin list reads the same flag.
        expect((await row(s, d))?.entitlement?.sandbox).toBe(true);
        expect("sandbox" in ((await row(s, b))?.entitlement ?? {})).toBe(false);
      });

      it("carries the sandbox flag across a merge, with either grant", async () => {
        const s = await open();
        const mk = async () => (await s.upsertDeviceUser(device(), "en")).userId;
        const anon = await mk(), real = await mk(), anon2 = await mk(), real2 = await mk();
        await s.putEntitlement(anon, { expiresAt: "2027-11-16T10:00:00.000Z", productId: "yearly", eventAt: "2026-11-15T10:00:00.000Z", sandbox: true });
        await s.mergeUsers(anon, real);
        expect((await s.getEntitlement(real))?.sandbox).toBe(true);
        await s.putEntitlement(anon2, { lifetimeProductId: "lifetime", productId: "lifetime", eventAt: "2026-11-15T10:00:00.000Z", sandbox: true });
        await s.mergeUsers(anon2, real2);
        expect((await s.getEntitlement(real2))?.sandbox).toBe(true);
        // A newer PRODUCTION grant merged onto a sandbox one clears the destination's flag.
        const anon3 = await mk(), real3 = await mk();
        await s.putEntitlement(real3, { expiresAt: "2026-11-17T10:00:00.000Z", productId: "yearly", eventAt: "2026-11-15T10:00:00.000Z", sandbox: true });
        await s.putEntitlement(anon3, { expiresAt: "2027-11-16T12:00:00.000Z", productId: "yearly", eventAt: "2026-11-16T12:00:00.000Z", sandbox: false });
        await s.mergeUsers(anon3, real3);
        expect("sandbox" in (await s.getEntitlement(real3))!).toBe(false);
      });

      it("carries the sandbox flag on a transfer, and a production grant clears the destination's", async () => {
        const s = await open();
        const mk = async () => (await s.upsertDeviceUser(device(), "en")).userId;
        const from = await mk(), into = await mk();
        await s.putEntitlement(from, { expiresAt: "2027-11-16T10:00:00.000Z", productId: "yearly", eventAt: "2026-11-15T10:00:00.000Z", sandbox: true });
        expect(await s.moveEntitlement(from, into, "2026-11-15T12:00:00.000Z")).toBe(true);
        expect((await s.getEntitlement(into))?.sandbox).toBe(true);

        const real = await mk(), was = await mk();
        await s.putEntitlement(was, { expiresAt: "2026-11-15T11:00:00.000Z", productId: "yearly", eventAt: "2026-11-15T10:00:00.000Z", sandbox: true });
        await s.putEntitlement(real, { expiresAt: "2027-11-16T10:00:00.000Z", productId: "yearly", eventAt: "2026-11-15T10:30:00.000Z" });
        expect(await s.moveEntitlement(real, was, "2026-11-15T12:00:00.000Z")).toBe(true);
        expect((await s.getEntitlement(was))?.expiresAt).toBe("2027-11-16T10:00:00.000Z");
        expect("sandbox" in (await s.getEntitlement(was))!).toBe(false);
      });

      it("leaves testers out of the funnel and the per-account flow unless asked, and real accounts in always", async () => {
        const s = await open();
        const t0 = Date.now();
        const isoAt = (ms: number) => new Date(t0 + ms).toISOString();
        // Window on `received_at` from this test's start, as the conversion test does: absolute counts.
        const range = { from: new Date(t0), to: null };
        const run = `testers-${RUN}`;
        const mk = async () => (await s.upsertDeviceUser(device(), "en")).userId;
        const tf = await mk(), dv = await mk(), sbx = await mk(), real = await mk(), unk = await mk();
        await s.setChannel(tf, "testflight");
        await s.setChannel(dv, "dev");
        await s.setChannel(sbx, "appstore");
        await s.setChannel(real, "appstore");
        const grant = (sandbox: boolean, at = 1000) =>
          ({ expiresAt: isoAt(86400000), productId: `y-${RUN}`, eventAt: isoAt(at), ...(sandbox ? { sandbox } : {}) });
        // A TestFlight build is a tester whatever its grant says; a sandbox grant is one whatever the channel.
        await s.putEntitlement(tf, grant(false));
        await s.putEntitlement(sbx, grant(true));
        await s.putEntitlement(real, grant(false));
        for (const u of [tf, dv, sbx, real, unk]) {
          await s.recordOnboardingEvents(u, [{
            id: `${run}-${u}`, sessionId: `${run}-${u}`, place: "goal", action: "view", contentVersion: 1, at: isoAt(0),
          }] as never);
        }
        const people = (f: Awaited<ReturnType<Store["onboardingFunnel"]>>) => f.rows.find((r) => r.place === "goal")?.people ?? 0;

        const out = await s.onboardingFunnel(range);
        expect(out.sessions).toBe(2);
        expect(people(out)).toBe(2);
        expect(out.paid.converted).toBe(1);
        const inc = await s.onboardingFunnel(range, [], true);
        expect(inc.sessions).toBe(5);
        expect(people(inc)).toBe(5);
        expect(inc.paid.converted).toBe(3);

        const ids = async (includeTesters?: boolean) =>
          new Set((await s.adminOnboardingFlow({ range, limit: 50, ...(includeTesters ? { includeTesters } : {}) })).rows.map((r) => r.userId));
        expect([...await ids()].sort()).toEqual([real, unk].sort());
        expect([...await ids(true)].sort()).toEqual([tf, dv, sbx, real, unk].sort());
        const rows = (await s.adminOnboardingFlow({ range, limit: 50, includeTesters: true })).rows;
        expect(rows.find((r) => r.userId === tf)?.channel).toBe("testflight");
        expect(rows.find((r) => r.userId === unk)?.channel).toBeNull();
        expect(rows.find((r) => r.userId === sbx)?.entitlement?.sandbox).toBe(true);

        // Read at query time, off the LATEST channel and the LATEST grant.
        await s.setChannel(dv, "appstore");
        await s.putEntitlement(sbx, grant(false, 2000));
        expect((await s.onboardingFunnel(range)).sessions).toBe(4);
        expect([...await ids()].sort()).toEqual([dv, sbx, real, unk].sort());
      });
    });

    // ── Onboarding experiments (ieat-app#2669) ───────────────────────────────────────────────
    //
    // The experiment row is global, like the switches above it — a `running` one left behind would
    // be served to every later test in this database, so each is stopped when its test is done.
    describe("screen templates (ieat-app#3167)", () => {
      const draft = (note: string) => ({ renderer: 1, blocks: [{ type: "spacer" as const, size: "s" as const }], strings: { en: {} }, note });
      it("appends revisions per key and lists the latest", async () => {
        const s = await open();
        const key = `tpl-${RUN}`;
        const one = await s.putScreenTemplate(key, draft("first"), "admin-1");
        const two = await s.putScreenTemplate(key, draft("second"), "admin-1");
        expect(one?.version).toBe(1);
        expect(two?.version).toBe(2);
        expect((await s.screenTemplate(key, 1))?.note).toBe("first");
        expect((await s.screenTemplate(key, 2))?.blocks).toEqual([{ type: "spacer", size: "s" }]);
        expect(await s.screenTemplate(key, 3)).toBeNull();
        const latest = (await s.listScreenTemplates()).filter((t) => t.key === key);
        expect(latest.map((t) => t.version)).toEqual([2]);
      });
      it("never hands one version to two concurrent puts", async () => {
        const s = await open();
        const key = `race-${RUN}`;
        const got = await Promise.all([1, 2, 3, 4].map((n) => s.putScreenTemplate(key, draft(`n${n}`), "admin-1")));
        const versions = got.filter((t) => t !== null).map((t) => t!.version);
        expect(new Set(versions).size).toBe(versions.length);
        for (const t of got) if (t) expect((await s.screenTemplate(key, t.version))?.note).toBe(t.note);
      });
      it("stores an asset once, by its sha256, and says which are known", async () => {
        const s = await open();
        const sha = (RUN + "0".repeat(64)).slice(0, 64).replace(/[^0-9a-f]/g, "a");
        const bytes = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]);
        await s.putTemplateAsset(sha, "image/jpeg", bytes);
        await s.putTemplateAsset(sha, "image/jpeg", bytes);
        const got = await s.templateAsset(sha);
        expect(got?.mime).toBe("image/jpeg");
        expect([...(got?.bytes ?? [])]).toEqual([...bytes]);
        expect(await s.knownTemplateAssets([sha, "b".repeat(64)])).toEqual(new Set([sha]));
        expect(await s.templateAsset("c".repeat(64))).toBeNull();
      });
    });

    describe("onboarding experiments", () => {
      const exp = (over: Record<string, unknown> = {}) => ({
        id: `exp-${crypto.randomUUID()}`,
        lang: "en" as const,
        status: "draft" as const,
        rules: {},
        // One weighted arm — the store's own start guard requires it, and the tests exercising
        // the start mechanics are testing it, not the weight rule.
        variants: [{ weight: 1, content: { version: 1 } as never }],
        created_by: crypto.randomUUID(),
        created_at: new Date().toISOString(),
        started_at: null,
        stopped_at: null,
        revision: 1,
        ...over,
      });
      const created: string[] = [];
      afterAll(async () => {
        if (store) for (const id of created) await store.stopOnboardingExperiment(id);
      });

      it("keeps one experiment running per language, never two", async () => {
        const s = await open();
        const a = exp({ id: `one-${RUN}` });
        const b = exp({ id: `two-${RUN}` });
        const other = exp({ id: `de-${RUN}`, lang: "de" });
        for (const e of [a, b, other]) { expect(await s.putOnboardingExperiment(e)).toBe(true); created.push(e.id); }

        expect(await s.runningOnboardingExperiment("en")).toBeNull();
        expect(await s.startOnboardingExperiment(a.id)).toBe(true);
        expect((await s.runningOnboardingExperiment("en"))?.id).toBe(a.id);
        // The guarded statement, not a read: a second start for the SAME language refuses.
        expect(await s.startOnboardingExperiment(b.id)).toBe(false);
        // A different language answers on its own.
        expect(await s.startOnboardingExperiment(other.id)).toBe(true);
        // A draft cannot start twice, and a stopped one stays stopped.
        expect(await s.startOnboardingExperiment(a.id)).toBe(false);
        expect(await s.stopOnboardingExperiment(a.id)).toBe(true);
        expect(await s.stopOnboardingExperiment(a.id)).toBe(false);
        expect((await s.listOnboardingExperiments()).find((e) => e.id === a.id)?.status).toBe("stopped");
      });

      it("admits only one of two starts raced for the same language", async () => {
        // READ COMMITTED's answer to two concurrent starts is a shared snapshot: both read "nothing
        // running". What decides is the per-language advisory lock the start takes first — the loser
        // then reads the winner's committed row in its own not-exists guard and answers false. The
        // memory store is sequential, so there the loser simply sees the row the winner wrote.
        const s = await open();
        const a = exp({ id: `race-a-${RUN}` });
        const b = exp({ id: `race-b-${RUN}` });
        for (const e of [a, b]) { await s.putOnboardingExperiment(e); created.push(e.id); }
        const [ra, rb] = await Promise.all([
          s.startOnboardingExperiment(a.id), s.startOnboardingExperiment(b.id),
        ]);
        expect([ra, rb].filter(Boolean)).toHaveLength(1);
        const winner = ra ? a.id : b.id;
        const running = (await s.listOnboardingExperiments()).filter((e) => e.lang === "en" && e.status === "running");
        expect(running.map((e) => e.id)).toEqual([winner]);
        // A `running` experiment is global and persists past this test: leave the language free
        // for the tests after it, the same way the afterAll leaves it for the next run.
        await s.stopOnboardingExperiment(winner);
      });

      it("stores a put as a draft, whatever status the caller asked for", async () => {
        // A row born running would skip the start guard entirely — the one-per-language rule is
        // only as strong as the fact that 'running' is a state the guarded statement reaches.
        const s = await open();
        const e = exp({ id: `born-${RUN}`, status: "running" });
        await s.putOnboardingExperiment(e); created.push(e.id);
        const stored = (await s.listOnboardingExperiments()).find((x) => x.id === e.id);
        expect(stored?.status).toBe("draft");
      });

      it("freezes an experiment once it leaves draft", async () => {
        const s = await open();
        const e = exp({ id: `frozen-${RUN}`, rules: { countries: ["de"] } });
        expect(await s.putOnboardingExperiment(e)).toBe(true); created.push(e.id);
        // While a draft, the edit lands — and only lang, rules and variants are a draft's to
        // rewrite: the identity fields came with the row, a put does not carry them again.
        expect(await s.putOnboardingExperiment({
          ...e, rules: { countries: ["fr"] }, created_by: crypto.randomUUID(), created_at: "2000-01-01T00:00:00Z",
        })).toBe(true);
        const edited = (await s.listOnboardingExperiments()).find((x) => x.id === e.id);
        expect(edited?.rules).toEqual({ countries: ["fr"] });
        expect(edited?.created_by).toBe(e.created_by);
        expect(edited?.created_at).toBe(e.created_at);
        // Running: refused — one version never holds two sets of words.
        expect(await s.startOnboardingExperiment(e.id)).toBe(true);
        expect(await s.putOnboardingExperiment({ ...e, rules: { countries: ["de"] } })).toBe(false);
        // Stopped too.
        expect(await s.stopOnboardingExperiment(e.id)).toBe(true);
        expect(await s.putOnboardingExperiment(e)).toBe(false);
      });

      it("writes the first assignment once and reads it back, sticky across a second put", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        const e = exp({ id: `asg-${RUN}` });
        await s.putOnboardingExperiment(e); created.push(e.id);

        expect(await s.onboardingAssignment(u, e.id)).toBeNull();
        const first = await s.putOnboardingAssignment(u, e.id, 7);
        expect(first).toMatchObject({ user_id: u, experiment_id: e.id, variant_id: 7 });
        // The conflict arm: a later put does NOT move the user — it returns the row already there.
        const second = await s.putOnboardingAssignment(u, e.id, 9);
        expect(second.variant_id).toBe(7);
        expect((await s.onboardingAssignment(u, e.id))?.variant_id).toBe(7);
        // The admin's read, over every enrolled user.
        const other = (await s.upsertDeviceUser(device(), "en")).userId;
        await s.putOnboardingAssignment(other, e.id, 9);
        const all = (await s.onboardingAssignments(e.id)).map((a) => a.user_id).sort();
        expect(all).toEqual([other, u].sort());
      });

      it("lets only the first of two raced puts stand", async () => {
        // The PK upsert is the answer to a concurrent first request: whichever write lands second
        // meets the conflict and returns the row that won — both callers agree on the variant.
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        const e = exp({ id: `concur-${RUN}` });
        await s.putOnboardingExperiment(e); created.push(e.id);
        const [r1, r2] = await Promise.all([
          s.putOnboardingAssignment(u, e.id, 7), s.putOnboardingAssignment(u, e.id, 9),
        ]);
        expect(r1.variant_id).toBe(r2.variant_id);
        expect((await s.onboardingAssignment(u, e.id))?.variant_id).toBe(r1.variant_id);
      });

      it("erases the assignment with the account", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        const e = exp({ id: `del-${RUN}` });
        await s.putOnboardingExperiment(e); created.push(e.id);
        await s.putOnboardingAssignment(u, e.id, 7);
        await s.deleteUser(u);
        expect(await s.onboardingAssignments(e.id)).toEqual([]);
      });

      it("numbers a variant save off the shared counter, never colliding with a live revision", async () => {
        const s = await open();
        // A bump takes a number without installing copy; the next live save must take the one
        // after it — two different sets of words can never wear one version.
        const bumped = await s.bumpOnboardingContentVersion(0);
        const live = await s.putOnboardingContent("de", structuredClone(DEFAULT_ONBOARDING_CONTENT), 0);
        expect(live).toBeGreaterThan(bumped);
      });

      it("counts each arm by assignment, with fell-back as its own number", async () => {
        const s = await open();
        const e = exp({ id: `fun-${RUN}` });
        await s.putOnboardingExperiment(e); created.push(e.id);
        const u1 = (await s.upsertDeviceUser(device(), "en")).userId;
        const u2 = (await s.upsertDeviceUser(device(), "en")).userId;
        const u3 = (await s.upsertDeviceUser(device(), "en")).userId;
        const a1 = await s.putOnboardingAssignment(u1, e.id, 41);
        const a2 = await s.putOnboardingAssignment(u2, e.id, 42);
        await s.putOnboardingAssignment(u3, e.id, 42);
        // A run's `at` comes off the row the store stamped, never the host clock — a few ms of
        // skew against the stamp once put every event outside the arm's window.
        const ev = (userId: string, at: string, over: Record<string, unknown> = {}) => ([{
          id: crypto.randomUUID(), sessionId: "s-" + userId.slice(0, 4), place: "goal",
          action: "view", contentVersion: 41, at, ...over,
        }]);
        // u1's run renders its assigned 41 and completes; u2's renders 41 — fell back off 42;
        // u3 never opens onboarding at all.
        await s.recordOnboardingEvents(u1, ev(u1, a1.assigned_at) as never);
        await s.recordOnboardingEvents(u1, ev(u1, a1.assigned_at, { action: "complete" }) as never);
        await s.recordOnboardingEvents(u2, ev(u2, a2.assigned_at) as never);
        // A run from BEFORE the assignment is the user's history, not this arm's result —
        // and so is a run after the experiment stopped.
        const u4 = (await s.upsertDeviceUser(device(), "en")).userId;
        await s.putOnboardingAssignment(u4, e.id, 41);
        await s.recordOnboardingEvents(u4, ev(u4, "2000-01-01T00:00:00Z", { sessionId: "s-old" }) as never);
        // And one after the experiment stopped — also outside the window.
        await s.startOnboardingExperiment(e.id);
        await s.stopOnboardingExperiment(e.id);
        await s.recordOnboardingEvents(u4, ev(u4, "2999-01-01T00:00:00Z", { sessionId: "s-late" }) as never);
        const rows = await s.onboardingExperimentFunnel(e.id, { from: null, to: null });
        const v41 = rows.find((r) => r.variant_id === 41);
        const v42 = rows.find((r) => r.variant_id === 42);
        expect(v41).toMatchObject({ assigned: 2, sessions: 1, completed: 1, fell_back: 0 });
        expect(v42).toMatchObject({ assigned: 2, sessions: 1, completed: 0, fell_back: 1 });
      });

      it("leaves a staff account out of every arm's numbers (#2783)", async () => {
        const s = await open();
        const e = exp({ id: `staff-arm-${RUN}` });
        await s.putOnboardingExperiment(e); created.push(e.id);
        const user = (await s.upsertDeviceUser(device(), "en")).userId;
        const staff = (await s.upsertDeviceUser(device(), "en")).userId;
        await s.setStaff(staff, true);
        for (const u of [user, staff]) {
          const a = await s.putOnboardingAssignment(u, e.id, 41);
          await s.recordOnboardingEvents(u, [{
            id: crypto.randomUUID(), sessionId: "s-" + u, place: "goal",
            action: "complete", contentVersion: 41, at: a.assigned_at,
          }] as never);
        }
        const rows = await s.onboardingExperimentFunnel(e.id, { from: null, to: null });
        expect(rows.find((r) => r.variant_id === 41)).toMatchObject({ assigned: 1, sessions: 1, completed: 1 });
        // An id staff by config alone (`campaignStaffIds`) is left out of the arms too.
        const byList = await s.onboardingExperimentFunnel(e.id, { from: null, to: null }, [user]);
        expect(byList.reduce((n, r) => n + r.assigned, 0)).toBe(0);
        await s.setStaff(staff, false);
        const back = await s.onboardingExperimentFunnel(e.id, { from: null, to: null });
        expect(back.find((r) => r.variant_id === 41)).toMatchObject({ assigned: 2, sessions: 2, completed: 2 });
      });

      it("leaves testers out of every arm's numbers, always (ieat-app#2899)", async () => {
        const s = await open();
        const e = exp({ id: `tester-arm-${RUN}` });
        await s.putOnboardingExperiment(e); created.push(e.id);
        const mk = async () => (await s.upsertDeviceUser(device(), "en")).userId;
        const user = await mk(), tf = await mk(), dv = await mk(), sbx = await mk();
        await s.setChannel(user, "appstore");
        await s.setChannel(tf, "testflight");
        await s.setChannel(dv, "dev");
        await s.putEntitlement(sbx, { expiresAt: "2027-11-16T10:00:00.000Z", productId: "yearly", eventAt: "2026-11-15T10:00:00.000Z", sandbox: true });
        for (const u of [user, tf, dv, sbx]) {
          const a = await s.putOnboardingAssignment(u, e.id, 41);
          await s.recordOnboardingEvents(u, [
            { id: crypto.randomUUID(), sessionId: "t-" + u, place: "goal", action: "view", contentVersion: 41, at: a.assigned_at },
            { id: crypto.randomUUID(), sessionId: "t-" + u, place: "goal", action: "complete", contentVersion: 41, at: a.assigned_at },
          ] as never);
        }
        const rows = await s.onboardingExperimentFunnel(e.id, { from: null, to: null });
        expect(rows.find((r) => r.variant_id === 41)).toMatchObject({ assigned: 1, sessions: 1, completed: 1 });
        const places = await s.onboardingExperimentPlaces(e.id, { from: null, to: null });
        expect(places.find((r) => r.variant_id === 41 && r.place === "goal")).toMatchObject({ people: 1, views: 1 });
      });

      it("counts an arm's accounts paid after assignment, and splits its runs by surface (ieat-app#3196)", async () => {
        const s = await open();
        const e = exp({ id: `paid-arm-${RUN}` });
        await s.putOnboardingExperiment(e); created.push(e.id);
        const mk = async () => (await s.upsertDeviceUser(device(), "en")).userId;
        const before = await mk(), after = await mk(), never = await mk(), onWeb = await mk();
        await s.putEntitlement(before, { expiresAt: "2099-01-01T00:00:00.000Z", productId: "monthly", eventAt: "2001-01-01T00:00:00.000Z" });
        for (const u of [before, after, never, onWeb]) {
          const a = await s.putOnboardingAssignment(u, e.id, 41);
          await s.recordOnboardingEvents(u, [
            { id: crypto.randomUUID(), sessionId: "p-" + u, place: "goal", action: "view", contentVersion: 41, at: a.assigned_at },
            { id: crypto.randomUUID(), sessionId: "p-" + u, place: "goal", action: "complete", contentVersion: u === never ? 42 : 41, at: a.assigned_at },
          ] as never, { surface: u === onWeb ? "web" : "app" } as never);
          if (u === after || u === onWeb) {
            await s.putEntitlement(u, { expiresAt: "2099-01-01T00:00:00.000Z", productId: "yearly", eventAt: new Date(Date.parse(a.assigned_at) + 60_000).toISOString() });
          }
        }
        const v41 = (await s.onboardingExperimentFunnel(e.id, { from: null, to: null })).find((r) => r.variant_id === 41);
        expect(v41).toMatchObject({
          assigned: 4, sessions: 4, completed: 4, paid: 2,
          by_surface: {
            app: { sessions: 3, completed: 3, completed_users: 3, fell_back: 1 },
            web: { sessions: 1, completed: 1, completed_users: 1, fell_back: 0 },
          },
        });
      });

      it("keeps an arm's order, and counts each arm's places inside the arm's own window (ieat-app#2788)", async () => {
        const s = await open();
        const order = ["welcome", "goal", "sex", "age", "height", "weight", "activity", "baseline", "target",
          "pace", "counted", "barrier", "situation", "medical", "diet", "summary"];
        const e = exp({
          id: `places-${RUN}`,
          variants: [
            { control: true, weight: 1, content: { version: 41 } as never },
            { weight: 1, content: { version: 42 } as never, order },
          ],
        });
        await s.putOnboardingExperiment(e as never); created.push(e.id);
        expect((await s.listOnboardingExperiments()).find((x) => x.id === e.id)!.variants[1]!.order).toEqual(order as never);
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        const staff = (await s.upsertDeviceUser(device(), "en")).userId;
        await s.setStaff(staff, true);
        for (const who of [u, staff]) {
          await s.putOnboardingAssignment(who, e.id, 42);
          const at = new Date().toISOString();
          await s.recordOnboardingEvents(who, [
            { id: crypto.randomUUID(), sessionId: "p-" + who, place: "medical", action: "view", contentVersion: 42, at },
            { id: crypto.randomUUID(), sessionId: "p-" + who, place: "medical", action: "answer", contentVersion: 42, at, ms: 800 },
            { id: crypto.randomUUID(), sessionId: "p-old-" + who, place: "goal", action: "view", contentVersion: 42, at: "2000-01-01T00:00:00Z" },
          ] as never);
        }
        // A second arm with its own user; a run of u's that fell back to 41 is not 42's row.
        const v = (await s.upsertDeviceUser(device(), "en")).userId;
        await s.putOnboardingAssignment(v, e.id, 41);
        const now = new Date().toISOString();
        await s.recordOnboardingEvents(v, [
          { id: crypto.randomUUID(), sessionId: "p-v", place: "goal", action: "view", contentVersion: 41, at: now },
        ] as never);
        await s.recordOnboardingEvents(u, [
          { id: crypto.randomUUID(), sessionId: "p-fell", place: "diet", action: "view", contentVersion: 41, at: now },
        ] as never);
        // And a run after the stop is the user's history, not the arm's.
        await s.startOnboardingExperiment(e.id);
        await s.stopOnboardingExperiment(e.id);
        await s.recordOnboardingEvents(u, [
          { id: crypto.randomUUID(), sessionId: "p-late", place: "goal", action: "view", contentVersion: 42, at: "2999-01-01T00:00:00Z" },
        ] as never);
        const key = (r: { variant_id: number; place: string }) => `${r.variant_id}:${r.place}`;
        const rows = await s.onboardingExperimentPlaces(e.id, { from: null, to: null });
        expect(rows.map(key).sort()).toEqual(["41:goal", "42:medical"]);
        expect(rows.find((r) => r.variant_id === 42)).toMatchObject({ place: "medical", views: 1, people: 1, answers: 1, medianMs: 800 });
        // An id staff by config alone is left out as well.
        expect((await s.onboardingExperimentPlaces(e.id, { from: null, to: null }, [u])).map(key)).toEqual(["41:goal"]);
        await s.setStaff(staff, false);
      });

      it("moves assignments on merge, keeping the account's own row on a collision", async () => {
        const s = await open();
        const anon = (await s.upsertDeviceUser(device(), "en")).userId;
        const real = (await s.upsertDeviceUser(device(), "en")).userId;
        const shared = exp({ id: `both-${RUN}` });
        const gap = exp({ id: `gap-${RUN}` });
        for (const e of [shared, gap]) { await s.putOnboardingExperiment(e); created.push(e.id); }
        await s.putOnboardingAssignment(anon, shared.id, 7);
        await s.putOnboardingAssignment(anon, gap.id, 8);
        await s.putOnboardingAssignment(real, shared.id, 3);

        await s.mergeUsers(anon, real);

        // The gap is a gift: the experiment only the anonymous session held moves over.
        expect((await s.onboardingAssignment(real, gap.id))?.variant_id).toBe(8);
        // The collision is the account's own: its row is not overwritten by the session's.
        expect((await s.onboardingAssignment(real, shared.id))?.variant_id).toBe(3);
      });

      it("refuses a stale revision and accepts the fresh one", async () => {
        // The optimistic guard turns each draft edit's read-modify-write into "last writer loses
        // politely": a put carrying an old revision matches no row and answers false, rather than
        // overwriting the draft a second admin already moved. On Postgres this is the WHERE of
        // the guarded UPDATE — which the selects feeding it must read, or the guard compares 0.
        const s = await open();
        const e = exp({ id: `rev-${RUN}` });
        await s.putOnboardingExperiment(e); created.push(e.id);
        const read = (await s.listOnboardingExperiments()).find((x) => x.id === e.id)!;
        expect(read.revision).toBe(1);
        expect(await s.putOnboardingExperiment({ ...read, rules: { countries: ["de"] } }, read.revision)).toBe(true);
        const moved = (await s.listOnboardingExperiments()).find((x) => x.id === e.id)!;
        expect(moved.revision).toBe(2);
        // The stale write — still carrying revision 1 — is refused instead of clobbering rules.
        expect(await s.putOnboardingExperiment({ ...read, rules: { countries: ["fr"] } }, read.revision)).toBe(false);
        const still = (await s.listOnboardingExperiments()).find((x) => x.id === e.id)!;
        expect(still.rules).toEqual({ countries: ["de"] });
        // And the fresh revision writes again.
        expect(await s.putOnboardingExperiment({ ...moved, rules: { countries: ["at"] } }, moved.revision)).toBe(true);
      });

      it("runs a whole draft-edit cycle under the guard: create, set, clone, save", async () => {
        // The engine's edit path is read → mutate → put-at-that-revision at every step; the
        // routes run exactly these statements, so this is the guard working end to end.
        const s = await open();
        const e = exp({ id: `cycle-${RUN}` });
        await s.putOnboardingExperiment(e); created.push(e.id);
        const read = () => s.listOnboardingExperiments().then((l) => l.find((x) => x.id === e.id)!);
        // set: rules land.
        const first = await read();
        expect(await s.putOnboardingExperiment({ ...first, rules: { surfaces: ["app"] } }, first.revision)).toBe(true);
        // clone: a second arm appears — still at the fresh revision.
        const second = await read();
        expect(await s.putOnboardingExperiment({
          ...second,
          variants: [...second.variants, { weight: 1, content: { version: 2 } as never }],
        }, second.revision)).toBe(true);
        // save: the arm's copy is written — each put reads its own revision or loses.
        const third = await read();
        expect(await s.putOnboardingExperiment({
          ...third,
          variants: third.variants.map((v, i) => i === 1 ? { ...v, content: { version: 3 } as never } : v),
        }, third.revision)).toBe(true);
        const final = await read();
        expect(final.variants).toHaveLength(2);
        expect(final.variants[1]!.content.version).toBe(3);
      });
    });

    it("prunes health rows dated before a day, for every account, and keeps that day (#562)", async () => {
      const s = await open();
      const a = (await s.upsertDeviceUser(device(), "en")).userId;
      const b = (await s.upsertDeviceUser(device(), "en")).userId;
      const day = (date: string) => ({ ...emptyHealthDay(date), steps: 1 });
      // Dates no other test stores: the prune is global by definition, like the retention it keeps.
      await s.putHealthDays(a, [day("2001-01-02"), day("2001-01-01")]);
      await s.putHealthDays(b, [day("2000-12-31")]);
      expect(await s.pruneHealthDaysBefore("2001-01-02")).toBeGreaterThanOrEqual(2);
      expect((await s.healthDaysSince(a, "0000-01-01")).map((d) => d.date)).toEqual(["2001-01-02"]);
      expect(await s.healthDaysSince(b, "0000-01-01")).toEqual([]);
    });


    describe("health workouts", () => {
      const hk = (date: string, over: Record<string, unknown> = {}) => ({
        id: crypto.randomUUID(), kind: 37,
        start: `${date}T17:00:00.000Z`, end: `${date}T17:32:00.000Z`,
        kcal: 231, activeEnergy: true, ...over,
      });
      const day = (date: string, count = 0) => ({ ...emptyHealthDay(date), workouts: count });
      const put = (s: Store, userId: string, date: string, items: ReturnType<typeof hk>[]) =>
        s.putHealthDays(userId, [day(date, items.length)], [{ date, items }]);

      it("another account's workouts are never read, replaced or deleted", async () => {
        const s = await open();
        const a = (await s.upsertDeviceUser(device(), "en")).userId;
        const b = (await s.upsertDeviceUser(device(), "en")).userId;
        const date = "2001-02-03";
        const mine = hk(date);
        await put(s, a, date, [mine]);
        expect(await s.healthWorkoutsForDate(b, date)).toEqual([]);

        // Even the same Apple Health id is a different row under another account: the key is
        // (user_id, id), so replacing the other account's row cannot touch this one.
        await put(s, b, date, [{ ...mine }]);
        await s.putHealthDays(b, [day(date, 0)], [{ date, items: [] }]);
        expect(await s.healthWorkoutsForDate(b, date)).toEqual([]);
        expect((await s.healthWorkoutsForDate(a, date)).map((w) => w.id)).toEqual([mine.id]);
      });

      it("deleting the account deletes its workouts", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        const date = "2001-02-04";
        await put(s, u, date, [hk(date)]);
        expect(await s.healthWorkoutsForDate(u, date)).toHaveLength(1);
        await s.deleteUser(u);
        expect(await s.healthWorkoutsForDate(u, date)).toEqual([]);
      });

      it("the merge moves workouts, never over a day the real account has", async () => {
        const s = await open();
        const anon = (await s.upsertDeviceUser(device(), "en")).userId;
        const real = (await s.upsertDeviceUser(device(), "en")).userId;
        const free = "2001-02-05";
        const taken = "2001-02-06";
        const moved = hk(free);
        const blocked = hk(taken);
        const own = hk(taken);
        await put(s, anon, free, [moved]);
        await put(s, anon, taken, [blocked]);
        await put(s, real, taken, [own]);

        await s.mergeUsers(anon, real);

        expect((await s.healthWorkoutsForDate(real, free)).map((w) => w.id)).toEqual([moved.id]);
        expect((await s.healthWorkoutsForDate(real, taken)).map((w) => w.id)).toEqual([own.id]);
      });

      it("a merge keeps the count at the list length when one recording exists on both sides", async () => {
        const s = await open();
        const anon = (await s.upsertDeviceUser(device(), "en")).userId;
        const real = (await s.upsertDeviceUser(device(), "en")).userId;
        const before = "2001-02-10";
        const corrected = "2001-02-11";
        const one = hk(before);
        await put(s, anon, before, [one]);
        await put(s, real, corrected, [{ ...one, start: `${corrected}T17:00:00.000Z`, end: `${corrected}T17:32:00.000Z` }]);

        await s.mergeUsers(anon, real);

        // The real account's corrected recording wins the shared id. The anonymous day still moves —
        // the real account had no row for it — but its authoritative list is now empty, so its count
        // must follow the list rather than arrive frozen at the anonymous account's old one.
        expect(await s.healthWorkoutsForDate(real, before)).toEqual([]);
        expect((await s.healthWorkoutsForDate(real, corrected)).map((w) => w.id)).toEqual([one.id]);
        expect((await s.healthDaysSince(real, before)).find((d) => d.date === before)?.workouts).toBe(0);
      });

      it("replacement deletes what left the list, and an id sent on another day moves there", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        const before = "2001-02-12";
        const after = "2001-02-13";
        const leaving = hk(before);
        const moving = hk(before);
        await put(s, u, before, [leaving, moving]);
        await put(s, u, before, [moving]);
        expect((await s.healthWorkoutsForDate(u, before)).map((w) => w.id)).toEqual([moving.id]);
        expect((await s.healthDaysSince(u, before)).find((d) => d.date === before)?.workouts).toBe(1);

        await put(s, u, after, [{
          ...moving, start: `${after}T17:00:00.000Z`, end: `${after}T17:32:00.000Z`,
        }]);
        expect(await s.healthWorkoutsForDate(u, before)).toEqual([]);
        expect((await s.healthWorkoutsForDate(u, after)).map((w) => w.id)).toEqual([moving.id]);
        expect((await s.healthDaysSince(u, before)).find((d) => d.date === before)?.workouts).toBe(0);
        expect((await s.healthDaysSince(u, after)).find((d) => d.date === after)?.workouts).toBe(1);
      });

      it("the sweep deletes workouts older than the window", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        await put(s, u, "2001-02-07", [hk("2001-02-07")]);
        await put(s, u, "2001-02-08", [hk("2001-02-08")]);
        await s.pruneHealthDaysBefore("2001-02-08");
        expect(await s.healthWorkoutsSince(u, "2001-01-01")).toHaveLength(1);
        expect((await s.healthWorkoutsSince(u, "2001-01-01"))[0]!.date).toBe("2001-02-08");
      });

      it("a later request without workouts does not change the count of a day that has a list", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        const date = "2001-02-09";
        await put(s, u, date, [hk(date)]);
        await s.putHealthDays(u, [day(date, 7)]);
        expect((await s.healthDaysSince(u, date))[0]!.workouts).toBe(1);
      });

      it("an empty list over no row leaves nothing that pins a later aggregate count", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "en")).userId;
        const date = "2001-02-14";
        await s.putHealthDays(u, [], [{ date, items: [] }]);
        expect(await s.healthDaysSince(u, date)).toEqual([]);

        // The empty list created no row, so there is no synced count for a later aggregate-only
        // write to preserve. That write is the first health data the server holds for the day, and
        // a second one corrects it exactly as if the empty list had never arrived.
        await s.putHealthDays(u, [day(date, 1)]);
        await s.putHealthDays(u, [day(date, 7)]);
        expect((await s.healthDaysSince(u, date))[0]!.workouts).toBe(7);
      });
    });

    // ── What GET /v1/onboarding served (ieat-app#3194) ───────────────────────────────────────

    describe("onboarding served (ieat-app#3194)", () => {
      const served = (over: Record<string, unknown> = {}) => ({
        contentVersion: 42, lang: "de" as const, surface: "app" as const,
        screens: { baseline: { template: "day", version: 3 } }, ...over,
      });

      it("moves only the LATEST row on an identical repeat; a serving that came back after another is a new row", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "de")).userId;
        expect(await s.onboardingServed(u)).toEqual([]);
        await s.recordOnboardingServed(u, served());
        const [first] = await s.onboardingServed(u);
        await Bun.sleep(5);
        await s.recordOnboardingServed(u, served());
        const [moved] = await s.onboardingServed(u);
        expect(moved!.servedAt).toBe(first!.servedAt);
        expect(Date.parse(moved!.lastServedAt)).toBeGreaterThan(Date.parse(first!.lastServedAt));
        await Bun.sleep(5);
        await s.recordOnboardingServed(u, served({ contentVersion: 43, screens: {} }));
        await Bun.sleep(5);
        // Keys in another order are the same screens, in both stores.
        await s.recordOnboardingServed(u, served({ screens: { baseline: { version: 3, template: "day" } } }));
        await Bun.sleep(5);
        await s.recordOnboardingServed(u, served());
        const rows = await s.onboardingServed(u);
        expect(rows.map((r) => [r.contentVersion, r.lang, r.surface, r.screens])).toEqual([
          [42, "de", "app", { baseline: { template: "day", version: 3 } }],
          [43, "de", "app", {}],
          [42, "de", "app", { baseline: { template: "day", version: 3 } }],
        ]);
      });

      // ieat-app#3401 — the served experiment is part of what "the same serving" means: a repeat
      // moves the latest row's clock, a changed one is a serving of its own, and a live-flow
      // serving (no experiment) reads back its nulls rather than matching the experiment row.
      it("carries the served experiment, and a changed one is a new row", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "de")).userId;
        await s.recordOnboardingServed(u, served({ experiment: { id: "exp1", arm: "42" } }));
        const [row] = await s.onboardingServed(u);
        expect([row!.experimentId, row!.arm]).toEqual(["exp1", "42"]);
        await Bun.sleep(5);
        await s.recordOnboardingServed(u, served({ experiment: { id: "exp1", arm: "42" } }));
        await Bun.sleep(5);
        await s.recordOnboardingServed(u, served({ experiment: { id: "exp1", arm: "43" } }));
        await Bun.sleep(5);
        await s.recordOnboardingServed(u, served());
        const rows = await s.onboardingServed(u);
        expect(rows.map((r) => r.arm)).toEqual(["42", "43", null]);
      });

      it("is the account's own: another account reads none of it, and erasure takes it", async () => {
        const s = await open();
        const u = (await s.upsertDeviceUser(device(), "de")).userId;
        const other = (await s.upsertDeviceUser(device(), "de")).userId;
        await s.recordOnboardingServed(u, served());
        expect(await s.onboardingServed(other)).toEqual([]);
        await s.deleteUser(u);
        expect(await s.onboardingServed(u)).toEqual([]);
      });

      it("moves every row on merge", async () => {
        const s = await open();
        const anon = (await s.upsertDeviceUser(device(), "de")).userId;
        const real = (await s.upsertDeviceUser(device(), "de")).userId;
        await s.recordOnboardingServed(anon, served());
        await s.recordOnboardingServed(anon, served({ contentVersion: 7 }));
        await s.recordOnboardingServed(real, served());
        await s.mergeUsers(anon, real);
        expect((await s.onboardingServed(real)).map((r) => r.contentVersion).sort()).toEqual([42, 42, 7].sort());
        expect(await s.onboardingServed(anon)).toEqual([]);
      });
    });

    // ── The admin switches (#563) ─────────────────────────────────────────────────────────────

    describe("the admin switches", () => {
      it("reads null for a switch nobody has set, then the newest value", async () => {
        const s = await open();
        if ((await s.switchHistory(1)).length === 0) {
          expect(await s.switchEnabled("grounding.photo")).toBeNull();
          expect(await s.switchEnabled("grounding.text")).toBeNull();
        }
        touchedSwitches = true;
        const admin = crypto.randomUUID();
        await s.setSwitch("grounding.photo", false, admin);
        expect(await s.switchEnabled("grounding.photo")).toBe(false);
        await s.setSwitch("grounding.photo", true, admin);
        expect(await s.switchEnabled("grounding.photo")).toBe(true);
      });

      it("keeps every flip, newest first, with who and when", async () => {
        const s = await open();
        touchedSwitches = true;
        const a = crypto.randomUUID();
        const b = crypto.randomUUID();
        await s.setSwitch("grounding.text", false, a);
        await s.setSwitch("grounding.photo", false, b);
        const [newest, older] = await s.switchHistory(2);
        expect(newest).toMatchObject({ key: "grounding.photo", enabled: false, set_by: b });
        expect(older).toMatchObject({ key: "grounding.text", enabled: false, set_by: a });
        expect(Number.isNaN(Date.parse(newest!.set_at))).toBe(false);
        expect((await s.switchHistory(1)).length).toBe(1);
        // Independent keys: the text flip did not touch the photo one.
        expect(await s.switchEnabled("grounding.text")).toBe(false);
      });

      it("refuses a key the code does not know", async () => {
        const s = await open();
        await expect(s.setSwitch("grounding.nope" as never, false, crypto.randomUUID())).rejects.toThrow();
      });
    });

    // ── The admin values (ieat-app#3421) ──────────────────────────────────────────────────────

    describe("the admin values", () => {
      it("reads null for a value nobody has set, then the newest value", async () => {
        const s = await open();
        if ((await s.adminValueHistory(1)).length === 0) {
          expect(await s.adminValue("photo.compression")).toBeNull();
        }
        const admin = crypto.randomUUID();
        await s.setAdminValue("photo.compression", 0.5, admin);
        expect(await s.adminValue("photo.compression")).toBe(0.5);
        await s.setAdminValue("photo.compression", 1, admin);
        expect(await s.adminValue("photo.compression")).toBe(1);
        await s.setAdminValue("photo.max_edge_px", 1536, admin);
        expect(await s.adminValue("photo.max_edge_px")).toBe(1536);
      });

      it("keeps every set, newest first, with who and when", async () => {
        const s = await open();
        const a = crypto.randomUUID();
        const b = crypto.randomUUID();
        await s.setAdminValue("photo.compression", 0.9, a);
        await s.setAdminValue("photo.compression", 0.3, b);
        const [newest, older] = await s.adminValueHistory(2);
        expect(newest).toMatchObject({ key: "photo.compression", value: 0.3, set_by: b });
        expect(older).toMatchObject({ key: "photo.compression", value: 0.9, set_by: a });
        expect(Number.isNaN(Date.parse(newest!.set_at))).toBe(false);
        expect((await s.adminValueHistory(1)).length).toBe(1);
      });

      it("refuses a key the code does not know", async () => {
        const s = await open();
        await expect(s.setAdminValue("photo.nope" as never, 0.5, crypto.randomUUID())).rejects.toThrow();
      });
    });

    describe("a meal's photo compression", () => {
      it("stores the coefficient a photo meal was sent with, null by default", async () => {
        const s = await open();
        const uid = (await s.upsertDeviceUser(device(), "en")).userId;
        const plain = meal(uid);
        await s.insertMeal(plain);
        expect((await s.getMeal(uid, plain.id))!.photo_compression ?? null).toBeNull();
        const sent = { ...meal(uid), photo_compression: 0.4 };
        await s.insertMeal(sent);
        expect((await s.getMeal(uid, sent.id))!.photo_compression).toBe(0.4);
      });

      it("appendPhotos moves it to what the added angles were sent with, and leaves it when none was sent", async () => {
        const s = await open();
        const uid = (await s.upsertDeviceUser(device(), "en")).userId;
        const m = { ...meal(uid), photo_compression: 0.8 };
        await s.insertMeal(m);
        const jpeg = { mime: "image/jpeg", bytes: new Uint8Array([1, 2, 3]) };
        await s.appendPhotos(uid, m.id, [jpeg]);
        expect((await s.getMeal(uid, m.id))!.photo_compression).toBe(0.8);
        await s.appendPhotos(uid, m.id, [jpeg], 0.2);
        expect((await s.getMeal(uid, m.id))!.photo_compression).toBe(0.2);
      });

      it("records photo_max_edge on insert and moves it on append, leaving it when none was sent", async () => {
        const s = await open();
        const uid = (await s.upsertDeviceUser(device(), "en")).userId;
        const m = { ...meal(uid), photo_max_edge: 768 };
        await s.insertMeal(m);
        expect((await s.getMeal(uid, m.id))!.photo_max_edge).toBe(768);
        const jpeg = { mime: "image/jpeg", bytes: new Uint8Array([1, 2, 3]) };
        await s.appendPhotos(uid, m.id, [jpeg]);
        expect((await s.getMeal(uid, m.id))!.photo_max_edge).toBe(768);
        await s.appendPhotos(uid, m.id, [jpeg], undefined, 1536);
        expect((await s.getMeal(uid, m.id))!.photo_max_edge).toBe(1536);
      });
    });

    // ── The food catalog ──────────────────────────────────────────────────────────────────────
    //
    // GLOBAL tables — no user anywhere, which is the point of running these here: the suite above
    // proves scoping on every method that takes a userId, and these prove the catalog needs none.

    describe("the food catalog", () => {
      // Ids and barcodes carry this RUN's tag so a re-run on the same database is an upsert, not
      // a collision with the previous suite's fixtures.
      const ref = (over: Partial<FoodRef> & { id: string; name: string }): FoodRef => ({
        source: "bls", name_de: null, name_en: null, names: {}, category: null,
        kcal_per_100g: null, protein_g_per_100g: null, carbs_g_per_100g: null,
        fat_g_per_100g: null, satfat_g_per_100g: null, fiber_g_per_100g: null,
        sugar_g_per_100g: null, sodium_mg_per_100g: null,
        nutrients: {}, portions: [], source_url: null, attribution: [],
        ...over,
      });
      const prod = (over: Partial<OffProduct> & { barcode: string }): OffProduct => ({
        source: "off", name: "", brand: null, serving_g: null, package_g: null,
        kcal_per_100g: null, protein_g_per_100g: null, carbs_g_per_100g: null,
        fat_g_per_100g: null, satfat_g_per_100g: null, fiber_g_per_100g: null,
        sugar_g_per_100g: null, sodium_mg_per_100g: null,
        nutriscore: null, nova_group: null, ingredients: null, image_url: null, data: {},
        ...over,
      });
      const barcode = (tag: string) => `${RUN}${tag}`.replace(/\D/g, "7").slice(0, 13).padEnd(13, "0");

      it("stores a generic food and finds it by name, case-insensitively", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:f1`, name: `${RUN} Haferflocken` }),
          ref({ id: `${RUN}:f2`, name: `${RUN} Vollkornbrot` }),
        ]);
        const hits = await s.searchFoods(`${RUN} hafer`, 10);
        expect(hits.map((f) => f.id)).toEqual([`${RUN}:f1`]);
      });

      // calodex#1424 step 2: the snapshot now fills `names` — the column must carry the map
      // through the write and back, on Postgres as on the memory store.
      it("keeps a row's names through the write and back", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:n1`, name: `${RUN} Magerquark`, names: { de: "Magerquark", ru: "творог", es: "requesón" } }),
        ]);
        const hits = await s.searchFoods(`${RUN} magerquark`, 10);
        expect(hits.map((f) => f.names)).toEqual([{ de: "Magerquark", ru: "творог", es: "requesón" }]);
      });

      // calodex#1424 step 3: a ru or es account gets the language's stored name as a fourth
      // match target; every other language keeps today's three exactly.
      it("matches the stored name in the account's language — ru and es only", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:t1`, name: `${RUN} Cottage cheese`, names: { ru: `творог ${RUN}т1`, es: `requesón ${RUN}т1` } }),
        ]);
        expect((await s.searchFoods(`творог ${RUN}т1`, 10, "ru")).map((f) => f.id)).toEqual([`${RUN}:t1`]);
        expect((await s.searchFoods(`requesón ${RUN}т1`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:t1`]);
        expect(await s.searchFoods(`творог ${RUN}т1`, 10)).toEqual([]);
        expect(await s.searchFoods(`творог ${RUN}т1`, 10, "en")).toEqual([]);
        expect(await s.searchFoods(`requesón ${RUN}т1`, 10, "de")).toEqual([]);
      });

      // Marks are folded on BOTH sides: "черный хлеб" finds "чёрный хлеб", "platano" finds
      // "plátano" — and a marked query against a plain name folds the same way.
      it("compares without marks on both sides — ё, á, ñ", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:f1`, name: `${RUN} Rye bread`, names: { ru: `чёрный хлеб ${RUN}м1` } }),
          ref({ id: `${RUN}:f2`, name: `${RUN} Banana`, names: { es: `plátano ${RUN}м2` } }),
          ref({ id: `${RUN}:f3`, name: `${RUN} Pepper`, names: { es: `jalapeño ${RUN}м3` } }),
          ref({ id: `${RUN}:f4`, name: `${RUN} Black bread`, names: { ru: `черный бородинский ${RUN}м4` } }),
        ]);
        expect((await s.searchFoods(`черный хлеб ${RUN}м1`, 10, "ru")).map((f) => f.id)).toEqual([`${RUN}:f1`]);
        expect((await s.searchFoods(`platano ${RUN}м2`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:f2`]);
        expect((await s.searchFoods(`jalapeno ${RUN}м3`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:f3`]);
        expect((await s.searchFoods(`чёрный ${RUN}м4`, 10, "ru")).map((f) => f.id)).toEqual([`${RUN}:f4`]);
      });

      // A phone keyboard writes the first letter as a capital — the compare stays
      // case-insensitive on every target, one word or two (calodex#1424 step 3 review).
      it("finds rows whatever the capitalisation, on the English and the translated name", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:c1`, name: `Yogurt${RUN}c`, names: { ru: `йогурт ${RUN}ц`, es: `yogur ${RUN}ц` } }),
          ref({ id: `${RUN}:c2`, name: `${RUN} Yogurt Plain` }),
        ]);
        for (const lang of ["ru", "es"] as const) {
          expect((await s.searchFoods(`Yogurt${RUN}c`, 10, lang)).map((f) => f.id)).toEqual([`${RUN}:c1`]);
          expect((await s.searchFoods(`YOGURT${RUN}C`, 10, lang)).map((f) => f.id)).toEqual([`${RUN}:c1`]);
          expect((await s.searchFoods(`${RUN} Yogurt Plain`, 10, lang)).map((f) => f.id)).toEqual([`${RUN}:c2`]);
        }
        expect((await s.searchFoods(`Йогурт ${RUN}ц`, 10, "ru")).map((f) => f.id)).toEqual([`${RUN}:c1`]);
        expect((await s.searchFoods(`YOGUR ${RUN}ц`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:c1`]);
      });

      // A query word stands for its plural spellings on EVERY target, not just as typed —
      // "boiled potatoes" finds "boiled potato", "huevos fritos" finds "huevo frito"
      // (calodex#1424 step 3 review: the prefilter may never shrink that reach).
      it("reaches a word's plural spellings in the account's language too", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:p1`, name: `${RUN} Mashed potato` }),
          ref({ id: `${RUN}:p2`, name: `${RUN} Fried egg`, names: { es: `huevo frito ${RUN}п2` } }),
          ref({ id: `${RUN}:p3`, name: `${RUN} Lingonberry`, names: { ru: `брусника ${RUN}п3` } }),
        ]);
        for (const lang of ["ru", "es"] as const) {
          expect((await s.searchFoods(`${RUN} mashed potatoes`, 10, lang)).map((f) => f.id)).toEqual([`${RUN}:p1`]);
          expect((await s.searchFoods(`${RUN} lingonberries`, 10, lang)).map((f) => f.id)).toEqual([`${RUN}:p3`]);
        }
        expect((await s.searchFoods(`huevos fritos ${RUN}п2`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:p2`]);
      });

      // calodex#1446 — a small word-pair list widens ONLY what is found: an everyday word a
      // stored name does not use (`картошка` for `картофель`, `papa` for `patata`, `frijol` for
      // `judía`) still reaches the food; the issue's three queries are the contract.
      it("finds the food behind an everyday word — the issue's three queries", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:w1`, name: `${RUN} Fried potato`, names: { ru: `картофель жареный ${RUN}ш1` } }),
          ref({ id: `${RUN}:w2`, name: `${RUN} French fries`, names: { es: `patatas fritas ${RUN}ш2` } }),
          ref({ id: `${RUN}:w3`, name: `${RUN} Black beans`, names: { es: `judías negras ${RUN}ш3` } }),
        ]);
        expect((await s.searchFoods(`жареная картошка ${RUN}ш1`, 10, "ru")).map((f) => f.id)).toEqual([`${RUN}:w1`]);
        expect((await s.searchFoods(`papas fritas ${RUN}ш2`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:w2`]);
        expect((await s.searchFoods(`frijoles negros ${RUN}ш3`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:w3`]);
      });

      // Inflections on both ends: the pair fires from the word as inflected, and the target
      // name's own case/gender still reads through the stored spelling.
      it("widens through inflected and plural forms, and a capital", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:i1`, name: `${RUN} Fried potato`, names: { ru: `картофель жареный ${RUN}и1` } }),
          ref({ id: `${RUN}:i2`, name: `${RUN} Black beans`, names: { es: `judías negras ${RUN}и2` } }),
        ]);
        expect((await s.searchFoods(`Жареной Картошки ${RUN}и1`, 10, "ru")).map((f) => f.id)).toEqual([`${RUN}:i1`]);
        expect((await s.searchFoods(`FRIJOLES NEGROS ${RUN}и2`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:i2`]);
      });

      // A wrong pair must not push an exact match down: rows that match the words AS TYPED stay
      // above rows found only through a pair. "картошка" is also a pastry's name.
      it("keeps a row matching the words as typed above rows found only through a pair", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:d1`, name: `${RUN} Kartoshka pastry`, names: { ru: `пирожное картошка ${RUN}д1` } }),
          ref({ id: `${RUN}:d2`, name: `${RUN} Baked potato`, names: { ru: `картофель запечённый ${RUN}д1` } }),
        ]);
        const hits = await s.searchFoods(`картошка ${RUN}д1`, 10, "ru");
        expect(hits.map((f) => f.id)).toEqual([`${RUN}:d1`, `${RUN}:d2`]);
      });

      // Inside the widened set the widened WORD still leads: a row that needed BOTH extras is
      // the dish the query names; a row that matched one word as typed and widened the other
      // is a dish merely containing it — the chicken dinner under the potato.
      it("ranks the dish the widened query names above a dish merely containing it", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:o1`, name: `${RUN} Chicken dinner`, names: { ru: `жареная курица с картофелем ${RUN}о1` } }),
          ref({ id: `${RUN}:o2`, name: `${RUN} Fried potato`, names: { ru: `картофель жареный ${RUN}о1` } }),
        ]);
        const hits = await s.searchFoods(`жареная картошка ${RUN}о1`, 10, "ru");
        expect(hits.map((f) => f.id)).toEqual([`${RUN}:o2`, `${RUN}:o1`]);
      });

      // A pair's trigger is the word ITSELF plus its own endings — never a word that merely
      // starts like it: manioca is cassava, papaya and papada are not papa, manitas are not maní.
      it("fires a pair only on the word itself, not a word starting like it", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:e1`, name: `${RUN} Peanut`, names: { es: `cacahuete ${RUN}х` } }),
          ref({ id: `${RUN}:e2`, name: `${RUN} Pork jowl`, names: { es: `papada de cerdo ${RUN}х` } }),
          ref({ id: `${RUN}:e3`, name: `${RUN} Papaya`, names: { es: `papaya ${RUN}х` } }),
          ref({ id: `${RUN}:e4`, name: `${RUN} Potato`, names: { es: `patata ${RUN}х` } }),
          ref({ id: `${RUN}:e5`, name: `${RUN} Cassava`, names: { es: `manioca ${RUN}х` } }),
          ref({ id: `${RUN}:e6`, name: `${RUN} Pig trotters`, names: { es: `manitas de cerdo ${RUN}х` } }),
        ]);
        expect((await s.searchFoods(`papaya ${RUN}х`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:e3`]);
        expect((await s.searchFoods(`papada ${RUN}х`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:e2`]);
        expect((await s.searchFoods(`manioca ${RUN}х`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:e5`]);
        expect((await s.searchFoods(`manitas ${RUN}х`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:e6`]);
        // and the same trigger still fires on the word's own plural — "papaya"/"papada" arrive
        // through the as-typed "papa" form (typed words prefix-match as before), the patata
        // row only through the pair, so it sorts last
        expect((await s.searchFoods(`papas ${RUN}х`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:e3`, `${RUN}:e2`, `${RUN}:e4`]);
      });

      // An added form is a word and its own endings — never a piece inside another word:
      // higo must not reach hígado, repollo's col must not reach cola or brócoli — while a
      // name's own inflections (ensalada de col, суп картофельный) still land.
      it("matches an added form at word edges only, never inside another word", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:b1`, name: `${RUN} Fig`, names: { es: `higo ${RUN}у` } }),
          ref({ id: `${RUN}:b2`, name: `${RUN} Liver`, names: { es: `hígado ${RUN}у` } }),
          ref({ id: `${RUN}:b3`, name: `${RUN} Cabbage`, names: { es: `repollo ${RUN}у` } }),
          ref({ id: `${RUN}:b4`, name: `${RUN} Cola drink`, names: { es: `cola ${RUN}у` } }),
          ref({ id: `${RUN}:b5`, name: `${RUN} Broccoli`, names: { es: `brócoli ${RUN}у` } }),
          ref({ id: `${RUN}:b6`, name: `${RUN} Cole slaw`, names: { es: `ensalada de col ${RUN}у` } }),
          ref({ id: `${RUN}:b7`, name: `${RUN} Potato soup`, names: { ru: `суп картофельный ${RUN}у` } }),
        ]);
        expect((await s.searchFoods(`higo ${RUN}у`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:b1`]);
        expect((await s.searchFoods(`repollo ${RUN}у`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:b3`, `${RUN}:b6`]);
        expect((await s.searchFoods(`ensalada de repollo ${RUN}у`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:b6`]);
        expect((await s.searchFoods(`картошка ${RUN}у`, 10, "ru")).map((f) => f.id)).toEqual([`${RUN}:b7`]);
      });

      // The same edge rule on the ONE-word branch, where every other case adds a scoping word
      // and so never exercises it: "repollo" lists a "col" name but not the chocolate "col"
      // hides inside, and "nieve" reaches "helado" but not the "michelada" hiding "helad".
      it("bounds added forms on a one-word query too — repollo finds col, never chocolate", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:ow1`, name: `${RUN} Chocolate`, names: { es: `chocolate ${RUN}щ1` } }),
          ref({ id: `${RUN}:ow2`, name: `${RUN} Red cabbage`, names: { es: `col rizada ${RUN}щ1` } }),
          ref({ id: `${RUN}:ow3`, name: `${RUN} Michelada`, names: { es: `michelada ${RUN}щ1` } }),
          ref({ id: `${RUN}:ow4`, name: `${RUN} Ice cream`, names: { es: `helado ${RUN}щ1` } }),
          ref({ id: `${RUN}:ow5`, name: `${RUN} Liver`, names: { es: `hígado ${RUN}щ1` } }),
        ]);
        const mine = (hits: { id: string }[]) => hits.map((f) => f.id).filter((i) => i.startsWith(`${RUN}:ow`));
        expect(mine(await s.searchFoods("repollo", 50, "es"))).toEqual([`${RUN}:ow2`]);
        expect(mine(await s.searchFoods("nieve", 50, "es"))).toEqual([`${RUN}:ow4`]);
        expect(mine(await s.searchFoods("higo", 50, "es"))).toEqual([]);
      });

      // A row whose OWN names carry the typed words is a direct hit even when the typed words
      // live in its other-language name: the catalogue's "Arroz con frijoles negros" answers an
      // es `frijoles negros` search above rows found only through the pair.
      it("keeps a row naming the typed words in another language above pair-only rows", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:r1`, name: `${RUN}щ2 Arroz con frijoles negros (rice and black beans)`, names: { es: `arroz con judías negras ${RUN}щ2` } }),
          ref({ id: `${RUN}:r2`, name: `${RUN} Black beans`, names: { es: `judías negras ${RUN}щ2` } }),
        ]);
        const hits = await s.searchFoods(`frijoles negros ${RUN}щ2`, 10, "es");
        expect(hits.map((f) => f.id)).toEqual([`${RUN}:r1`, `${RUN}:r2`]);
      });

      // calodex#1455 — a pair can change the gender ("frijol" is stored as "judía"), so the
      // adjective beside it must swap too: the o/a forms fire only when ANOTHER word of the
      // query fired a pair. The issue's four singular queries are the contract.
      it("swaps the adjective's gender when another word of the query fired a pair", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:g1`, name: `${RUN} Black beans`, names: { es: `judías negras ${RUN}ж1` } }),
          ref({ id: `${RUN}:g2`, name: `${RUN} Red beans`, names: { es: `judías rojas ${RUN}ж2` } }),
          ref({ id: `${RUN}:g3`, name: `${RUN} Red cabbage`, names: { es: `col roja ${RUN}ж3` } }),
          ref({ id: `${RUN}:g4`, name: `${RUN} Fried shrimp`, names: { es: `gambas fritas ${RUN}ж4` } }),
        ]);
        expect((await s.searchFoods(`frijol negro ${RUN}ж1`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:g1`]);
        expect((await s.searchFoods(`poroto rojo ${RUN}ж2`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:g2`]);
        expect((await s.searchFoods(`repollo rojo ${RUN}ж3`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:g3`]);
        expect((await s.searchFoods(`camarón frito ${RUN}ж4`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:g4`]);
      });

      // ANOTHER word, not the word itself: "repollo" fires the "col" pair, but that pair may
      // NOT unlock repollo's own swap — "repolla" is not a word and nothing may find it. Only
      // a second pair-less word's swap opens: this test is red without `j !== i`.
      it("gates the swap on another word's pair, never the word's own", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:w1`, name: `${RUN} Red cabbage`, names: { es: `col morada ${RUN}ф1` } }),
          ref({ id: `${RUN}:w2`, name: `${RUN} Invented`, names: { es: `repolla ${RUN}ф1` } }),
        ]);
        expect((await s.searchFoods(`repollo ${RUN}ф1`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:w1`]);
      });

      // The same gate keeps the SINGULAR swap off where no word pairs: "pato" gained "patas
      // de pollo" and "vino" gained "viña". The plural os/as swap stays on every query, as
      // on main — "patos"→"patas" is accepted noise appended below the direct hits.
      it("adds no singular-swapped form when no other word of the query fired a pair", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:v1`, name: `${RUN} Duck`, names: { es: `pato ${RUN}ч1` } }),
          ref({ id: `${RUN}:v2`, name: `${RUN} Chicken feet`, names: { es: `patas de pollo ${RUN}ч1` } }),
          ref({ id: `${RUN}:v7`, name: `${RUN} Wine`, names: { es: `vino ${RUN}ч1` } }),
          ref({ id: `${RUN}:v8`, name: `${RUN} Snails`, names: { es: `caracoles de viña ${RUN}ч1` } }),
        ]);
        expect((await s.searchFoods(`pato ${RUN}ч1`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:v1`]);
        expect((await s.searchFoods(`vino ${RUN}ч1`, 10, "es")).map((f) => f.id)).toEqual([`${RUN}:v7`]);
      });

      // The Russian stems are NOT part of the gate — they work on every query, as on main:
      // a word with no pair behind it still strips its ending to reach the catalogue's
      // inflected names ("жареной курицы"→"курица жареная"), even where the stem lands on a
      // different food ("печенье"→"печень говяжья"), appended below the direct hits.
      it("strips Russian endings on pair-less queries", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:k1`, name: `${RUN} Cookies`, names: { ru: `печенье ${RUN}й1` } }),
          ref({ id: `${RUN}:k2`, name: `${RUN} Beef liver`, names: { ru: `печень говяжья ${RUN}й1` } }),
          ref({ id: `${RUN}:k3`, name: `${RUN} Milk`, names: { ru: `молоко ${RUN}й1` } }),
          ref({ id: `${RUN}:k4`, name: `${RUN} Herring milt`, names: { ru: `молоки сельди ${RUN}й1` } }),
          ref({ id: `${RUN}:k5`, name: `${RUN} Roast chicken`, names: { ru: `курица жареная в духовке ${RUN}й2` } }),
          ref({ id: `${RUN}:k6`, name: `${RUN} Chicken patty`, names: { ru: `котлета куриная в панировке ${RUN}й3` } }),
          ref({ id: `${RUN}:k7`, name: `${RUN} Raw tomato`, names: { ru: `помидор сырой ${RUN}й4` } }),
        ]);
        expect((await s.searchFoods(`печенье ${RUN}й1`, 10, "ru")).map((f) => f.id)).toEqual([`${RUN}:k1`, `${RUN}:k2`]);
        expect((await s.searchFoods(`молоко ${RUN}й1`, 10, "ru")).map((f) => f.id)).toEqual([`${RUN}:k3`, `${RUN}:k4`]);
        expect((await s.searchFoods(`жареной курицы ${RUN}й2`, 10, "ru")).map((f) => f.id)).toEqual([`${RUN}:k5`]);
        expect((await s.searchFoods(`куриные котлеты ${RUN}й3`, 10, "ru")).map((f) => f.id)).toEqual([`${RUN}:k6`]);
        expect((await s.searchFoods(`помидоры ${RUN}й4`, 10, "ru")).map((f) => f.id)).toEqual([`${RUN}:k7`]);
      });

      // calodex#1453 — the widened tier's span key counts the REST of the name too: "жареный
      // картофель с филе трески на сковороде" (span 8) beat "картофель жареный с яйцом" (span
      // 10) only because жареный is two letters shorter; the short dish IS the widened query.
      it("ranks the compact widened dish above a longer dish that merely contains the words", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:z1`, name: `${RUN} Cod dinner`, names: { ru: `${RUN}я жареный картофель с филе трески на сковороде` } }),
          ref({ id: `${RUN}:z2`, name: `${RUN} Fried potato`, names: { ru: `${RUN}я картофель жареный с яйцом` } }),
        ]);
        const hits = await s.searchFoods(`жареная картошка ${RUN}я`, 10, "ru");
        expect(hits.map((f) => f.id)).toEqual([`${RUN}:z2`, `${RUN}:z1`]);
      });

      // The widening is per translated language: en and de answer exactly as before, and the
      // pair never renames a food — the row comes back with its own names untouched.
      it("changes nothing for en and de, and never renames the row", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:n1`, name: `${RUN} Fried potato`, names: { ru: `картофель жареный ${RUN}н1` } }),
        ]);
        expect(await s.searchFoods(`жареная картошка ${RUN}н1`, 10, "en")).toEqual([]);
        expect(await s.searchFoods(`жареная картошка ${RUN}н1`, 10, "de")).toEqual([]);
        const [hit] = await s.searchFoods(`жареная картошка ${RUN}н1`, 10, "ru");
        expect(hit?.name).toBe(`${RUN} Fried potato`);
        expect(hit?.names.ru).toBe(`картофель жареный ${RUN}н1`);
      });

      // calodex#1424 step 3: a translated language ranks by the name it shows — the length of
      // the MATCHED name, not the English one.
      it("orders a translated-language answer by the shown name's length, not the English one", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:shown`, name: `${RUN} a rather long english name of quark with whey`, names: { ru: `творог ${RUN}орд` } }),
          ref({ id: `${RUN}:engl`, name: `${RUN} curd`, names: { ru: `зернёный творог обезжиренный ${RUN}орд` } }),
        ]);
        const hits = await s.searchFoods(`творог ${RUN}орд`, 10, "ru");
        expect(hits.map((f) => f.id)).toEqual([`${RUN}:shown`, `${RUN}:engl`]);
      });

      it("answers a translated-language search for a row without names as today", async () => {
        const s = await open();
        await s.putFoodRefs([ref({ id: `${RUN}:nn`, name: `${RUN} buckwheat` })]);
        expect((await s.searchFoods(`${RUN} buckwheat`, 10, "ru")).map((f) => f.id)).toEqual([`${RUN}:nn`]);
      });

      it("accepts a row from every source the snapshot can write", async () => {
        const s = await open();
        await s.putFoodRefs((["cofid", "fineli", "recipe"] as const).map((source) =>
          ref({ id: `${RUN}:${source}1`, source, name: `${RUN} ${source} food` })));
        expect((await s.searchFoods(`${RUN} cofid`, 10)).map((f) => f.id)).toEqual([`${RUN}:cofid1`]);
        expect((await s.searchFoods(`${RUN} fineli`, 10)).map((f) => f.id)).toEqual([`${RUN}:fineli1`]);
        expect((await s.searchFoods(`${RUN} recipe`, 10)).map((f) => f.id)).toEqual([`${RUN}:recipe1`]);
      });

      it("refuses a source the schema does not name — the check constraint, in both stores", async () => {
        const s = await open();
        await expect(s.putFoodRefs([
          ref({ id: `${RUN}:bad`, source: "mext" as FoodRef["source"], name: `${RUN} bad` }),
        ])).rejects.toThrow();
      });

      it("foodCandidates: whole words or plurals, every word, complete macros, shortest name first", async () => {
        // A word of THIS run's own: the pool is the whole intersection, so a shared fixture word
        // would let the rows of earlier runs on the same database (nothing deletes them) in too.
        const W = `zorb${RUN}`;
        const s = await open();
        const macros = { kcal_per_100g: 50, protein_g_per_100g: 1, carbs_g_per_100g: 10, fat_g_per_100g: 0.5 };
        await s.putFoodRefs([
          ref({ id: `${RUN}:c1`, name: "x", name_en: `${W}s, raw, all varieties`, ...macros }),
          ref({ id: `${RUN}:c2`, name: "x", name_en: `${W} tart`, ...macros }),
          ref({ id: `${RUN}:c3`, name: "x", name_en: `Pine${W}, raw`, ...macros }),
          ref({ id: `${RUN}:c4`, name: "x", name_en: `${W}, no protein figure`, ...macros, protein_g_per_100g: null }),
          ref({ id: `${RUN}:c5`, name: "x", name_en: `${W} raw tart`, ...macros }),
        ]);
        const got = (await s.foodCandidates([W])).filter((f) => f.id.startsWith(RUN)).map((f) => f.id);
        expect(got).toEqual([`${RUN}:c2`, `${RUN}:c5`, `${RUN}:c1`]);
        const both = (await s.foodCandidates([W, "raw"])).filter((f) => f.id.startsWith(RUN)).map((f) => f.id);
        expect(both).toEqual([`${RUN}:c5`, `${RUN}:c1`]);
      });

      it("matches name_de and name_en as well as the primary name", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:de1`, name: `${RUN} Hafer`, name_en: `${RUN}-en-oat` }),
          ref({ id: `${RUN}:de2`, name: `${RUN} Gerste`, name_de: `${RUN}-de-barley` }),
        ]);
        expect((await s.searchFoods(`${RUN}-en-oat`, 10)).map((f) => f.id)).toEqual([`${RUN}:de1`]);
        expect((await s.searchFoods(`${RUN}-de-barley`, 10)).map((f) => f.id)).toEqual([`${RUN}:de2`]);
      });

      it("ranks the earliest match first, then the shortest name", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:r1`, name: `Vollkorn-${RUN}hafer` }),  // the match lands mid-name
          ref({ id: `${RUN}:r2`, name: `${RUN}hafer` }),           // and here at position 0
        ]);
        const hits = await s.searchFoods(`${RUN}hafer`, 10);
        expect(hits.map((f) => f.id)).toEqual([`${RUN}:r2`, `${RUN}:r1`]);
      });

      it("bounds the answer at the limit the caller passed", async () => {
        const s = await open();
        await s.putFoodRefs(Array.from({ length: 5 }, (_, i) =>
          ref({ id: `${RUN}:lim${i}`, name: `${RUN} limit ${i}` })));
        expect((await s.searchFoods(`${RUN} limit`, 2)).length).toBe(2);
      });

      // calodex#1419 — the query's words each stand at a word START in ONE of the three names,
      // in any order, so the catalogue's "Noun, qualifier" order stops hiding rows.
      it("finds a row whose words run in the catalogue's order — 'greek yogurt' in 'Yogurt, Greek'", async () => {
        const s = await open();
        await s.putFoodRefs([ref({ id: `${RUN}:gy`, name: `Yogurt, Greek, plain, nonfat, ${RUN}` })]);
        const hits = await s.searchFoods(`${RUN} greek yogurt`, 10);
        expect(hits.map((f) => f.id)).toEqual([`${RUN}:gy`]);
      });

      it("orders 'boiled egg': a query word starting the name, then all words whole, then word starts", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:egg`, name: `Egg, boiled, ${RUN}` }),
          ref({ id: `${RUN}:sandwich`, name: `Sandwich, with boiled egg, ${RUN}` }),
          ref({ id: `${RUN}:eggplant`, name: `Eggplant, boiled, ${RUN}` }),
        ]);
        for (const q of [`${RUN} boiled egg`, `${RUN} boiled eggs`])
          expect((await s.searchFoods(q, 10)).map((f) => f.id))
            .toEqual([`${RUN}:egg`, `${RUN}:sandwich`, `${RUN}:eggplant`]);
        // And the bound still holds on a multi-word query.
        expect((await s.searchFoods(`${RUN} boiled egg`, 2)).length).toBe(2);
      });

      it("puts a name starting with the whole phrase ahead of a mere first-word hit", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:gtb`, name: `${RUN} Green tea bag` }),
          ref({ id: `${RUN}:tg`, name: `${RUN} Tea, green` }),
        ]);
        expect((await s.searchFoods(`${RUN} green tea`, 10)).map((f) => f.id))
          .toEqual([`${RUN}:gtb`, `${RUN}:tg`]);
      });

      it("orders 'skim milk': 'Milk, fat free (skim)' ahead of 'Yogurt, plain, skim milk'", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:milk`, name: `Milk, fat free (skim), ${RUN}` }),
          ref({ id: `${RUN}:ysk`, name: `Yogurt, plain, skim milk, ${RUN}` }),
        ]);
        expect((await s.searchFoods(`${RUN} skim milk`, 10)).map((f) => f.id))
          .toEqual([`${RUN}:milk`, `${RUN}:ysk`]);
      });

      it("a plural query word reaches the singular spelling — -oes and -ies too", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:pot`, name: `Potato, boiled, ${RUN}` }),
          ref({ id: `${RUN}:straw`, name: `Strawberry, frozen, ${RUN}` }),
        ]);
        expect((await s.searchFoods(`${RUN} boiled potatoes`, 10)).map((f) => f.id)).toEqual([`${RUN}:pot`]);
        expect((await s.searchFoods(`${RUN} frozen strawberries`, 10)).map((f) => f.id)).toEqual([`${RUN}:straw`]);
        // A lone plural is still ONE word: today's statement, no forms — 'Potato, boiled' stays out.
        expect(await s.searchFoods(`${RUN}potatoes`, 10)).toEqual([]);
      });

      it("counts a plural in the name as the whole word — 'Eggs boiled' keeps its rank", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:ebs`, name: `${RUN} Eggs boiled` }),
          ref({ id: `${RUN}:epb`, name: `${RUN} Egg pasta boiled` }),
        ]);
        // Postgres keeps every test's fixtures for the run, so compare the pair only.
        const mine = (await s.searchFoods(`${RUN} boiled egg`, 10))
          .map((f) => f.id).filter((id) => id === `${RUN}:ebs` || id === `${RUN}:epb`);
        expect(mine).toEqual([`${RUN}:ebs`, `${RUN}:epb`]);
      });

      it("lets a plural ending stand inside the start-of-name phrase — 'asparagus soup' over 'Soup, cream of asparagus'", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:asps`, name: `${RUN} Asparagus soup` }),
          ref({ id: `${RUN}:crs`, name: `${RUN} Soup, cream of asparagus` }),
        ]);
        const mine = (await s.searchFoods(`${RUN} asparagus soup`, 10))
          .map((f) => f.id).filter((id) => id === `${RUN}:asps` || id === `${RUN}:crs`);
        expect(mine).toEqual([`${RUN}:asps`, `${RUN}:crs`]);
      });

      it("needs every word in ONE name — a word found only in another language's name completes nothing", async () => {
        const s = await open();
        await s.putFoodRefs([
          ref({ id: `${RUN}:xl`, name: `${RUN} plate`, name_en: `Egg, ${RUN}`, name_de: `Kartoffel` }),
        ]);
        expect(await s.searchFoods(`${RUN} egg kartoffel`, 10)).toEqual([]);
      });

      it("treats % _ ( \\ as plain characters, and a query without a letter or digit finds nothing", async () => {
        const s = await open();
        await s.putFoodRefs([ref({ id: `${RUN}:gy`, name: `Yogurt, Greek, plain, nonfat, ${RUN}` })]);
        expect((await s.searchFoods(`${RUN} (greek`, 10)).map((f) => f.id)).toEqual([`${RUN}:gy`]);
        expect((await s.searchFoods(`${RUN} \\greek`, 10)).map((f) => f.id)).toEqual([`${RUN}:gy`]);
        expect(await s.searchFoods(`${RUN} %`, 10)).toEqual([]);
        // Punctuation alone used to be `ilike '% %'` — every name with a space. Now it is nothing.
        expect(await s.searchFoods("%_()\\ ", 10)).toEqual([]);
        expect(await s.searchFoods(" ", 10)).toEqual([]);
      });

      it("upserts a food by id — a newer dump replaces the row rather than adding one", async () => {
        const s = await open();
        await s.putFoodRefs([ref({ id: `${RUN}:up1`, name: `${RUN} old`, kcal_per_100g: 10 })]);
        await s.putFoodRefs([ref({ id: `${RUN}:up1`, name: `${RUN} new`, kcal_per_100g: 20 })]);
        const mine = (await s.searchFoods(`${RUN} `, 50)).filter((f) => f.id === `${RUN}:up1`);
        expect(mine.length).toBe(1);
        expect(mine[0]!.name).toBe(`${RUN} new`);
        expect(mine[0]!.kcal_per_100g).toBe(20);
      });

      it("keeps the source's whole nutrient vector, and the portions, verbatim", async () => {
        const s = await open();
        await s.putFoodRefs([ref({
          id: `${RUN}:nut`, name: `${RUN} nut`,
          nutrients: { FASAT: { v: 1.2, u: "g" }, VITC: { v: 12, u: "mg" } },
          portions: [{ label: "1 slice", grams: 30 }],
        })]);
        const [hit] = await s.searchFoods(`${RUN} nut`, 10);
        expect(hit!.nutrients["FASAT"]).toEqual({ v: 1.2, u: "g" });
        expect(hit!.portions).toEqual([{ label: "1 slice", grams: 30 }]);
      });

      it("answers the barcoded product, and null for one it does not know", async () => {
        const s = await open();
        await s.putOffProducts([prod({ barcode: barcode("1"), name: `${RUN} Nutella`, kcal_per_100g: 539 })]);
        const hit = await s.offProductByBarcode(barcode("1"));
        expect(hit?.name).toBe(`${RUN} Nutella`);
        expect(await s.offProductByBarcode("9999999999999")).toBeNull();
      });

      it("upserts a product by barcode rather than duplicating it", async () => {
        const s = await open();
        await s.putOffProducts([prod({ barcode: barcode("2"), name: `${RUN} v1` })]);
        await s.putOffProducts([prod({ barcode: barcode("2"), name: `${RUN} v2`, kcal_per_100g: 100 })]);
        const hit = await s.offProductByBarcode(barcode("2"));
        expect(hit?.name).toBe(`${RUN} v2`);
        expect(hit?.kcal_per_100g).toBe(100);
      });

      it("never lets an empty OFF row erase a label-ocr contribution", async () => {
        const s = await open();
        // The write-back path: a phone read the label and the catalog kept it.
        await s.putOffProducts([prod({ barcode: barcode("3"), source: "label-ocr", name: `${RUN} scanned`, kcal_per_100g: 250 })]);
        // Then a dump ingest arrives knowing nothing but the name.
        await s.putOffProducts([prod({ barcode: barcode("3"), source: "off", name: `${RUN} sparse` })]);
        const hit = await s.offProductByBarcode(barcode("3"));
        expect(hit?.source).toBe("label-ocr");
        expect(hit?.kcal_per_100g).toBe(250);
      });

      it("lets an OFF row that carries real content replace a contributed one", async () => {
        const s = await open();
        await s.putOffProducts([prod({ barcode: barcode("4"), source: "label-ocr", name: `${RUN} scanned`, kcal_per_100g: 250 })]);
        await s.putOffProducts([prod({ barcode: barcode("4"), source: "off", name: `${RUN} enriched`, kcal_per_100g: 251 })]);
        const hit = await s.offProductByBarcode(barcode("4"));
        expect(hit?.source).toBe("off");
        expect(hit?.name).toBe(`${RUN} enriched`);
      });
    });
  });
}

contract("memory", async () => memoryStore());

if (PG_URL) {
  contract("postgres", () => postgresStore(PG_URL, { maxConnections: TEST_POOL }));

  // ── The shape the column actually held ───────────────────────────────────────────────────────
  //
  // POSTGRES ONLY, because it is about jsonb and the memory store has no such distinction.
  //
  // `${JSON.stringify(doc)}::jsonb` looks like it writes an object and does not: Bun's driver
  // already encodes a bound value as jsonb, so a string parameter lands as a jsonb STRING and the
  // cast is a no-op. Every deployed host holds one of those right now. Nothing noticed, because
  // `json()` on the read parses a string as happily as it passes an object through — and it only
  // started to matter when the merge moved into the statement, since `jsonb_set` on a scalar is an
  // error rather than a wrong answer. So: the row upgrades in place on the next write, and the
  // language already in it survives that upgrade.
  // ── The race the merge moved into SQL to stop ────────────────────────────────────────────────
  //
  // POSTGRES ONLY, because it is the only implementation that can HAVE it: the memory store is one
  // process and one event loop. Nothing tested this, which is worth saying plainly — every
  // assertion in `contract()` above is satisfied by an implementation that does read-modify-write
  // inside the method, so the regression this whole change exists to prevent was unguarded.
  describe("two admins saving two languages at once", () => {
    it("loses neither language, and gives them different version numbers", async () => {
      // SEPARATE POOLS. One `postgresStore` would serialise them through its own connection and
      // prove nothing about the statement.
      const a = await postgresStore(PG_URL, { maxConnections: TEST_POOL });
      const b = await postgresStore(PG_URL, { maxConnections: TEST_POOL });
      const de = { ...ONBOARDING_CONTENT.de!, version: 1 };
      const it_ = { ...ONBOARDING_CONTENT.it!, version: 1 };

      const [vDe, vIt] = await Promise.all([
        a.putOnboardingContent("de", de, 1),
        b.putOnboardingContent("it", it_, 1),
      ]);

      const back = await a.getOnboardingContent();
      // Read-modify-write in the engine lost one of these every time the two overlapped.
      expect(back?.de?.welcome.cta).toBe(de.welcome.cta);
      expect(back?.it?.welcome.cta).toBe(it_.welcome.cta);
      // And the counter is ONE counter: two revisions with different words never share a number,
      // which is the whole reason a funnel row can be joined to the copy that produced it.
      expect(vDe).not.toBe(vIt);
      expect(new Set([vDe, vIt, back!.de!.version, back!.it!.version]).size).toBe(2);
    });

    it("gives eight concurrent saves of ONE language eight distinct versions", async () => {
      const stores = await Promise.all(
        Array.from({ length: 8 }, () => postgresStore(PG_URL, { maxConnections: TEST_POOL })),
      );
      const content = { ...DEFAULT_ONBOARDING_CONTENT, version: 1 };
      const versions = await Promise.all(stores.map((st) => st.putOnboardingContent("en", content, 1)));
      expect(new Set(versions).size).toBe(8);
      // The column and the JSON agree on the last one — they are written in the same statement.
      const row = await stores[0]!.getOnboardingContent();
      expect(row?.en?.version).toBe(Math.max(...versions));
    });
  });

  describe("the parent hash of a browser bearer (calodex_app#5534)", () => {
    it("stores hashToken of the parent, never the token itself", async () => {
      // POSTGRES ONLY, because it reads the table directly. What a dump may hold of a token is its
      // hash — the parent link is no exception, or the row of a child hands whoever reads it the
      // session it was minted from.
      const store = await postgresStore(PG_URL, { maxConnections: TEST_POOL });
      const u = (await store.upsertDeviceUser(device(), "en")).userId;
      const cookie = await store.issueToken(u);
      await store.issueToken(u, 3_600_000, cookie);

      const sql = await rawSql();
      const rows = await sql`select parent_hash from tokens where parent_hash is not null and user_id = ${u}`;
      expect(rows).toHaveLength(1);
      expect(String(rows[0]!.parent_hash)).toBe(await hashToken(cookie));
      expect(String(rows[0]!.parent_hash)).not.toBe(cookie);
      // And the parent itself carries none — only a token minted FROM another does.
      const parents = await sql`select parent_hash from tokens where token_hash = ${await hashToken(cookie)}`;
      expect(parents[0]!.parent_hash).toBeNull();
      await sql.end();
      await store.close();
    });
  });

  describe("admin account lookup indexes", () => {
    it("carries a partial lower(email) index for exact-address searches", async () => {
      const store = await postgresStore(PG_URL, { maxConnections: TEST_POOL });
      await store.close();
      const sql = await rawSql();
      const rows = await sql`select indexdef from pg_indexes where tablename = 'identities' and indexname = 'identities_email_lower_idx'`;
      expect(rows).toHaveLength(1);
      expect(rows[0].indexdef).toContain("lower(email)");
      expect(rows[0].indexdef).toContain("email IS NOT NULL");
      await sql.end();
    });
  });

  describe("a content row written as text by an older build", () => {
    it("is repaired by the next write, and keeps what it held", async () => {
      const raw = new SQL(PG_URL);
      const s = await postgresStore(PG_URL, { maxConnections: TEST_POOL });
      const legacy = JSON.stringify({ en: { ...DEFAULT_ONBOARDING_CONTENT, version: 42 } });
      await raw`
        insert into onboarding_content (id, version, content, updated_at)
        values (1, 42, ${legacy}::jsonb, now())
        on conflict (id) do update set version = 42, content = ${legacy}::jsonb`;
      expect((await raw`select jsonb_typeof(content) t from onboarding_content where id = 1`)[0].t)
        .toBe("string");
      // Readable all along — this is why it went unnoticed.
      expect((await s.getOnboardingContent())?.en?.version).toBe(42);

      const version = await s.putOnboardingContent("de", { ...ONBOARDING_CONTENT.de!, version: 1 }, 1);
      const after = await raw`
        select jsonb_typeof(content) whole, jsonb_typeof(content -> 'en') en
        from onboarding_content where id = 1`;
      expect(after[0]).toEqual({ whole: "object", en: "object" });
      // The English the legacy row carried is still there, and the version came off the column
      // rather than off the floor the caller asked for.
      const back = await s.getOnboardingContent();
      expect(back?.en?.version).toBe(42);
      expect(back?.de?.version).toBe(version);
      expect(version).toBe(43);

      await raw`delete from onboarding_content`;
      await raw.end();
    });
  });
} else {
  describe("store contract — postgres", () => {
    it.skip("SKIPPED: run `./dev test` to run against real Postgres", () => {});
  });
}

// ── Session-token lifetime ─────────────────────────────────────────────────────────────────────
//
// A separate suite rather than more cases inside `contract`, because every one of these needs a
// store built with a lifetime short enough to reach and a clock the test moves. The shipped value
// is 180 days; waiting it out is not a test.
//
// REGISTERED LAST ON PURPOSE. `pruneExpiredTokens` is global by definition — it cannot be scoped to
// one user without becoming a different method — so against real Postgres it deletes the rows the
// suites above issued. Those have finished by the time this runs. Moving this block up breaks them
// in a way that reads as a bug in the store.
function tokenLifetime(name: string, make: (opts: StoreOptions) => Promise<Store>) {
  describe(`session tokens — ${name}`, () => {
    const TTL = 60_000;
    // Fixed rather than `Date.now()`, so a failure reproduces with the same numbers.
    let clock = Date.parse("2026-08-01T12:00:00Z");

    let store: Store | null = null;
    const open = async () => (store ??= await make({ sessionTtlMs: TTL, now: () => clock }));
    afterAll(async () => { await store?.close(); });

    it("stops honouring a token that has gone unused for its lifetime", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const token = await s.issueToken(userId);
      expect(await s.userIdForToken(token)).toBe(userId);

      clock += TTL + 1_000;

      // Not "returns a user whose session is stale" — the caller has one question and gets one
      // answer. `routes.ts` turns null into 401, and the app trades its device id for a new token.
      expect(await s.userIdForToken(token)).toBeNull();
    });

    it("keeps a token alive for as long as it is being used", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const token = await s.issueToken(userId);

      // Three quarters of the way to the deadline, then a request. The deadline moves with it.
      clock += Math.floor(TTL * 0.75);
      expect(await s.userIdForToken(token)).toBe(userId);

      // Past where the ORIGINAL deadline was. An absolute expiry would have signed this user out
      // mid-use; the whole point of the sliding one is that only an abandoned token dies.
      clock += Math.floor(TTL * 0.75);
      expect(await s.userIdForToken(token)).toBe(userId);
    });

    it("prunes the idle tokens and leaves the live ones", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");

      // Two tokens for one account — a phone that gets replaced, which is the case this is for.
      const abandoned = await s.issueToken(userId);
      clock += Math.floor(TTL / 2);
      const current = await s.issueToken(userId);

      // Far enough that the first is idle past its lifetime and the second is not. No token is
      // ISSUED after this point, because issuing sweeps on its own and the sweep is what is under
      // test here.
      clock += TTL - Math.floor(TTL / 2) + 1_000;

      // At least one: against real Postgres this table also holds whatever the suites above left,
      // and a global sweep is global. Exactly-one would be asserting the state of the database
      // rather than the behaviour of the method.
      expect(await s.pruneExpiredTokens()).toBeGreaterThanOrEqual(1);
      expect(await s.userIdForToken(abandoned)).toBeNull();
      expect(await s.userIdForToken(current)).toBe(userId);

      // Idempotent, and it does not take the live one on a second pass.
      expect(await s.pruneExpiredTokens()).toBe(0);
      expect(await s.userIdForToken(current)).toBe(userId);
    });

    it("sweeps on issue, so the table stays bounded without a scheduler", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const abandoned = await s.issueToken(userId);

      clock += TTL + 1_000;

      // Nothing calls prune here. Minting is the sweep — a first launch, a sign-in, or the 401
      // recovery in the app's boot path, all of which are rare enough to afford it.
      await s.issueToken(userId);
      expect(await s.pruneExpiredTokens()).toBe(0);
      expect(await s.userIdForToken(abandoned)).toBeNull();
    });

    // ── A LIFETIME OF ITS OWN (#407) ────────────────────────────────────────────────────────
    //
    // The browser's bearer is re-minted from the session cookie on every page load, so it never
    // needs the phone's six idle months — and it lives in a closure on an origin that also serves
    // the admin. `issueToken` therefore takes a lifetime, and these say the store honours it on
    // every path the store-wide one is honoured on: the lookup, the slide, and the sweep.

    it("honours a token's own lifetime rather than the store's", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const ordinary = await s.issueToken(userId);
      const brief = await s.issueToken(userId, Math.floor(TTL / 4));

      clock += Math.floor(TTL / 2);

      // Both were minted at the same moment and neither has been used since. The only thing that
      // separates them is the number handed to `issueToken`.
      expect(await s.userIdForToken(brief)).toBeNull();
      expect(await s.userIdForToken(ordinary)).toBe(userId);
    });

    it("slides a short-lived token on its OWN schedule", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const brief = await s.issueToken(userId, Math.floor(TTL / 4));

      // Three quarters of ITS lifetime, then a request, twice — past where its original deadline
      // was. A refresh interval computed from the store's lifetime instead of the row's would not
      // write the row forward here, and the second lookup would fail.
      clock += Math.floor(TTL / 4 * 0.75);
      expect(await s.userIdForToken(brief)).toBe(userId);
      clock += Math.floor(TTL / 4 * 0.75);
      expect(await s.userIdForToken(brief)).toBe(userId);
    });

    it("sweeps a short-lived token as soon as ITS lifetime is up", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const brief = await s.issueToken(userId, Math.floor(TTL / 4));
      const ordinary = await s.issueToken(userId);

      clock += Math.floor(TTL / 4) + 1_000;

      expect(await s.pruneExpiredTokens()).toBeGreaterThanOrEqual(1);
      expect(await s.userIdForToken(brief)).toBeNull();
      expect(await s.userIdForToken(ordinary)).toBe(userId);
    });
  });
}

/**
 * The proposal's lifetime under an injected clock. Every pending path — the lookup's lazy expiry,
 * the claim's refusal of an expired row, the sweep — must read the store's clock, or a test cannot
 * move time for it and the two implementations can drift apart on the one path a race depends on.
 */
function pendingLifetime(name: string, make: (opts: StoreOptions) => Promise<Store>) {
  describe(`pending meals — ${name}`, () => {
    let clock = Date.parse("2026-08-01T12:00:00Z");
    let store: Store | null = null;
    const open = async () => (store ??= await make({ now: () => clock }));
    afterAll(async () => { await store?.close(); });

    it("expires, refuses the claim, and sweeps on the store's clock, not the wall's", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      const row = { id: crypto.randomUUID(), userId: u, analysis: meal(u), date: "2026-08-01", expiresAt: clock + 60_000 };
      await s.putPending(row);
      expect((await s.getPending(u, row.id))?.id).toBe(row.id);
      clock += 61_000;
      // Still on disk (nothing swept it), and every path now calls it expired.
      expect(await s.dropPending(u, row.id)).toBe(false);
      expect(await s.getPending(u, row.id)).toBeNull();
      const live = { ...row, id: crypto.randomUUID(), expiresAt: clock + 60_000 };
      const dead = { ...row, id: crypto.randomUUID(), expiresAt: clock - 1 };
      await s.putPending(live);
      await s.putPending(dead);
      clock += 30_000;
      expect(await s.pruneExpiredPendings()).toBeGreaterThanOrEqual(1);
      expect(await s.dropPending(u, live.id)).toBe(true);
    });

    it("stamps the lines it writes from the store's clock, which is what the app shows as the time", async () => {
      const s = await open();
      const u = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.appendChat(u, [{ role: "user", kind: "text", text: "hi" }]);
      expect((await s.chatBefore(u, null, 1))[0]!.ts).toBe(new Date(clock).toISOString());
    });
  });
}

/** What an assistant's credentials owe (#1180): one use per code, rotation, reuse detection, scoping. */
function mcpCredentials(name: string, make: (opts: StoreOptions) => Promise<Store>) {
  describe(`mcp credentials — ${name}`, () => {
    const HOUR = 60 * 60 * 1000;
    const GRACE = 30_000;
    const CLIENT = "https://claude.ai/oauth/client";
    let clock = Date.parse("2026-12-22T12:00:00Z");
    let store: Store | null = null;
    const open = async () => (store ??= await make({ now: () => clock }));
    afterAll(async () => { await store?.close(); });
    const secret = () => hashToken(crypto.randomUUID());
    const grant = { clientId: CLIENT, clientName: "Claude" };
    const pair = async () => ({
      accessHash: await secret(), accessExpiresAt: clock + HOUR,
      refreshHash: await secret(), refreshExpiresAt: clock + 720 * HOUR,
    });
    const user = async () => (await (await open()).upsertDeviceUser(device(), "en")).userId;
    const code = () => ({ ...grant, redirectUri: "https://claude.ai/cb", challenge: "c", expiresAt: clock + 60_000 });

    it("spends a code once, with everything the token request is checked against", async () => {
      const s = await open();
      const userId = await user();
      const hash = await secret();
      await s.putMcpCode(userId, hash, code());
      expect(await s.spendMcpCode(hash)).toEqual({ ...code(), userId });
      expect(await s.spendMcpCode(hash)).toBeNull();
    });

    it("gives a code to one of two callers at the same moment", async () => {
      const s = await open();
      const hash = await secret();
      await s.putMcpCode(await user(), hash, code());
      const got = await Promise.all([1, 2, 3, 4].map(() => s.spendMcpCode(hash)));
      expect(got.filter((g) => g !== null)).toHaveLength(1);
    });

    // The copies kept so that an assistant's change can be undone.
    const DAY = 24 * HOUR;
    const PHOTO = { position: 0, mime: "image/jpeg", bytes: new Uint8Array([0xff, 0xd8, 1, 2, 3]) };
    const undoable = async () => {
      const s = await open();
      const userId = await user();
      const connectionId = await s.openMcpConnection(userId, grant, await pair());
      const m = meal(userId, { notes: "as it was", logged_zone: "Europe/Berlin" });
      await s.insertMeal(m);
      await s.putPhotos(userId, m.id, [PHOTO]);
      return { s, userId, connectionId, m, ticket: () => ({ id: crypto.randomUUID(), connectionId, expiresAt: clock + DAY }) };
    };

    it("puts a deleted meal back whole, photos included, as a newer version, once", async () => {
      const { s, userId, connectionId, m, ticket } = await undoable();
      await s.updateMealIfVersion(userId, m.id, { kcal: 300 }, 0);
      const was = await s.getMeal(userId, m.id);
      const t = ticket();
      expect(await s.deleteMealForUndo(userId, m.id, t)).toBe(true);
      expect(await s.getMeal(userId, m.id)).toBeNull();
      expect((await s.mealUndo(userId, connectionId, t.id))!).toMatchObject({ afterVersion: null, before: { id: m.id, kcal: 300 } });
      expect(await s.restoreDeletedMeal(userId, connectionId, t.id, m.verdicts)).toEqual(was);
      expect((await s.getMealVersioned(userId, m.id))!.version).toBe(2);
      expect((await s.mealMirrorRows(userId, m.date, m.date)).find((r) => r.id === m.id)?.version).toBe(2);
      const [p] = await s.getPhotos(userId, m.id);
      expect([...p!.bytes]).toEqual([...PHOTO.bytes]);
      expect(await s.restoreDeletedMeal(userId, connectionId, t.id, m.verdicts)).toBeNull();
    });

    it("copies a meal in the write that corrects it, so a copy means the correction landed", async () => {
      const { s, userId, connectionId, m, ticket } = await undoable();
      const lost = ticket();
      expect(await s.updateMealIfVersion(userId, m.id, { kcal: 300 }, 7, lost)).toBe("conflict");
      expect(await s.mealUndo(userId, connectionId, lost.id)).toBeNull();
      const t = ticket();
      expect(await s.updateMealIfVersion(userId, m.id, { kcal: 300 }, 0, t)).toMatchObject({ kcal: 300 });
      expect(await s.mealUndo(userId, connectionId, t.id))
        .toMatchObject({ afterVersion: 1, expiresAt: t.expiresAt, before: { kcal: 260, notes: "as it was" } });
      // The same ticket never copies twice: the first copy is the one worth having, and the write goes with it.
      await s.updateMealIfVersion(userId, m.id, { kcal: 999 }, 1, t).catch(() => null);
      expect(await s.getMeal(userId, m.id)).toMatchObject({ kcal: 300 });
      expect(await s.mealUndo(userId, connectionId, t.id)).toMatchObject({ before: { kcal: 260 } });
      expect(await s.restoreDeletedMeal(userId, connectionId, t.id, m.verdicts)).toBeNull();
    });

    it("leaves no copy when a correction and the app's delete meet, or when the meal is gone already", async () => {
      for (let i = 0; i < 5; i++) {
        const { s, userId, connectionId, m, ticket } = await undoable();
        const t = ticket();
        await Promise.all([s.updateMealIfVersion(userId, m.id, { kcal: 300 }, 0, t), s.deleteMeal(userId, m.id)]);
        expect(await s.mealUndo(userId, connectionId, t.id)).toBeNull();
      }
      const { s, userId, connectionId, m, ticket } = await undoable();
      const t = ticket();
      await s.deleteMealForUndo(userId, m.id, t);
      expect(await s.deleteMeal(userId, m.id)).toBe(false);
      expect(await s.mealUndo(userId, connectionId, t.id)).toBeNull();
    });

    it("keeps no copy past a delete in the app, a disconnect, a deleted account or its day", async () => {
      clock += DAY;
      await (await open()).pruneMealUndo();
      const app = await undoable();
      const a = app.ticket();
      await app.s.updateMealIfVersion(app.userId, app.m.id, { kcal: 300 }, 0, a);
      await app.s.deleteMeal(app.userId, app.m.id);
      expect(await app.s.mealUndo(app.userId, app.connectionId, a.id)).toBeNull();

      const left = await undoable();
      const b = left.ticket();
      await left.s.deleteMealForUndo(left.userId, left.m.id, b);
      await left.s.revokeMcpConnection(left.userId, left.connectionId);
      expect(await left.s.mealUndo(left.userId, left.connectionId, b.id)).toBeNull();

      const erased = await undoable();
      const c = erased.ticket();
      await erased.s.deleteMealForUndo(erased.userId, erased.m.id, c);
      await erased.s.deleteUser(erased.userId);

      const old = await undoable();
      const d = old.ticket();
      await old.s.deleteMealForUndo(old.userId, old.m.id, d);
      clock += DAY;
      expect(await old.s.mealUndo(old.userId, old.connectionId, d.id)).toBeNull();
      expect(await old.s.restoreDeletedMeal(old.userId, old.connectionId, d.id, {})).toBeNull();
      // Exactly one: the other three are already gone, not merely unreadable.
      expect(await old.s.pruneMealUndo()).toBe(1);
      expect(await old.s.pruneMealUndo()).toBe(0);
    });

    it("gives a copy to nobody but the connection that made the change", async () => {
      const { s, userId, connectionId, m, ticket } = await undoable();
      const other = await undoable();
      const second = await s.openMcpConnection(userId, grant, await pair());
      const t = ticket();
      await s.deleteMealForUndo(userId, m.id, t);
      for (const [u, c] of [[other.userId, other.connectionId], [other.userId, connectionId], [userId, second]] as const) {
        expect(await s.mealUndo(u, c, t.id)).toBeNull();
        expect(await s.restoreDeletedMeal(u, c, t.id, {})).toBeNull();
      }
      expect(await s.deleteMealForUndo(other.userId, m.id, other.ticket())).toBe(false);
      expect(await s.restoreDeletedMeal(userId, connectionId, t.id, m.verdicts)).not.toBeNull();
    });

    it("ends at a merge: a consent never follows an anonymous session into the real account", async () => {
      const s = await open();
      const [anon, real] = [await user(), await s.createUser("en")];
      await s.addIdentity(real, "google", crypto.randomUUID());
      const [t, hash] = [await pair(), await secret()];
      await s.openMcpConnection(anon, grant, t);
      await s.putMcpCode(anon, hash, code());
      expect(typeof (await s.mergeUsers(anon, real))).toBe("number");
      expect(await s.mcpAccess(t.accessHash)).toBeNull();
      expect(await s.spendMcpCode(hash)).toBeNull();
      expect(await s.mcpConnections(real)).toEqual([]);
    });

    it("never spends an expired code", async () => {
      const s = await open();
      const hash = await secret();
      await s.putMcpCode(await user(), hash, code());
      clock += 61_000;
      expect(await s.spendMcpCode(hash)).toBeNull();
    });

    it("resolves an access token until it expires, and never a refresh token", async () => {
      const s = await open();
      const userId = await user();
      const t = await pair();
      const connectionId = await s.openMcpConnection(userId, grant, t);
      expect(await s.mcpAccess(t.accessHash)).toEqual({ userId, connectionId, clientId: CLIENT });
      expect(await s.mcpAccess(t.refreshHash)).toBeNull();
      clock += HOUR;
      expect(await s.mcpAccess(t.accessHash)).toBeNull();
    });

    it("rotates a refresh token, serves a repeat inside the grace, and ends the connection after it", async () => {
      const s = await open();
      const userId = await user();
      const first = await pair();
      const connectionId = await s.openMcpConnection(userId, grant, first);
      const second = await pair();
      expect((await s.refreshMcpConnection(first.refreshHash, CLIENT, second, GRACE))?.connectionId).toBe(connectionId);
      const repeat = await pair();
      expect(await s.refreshMcpConnection(first.refreshHash, CLIENT, repeat, GRACE)).not.toBeNull();
      clock += GRACE + 1;
      expect(await s.refreshMcpConnection(first.refreshHash, CLIENT, await pair(), GRACE)).toBeNull();
      // The newest tokens die with it: nobody can say which holder is the thief.
      for (const t of [second, repeat]) expect(await s.mcpAccess(t.accessHash)).toBeNull();
      expect(await s.refreshMcpConnection(second.refreshHash, CLIENT, await pair(), GRACE)).toBeNull();
      expect(await s.mcpConnections(userId)).toEqual([]);
    });

    // A copy stolen and used inside the grace: both holders get a pair, and only one may go on.
    it("lets one of two successors live: once it is replaced, the other one's use ends the connection", async () => {
      const s = await open();
      const userId = await user();
      const [first, mine, theirs] = [await pair(), await pair(), await pair()];
      await s.openMcpConnection(userId, grant, first);
      await Promise.all([mine, theirs].map((t) => s.refreshMcpConnection(first.refreshHash, CLIENT, t, GRACE)));
      clock += HOUR;
      const next = await pair();
      expect(await s.refreshMcpConnection(mine.refreshHash, CLIENT, next, GRACE)).not.toBeNull();
      clock += HOUR / 2;
      expect(await s.refreshMcpConnection(theirs.refreshHash, CLIENT, await pair(), GRACE)).toBeNull();
      expect(await s.mcpAccess(next.accessHash)).toBeNull();
      expect(await s.mcpConnections(userId)).toEqual([]);
    });

    it("refuses a refresh by another client, an access token as a refresh, and an expired one", async () => {
      const s = await open();
      const t = await pair();
      const userId = await user();
      await s.openMcpConnection(userId, grant, t);
      expect(await s.refreshMcpConnection(t.refreshHash, "https://chatgpt.com/x", await pair(), GRACE)).toBeNull();
      expect(await s.refreshMcpConnection(t.accessHash, CLIENT, await pair(), GRACE)).toBeNull();
      clock += 720 * HOUR;
      expect(await s.refreshMcpConnection(t.refreshHash, CLIENT, await pair(), GRACE)).toBeNull();
    });

    it("lists and revokes only the caller's own connections", async () => {
      const s = await open();
      const [mine, theirs] = [await user(), await user()];
      const t = await pair();
      const id = await s.openMcpConnection(theirs, grant, t);
      expect(await s.mcpConnections(mine)).toEqual([]);
      expect(await s.revokeMcpConnection(mine, id)).toBe(false);
      expect(await s.revokeMcpConnection(mine, "not-a-uuid")).toBe(false);
      expect(await s.mcpAccess(t.accessHash)).not.toBeNull();
      expect(await s.mcpConnections(theirs)).toEqual([{ ...grant, id, createdAt: clock, lastUsedAt: clock }]);
      expect(await s.revokeMcpConnection(theirs, id)).toBe(true);
      expect(await s.mcpAccess(t.accessHash)).toBeNull();
    });

    it("ends a connection by either of its tokens, for the client that holds it", async () => {
      const s = await open();
      const t = await pair();
      await s.openMcpConnection(await user(), grant, t);
      await s.revokeMcpToken(t.refreshHash, "https://chatgpt.com/x");
      expect(await s.mcpAccess(t.accessHash)).not.toBeNull();
      await s.revokeMcpToken(t.refreshHash, CLIENT);
      expect(await s.mcpAccess(t.accessHash)).toBeNull();
    });

    it("revokes everything of one account, a code in flight included, and goes with the account", async () => {
      const s = await open();
      const userId = await user();
      const [t, hash] = [await pair(), await secret()];
      await s.openMcpConnection(userId, grant, t);
      await s.putMcpCode(userId, hash, code());
      await s.revokeMcpConnections(userId);
      expect(await s.mcpAccess(t.accessHash)).toBeNull();
      expect(await s.spendMcpCode(hash)).toBeNull();
      const again = await pair();
      await s.openMcpConnection(userId, grant, again);
      await s.deleteUser(userId);
      expect(await s.mcpAccess(again.accessHash)).toBeNull();
    });

    it("prunes a connection only when no token of it can work again", async () => {
      const s = await open();
      const userId = await user();
      await s.openMcpConnection(userId, grant, await pair());
      clock += 2 * HOUR;
      await s.pruneMcp();
      expect(await s.mcpConnections(userId)).toHaveLength(1);
      clock += 720 * HOUR;
      expect(await s.pruneMcp()).toBeGreaterThanOrEqual(1);
      expect(await s.mcpConnections(userId)).toEqual([]);
    });
  });
}

/**
 * The pairing code's lifetime, under an injected clock.
 *
 * A pairing code is a credential a person types, so the store owes it exactly what it owes a bearer
 * token: it is written down as a HASH, it is claimable ONCE, and an expired one is
 * indistinguishable from one that never existed. The claim is a single guarded delete for the same
 * reason `dropPending` is — read-then-delete is two deliveries away from handing one account's
 * session to two browsers.
 */
function pairingCodes(name: string, make: (opts: StoreOptions) => Promise<Store>) {
  describe(`pairing codes — ${name}`, () => {
    let clock = Date.parse("2026-09-07T12:00:00Z");
    let store: Store | null = null;
    const open = async () => (store ??= await make({ now: () => clock }));
    afterAll(async () => { await store?.close(); });

    /** A hash-shaped value, since that is all the store is ever handed. */
    const codeHash = () => hashToken(crypto.randomUUID());

    it("round trips once — the code resolves to its account, and never a second time", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const hash = await codeHash();
      await s.putPairingCode(userId, hash, clock + 60_000);
      expect(await s.claimPairingCode(hash)).toBe(userId);
      // The single-use property, and it is the store's rather than the engine's: whoever wins the
      // delete gets the account, and there is no second winner.
      expect(await s.claimPairingCode(hash)).toBeNull();
    });

    it("never claims an expired code, and takes the row with it", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const hash = await codeHash();
      await s.putPairingCode(userId, hash, clock + 60_000);
      clock += 61_000;
      expect(await s.claimPairingCode(hash)).toBeNull();
      // Gone rather than merely refused: a row that survived a refusal is a row a clock moving
      // backwards would make live again.
      expect(await s.claimPairingCode(hash)).toBeNull();
    });

    it("holds ONE live code per account — a new mint kills the old one", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const first = await codeHash();
      const second = await codeHash();
      await s.putPairingCode(userId, first, clock + 60_000);
      await s.putPairingCode(userId, second, clock + 60_000);
      expect(await s.claimPairingCode(first)).toBeNull();
      expect(await s.claimPairingCode(second)).toBe(userId);
    });

    it("sweeps expired codes on mint, so the table stays bounded without a scheduler", async () => {
      const s = await open();
      const mine = (await s.upsertDeviceUser(device(), "en")).userId;
      const other = (await s.upsertDeviceUser(device(), "en")).userId;
      const abandoned = await codeHash();
      await s.putPairingCode(other, abandoned, clock + 60_000);

      clock += 61_000;
      // Somebody else's mint is what sweeps it. Nothing here calls a prune method, because there
      // is not one: minting is rare and is the write path that can afford the sweep.
      await s.putPairingCode(mine, await codeHash(), clock + 60_000);

      // AND THE CLOCK GOES BACK, which is the whole assertion. Claiming while it is still expired
      // answers null whether the row was swept or merely refused, so asking that way proves the
      // sweep ran only if the sweep was never going to be the thing that broke. Wound back to when
      // the code was live, a row that survived resolves to its account and says so.
      clock -= 61_000;
      expect(await s.claimPairingCode(abandoned)).toBeNull();
    });

    it("goes with the account", async () => {
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const hash = await codeHash();
      await s.putPairingCode(userId, hash, clock + 60_000);
      await s.deleteUser(userId);
      // A code outliving its account is a code that would mint a session for a user id nothing
      // resolves — and in Postgres it is a foreign key nobody swept.
      expect(await s.claimPairingCode(hash)).toBeNull();
    });
  });
}

/**
 * The retention sweep for accounts nobody can reach again (#106). `/start` mints an account at the
 * first onboarding answer and its cookie dies with the browser; an anonymous install abandoned at
 * the same place is the same class. After `before` milliseconds of nothing they are deleted — but
 * an account with an identity that can still reach it, one logged meal, or a session still in use
 * is none of the sweep's business. Neither is one that ever touched onboarding: #3357 keeps the
 * answers of a dropped-out walk forever, and the events are where they ride — so what the sweep
 * still removes is the pure shell, a credential that never produced a funnel row.
 *
 * Every test opens its OWN store, so a count can be exact: the sweeps above share one store per
 * suite and settle for `toBeGreaterThanOrEqual`, which is what a shared one would make this do.
 */
function abandonedAccounts(name: string, make: (opts: StoreOptions) => Promise<Store>) {
  describe(`abandoned accounts — ${name}`, () => {
    const DAY = 24 * 60 * 60 * 1000;
    let clock = 0;
    let stores: Store[] = [];
    const open = async () => {
      const s = await make({ now: () => clock });
      stores.push(s);
      return s;
    };
    afterAll(async () => {
      for (const s of stores) await s.close();
      stores = [];
    });

    it("deletes an account that has nothing but the credential it was born with, once idle", async () => {
      clock = Date.parse("2026-08-01T12:00:00Z");
      const s = await open();
      // The anonymous device account — a `device` identity is the install's own credential, not a
      // way back from anywhere else, so it is "no identity" for this purpose.
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const token = await s.issueToken(userId);

      clock += 31 * DAY;

      // At least one: the sweep is the whole table's, so against real Postgres it also collects
      // whatever the suites above left behind — exactly-one would be asserting database state.
      expect(await s.pruneAbandonedAccounts(clock - 30 * DAY)).toBeGreaterThanOrEqual(1);
      // Gone means gone — the profile answers nothing and the session resolves nobody.
      expect(await s.getProfile(userId)).toBeNull();
      expect(await s.userIdForToken(token)).toBeNull();
      // And a second pass finds nothing, which is what makes a daily job safe to leave running.
      expect(await s.pruneAbandonedAccounts(clock - 30 * DAY)).toBe(0);
    });

    it("deletes the account a browser abandoned before its first answer", async () => {
      clock = Date.parse("2026-08-01T12:00:00Z");
      const s = await open();
      // `createUser` is the `/start` path: no device id, no identity row, a session cookie that
      // went away when the tab did. A real one is minted at the first answer, so a row with no
      // funnel event is the shell a lost write leaves — still the sweep's business (#3357).
      const userId = await s.createUser("en");

      clock += 31 * DAY;

      expect(await s.pruneAbandonedAccounts(clock - 30 * DAY)).toBeGreaterThanOrEqual(1);
      expect(await s.getProfile(userId)).toBeNull();
    });

    it("keeps an abandoned account that answered onboarding, answers and all (#3357)", async () => {
      clock = Date.parse("2026-08-01T12:00:00Z");
      const s = await open();
      // The class the issue is about: dropped out of onboarding, unreachable, 31 days idle — and
      // kept, because the answer it gave is kept forever.
      const { userId } = await s.upsertDeviceUser(device(), "en");
      await s.recordOnboardingEvents(userId, [
        { id: `keep-${RUN}`, sessionId: `keep-${RUN}`, place: "goal" as const, action: "answer" as const, contentVersion: 1, field: "goal", value: "lose", at: new Date(clock).toISOString() },
      ]);

      clock += 31 * DAY;

      expect(await s.pruneAbandonedAccounts(clock - 30 * DAY)).toBe(0);
      // Kept means the whole record: the profile the answers patched AND the funnel row itself.
      expect(await s.getProfile(userId)).not.toBeNull();
      const flow = await s.adminOnboardingFlow({ userId, range: { from: null, to: null } });
      expect(flow.rows[0]?.events?.some((e) => e.action === "answer" && e.field === "goal")).toBe(true);
    });

    it("keeps an account that only ever saw a screen — a funnel row is part of the record", async () => {
      clock = Date.parse("2026-08-01T12:00:00Z");
      const s = await open();
      // Any event, not only `answer`: the sweep decides on the row's existence, so the funnel's
      // sessions are not thinned out from under old windows.
      const { userId } = await s.upsertDeviceUser(device(), "en");
      await s.recordOnboardingEvents(userId, [
        { id: `view-${RUN}`, sessionId: `view-${RUN}`, place: "sex" as const, action: "view" as const, contentVersion: 1, at: new Date(clock).toISOString() },
      ]);

      clock += 31 * DAY;

      expect(await s.pruneAbandonedAccounts(clock - 30 * DAY)).toBe(0);
      expect(await s.getProfile(userId)).not.toBeNull();
    });

    it("keeps an account a sign-in can still reach", async () => {
      clock = Date.parse("2026-08-01T12:00:00Z");
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      // Minted per run: `(provider, subject)` is a global primary key, so a fixed subject
      // collides with the row a previous run kept.
      await s.addIdentity(userId, "apple", crypto.randomUUID());

      clock += 31 * DAY;

      expect(await s.pruneAbandonedAccounts(clock - 30 * DAY)).toBe(0);
      expect(await s.getProfile(userId)).not.toBeNull();
    });

    it("keeps an account still being talked to over a transport", async () => {
      clock = Date.parse("2026-08-01T12:00:00Z");
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      // `telegram` mints no session and yet counts: somebody is receiving the bot's messages on
      // the other end of it, so this is not "no identity" however unreachable it is to a login.
      await s.addIdentity(userId, "telegram", crypto.randomUUID());

      clock += 31 * DAY;

      expect(await s.pruneAbandonedAccounts(clock - 30 * DAY)).toBe(0);
      expect(await s.getProfile(userId)).not.toBeNull();
    });

    it("never touches an account that has logged a meal, however idle", async () => {
      clock = Date.parse("2026-08-01T12:00:00Z");
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      await s.insertMeal(meal(userId));

      clock += 31 * DAY;

      expect(await s.pruneAbandonedAccounts(clock - 30 * DAY)).toBe(0);
      expect(await s.getProfile(userId)).not.toBeNull();
    });

    it("never touches an account that has ever paid, however anonymous and idle", async () => {
      clock = Date.parse("2026-08-01T12:00:00Z");
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");
      // A LAPSED grant, deliberately: `entitlement_event_at` is the record's existence marker,
      // and it is the history that disqualifies — the next renewal finds this account or finds
      // nothing, and an erased one makes a paying stranger of somebody who already paid.
      await s.putEntitlement(userId, {
        expiresAt: new Date(clock + DAY).toISOString(),
        productId: "monthly",
        eventAt: new Date(clock).toISOString(),
      });

      clock += 31 * DAY;

      expect(await s.pruneAbandonedAccounts(clock - 30 * DAY)).toBe(0);
      expect(await s.getProfile(userId)).not.toBeNull();
    });

    it("keeps an account still in use — a session touched inside the window", async () => {
      clock = Date.parse("2026-08-01T12:00:00Z");
      const s = await open();
      const { userId } = await s.upsertDeviceUser(device(), "en");

      clock += 29 * DAY;
      await s.issueToken(userId);
      clock += 2 * DAY;

      // Created 31 days ago, active 2 days ago: the account is not idle even though it is old.
      expect(await s.pruneAbandonedAccounts(clock - 30 * DAY)).toBe(0);
      expect(await s.getProfile(userId)).not.toBeNull();
    });

    it("leaves a young account alone, token or no token", async () => {
      clock = Date.parse("2026-08-01T12:00:00Z");
      const s = await open();
      const userId = await s.createUser("en");

      clock += 10 * DAY;

      // Ten days idle is not thirty, whatever the account is missing.
      expect(await s.pruneAbandonedAccounts(clock - 30 * DAY)).toBe(0);
      expect(await s.getProfile(userId)).not.toBeNull();
    });
  });
}

// ── Referrals (#899) ─────────────────────────────────────────────────────────────────────────────
//
// Its own suite for the reason `tokenLifetime` has one: every week here is counted from the
// store's clock, and a clock the test holds still is what makes the dates exact.
function referrals(name: string, make: (opts: StoreOptions) => Promise<Store>) {
  describe(`referrals — ${name}`, () => {
    const DAY = 24 * 60 * 60 * 1000;
    const clock = Date.parse("2026-10-10T12:00:00Z");
    const at = (days: number) => new Date(clock + days * DAY).toISOString();
    let store: Store | null = null;
    const open = async () => (store ??= await make({ now: () => clock }));
    afterAll(async () => { await store?.close(); });
    const codeOf = async (s: Store, userId: string) => (await s.referralOf(userId))!.code;

    it("gives every account its own code from the alphabet, made with the account", async () => {
      const s = await open();
      const { userId: a } = await s.upsertDeviceUser(device(), "en");
      const b = await s.createUser("en");
      const [ca, cb] = [await codeOf(s, a), await codeOf(s, b)];
      expect(ca).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
      expect(cb).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
      expect(ca).not.toBe(cb);
      // It never changes: the link a person shared last month still works.
      expect(await codeOf(s, a)).toBe(ca);
      expect(await s.referralOf(crypto.randomUUID())).toBeNull();
    });

    it("applies a friend's code ONCE and starts the friend's week from now", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const friend = await s.createUser("en");
      expect(await s.bonusUntil(friend)).toBeNull();
      expect(await s.referrerOf(friend)).toBeNull();

      expect(await s.redeemReferral(friend, await codeOf(s, referrer), 7)).toBe("ok");
      expect(await s.bonusUntil(friend)).toBe(at(7));
      expect((await s.referralOf(friend))!.applied).toBe(true);
      expect((await s.referralOf(friend))!.referredBy).toBe(await codeOf(s, referrer));
      // The release hook needs the referrer's id, keys only: null before a code applies and for the referrer.
      expect(await s.referrerOf(friend)).toBe(referrer);
      expect(await s.referrerOf(referrer)).toBeNull();
      expect(await s.referrerOf(crypto.randomUUID())).toBeNull();
      expect(await s.referralOf(referrer)).toMatchObject({ applied: false, referredBy: null, joined: 1, subscribed: 0, daysEarned: 0 });

      // A second code, or the same one again, is refused and grants nothing more.
      const other = await s.createUser("en");
      expect(await s.redeemReferral(friend, await codeOf(s, other), 7)).toBe("already");
      expect(await s.redeemReferral(friend, await codeOf(s, referrer), 7)).toBe("already");
      expect(await s.bonusUntil(friend)).toBe(at(7));
      expect((await s.referralOf(other))!.joined).toBe(0);
    });

    it("banks the friend's week when the link is applied during a live trial", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const friend = await s.createUser("en");
      await s.putEntitlement(friend, { expiresAt: at(3), productId: "yearly", eventAt: at(-1), trial: true });

      expect(await s.redeemReferral(friend, await codeOf(s, referrer), 7)).toBe("ok");
      expect(await s.bankedDays(friend)).toBe(7);
      expect(await s.bonusUntil(friend)).toBeNull();
    });

    it("moves the unused part of a dated week to the bank when a purchase lands, once", async () => {
      let atNow = clock;
      const s = await make({ now: () => atNow });
      try {
        const referrer = await s.createUser("en");
        const friend = await s.createUser("en");
        expect(await s.redeemReferral(friend, await codeOf(s, referrer), 7)).toBe("ok");
        expect(await s.bonusUntil(friend)).toBe(at(7));

        // The purchase begins one day into the week; its webhook reaches this server two days later.
        // What is banked is what is still unused when the write is made. The late delivery loses
        // those two days rather than inventing paid-overlapping time the gift never had.
        const purchaseAt = at(1);
        atNow = clock + 3 * DAY;
        const patch = { expiresAt: at(31), productId: "yearly", eventAt: purchaseAt, trial: false };
        expect(await s.putEntitlement(friend, patch)).toBe(true);
        expect(await s.bankedDays(friend)).toBe(4);
        expect(await s.bonusUntil(friend)).toBeNull();

        expect(await s.putEntitlement(friend, patch)).toBe(false);
        expect(await s.bankedDays(friend)).toBe(4);
        expect(await s.bonusUntil(friend)).toBeNull();
      } finally {
        await s.close();
      }
    });

    it("never grows the total free days through putEntitlement", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      for (const daysAgo of [10, 40]) {
        const friend = await s.createUser("en");
        expect(await s.redeemReferral(friend, await codeOf(s, referrer), 7)).toBe("ok");
        expect(await s.bonusUntil(friend)).toBe(at(7));
        expect(await s.putEntitlement(friend, {
          expiresAt: at(30), productId: "yearly", eventAt: at(-daysAgo), trial: false,
        })).toBe(true);
        expect(await s.bankedDays(friend)).toBe(7);
        expect(await s.bonusUntil(friend)).toBeNull();
      }
    });

    it("takes a refunded reward back out of the bank after a purchase moved it there", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const friend = await s.createUser("en");
      expect(await s.redeemReferral(friend, await codeOf(s, referrer), 7)).toBe("ok");
      expect(await s.putEntitlement(friend, { expiresAt: at(30), productId: "monthly", eventAt: at(0), trial: false })).toBe(true);
      expect(await s.grantReferralWeek(friend, at(0), 7, `t-rm-${RUN}`, `otx-rm-${RUN}`)).toBe(true);
      expect(await s.bonusUntil(referrer)).toBe(at(7));

      // The referrer's own paid month moves their dated reward into the bank. A free code then
      // adds three unrelated days there, so the refund proves which bucket the reward is in.
      expect(await s.putEntitlement(referrer, { expiresAt: at(30), productId: "monthly", eventAt: at(0), trial: false })).toBe(true);
      expect(await s.bonusUntil(referrer)).toBeNull();
      expect(await s.bankedDays(referrer)).toBe(7);
      const code = `RM${RUN.toUpperCase()}`;
      await s.putPromoCode({ code, kind: "free", days: 3, discountCode: null, percent: null, checkoutUrl: null, expiresAt: null, maxRedemptions: null });
      expect(await s.redeemPromoCampaign(referrer, code, clock)).toBe("ok");
      expect(await s.bankedDays(referrer)).toBe(10);

      expect(await s.revokeReferralWeek(friend, `t-rm-${RUN}`)).toBe(true);
      expect(await s.bankedDays(referrer)).toBe(3);
      expect(await s.bonusUntil(referrer)).toBeNull();
    });

    /** A seven-day dated reward earned by `owner`; the refund proves which bucket it is in. */
    const datedReward = async (s: Store, owner: string, label: string): Promise<string> => {
      const friend = await s.createUser("en");
      expect(await s.redeemReferral(friend, await codeOf(s, owner), 7)).toBe("ok");
      expect(await s.grantReferralWeek(friend, at(0), 7, `t-${label}-${RUN}`, "")).toBe(true);
      expect(await s.bonusUntil(owner)).toBe(at(7));
      return friend;
    };
    const paid = { expiresAt: at(30), productId: "monthly", eventAt: at(-1), trial: false };
    const accessEnd = async (s: Store, id: string): Promise<string | null> => referralBonusEnd(
      await s.bonusUntil(id), await s.bankedDays(id), (await s.getEntitlement(id))?.expiresAt,
    );

    /** A banked referral reward whose subscription has since been rewritten to end `lapseDay`. */
    const bankedThenLapsed = async (
      s: Store, days: number, lapseDay: number, label: string,
    ): Promise<{ owner: string; friend: string; transactionId: string }> => {
      const owner = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.putEntitlement(owner, { expiresAt: at(30), productId: "monthly", eventAt: at(-40), trial: false });
      const friend = await s.createUser("en");
      const transactionId = `t-${label}-${RUN}`;
      expect(await s.redeemReferral(friend, await codeOf(s, owner), 7)).toBe("ok");
      expect(await s.grantReferralWeek(friend, at(0), days, transactionId, "")).toBe(true);
      expect(await s.bankedDays(owner)).toBe(days);
      expect(await s.putEntitlement(owner, { expiresAt: at(lapseDay), productId: "monthly", eventAt: at(0), trial: false })).toBe(true);
      return { owner, friend, transactionId };
    };

    /** Write the legacy rows the first transfers left behind: banked days whose subscription clock is gone. */
    const seedClocklessFreeDays = async (s: Store, userId: string, bonusUntil: string | null, banked: number): Promise<void> => {
      if (name === "memory") {
        const seed = (s as unknown as Record<symbol, ((id: string, state: { bonusUntil: string | null; bankedDays: number }) => void) | undefined>)[SEED_CLOCKLESS_FREE_DAYS];
        if (seed === undefined) throw new Error("memory store without its clockless free-day test hook");
        seed(userId, { bonusUntil, bankedDays: banked });
        return;
      }
      const sql = await rawSql();
      await sql`update users set
        entitlement_expires_at = null,
        bonus_until = ${bonusUntil === null ? null : new Date(bonusUntil)},
        referral_banked_days = ${banked}::int
        where id = ${userId}`;
      await sql.end();
    };

    it("keeps a clockless bank whole when a merge leaves no live period", async () => {
      const s = await open();
      for (const bonus of [null, at(-3)]) {
        const legacy = await s.createUser("en");
        await seedClocklessFreeDays(s, legacy, bonus, 7);
        const into = (await s.upsertDeviceUser(device(), "en")).userId;

        expect(typeof (await s.mergeUsers(legacy, into))).toBe("number");
        expect(await s.bankedDays(into)).toBe(0);
        expect(await s.bonusUntil(into)).toBe(at(7));
        expect(await accessEnd(s, into)).toBe(at(7));

        expect(await s.putEntitlement(into, { expiresAt: at(30), productId: "monthly", eventAt: at(1), trial: false })).toBe(true);
        expect(await s.bankedDays(into)).toBe(7);
        expect(await s.bonusUntil(into)).toBeNull();
      }
    });

    it("keeps a clockless bank whole when a lapsed period is transferred onto it", async () => {
      const s = await open();
      for (const bonus of [null, at(-3)]) {
        const into = await s.createUser("en");
        await seedClocklessFreeDays(s, into, bonus, 7);
        const source = (await s.upsertDeviceUser(device(), "en")).userId;
        expect(await s.putEntitlement(source, { expiresAt: at(-2), productId: "monthly", eventAt: at(0), trial: false })).toBe(true);

        expect(await s.moveEntitlement(source, into, at(1))).toBe(true);
        expect(await s.bankedDays(into)).toBe(0);
        expect(await s.bonusUntil(into)).toBe(at(7));
        expect(await accessEnd(s, into)).toBe(at(7));

        expect(await s.putEntitlement(into, { expiresAt: at(30), productId: "monthly", eventAt: at(2), trial: false })).toBe(true);
        expect(await s.bankedDays(into)).toBe(7);
        expect(await s.bonusUntil(into)).toBeNull();
      }
    });

    it("does not spend a clockless bank when a live period arrives", async () => {
      const s = await open();
      for (const bonus of [null, at(-3)]) {
        const legacy = await s.createUser("en");
        await seedClocklessFreeDays(s, legacy, bonus, 7);
        const into = (await s.upsertDeviceUser(device(), "en")).userId;
        expect(await s.putEntitlement(into, { expiresAt: at(30), productId: "monthly", eventAt: at(0), trial: false })).toBe(true);
        expect(typeof (await s.mergeUsers(legacy, into))).toBe("number");
        expect(await s.bankedDays(into)).toBe(7);

        const transferredInto = await s.createUser("en");
        await seedClocklessFreeDays(s, transferredInto, bonus, 7);
        const source = (await s.upsertDeviceUser(device(), "en")).userId;
        expect(await s.putEntitlement(source, { expiresAt: at(30), productId: "monthly", eventAt: at(0), trial: false })).toBe(true);
        expect(await s.moveEntitlement(source, transferredInto, at(1))).toBe(true);
        expect(await s.bankedDays(transferredInto)).toBe(7);
      }
    });

    it("settles each bank before adding them in a merge with no live period", async () => {
      const s = await open();
      const lapsedBank = async (days: number, lapseDay: number, label: string): Promise<string> =>
        (await bankedThenLapsed(s, days, lapseDay, label)).owner;
      // Nine whole lapse days have used nine of ten; two have used two of five. Neither account is
      // live, and the merge may not resurrect what already ran: one plus three are unused. With no
      // live period left those four become a date; a purchase at once banks exactly them, once.
      const from = await lapsedBank(10, -9, "la");
      const into = await lapsedBank(5, -2, "lb");
      expect(typeof (await s.mergeUsers(from, into))).toBe("number");
      expect(await s.bankedDays(into)).toBe(0);
      expect(await s.bonusUntil(into)).toBe(at(4));
      expect(await accessEnd(s, into)).toBe(at(4));
      expect(await s.putEntitlement(into, { expiresAt: at(30), productId: "monthly", eventAt: at(1), trial: false })).toBe(true);
      expect(await s.bankedDays(into)).toBe(4);
      expect(await s.bonusUntil(into)).toBeNull();
    });

    it("ends a merged bank after only its unused days when another lapse clock survives", async () => {
      const s = await open();
      const owner = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.putEntitlement(owner, { expiresAt: at(30), productId: "monthly", eventAt: at(-40), trial: false });
      const friend = await s.createUser("en");
      expect(await s.redeemReferral(friend, await codeOf(s, owner), 7)).toBe("ok");
      expect(await s.grantReferralWeek(friend, at(0), 5, `t-one-${RUN}`, "")).toBe(true);
      expect(await s.putEntitlement(owner, { expiresAt: at(-2), productId: "monthly", eventAt: at(0), trial: false })).toBe(true);

      const survivor = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.putEntitlement(survivor, { expiresAt: at(30), productId: "monthly", eventAt: at(-40), trial: false });
      expect(await s.putEntitlement(survivor, { expiresAt: at(-1), productId: "monthly", eventAt: at(0), trial: false })).toBe(true);

      // Three of the five are unused. They end three days from now, not two days after the
      // one-day-old lapse clock they have been moved onto.
      expect(typeof (await s.mergeUsers(owner, survivor))).toBe("number");
      expect(await accessEnd(s, survivor)).toBe(at(3));
    });

    it("leaves nothing to spend when the merged banks had already run out", async () => {
      const s = await open();
      const owner = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.putEntitlement(owner, { expiresAt: at(30), productId: "monthly", eventAt: at(-40), trial: false });
      const friend = await s.createUser("en");
      expect(await s.redeemReferral(friend, await codeOf(s, owner), 7)).toBe("ok");
      expect(await s.grantReferralWeek(friend, at(0), 10, `t-out-${RUN}`, "")).toBe(true);
      expect(await s.putEntitlement(owner, { expiresAt: at(-20), productId: "monthly", eventAt: at(0), trial: false })).toBe(true);

      const survivor = (await s.upsertDeviceUser(device(), "en")).userId;
      await s.putEntitlement(survivor, { expiresAt: at(30), productId: "monthly", eventAt: at(-40), trial: false });
      expect(await s.putEntitlement(survivor, { expiresAt: at(-1), productId: "monthly", eventAt: at(0), trial: false })).toBe(true);

      expect(typeof (await s.mergeUsers(owner, survivor))).toBe("number");
      expect(await s.bankedDays(survivor)).toBe(0);
      expect(await accessEnd(s, survivor)).toBeNull();
    });

    it("adds two live banks in a merge", async () => {
      const s = await open();
      const payingBank = async (days: number, label: string): Promise<string> => {
        const owner = (await s.upsertDeviceUser(device(), "en")).userId;
        await s.putEntitlement(owner, { expiresAt: at(30), productId: "monthly", eventAt: at(-40), trial: false });
        const friend = await s.createUser("en");
        expect(await s.redeemReferral(friend, await codeOf(s, owner), 7)).toBe("ok");
        expect(await s.grantReferralWeek(friend, at(0), days, `t-${label}-${RUN}`, "")).toBe(true);
        expect(await s.bankedDays(owner)).toBe(days);
        return owner;
      };

      const from = await payingBank(10, "pa");
      const into = await payingBank(5, "pb");
      expect(typeof (await s.mergeUsers(from, into))).toBe("number");
      expect(await s.bankedDays(into)).toBe(15);
    });

    it("banks a dated reward when a live period arrives in a merge, either way", async () => {
      const s = await open();

      const payingAnon = (await s.upsertDeviceUser(device(), "en")).userId;
      const survivor = (await s.upsertDeviceUser(device(), "en")).userId;
      const intoFriend = await datedReward(s, survivor, "mi");
      await s.putEntitlement(payingAnon, paid);
      expect(typeof (await s.mergeUsers(payingAnon, survivor))).toBe("number");
      expect(await s.bonusUntil(survivor)).toBeNull();
      expect(await s.bankedDays(survivor)).toBe(7);
      expect(await s.revokeReferralWeek(intoFriend, `t-mi-${RUN}`)).toBe(true);
      expect(await s.bankedDays(survivor)).toBe(0);

      const datedAnon = (await s.upsertDeviceUser(device(), "en")).userId;
      const payingSurvivor = (await s.upsertDeviceUser(device(), "en")).userId;
      const fromFriend = await datedReward(s, datedAnon, "mf");
      await s.putEntitlement(payingSurvivor, paid);
      expect(typeof (await s.mergeUsers(datedAnon, payingSurvivor))).toBe("number");
      expect(await s.bonusUntil(payingSurvivor)).toBeNull();
      expect(await s.bankedDays(payingSurvivor)).toBe(7);
      expect(await s.revokeReferralWeek(fromFriend, `t-mf-${RUN}`)).toBe(true);
      expect(await s.bankedDays(payingSurvivor)).toBe(0);
    });

    it("banks a dated reward when a live period arrives in a transfer", async () => {
      const s = await open();
      const source = (await s.upsertDeviceUser(device(), "en")).userId;
      const into = (await s.upsertDeviceUser(device(), "en")).userId;
      const friend = await datedReward(s, into, "tr");
      await s.putEntitlement(source, paid);

      expect(await s.moveEntitlement(source, into, at(0))).toBe(true);
      expect(await s.bonusUntil(into)).toBeNull();
      expect(await s.bankedDays(into)).toBe(7);
      expect(await s.revokeReferralWeek(friend, `t-tr-${RUN}`)).toBe(true);
      expect(await s.bankedDays(into)).toBe(0);
    });

    it("turns a transfer source's waiting bank into dated access", async () => {
      const s = await open();
      const source = (await s.upsertDeviceUser(device(), "en")).userId;
      const into = (await s.upsertDeviceUser(device(), "en")).userId;
      await datedReward(s, source, "tsw");
      expect(await s.putEntitlement(source, { expiresAt: at(30), productId: "monthly", eventAt: at(0), trial: false })).toBe(true);
      expect(await s.bankedDays(source)).toBe(7);
      expect(await s.bonusUntil(source)).toBeNull();

      expect(await s.moveEntitlement(source, into, at(1))).toBe(true);
      expect(await s.bankedDays(source)).toBe(0);
      expect(await s.bonusUntil(source)).toBe(at(7));
      expect(await accessEnd(s, source)).toBe(at(7));
    });

    it("turns a transfer source's running bank into only its unused dated access", async () => {
      const s = await open();
      const { owner: source } = await bankedThenLapsed(s, 10, -2, "tsr");
      const into = (await s.upsertDeviceUser(device(), "en")).userId;

      expect(await s.moveEntitlement(source, into, at(1))).toBe(true);
      expect(await s.bankedDays(source)).toBe(0);
      expect(await s.bonusUntil(source)).toBe(at(8));
      expect(await accessEnd(s, source)).toBe(at(8));
    });

    it("keeps a running bank's access end when a lapsed period is transferred onto it", async () => {
      const s = await open();
      const cases = [
        { bank: 10, lapse: -9, incoming: -2, expected: 1, label: "tla" },
        { bank: 5, lapse: -2, incoming: -20, expected: 3, label: "tlb" },
      ];
      for (const c of cases) {
        const { owner: into } = await bankedThenLapsed(s, c.bank, c.lapse, c.label);
        const source = (await s.upsertDeviceUser(device(), "en")).userId;
        expect(await s.putEntitlement(source, { expiresAt: at(c.incoming), productId: "monthly", eventAt: at(0), trial: false })).toBe(true);

        expect(await s.moveEntitlement(source, into, at(1))).toBe(true);
        expect(await s.bankedDays(into)).toBe(0);
        expect(await s.bonusUntil(into)).toBe(at(c.expected));
        expect(await accessEnd(s, into)).toBe(at(c.expected));
      }
    });

    it("keeps part-day bank remainders exact in a merge with no live period", async () => {
      const s = await open();
      const cases = [
        { bankLapse: -2, survivorLapse: -1.9, expected: 3, label: "pda" },
        { bankLapse: -2.9, survivorLapse: -1, expected: 2.1, label: "pdb" },
      ];
      for (const c of cases) {
        const { owner: from } = await bankedThenLapsed(s, 5, c.bankLapse, c.label);
        const into = (await s.upsertDeviceUser(device(), "en")).userId;
        expect(await s.putEntitlement(into, { expiresAt: at(c.survivorLapse), productId: "monthly", eventAt: at(0), trial: false })).toBe(true);

        expect(typeof (await s.mergeUsers(from, into))).toBe("number");
        expect(await s.bankedDays(into)).toBe(0);
        expect(await s.bonusUntil(into)).toBe(at(c.expected));
        expect(await accessEnd(s, into)).toBe(at(c.expected));
      }
    });

    it("takes a refund back off the date a transfer source's bank became", async () => {
      const s = await open();
      const source = (await s.upsertDeviceUser(device(), "en")).userId;
      const into = (await s.upsertDeviceUser(device(), "en")).userId;
      const friend = await datedReward(s, source, "trf");
      expect(await s.putEntitlement(source, { expiresAt: at(30), productId: "monthly", eventAt: at(0), trial: false })).toBe(true);
      expect(await s.moveEntitlement(source, into, at(1))).toBe(true);
      expect(await s.bonusUntil(source)).toBe(at(7));

      expect(await s.revokeReferralWeek(friend, `t-trf-${RUN}`)).toBe(true);
      expect(await s.bankedDays(source)).toBe(0);
      expect(await s.bonusUntil(source)).toBe(at(0));
      expect(await accessEnd(s, source)).toBe(at(0));
    });

    it("takes a refund back off the date a merge made of a bank", async () => {
      const s = await open();
      const { owner, friend, transactionId } = await bankedThenLapsed(s, 10, -2, "mrf");
      const into = (await s.upsertDeviceUser(device(), "en")).userId;

      expect(typeof (await s.mergeUsers(owner, into))).toBe("number");
      expect(await accessEnd(s, into)).toBe(at(8));
      expect(await s.revokeReferralWeek(friend, transactionId)).toBe(true);
      expect(await s.bankedDays(into)).toBe(0);
      expect(await s.bonusUntil(into)).toBe(at(0));
      expect(await accessEnd(s, into)).toBe(at(0));
    });

    it("takes a refund back off the date a lapsed transfer left of a bank", async () => {
      const s = await open();
      const { owner: into, friend, transactionId } = await bankedThenLapsed(s, 10, -2, "ltr");
      const source = (await s.upsertDeviceUser(device(), "en")).userId;
      expect(await s.putEntitlement(source, { expiresAt: at(-20), productId: "monthly", eventAt: at(0), trial: false })).toBe(true);

      expect(await s.moveEntitlement(source, into, at(1))).toBe(true);
      expect(await accessEnd(s, into)).toBe(at(8));
      expect(await s.revokeReferralWeek(friend, transactionId)).toBe(true);
      expect(await s.bankedDays(into)).toBe(0);
      expect(await s.bonusUntil(into)).toBe(at(0));
      expect(await accessEnd(s, into)).toBe(at(0));
    });

    it("takes a refund back off the date an already-over later paid end made of a bank (calodex#1347)", async () => {
      const s = await open();
      const { owner, friend, transactionId } = await bankedThenLapsed(s, 7, -2, "lsw");
      // Stored end at(-2), a bank of 7 running to at(5): the notice ending at(-1) is already
      // over and later than the bank's start, so the bank becomes its own end — and the grants
      // it held are relabelled to the date, the same write a transfer's row-end fold makes.
      expect(await s.putEntitlement(owner, {
        expiresAt: at(-1), productId: "monthly", eventAt: at(1), trial: false,
      })).toBe(true);
      expect(await s.bankedDays(owner)).toBe(0);
      expect(await s.bonusUntil(owner)).toBe(at(5));
      expect(await accessEnd(s, owner)).toBe(at(5));

      expect(await s.revokeReferralWeek(friend, transactionId)).toBe(true);
      expect(await s.bankedDays(owner)).toBe(0);
      expect(await s.bonusUntil(owner)).toBe(at(0));
      expect(await accessEnd(s, owner)).toBe(at(0));
    });

    it("banks the date a transfer source kept exactly once when a purchase arrives", async () => {
      const s = await open();
      const source = (await s.upsertDeviceUser(device(), "en")).userId;
      const into = (await s.upsertDeviceUser(device(), "en")).userId;
      await datedReward(s, source, "tpo");
      expect(await s.putEntitlement(source, { expiresAt: at(30), productId: "monthly", eventAt: at(0), trial: false })).toBe(true);
      expect(await s.moveEntitlement(source, into, at(1))).toBe(true);
      expect(await s.bonusUntil(source)).toBe(at(7));

      const patch = { expiresAt: at(40), productId: "monthly", eventAt: at(2), trial: false };
      expect(await s.putEntitlement(source, patch)).toBe(true);
      expect(await s.bankedDays(source)).toBe(7);
      expect(await s.bonusUntil(source)).toBeNull();
      expect(await s.putEntitlement(source, patch)).toBe(false);
      expect(await s.bankedDays(source)).toBe(7);
      expect(await accessEnd(s, source)).toBe(at(47));
    });

    (name === "postgres" ? it : it.skip)("moves the week once when one webhook delivery races itself", async () => {
      let atNow = clock;
      const a = await make({ now: () => atNow });
      const b = await make({ now: () => atNow });
      try {
        const referrer = await a.createUser("en");
        const friend = await a.createUser("en");
        expect(await a.redeemReferral(friend, await codeOf(a, referrer), 7)).toBe("ok");

        atNow = clock + 3 * DAY;
        const patch = { expiresAt: at(31), productId: "yearly", eventAt: at(1), trial: false };
        const applied = await Promise.all([
          a.putEntitlement(friend, patch),
          b.putEntitlement(friend, patch),
        ]);
        expect([...applied].sort()).toEqual([false, true]);
        expect(await a.bankedDays(friend)).toBe(4);
        expect(await a.bonusUntil(friend)).toBeNull();
      } finally {
        await a.close();
        await b.close();
      }
    });

    it("refuses an unknown code and the account's own, storing nothing", async () => {
      const s = await open();
      const me = await s.createUser("en");
      expect(await s.redeemReferral(me, "ZZZZZZ", 7)).toBe("unknown");
      expect(await s.redeemReferral(me, await codeOf(s, me), 7)).toBe("own");
      expect(await s.bonusUntil(me)).toBeNull();
      expect((await s.referralOf(me))!.applied).toBe(false);
      // Refused, not burnt: a friend's code still applies afterwards.
      const friendOf = await s.createUser("en");
      expect(await s.redeemReferral(me, await codeOf(s, friendOf), 7)).toBe("ok");
    });

    // Must-fix (#597 review): a code is for somebody who has not paid yet. An account that ever
    // bought anything is refused — a trial that never converted is not a purchase and may still
    // join — and a payment from before the code applied never pays the referrer, even delivered late.
    it("refuses an account that has ever paid, and lets a trial that never converted join", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const code = await codeOf(s, referrer);
      const payer = await s.createUser("en");
      await s.putEntitlement(payer, { expiresAt: at(-1), productId: "monthly", eventAt: at(-30), trial: false });
      expect(await s.redeemReferral(payer, code, 7)).toBe("paid");
      expect(await s.bonusUntil(payer)).toBeNull();
      const lifer = await s.createUser("en");
      await s.putEntitlement(lifer, { lifetimeProductId: "lifetime", productId: "lifetime", eventAt: at(-30) });
      expect(await s.redeemReferral(lifer, code, 7)).toBe("paid");
      const trialist = await s.createUser("en");
      await s.putEntitlement(trialist, { expiresAt: at(-1), productId: "monthly", eventAt: at(-5), trial: true });
      expect(await s.redeemReferral(trialist, code, 7)).toBe("ok");
    });

    // Review 3 (a): a friend who paid BEFORE the code applied is not a referral at all — redeem
    // refuses one, and a payment delivered late voids the friend for good: its renewals never earn.
    it("voids a friend whose payment from before the code arrives first, so no renewal earns", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const friend = await s.createUser("en");
      await s.redeemReferral(friend, await codeOf(s, referrer), 7);
      expect(await s.grantReferralWeek(friend, at(-1), 7, `t-early-${RUN}-5`, "")).toBe(false);
      expect(await s.grantReferralWeek(friend, at(1), 7, `t-renewal-${RUN}-5`, "")).toBe(false);
      expect(await s.bonusUntil(referrer)).toBeNull();
      expect(await s.referralOf(referrer)).toMatchObject({ joined: 1, subscribed: 0, daysEarned: 0 });
    });

    it("takes a reward back when the payment from before the code arrives after it", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const friend = await s.createUser("en");
      await s.redeemReferral(friend, await codeOf(s, referrer), 7);
      expect(await s.grantReferralWeek(friend, at(1), 14, `t-renewal-${RUN}-6`, "")).toBe(true);
      expect(await s.bonusUntil(referrer)).toBe(at(14));
      expect(await s.grantReferralWeek(friend, at(-1), 7, `t-early-${RUN}-6`, "")).toBe(false);
      expect(await s.bonusUntil(referrer)).toBe(at(0));
      expect(await s.grantReferralWeek(friend, at(2), 7, `t-later-${RUN}-6`, "")).toBe(false);
      expect(await s.referralOf(referrer)).toMatchObject({ subscribed: 0, daysEarned: 0 });
    });

    it("does not carry a referral onto a merged-into account that has paid", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const anon = await s.createUser("en");
      const real = await s.createUser("en");
      await s.putEntitlement(real, { expiresAt: at(30), productId: "monthly", eventAt: at(-30), trial: false });
      await s.redeemReferral(anon, await codeOf(s, referrer), 7);
      await s.mergeUsers(anon, real);
      expect((await s.referralOf(real))!.applied).toBe(false);
      expect(await s.grantReferralWeek(real, at(1), 7, `txn-1-${RUN}-7`, "")).toBe(false);
    });

    it("is not writable through a profile patch", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const me = await s.createUser("en");
      await s.patchProfile(me, { referred_by: referrer, bonus_until: at(30), referral_code: "AAAAAA" } as never);
      expect(await s.bonusUntil(me)).toBeNull();
      expect((await s.referralOf(me))!.applied).toBe(false);
      expect((await s.referralOf(referrer))!.joined).toBe(0);
      expect(await codeOf(s, me)).not.toBe("AAAAAA");
    });

    it("grants the referrer's reward once per friend, past where their access would end", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const friend = await s.createUser("en");
      await s.redeemReferral(friend, await codeOf(s, referrer), 7);

      // Nothing live on the referrer: the reward counts from now.
      expect(await s.grantReferralWeek(friend, at(0), 14, `txn-1-${RUN}-9`, "")).toBe(true);
      expect(await s.bonusUntil(referrer)).toBe(at(14));
      // Once per friend, EVER: a renewal, a redelivery, a second paid period.
      expect(await s.grantReferralWeek(friend, at(1), 14, `txn-1-${RUN}-9`, "")).toBe(false);
      expect(await s.bonusUntil(referrer)).toBe(at(14));
      expect(await s.referralOf(referrer)).toMatchObject({ joined: 1, subscribed: 1, daysEarned: 14 });

      // A second friend stacks on the bonus still running.
      const second = await s.createUser("en");
      await s.redeemReferral(second, await codeOf(s, referrer), 7);
      expect(await s.grantReferralWeek(second, at(0), 7, `txn-1-${RUN}-9`, "")).toBe(true);
      expect(await s.bonusUntil(referrer)).toBe(at(21));
      expect(await s.referralOf(referrer)).toMatchObject({ joined: 2, subscribed: 2, daysEarned: 21 });
    });

    // Must-fix (#597 review): RevenueCat redelivers, and two deliveries for one first period can
    // be in flight at once. The primary key is the guard, so racing grants still pay exactly once.
    it("grants once when the same friend's grants race", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const friend = await s.createUser("en");
      await s.redeemReferral(friend, await codeOf(s, referrer), 7);
      const raced = await Promise.all([1, 2, 3, 4].map(() => s.grantReferralWeek(friend, at(0), 7, `txn-1-${RUN}-10`, "")));
      expect(raced.filter(Boolean)).toHaveLength(1);
      expect(await s.bonusUntil(referrer)).toBe(at(7));
      expect(await s.referralOf(referrer)).toMatchObject({ subscribed: 1, daysEarned: 7 });
    });

    // Postgres compares ids as uuids, which upper case satisfies; the advisory key and the grant
    // look-up are text, so a delivery lowers the id once — an upper-cased id is the same account.
    it("delivers a reward for an upper-cased account id", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const friend = await s.createUser("en");
      await s.redeemReferral(friend, await codeOf(s, referrer), 7);
      expect(await s.grantReferralWeek(friend.toUpperCase(), at(0), 7, `txn-uc-${RUN}`, "")).toBe(true);
      expect(await s.bonusUntil(referrer)).toBe(at(7));
      expect(await s.revokeReferralWeek(friend.toUpperCase(), `txn-uc-${RUN}`)).toBe(true);
      expect(await s.bonusUntil(referrer)).toBe(at(0));
    });

    // Must-fix (#597 review): a refund of the period that earned the reward takes the reward back —
    // its days off the referrer's week, never below now — and the grant stays, revoked, so that
    // friend can never earn it again. Only the refund that names the SAME transaction does it.
    it("revokes a refunded reward once, by its transaction, and never grants it again", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const friend = await s.createUser("en");
      await s.redeemReferral(friend, await codeOf(s, referrer), 7);
      await s.grantReferralWeek(friend, at(0), 14, `txn-first-${RUN}-11`, "");
      expect(await s.bonusUntil(referrer)).toBe(at(14));
      expect(await s.revokeReferralWeek(friend, `txn-renewal-${RUN}-11`)).toBe(false);
      expect(await s.revokeReferralWeek(friend, "")).toBe(false);
      expect(await s.bonusUntil(referrer)).toBe(at(14));
      expect(await s.revokeReferralWeek(friend, `txn-first-${RUN}-11`)).toBe(true);
      expect(await s.bonusUntil(referrer)).toBe(at(0));
      expect(await s.revokeReferralWeek(friend, `txn-first-${RUN}-11`)).toBe(false);
      expect(await s.grantReferralWeek(friend, at(1), 7, `txn-next-${RUN}-11`, "")).toBe(false);
      expect(await s.referralOf(referrer)).toMatchObject({ joined: 1, subscribed: 0, daysEarned: 0 });
    });

    it("takes back only the reward's own days from a week that has grown since", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const [a, b] = [await s.createUser("en"), await s.createUser("en")];
      await s.redeemReferral(a, await codeOf(s, referrer), 7);
      await s.redeemReferral(b, await codeOf(s, referrer), 7);
      await s.grantReferralWeek(a, at(0), 7, `a-1-${RUN}-12`, "");
      await s.grantReferralWeek(b, at(0), 14, `b-1-${RUN}-12`, "");
      expect(await s.bonusUntil(referrer)).toBe(at(21));
      await s.revokeReferralWeek(a, `a-1-${RUN}-12`);
      expect(await s.bonusUntil(referrer)).toBe(at(14));
      expect(await s.referralOf(referrer)).toMatchObject({ subscribed: 1, daysEarned: 14 });
    });

    // Must-fix (#597 review): deliveries arrive out of order, and the reward is the EARLIEST paid
    // period's — a yearly first payment delivered after a monthly renewal still pays two weeks.
    it("re-sizes the grant to an earlier paid period delivered late, moving the week by the difference", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const friend = await s.createUser("en");
      await s.redeemReferral(friend, await codeOf(s, referrer), 7);
      expect(await s.grantReferralWeek(friend, at(2), 7, `t-later-${RUN}-13`, "")).toBe(true);
      expect(await s.bonusUntil(referrer)).toBe(at(7));
      expect(await s.grantReferralWeek(friend, at(1), 14, `t-first-${RUN}-13`, "")).toBe(true);
      expect(await s.bonusUntil(referrer)).toBe(at(14));
      expect(await s.referralOf(referrer)).toMatchObject({ subscribed: 1, daysEarned: 14 });
      // A later one changes nothing, and the earliest's transaction is the one a refund must name.
      expect(await s.grantReferralWeek(friend, at(3), 7, `t-latest-${RUN}-13`, "")).toBe(false);
      expect(await s.revokeReferralWeek(friend, `t-later-${RUN}-13`)).toBe(false);
      expect(await s.revokeReferralWeek(friend, `t-first-${RUN}-13`)).toBe(true);
      expect(await s.bonusUntil(referrer)).toBe(at(0));
      // Revoked is final: an even earlier delivery re-sizes nothing.
      expect(await s.grantReferralWeek(friend, at(0), 14, `t-zero-${RUN}-13`, "")).toBe(false);
    });

    it("shrinks a yearly grant to the earlier monthly period delivered after it", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const friend = await s.createUser("en");
      await s.redeemReferral(friend, await codeOf(s, referrer), 7);
      await s.grantReferralWeek(friend, at(2), 14, `t-yearly-${RUN}-14`, "");
      expect(await s.bonusUntil(referrer)).toBe(at(14));
      expect(await s.grantReferralWeek(friend, at(1), 7, `t-monthly-${RUN}-14`, "")).toBe(true);
      expect(await s.bonusUntil(referrer)).toBe(at(7));
      expect(await s.referralOf(referrer)).toMatchObject({ subscribed: 1, daysEarned: 7 });
    });

    // A refund can be delivered before the payment it refunds. The refunded transaction is kept,
    // and its payment, arriving late, earns nothing.
    // Review 3 (b): a refund that arrives first voids the friend — a revoked row of 0 days takes
    // the key — so neither its payment nor any later renewal earns.
    it("voids the friend when a refund arrives before any payment", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const friend = await s.createUser("en");
      await s.redeemReferral(friend, await codeOf(s, referrer), 7);
      expect(await s.revokeReferralWeek(friend, `t-refunded-${RUN}-15`)).toBe(false);
      expect(await s.grantReferralWeek(friend, at(1), 7, `t-refunded-${RUN}-15`, "")).toBe(false);
      expect(await s.grantReferralWeek(friend, at(2), 7, `t-renewal-${RUN}-15`, "")).toBe(false);
      expect(await s.bonusUntil(referrer)).toBeNull();
      expect(await s.referralOf(referrer)).toMatchObject({ joined: 1, subscribed: 0 });
    });

    // Review 3 (SHOULD): a refund and the grant it refunds, racing. The friend's row is locked by
    // both, so whichever lands first, the end state pays nothing.
    it("pays nothing when a refund and its payment race", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      for (let i = 0; i < 8; i++) {
        const friend = await s.createUser("en");
        await s.redeemReferral(friend, await codeOf(s, referrer), 7);
        const t = `t-race-${i}-${RUN}-16`;
        await Promise.all([s.revokeReferralWeek(friend, t), s.grantReferralWeek(friend, at(1), 7, t, "")]);
      }
      expect(await s.referralOf(referrer)).toMatchObject({ subscribed: 0, daysEarned: 0 });
      expect(await s.bankedDays(referrer)).toBe(0);
      const until = await s.bonusUntil(referrer);
      expect(until === null || until === at(0)).toBe(true);
    });

    // Must-fix (#597 review): one store subscription earns a referral once, whichever account it
    // lands on — the original transaction id is the subscription's, the same on every account.
    it("grants once per store subscription, across accounts", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const [a, b] = [await s.createUser("en"), await s.createUser("en")];
      await s.redeemReferral(a, await codeOf(s, referrer), 7);
      await s.redeemReferral(b, await codeOf(s, referrer), 7);
      const sub = `orig-${crypto.randomUUID()}`;
      expect(await s.grantReferralWeek(a, at(0), 7, `t-a-${RUN}-17`, sub)).toBe(true);
      expect(await s.grantReferralWeek(b, at(1), 7, `t-b-${RUN}-17`, sub)).toBe(false);
      expect(await s.bonusUntil(referrer)).toBe(at(7));
      // An id the store did not send is not one subscription shared by everybody.
      const c = await s.createUser("en");
      await s.redeemReferral(c, await codeOf(s, referrer), 7);
      expect(await s.grantReferralWeek(c, at(0), 7, `t-c-${RUN}-17`, "")).toBe(true);
    });

    // Review 3 (c): a paying referrer's reward is BANKED in days, not a date — a date set past this
    // period's end would be overtaken by the next renewal and the weeks would die unseen.
    it("banks a paying referrer's reward in days, and it survives their renewal", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      await s.putEntitlement(referrer, { expiresAt: at(30), productId: "monthly", eventAt: at(-1), trial: false });
      const friend = await s.createUser("en");
      await s.redeemReferral(friend, await codeOf(s, referrer), 7);
      expect(await s.grantReferralWeek(friend, at(0), 14, `txn-1-${RUN}-18`, "")).toBe(true);
      expect(await s.bonusUntil(referrer)).toBeNull();
      expect(await s.bankedDays(referrer)).toBe(14);
      await s.putEntitlement(referrer, { expiresAt: at(60), productId: "monthly", eventAt: at(1), trial: false });
      expect(await s.bankedDays(referrer)).toBe(14);
      // Revoking takes it out of the bucket it went into.
      expect(await s.revokeReferralWeek(friend, `txn-1-${RUN}-18`)).toBe(true);
      expect(await s.bankedDays(referrer)).toBe(0);
      expect(await s.bonusUntil(referrer)).toBeNull();
    });

    it("spends banked days from the lapse, and keeps what is left when they come back", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      await s.putEntitlement(referrer, { expiresAt: at(30), productId: "monthly", eventAt: at(-40), trial: false });
      const friend = await s.createUser("en");
      await s.redeemReferral(friend, await codeOf(s, referrer), 7);
      await s.grantReferralWeek(friend, at(0), 14, `txn-2-${RUN}-19`, "");
      // The subscription ended three days ago and nothing renewed it: the banked days run from then.
      await s.putEntitlement(referrer, { expiresAt: at(-3), productId: "monthly", eventAt: at(-2), trial: false });
      expect(await s.bankedDays(referrer)).toBe(14);
      // They subscribe again: three days were used, eleven wait behind the new period.
      await s.putEntitlement(referrer, { expiresAt: at(30), productId: "monthly", eventAt: at(1), trial: false });
      expect(await s.bankedDays(referrer)).toBe(11);
    });

    /** Fourteen banked days whose subscription ended three days ago. */
    const lapsedWithBank = async (s: Store, id: string, anon = false) => {
      const who = anon ? (await s.upsertDeviceUser(device(), "en")).userId : await s.createUser("en");
      await s.putEntitlement(who, { expiresAt: at(30), productId: "monthly", eventAt: at(-40), trial: false });
      const friend = await s.createUser("en");
      await s.redeemReferral(friend, await codeOf(s, who), 7);
      await s.grantReferralWeek(friend, at(0), 14, `t-${id}-${RUN}`, "");
      await s.putEntitlement(who, { expiresAt: at(-3), productId: "monthly", eventAt: at(-2), trial: false });
      return who;
    };

    it("spends the days a lapse used whichever way the paid period arrives (calodex_app#4899, D10)", async () => {
      const s = await open();
      const paying = async () => {
        const id = (await s.upsertDeviceUser(device(), "en")).userId;
        await s.putEntitlement(id, { expiresAt: at(30), productId: "monthly", eventAt: at(-1), trial: false });
        return id;
      };
      const transferred = await lapsedWithBank(s, "move");
      expect(await s.moveEntitlement(await paying(), transferred, at(0))).toBe(true);
      expect(await s.bankedDays(transferred)).toBe(11);

      const survivor = await lapsedWithBank(s, "into");
      await s.mergeUsers(await paying(), survivor);
      expect(await s.bankedDays(survivor)).toBe(11);

      const payer = await paying();
      await s.mergeUsers(await lapsedWithBank(s, "from", true), payer);
      expect(await s.bankedDays(payer)).toBe(11);
    });

    it("keeps a free code's days for after the period already paid for (calodex_app#4899, E6)", async () => {
      const s = await open();
      const code = `FREE${RUN.toUpperCase()}`;
      await s.putPromoCode({ code, kind: "free", days: 14, discountCode: null, percent: null, checkoutUrl: null, expiresAt: null, maxRedemptions: null });
      const u = await s.createUser("en");
      await s.putEntitlement(u, { expiresAt: at(30), productId: "monthly", eventAt: at(-1), trial: false });
      expect(await s.redeemPromoCampaign(u, code, clock)).toBe("ok");
      expect([await s.bankedDays(u), await s.bonusUntil(u)]).toEqual([14, null]);

      // Not paying, with a bank running: three of its days are gone, and the code's come before the rest.
      const lapsed = await lapsedWithBank(s, "code");
      expect(await s.redeemPromoCampaign(lapsed, code, clock)).toBe("ok");
      expect([await s.bankedDays(lapsed), await s.bonusUntil(lapsed)]).toEqual([11, at(14)]);
    });

    // Review 4: a reward earned while the referrer is LAPSED with banked days running starts after
    // what is left of the bank, and folds the bank into the date in the same write.
    it("adds a reward earned in a lapse after the banked days still running, and folds them", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      await s.putEntitlement(referrer, { expiresAt: at(30), productId: "monthly", eventAt: at(-40), trial: false });
      const [a, b] = [await s.createUser("en"), await s.createUser("en")];
      await s.redeemReferral(a, await codeOf(s, referrer), 7);
      await s.redeemReferral(b, await codeOf(s, referrer), 7);
      await s.grantReferralWeek(a, at(0), 7, `t-a-${RUN}`, "");
      expect(await s.bankedDays(referrer)).toBe(7);
      // The subscription ended two days ago: five of the seven are left.
      await s.putEntitlement(referrer, { expiresAt: at(-2), productId: "monthly", eventAt: at(-1), trial: false });
      expect(await s.grantReferralWeek(b, at(0), 7, `t-b-${RUN}`, "")).toBe(true);
      expect(await s.bonusUntil(referrer)).toBe(at(12));
      expect(await s.bankedDays(referrer)).toBe(0);
      // The folded grant was relabelled with its days: revoking it takes them off the date.
      expect(await s.revokeReferralWeek(a, `t-a-${RUN}`)).toBe(true);
      expect(await s.bonusUntil(referrer)).toBe(at(5));
      expect(await s.bankedDays(referrer)).toBe(0);
    });

    // Review 4: a lapse uses WHOLE days — two and a half days away spend two of the bank.
    it("spends only whole days of the bank across a partial lapse", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      await s.putEntitlement(referrer, { expiresAt: at(30), productId: "monthly", eventAt: at(-40), trial: false });
      const friend = await s.createUser("en");
      await s.redeemReferral(friend, await codeOf(s, referrer), 7);
      await s.grantReferralWeek(friend, at(0), 14, `t-partial-${RUN}`, "");
      await s.putEntitlement(referrer, { expiresAt: at(-2.5), productId: "monthly", eventAt: at(-2), trial: false });
      await s.putEntitlement(referrer, { expiresAt: at(30), productId: "monthly", eventAt: at(1), trial: false });
      expect(await s.bankedDays(referrer)).toBe(12);
    });

    // A trial landing over a dated week moves what is still unused when the write lands into
    // the bank. A reward earned after the lapse then folds that bank exactly as it always did.
    it("banks a dated week when a trial lands over it, then folds the bank in a lapse", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const [a, b, c] = [await s.createUser("en"), await s.createUser("en"), await s.createUser("en")];
      for (const f of [a, b, c]) await s.redeemReferral(f, await codeOf(s, referrer), 7);
      await s.grantReferralWeek(a, at(0), 14, `t-fa-${RUN}`, "");
      expect(await s.bonusUntil(referrer)).toBe(at(14));
      await s.putEntitlement(referrer, { expiresAt: at(7), productId: "monthly", eventAt: at(-5), trial: true });
      expect(await s.bonusUntil(referrer)).toBeNull();
      expect(await s.bankedDays(referrer)).toBe(14);
      await s.grantReferralWeek(b, at(0), 7, `t-fb-${RUN}`, "");
      expect(await s.bankedDays(referrer)).toBe(21);
      await s.putEntitlement(referrer, { expiresAt: at(-2), productId: "monthly", eventAt: at(-1), trial: true });
      await s.grantReferralWeek(c, at(0), 7, `t-fc-${RUN}`, "");
      expect(await s.bonusUntil(referrer)).toBe(at(26));
      expect(await s.bankedDays(referrer)).toBe(0);
    });

    it("spends only the lapse out of a dated week a late purchase moved to the bank", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const [a, b] = [await s.createUser("en"), await s.createUser("en")];
      for (const f of [a, b]) await s.redeemReferral(f, await codeOf(s, referrer), 7);
      await s.grantReferralWeek(a, at(0), 14, `t-la-${RUN}`, "");
      await s.putEntitlement(referrer, { expiresAt: at(30), productId: "monthly", eventAt: at(-40), trial: false });
      expect(await s.bankedDays(referrer)).toBe(14);
      await s.grantReferralWeek(b, at(0), 7, `t-lb-${RUN}`, "");
      await s.putEntitlement(referrer, { expiresAt: at(-3), productId: "monthly", eventAt: at(-2), trial: false });
      await s.putEntitlement(referrer, { expiresAt: at(30), productId: "monthly", eventAt: at(1), trial: false });
      expect(await s.bankedDays(referrer)).toBe(18);
    });

    it("takes a reward into the dated week for a referrer who is not paying", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      await s.putEntitlement(referrer, { expiresAt: at(-1), productId: "monthly", eventAt: at(-30), trial: false });
      const friend = await s.createUser("en");
      await s.redeemReferral(friend, await codeOf(s, referrer), 7);
      await s.grantReferralWeek(friend, at(0), 7, `txn-3-${RUN}-20`, "");
      expect(await s.bonusUntil(referrer)).toBe(at(7));
      expect(await s.bankedDays(referrer)).toBe(0);
    });

    it("grants nothing for an account nobody referred", async () => {
      const s = await open();
      const loner = await s.createUser("en");
      expect(await s.grantReferralWeek(loner, at(0), 7, `txn-1-${RUN}-21`, "")).toBe(false);
      expect(await s.grantReferralWeek(crypto.randomUUID(), at(0), 7, `txn-1-${RUN}-21`, "")).toBe(false);
    });

    it("counts a share by its label and nothing else", async () => {
      const s = await open();
      const me = await s.createUser("en");
      await s.recordReferralShare(me, "messages");
      await s.recordReferralShare(me, "copy");
      expect((await s.referralOf(me))!.shares).toBe(2);
    });

    // Anonymous → real: a friend who redeemed during onboarding and signed in to an account that
    // already existed keeps the week, and the account it merged into is now the referred one.
    it("carries the referral and the week across a merge", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const anon = await s.createUser("en");
      const real = await s.createUser("en");
      await s.redeemReferral(anon, await codeOf(s, referrer), 7);
      await s.mergeUsers(anon, real);
      expect(await s.bonusUntil(real)).toBe(at(7));
      expect((await s.referralOf(real))!.applied).toBe(true);
      expect((await s.referralOf(referrer))!.joined).toBe(1);
      // And it is still once: the merged account cannot apply a second code.
      expect(await s.redeemReferral(real, await codeOf(s, await s.createUser("en")), 7)).toBe("already");
      expect(await s.grantReferralWeek(real, at(0), 7, `txn-1-${RUN}-23`, "")).toBe(true);
    });

    it("keeps the surviving account's own referral and the later week when both have one", async () => {
      const s = await open();
      const first = await s.createUser("en");
      const second = await s.createUser("en");
      const anon = await s.createUser("en");
      const real = await s.createUser("en");
      await s.redeemReferral(real, await codeOf(s, first), 7);
      await s.redeemReferral(anon, await codeOf(s, second), 7);
      await s.grantReferralWeek(anon, at(0), 7, `txn-1-${RUN}-24`, "");
      await s.mergeUsers(anon, real);
      expect((await s.referralOf(first))!.joined).toBe(1);
      expect((await s.referralOf(second))!).toMatchObject({ joined: 0, subscribed: 1 });
      expect(await s.bonusUntil(real)).toBe(at(7));
      // The grant moves with the person, not the account: that friend was paid for once, through
      // the anonymous account, and the survivor's own referrer is not paid for them a second time.
      expect(await s.grantReferralWeek(real, at(0), 7, `txn-1-${RUN}-24`, "")).toBe(false);
    });

    it("moves what the anonymous account earned as a referrer onto the real one", async () => {
      const s = await open();
      const anon = await s.createUser("en");
      const real = await s.createUser("en");
      const friend = await s.createUser("en");
      await s.redeemReferral(friend, await codeOf(s, anon), 7);
      await s.recordReferralShare(anon, "copy");
      await s.mergeUsers(anon, real);
      expect(await s.referralOf(real)).toMatchObject({ joined: 1, shares: 1 });
      expect(await s.grantReferralWeek(friend, at(0), 7, `txn-1-${RUN}-25`, "")).toBe(true);
      expect(await s.bonusUntil(real)).toBe(at(7));
    });

    it("never leaves an account referred by itself after a merge", async () => {
      const s = await open();
      const real = await s.createUser("en");
      const anon = await s.createUser("en");
      await s.redeemReferral(anon, await codeOf(s, real), 7);
      await s.mergeUsers(anon, real);
      expect((await s.referralOf(real))!).toMatchObject({ applied: false, joined: 0 });
    });

    it("goes with an account that is deleted", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const friend = await s.createUser("en");
      await s.redeemReferral(friend, await codeOf(s, referrer), 7);
      await s.grantReferralWeek(friend, at(0), 7, `txn-1-${RUN}-27`, "");
      await s.deleteUser(friend);
      expect(await s.referralOf(referrer)).toMatchObject({ joined: 0, subscribed: 0 });
    });

    // The admin's Referrals view: counts by day, by channel and by refusal — global by definition,
    // so on a shared Postgres every assertion is a DIFFERENCE across the actions it makes.
    it("counts shares, opens, joins, payments and refusals for the admin, naming nobody", async () => {
      const s = await open();
      const before = await s.referralStats({ from: null, to: null }, "Europe/Berlin");
      const referrer = await s.createUser("en");
      const [a, b, c] = [await s.createUser("en"), await s.createUser("en"), await s.createUser("en")];
      const code = await codeOf(s, referrer);
      await s.recordReferralShare(referrer, "messages");
      await s.recordReferralShare(referrer, "messages");
      await s.recordReferralShare(a, "copy");
      expect(await s.recordReferralOpen(code)).toBe(true);
      expect(await s.recordReferralOpen(code)).toBe(true);
      expect(await s.recordReferralOpen("ZZZZZZ")).toBe(false);
      await s.redeemReferral(b, code, 7);
      await s.redeemReferral(c, code, 7);
      await s.grantReferralWeek(b, at(0), 7, `t-stats-b-${RUN}`, "");
      await s.grantReferralWeek(c, at(0), 14, `t-stats-c-${RUN}`, "");
      // A void grant — a refund that came first — paid nobody and counts nowhere.
      const d = await s.createUser("en");
      await s.redeemReferral(d, code, 7);
      await s.revokeReferralWeek(d, `t-stats-d-${RUN}`);
      await s.recordReferralRefusal("unknown");
      await s.recordReferralRefusal("paid");
      await s.recordReferralRefusal("own");
      await s.recordReferralRefusal("already");
      await s.recordReferralRefusal("unknown");
      const after = await s.referralStats({ from: null, to: null }, "Europe/Berlin");

      const day = (st: typeof after) => st.days.find((d) => d.day === "2026-10-10") ?? { shared: 0, opened: 0, joined: 0, paid: 0 };
      const via = (st: typeof after, v: string) => st.via.find((x) => x.via === v)?.shares ?? 0;
      expect({
        shared: day(after).shared - day(before).shared, opened: day(after).opened - day(before).opened,
        joined: day(after).joined - day(before).joined, paid: day(after).paid - day(before).paid,
      }).toEqual({ shared: 3, opened: 2, joined: 3, paid: 2 });
      expect(via(after, "messages") - via(before, "messages")).toBe(2);
      expect(via(after, "copy") - via(before, "copy")).toBe(1);
      expect({
        unknown: after.refusals.unknown - before.refusals.unknown,
        own: after.refusals.own - before.refusals.own,
        already: after.refusals.already - before.refusals.already,
        paid: after.refusals.paid - before.refusals.paid,
      }).toEqual({ unknown: 2, own: 1, already: 1, paid: 1 });
      expect(after.sharers - before.sharers).toBe(2);
      expect(after.sharersJoined - before.sharersJoined).toBe(1);
      expect(after.paidMonthly - before.paidMonthly).toBe(1);
      expect(after.paidYearly - before.paidYearly).toBe(1);
      expect(after.daysGranted - before.daysGranted).toBe(21);
    });

    it("shows the referral week on the admin's row", async () => {
      const s = await open();
      const referrer = await s.createUser("en");
      const friend = await s.createUser("en");
      await s.redeemReferral(friend, await codeOf(s, referrer), 7);
      const page = await s.adminListUsers({ q: friend, limit: 1, today: "2026-10-10" });
      expect(page.rows[0]?.bonusUntil).toBe(at(7));
      expect(page.rows[0]?.entitlement).toBeNull();
    });
  });
}


// The range control on every time-based admin panel (ieat-app#2776): `from`/`to` are INSTANTS,
// both bounds inclusive — a row made exactly ON a bound counts — and a From after To is a legal
// ask that reads empty, never an error. The clock is injected so a row can land exactly on a
// bound, and every assertion names either the test's own rows or a delta, because these reads are
// instance-wide by definition.
function adminRanges(name: string, make: (opts: StoreOptions) => Promise<Store>) {
  describe(`admin ranges — ${name}`, () => {
    let clock = Date.parse("2026-08-10T00:00:00Z");
    const H = 3_600_000;
    const T0 = Date.parse("2026-08-10T00:00:00Z");

    let store: Store | null = null;
    const open = async () => (store ??= await make({ now: () => clock }));
    afterAll(async () => { await store?.close(); });

    // Postgres persists between runs, and the funnels below read the WHOLE onboarding_events
    // table on every call — thirteen calls in the staff test alone. The rows earlier runs left
    // there are what that costs, so they go before the first range is asked for. A `from` window
    // cannot scope them out instead: `received_at` is written off `clock`, whose fake instants
    // (T0…) earlier runs already share (calodex#1289).
    if (name === "postgres") beforeAll(async () => {
      const raw = await rawSql();
      await raw`delete from onboarding_events`;
      await raw.end();
    });

    it("lists only accounts created inside the range, both bounds inclusive", async () => {
      const s = await open();
      clock = T0;         const out1 = await s.createUser("en");
      clock = T0 + H;     const lo = await s.createUser("en");
      clock = T0 + 2 * H; const mid = await s.createUser("en");
      clock = T0 + 3 * H; const hi = await s.createUser("en");
      clock = T0 + 4 * H; const out2 = await s.createUser("en");
      // One account at a time, through the id-prefix search: the shared postgres test
      // database holds hundreds of accounts newer than these, and the newest-first page
      // (bounded at ADMIN_USER_PAGE_MAX) would page these out before the range mattered.
      const has = async (id: string, from: Date | null, to: Date | null) =>
        (await s.adminListUsers({ q: id, limit: 10, today: "2026-08-10", from, to })).rows.length === 1;

      const f = new Date(T0 + H), t = new Date(T0 + 3 * H);
      expect(await has(lo, f, t)).toBe(true);
      expect(await has(mid, f, t)).toBe(true);
      expect(await has(hi, f, t)).toBe(true);
      expect(await has(out1, f, t)).toBe(false);
      expect(await has(out2, f, t)).toBe(false);

      expect(await has(out2, new Date(T0 + 2 * H), null)).toBe(true);
      expect(await has(lo, new Date(T0 + 2 * H), null)).toBe(false);
      expect(await has(lo, null, new Date(T0 + H))).toBe(true);
      expect(await has(mid, null, new Date(T0 + H))).toBe(false);

      expect(await has(mid, t, f)).toBe(false);
      expect((await s.adminListUsers({ limit: 10, today: "2026-08-10", from: t, to: f })).rows).toEqual([]);
    });

    it("counts only the onboarding events received inside the range", async () => {
      const s = await open();
      const u = await s.createUser("en");
      const sid = `rng-funnel-${RUN}`;
      const ev = (n: number) => [{
        id: `${sid}-${n}`, sessionId: `${sid}-${n}`, place: "goal",
        action: "view", contentVersion: 1, at: new Date(clock).toISOString(),
      }];
      const range = { from: new Date(T0 + H), to: new Date(T0 + 3 * H) };
      const base = await s.onboardingFunnel(range);
      const baseGoal = base.rows.find((r) => r.place === "goal");
      clock = T0;         await s.recordOnboardingEvents(u, ev(1) as never);
      clock = T0 + H;     await s.recordOnboardingEvents(u, ev(2) as never);
      clock = T0 + 2 * H; await s.recordOnboardingEvents(u, ev(3) as never);
      clock = T0 + 3 * H; await s.recordOnboardingEvents(u, ev(4) as never);
      clock = T0 + 4 * H; await s.recordOnboardingEvents(u, ev(5) as never);
      // A run that finishes INSIDE the window lifts `completed` — and nobody else's (#2779: each
      // number the aggregate carries is its own bounded read, not a column off the sessions one).
      clock = T0 + 2 * H;
      await s.recordOnboardingEvents(u, [{
        id: `${sid}-done`, sessionId: `${sid}-3`, place: "summary",
        action: "complete", contentVersion: 1, at: new Date(clock).toISOString(),
      }] as never);
      const f = await s.onboardingFunnel(range);
      expect(f.sessions - base.sessions).toBe(3);
      expect(f.completed - base.completed).toBe(1);
      const goal = f.rows.find((r) => r.place === "goal")!;
      // Three runs reached `goal` and showed it once each — the step's people and its views are
      // bounded by the same window the sessions counter is.
      expect(goal.people - (baseGoal?.people ?? 0)).toBe(3);
      expect(goal.views - (baseGoal?.views ?? 0)).toBe(3);
      expect((await s.onboardingFunnel({ from: range.to, to: range.from })).sessions).toBe(0);
    });

    it("counts a step as REACHED by whoever saw it or a later one, and pays only the paywall's viewers (ieat-app#3339)", async () => {
      const s = await open();
      const v = `reach-${RUN}`;
      // Long ago, so the runs this leaves behind sort behind every "newest first" list a later run reads.
      const at = "2020-01-01T00:00:00.000Z";
      const ctx = { surface: "app", app_version: v, lang: "en", country: "DE" };
      const run = async (sid: string, places: string[]) => {
        const u = await s.createUser("en");
        await s.recordOnboardingEvents(u, places.map((place) => ({
          id: crypto.randomUUID(), sessionId: `${sid}-${RUN}`, place, action: "view", contentVersion: 1, at,
        })) as never, ctx as never);
        return u;
      };
      // A saw welcome→goal→paywall and paid. B's welcome and goal were never recorded (an older build,
      // a lost outbox): it only shows `target` — it must not be a step MORE people reached than the first.
      // C paid on the web: never shown the paywall.
      const a = await run("a", ["welcome", "goal", "paywall"]);
      await run("b", ["target"]);
      const c = await run("c", ["welcome", "goal"]);
      // Two accounts that reuse one session string are two runs (Postgres groups by the pair).
      const x1 = await run("shared", ["welcome"]);
      const x2 = await s.createUser("en");
      await s.recordOnboardingEvents(x2, [{ id: crypto.randomUUID(), sessionId: `shared-${RUN}`, place: "goal", action: "view", contentVersion: 1, at }] as never, ctx as never);
      void x1;
      const later = new Date(Date.parse(at) + 60_000).toISOString();
      await s.putEntitlement(a, { expiresAt: "2099-01-01T00:00:00.000Z", productId: "monthly", eventAt: later });
      await s.putEntitlement(c, { expiresAt: "2099-01-01T00:00:00.000Z", productId: "monthly", eventAt: later });

      const f = await s.onboardingFunnel({ from: null, to: null }, [], false, { app_version: v });
      const reached = (place: string) => f.reached[place] ?? 0;
      expect(f.sessions).toBe(4);                   // the shared string is one session id, two runs
      expect(reached("welcome")).toBe(5);           // A, B (saw `target`, past it), C, and both shared-string runs
      expect(reached("goal")).toBe(4);              // x2's own view; x1 never got that far
      expect(reached("target")).toBe(2);            // A's paywall is past it, B's own view
      expect(reached("paywall")).toBe(1);
      // Never more than the step before it, whatever was recorded.
      const order = ONBOARDING_PLACES.map((place) => reached(place));
      expect(order).toEqual([...order].sort((x, y) => y - x));
      // The strict view count is untouched: the experiments and the tile read it.
      expect(f.rows.find((r) => r.place === "welcome")?.people).toBe(3);
      // Both A and C paid; only A saw the paywall, so only A is the paywall's payment.
      expect(f.paid.converted).toBe(2);
      expect(f.paid.viaPaywall).toBe(1);
      expect(f.paid.viaPaywall).toBeLessThanOrEqual(f.rows.find((r) => r.place === "paywall")!.people);
      // The tile's footnote: when a paywall view was first recorded at all.
      expect(typeof f.paywallSince).toBe("string");
    });

    it("narrows the funnel by each context dimension, and lists every value the range holds (ieat-app#3196)", async () => {
      const s = await open();
      const all = { from: null, to: null };
      const v = `9.${RUN}`;
      const x = `dim-x-${RUN}`;
      const app = await s.createUser("en");
      const web = await s.createUser("en");
      await s.putAcquisition(app, { source: `asa-${RUN}`, campaign: null, adGroup: null, keyword: null, via: "adservices" });
      const at = new Date().toISOString();
      const ev = (sid: string, action: string) => [{ id: crypto.randomUUID(), sessionId: sid, place: "goal", action, contentVersion: 1, at }];
      const appCtx = { surface: "app", app_version: v, build: "b1", lang: "de", country: "AT", experiment_id: x, arm: "77" };
      await s.recordOnboardingEvents(app, ev(`dim-app-${RUN}`, "view") as never, appCtx as never);
      await s.recordOnboardingEvents(app, ev(`dim-app-${RUN}`, "complete") as never, appCtx as never);
      await s.recordOnboardingEvents(web, ev(`dim-web-${RUN}`, "view") as never, { surface: "web", app_version: v, lang: "en", country: "DE" } as never);
      await s.putEntitlement(app, { expiresAt: "2099-01-01T00:00:00.000Z", productId: "monthly", eventAt: new Date(Date.parse(at) + 60_000).toISOString() });
      const f = (filters: Record<string, string>) => s.onboardingFunnel(all, [], false, { app_version: v, ...filters });

      expect(await f({})).toMatchObject({ sessions: 2, completed: 1, paid: { converted: 1 } });
      expect(await f({ surface: "app" })).toMatchObject({ sessions: 1, completed: 1, paid: { converted: 1 } });
      expect(await f({ surface: "web" })).toMatchObject({ sessions: 1, completed: 0, paid: { converted: 0 } });
      expect((await f({ lang: "de" })).sessions).toBe(1);
      expect((await f({ country: "DE" })).sessions).toBe(1);
      expect((await f({ acq_source: `asa-${RUN}` })).sessions).toBe(1);
      expect((await f({ experiment_id: x, arm: "77" })).rows.find((r) => r.place === "goal")?.people).toBe(1);
      expect((await f({ experiment_id: x, arm: "78" })).sessions).toBe(0);
      expect((await f({ surface: "web", lang: "de" })).sessions).toBe(0);

      const d = (await f({ surface: "web" })).dimensions;
      expect(d.app_version).toContain(v);
      expect((await f({ surface: "web" })).builds[v]).toEqual(["b1"]);   // like the values, not narrowed
      expect(d.surface).toEqual(expect.arrayContaining(["app", "web"]));
      expect(d.lang).toEqual(expect.arrayContaining(["de", "en"]));
      expect(d.country).toEqual(expect.arrayContaining(["AT", "DE"]));
      expect(d.acq_source).toContain(`asa-${RUN}`);
      expect(d.arm).toContainEqual({ experiment_id: x, arm: "77" });
      expect([...d.app_version].sort()).toEqual(d.app_version);
    });

    it("counts a row with no surface as an app run, as the experiment's by_surface does (ieat-app#3196)", async () => {
      const s = await open();
      const u = await s.createUser("en");
      const f = async (surface: string) => (await s.onboardingFunnel({ from: null, to: null }, [], false, { surface })).sessions;
      const [app, web] = [await f("app"), await f("web")];
      await s.recordOnboardingEvents(u, [{ id: crypto.randomUUID(), sessionId: `nosurf-${RUN}`, place: "goal", action: "view", contentVersion: 1, at: new Date().toISOString() }]);
      expect([await f("app") - app, await f("web") - web]).toEqual([1, 0]);
    });

    it("counts a referred account Apple called organic under acq_source=referral (ieat-app#3196)", async () => {
      const s = await open();
      const v = `8.${RUN}`;
      const friend = await s.createUser("en");
      const plain = await s.createUser("en");
      expect(await s.redeemReferral(friend, (await s.referralOf(await s.createUser("en")))!.code, 7)).toBe("ok");
      const organic = { source: "organic", campaign: null, adGroup: null, keyword: null, via: "adservices" } as const;
      await s.putAcquisition(friend, organic);
      await s.putAcquisition(plain, organic);
      const at = new Date().toISOString();
      for (const u of [friend, plain]) {
        await s.recordOnboardingEvents(u, [{ id: crypto.randomUUID(), sessionId: `acq-${u}`, place: "goal", action: "view", contentVersion: 1, at }] as never,
          { surface: "app", app_version: v } as never);
      }
      const f = (acq_source: string) => s.onboardingFunnel({ from: null, to: null }, [], false, { app_version: v, acq_source });
      expect((await f("referral")).sessions).toBe(1);
      expect((await f("organic")).sessions).toBe(1);
      expect((await f("referral")).dimensions.acq_source).toEqual(expect.arrayContaining(["organic", "referral"]));
    });

    it("staffLangs returns the staff accounts' profile languages, flag changes included", async () => {
      const s = await open();
      const en = await s.createUser("en");
      const ru = await s.createUser("ru");
      await s.createUser("de");
      await s.setStaff(en, true);
      await s.setStaff(ru, true);
      expect((await s.staffLangs()).sort()).toEqual(["en", "ru"]);
      await s.setStaff(ru, false);
      expect(await s.staffLangs()).toEqual(["en"]);
    });

    it("leaves a staff account's onboarding events out of the funnel (#2783)", async () => {
      const s = await open();
      const staff = await s.createUser("en");
      const user = await s.createUser("en");
      await s.setStaff(staff, true);
      const sid = `staff-funnel-${RUN}`;
      const all = { from: null, to: null };
      const goal = async () => (await s.onboardingFunnel(all)).rows.find((r) => r.place === "goal");
      const base = { sessions: (await s.onboardingFunnel(all)).sessions, people: (await goal())?.people ?? 0, views: (await goal())?.views ?? 0 };
      const ev = (who: string, n: number) => s.recordOnboardingEvents(who, [{
        id: `${sid}-${who}-${n}`, sessionId: `${sid}-${who}`, place: "goal",
        action: "view", contentVersion: 1, at: new Date().toISOString(),
      }] as never);
      const done = (who: string) => s.recordOnboardingEvents(who, [{
        id: `${sid}-${who}-done`, sessionId: `${sid}-${who}`, place: "summary",
        action: "complete", contentVersion: 1, at: new Date().toISOString(),
      }] as never);
      const baseDone = (await s.onboardingFunnel(all)).completed;
      await ev(staff, 1);
      await done(staff);
      const f = await s.onboardingFunnel(all);
      expect(f.sessions).toBe(base.sessions);
      expect(f.completed).toBe(baseDone);
      expect((await goal())?.people ?? 0).toBe(base.people);
      expect((await goal())?.views ?? 0).toBe(base.views);
      await ev(user, 1);
      await done(user);
      expect((await s.onboardingFunnel(all)).sessions).toBe(base.sessions + 1);
      expect((await goal())?.people).toBe(base.people + 1);
      expect((await s.onboardingFunnel(all)).completed).toBe(baseDone + 1);
      // An id staff by config alone (`campaignStaffIds`), never flagged, is left out too.
      expect((await s.onboardingFunnel(all, [user])).sessions).toBe(base.sessions);
      // The flag is read at query time: un-flagging brings the account's earlier run back.
      await s.setStaff(staff, false);
      expect((await s.onboardingFunnel(all)).sessions).toBe(base.sessions + 2);
      expect((await s.onboardingFunnel(all)).completed).toBe(baseDone + 2);
    });

    it("rows the push stats by send time, the day dated in the instance zone", async () => {
      const s = await open();
      const u = await s.createUser("en");
      const key = `rng-push-${RUN}`;
      const send = async (tag: string) => s.createSend(u, {
        id: crypto.randomUUID(), kind: "campaign", ref: null, templateKey: `${key}-${tag}`,
        lang: "en", variant: null, token: `ExponentPushToken[${key}-${tag}]`, state: "accepted",
      });
      clock = T0;         await send("out1");
      clock = T0 + H;     await send("lo");
      clock = T0 + 3 * H; await send("hi");
      clock = T0 + 4 * H; await send("out2");
      const inside = (await s.pushOpenStats({ from: new Date(T0 + H), to: new Date(T0 + 3 * H) }, "UTC"))
        .filter((r) => r.templateKey.startsWith(key));
      expect(inside.reduce((n, r) => n + r.sent, 0)).toBe(2);

      // The day on the row is the send's day IN THE INSTANCE ZONE — the same instant is the
      // 10th in UTC and the 11th in Auckland.
      clock = Date.parse("2026-08-10T23:30:00Z");
      await send("zone");
      const utc = (await s.pushOpenStats({ from: null, to: null }, "UTC"))
        .find((r) => r.templateKey === `${key}-zone`)!;
      const nz = (await s.pushOpenStats({ from: null, to: null }, "Pacific/Auckland"))
        .find((r) => r.templateKey === `${key}-zone`)!;
      expect(utc.day).toBe("2026-08-10");
      expect(nz.day).toBe("2026-08-11");

      expect((await s.pushOpenStats({ from: new Date(T0 + 3 * H), to: new Date(T0 + H) }, "UTC"))
        .filter((r) => r.templateKey.startsWith(key))).toEqual([]);
    });

    it("reports a campaign's sends inside the range only", async () => {
      const s = await open();
      const u = await s.createUser("en");
      const ref = `rng-camp-${RUN}`;
      const send = async (state: "accepted" | "dead" | "would_have_sent" = "accepted", variant = "default") => {
        const id = crypto.randomUUID();
        await s.createSend(u, {
          id, kind: "campaign", ref, templateKey: `rng-camp-t-${RUN}`,
          lang: "en", variant, token: `ExponentPushToken[${ref}-${id.slice(0, 8)}]`, state,
        });
        return id;
      };
      clock = T0;         await send();
      clock = T0 + H;     const openedId = await send();
      clock = T0 + 2 * H; await send("dead");
      clock = T0 + 2 * H; await send("would_have_sent");
      clock = T0 + 2 * H; await send("accepted", "test");
      clock = T0 + 4 * H; await send();
      const range = { from: new Date(T0 + H), to: new Date(T0 + 3 * H) };
      const report = await s.campaignReport(ref, range);
      // Every counter is its own filtered read (#2779): sent counts the non-dry, non-test rows,
      // and accepted/dead/opened/test/held are separately bounded — one `sent` assertion would
      // pass with four of the five broken.
      expect(report).toMatchObject({ sent: 2, accepted: 1, dead: 1, opened: 0, test: 1, held: 1 });
      await s.recordPushOpen(u, openedId, "tap");
      expect((await s.campaignReport(ref, range)).opened).toBe(1);
      expect((await s.campaignReport(ref, { from: null, to: new Date(T0 + H) })).sent).toBe(2);
      expect((await s.campaignReport(ref, { from: new Date(T0 + H), to: new Date(T0) })).sent).toBe(0);
    });

    it("buckets the referral counts inside the range only", async () => {
      const s = await open();
      const me = await s.createUser("en");
      const via = `rng-ref-${RUN}`;
      const range = { from: new Date(T0 + H), to: new Date(T0 + 3 * H) };
      // These tables are global, so everything but `via` asserts a DELTA against the same ask
      // taken before the writes — the shared database may hold other runs' rows in the window.
      const base = await s.referralStats(range, "UTC");
      const day10 = (v: typeof base) => v.days.find((d) => d.day === "2026-08-10");
      clock = T0;         await s.recordReferralShare(me, via);
      clock = T0 + H;     await s.recordReferralShare(me, via);
      clock = T0 + 2 * H; await s.recordReferralShare(me, via);
      clock = T0 + 4 * H; await s.recordReferralShare(me, via);
      clock = T0 + 2 * H; await s.recordReferralRefusal("own");
      clock = T0 + 4 * H; await s.recordReferralRefusal("already");
      const view = await s.referralStats(range, "UTC");
      expect(view.via.find((v) => v.via === via)?.shares).toBe(2);
      // Every counter the view carries is bounded by the same window, not just `via` (#2779):
      // the day rows, the refusal reasons and the sharer count each read the range on their own.
      expect((day10(view)?.shared ?? 0) - (day10(base)?.shared ?? 0)).toBe(2);
      expect(view.refusals.own - base.refusals.own).toBe(1);
      expect(view.refusals.already - base.refusals.already).toBe(0);
      expect(view.sharers - base.sharers).toBe(1);
      const unbounded = await s.referralStats({ from: null, to: null }, "UTC");
      expect(unbounded.via.find((v) => v.via === via)?.shares).toBe(4);
      expect((await s.referralStats({ from: new Date(T0 + 3 * H), to: new Date(T0 + H) }, "UTC"))
        .via.find((v) => v.via === via)).toBeUndefined();
    });

    it("narrows an experiment's funnel to assignments AND events inside the range", async () => {
      const s = await open();
      const e = {
        id: `rng-exp-${RUN}`, lang: "en" as const, status: "draft" as const, rules: {},
        variants: [{ weight: 1, content: { version: 41 } as never }],
        created_by: crypto.randomUUID(), created_at: new Date(clock).toISOString(),
        started_at: null, stopped_at: null, revision: 1,
      };
      await s.putOnboardingExperiment(e as never);
      const u1 = await s.createUser("en");
      const u2 = await s.createUser("en");
      clock = T0;     await s.putOnboardingAssignment(u1, e.id, 41);
      clock = T0 + H; await s.putOnboardingAssignment(u2, e.id, 41);
      const ev = (userId: string, at: string, sessionId: string) => [{
        id: crypto.randomUUID(), sessionId, place: "goal", action: "view",
        contentVersion: 41, at,
      }];
      // u1's events land inside the range but its ASSIGNMENT does not — outside.
      await s.recordOnboardingEvents(u1, ev(u1, new Date(T0 + 2 * H).toISOString(), "s-u1") as never);
      // u2 was assigned inside; of its two runs only the one inside the range counts.
      await s.recordOnboardingEvents(u2, ev(u2, new Date(T0 + 2 * H).toISOString(), "s-u2-in") as never);
      await s.recordOnboardingEvents(u2, ev(u2, new Date(T0 + 4 * H).toISOString(), "s-u2-out") as never);
      const rows = await s.onboardingExperimentFunnel(e.id, { from: new Date(T0 + H), to: new Date(T0 + 3 * H) });
      expect(rows.find((r) => r.variant_id === 41)).toMatchObject({ assigned: 1, sessions: 1 });
      expect(await s.onboardingExperimentFunnel(e.id, { from: new Date(T0 + 3 * H), to: new Date(T0 + H) })).toEqual([]);
    });

    it("narrows a stopped experiment's funnel to events before the stop AND inside the range", async () => {
      const s = await open();
      const e = {
        id: `rng-stop-${RUN}`, lang: "en" as const, status: "draft" as const, rules: {},
        variants: [{ weight: 1, content: { version: 42 } as never }],
        created_by: crypto.randomUUID(), created_at: new Date(T0).toISOString(),
        started_at: null, stopped_at: null, revision: 1,
      };
      clock = T0;
      await s.putOnboardingExperiment(e as never);
      expect(await s.startOnboardingExperiment(e.id)).toBe(true);
      const u = await s.createUser("en");
      clock = T0 + H;
      await s.putOnboardingAssignment(u, e.id, 42);
      const ev = (at: string, sessionId: string) => [{
        id: crypto.randomUUID(), sessionId, place: "goal", action: "view", contentVersion: 42, at,
      }];
      // One run inside the range and before the stop; one inside the range but AFTER it — the
      // range narrows inside the experiment's own window, it never widens it (#2779).
      await s.recordOnboardingEvents(u, ev(new Date(T0 + 1.5 * H).toISOString(), "s-in") as never);
      clock = T0 + 2 * H;
      expect(await s.stopOnboardingExperiment(e.id)).toBe(true);
      await s.recordOnboardingEvents(u, ev(new Date(T0 + 2.5 * H).toISOString(), "s-after-stop") as never);
      const rows = await s.onboardingExperimentFunnel(e.id, { from: new Date(T0), to: new Date(T0 + 3 * H) });
      expect(rows.find((r) => r.variant_id === 42)).toMatchObject({ assigned: 1, sessions: 1 });
    });

    it("reads metrics over the calendar days the range's instants land on", async () => {
      const s = await open();
      const u = await s.createUser("en");
      // Far-future days keyed to this run: an analysis count is global, so a re-run on the
      // same database must not find its own rows again. The keyspace is the run id's whole
      // hex — a single charCode gave 16 possible bases, and one run in sixteen reread the
      // last run's rows (measured here, on a shared test database).
      const base = Date.parse("2044-01-01T00:00:00Z") + (parseInt(RUN, 16) % 2000) * 86_400_000;
      const day1 = new Date(base).toISOString().slice(0, 10);
      const day2 = new Date(base + 86_400_000).toISOString().slice(0, 10);
      const day3 = new Date(base + 2 * 86_400_000).toISOString().slice(0, 10);
      // Counts are global and 2000 keys collide across runs (a neighbouring run's day lands
      // on ours, found when test_pg went red at the deploy-30 gate), so read what is already
      // on the days and assert the DELTA this run adds.
      const had = async (d: string) => (await s.adminMetrics({
        from: new Date(d + "T00:00:00Z"), to: new Date(d + "T00:00:00Z"),
        today: "2044-12-31", timezone: "UTC",
      })).days.find((x) => x.date === d)?.analyses ?? 0;
      const [had2, had3] = [await had(day2), await had(day3)];
      await s.recordAnalysis(u, day1, "photo");
      await s.recordAnalysis(u, day2, "photo");
      await s.recordAnalysis(u, day2, "text");

      const m = await s.adminMetrics({
        from: new Date(day2 + "T00:30:00Z"), to: new Date(day2 + "T23:00:00Z"),
        today: "2044-12-31", timezone: "UTC",
      });
      // `to` covers its WHOLE day — an instant inside a day still includes the day.
      expect(m.days.map((d) => d.date)).toEqual([day2]);
      expect(m.days[0]!.analyses).toBe(had2 + 2);

      const span = await s.adminMetrics({
        from: new Date(day1 + "T23:00:00Z"), to: new Date(day2 + "T01:00:00Z"),
        today: "2044-12-31", timezone: "UTC",
      });
      expect(span.days.map((d) => d.date)).toEqual([day1, day2]);

      const rev = await s.adminMetrics({
        from: new Date(day2 + "T00:00:00Z"), to: new Date(day1 + "T00:00:00Z"),
        today: "2044-12-31", timezone: "UTC",
      });
      expect(rev.days).toEqual([]);

      // Same instants, a zone far from UTC (#2779 — metrics was only ever asked in UTC).
      // day1T23:30Z is already day2 12:30 in Auckland (UTC+13 in January), and day2T12:00Z is
      // Auckland's day3: the Auckland ask starts a day LATER and ends a day later than it reads.
      const nz = await s.adminMetrics({
        from: new Date(day1 + "T23:30:00Z"), to: new Date(day2 + "T12:00:00Z"),
        today: "2044-12-31", timezone: "Pacific/Auckland",
      });
      expect(nz.days.map((d) => d.date)).toEqual([day2, day3]);
      expect(nz.days[0]!.analyses).toBe(had2 + 2);
      expect(nz.days[1]!.analyses).toBe(had3);
    });
  });
}

tokenLifetime("memory", async (o) => memoryStore(o));
referrals("memory", async (o) => memoryStore(o));
pendingLifetime("memory", async (o) => memoryStore(o));
pairingCodes("memory", async (o) => memoryStore(o));
mcpCredentials("memory", async (o) => memoryStore(o));
abandonedAccounts("memory", async (o) => memoryStore(o));
adminRanges("memory", async (o) => memoryStore(o));

if (PG_URL) {
  tokenLifetime("postgres", (o) => postgresStore(PG_URL, { ...o, maxConnections: TEST_POOL }));
  referrals("postgres", (o) => postgresStore(PG_URL, { ...o, maxConnections: TEST_POOL }));

  // The bucket check is re-added only when it is missing or different: a boot that found it in
  // place takes no lock on referral_grants, which the constraint's unchanged oid proves.
  describe("the referral bucket constraint across boots — postgres", () => {
    it("is not dropped and re-added by a second migrate", async () => {
      const raw = await rawSql();
      try {
        const oid = async () => (await raw`select oid::text as o from pg_constraint where conname = 'referral_grants_bucket_check'`)[0]?.o;
        await (await postgresStore(PG_URL, { maxConnections: TEST_POOL })).close();
        const first = await oid();
        expect(first).toBeDefined();
        await (await postgresStore(PG_URL, { maxConnections: TEST_POOL })).close();
        expect(await oid()).toBe(first);
      } finally {
        await raw.end();
      }
    });
  });

  // The guard on the language check used to be `not like '%te%'`, which `::text` satisfies in every
  // definition pg prints, so a constraint written for 16 languages was never widened (calodex#842).
  // Each start state must widen; a complete constraint must be left alone (no ACCESS EXCLUSIVE lock).
  describe("the push_templates language check across boots — postgres", () => {
    const boot = async () => (await postgresStore(PG_URL, { maxConnections: TEST_POOL })).close();
    // `not valid`: the shared test database already holds seeded rows in every language, which a
    // narrow constraint cannot validate against; new inserts are still checked.
    const setCheck = async (raw: SQL, langs: readonly string[] | null) => {
      await raw`alter table push_templates drop constraint if exists push_templates_lang_check`;
      if (langs) await raw.unsafe(`alter table push_templates add constraint push_templates_lang_check check (lang in (${langs.map((l) => `'${l}'`).join(",")})) not valid`);
    };
    // Every start state a database can be in: the 16 languages prod had, one code short of the
    // full list (a prefix-only guard passes the 16 and fails this), and no constraint at all.
    const starts: [string, readonly string[] | null][] = [
      ["16 languages", LANGS.slice(0, 16)],
      ["all but one", LANGS.filter((l) => l !== "hr")],
      ["no constraint", null],
    ];
    for (const [name, langs] of starts) {
      it(`widens from ${name}, so every LANGS code can be stored`, async () => {
        const raw = await rawSql();
        const key = `lang-widen-${RUN}-${name.replaceAll(" ", "-")}`;
        try {
          await boot();
          await setCheck(raw, langs);
          await boot();
          for (const lang of LANGS) {
            await raw`insert into push_templates (key, lang, variant, title, body, status) values (${key}, ${lang}, 'default', 't', 'b', 'draft')`;
          }
          let refused: unknown;
          try {
            await raw`insert into push_templates (key, lang, variant, title, body, status) values (${key}, 'xx', 'default', 't', 'b', 'draft')`;
          } catch (e) {
            refused = e;
          }
          expect(refused).toBeDefined();
        } finally {
          await raw`delete from push_templates where key = ${key}`;
          await boot(); // heal the constraint if an assertion above left it short
          await raw.end();
        }
      }, 30_000);
    }

    it("is not dropped and re-added by a boot that finds it complete", async () => {
      const raw = await rawSql();
      try {
        const oid = async () => (await raw`select oid::text as o from pg_constraint where conname = 'push_templates_lang_check'`)[0]?.o;
        await boot();
        const first = await oid();
        expect(first).toBeDefined();
        await boot();
        expect(await oid()).toBe(first);
      } finally {
        await raw.end();
      }
    });
  });

  // POSTGRES ONLY because no store call leaves a referrer's week unset under a grant; a row edited
  // by hand can. Revoking must not invent a week there: unset stays unset, as the memory store does.
  describe("a revoked grant over a week that was never set — postgres", () => {
    it("leaves it unset rather than setting it to now", async () => {
      const s = await postgresStore(PG_URL, { maxConnections: TEST_POOL });
      const raw = await rawSql();
      try {
        const referrer = await s.createUser("en");
        const friend = await s.createUser("en");
        await s.redeemReferral(friend, (await s.referralOf(referrer))!.code, 7);
        await s.grantReferralWeek(friend, new Date().toISOString(), 7, `t-null-${RUN}`, "");
        await raw`update users set bonus_until = null where id = ${referrer}`;
        expect(await s.revokeReferralWeek(friend, `t-null-${RUN}`)).toBe(true);
        expect(await s.bonusUntil(referrer)).toBeNull();
      } finally {
        await raw.end();
        await s.close();
      }
    });
  });

  // POSTGRES ONLY because the memory store keys its maps on the id string, so a cased id names
  // nobody there at all. RevenueCat's app_user_id passes its id check un-lowered: the uuid
  // columns still match it, so the store must decide on the row it locked — a lookup keyed on
  // the caller's string misses and reads 'never bought', and a stale event that applies then
  // erases the lifetime unlock.
  describe("a subscription delivery under an upper-cased id — postgres", () => {
    it("refuses the stale event, applies the newer one, and keeps the unlock both times", async () => {
      const s = await postgresStore(PG_URL, { maxConnections: TEST_POOL });
      try {
        const { userId } = await s.upsertDeviceUser(device(), "en");
        await s.putEntitlement(userId, {
          expiresAt: "2026-09-24T10:00:00.000Z", productId: "monthly", eventAt: "2026-08-14T10:00:00.000Z",
        });
        await s.putEntitlement(userId, {
          lifetimeProductId: "lifetime", productId: "lifetime", eventAt: "2026-08-15T10:00:00.000Z",
        });
        const upper = userId.toUpperCase();
        expect(await s.putEntitlement(upper, {
          expiresAt: "2026-10-01T10:00:00.000Z", productId: "monthly", eventAt: "2026-08-13T10:00:00.000Z",
        })).toBe(false);
        expect(await s.getEntitlement(userId)).toMatchObject({
          expiresAt: "2026-09-24T10:00:00.000Z", lifetimeProductId: "lifetime",
        });
        expect(await s.putEntitlement(upper, {
          expiresAt: "2026-10-24T10:00:00.000Z", productId: "yearly", eventAt: "2026-08-20T10:00:00.000Z",
        })).toBe(true);
        expect(await s.getEntitlement(userId)).toMatchObject({
          expiresAt: "2026-10-24T10:00:00.000Z", lifetimeProductId: "lifetime", productId: "yearly",
        });
      } finally {
        await s.close();
      }
    });
  });

  // Same case gap, the safe side of it (#1399): `moveEntitlement` read both records off a map
  // keyed on Postgres's lowercase ids, so a caller-cased id missed and the transfer answered
  // false. A delivery can still be lost — RevenueCat retries and gives up — so the ids are
  // lowered once at the boundary, the way `grantReferralWeek` already does.
  describe("an entitlement transfer under an upper-cased id — postgres", () => {
    const sub = { expiresAt: "2026-10-24T10:00:00.000Z", productId: "monthly", eventAt: "2026-08-20T10:00:00.000Z" };
    it("moves the period whichever side's id is cased", async () => {
      const s = await postgresStore(PG_URL, { maxConnections: TEST_POOL });
      try {
        const mk = async () => (await s.upsertDeviceUser(device(), "en")).userId;
        const [a, b, c, d] = [await mk(), await mk(), await mk(), await mk()];
        await s.putEntitlement(a, sub);
        expect(await s.moveEntitlement(a.toUpperCase(), b, "2026-08-21T10:00:00.000Z")).toBe(true);
        expect(await s.getEntitlement(b)).toMatchObject({ expiresAt: "2026-10-24T10:00:00.000Z" });
        expect(await s.getEntitlement(a)).toMatchObject({ expiresAt: null });
        await s.putEntitlement(c, sub);
        expect(await s.moveEntitlement(c, d.toUpperCase(), "2026-08-21T10:00:00.000Z")).toBe(true);
        expect(await s.getEntitlement(d)).toMatchObject({ expiresAt: "2026-10-24T10:00:00.000Z" });
      } finally {
        await s.close();
      }
    });
    it("still answers false when from and into are one account in two cases", async () => {
      const s = await postgresStore(PG_URL, { maxConnections: TEST_POOL });
      try {
        const { userId } = await s.upsertDeviceUser(device(), "en");
        await s.putEntitlement(userId, sub);
        expect(await s.moveEntitlement(userId.toUpperCase(), userId, "2026-08-21T10:00:00.000Z")).toBe(false);
        expect(await s.getEntitlement(userId)).toMatchObject({ expiresAt: "2026-10-24T10:00:00.000Z" });
      } finally {
        await s.close();
      }
    });
  });
  pendingLifetime("postgres", (o) => postgresStore(PG_URL, { ...o, maxConnections: TEST_POOL }));
  pairingCodes("postgres", (o) => postgresStore(PG_URL, { ...o, maxConnections: TEST_POOL }));
  mcpCredentials("postgres", (o) => postgresStore(PG_URL, { ...o, maxConnections: TEST_POOL }));
  abandonedAccounts("postgres", (o) => postgresStore(PG_URL, { ...o, maxConnections: TEST_POOL }));
  adminRanges("postgres", (o) => postgresStore(PG_URL, { ...o, maxConnections: TEST_POOL }));

  // The same question the tokens table is asked below, for the same reason: a pairing code is a
  // credential, the nightly dump leaves this box, and a column holding the value a person types
  // would make that file a set of live sessions for every account currently pairing.
  describe("pairing codes at rest — postgres", () => {
    it("keeps a hash, and nothing a dump could type into the form", async () => {
      const s = await postgresStore(PG_URL, { maxConnections: TEST_POOL });
      const { userId } = await s.upsertDeviceUser(device(), "en");
      // MINTED PER RUN. `pairing_codes` is keyed on `code_hash` alone, so a fixed code is a global
      // singleton in the database: the row lives its 60 s, and the next run inside that window —
      // or any run after one that died before the sweep — fails on the primary key (#461). Hex is
      // a subset of the pairing alphabet, so this is still a code the server could have minted.
      const code = crypto.randomUUID().slice(0, 8).toUpperCase();
      await s.putPairingCode(userId, await hashToken(code), Date.now() + 60_000);

      const sql = await rawSql();
      try {
        const columns = (await sql`
          select column_name from information_schema.columns
          where table_schema = current_schema() and table_name = 'pairing_codes'`)
          .map((r: { column_name: string }) => r.column_name);
        expect(columns.sort()).toEqual(["code_hash", "expires_at", "user_id"]);

        const rows = await sql`
          select code_hash from pairing_codes where user_id = ${userId}::uuid`;
        expect(rows.length).toBe(1);
        expect(String(rows[0].code_hash)).toMatch(/^[0-9a-f]{64}$/);
        // And the value a person would type appears nowhere in the table.
        const byRaw = await sql`select count(*)::int as n from pairing_codes where code_hash = ${code}`;
        expect(byRaw[0].n).toBe(0);
      } finally {
        await sql.close();
        await s.close();
      }
    });
  });

  // The reason the column is a hash, stated as an assertion rather than as a comment.
  //
  // Everything else here is reachable through the port. This is not: "what a stolen dump contains"
  // is a question about the table, so the test asks the table. A backup lands on this host nightly
  // and is rsynced off it — if the answer to this ever changes, that file becomes a set of live
  // credentials for every account.
  describe("session tokens at rest — postgres", () => {
    it("keeps nothing a dump could present back as a bearer token", async () => {
      const s = await postgresStore(PG_URL, { maxConnections: TEST_POOL });
      const { userId } = await s.upsertDeviceUser(device(), "en");
      const token = await s.issueToken(userId);

      const sql = await rawSql();
      try {
        const columns = (await sql`
          select column_name from information_schema.columns
          where table_schema = current_schema() and table_name = 'tokens'`)
          .map((r: { column_name: string }) => r.column_name);
        // The plaintext column is GONE, not merely unused. A column that still exists is a column
        // the next `select *` puts back into a dump.
        expect(columns).not.toContain("token");
        expect(columns).toContain("token_hash");

        // The row is found by the hash...
        const byHash = await sql`
          select user_id from tokens where token_hash = ${await hashToken(token)}`;
        expect(byHash.length).toBe(1);
        expect(String(byHash[0].user_id)).toBe(userId);

        // ...and the value the client holds appears nowhere in the table.
        const byRaw = await sql`select count(*)::int as n from tokens where token_hash = ${token}`;
        expect(byRaw[0].n).toBe(0);
      } finally {
        await sql.close();
        await s.close();
      }
    });

    // The upgrade itself, against the shape a host deployed before this actually has.
    //
    // REGISTERED LAST, because it drops and rebuilds the tokens table. Everything above has
    // finished by then. Without this test the migration is a block of SQL that has only ever run on
    // a database where its `if` was false — which is to say, never.
    it("carries a plaintext-token host across without signing anybody out", async () => {
      const sql = await rawSql();
      const seed = await postgresStore(PG_URL, { maxConnections: TEST_POOL });
      const { userId } = await seed.upsertDeviceUser(device(), "en");
      await seed.close();

      try {
        // The pre-migration shape, exactly: token as the primary key, no hash, no last_used_at.
        await sql`drop table if exists tokens`;
        await sql.unsafe(`create table tokens (
          token      text primary key,
          user_id    uuid not null references users(id) on delete cascade,
          created_at timestamptz not null default now()
        )`);
        const legacy = `legacy-token-${RUN}`;
        await sql`insert into tokens (token, user_id) values (${legacy}, ${userId})`;

        // Opening a store is what runs the migration.
        const s = await postgresStore(PG_URL, { maxConnections: TEST_POOL });
        try {
          // The phone in somebody's pocket does not notice the deploy. This is the entire reason
          // the migration hashes the existing values rather than truncating the table.
          expect(await s.userIdForToken(legacy)).toBe(userId);

          const columns = (await sql`
            select column_name from information_schema.columns
            where table_schema = current_schema() and table_name = 'tokens'`)
            .map((r: { column_name: string }) => r.column_name);
          expect(columns).not.toContain("token");
          expect(columns).toContain("last_used_at");

          // And it is idempotent — a second deploy re-runs the same SQL against the new shape.
          const again = await postgresStore(PG_URL, { maxConnections: TEST_POOL });
          expect(await again.userIdForToken(legacy)).toBe(userId);
          await again.close();
        } finally {
          await s.close();
        }
      } finally {
        await sql.close();
      }
    });

    it("drops the subscribers table the retired mailing list left behind (#113)", async () => {
      // The list is gone and the prod table was erased after a verified backup; a self-hosted or
      // development database that still has it loses it on the next boot, rows and all.
      const sql = await rawSql();
      try {
        await sql.unsafe(`create table if not exists subscribers (
          email      text primary key,
          token      text not null unique,
          source     text not null,
          created_at timestamptz not null default now()
        )`);
        await sql`insert into subscribers (email, token, source)
                  values (${`legacy-${RUN}@example.com`}, ${`legacy-unsub-${RUN}`}, 'web')`;

        // Opening a store is what runs the migration.
        const s = await postgresStore(PG_URL, { maxConnections: TEST_POOL });
        try {
          const tables = await sql`
            select table_name from information_schema.tables
            where table_schema = current_schema() and table_name = 'subscribers'`;
          expect(tables).toHaveLength(0);
        } finally {
          await s.close();
        }
      } finally {
        await sql.close();
      }
    });
  });
}

// ── The migration onto the two-grant model ─────────────────────────────────────────────────────
//
// Postgres only, because the thing under test is DDL. An intermediate version of this code stored
// the lifetime unlock as a NULL expiry on an existing record; a database that ran it holds rows the
// current reader would otherwise see as having bought nothing, and a paid customer would lose their
// access silently on deploy.
//
// The second test is the one that matters more. A refunded lifetime with no subscription has
// exactly the shape of an old-model lifetime — null expiry, null unlock, an event_at — so a
// backfill that ran on every start would re-grant every refund it ever processed. The backfill is
// therefore inside the column-does-not-exist branch, and this proves that it is.
if (PG_URL) {
  describe("migrating a database that stored lifetimes the old way", () => {
    // Constructing the store IS the migration — `postgresStore` runs the schema before it returns,
    // so building one again is what a redeploy does.
    const migrate = () => postgresStore(PG_URL, { maxConnections: 2 });
    const fresh = async () => ({ sql: await rawSql(), store: await migrate() });

    it("keeps a phone's zone reported before the row said who reported it (calodex_app#4899)", async () => {
      const { sql, store } = await fresh();
      const old = async (platform: "ios" | "android" | "web" | null) => {
        const { userId } = await store.upsertDeviceUser(`zone-${crypto.randomUUID()}`, "en");
        if (platform !== null) await store.putPushToken(userId, `zone-token-${crypto.randomUUID()}`, platform);
        // As the build before this column left it.
        await sql`update users set timezone = 'America/New_York', timezone_by = null where id = ${userId}`;
        return userId;
      };
      const [ios, android, web, none] = [await old("ios"), await old("android"), await old("web"), await old(null)];
      await store.close();

      const after = await migrate();
      for (const u of [ios, android, web, none]) await after.setTimezone(u, "Asia/Tokyo", "web");
      expect(await after.timezoneOf(ios)).toBe("America/New_York");
      expect(await after.timezoneOf(android)).toBe("America/New_York");
      // No phone to follow: the browser is the only one there.
      expect(await after.timezoneOf(web)).toBe("Asia/Tokyo");
      expect(await after.timezoneOf(none)).toBe("Asia/Tokyo");
      await after.setTimezone(ios, "Europe/Paris", "app");
      expect(await after.timezoneOf(ios)).toBe("Europe/Paris");
      // A zone a browser is known to have set stays a browser's on the next boot.
      await after.putPushToken(web, `zone-token-${crypto.randomUUID()}`, "ios");
      await after.close();
      const again = await migrate();
      await again.setTimezone(web, "Europe/Rome", "web");
      expect(await again.timezoneOf(web)).toBe("Europe/Rome");
      await again.close();
      await sql.close();
    });

    it("restores an unlock that was stored as a null expiry", async () => {
      const { sql, store } = await fresh();
      const { userId } = await store.upsertDeviceUser(`mig-${crypto.randomUUID()}`, "en");

      // The old shape, put back by hand: the record exists, the expiry is null because the unlock
      // had no period, and the new column is null because the row predates it.
      await sql`
        update users set entitlement_expires_at = null, entitlement_product_id = 'lifetime',
                         entitlement_event_at = ${new Date("2026-08-20T00:00:00.000Z")},
                         entitlement_lifetime_product_id = null
        where id = ${userId}`;
      expect((await store.getEntitlement(userId))?.lifetimeProductId).toBeNull();

      // Dropping the column is what makes the next migration believe it is running for the first
      // time — the state a real deploy onto an old database is in.
      //
      // IT IS TABLE-WIDE, and this suite shares one `users` table with every test above it. So the
      // backfill also touches rows those tests left behind, including any refunded lifetime, which
      // it will re-grant. That is not a defect in the backfill: on a database genuinely seeing this
      // column for the first time, a null expiry can ONLY be an old-model unlock, because the code
      // that produces a refunded one is the code that adds the column. It is a property of the
      // SIMULATION — production never drops the column, so the collateral cannot occur there — and
      // it is why the assertions below name this test's own user and nothing else.
      await sql`alter table users drop column entitlement_lifetime_product_id`;
      const redeployed = await migrate();

      const restored = await redeployed.getEntitlement(userId);
      expect(restored?.lifetimeProductId).toBe("lifetime");
      await sql.end();
    });

    // The migration has to survive a table that has never held ANY of these columns. It did not:
    // two backfills read `entitlement_event_at` in their WHERE clauses while it was still declared
    // twenty lines below them, so the server failed to start against a fresh database — a new dev
    // machine, CI given a clean Postgres, a restore into an empty schema. Invisible in every
    // environment that had already run the older code, which is every environment anybody had.
    it("runs against a table with none of the entitlement columns", async () => {
      const { sql } = await fresh();
      await sql`
        alter table users
          drop column entitlement_event_at,
          drop column entitlement_expires_at,
          drop column entitlement_expires_event_at,
          drop column entitlement_product_id,
          drop column entitlement_lifetime_product_id,
          drop column entitlement_lifetime_event_at`;

      const store = await migrate();
      const { userId } = await store.upsertDeviceUser(`virgin-${crypto.randomUUID()}`, "en");
      expect(await store.getEntitlement(userId)).toBeNull();
      await sql.end();
    });

    // The clocks are seeded from the single legacy timestamp, and seeding BOTH from it hands an
    // ordinary subscriber a lifetime clock for a lifetime they never bought. Their first real
    // unlock, redelivered even slightly late, is then refused as older than an event that never
    // happened — charged, unlock never delivered, no retry.
    it("does not give a subscription-only account a clock for a lifetime it never had", async () => {
      const { sql, store } = await fresh();
      const { userId } = await store.upsertDeviceUser(`sub-${crypto.randomUUID()}`, "en");

      // A subscriber as the released model stored one: an expiry, and one timestamp for both.
      await sql`
        update users set entitlement_expires_at = ${new Date("2026-09-20T00:00:00.000Z")},
                         entitlement_product_id = 'monthly',
                         entitlement_event_at = ${new Date("2026-08-20T00:00:00.000Z")},
                         entitlement_expires_event_at = null,
                         entitlement_lifetime_event_at = null,
                         entitlement_lifetime_product_id = null
        where id = ${userId}`;
      await sql`
        alter table users
          drop column entitlement_expires_event_at, drop column entitlement_lifetime_event_at`;
      const migrated = await migrate();

      // Their first lifetime purchase, dated BEFORE their last subscription event because the
      // delivery was retried. Nothing about the unlock has ever been recorded, so it must land.
      expect(await migrated.putEntitlement(userId, {
        lifetimeProductId: "lifetime", productId: "lifetime",
        eventAt: "2026-08-15T00:00:00.000Z",
      })).toBe(true);
      expect((await migrated.getEntitlement(userId))?.lifetimeProductId).toBe("lifetime");

      // And the subscription's own clock WAS seeded, so its stale redelivery is still refused.
      expect(await migrated.putEntitlement(userId, {
        expiresAt: "2026-08-25T00:00:00.000Z", productId: "monthly",
        eventAt: "2026-08-19T00:00:00.000Z",
      })).toBe(false);
      await sql.end();
    });

    it("does not re-grant a lifetime that was refunded, however often it runs", async () => {
      const { sql, store } = await fresh();
      const { userId } = await store.upsertDeviceUser(`mig-${crypto.randomUUID()}`, "en");

      await store.putEntitlement(userId, {
        lifetimeProductId: "lifetime", productId: "lifetime",
        eventAt: "2026-08-20T00:00:00.000Z",
      });
      await store.putEntitlement(userId, {
        lifetimeProductId: null, productId: "lifetime",
        eventAt: "2026-08-21T00:00:00.000Z",
      });
      expect((await store.getEntitlement(userId))?.lifetimeProductId).toBeNull();

      // Every restart runs the schema again. The refund must survive all of them.
      await migrate();
      await migrate();
      expect((await store.getEntitlement(userId))?.lifetimeProductId).toBeNull();
      await sql.end();
    });
  });

  // ── The sandbox repair (ieat-app#2899) ─────────────────────────────────────────────────────
  //
  // `entitlement_sandbox` arrives with a one-time heuristic over the rows written before it: a
  // subscription, not a trial and not a lifetime, expiring 1-48h after its own event, with that
  // event before 2026-11-16 — a TestFlight subscription renews daily. Dropping `tester` (which
  // depends on it) and then the column is what makes the next migration believe it is the first.
  // TABLE-WIDE, like the lifetime backfill above: the assertions name this test's rows only.
  describe("the sandbox repair on a database without entitlement_sandbox", () => {
    const migrate = () => postgresStore(PG_URL, { maxConnections: 2 });

    it("marks only short pre-cutoff subscriptions, once", async () => {
      const sql = await rawSql();
      const store = await migrate();
      const H = 3_600_000;
      const mk = async (eventAt: string, hours: number, extra: Record<string, unknown> = {}) => {
        const { userId } = await store.upsertDeviceUser(`sbx-${crypto.randomUUID()}`, "en");
        await store.putEntitlement(userId, {
          expiresAt: new Date(Date.parse(eventAt) + hours * H).toISOString(), productId: "yearly", eventAt, ...extra,
        });
        return userId;
      };
      const before = "2026-11-14T10:00:00.000Z";
      const cutoff = "2026-11-16T00:00:00.000Z";
      const shapes = {
        yearly24hBefore: { id: await mk(before, 24), marked: true },
        at1h: { id: await mk(before, 1), marked: true },
        at48h: { id: await mk(before, 48), marked: true },
        at49h: { id: await mk(before, 49), marked: false },
        at59min: { id: await mk(before, 59 / 60), marked: false },
        atCutoff24h: { id: await mk(cutoff, 24), marked: false },
        after24h: { id: await mk("2026-11-20T10:00:00.000Z", 24), marked: false },
        trial24h: { id: await mk(before, 24, { trial: true }), marked: false },
        expiration0h: { id: await mk(before, 0), marked: false },
        monthly720h: { id: await mk(before, 720), marked: false },
        lifetime: { id: await mk(before, 24), marked: false },
      };
      await store.putEntitlement(shapes.lifetime.id, {
        lifetimeProductId: "lifetime", productId: "lifetime", eventAt: "2026-11-14T11:00:00.000Z" });
      const ids = Object.values(shapes).map((x) => x.id);
      const read = async () => Object.fromEntries((await sql`
        select id::text, entitlement_sandbox, tester from users where id = any(${sql.array(ids, "uuid")})`)
        .map((r: { id: string; entitlement_sandbox: boolean; tester: boolean }) => [r.id, r]));

      await sql`alter table users drop column tester`;
      await sql`alter table users drop column entitlement_sandbox`;
      await migrate();
      const after = await read();
      for (const [name, { id, marked }] of Object.entries(shapes)) {
        expect([name, after[id]?.entitlement_sandbox]).toEqual([name, marked]);
        // The generated column came back on top of it.
        expect([name, after[id]?.tester]).toEqual([name, marked]);
      }
      expect((await store.getEntitlement(shapes.yearly24hBefore.id))?.sandbox).toBe(true);

      // A second migration changes nothing — not the marked rows, and not a new row of the
      // repair's shape written after the column existed, which carries its own event's flag.
      const late = await mk(before, 24);
      await migrate();
      const again = await read();
      for (const id of ids) expect(again[id]?.entitlement_sandbox).toBe(after[id]?.entitlement_sandbox);
      expect("sandbox" in (await store.getEntitlement(late))!).toBe(false);
      await sql.end();
    });
  });

  // `setChannel` runs on every GET /v1/profile; an unchanged channel must not rewrite the row.
  describe("setChannel on an unchanged channel — postgres", () => {
    it("leaves the row's version alone, and writes a change", async () => {
      const sql = await rawSql();
      const store = await postgresStore(PG_URL, { maxConnections: 2 });
      const { userId } = await store.upsertDeviceUser(`ch-${crypto.randomUUID()}`, "en");
      const xmin = async () => (await sql`select xmin::text x from users where id = ${userId}`)[0].x as string;
      await store.setChannel(userId, "testflight");
      const v1 = await xmin();
      await store.setChannel(userId, "testflight");
      expect(await xmin()).toBe(v1);
      await store.setChannel(userId, "appstore");
      expect(await xmin()).not.toBe(v1);
      await sql.end();
    });
  });

  describe("the five-level activity vocabulary, stored by an older build", () => {
    // Constructing the store IS the migration — `postgresStore` runs the schema before it returns.
    const migrate = () => postgresStore(PG_URL, { maxConnections: TEST_POOL });

    it("migrates every stored value on boot and leaves the new ids alone", async () => {
      const sql = await rawSql();
      const store = await migrate();
      const rows: [string, ActivityLevel][] = [];
      for (const [stored, expected] of [
        ["sedentary", "none"], ["light", "none"], ["moderate", "some"],
        ["active", "some"], ["athlete", "many"], ["some", "some"],
      ] as const) {
        const { userId } = await store.upsertDeviceUser(`act-${stored}-${device()}`, "en");
        await sql`update users set activity = ${stored} where id = ${userId}`;
        rows.push([userId, expected]);
      }
      // #1078: 'few' is a live id again (1–2), so the backfill of the OLD 'few' is one-shot —
      // a 1–2 answered after the migration must still say 'few' after the next reboot.
      const { userId: answered } = await store.upsertDeviceUser(`act-few-${device()}`, "en");
      await store.patchProfile(answered, { activity: "few" });
      const redeployed = await migrate();
      for (const [userId, expected] of rows) {
        expect((await redeployed.getProfile(userId))!.activity, `stored value`).toBe(expected);
      }
      expect((await redeployed.getProfile(answered))!.activity).toBe("few");
      await sql.end();
      await store.close();
      await redeployed.close();
    });
  });
}

// ── Row-level security ─────────────────────────────────────────────────────────────────────────
//
// Postgres-only by definition, so it is proven here rather than in the shared `contract` suite —
// `store.memory.ts` is a real implementation of the port and has no database to enable a policy on.
//
// WHAT THESE PROVE THAT THE SUITE ABOVE DOES NOT. Every assertion in `contract` goes through a
// store method, and every store method carries `user_id = ?` in its own SQL — so it re-proves the
// application filter and nothing else. These go around it: a raw connection, a query with NO
// `user_id` predicate or with the WRONG one, and the question is whether the DATABASE refuses.
//
// The first case is the one that keeps the rest honest. A superuser — and `eait`, the image's
// POSTGRES_USER, is one — bypasses row-level security silently, `force` or not. Connected as one,
// every assertion below would pass because nothing was ever asked.
if (PG_URL) {
  describe("row-level security — postgres", () => {
    let sql: SQL | null = null;
    let store: Store | null = null;
    const open = async () => {
      if (!store) {
        store = await postgresStore(PG_URL, { maxConnections: TEST_POOL });
        sql = new SQL(PG_URL, { max: TEST_POOL });
      }
      return { sql: sql!, store: store! };
    };
    afterAll(async () => { await store?.close(); await sql?.end(); });

    it("connects as a role the policies actually apply to", async () => {
      const { sql } = await open();
      const [role] = await sql`
        select rolname, rolsuper, rolbypassrls from pg_roles where rolname = current_user`;
      expect({
        why: "a superuser or a BYPASSRLS role reads every row whatever the policy says — re-derive this worktree (./dev env setup) and point TEST_DATABASE_URL at the URL ./dev env show prints",
        rolname: role.rolname,
        rolsuper: role.rolsuper,
        rolbypassrls: role.rolbypassrls,
      }).toMatchObject({ rolsuper: false, rolbypassrls: false });
    });

    it("hides another account's meals from a query that carries no user_id at all", async () => {
      const { sql, store } = await open();
      const a = (await store.upsertDeviceUser(device(), "en")).userId;
      const b = (await store.upsertDeviceUser(device(), "en")).userId;
      const mineId = crypto.randomUUID();
      const theirsId = crypto.randomUUID();
      await store.insertMeal(meal(a, { id: mineId, date: `rls-${RUN}` }));
      await store.insertMeal(meal(b, { id: theirsId, date: `rls-${RUN}` }));

      // No `where user_id = …` anywhere below. The transaction says who it is once, and the
      // database is what applies it.
      const seen = await sql.begin(async (tx) => {
        await tx`select set_config('app.user_id', ${a}, true)`;
        const all = await tx`select id, user_id from meals where date = ${`rls-${RUN}`}`;
        const askedForTheirs = await tx`select id from meals where user_id = ${b}`;
        const byId = await tx`select id from meals where id = ${theirsId}`;
        return { all, askedForTheirs, byId };
      });

      expect(seen.all.map((r: { id: string }) => r.id)).toEqual([mineId]);
      // Naming the other account explicitly does not widen it either — the policy is an AND with
      // whatever the query asked for, never an OR.
      expect(seen.askedForTheirs).toHaveLength(0);
      // And neither does holding their row's primary key, which is the shape a leaked id takes.
      expect(seen.byId).toHaveLength(0);
    });

    it("refuses a write that would put a row on another account", async () => {
      const { sql, store } = await open();
      const a = (await store.upsertDeviceUser(device(), "en")).userId;
      const b = (await store.upsertDeviceUser(device(), "en")).userId;

      let refused: unknown = null;
      try {
        await sql.begin(async (tx) => {
          await tx`select set_config('app.user_id', ${a}, true)`;
          await tx`
            insert into meals (id, user_id, ts, date, kcal)
            values (${crypto.randomUUID()}, ${b}, now(), ${`rls-${RUN}`}, 1)`;
        });
      } catch (e) {
        refused = e;
      }
      expect(String((refused as Error | null)?.message)).toMatch(/row-level security/i);
    });

    it("lets the setting die with its transaction, so a pooled connection carries nothing over", async () => {
      // ONE connection, and the backend pid asserted alongside the setting. `Bun.sql` hands the
      // next caller whichever connection is free, not the one just released — measured: a `max: 2`
      // pool answered the second query on a DIFFERENT pid, where "nothing is set" is true of a
      // connection that never had anything set and the assertion proves nothing at all.
      const one = new SQL(PG_URL, { max: 1 });
      try {
        const inside = await one.begin(async (tx) => {
          await tx`select set_config('app.user_id', ${crypto.randomUUID()}, true)`;
          const [row] = await tx`
            select current_setting('app.user_id', true) as v, pg_backend_pid() as pid`;
          return { v: row.v as string | null, pid: String(row.pid) };
        });
        expect(inside.v).toMatch(/^[0-9a-f-]{36}$/);

        // THE POINT OF `local = true`. `Bun.sql` pools, so this connection is handed to whoever asks
        // next; a session-level setting would make them that user.
        const [after] = await one`
          select current_setting('app.user_id', true) as v, pg_backend_pid() as pid`;
        expect(String(after.pid)).toBe(inside.pid);
        expect(after.v ?? "").toBe("");
      } finally {
        await one.end();
      }
    });

    it("reads NOTHING on a connection that declares nobody", async () => {
      const { store } = await open();
      const a = (await store.upsertDeviceUser(device(), "en")).userId;
      await store.insertMeal(meal(a, { date: `strict-${RUN}` }));
      await store.appendChat(a, [{ role: "user", kind: "text", text: "hello" }] as never);

      // No `set_config` of any kind — the shape every statement in this codebase had before the
      // store started declaring one, and the shape a method missing from `SCOPE` would have.
      const bare = new SQL(PG_URL!, { max: 1 });
      try {
        const counts: Record<string, number> = {};
        for (const table of ["meals", "users", "chat_messages", "tokens", "identities"]) {
          const [row] = await bare.unsafe(`select count(*)::int as n from ${table}`);
          counts[table] = Number(row.n);
        }
        // Every one of these tables has rows — the suite above wrote them.
        expect(counts).toEqual({ meals: 0, users: 0, chat_messages: 0, tokens: 0, identities: 0 });

        // And the rows really are there, to whoever says who they are.
        const [mine] = await bare.begin(async (tx) => {
          await tx`select set_config('app.user_id', ${a}, true)`;
          return await tx`select count(*)::int as n from meals`;
        });
        expect(Number(mine.n)).toBeGreaterThan(0);
      } finally {
        await bare.end();
      }
    });

    it("writes NOTHING on a connection that declares nobody", async () => {
      const { store } = await open();
      const a = (await store.upsertDeviceUser(device(), "en")).userId;
      const bare = new SQL(PG_URL!, { max: 1 });
      try {
        // try/catch rather than `expect(...).rejects`: a Bun tagged-template query is a lazy
        // thenable, and `.rejects` does not settle one — the assertion simply times out.
        let refused: unknown = null;
        try {
          await bare`
            insert into meals (id, user_id, ts, date, kcal)
            values (${crypto.randomUUID()}, ${a}, now(), ${`strict-${RUN}`}, 1)`;
        } catch (e) {
          refused = e;
        }
        expect(String((refused as Error | null)?.message)).toMatch(/row-level security/i);
      } finally {
        await bare.end();
      }
    });

    /**
     * THE BACKUP MUST RUN AS THE SUPERUSER, and this is the test that says so.
     *
     * `force row level security` applies to the table's owner, and the backend now OWNS these
     * tables as `eait_app`. `pg_dump` sets `row_security = off`, which Postgres refuses outright
     * from a role that cannot bypass — so a nightly dump pointed at the application role fails
     * every night. The repair somebody reaches for, `--enable-row-security`, is worse: the dump
     * session declares no `app.user_id`, so it exits 0 and writes a file with NO ROWS IN IT, and
     * the deploy's own check asserts only that the file IS a dump. `deploy/backup.sh` connects as
     * the superuser `eait` for exactly this reason (`src/backend/AGENTS.md`).
     */
    it("refuses a dump taken as the application role, and hands back nothing if forced", async () => {
      const { store } = await open();
      const a = (await store.upsertDeviceUser(device(), "en")).userId;
      await store.insertMeal(meal(a, { date: `dump-${RUN}` }));

      const bare = new SQL(PG_URL!, { max: 1 });
      try {
        // What `pg_dump` does by default.
        await bare`set row_security = off`;
        let refused: unknown = null;
        try {
          await bare`select count(*) from meals`;
        } catch (e) {
          refused = e;
        }
        expect(String((refused as Error | null)?.message)).toMatch(/row-level security/i);

        // What `pg_dump --enable-row-security` does: succeeds, and backs up nothing at all.
        await bare`set row_security = on`;
        const [row] = await bare`select count(*)::int as n from meals`;
        expect(Number(row.n)).toBe(0);
      } finally {
        await bare.end();
      }
    });

    // ── The check that keeps the OTHER half true: what each method is allowed to touch ──────────
    //
    // The policies are only as good as the declaring. A method that reaches the database without
    // saying whose rows it wants is refused everything — safe, but it reads as data that has gone
    // missing, so nothing may be left unclassified by accident.
    it("classifies every store method, and no more than exist", async () => {
      const { store } = await open();
      const methods = Object.entries(store)
        .filter(([, v]) => typeof v === "function")
        .map(([k]) => k)
        .sort();

      const unclassified = methods.filter((m) => SCOPE[m] === undefined);
      expect(unclassified).toEqual([]);

      // And the other direction, so a method that is renamed or deleted does not leave a rule
      // behind that reads as though it still governs something.
      const stale = Object.keys(SCOPE).filter((m) => !methods.includes(m)).sort();
      expect(stale).toEqual([]);
    });

    it("keeps the unscoped escape to the set that was argued for", async () => {
      // Named in full rather than counted: adding one is then a visible edit to this list with a
      // reviewer on it, which is the only thing standing between "deliberate exception" and
      // "the easiest way to make a failing test pass".
      const unscoped = Object.entries(SCOPE)
        .filter(([, how]) => how === "unscoped")
        .map(([name]) => name)
        .sort();
      expect(unscoped).toEqual([
        // The rare scan learns which holders already have access in one read; it reads keys only,
        // never content, and every later write is scoped back to the account it answers for.
        "accessibleHeldAccounts", "adminListUsers", "adminMetrics",
        // #812: the per-account onboarding flow — the admin's own cross-account read, like the
        // funnel above it; staff exclusion is the method's job, the route names the account.
        "adminOnboardingFlow",
        // ieat-app#3422: the recognizer review — a cross-account read like every admin read above;
        // the role is the authority, and the list stays content-free so it cannot be a dump.
        "adminRecognition", "adminRecognitions",
        // ieat-app#3421: admin_values belongs to no account — a global setting like the switches
        // beside it; the writer is the resolved admin's id, never a scope.
        "adminValue", "adminValueHistory",
        "bumpOnboardingContentVersion", "campaignReport", "campaignsKilled", "claimJob", "claimPairingCode",
        // #4627: the leader's AdServices retry loop claims across accounts; the claim id then
        // scopes every guarded attempt write back to the row's own account.
        "claimPendingAttributions",
        "countOnboardedSince", "createCampaign", "createPromoCode", "createUser", "disablePromoCode", "expireJobs",
        // calodex_app#4899: the sends a dead process left queued, swept across accounts like the receipts.
        "expireStuckSends", "foodById",
        "forgetJobs", "forgetTurnOutcomes", "getCampaign", "getNotificationCopy", "getOnboardingContent", "getOnboardingExamples",
        "getPrompts",
        // #899: the referrer is found by code, rewarded from a webhook, and its friends counted —
        // each of these touches a second account's row by design.
        "grantReferralWeek",
        "hasAdmin", "heartbeatJobs",
        "identityFor",
        // ieat-app#3167: screen templates and their assets are global content, like onboarding_content.
        "issueSponsorCode", "knownTemplateAssets",
        "listCampaigns", "listOnboardingExperiments", "listPushTemplates", "listScreenTemplates",
        "markCampaignRunning",
        // #1180: an assistant's credential resolves to its account, like a bearer token.
        "mcpAccess", "mergeUsers", "mergedInto",
        // #687: a RevenueCat TRANSFER moves a grant between two accounts, like the merge.
        "moveEntitlement",
        "moveIdentity", "offProductByBarcode", "onboardingAssignments", "onboardingExperimentFunnel",
        // ieat-app#2788: the same admin read as the arm funnel above it, counted per place.
        "onboardingExperimentPlaces", "onboardingFunnel",
        // S4 (#3695): campaign codes belong to no account, and a free redemption also writes the
        // redeeming account's bonus_until in the same statement, like redeemReferral.
        "promoCode", "promoCodes",
        // ieat-app#3693: promo stats are the admin's cross-account cohort read. Its rows are
        // internal account keys for the engine; the API answer erases them into counts.
        "promoStats",
        "promptRevisions", "pruneExpiredPendings", "pruneExpiredTokens",
        "pruneHealthDaysBefore", "pruneMcp", "pruneMealUndo", "pushAudience", "pushOpenStats",
        // email_codes belongs to no account — the address is the subject of a future identity,
        // and scoping to a user that may not exist yet is not a concept the table has (#569).
        "putEmailCode",
        "putFoodRefs", "putNotificationCopy",
        "putOffProducts", "putOnboardingContent", "putOnboardingExamples", "putOnboardingExperiment", "putPromoCode", "putPrompt", "putPushTemplate", "putPushToken", "putScreenTemplate", "putTemplateAsset", "recentSends", "recordReferralOpen", "recordReferralRefusal", "recordRevenueCatEvent", "redeemPromoCampaign", "redeemReferral", "redeemSponsorCode", "referralOf", "referralStats",
        // #615: rebuilds the food index over `food_ref`, a table belonging to nobody.
        "refreshFoodIndex",
        "refreshMcpConnection",
        "releaseJobs", "restoreEmailCode", "revokeMcpToken", "revokeReferralWeek",
        "revokeToken", "runningOnboardingExperiment", "screenTemplate", "searchFoods", "seedPushTemplates", "sendsAwaitingReceipt",
        "setAdminValue", "setCampaignsKilled", "setSwitch", "spendEmailCode", "spendMcpCode", "sponsorCodeSent", "sponsorCodes", "staffLangs", "startOnboardingExperiment", "stopOnboardingExperiment", "switchEnabled", "switchHistory", "templateAsset",
        // calodex_app#3917: takes back an email send whose mail failed — email_codes, like putEmailCode.
        "unsendEmailCode", "updateCampaign",
        "upsertDeviceUser", "userIdForIdentity", "userIdForToken",
      ]);
    });

    it("keeps the no-transaction escape to the set that was argued for", async () => {
      // "raw" methods run no wrapper transaction at all — the same visible-edit argument as the
      // unscoped list above: a method opening its own transactions must also set `app.unscoped`
      // itself, so an escape added without this list is one nobody argued for (#1406).
      const raw = Object.entries(SCOPE)
        .filter(([, how]) => how === "raw")
        .map(([name]) => name)
        .sort();
      expect(raw).toEqual([
        "close",
        // #615: reads only the in-memory food index — no table, so no transaction.
        "foodCandidates",
        // A LISTEN on its own connection: it reads no row; a transaction would hold a pooled
        // connection for nothing.
        "onJobNotify",
        // #1405: the per-account transactions each take a pool connection of their own — a
        // wrapper transaction would hold one while they wait on the rest.
        "pruneAbandonedAccounts",
        "releaseLeadership", "tryLeadership",
      ]);
    });

    // ── The check that keeps the rule true after the rule is written ───────────────────────────
    //
    // Reads the CATALOG, not a list in this file: a new user-scoped table added by any later change
    // is covered the moment it exists, and this fails naming it rather than passing quietly.
    it("has RLS enabled, forced, and a policy on every user-scoped table", async () => {
      const { sql } = await open();
      const rows = await sql`
        select c.relname                            as table,
               c.relrowsecurity                     as enabled,
               c.relforcerowsecurity                as forced,
               (select count(*) from pg_policies p
                 where p.schemaname = 'public' and p.tablename = c.relname) as policies
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind = 'r'
          and (c.relname = 'users' or exists (
            select 1 from information_schema.columns col
            where col.table_schema = 'public' and col.table_name = c.relname
              and col.column_name in ('user_id', 'referrer_id', 'referred_id', 'into_id')))
        order by c.relname`;

      // A catalog query that matched nothing -- or matched one table FEWER than the list it is
      // guarding -- would make every assertion below vacuous. Derived from `RLS_TABLES` rather
      // than written as a number, because a hardcoded floor is how a dropped or renamed table
      // slips out of the query and out of this check at the same time.
      expect(rows.map((r: Record<string, unknown>) => String(r.table)).sort())
        .toEqual(Object.keys(RLS_TABLES).sort());

      const offenders = rows
        .filter((r: Record<string, unknown>) => !r.enabled || !r.forced || Number(r.policies) === 0)
        .map((r: Record<string, unknown>) =>
          `${r.table} (enabled=${r.enabled}, forced=${r.forced}, policies=${r.policies})`);
      expect(offenders).toEqual([]);
    });
  });
} else {
  describe("row-level security — postgres", () => {
    it.skip("SKIPPED: set TEST_DATABASE_URL to run against real Postgres", () => {});
  });
}

// The switch-over day. Before push_slot, "this account was sent today's line" was
// `users.last_notified_date`. A deploy that forgot it would send the evening line twice on the day
// it lands, to everybody who already got it.
if (PG_URL) {
  describe("migrating a database that claimed the evening line on users.last_notified_date", () => {
    it("carries that claim into push_slot, once, without overwriting a newer one", async () => {
      const sql = await rawSql();
      const store = await postgresStore(PG_URL, { maxConnections: 2 });
      const { userId } = await store.upsertDeviceUser(`mig-${crypto.randomUUID()}`, "en");
      await sql`update users set last_notified_date = '2026-10-08' where id = ${userId}`;

      const redeployed = await postgresStore(PG_URL, { maxConnections: 2 });
      expect(await redeployed.claimPushSlot(userId, "2026-10-08", "evening", "evening"))
        .toEqual({ claimed: false, reason: "sender-taken" });
      // and it is a claim for that day only
      expect(await redeployed.claimPushSlot(userId, "2026-10-09", "streak", null)).toEqual({ claimed: true });
      await sql.end();
    });
  });
}

// ROLLING DEPLOY: the previous build holds the scheduled message in push_slot (one row a day).
if (PG_URL) {
  describe("the previous build's push_slot claim", () => {
    it("holds the scheduled sender but not a campaign, and this build's scheduled claim is written there", async () => {
      const sql = await rawSql();
      const store = await postgresStore(PG_URL, { maxConnections: 2 });
      const { userId } = await store.upsertDeviceUser(`mig-${crypto.randomUUID()}`, "en");

      await sql`insert into push_slot (user_id, local_date, kind, ref) values (${userId}, '2026-11-05', 'campaign', 'admin-test')`;
      expect(await store.claimPushSlot(userId, "2026-11-05", "streak", null)).toEqual({ claimed: true }); // an old campaign row does not silence the evening line
      await sql`insert into push_slot (user_id, local_date, kind, ref) values (${userId}, '2026-11-02', 'evening', 'evening')`;
      expect(await store.claimPushSlot(userId, "2026-11-02", "streak", null)).toEqual({ claimed: false, reason: "sender-taken" });
      expect(await store.claimPushSlot(userId, "2026-11-02", "campaign", "c1")).toEqual({ claimed: true });

      expect(await store.claimPushSlot(userId, "2026-11-03", "streak", null)).toEqual({ claimed: true });
      const rows = await sql`select kind from push_slot where user_id = ${userId} and local_date = '2026-11-03'`;
      expect(rows.length).toBe(1);
      await sql.end();
    });
  });
}

// A send_log made by the first push build has no `expired` in its state check; a redeploy widens it.
if (PG_URL) {
  describe("migrating a send_log whose state check predates `expired`", () => {
    it("widens the constraint, once, and accepts the new state", async () => {
      const sql = await rawSql();
      await postgresStore(PG_URL, { maxConnections: 2 });
      // Other cases leave `expired` and `would_have_sent` rows behind; the old constraint cannot be added over them.
      await sql`delete from send_log where state in ('expired', 'would_have_sent')`;
      await sql`alter table send_log drop constraint send_log_state_check`;
      await sql`alter table send_log add constraint send_log_state_check
        check (state in ('queued','accepted','refused','delivered-to-apns','dead','dry'))`;

      const store = await postgresStore(PG_URL, { maxConnections: 2 });
      const { userId } = await store.upsertDeviceUser(`mig-${crypto.randomUUID()}`, "en");
      const id = crypto.randomUUID();
      await store.createSend(userId, {
        id, kind: "evening", ref: null, templateKey: "nudge", lang: "en", variant: null,
        token: `ExponentPushToken[${RUN}-exp]`, state: "queued",
      });
      await store.settleSend(userId, id, { state: "expired", receiptError: "no-receipt", receipt: true });
      expect((await store.sendLogFor(userId, 1))[0]).toMatchObject({ state: "expired", receiptError: "no-receipt" });
      // And the holdout's state, which the same widening carries.
      await store.createSend(userId, {
        id: crypto.randomUUID(), kind: "campaign", ref: null, templateKey: "campaign:mig", lang: "en", variant: "default",
        token: "holdout", state: "would_have_sent",
      });
      expect((await store.sendLogFor(userId, 1))[0]!.state).toBe("would_have_sent");
      await sql.end();
    });
  });
}
