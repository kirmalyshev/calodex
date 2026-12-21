import { describe, expect, it } from "bun:test";
import { configDefaults } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { logMail } from "../mail/log.ts";
import { fakePush } from "../push/fake.ts";
import { memoryStore } from "../store.memory.ts";
import type { AdServicesAnswer } from "../adservices.ts";
import { fakeAnalytics } from "../analytics/fake.ts";
import { attributeInstall, reaskPendingAttributions, type EngineDeps } from "./index.ts";

function setup(answers: AdServicesAnswer[]) {
  const store = memoryStore();
  const calls: string[] = [];
  const deps: EngineDeps = {
    store, config: configDefaults(), llm: demoPorts(), push: fakePush(), mail: logMail(),
    adServices: async (token) => { calls.push(token); return answers.shift() ?? { kind: "unavailable" }; },
  };
  return { store, deps, calls };
}
const user = async (store: ReturnType<typeof memoryStore>) => (await store.upsertDeviceUser(crypto.randomUUID(), "en")).userId;

describe("attributeInstall", () => {
  it("stores an Apple Search Ads attribution, and asks Apple nothing once it has one", async () => {
    const { store, deps, calls } = setup([{ kind: "attribution", attributed: true, campaignId: "11", adGroupId: "22", keywordId: "33" }]);
    const u = await user(store);
    expect(await attributeInstall(deps, u, "tok")).toBe("resolved");
    expect(await store.acquisitionOf(u)).toEqual({ source: "apple_search_ads", campaign: "11", adGroup: "22", keyword: "33", via: "adservices" });
    expect(await attributeInstall(deps, u, "tok")).toBe("resolved");
    expect(calls).toEqual(["tok"]);
  });

  it("stores an organic install", async () => {
    const { store, deps } = setup([{ kind: "attribution", attributed: false, campaignId: null, adGroupId: null, keywordId: null }]);
    const u = await user(store);
    expect(await attributeInstall(deps, u, "tok")).toBe("resolved");
    expect(await store.acquisitionOf(u)).toEqual({ source: "organic", campaign: null, adGroup: null, keyword: null, via: "adservices" });
  });

  it("replaces RevenueCat's copy with Apple's answer", async () => {
    const { store, deps } = setup([{ kind: "attribution", attributed: false, campaignId: null, adGroupId: null, keywordId: null }]);
    const u = await user(store);
    await store.putAcquisition(u, { source: "apple_search_ads", campaign: "x", adGroup: null, keyword: null, via: "revenuecat" });
    expect(await attributeInstall(deps, u, "tok")).toBe("resolved");
    expect((await store.acquisitionOf(u))?.via).toBe("adservices");
  });

  it("passes pending, invalid and unavailable through without writing an acquisition", async () => {
    const { store, deps } = setup([{ kind: "pending" }, { kind: "invalid" }, { kind: "unavailable" }]);
    const u = await user(store);
    expect(await attributeInstall(deps, u, "tok")).toBe("pending");
    expect(await attributeInstall(deps, u, "tok")).toBe("invalid");
    expect(await attributeInstall(deps, u, "tok")).toBe("unavailable");
    expect(await store.acquisitionOf(u)).toBeNull();
  });

  it("answers unavailable when no AdServices port is wired", async () => {
    const { store, deps } = setup([]);
    const u = await user(store);
    const { adServices: _, ...unwired } = deps;
    expect(await attributeInstall(unwired, u, "tok")).toBe("unavailable");
  });

  it("keeps a pending token server-side, resolves it later, and stores Apple's answer", async () => {
    const { store, deps, calls } = setup([
      { kind: "pending" },
      { kind: "attribution", attributed: true, campaignId: "11", adGroupId: "22", keywordId: "33" },
    ]);
    const u = await user(store);
    expect(await attributeInstall(deps, u, "tok")).toBe("pending");
    const [held] = await store.pendingAttributionsOf(u);
    expect(held).toMatchObject({ status: "pending", token: "tok" });

    const out = await reaskPendingAttributions(deps, held!.nextAttemptAt);
    expect(out).toMatchObject({ claimed: 1, resolved: 1 });
    expect(await store.acquisitionOf(u)).toEqual({
      source: "apple_search_ads", campaign: "11", adGroup: "22", keyword: "33", via: "adservices",
    });
    const [done] = await store.pendingAttributionsOf(u);
    expect(done).toMatchObject({ status: "resolved", token: null });
    expect(calls).toEqual(["tok", "tok"]);
  });

  it("keeps an unavailable answer server-side for the backoff runner too", async () => {
    const { store, deps } = setup([{ kind: "unavailable" }]);
    const u = await user(store);
    expect(await attributeInstall(deps, u, "tok")).toBe("unavailable");
    expect((await store.pendingAttributionsOf(u))[0]).toMatchObject({ status: "pending", token: "tok" });
  });

  it("backs a still-pending row off, does not ask before its time, and resolves the later attempt", async () => {
    const { store, deps, calls } = setup([
      { kind: "pending" }, { kind: "unavailable" },
      { kind: "attribution", attributed: false, campaignId: null, adGroupId: null, keywordId: null },
    ]);
    const u = await user(store);
    expect(await attributeInstall(deps, u, "tok")).toBe("pending");
    const [held] = await store.pendingAttributionsOf(u);

    const first = await reaskPendingAttributions(deps, held!.nextAttemptAt);
    expect(first).toMatchObject({ claimed: 1, retried: 1 });
    const [waiting] = await store.pendingAttributionsOf(u);
    expect(waiting).toMatchObject({ status: "pending", attempts: 1, token: "tok" });
    expect(waiting!.nextAttemptAt).toBeGreaterThan(held!.nextAttemptAt);
    expect(await reaskPendingAttributions(deps, held!.nextAttemptAt + 1_000)).toMatchObject({ claimed: 0 });
    expect(calls).toEqual(["tok", "tok"]);

    const second = await reaskPendingAttributions(deps, waiting!.nextAttemptAt);
    expect(second).toMatchObject({ claimed: 1, resolved: 1 });
    expect((await store.pendingAttributionsOf(u))[0]).toMatchObject({ status: "resolved", token: null });
    expect((await store.acquisitionOf(u))).toMatchObject({ source: "organic", via: "adservices" });
  });

  it("erases the held token as soon as the requesting call itself resolves or invalidates it", async () => {
    const { store, deps } = setup([
      { kind: "pending" }, { kind: "invalid" }, { kind: "pending" },
      { kind: "attribution", attributed: false, campaignId: null, adGroupId: null, keywordId: null },
    ]);
    const u = await user(store);
    expect(await attributeInstall(deps, u, "tok-invalid")).toBe("pending");
    expect(await attributeInstall(deps, u, "tok-invalid")).toBe("invalid");
    expect((await store.pendingAttributionsOf(u))[0]).toMatchObject({ status: "invalid", token: null });

    expect(await attributeInstall(deps, u, "tok-resolved")).toBe("pending");
    expect(await attributeInstall(deps, u, "tok-resolved")).toBe("resolved");
    expect((await store.pendingAttributionsOf(u))[1]).toMatchObject({ status: "resolved", token: null });
  });

  it("invalidates a pending token without storing an acquisition, and erases the token", async () => {
    const { store, deps } = setup([{ kind: "pending" }, { kind: "invalid" }]);
    const u = await user(store);
    expect(await attributeInstall(deps, u, "tok")).toBe("pending");
    const [held] = await store.pendingAttributionsOf(u);

    const out = await reaskPendingAttributions(deps, held!.nextAttemptAt);
    expect(out).toMatchObject({ claimed: 1, invalid: 1 });
    expect(await store.acquisitionOf(u)).toBeNull();
    expect((await store.pendingAttributionsOf(u))[0]).toMatchObject({ status: "invalid", token: null });
  });

  it("expires a pending token without asking Apple again, and erases the token", async () => {
    const { store, deps, calls } = setup([{ kind: "pending" }]);
    const u = await user(store);
    expect(await attributeInstall(deps, u, "tok")).toBe("pending");

    const out = await reaskPendingAttributions(deps, Date.now() + 25 * 60 * 60 * 1000);
    expect(out).toMatchObject({ claimed: 1, expired: 1 });
    expect(calls).toEqual(["tok"]);
    expect((await store.pendingAttributionsOf(u))[0]).toMatchObject({ status: "expired", token: null });
  });

  it("never re-asks Apple for an account already resolved, and clears the held token", async () => {
    const { store, deps, calls } = setup([{ kind: "pending" }]);
    const u = await user(store);
    expect(await attributeInstall(deps, u, "tok")).toBe("pending");
    await store.putAcquisition(u, { source: "organic", campaign: null, adGroup: null, keyword: null, via: "adservices" });

    const out = await reaskPendingAttributions(deps, Date.now() + 60_000);
    expect(out).toMatchObject({ claimed: 1, resolved: 1 });
    expect(calls).toEqual(["tok"]);
    expect((await store.pendingAttributionsOf(u))[0]).toMatchObject({ status: "resolved", token: null });
  });
});

