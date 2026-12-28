import { describe, expect, it } from "bun:test";
import { configDefaults } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { logMail } from "../mail/log.ts";
import { fakePush } from "../push/fake.ts";
import { memoryStore } from "../store.memory.ts";
import type { EngineDeps } from "./deps.ts";
import { entitlementFor } from "./entitlement.ts";
import { checkoutPromo, normalizePromoCode, redeemPromo } from "./promo-code.ts";

const setup = async () => {
  const store = memoryStore();
  const deps: EngineDeps = {
    store, llm: demoPorts(), push: fakePush(), mail: logMail(),
    config: { ...configDefaults(), port: 0, databaseUrl: "memory://test", llmProvider: "demo", llmModel: "demo", llmApiKey: "unused" },
  };
  const free = { kind: "free" as const, days: 30, discountCode: null, percent: null, checkoutUrl: null, expiresAt: null, maxRedemptions: null };
  const off = { kind: "discount" as const, days: null, discountCode: "RC_TEN", percent: 10, checkoutUrl: null, expiresAt: null, maxRedemptions: null };
  const trial = { kind: "trial" as const, days: 90, discountCode: null, percent: null, checkoutUrl: "https://pay.rev.cat/trial/{userId}", expiresAt: null, maxRedemptions: null };
  return { store, deps, free, off, trial, userId: await store.createUser("en") };
};
const kindOf = (o: object | null): string => (o !== null && "kind" in o ? (o as { kind: string }).kind : "");

describe("normalizePromoCode", () => {
  it("trims and upper-cases, and rejects what is not a code", () => {
    expect(normalizePromoCode("  blog-30 ")).toBe("BLOG-30");
    for (const bad of ["", "ab", "has space", "x".repeat(33), 7, null, undefined]) expect(normalizePromoCode(bad)).toBeNull();
  });
});

