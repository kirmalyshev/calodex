import { describe, expect, it } from "bun:test";
import {
  CHANNEL_HEADER, DISTRIBUTION_CHANNELS, parseChannel,
  MAX_HEALTH_DAYS_PER_BATCH, MAX_ITEM_NAME, MAX_MEAL_AMOUNT, MAX_MEAL_ITEMS, healthDayBatches,
  healthDaysFrom, healthSyncLanded, isEditMealRequest, isMealCardBasis, isMealCardNameFlag, isPushOpenRequest, isRedateMealRequest, mealCardQuery, pushOpenFrom, ROUTES, webPushSubscription,
} from "./contract.ts";
import { emptyHealthDay } from "./health.ts";

// The manual edit's body is the one place a client sends numbers the thread then repeats as Calodex's
// sentence. A shape check at the boundary keeps "Updated — NaN kcal" out of a permanent line.

describe("mealCardQuery", () => {
  const sent = (text: string): string => new URLSearchParams(mealCardQuery("post", "portion", false, { text })).get("text") ?? "";

  it("clamps by grapheme and never splits one", () => {
    expect(sent(`${"x".repeat(79)}🍣`)).toBe(`${"x".repeat(79)}🍣`);
    expect(sent(`${"x".repeat(80)}🍣`)).toBe("x".repeat(80));
    for (const cluster of ["👨‍👩‍👧", "🇩🇪", "👍🏽", "e\u0301"]) expect(sent(`${"x".repeat(79)}${cluster}`)).toBe("x".repeat(79));
  });

  it("drops noncharacters and lone surrogates", () => {
    expect(sent("a\uFFFEb\uFFFF\uFDD0\uD800c")).toBe("abc");
  });

  it("serializes the share-card query once: the default portion basis is absent and the name is opt-in", () => {
    expect(mealCardQuery("story")).toBe("format=story");
    expect(mealCardQuery("story", "portion", false)).toBe("format=story");
    expect(mealCardQuery("post", "whole", false)).toBe("format=post&basis=whole");
    expect(mealCardQuery("post", "per100g", true)).toBe("format=post&basis=per100g&name=1");
    expect(mealCardQuery("story", "portion", true)).toBe("format=story&name=1");
    expect(mealCardQuery("story", "portion", false, { frame: true, kcal: true, text: "" })).toBe("format=story");
    expect(mealCardQuery("post", "portion", false, { frame: false, kcal: false })).toBe("format=post&frame=0&kcal=0");
    expect(mealCardQuery("post", "portion", false, { text: "  Sunday \n plate & more  " })).toBe("format=post&text=Sunday%20plate%20%26%20more");
    expect(mealCardQuery("post", "portion", false, { text: "x".repeat(200) })).toBe(`format=post&text=${"x".repeat(80)}`);
  });
});

describe("isMealCardBasis", () => {
  it("accepts the portions bases the share card can render", () => {
    expect(isMealCardBasis("portion")).toBe(true);
    expect(isMealCardBasis("whole")).toBe(true);
    expect(isMealCardBasis("per100g")).toBe(true);
    expect(isMealCardBasis("one")).toBe(false);
    expect(isMealCardBasis("")).toBe(false);
  });
});

describe("isMealCardNameFlag", () => {
  it("accepts only the share-card switch's two query values", () => {
    expect(isMealCardNameFlag("0")).toBe(true);
    expect(isMealCardNameFlag("1")).toBe(true);
    expect(isMealCardNameFlag("true")).toBe(false);
    expect(isMealCardNameFlag("2")).toBe(false);
    expect(isMealCardNameFlag("")).toBe(false);
  });
});