describe("the analytics person learns the attribution (calodex_app#4886)", () => {
  const paid: AdServicesAnswer = { kind: "attribution", attributed: true, campaignId: "11", adGroupId: "22", keywordId: "33" };
  const person = { acq_source: "apple_search_ads", acq_campaign: "11", acq_adgroup: "22", acq_keyword: "33", referrer: null };

  it("when Apple answers the app's own request", async () => {
    const { store, deps } = setup([paid]);
    const analytics = fakeAnalytics();
    const u = await user(store);
    await attributeInstall({ ...deps, analytics }, u, "tok");
    expect(analytics.persons).toEqual([{ userId: u, props: person }]);
  });

  it("when the server's own re-ask resolves it after the app has closed", async () => {
    const { store, deps } = setup([{ kind: "pending" }, paid]);
    const analytics = fakeAnalytics();
    const u = await user(store);
    await attributeInstall({ ...deps, analytics }, u, "tok");
    expect(analytics.persons).toEqual([]);
    const [held] = await store.pendingAttributionsOf(u);
    await reaskPendingAttributions({ ...deps, analytics }, held!.nextAttemptAt);
    expect(analytics.persons).toEqual([{ userId: u, props: person }]);
  });

  it("clears a campaign Apple's answer says was not one", async () => {
    const { store, deps } = setup([{ kind: "attribution", attributed: false, campaignId: null, adGroupId: null, keywordId: null }]);
    const analytics = fakeAnalytics();
    const u = await user(store);
    await store.putAcquisition(u, { source: "apple_search_ads", campaign: "x", adGroup: null, keyword: null, via: "revenuecat" });
    await attributeInstall({ ...deps, analytics }, u, "tok");
    expect(analytics.persons).toEqual([{ userId: u, props: { acq_source: "organic", acq_campaign: null, acq_adgroup: null, acq_keyword: null, referrer: null } }]);
  });

  it("never fails the attribution when the sink throws", async () => {
    const { store, deps } = setup([paid]);
    const u = await user(store);
    const analytics = { ...fakeAnalytics(), setPerson: () => { throw new Error("down"); } };
    expect(await attributeInstall({ ...deps, analytics }, u, "tok")).toBe("resolved");
    expect((await store.acquisitionOf(u))?.campaign).toBe("11");
  });
});