describe("redeemPromo (S4, #3695)", () => {
  it("a free code grants its days through bonus_until, and the tier is decided by entitlementFor", async () => {
    const { store, deps, free, userId } = await setup();
    await store.putPromoCode({ code: "BLOG30", ...free });
    expect((await entitlementFor(deps, userId)).active).toBe(false);
    const out = await redeemPromo(deps, userId, "blog30");
    expect(kindOf(out)).toBe("free");
    expect((await entitlementFor(deps, userId)).active).toBe(true);
    const until = Date.parse((await store.bonusUntil(userId))!);
    expect(Math.round((until - Date.now()) / 86_400_000)).toBe(30);
  });

  it("is once per account, ever, across codes", async () => {
    const { store, deps, free, userId } = await setup();
    await store.putPromoCode({ code: "ONE", ...free });
    await store.putPromoCode({ code: "TWO", ...free });
    expect(kindOf(await redeemPromo(deps, userId, "ONE"))).toBe("free");
    const before = await store.bonusUntil(userId);
    expect(await redeemPromo(deps, userId, "TWO")).toEqual({ kind: "promo-already" });
    expect(await redeemPromo(deps, userId, "ONE")).toEqual({ kind: "promo-already" });
    expect(await store.bonusUntil(userId)).toBe(before);
  });

  it("refuses an unknown, an expired and a spent code, granting nothing", async () => {
    const { store, deps, free, userId } = await setup();
    const other = await store.createUser("en");
    await store.putPromoCode({ code: "OLD", ...free, expiresAt: new Date(Date.now() - 1000).toISOString() });
    await store.putPromoCode({ code: "CAP", ...free, maxRedemptions: 1 });
    expect(await redeemPromo(deps, userId, "NOPE")).toEqual({ kind: "promo-unknown" });
    expect(await redeemPromo(deps, userId, "not a code")).toEqual({ kind: "promo-unknown" });
    expect(await redeemPromo(deps, userId, "OLD")).toEqual({ kind: "promo-expired" });
    expect(kindOf(await redeemPromo(deps, other, "CAP"))).toBe("free");
    expect(await redeemPromo(deps, userId, "CAP")).toEqual({ kind: "promo-exhausted" });
    expect(await store.bonusUntil(userId)).toBeNull();
  });

  it("a discount code grants nothing and answers its percent; it can be asked again", async () => {
    const { store, deps, off, userId } = await setup();
    await store.putPromoCode({ code: "TEN", ...off });
    for (let i = 0; i < 2; i++) {
      const out = await redeemPromo(deps, userId, "ten");
      expect(out).toMatchObject({ kind: "discount", code: "TEN", percent: 10, discountCode: "RC_TEN" });
    }
    expect(await store.bonusUntil(userId)).toBeNull();
  });

  it("a trial code writes its redemption and answers its days, but grants no bonus", async () => {
    const { store, deps, trial, userId } = await setup();
    await store.putPromoCode({ code: "VAS3K", ...trial });
    const out = await redeemPromo(deps, userId, "vas3k");
    expect(out).toMatchObject({ kind: "trial", code: "VAS3K", percent: null, discountCode: null, trialDays: 90 });
    expect(await store.bonusUntil(userId)).toBeNull();
    expect((await entitlementFor(deps, userId)).active).toBe(false);
    expect((await store.promoCode("VAS3K"))!.redeemed).toBe(1);
  });

  it("a trial code is once per account and a spent one is refused", async () => {
    const { store, deps, trial, userId } = await setup();
    const other = await store.createUser("en");
    await store.putPromoCode({ code: "VAS3K", ...trial, maxRedemptions: 1 });
    expect(kindOf(await redeemPromo(deps, userId, "VAS3K"))).toBe("trial");
    expect(await redeemPromo(deps, userId, "VAS3K")).toEqual({ kind: "promo-already" });
    expect(await redeemPromo(deps, other, "VAS3K")).toEqual({ kind: "promo-exhausted" });
  });

  it("an expired discount is refused too", async () => {
    const { store, deps, off, userId } = await setup();
    await store.putPromoCode({ code: "TEN", ...off, expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect(await redeemPromo(deps, userId, "TEN")).toEqual({ kind: "promo-expired" });
  });

  // #1342: the session's account can be merged away or deleted between the request's authentication
  // and the redemption. "gone" from the store is followed ONCE through mergedInto — the code lands
  // on the survivor; a deleted account answers what a dead session gets: null, not a refusal word.
  it("a code redeemed on a merged-away account lands on the survivor, free and discount alike", async () => {
    const { store, deps, free, off, userId } = await setup();
    const other = await store.createUser("en");
    await store.putPromoCode({ code: "MOVED", ...free });
    await store.putPromoCode({ code: "TEN", ...off });
    expect(typeof (await store.mergeUsers(userId, other))).toBe("number");
    const done = await redeemPromo(deps, userId, "moved");
    expect(done).toMatchObject({ kind: "free", code: "MOVED" });
    expect((done as { profile: { profile: { user_id: string } } }).profile.profile.user_id).toBe(other);
    expect(await store.bonusUntil(other)).not.toBeNull();
    // The discount writes nothing, so its hole was the profile alone — also the survivor's.
    const ten = await redeemPromo(deps, userId, "TEN");
    expect(ten).toMatchObject({ kind: "discount", code: "TEN" });
    expect((ten as { profile: { profile: { user_id: string } } }).profile.profile.user_id).toBe(other);
  });

  it("the retry on the survivor meets the moved redemption and answers 'already'", async () => {
    const { store, deps, free, userId } = await setup();
    const other = await store.createUser("en");
    await store.putPromoCode({ code: "MOVED", ...free });
    expect(await store.redeemPromoCampaign(other, "MOVED", Date.now())).toBe("ok");
    expect(typeof (await store.mergeUsers(userId, other))).toBe("number");
    expect(await redeemPromo(deps, userId, "MOVED")).toEqual({ kind: "promo-already" });
  });

  it("a grant committed before the merge still answers the survivor's profile and releases its held messages", async () => {
    // The redeem's 'ok' committed on A; the merge landed before the profile read. The answer is
    // free on the survivor with one grant, and ITS held messages go — the release is the landed
    // account's too, not only the written one's.
    const { store, deps, free, userId } = await setup();
    const other = await store.createUser("en");
    await store.putPromoCode({ code: "MOVED", ...free });
    expect(await store.holdMessage(other, { clientId: "held-b", text: "waiting", maxActive: 3 })).not.toBe("cap");
    const redeem = store.redeemPromoCampaign.bind(store);
    const racing = {
      ...store,
      redeemPromoCampaign: async (uid: string, c: string, now: number) => {
        const out = await redeem(uid, c, now);
        if (out === "ok" && uid === userId) await store.mergeUsers(userId, other);
        return out;
      },
    };
    const out = await redeemPromo({ ...deps, store: racing }, userId, "MOVED");
    expect(out).toMatchObject({ kind: "free", code: "MOVED" });
    expect((out as { profile: { profile: { user_id: string } } }).profile.profile.user_id).toBe(other);
    expect(await store.bonusUntil(other)).not.toBeNull();          // the one grant moved with it
    expect((await store.promoCode("MOVED"))!.redeemed).toBe(1);    // counted once
    expect((await store.getHeldMessage(other, "held-b"))!.state).toBe("released");
  });

  it("releases the written account's held messages BEFORE the profile read that can fail", async () => {
    // The order is the pin: the profile read throws after the grant committed, and the held row
    // is already released — a failed read must not skip it.
    const { store, deps, free, userId } = await setup();
    await store.putPromoCode({ code: "MOVED", ...free });
    expect(await store.holdMessage(userId, { clientId: "held-a", text: "waiting", maxActive: 3 })).not.toBe("cap");
    const getProfile = store.getProfile.bind(store);
    const failing = {
      ...store,
      getProfile: async (uid: string) => {
        if (uid === userId) throw new Error("profile read failed");
        return getProfile(uid);
      },
    };
    await expect(redeemPromo({ ...deps, store: failing }, userId, "MOVED")).rejects.toThrow("profile read failed");
    expect((await store.getHeldMessage(userId, "held-a"))!.state).toBe("released");
  });

  it("a sponsor code on a merged-away account lands on the survivor", async () => {
    // #1412: the sponsor branch follows mergedInto once, as the campaign branch does.
    const { store, deps, userId } = await setup();
    const other = await store.createUser("en");
    await store.issueSponsorCode({ sponsorId: "s-merge", login: "history", days: 7, code: "SPN7" });
    expect(typeof (await store.mergeUsers(userId, other))).toBe("number");
    const out = await redeemPromo(deps, userId, "SPN7");
    expect(out).toMatchObject({ kind: "free", code: "SPN7" });
    expect((out as { profile: { profile: { user_id: string } } }).profile.profile.user_id).toBe(other);
    expect(await store.bonusUntil(other)).not.toBeNull();
  });

  it("a sponsor grant committed before the merge still answers the survivor's profile", async () => {
    // The redeem's 'ok' spent the code on A and credited A; the merge landed before the profile
    // read. The answer is free on the survivor, and the merge carried the days to it.
    const { store, deps, userId } = await setup();
    const other = await store.createUser("en");
    await store.issueSponsorCode({ sponsorId: "s-race", login: "history", days: 7, code: "SPN8" });
    const redeem = store.redeemSponsorCode.bind(store);
    const racing = {
      ...store,
      redeemSponsorCode: async (uid: string, c: string, now: number) => {
        const out = await redeem(uid, c, now);
        if (out === "ok" && uid === userId) await store.mergeUsers(userId, other);
        return out;
      },
    };
    const out = await redeemPromo({ ...deps, store: racing }, userId, "SPN8");
    expect(out).toMatchObject({ kind: "free", code: "SPN8" });
    expect((out as { profile: { profile: { user_id: string } } }).profile.profile.user_id).toBe(other);
    expect(await store.bonusUntil(other)).not.toBeNull();
  });

  it("a sponsor code on a deleted — not merged — account answers null and stays unspent", async () => {
    const { store, deps, userId } = await setup();
    await store.issueSponsorCode({ sponsorId: "s-gone", login: "history", days: 7, code: "SPN9" });
    await store.deleteUser(userId);
    expect(await redeemPromo(deps, userId, "SPN9")).toBeNull();
    expect((await store.sponsorCodes()).find((r) => r.code === "SPN9")!.redeemedAt).toBeNull();
  });

  it("a sponsor code releases before the profile read too — the same order in both branches", async () => {
    const { store, deps, userId } = await setup();
    await store.issueSponsorCode({ sponsorId: "s1", login: "history", days: 7, code: "SPONSOR7" });
    expect(await store.holdMessage(userId, { clientId: "held-s", text: "waiting", maxActive: 3 })).not.toBe("cap");
    const getProfile = store.getProfile.bind(store);
    const failing = {
      ...store,
      getProfile: async (uid: string) => {
        if (uid === userId) throw new Error("profile read failed");
        return getProfile(uid);
      },
    };
    await expect(redeemPromo({ ...deps, store: failing }, userId, "SPONSOR7")).rejects.toThrow("profile read failed");
    expect((await store.getHeldMessage(userId, "held-s"))!.state).toBe("released");
  });

  it("a deleted — not merged — account answers null: the dead-session answer, for every kind", async () => {
    const { store, deps, free, off, userId } = await setup();
    await store.putPromoCode({ code: "GONE", ...free });
    await store.putPromoCode({ code: "TEN", ...off });
    await store.deleteUser(userId);
    expect(await redeemPromo(deps, userId, "GONE")).toBeNull();
    expect(await redeemPromo(deps, userId, "TEN")).toBeNull();
  });
});

describe("checkoutPromo", () => {
  it("resolves a live discount code to the RevenueCat code, and nothing for a free, expired or unknown one", async () => {
    const { store, deps, free, off } = await setup();
    await store.putPromoCode({ code: "TEN", ...off });
    await store.putPromoCode({ code: "FREE", ...free });
    await store.putPromoCode({ code: "OLD", ...off, expiresAt: new Date(Date.now() - 1000).toISOString() });
    expect(await checkoutPromo(deps, "ten")).toEqual({ kind: "discount", discountCode: "RC_TEN", percent: 10 });
    for (const c of ["FREE", "OLD", "NOPE", null, "x y"]) expect(await checkoutPromo(deps, c)).toBeNull();
  });

  it("resolves a live trial code to its checkout link and days — only for the account that redeemed it", async () => {
    const { store, deps, trial, userId } = await setup();
    const other = await store.createUser("en");
    await store.putPromoCode({ code: "VAS3K", ...trial });
    await store.putPromoCode({ code: "OLDTRIAL", ...trial, expiresAt: new Date(Date.now() - 1000).toISOString() });
    // Unredeemed: the cap in promo_redemptions would count nothing, so the link is not honoured.
    expect(await checkoutPromo(deps, "vas3k", userId)).toBeNull();
    expect(await checkoutPromo(deps, "vas3k")).toBeNull();
    await redeemPromo(deps, userId, "VAS3K");
    expect(await checkoutPromo(deps, "vas3k", userId)).toEqual({ kind: "trial", checkoutUrl: trial.checkoutUrl, days: 90 });
    // Another account, same code: no redemption of its own, no trial link.
    expect(await checkoutPromo(deps, "VAS3K", other)).toBeNull();
    expect(await checkoutPromo(deps, "OLDTRIAL", userId)).toBeNull();
  });
});