describe("isEditMealRequest", () => {
  it("accepts finite non-negative numbers and well-formed items, each optional", () => {
    expect(isEditMealRequest({})).toBe(true);
    expect(isEditMealRequest({ kcal: 320, protein_g: 0 })).toBe(true);
    expect(isEditMealRequest({ items: [{ name: "egg", grams: 50 }] })).toBe(true);
  });


  it("refuses anything that is not a number where a number belongs", () => {
    expect(isEditMealRequest({ kcal: "abc" })).toBe(false);
    expect(isEditMealRequest({ sodium_mg: Number.NaN })).toBe(false);
    expect(isEditMealRequest({ fat_g: -1 })).toBe(false);
    // A ceiling too: the number ends up in a verdict and in a stored sentence.
    expect(isEditMealRequest({ kcal: MAX_MEAL_AMOUNT + 1 })).toBe(false);
    expect(isEditMealRequest({ items: [{ name: "egg", grams: MAX_MEAL_AMOUNT + 1 }] })).toBe(false);
    expect(isEditMealRequest({ kcal: MAX_MEAL_AMOUNT })).toBe(true);
    expect(isEditMealRequest({ items: "egg" })).toBe(false);
    expect(isEditMealRequest({ items: [{ grams: 50 }] })).toBe(false);
    // An item's own numbers render on the card and rescale on edit: the same rule as the totals.
    expect(isEditMealRequest({ items: [{ name: "egg", grams: -50 }] })).toBe(false);
    expect(isEditMealRequest({ items: [{ name: "egg", grams: 50, kcal: "boom" }] })).toBe(false);
    expect(isEditMealRequest({ items: [{ name: "egg", grams: 50, kcal_per_100g: -1 }] })).toBe(false);
    expect(isEditMealRequest({ items: [{ name: "egg", grams: 50, name_en: 7 }] })).toBe(false);
    expect(isEditMealRequest({ items: [{ name: "egg", grams: 50, name_en: "egg", kcal: 78, kcal_per_100g: 155 }] })).toBe(true);
    expect(isEditMealRequest(null)).toBe(false);
    // Bounded like every other client string: an item's name reaches every later prompt that day.
    expect(isEditMealRequest({ items: Array.from({ length: MAX_MEAL_ITEMS + 1 }, () => ({ name: "egg", grams: 1 })) })).toBe(false);
    expect(isEditMealRequest({ items: [{ name: "x".repeat(MAX_ITEM_NAME + 1), grams: 1 }] })).toBe(false);
    expect(isEditMealRequest({ items: [{ name: "egg", grams: 1, name_en: "x".repeat(MAX_ITEM_NAME + 1) }] })).toBe(false);
    expect(isEditMealRequest({ items: [{ name: "x".repeat(MAX_ITEM_NAME), grams: 1 }] })).toBe(true);
    // An item is stored as given, so a key nobody declared is a body of any size that passes every bound.
    expect(isEditMealRequest({ items: [{ name: "egg", grams: 1, junk: "x" }] })).toBe(false);
    expect(isEditMealRequest([])).toBe(false);
  });

  it("accepts a whole-number portions count by itself, and refuses every other shape", () => {
    expect(isEditMealRequest({ portions: 4 })).toBe(true);
    expect(isEditMealRequest({ portions: 1 })).toBe(true);
    expect(isEditMealRequest({ portions: 0 })).toBe(false);
    expect(isEditMealRequest({ portions: 1.5 })).toBe(false);
    expect(isEditMealRequest({ portions: 21 })).toBe(false);
    expect(isEditMealRequest({ portions: Number.NaN })).toBe(false);
    expect(isEditMealRequest({ portions: 4, kcal: 500 })).toBe(false);
    expect(isEditMealRequest({ portions: 4, items: [{ name: "rice", grams: 100 }] })).toBe(false);
  });
});

