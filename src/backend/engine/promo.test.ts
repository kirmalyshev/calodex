// The New Year promotion window (ieat-app#3604): live = the admin's switch on AND a complete
// config AND from <= now < until. Everything else is no promotion, and while one is live the exit
// offer is suppressed on both platforms without the stored switches being written.

import { describe, expect, it } from "bun:test";
import { configDefaults, type PromoConfig, type WebPaywallConfig } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { logMail } from "../mail/log.ts";
import { fakePush } from "../push/fake.ts";
import { memoryStore } from "../store.memory.ts";
import { patchProfile, profileView, promoOf, promoWindow, type EngineDeps } from "./index.ts";

const PROMO: PromoConfig = {
  from: "2026-12-26T00:00:00.000Z",
  until: "2027-01-08T00:00:00.000Z",
  percent: 40,
  trialDays: 7,
  iosCode: "NEWYEAR",
  iosOffer: "newyear-v2",
  iosLegacyCode: "",
  iosLegacyExcludedCountries: ["my"],
  webCheckoutUrl: "https://pay.rev.cat/ny/{userId}",
  webPrice: 23.99,
  skipTrialStep: true,
};

const at = (iso: string) => new Date(iso);

describe("promoWindow", () => {
  const inside = at("2027-01-01T12:00:00.000Z");

  it("is the promotion while armed and inside [from, until)", () => {
    expect(promoWindow(PROMO, true, inside)).toEqual({
      id: "newyear", percent: 40, trialDays: 7, endsAt: "2027-01-08T00:00:00.000Z", iosCode: null, iosOffer: { code: "NEWYEAR", offer: "newyear-v2" }, skipTrialStep: true,
    });
    // `from` is inclusive.
    expect(promoWindow(PROMO, true, at(PROMO.from))).not.toBeNull();
  });

  it("is null before the window opens and from the instant it closes", () => {
    expect(promoWindow(PROMO, true, at("2026-12-25T23:59:59.999Z"))).toBeNull();
    expect(promoWindow(PROMO, true, at(PROMO.until))).toBeNull();
    expect(promoWindow(PROMO, true, at("2027-02-01T00:00:00.000Z"))).toBeNull();
  });

  it("is null while the admin's switch is off, whatever the dates", () => {
    expect(promoWindow(PROMO, false, inside)).toBeNull();
  });

  it("is null with no promotion configured", () => {
    expect(promoWindow(null, true, inside)).toBeNull();
  });

  it("carries the operator's try-for-free-step flag to every client", () => {
    expect(promoWindow({ ...PROMO, skipTrialStep: false }, true, inside)?.skipTrialStep).toBe(false);
  });

  it("sends no iOS offer when none is configured, never an empty string", () => {
    expect(promoWindow({ ...PROMO, iosCode: "", iosOffer: "" }, true, inside)?.iosOffer).toBeNull();
  });

  // calodex_app#4906: a build that reads `iosCode` shows its compiled-in price, so it may only ever
  // get a code of the offer that list came from.
  it("never sends the current offer's code in the field older builds read", () => {
    expect(promoWindow(PROMO, true, inside, "de")?.iosCode).toBeNull();
    expect(promoWindow({ ...PROMO, iosLegacyCode: "OLDCODE" }, true, inside, "de")).toMatchObject({
      iosCode: "OLDCODE", iosOffer: { code: "NEWYEAR", offer: "newyear-v2" } });
  });

  it("sends the older builds' code to nobody in an excluded country, nor to an account whose country is unknown", () => {
    const legacy = { ...PROMO, iosLegacyCode: "OLDCODE" };
    for (const country of ["my", "MY", null, undefined, "", "other", "Malaysia"]) {
      const promo = promoWindow(legacy, true, inside, country);
      expect(promo?.iosCode).toBeNull();
      expect(promo?.iosOffer).toEqual({ code: "NEWYEAR", offer: "newyear-v2" });
    }
  });

  it("sends the older builds' code to every account once no country is excluded", () => {
    const legacy = { ...PROMO, iosLegacyCode: "OLDCODE", iosLegacyExcludedCountries: [] };
    for (const country of ["my", "de", null]) expect(promoWindow(legacy, true, inside, country)?.iosCode).toBe("OLDCODE");
  });
});

const PAYWALL: WebPaywallConfig = {
  ...configDefaults().webPaywall,
  yearlyCheckoutUrl: "https://pay.rev.cat/y/{userId}", yearlyPrice: 39.99, currency: "EUR",
  exitOfferCheckoutUrl: "https://pay.rev.cat/u/{userId}", exitOfferPrice: 23.99, exitOfferRegularPrice: 39.99,
};

/** A window around the real clock, since `profileView` reads `new Date()`. */
const liveNow = (): PromoConfig => ({
  ...PROMO,
  from: new Date(Date.now() - 3_600_000).toISOString(),
  until: new Date(Date.now() + 3_600_000).toISOString(),
});