// The first sync reads years of history off the phone, and the route takes at most
// MAX_HEALTH_DAYS_PER_BATCH days per request. The split is here, tested, rather than a loop in
// the app the tests cannot reach.
describe("healthDayBatches", () => {
  const days = (n: number) => Array.from({ length: n }, (_, i) => emptyHealthDay(`2026-01-${String((i % 28) + 1).padStart(2, "0")}`));

  it("sends a small batch as one request", () => {
    expect(healthDayBatches(days(3)).map((b) => b.length)).toEqual([3]);
    expect(healthDayBatches([])).toEqual([]);
  });

  it("splits at the contract's cap and keeps every day exactly once, in order", () => {
    const all = days(MAX_HEALTH_DAYS_PER_BATCH * 2 + 1);
    const out = healthDayBatches(all);
    expect(out.map((b) => b.length)).toEqual([MAX_HEALTH_DAYS_PER_BATCH, MAX_HEALTH_DAYS_PER_BATCH, 1]);
    expect(out.flat()).toEqual(all);
  });
});

// Whether the phone's wide first sync may stop being wide. Here, tested, because the app's
// workspace has no test runner.
describe("healthSyncLanded", () => {
  const day = (date: string) => ({ ...emptyHealthDay(date), steps: 1 });
  const read = [day("2026-09-10"), day("2026-09-09"), day("2021-09-10")];

  it("is every day of the window, not any day: the midnight race drops ONE", () => {
    expect(healthSyncLanded(read, "2021-09-10", 3)).toBe(true);
    expect(healthSyncLanded(read, "2021-09-10", 2)).toBe(false);
  });

  it("does not count a day from before the window, which the server never keeps", () => {
    const withEdge = [...read, day("2021-09-09")];
    expect(healthSyncLanded(withEdge, "2021-09-10", 3)).toBe(true);
  });

  it("is AT LEAST the window: a server whose day has not turned yet may keep one more (#558)", () => {
    const withEdge = [...read, day("2021-09-09")];
    expect(healthSyncLanded(withEdge, "2021-09-10", 4)).toBe(true);
  });
});

// What the phone sends is the window it read. A day before it comes from a sample overlapping the
// window's first midnight, and carries that sample and nothing else.
describe("healthDaysFrom", () => {
  it("drops every day before the window and keeps the rest, in order", () => {
    const d = (date: string) => ({ ...emptyHealthDay(date), steps: 1 });
    const days = [d("2026-09-10"), d("2026-09-04"), d("2026-09-03")];
    expect(healthDaysFrom(days, "2026-09-04").map((x) => x.date)).toEqual(["2026-09-10", "2026-09-04"]);
  });
});

// The move's body is a bare offset — the engine clamps it to the router's own bound, so the shape
// check is only that a number arrived. A client never sends a `YYYY-MM-DD` here.
describe("isRedateMealRequest", () => {
  it("takes a finite offset and nothing else (#150)", () => {
    expect(isRedateMealRequest({ dayOffset: 1 })).toBe(true);
    expect(isRedateMealRequest({ dayOffset: 0 })).toBe(true);
    expect(isRedateMealRequest({ dayOffset: "yesterday" })).toBe(false);
    expect(isRedateMealRequest({ dayOffset: Number.NaN })).toBe(false);
    expect(isRedateMealRequest({})).toBe(false);
    expect(isRedateMealRequest("2026-09-26")).toBe(false);
  });
});

// The open is reported by the phone about a push it received, so the body is only a shape check:
// whose id it is gets decided server-side against send_log, never here.
describe("isPushOpenRequest", () => {
  it("accepts a sendId with no action, a tap, or a reply", () => {
    expect(isPushOpenRequest({ sendId: "abc-123" })).toBe(true);
    expect(isPushOpenRequest({ sendId: "abc-123", action: "tap" })).toBe(true);
    expect(isPushOpenRequest({ sendId: "abc-123", action: "reply" })).toBe(true);
  });

  it("refuses a missing, empty, over-long or non-string sendId, and an unknown action", () => {
    expect(isPushOpenRequest(null)).toBe(false);
    expect(isPushOpenRequest({})).toBe(false);
    expect(isPushOpenRequest({ sendId: "" })).toBe(false);
    expect(isPushOpenRequest({ sendId: 7 })).toBe(false);
    expect(isPushOpenRequest({ sendId: "x".repeat(101) })).toBe(false);
    expect(isPushOpenRequest({ sendId: "abc", action: "swipe" })).toBe(false);
  });

  it("has its own route next to the token", () => {
    expect(ROUTES.pushOpen).toBe("/v1/push/open");
  });
});

// What the phone makes of a notification response: the push `data` carries `sendId` (phase 1), and
// a response without one — a local reminder, an older server's push — is simply not reported.
describe("pushOpenFrom", () => {
  it("reads the sendId off the push data, as a tap by default and a reply when typed", () => {
    expect(pushOpenFrom({ sendId: "s1", mealId: "m" }, false)).toEqual({ sendId: "s1", action: "tap" });
    expect(pushOpenFrom({ sendId: "s1" }, true)).toEqual({ sendId: "s1", action: "reply" });
  });

  it("returns null when there is nothing to attribute", () => {
    expect(pushOpenFrom(undefined, false)).toBeNull();
    expect(pushOpenFrom(null, false)).toBeNull();
    expect(pushOpenFrom({}, false)).toBeNull();
    expect(pushOpenFrom({ sendId: 5 }, false)).toBeNull();
    expect(pushOpenFrom({ sendId: "" }, false)).toBeNull();
    expect(pushOpenFrom({ sendId: "x".repeat(101) }, false)).toBeNull();
  });
});

// The server POSTs to a subscription's endpoint, so the host allowlist is the SSRF guard.
describe("webPushSubscription", () => {
  const keys = { p256dh: "B".repeat(87), auth: "a".repeat(22) };
  const sub = (endpoint: string, extra: object = {}) => JSON.stringify({ endpoint, keys, ...extra });

  it("refuses an endpoint that is not https on an allowlisted push service", () => {
    for (const endpoint of [
      "http://fcm.googleapis.com/fcm/send/abc",
      "https://evil.com/fcm/send/abc",
      "https://fcm.googleapis.com.evil.com/fcm/send/abc",
      "https://evilfcm.googleapis.com/x",
      "https://169.254.169.254/latest/meta-data",
      "https://localhost/x",
      "https://user:pw@fcm.googleapis.com/x",
      "https://fcm.googleapis.com:8443/x",
    ]) expect(webPushSubscription(sub(endpoint))).toBeNull();
  });

  it("accepts each allowlisted push service", () => {
    for (const endpoint of [
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://web.push.apple.com/QAbc",
      "https://updates.push.services.mozilla.com/wpush/v2/abc",
      "https://push.services.mozilla.com/wpush/v2/abc",
      "https://db5.notify.windows.com/?token=abc",
    ]) expect(webPushSubscription(sub(endpoint))).not.toBeNull();
  });

  it("canonicalises: extra fields and key order do not change the result, and it re-parses to itself", () => {
    const endpoint = "https://fcm.googleapis.com/fcm/send/abc";
    const a = webPushSubscription(sub(endpoint));
    const b = webPushSubscription(JSON.stringify({
      expirationTime: null, keys: { auth: keys.auth, p256dh: keys.p256dh, extra: 1 }, endpoint, other: true,
    }));
    expect(a).not.toBeNull();
    expect(b).toBe(a);
    expect(webPushSubscription(a)).toBe(a);
  });
});

// The channel header (ieat-app#2899) is client-reported and classifies accounts in the admin; a
// value it does not name exactly is a newer or foreign client and stores nothing.
describe("parseChannel", () => {
  it("names the header and accepts exactly the three channels", () => {
    expect(CHANNEL_HEADER).toBe("x-eait-channel");
    expect([...DISTRIBUTION_CHANNELS]).toEqual(["appstore", "testflight", "dev"]);
    for (const c of DISTRIBUTION_CHANNELS) expect(parseChannel(c)).toBe(c);
  });

  it("refuses anything else: other words, case variants, padding, null and non-strings", () => {
    for (const v of ["", "unknown", "AppStore", "TESTFLIGHT", "Dev", " dev", "dev ", "enterprise", null, undefined, 1, ["dev"]]) {
      expect(parseChannel(v)).toBeNull();
    }
  });
});