const mount = (promoNewYear: PromoConfig | null) => {
  const store = memoryStore();
  const deps: EngineDeps = {
    store,
    config: { ...configDefaults(), port: 0, databaseUrl: "memory://test", llmProvider: "demo", llmModel: "demo", llmApiKey: "unused",
      webPaywall: PAYWALL, promoNewYear },
    llm: demoPorts(), push: fakePush(), mail: logMail(),
  };
  return { store, deps };
};
const account = async (store: ReturnType<typeof memoryStore>) =>
  (await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en")).userId;
const admin = crypto.randomUUID();

describe("promoOf", () => {
  it("reads the admin's switch, which ships OFF", async () => {
    const { store, deps } = mount(PROMO);
    const inside = at("2027-01-01T12:00:00.000Z");
    expect(await promoOf(deps, inside)).toBeNull();
    await store.setSwitch("paywall.promo.newyear", true, admin);
    expect((await promoOf(deps, inside))?.percent).toBe(40);
  });
});

describe("ProfileResponse.promo and the exit offer it suppresses", () => {
  it("is null and leaves the exit offer alone outside a live promotion", async () => {
    const { store, deps } = mount(liveNow());
    const u = await account(store);
    await store.setSwitch("paywall.exit-offer.ios", true, admin);
    await store.setSwitch("paywall.exit-offer.web", true, admin);
    const view = (await profileView(deps, u))!;
    expect(view.promo).toBeNull();
    expect(view.exitOfferEnabled).toEqual({ ios: true, web: true });
    expect(view.paywall.exitOffer).not.toBeNull();
    expect(view.paywall.promoCheckoutUrl).toBeNull();
  });

  it("reads the account's own country for the older builds' code, on a read and on the write that changes it", async () => {
    const { store, deps } = mount({ ...liveNow(), iosLegacyCode: "OLDCODE" });
    const u = await account(store);
    await store.setSwitch("paywall.promo.newyear", true, admin);
    await store.patchProfile(u, { country: "de" });
    expect((await profileView(deps, u))!.promo?.iosCode).toBe("OLDCODE");
    const moved = await patchProfile(deps, u, { country: "my" });
    if (!moved?.ok) throw new Error("the country write was refused");
    expect(moved.view.promo).toMatchObject({ id: "newyear", iosCode: null });
    expect((await profileView(deps, u))!.promo?.iosCode).toBeNull();
  });

  it("sends the promotion, its checkout and no exit offer while it is live — and writes no switch", async () => {
    const { store, deps } = mount(liveNow());
    const u = await account(store);
    await store.setSwitch("paywall.exit-offer.ios", true, admin);
    await store.setSwitch("paywall.exit-offer.web", true, admin);
    await store.setSwitch("paywall.promo.newyear", true, admin);
    const view = (await profileView(deps, u))!;
    expect(view.promo).toMatchObject({ id: "newyear", percent: 40, trialDays: 7, iosCode: null, iosOffer: { code: "NEWYEAR", offer: "newyear-v2" } });
    expect(view.exitOfferEnabled).toEqual({ ios: false, web: false });
    expect(view.paywall.exitOffer).toBeNull();
    expect(view.paywall.promoCheckoutUrl).toBe(`https://pay.rev.cat/ny/${u}`);
    // Suppressed on the response, not in the store: switching the promotion off restores the offer.
    expect(await store.switchEnabled("paywall.exit-offer.ios")).toBe(true);
    expect(await store.switchEnabled("paywall.exit-offer.web")).toBe(true);
  });

  // calodex_app#4906: with no web checkout the web cannot sell the promotion, so its exit offer stays.
  it("keeps the web exit offer, never the iOS one, while live with no web checkout for the promotion", async () => {
    const { store, deps } = mount({ ...liveNow(), webCheckoutUrl: "", webPrice: 0 });
    const u = await account(store);
    await store.setSwitch("paywall.promo.newyear", true, admin);
    await store.setSwitch("paywall.exit-offer.ios", true, admin);
    // The admin's own switch still decides: off stays off.
    expect((await profileView(deps, u))!.exitOfferEnabled).toEqual({ ios: false, web: false });
    await store.setSwitch("paywall.exit-offer.web", true, admin);
    const view = (await profileView(deps, u))!;
    expect(view.promo).not.toBeNull();
    expect(view.paywall.promoCheckoutUrl).toBeNull();
    expect(view.exitOfferEnabled).toEqual({ ios: false, web: true });
    expect(view.paywall.exitOffer).not.toBeNull();
  });

  it("is on the edit-profile answer too", async () => {
    const { store, deps } = mount(liveNow());
    const u = await account(store);
    await store.setSwitch("paywall.exit-offer.web", true, admin);
    await store.setSwitch("paywall.promo.newyear", true, admin);
    const out = await patchProfile(deps, u, { lang: "en" });
    expect(out?.ok).toBe(true);
    if (!out?.ok) return;
    expect(out.view.promo?.id).toBe("newyear");
    expect(out.view.exitOfferEnabled.web).toBe(false);
    expect(out.view.paywall.exitOffer).toBeNull();
  });
});

// ieat-app#3606: the web paywall's promotion figures — the promotion's yearly price and its
// per-month spread, formatted like every other price — sent only while the web can sell it.
describe("WebPaywall.promoYearly", () => {
  const live = async (promo: PromoConfig, armed = true) => {
    const { store, deps } = mount(promo);
    const u = await account(store);
    if (armed) await store.setSwitch("paywall.promo.newyear", true, admin);
    return (await profileView(deps, u))!.paywall.promoYearly;
  };

  it("is the promotion's price, per month and percent while it is live", async () => {
    expect(await live(liveNow())).toEqual({ price: "€23.99", pricePerMonth: "€2.00", percent: 40 });
  });

  it("is null while the promotion is not live", async () => {
    expect(await live(liveNow(), false)).toBeNull();
  });

  it("is null with no web price, no web checkout, or no yearly plan to strike through", async () => {
    expect(await live({ ...liveNow(), webPrice: 0 })).toBeNull();
    expect(await live({ ...liveNow(), webCheckoutUrl: "" })).toBeNull();
    const { store, deps } = mount(liveNow());
    deps.config.webPaywall = { ...PAYWALL, yearlyCheckoutUrl: "" };
    const u = await account(store);
    await store.setSwitch("paywall.promo.newyear", true, admin);
    expect((await profileView(deps, u))!.paywall.promoYearly).toBeNull();
  });
});
