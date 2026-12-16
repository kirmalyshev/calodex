// The purchase webhook, which is the only path by which an account becomes paid.
//
// Two halves are tested here and they fail differently. The CREDENTIAL half fails loudly — a wrong
// token is a 401 and nothing is written. The MEANING half fails quietly by design: an event about
// another entitlement, or for an account this server never issued, is answered 200 and ignored,
// because the alternative is RevenueCat retrying a message that will never mean anything different.

import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { ROUTES, entitlementActive, type ProfileResponse } from "@eait/shared";
import { configDefaults, type Config } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { memoryStore } from "../store.memory.ts";
import type { Store } from "../store.ts";
import type { EngineDeps } from "../engine/index.ts";
import { createRouter } from "./routes.ts";
import { fakePush } from "../push/fake.ts";
import { fakeAnalytics } from "../analytics/fake.ts";
import { logMail } from "../mail/log.ts";
import {
  REVENUECAT_WEBHOOK_PATH, createRevenueCatWebhook, describeTransfer, parseRevenueCatEvent,
} from "./revenuecat.ts";
import { AuthError, type Verifier } from "../auth/verify.ts";

const TOKEN = "rc-webhook-secret-token-long-enough";

const verifier: Verifier = {
  async verify() { throw new AuthError("invalid"); },
  async verifyAppleNotification() { throw new AuthError("invalid"); },
};

const base: Config = {
  ...configDefaults(),
  port: 0, databaseUrl: "memory://test",
  llmProvider: "demo", llmModel: "demo", llmApiKey: "unused",
};

let store: Store;
let handle: (req: Request) => Promise<Response>;
let sink: ReturnType<typeof fakeAnalytics>;

function mount(config: Config) {
  store = memoryStore();
  sink = fakeAnalytics();
  const deps: EngineDeps = { store, config, llm: demoPorts(), push: fakePush(), mail: logMail(), analytics: sink };
  handle = createRouter(deps, store, verifier);
}

beforeEach(() => mount({ ...base, revenueCatWebhookToken: TOKEN }));

const deliver = (event: unknown, token: string | null = TOKEN) =>
  handle(new Request(`http://localhost${REVENUECAT_WEBHOOK_PATH}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token === null ? {} : { authorization: token }) },
    body: JSON.stringify({ api_version: "1.0", event }),
  }));

/** An account, plus its bearer token, in the state a real one would be in. */
async function account(): Promise<{ userId: string; token: string }> {
  const res = await handle(new Request(`http://localhost${ROUTES.authDevice}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en" }),
  }));
  const { token, userId } = await res.json() as { token: string; userId: string };
  return { userId, token };
}

const profile = async (token: string): Promise<ProfileResponse> => {
  const res = await handle(new Request(`http://localhost${ROUTES.profile}`, {
    headers: { authorization: `Bearer ${token}` },
  }));
  return await res.json() as ProfileResponse;
};

const purchase = (userId: string, over: Record<string, unknown> = {}) => ({
  type: "INITIAL_PURCHASE",
  app_user_id: userId,
  entitlement_ids: ["eait_fit_pro"],
  product_id: "yearly",
  expiration_at_ms: Date.now() + 30 * 24 * 60 * 60 * 1000,
  event_timestamp_ms: Date.now(),
  ...over,
});

describe("the subscription lifecycle reaches analytics (ieat-app#3196)", () => {
  it("emits exactly one event per delivery, with the purchase's props and the account's context", async () => {
    const { userId } = await account();
    const delivery = purchase(userId, {
      id: crypto.randomUUID(), period_type: "TRIAL", presented_offering_id: "default", price: 39.99,
      price_in_purchased_currency: 36.99, currency: "EUR", store: "APP_STORE", country_code: "DE", environment: "PRODUCTION",
    });
    expect((await deliver(delivery)).status).toBe(200);
    expect(sink.captured).toHaveLength(1);
    const { event, userId: who, props } = sink.captured[0]!;
    expect(event).toBe("subscription_initial_purchase");
    expect(who).toBe(userId);
    expect(props).toMatchObject({
      product_id: "yearly", period_type: "TRIAL", presented_offering_id: "default", price_usd: 39.99, price: 36.99, currency: "EUR",
      store: "APP_STORE", country_code: "DE", environment: "PRODUCTION", is_trial_conversion: null, cancel_reason: null,
      surface: null, lang: "en", paywall_offering: "default", $set: { paywall_offering: "default" },
    });
    // RevenueCat retries a delivery it is unsure of: the same event id is not a second event.
    await deliver(delivery);
    expect(sink.captured).toHaveLength(1);
  });

  it("attributes an exit-offer purchase to the offering RevenueCat says was presented", async () => {
    const { userId } = await account();
    await deliver(purchase(userId, { id: crypto.randomUUID(), presented_offering_id: "exit_offer" }));
    expect(sink.captured).toHaveLength(1);
    expect(sink.captured[0]!.props).toMatchObject({
      presented_offering_id: "exit_offer",
      paywall_offering: "exit_offer",
      $set: { paywall_offering: "exit_offer" },
    });
  });

  it("names a refund and a trial conversion through their props", async () => {
    const { userId } = await account();
    await deliver(purchase(userId, { id: crypto.randomUUID(), type: "RENEWAL", is_trial_conversion: true }));
    await deliver(purchase(userId, { id: crypto.randomUUID(), type: "CANCELLATION", cancel_reason: "CUSTOMER_SUPPORT" }));
    expect(sink.captured.map((c) => [c.event, c.props.is_trial_conversion, c.props.cancel_reason])).toEqual([
      ["subscription_renewal", true, null],
      ["subscription_cancellation", null, "CUSTOMER_SUPPORT"],
    ]);
    expect(sink.captured.map((c) => c.props.paywall_offering)).toEqual([null, null]);
    expect(sink.captured.every((c) => !("paywall_offering" in (c.props.$set as object)))).toBe(true);
  });

  it("sends nothing for a type the catalog does not list", async () => {
    const { userId } = await account();
    await deliver(purchase(userId, { id: crypto.randomUUID(), type: "TEST" }));
    expect(sink.captured).toHaveLength(0);
  });
});

describe("the webhook's credential", () => {
  // Unset means the surface does not exist. 404 rather than 403, because "there is a purchase
  // webhook here" is itself information — the same argument the admin makes.
  it("does not exist at all when no token is configured", async () => {
    mount({ ...base, revenueCatWebhookToken: "" });
    const { userId } = await account();
    expect((await deliver(purchase(userId), null)).status).toBe(404);
    expect((await deliver(purchase(userId))).status).toBe(404);
  });

  it("refuses a wrong token, and writes nothing", async () => {
    const { userId, token } = await account();
    expect((await deliver(purchase(userId), "wrong-token-of-the-right-length")).status).toBe(401);
    expect((await profile(token)).entitlement.active).toBe(false);
  });

  it("refuses a missing token", async () => {
    const { userId } = await account();
    expect((await deliver(purchase(userId), null)).status).toBe(401);
  });

  // A user's bearer token is a credential for the user API and worthless here. The two authorities
  // must not be confusable in either direction.
  it("refuses a user's own bearer token", async () => {
    const { userId, token } = await account();
    expect((await deliver(purchase(userId), `Bearer ${token}`)).status).toBe(401);
    expect((await profile(token)).entitlement.active).toBe(false);
  });
});

describe("a purchase", () => {
  it("makes the account paid, and says so on the profile", async () => {
    const { userId, token } = await account();
    expect((await profile(token)).entitlement.active).toBe(false);

    const res = await deliver(purchase(userId));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, applied: true });

    const after = await profile(token);
    expect(after.entitlement.active).toBe(true);
    expect(entitlementActive(after.entitlement.expiresAt, Date.now())).toBe(true);
  });

  // The whole point of the tier. The app is TOLD the number rather than computing it, and the
  // number it is told is the one `checkCaps` refuses with.
  it("is what opens the account after the sample", async () => {
    const { userId, token } = await account();
    expect((await profile(token)).limits.dailyPhotoCap).toBe(base.paidDailyPhotoCap);
    await deliver(purchase(userId));
    expect((await profile(token)).entitlement.active).toBe(true);
  });

  it("lapses on its own once the expiry has passed", async () => {
    const { userId, token } = await account();
    await deliver(purchase(userId, { expiration_at_ms: Date.now() - 1000 }));
    const after = await profile(token);
    expect(after.entitlement.active).toBe(false);
    // NOT reported. A date is sent only while it is the grant keeping somebody in — a spent one is
    // still on the record, because the lifetime unlock beside it may be what matters now, and
    // sending it anyway is what made the settings screen say "Active until" a date in the past.
    expect(after.entitlement.expiresAt).toBeNull();
  });
});

// #2694: the app configures RevenueCat with the ANONYMOUS id, and a sign-in merges that account
// into the real one and deletes it. Every later delivery (a renewal, a cancellation, a purchase
// that lands after the merge) still names the deleted id, and a paying user's renewal was
// answered "not-applied" while their entitlement ran out.
describe("a delivery naming an account a sign-in merged away", () => {
  it("extends the survivor's subscription on a renewal", async () => {
    const anon = await account();
    const real = await account();
    await deliver(purchase(anon.userId, { event_timestamp_ms: Date.now() - 60_000 }));
    await store.mergeUsers(anon.userId, real.userId);

    const renewedTo = Date.now() + 365 * 24 * 60 * 60 * 1000;
    const log = spyOn(console, "log");
    const res = await deliver(purchase(anon.userId, { type: "RENEWAL", expiration_at_ms: renewedTo }));
    const lines = log.mock.calls.map((c) => String(c[0]));
    log.mockRestore();
    expect(await res.json()).toEqual({ ok: true, applied: true });
    // The resolution is logged as the id pair, and nothing from the payload (#3201).
    expect(lines.some((l) => l.includes(anon.userId) && l.includes(real.userId))).toBe(true);
    expect(lines.some((l) => l.includes("RENEWAL") || l.includes("yearly"))).toBe(false);
    expect((await profile(real.token)).entitlement.expiresAt).toBe(new Date(renewedTo).toISOString());
  });

  it("logs, attributes and tracks the delivery on the survivor (ieat-app#3196)", async () => {
    const anon = await account();
    const real = await account();
    await store.mergeUsers(anon.userId, real.userId);
    const attrs = { $mediaSource: { value: "Apple Search Ads", updated_at_ms: 1 } };
    await deliver(purchase(anon.userId, { id: "evt-merged", subscriber_attributes: attrs }));
    expect((await store.revenueCatEventsOf(real.userId)).map((r) => r.id)).toEqual(["evt-merged"]);
    expect((await store.acquisitionOf(real.userId))?.source).toBe("apple_search_ads");
    expect(sink.captured.map((c) => c.userId)).toEqual([real.userId]);
  });

  it("grants the survivor a purchase that landed after the merge", async () => {
    const anon = await account();
    const real = await account();
    await store.mergeUsers(anon.userId, real.userId);

    const res = await deliver(purchase(anon.userId));
    expect(await res.json()).toEqual({ ok: true, applied: true });
    expect((await profile(real.token)).entitlement.active).toBe(true);
  });

  it("grants and refunds a lifetime unlock on the survivor", async () => {
    const anon = await account();
    const real = await account();
    await store.mergeUsers(anon.userId, real.userId);
    const lifetime = { type: "NON_RENEWING_PURCHASE", product_id: "lifetime", expiration_at_ms: null };

    await deliver(purchase(anon.userId, { ...lifetime, event_timestamp_ms: Date.now() - 60_000 }));
    expect((await profile(real.token)).entitlement.active).toBe(true);
    await deliver(purchase(anon.userId, { ...lifetime, type: "CANCELLATION" }));
    expect((await profile(real.token)).entitlement.active).toBe(false);
  });

  it("still refuses a delivery older than the survivor's grant", async () => {
    const anon = await account();
    const real = await account();
    await store.mergeUsers(anon.userId, real.userId);
    await deliver(purchase(real.userId, { event_timestamp_ms: Date.now() }));

    const res = await deliver(purchase(anon.userId, {
      type: "EXPIRATION", expiration_at_ms: Date.now() - 1000, event_timestamp_ms: Date.now() - 60_000,
    }));
    expect(await res.json()).toEqual({ ok: true, applied: false });
    expect((await profile(real.token)).entitlement.active).toBe(true);
  });
});

describe("deliveries this server ignores", () => {
  // A Test Store or sandbox purchase is a simulated one. Accepting it in production would sell the
  // tier for free to anybody with a development build; the deployed host opts in explicitly, and
  // only while purchases are exercised from development and TestFlight builds.
  it("ignores a SANDBOX event unless configured to accept one", async () => {
    const { userId, token } = await account();
    const res = await deliver(purchase(userId, { environment: "SANDBOX" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, applied: false });
    expect((await profile(token)).entitlement.active).toBe(false);

    mount({ ...base, revenueCatWebhookToken: TOKEN, revenueCatAcceptSandbox: true });
    const staged = await account();
    await deliver(purchase(staged.userId, { environment: "SANDBOX" }));
    expect((await profile(staged.token)).entitlement.active).toBe(true);
  });

  // The admin's tester read (ieat-app#2899) keys off the environment of the latest applied grant.
  it("records a SANDBOX grant as sandbox, and a PRODUCTION one as not", async () => {
    mount({ ...base, revenueCatWebhookToken: TOKEN, revenueCatAcceptSandbox: true });
    const sbx = await account();
    await deliver(purchase(sbx.userId, { environment: "SANDBOX" }));
    expect((await store.getEntitlement(sbx.userId))?.sandbox).toBe(true);

    const prod = await account();
    await deliver(purchase(prod.userId, { environment: "PRODUCTION" }));
    expect(await store.getEntitlement(prod.userId)).not.toBeNull();
    expect("sandbox" in (await store.getEntitlement(prod.userId))!).toBe(false);

    // A later PRODUCTION delivery on the sandbox account is now the latest grant.
    await deliver(purchase(sbx.userId, { type: "RENEWAL", environment: "PRODUCTION", event_timestamp_ms: Date.now() + 1000 }));
    expect("sandbox" in (await store.getEntitlement(sbx.userId))!).toBe(false);
  });

  // A project can carry a lifetime unlock or an internal comp alongside the paid tier. Treating
  // "any entitlement at all" as this one would sell the tier to whoever holds any of them.
  it("ignores an event about a different entitlement", async () => {
    const { userId, token } = await account();
    const res = await deliver(purchase(userId, { entitlement_ids: ["some_other_thing"] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, applied: false });
    expect((await profile(token)).entitlement.active).toBe(false);
  });

  it("honours a configured entitlement id other than the default", async () => {
    mount({ ...base, revenueCatWebhookToken: TOKEN, revenueCatEntitlementId: "lifetime" });
    const { userId, token } = await account();
    await deliver(purchase(userId, { entitlement_ids: ["eait_fit_pro"] }));
    expect((await profile(token)).entitlement.active).toBe(false);
    await deliver(purchase(userId, { entitlement_ids: ["lifetime"] }));
    expect((await profile(token)).entitlement.active).toBe(true);
  });

  // RevenueCat has ids of its own for a device that never identified itself. They are not accounts
  // here and must not become ones — and they must not reach a uuid column, where the cast error is
  // a 500 and therefore a retry, forever, of a delivery that was always going to be ignored.
  it("ignores an id this server never issued, without erroring", async () => {
    for (const id of ["$RCAnonymousID:8b4f2c", "not-a-uuid", crypto.randomUUID()]) {
      const res = await deliver(purchase(id));
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, applied: false });
    }
  });

  // A 400 here would buy retries of a message that will never parse any differently.
  it("answers 200 to a delivery it cannot read", async () => {
    for (const body of [{}, { type: "TEST" }, { app_user_id: 42 }, null]) {
      const res = await deliver(body);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, applied: false });
    }
  });

  // An event with no period attached — a transfer, a billing issue — is not a cancellation. Writing
  // a null would be indistinguishable from never having subscribed.
  it("leaves a live entitlement alone when an event carries no expiry", async () => {
    const { userId, token } = await account();
    await deliver(purchase(userId));
    await deliver(purchase(userId, {
      type: "TRANSFER", expiration_at_ms: null, event_timestamp_ms: Date.now() + 1000,
    }));
    expect((await profile(token)).entitlement.active).toBe(true);
  });

  it("refuses a body larger than it will read", async () => {
    const res = await handle(new Request(`http://localhost${REVENUECAT_WEBHOOK_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: TOKEN,
        "content-length": String(1024 * 1024),
      },
      body: JSON.stringify({ event: {} }),
    }));
    expect(res.status).toBe(413);
  });
});

// ── A transfer ────────────────────────────────────────────────────────────────────────────────
//
// `Purchases.logIn` fires a TRANSFER when the purchases on one app user id move to another: a
// second device, or a sign-in into an account that already had a real identity, where nothing
// merges (#687). It names no product and no expiry, so it moves the grant this server already
// recorded for the source — the app identifies the SDK with OUR id before any purchase.
describe("a transfer between accounts", () => {
  const transfer = (over: Record<string, unknown> = {}) => ({
    type: "TRANSFER",
    transferred_from: [crypto.randomUUID()],
    transferred_to: [crypto.randomUUID()],
    event_timestamp_ms: Date.now() + 1000,
    ...over,
  });

  it("moves the paid tier to the account the purchases moved to", async () => {
    const buyer = await account();
    const other = await account();
    await deliver(purchase(buyer.userId));
    const res = await deliver(transfer({ transferred_from: [buyer.userId], transferred_to: [other.userId] }));
    expect(await res.json()).toEqual({ ok: true, applied: true });
    expect((await profile(other.token)).entitlement.active).toBe(true);
    const left = (await profile(buyer.token)).entitlement;
    expect(left.active).toBe(false);
    expect(left.lapsed).toBe(true);
  });

  it("moves a lifetime unlock with its product, so its refund still finds it", async () => {
    const buyer = await account();
    const other = await account();
    await deliver(purchase(buyer.userId, { type: "NON_RENEWING_PURCHASE", product_id: "lifetime", expiration_at_ms: null }));
    await deliver(transfer({ transferred_from: [buyer.userId], transferred_to: [other.userId] }));
    expect((await profile(other.token)).entitlement.active).toBe(true);
    await deliver(purchase(other.userId, {
      type: "CANCELLATION", product_id: "lifetime", expiration_at_ms: null, event_timestamp_ms: Date.now() + 2000,
    }));
    expect((await profile(other.token)).entitlement.active).toBe(false);
  });

  it("does not let a late delivery from before the transfer re-grant the source", async () => {
    const buyer = await account();
    const other = await account();
    const boughtAt = Date.now();
    await deliver(purchase(buyer.userId, { event_timestamp_ms: boughtAt }));
    await deliver(transfer({ transferred_from: [buyer.userId], transferred_to: [other.userId] }));
    await deliver(purchase(buyer.userId, { type: "RENEWAL", event_timestamp_ms: boughtAt + 500 }));
    expect((await profile(buyer.token)).entitlement.active).toBe(false);
    expect((await profile(other.token)).entitlement.active).toBe(true);
  });

  it("never moves a grant over the destination's newer one", async () => {
    const buyer = await account();
    const other = await account();
    await deliver(purchase(buyer.userId, { expiration_at_ms: Date.now() + 60_000 }));
    await deliver(purchase(other.userId, { event_timestamp_ms: Date.now() + 500 }));
    const before = (await profile(other.token)).entitlement.expiresAt;
    await deliver(transfer({ transferred_from: [buyer.userId], transferred_to: [other.userId] }));
    expect((await profile(other.token)).entitlement.expiresAt).toBe(before);
  });

  // The merge already moved the grant and deleted the source; the TRANSFER `logIn` fires after it
  // names an account that no longer exists, and is an ordinary no-op.
  it("is a no-op for a source a sign-in already merged away", async () => {
    const anon = await account();
    const real = await account();
    await deliver(purchase(anon.userId));
    await store.mergeUsers(anon.userId, real.userId);
    const res = await deliver(transfer({ transferred_from: [anon.userId], transferred_to: [real.userId] }));
    expect(res.status).toBe(200);
    expect((await profile(real.token)).entitlement.active).toBe(true);
  });

  // Never resolved: the survivor's record holds its own purchases too, and a TRANSFER moves a record
  // whole (#3201 review). The survivor keeps what it has; the destination is under-granted, #687's ceiling.
  it("leaves the survivor's grant alone when the source was merged away", async () => {
    const anon = await account();
    const real = await account();
    const other = await account();
    await deliver(purchase(anon.userId, { event_timestamp_ms: Date.now() - 60_000 }));
    await store.mergeUsers(anon.userId, real.userId);

    await deliver(transfer({ transferred_from: [anon.userId], transferred_to: [other.userId] }));
    expect((await profile(real.token)).entitlement.active).toBe(true);
  });

  it("transfers onto the survivor when the destination was merged away", async () => {
    const buyer = await account();
    const anon = await account();
    const real = await account();
    await deliver(purchase(buyer.userId, { event_timestamp_ms: Date.now() - 60_000 }));
    await store.mergeUsers(anon.userId, real.userId);

    const res = await deliver(transfer({ transferred_from: [buyer.userId], transferred_to: [anon.userId] }));
    expect(await res.json()).toEqual({ ok: true, applied: true });
    expect((await profile(real.token)).entitlement.active).toBe(true);
  });

  // A deleted destination is no destination: like `putEntitlement`, the move never writes paid
  // state for an account that is not one, and the grant stays where it was recorded.
  it("leaves the grant on the source when the destination does not exist", async () => {
    const buyer = await account();
    await deliver(purchase(buyer.userId));
    const res = await deliver(transfer({ transferred_from: [buyer.userId], transferred_to: [crypto.randomUUID()] }));
    expect(await res.json()).toEqual({ ok: true, applied: false });
    expect((await profile(buyer.token)).entitlement.active).toBe(true);
  });

  it("moves nothing from sandbox unless sandbox is accepted", async () => {
    const buyer = await account();
    const other = await account();
    await deliver(purchase(buyer.userId));
    await deliver(transfer({ environment: "SANDBOX", transferred_from: [buyer.userId], transferred_to: [other.userId] }));
    expect((await profile(other.token)).entitlement.active).toBe(false);
    expect((await profile(buyer.token)).entitlement.active).toBe(true);
  });

  // The accounts are what a person repairing a stranded entitlement by hand needs (#682).
  it("says when a transfer moved nothing and names the accounts, rather than 'unreadable'", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const from = crypto.randomUUID();
      const to = crypto.randomUUID();
      const res = await deliver(transfer({ transferred_from: [from], transferred_to: [to] }));
      expect(await res.json()).toEqual({ ok: true, applied: false });
      const said = warn.mock.calls.flat().join(" ");
      expect(said).toContain("transfer");
      expect(said).toContain(from);
      expect(said).toContain(to);
      expect(said).not.toContain("unreadable");
    } finally { warn.mockRestore(); }
  });

  it("still calls a malformed delivery unreadable", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await deliver({ type: "INITIAL_PURCHASE", app_user_id: 42 });
      const said = warn.mock.calls.flat().join(" ");
      expect(said).toContain("unreadable");
      expect(said).not.toContain("transfer");
    } finally { warn.mockRestore(); }
  });
});

describe("describeTransfer", () => {
  // A string from a payload is unbounded, and a log line is not where to find that out.
  it("counts an id this server never issued rather than printing it", () => {
    const ours = crypto.randomUUID();
    const said = describeTransfer({ event: {
      type: "TRANSFER", transferred_from: ["$RCAnonymousID:8b4f2c"], transferred_to: [ours],
    } }) ?? "";
    expect(said).toContain(ours);
    expect(said).not.toContain("8b4f2c");
    expect(said).toContain("1 not ours");
  });

  it("is null for anything that is not a transfer", () => {
    expect(describeTransfer({ event: { type: "INITIAL_PURCHASE", app_user_id: crypto.randomUUID() } })).toBeNull();
    expect(describeTransfer({ event: {} })).toBeNull();
    expect(describeTransfer(null)).toBeNull();
    expect(describeTransfer({})).toBeNull();
  });
});

describe("parseRevenueCatEvent", () => {
  // #899: the two fields the referral reward needs and nothing more — which transaction a payment
  // was, and whether a cancellation is a refund (RevenueCat's CUSTOMER_SUPPORT reason).
  it("reads the transaction and whether a cancellation is a refund", () => {
    const at = { app_user_id: crypto.randomUUID(), event_timestamp_ms: Date.now(), entitlement_ids: ["eait_fit_pro"] };
    expect(parseRevenueCatEvent({ event: { ...at, type: "CANCELLATION", transaction_id: "2000001", cancel_reason: "CUSTOMER_SUPPORT" } }))
      .toMatchObject({ transactionId: "2000001", refund: true });
    expect(parseRevenueCatEvent({ event: { ...at, type: "RENEWAL", transaction_id: "2000002", original_transaction_id: "2000001" } }))
      .toMatchObject({ transactionId: "2000002", originalTransactionId: "2000001" });
    expect(parseRevenueCatEvent({ event: { ...at, type: "RENEWAL", purchased_at_ms: 1_760_000_000_000 } }))
      .toMatchObject({ purchasedAtMs: 1_760_000_000_000 });
    expect(parseRevenueCatEvent({ event: { ...at, type: "RENEWAL", purchased_at_ms: "soon" } }))
      .toMatchObject({ purchasedAtMs: null });
    expect(parseRevenueCatEvent({ event: { ...at, type: "CANCELLATION", transaction_id: "2000001", cancel_reason: "UNSUBSCRIBE" } }))
      .toMatchObject({ refund: false });
    expect(parseRevenueCatEvent({ event: { ...at, type: "RENEWAL", cancel_reason: "CUSTOMER_SUPPORT" } }))
      .toMatchObject({ transactionId: "", originalTransactionId: "", refund: false });
  });

  const id = crypto.randomUUID();

  // Both spellings are still sent, depending on the event. Reading only the plural would silently
  // drop purchases and nothing would say why.
  it("reads the deprecated singular entitlement_id too", () => {
    const e = parseRevenueCatEvent({ event: {
      app_user_id: id, entitlement_id: "eait_fit_pro", product_id: "p", event_timestamp_ms: 1,
      expiration_at_ms: 2,
    } });
    expect(e?.entitlementIds).toEqual(["eait_fit_pro"]);
  });

  // Without one, nothing can be ordered against what is already stored — which is what makes
  // out-of-order delivery safe.
  it("refuses a delivery with no event timestamp", () => {
    expect(parseRevenueCatEvent({ event: {
      app_user_id: id, entitlement_ids: ["eait_fit_pro"], product_id: "p", expiration_at_ms: 2,
    } })).toBeNull();
  });

  // `Number.isFinite(1e20)` is true and `new Date(1e20).toISOString()` throws. Unguarded that is a
  // 500, and a 500 is what makes RevenueCat retry — forever, for a delivery that never parses.
  // `new Date(1e20).toISOString()` THROWS, which from inside the handler is a 500 — and a 500 is
  // what makes RevenueCat redeliver, forever, an event that will never parse any differently.
  it("refuses an out-of-range timestamp rather than throwing on it", () => {
    expect(parseRevenueCatEvent({ event: {
      app_user_id: id, entitlement_ids: ["eait_fit_pro"], product_id: "p", event_timestamp_ms: 1e20,
    } })).toBeNull();

    // An out-of-range EXPIRY refuses the whole delivery too, and that is a deliberate change:
    // absent and nonsense are not the same field. Absent is meaningful here — it is what a
    // non-consumable sends — so reading a broken value as absent would turn a provider bug into a
    // lifetime grant, or into the refund of one.
    expect(parseRevenueCatEvent({ event: {
      app_user_id: id, entitlement_ids: ["eait_fit_pro"], product_id: "p", event_timestamp_ms: 1,
      expiration_at_ms: 1e20,
    } })).toBeNull();
  });

  // The one field that separates a trial ending from a subscription renewing. Without it the two
  // trial reminders fire two days before every renewal, telling somebody who pays that the free
  // week is ending and that stopping now costs nothing.
  it("reads period_type, and treats every paid period as not a trial", () => {
    const parse = (period_type?: string) => parseRevenueCatEvent({ event: {
      app_user_id: id, entitlement_ids: ["pro"], product_id: "p", event_timestamp_ms: 1,
      expiration_at_ms: 2, ...(period_type ? { period_type } : {}),
    } });
    expect(parse("TRIAL")?.trial).toBe(true);
    for (const paid of ["NORMAL", "INTRO", "PROMOTIONAL", undefined]) {
      expect(parse(paid)?.trial).toBe(false);
    }
  });

  it("treats a missing expiry as no expiry rather than as zero", () => {
    const e = parseRevenueCatEvent({ event: {
      app_user_id: id, entitlement_ids: ["eait_fit_pro"], product_id: "p", event_timestamp_ms: 1,
    } });
    expect(e?.expirationAtMs).toBeNull();
  });
});

// ── Lifetime ───────────────────────────────────────────────────────────────────────────────────
//
// A lifetime unlock is a NON-CONSUMABLE, so there is no period and RevenueCat sends
// `expiration_at_ms: null` ("This can be null for non-subscription purchases or lifetime
// products"). Every other event that arrives with no expiry is still ignored, and the difference
// between them is the event TYPE — which is why the parser now reads it.
describe("a lifetime purchase", () => {
  it("grants the tier with no expiry, and the profile reports it active", async () => {
    const { userId, token } = await account();
    const res = await deliver(purchase(userId, {
      type: "NON_RENEWING_PURCHASE", product_id: "lifetime", expiration_at_ms: null,
    }));
    expect(await res.json()).toEqual({ ok: true, applied: true });

    const stored = await store.getEntitlement(userId);
    expect(stored?.expiresAt).toBeNull();

    const p = await profile(token);
    expect(p.entitlement.active).toBe(true);
    expect(p.entitlement.expiresAt).toBeNull();
  });

  it("is revoked by the refund, which arrives as a CANCELLATION with no expiry", async () => {
    const { userId, token } = await account();
    const boughtAt = Date.now() - 60_000;
    await deliver(purchase(userId, {
      type: "NON_RENEWING_PURCHASE", product_id: "lifetime", expiration_at_ms: null,
      event_timestamp_ms: boughtAt,
    }));
    expect((await profile(token)).entitlement.active).toBe(true);

    // The refund ends it AT THE EVENT, so the stored expiry is the moment Apple refunded — which
    // is in the past by the time the delivery arrives. Timestamps here are real ones for that
    // reason: an event dated in the future would leave the tier alive until it caught up.
    const refundedAt = Date.now() - 1_000;
    await deliver(purchase(userId, {
      type: "CANCELLATION", product_id: "lifetime", expiration_at_ms: null,
      event_timestamp_ms: refundedAt,
    }));
    const p = await profile(token);
    expect(p.entitlement.active).toBe(false);
    // No date, because there is no SUBSCRIPTION to report an end for. The refund cleared the
    // unlock; it did not invent a subscription that ended.
    expect(p.entitlement.expiresAt).toBeNull();
  });

  // The guard that stops the rule above from reaching subscriptions. A CANCELLATION on a running
  // subscription means "will not renew", NOT "ends now" — the period already paid for is still
  // owed. Revoking on it would take the app away from somebody mid-month.
  it("does not let a no-expiry cancellation end a TIMED subscription early", async () => {
    const { userId, token } = await account();
    const endsAt = Date.now() + 30 * 24 * 60 * 60 * 1000;
    await deliver(purchase(userId, { expiration_at_ms: endsAt }));

    await deliver(purchase(userId, {
      type: "CANCELLATION", expiration_at_ms: null, event_timestamp_ms: Date.now() + 1000,
    }));
    const p = await profile(token);
    expect(p.entitlement.active).toBe(true);
    expect(Date.parse(p.entitlement.expiresAt as string)).toBe(endsAt);
  });

  it("still ignores a no-expiry event that is neither a grant nor a revocation", async () => {
    const { userId, token } = await account();
    const endsAt = Date.now() + 30 * 24 * 60 * 60 * 1000;
    await deliver(purchase(userId, { expiration_at_ms: endsAt }));

    const res = await deliver(purchase(userId, {
      type: "BILLING_ISSUE", expiration_at_ms: null, event_timestamp_ms: Date.now() + 1000,
    }));
    expect(await res.json()).toEqual({ ok: true, applied: false });
    expect((await profile(token)).entitlement.active).toBe(true);
  });

  it("grants nothing when the lifetime product does not carry OUR entitlement", async () => {
    const { userId, token } = await account();
    await deliver(purchase(userId, {
      type: "NON_RENEWING_PURCHASE", entitlement_ids: ["something-else"], expiration_at_ms: null,
    }));
    expect((await profile(token)).entitlement.active).toBe(false);
  });

  it("is refused in sandbox like any other purchase", async () => {
    const { userId, token } = await account();
    const res = await deliver(purchase(userId, {
      type: "NON_RENEWING_PURCHASE", expiration_at_ms: null, environment: "SANDBOX",
    }));
    expect(await res.json()).toEqual({ ok: true, applied: false });
    expect((await profile(token)).entitlement.active).toBe(false);
  });

  // ORDERING IS PER GRANT, and these two tests are the pair that says so. Within one grant the
  // newer event wins; ACROSS the two it must not, because the subscription and the unlock are
  // separate event streams with independent clocks.
  it("obeys the ordering rule within the unlock's own stream", async () => {
    const { userId, token } = await account();
    const now = Date.now();
    // Bought, then refunded. A re-delivery of the ORIGINAL purchase must not undo the refund.
    await deliver(purchase(userId, {
      type: "NON_RENEWING_PURCHASE", product_id: "lifetime",
      expiration_at_ms: null, event_timestamp_ms: now - 10_000,
    }));
    await deliver(purchase(userId, {
      type: "CANCELLATION", product_id: "lifetime",
      expiration_at_ms: null, event_timestamp_ms: now,
    }));
    const res = await deliver(purchase(userId, {
      type: "NON_RENEWING_PURCHASE", product_id: "lifetime",
      expiration_at_ms: null, event_timestamp_ms: now - 5_000,
    }));
    expect(await res.json()).toEqual({ ok: true, applied: false });
    expect((await profile(token)).entitlement.active).toBe(false);
  });

  // The money case: a lifetime purchase delivered after an unrelated, newer subscription event.
  // One clock for both grants dropped it outright — charged, and the unlock never delivered.
  it("does not let a newer subscription event refuse an older lifetime purchase", async () => {
    const { userId, token } = await account();
    const now = Date.now();
    await deliver(purchase(userId, {
      type: "CANCELLATION", product_id: "monthly",
      expiration_at_ms: now - 1000, event_timestamp_ms: now,
    }));
    const res = await deliver(purchase(userId, {
      type: "NON_RENEWING_PURCHASE", product_id: "lifetime",
      expiration_at_ms: null, event_timestamp_ms: now - 5000,
    }));
    expect(await res.json()).toEqual({ ok: true, applied: true });
    expect((await profile(token)).entitlement.active).toBe(true);
  });

  // And its mirror: a renewal generated before the unlock but delivered after it must still record
  // the subscription's real end, or refunding the unlock leaves a paid month unrecorded.
  it("does not let a newer lifetime purchase refuse an older renewal", async () => {
    const { userId, token } = await account();
    const now = Date.now();
    const monthEnd = now + 20 * 24 * 60 * 60 * 1000;
    await deliver(purchase(userId, {
      type: "NON_RENEWING_PURCHASE", product_id: "lifetime",
      expiration_at_ms: null, event_timestamp_ms: now,
    }));
    await deliver(purchase(userId, {
      type: "RENEWAL", product_id: "monthly",
      expiration_at_ms: monthEnd, event_timestamp_ms: now - 5000,
    }));
    // Refund the unlock. The monthly it never knew about must be what keeps them in.
    await deliver(purchase(userId, {
      type: "CANCELLATION", product_id: "lifetime",
      expiration_at_ms: null, event_timestamp_ms: now + 5000,
    }));
    const p = await profile(token);
    expect(p.entitlement.active).toBe(true);
    expect(Date.parse(p.entitlement.expiresAt as string)).toBe(monthEnd);
  });

  it("parses the event type, and tolerates a delivery that omits it", () => {
    const withType = parseRevenueCatEvent({ event: {
      type: "NON_RENEWING_PURCHASE", app_user_id: crypto.randomUUID(),
      entitlement_ids: ["eait_fit_pro"], expiration_at_ms: null, event_timestamp_ms: Date.now(),
    } });
    expect(withType?.type).toBe("NON_RENEWING_PURCHASE");

    const withoutType = parseRevenueCatEvent({ event: {
      app_user_id: crypto.randomUUID(), entitlement_ids: ["eait_fit_pro"],
      expiration_at_ms: null, event_timestamp_ms: Date.now(),
    } });
    expect(withoutType?.type).toBe("");
  });
});

// ── A lifetime unlock and a subscription on the SAME entitlement ───────────────────────────────
//
// All three products grant `eait_fit_pro`, and the store holds ONE record per account. So a
// subscription's ordinary lifecycle events name the same entitlement a lifetime unlock does, and
// "the newest event wins" is not enough on its own: the newest event about a MONTHLY plan says
// nothing about a lifetime the customer already owns.
describe("a lifetime unlock alongside a subscription", () => {
  it("is not overwritten by a subscription renewal, and survives that subscription lapsing", async () => {
    const { userId, token } = await account();
    const t0 = Date.now() - 60_000;

    await deliver(purchase(userId, {
      type: "NON_RENEWING_PURCHASE", product_id: "lifetime",
      expiration_at_ms: null, event_timestamp_ms: t0,
    }));
    expect((await profile(token)).entitlement.expiresAt).toBeNull();

    // They also hold a monthly plan. Its renewal carries a period end — which must NOT become the
    // end of an entitlement they own outright.
    await deliver(purchase(userId, {
      type: "RENEWAL", product_id: "monthly",
      expiration_at_ms: t0 + 30 * 24 * 60 * 60 * 1000, event_timestamp_ms: t0 + 1_000,
    }));
    // The renewal records the MONTHLY's end, which is true and useful — they do hold a monthly.
    // What it must not do is speak for the unlock, and it does not: they stay entitled below,
    // after that same plan lapses.
    const afterRenewal = await profile(token);
    expect(afterRenewal.entitlement.active).toBe(true);

    // And when the monthly plan finally lapses, the lifetime is still a lifetime. This is the one
    // that costs real money to get wrong: they paid once, forever, and a plan they also happened
    // to hold ran out.
    await deliver(purchase(userId, {
      type: "EXPIRATION", product_id: "monthly",
      expiration_at_ms: Date.now() - 1_000, event_timestamp_ms: Date.now() - 500,
    }));
    const afterLapse = await profile(token);
    expect(afterLapse.entitlement.active).toBe(true);
  });

  it("still lets the lifetime's OWN refund revoke it", async () => {
    const { userId, token } = await account();
    const t0 = Date.now() - 60_000;
    await deliver(purchase(userId, {
      type: "NON_RENEWING_PURCHASE", product_id: "lifetime",
      expiration_at_ms: null, event_timestamp_ms: t0,
    }));
    await deliver(purchase(userId, {
      type: "CANCELLATION", product_id: "lifetime",
      expiration_at_ms: null, event_timestamp_ms: Date.now() - 1_000,
    }));
    expect((await profile(token)).entitlement.active).toBe(false);
  });

  it("lets a subscription behave normally when no lifetime is held", async () => {
    const { userId, token } = await account();
    const endsAt = Date.now() + 30 * 24 * 60 * 60 * 1000;
    await deliver(purchase(userId, { type: "RENEWAL", product_id: "monthly", expiration_at_ms: endsAt }));
    expect((await profile(token)).entitlement.active).toBe(true);

    await deliver(purchase(userId, {
      type: "EXPIRATION", product_id: "monthly",
      expiration_at_ms: Date.now() - 1_000, event_timestamp_ms: Date.now() + 1_000,
    }));
    expect((await profile(token)).entitlement.active).toBe(false);
  });
});

// ── The misconfiguration alarm ─────────────────────────────────────────────────────────────────
//
// The identifier this server checks lives in config; the identifier RevenueCat grants lives in a
// dashboard somebody else can rename. When they disagree, every real purchase is charged and grants
// nothing — and before this warning existed, the log said exactly the same thing as it does on a
// quiet day. It was found by auditing the dashboard by hand, which is not a control.
describe("a live purchase that grants an entitlement this server does not know", () => {
  it("says so, naming OUR identifier and nothing from the payload", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { userId } = await account();
      await deliver(purchase(userId, { entitlement_ids: ["someone-elses-identifier"] }));
      const said = warn.mock.calls.flat().join(" ");
      expect(said).toContain("no entitlement this server knows");
      expect(said).toContain("eait_fit_pro");
      // The payload is not log material, here least of all.
      expect(said).not.toContain("someone-elses-identifier");
    } finally {
      warn.mockRestore();
    }
  });

  it("stays quiet for sandbox, and for events that grant nothing at all", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { userId } = await account();
      // Staging points a second webhook here with sandbox events; it must not warn all day.
      await deliver(purchase(userId, { entitlement_ids: ["other"], environment: "SANDBOX" }));
      // A dashboard test ping, a transfer, an alias: they grant nothing, so they say nothing.
      await deliver(purchase(userId, { type: "TEST", entitlement_ids: [] }));
      const said = warn.mock.calls.flat().join(" ");
      expect(said).not.toContain("no entitlement this server knows");
    } finally {
      warn.mockRestore();
    }
  });
});

// The sequence that made the two grants separate columns: buy a monthly, upgrade to the lifetime
// unlock, then refund the unlock inside Apple's window while the monthly is still running.
describe("refunding the lifetime unlock while a subscription is still paid for", () => {
  it("leaves the subscription entitled to the end of the period it paid for", async () => {
    const { userId, token } = await account();
    const now = Date.now();
    const monthEnd = now + 20 * 24 * 60 * 60 * 1000;

    await deliver(purchase(userId, {
      type: "RENEWAL", product_id: "monthly",
      expiration_at_ms: monthEnd, event_timestamp_ms: now - 10 * 24 * 60 * 60 * 1000,
    }));
    await deliver(purchase(userId, {
      type: "NON_RENEWING_PURCHASE", product_id: "lifetime",
      expiration_at_ms: null, event_timestamp_ms: now - 5 * 24 * 60 * 60 * 1000,
    }));
    await deliver(purchase(userId, {
      type: "CANCELLATION", product_id: "lifetime",
      expiration_at_ms: null, event_timestamp_ms: now - 1 * 24 * 60 * 60 * 1000,
    }));

    const p = await profile(token);
    expect(p.entitlement.active).toBe(true);
    expect(Date.parse(p.entitlement.expiresAt as string)).toBe(monthEnd);
  });
});

// The quiet period exists so a project with a second entitlement does not warn on every event for
// it. Nothing exercised it — every test mounts a fresh router, so the suppression branch and its
// expiry were both unreached, and deleting the whole mechanism would not have failed anything.
describe("the misconfiguration warning's quiet period", () => {
  const deps = () => ({
    store: memoryStore(), config: { ...base, revenueCatWebhookToken: TOKEN },
    llm: demoPorts(),
  }) as unknown as EngineDeps;

  const post = (event: unknown) =>
    new Request(`http://localhost${REVENUECAT_WEBHOOK_PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: TOKEN },
      body: JSON.stringify({ api_version: "1.0", event }),
    });

  const said = async (latch: { matched(): boolean; markMatched(): void }) => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { revenueCatWebhook } = await import("./revenuecat.ts");
      await revenueCatWebhook(post({
        type: "INITIAL_PURCHASE", app_user_id: crypto.randomUUID(),
        entitlement_ids: ["somebody-elses"], product_id: "yearly",
        expiration_at_ms: Date.now() + 1000, event_timestamp_ms: Date.now(),
      }), deps(), latch);
      return warn.mock.calls.flat().join(" ");
    } finally { warn.mockRestore(); }
  };

  it("warns while nothing has matched recently", async () => {
    expect(await said({ matched: () => false, markMatched: () => {} }))
      .toContain("no entitlement this server knows");
  });

  it("stays silent while a recent delivery has matched", async () => {
    expect(await said({ matched: () => true, markMatched: () => {} }))
      .not.toContain("no entitlement this server knows");
  });

  // End to end through the factory: a real match quiets the next mismatch, which is the whole
  // behaviour and the part no unit-level stub can vouch for.
  it("quiets itself after a delivery actually matches", async () => {
    const handle = createRevenueCatWebhook();
    const d = deps();
    // The id RevenueCat names is OUR account id, which upsert returns — not the device id.
    const { userId } = await d.store.upsertDeviceUser(
      crypto.randomUUID() + crypto.randomUUID(), "en");

    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      await handle(post({
        type: "INITIAL_PURCHASE", app_user_id: userId, entitlement_ids: ["eait_fit_pro"],
        product_id: "yearly", expiration_at_ms: Date.now() + 1000, event_timestamp_ms: Date.now(),
      }), d);
      await handle(post({
        type: "INITIAL_PURCHASE", app_user_id: crypto.randomUUID(),
        entitlement_ids: ["somebody-elses"], product_id: "yearly",
        expiration_at_ms: Date.now() + 1000, event_timestamp_ms: Date.now(),
      }), d);
      expect(warn.mock.calls.flat().join(" ")).not.toContain("no entitlement this server knows");
    } finally { warn.mockRestore(); }
  });
});

// ── The event log and acquisition (ieat-app#3196) ────────────────────────────────────────────
describe("every delivery is logged", () => {
  const attrs = {
    $mediaSource: { value: "Apple Search Ads", updated_at_ms: 1 },
    $campaign: { value: "Brand DE", updated_at_ms: 1 },
    $adGroup: { value: "Exact", updated_at_ms: 1 },
    $keyword: { value: "calorie counter", updated_at_ms: 1 },
    $email: { value: "someone@example.com", updated_at_ms: 1 },
  };

  it("writes the purchase's facts and its acquisition attributes, once per event id", async () => {
    const { userId } = await account();
    const at = Date.parse("2026-11-19T10:00:00.000Z");
    const e = purchase(userId, {
      id: "evt-1", period_type: "TRIAL", presented_offering_id: "default", price: 0, currency: "EUR",
      price_in_purchased_currency: 0, store: "APP_STORE", country_code: "DE", environment: "PRODUCTION",
      event_timestamp_ms: at, subscriber_attributes: attrs,
    });
    expect((await deliver(e)).status).toBe(200);
    expect(await deliver(e)).toBeTruthy();
    expect(await store.revenueCatEventsOf(userId)).toEqual([{
      id: "evt-1", userId, type: "INITIAL_PURCHASE", productId: "yearly", periodType: "TRIAL",
      presentedOfferingId: "default", price: 0, currency: "EUR", priceInPurchasedCurrency: 0,
      store: "APP_STORE", countryCode: "DE", environment: "PRODUCTION", eventAt: new Date(at).toISOString(),
      offerCode: null,
      acquisition: { source: "apple_search_ads", campaign: "Brand DE", adGroup: "Exact", keyword: "calorie counter" },
    }]);
    expect(await store.acquisitionOf(userId)).toEqual({
      source: "apple_search_ads", campaign: "Brand DE", adGroup: "Exact", keyword: "calorie counter", via: "revenuecat",
    });
  });

  // ieat-app#3604 — which promotion code, if any, the purchase redeemed.
  it("keeps the offer code a purchase redeemed", async () => {
    const { userId } = await account();
    await deliver(purchase(userId, { id: "evt-code", offer_code: "NEWYEAR" }));
    expect((await store.revenueCatEventsOf(userId)).map((r) => r.offerCode)).toEqual(["NEWYEAR"]);
  });

  it("logs an event the entitlement logic ignores, and leaves the entitlement exactly as before", async () => {
    const { userId, token } = await account();
    const res = await deliver(purchase(userId, { id: "evt-other", entitlement_ids: ["something_else"] }));
    expect(await res.json()).toEqual({ ok: true, applied: false });
    expect((await profile(token)).entitlement.active).toBe(false);
    expect((await store.revenueCatEventsOf(userId)).map((r) => r.id)).toEqual(["evt-other"]);
    expect(await store.acquisitionOf(userId)).toBeNull();
  });

  it("never replaces Apple's own AdServices answer with RevenueCat's", async () => {
    const { userId } = await account();
    const ads = { source: "organic", campaign: null, adGroup: null, keyword: null, via: "adservices" } as const;
    await store.putAcquisition(userId, ads);
    await deliver(purchase(userId, { id: "evt-2", subscriber_attributes: attrs }));
    expect(await store.acquisitionOf(userId)).toEqual(ads);
  });

  it("still applies the entitlement when the log write fails, answers 200, and names the delivery in the log", async () => {
    const { userId, token } = await account();
    const spy = spyOn(store, "recordRevenueCatEvent").mockImplementation(async () => {
      throw Object.assign(new Error("db down"), { name: "PostgresError", code: "57P01" });
    });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const delivery = purchase(userId, { id: "evt-3" });
    const res = await deliver(delivery);
    expect(res.status).toBe(200);
    expect((await profile(token)).entitlement.active).toBe(true);
    expect(warn.mock.calls.map((c) => String(c[0]))).toContain(
      "[eait] revenuecat: event log write failed, event evt-3 INITIAL_PURCHASE: PostgresError 57P01",
    );
    spy.mockRestore(); warn.mockRestore();
  });
});

describe("a failed acquisition write (ieat-app#3196)", () => {
  it("still tracks the event and answers 200, naming the delivery in the log", async () => {
    const { userId } = await account();
    const attrs = { $mediaSource: { value: "Apple Search Ads", updated_at_ms: 1 } };
    const spy = spyOn(store, "putAcquisition").mockImplementation(async () => { throw new Error("db down"); });
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const delivery = purchase(userId, { id: "evt-acq", subscriber_attributes: attrs });
    expect((await deliver(delivery)).status).toBe(200);
    expect(sink.captured.map((c) => c.event)).toEqual(["subscription_initial_purchase"]);
    expect(warn.mock.calls.map((c) => String(c[0])).some((l) => l.includes("evt-acq"))).toBe(true);
    spy.mockRestore(); warn.mockRestore();
  });
});

describe("subscription event names (ieat-app#3196)", () => {
  it("never doubles the prefix RevenueCat's own type already carries", async () => {
    const { subscriptionEvent } = await import("../engine/acquisition.ts");
    expect(subscriptionEvent("SUBSCRIPTION_PAUSED")).toBe("subscription_paused");
    expect(subscriptionEvent("SUBSCRIPTION_EXTENDED")).toBe("subscription_extended");
    expect(subscriptionEvent("RENEWAL")).toBe("subscription_renewal");
  });

  it("maps every documented RevenueCat type to a server event or an explicit ignore, and reaches every server event", async () => {
    const { subscriptionEvent, UNTRACKED_REVENUECAT_TYPES } = await import("../engine/acquisition.ts");
    const { ANALYTICS_EVENTS } = await import("@eait/shared");
    const documented = [
      "INITIAL_PURCHASE", "RENEWAL", "CANCELLATION", "UNCANCELLATION", "NON_RENEWING_PURCHASE", "SUBSCRIPTION_PAUSED",
      "EXPIRATION", "BILLING_ISSUE", "PRODUCT_CHANGE", "TRANSFER", "SUBSCRIPTION_EXTENDED", "TEMPORARY_ENTITLEMENT_GRANT",
      "REFUND_REVERSED", "INVOICE_ISSUANCE", "TEST",
    ];
    for (const type of documented) {
      const event = subscriptionEvent(type);
      if (event === null) expect(UNTRACKED_REVENUECAT_TYPES).toContain(type);
      else expect(ANALYTICS_EVENTS[event]).toMatchObject({ server: true });
    }
    const reached = new Set<string | null>(documented.map(subscriptionEvent));
    const server = Object.entries(ANALYTICS_EVENTS).filter(([, spec]) => "server" in spec).map(([name]) => name);
    for (const name of server) expect(reached).toContain(name);
    expect(subscriptionEvent("PURCHASE_COMPLETED")).toBeNull();
  });

  it("warns once about a type that maps to no catalog event", async () => {
    const { userId } = await account();
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    await deliver(purchase(userId, { id: crypto.randomUUID(), type: "SOMETHING_NEW" }));
    await deliver(purchase(userId, { id: crypto.randomUUID(), type: "SOMETHING_NEW" }));
    await deliver(purchase(userId, { id: crypto.randomUUID(), type: "TEST" }));
    const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("no analytics event"));
    warn.mockRestore();
    expect(lines).toEqual(["[eait] revenuecat: type SOMETHING_NEW maps to no analytics event"]);
    expect(sink.captured).toHaveLength(0);
  });
});

describe("a web purchase is forwarded to AppsFlyer by this webhook, not RevenueCat (ieat-app#3621)", () => {
  const AF = { ...base, revenueCatWebhookToken: TOKEN, appsflyerWebS2sToken: "s2s-token", appsflyerWebAppId: "web-123" };
  let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">> | null = null;
  const stubFetch = (impl: () => Promise<Response>) => {
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(impl as unknown as typeof fetch);
    return fetchSpy;
  };
  afterEach(() => { fetchSpy?.mockRestore(); fetchSpy = null; });
  /** The forward is fire-and-forget: let it run before asserting on it. */
  const settle = () => new Promise((r) => setTimeout(r, 20));
  const webTrial = (userId: string) =>
    purchase(userId, { id: crypto.randomUUID(), period_type: "TRIAL", store: "RC_BILLING", environment: "PRODUCTION" });

  it("an accepted account's web trial start reaches AppsFlyer once, and the answer is unchanged", async () => {
    mount(AF);
    const spy = stubFetch(async () => new Response(null, { status: 200 }));
    const { userId } = await account();
    await store.setWebAttributionConsent(userId, true);
    const res = await deliver(webTrial(userId));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, applied: true });
    await settle();
    expect(spy).toHaveBeenCalledTimes(1);
    const [target, init] = spy.mock.calls[0]! as unknown as [string, RequestInit];
    expect(target).toBe("https://events.appsflyer.com/v2.0/s2s/inapps/app/web/web-123");
    expect(JSON.parse(String(init.body))).toMatchObject({ user_id: { customer_user_id: userId }, event_name: "af_start_trial" });
  });

  it("a redelivered event reaches AppsFlyer once: only the first delivery is forwarded", async () => {
    mount(AF);
    const spy = stubFetch(async () => new Response(null, { status: 200 }));
    const { userId } = await account();
    await store.setWebAttributionConsent(userId, true);
    const delivery = webTrial(userId);
    expect((await deliver(delivery)).status).toBe(200);
    expect((await deliver(delivery)).status).toBe(200);
    await settle();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("a declined account's web purchase reaches nothing", async () => {
    mount(AF);
    const spy = stubFetch(async () => new Response(null, { status: 200 }));
    const { userId } = await account();
    await store.setWebAttributionConsent(userId, false);
    expect((await deliver(webTrial(userId))).status).toBe(200);
    await settle();
    expect(spy).not.toHaveBeenCalled();
  });

  it("still answers what it answered before when the fetch rejects", async () => {
    mount(AF);
    stubFetch(async () => { throw new TypeError("network down"); });
    const error = spyOn(console, "error").mockImplementation(() => {});
    try {
      const { userId, token } = await account();
      await store.setWebAttributionConsent(userId, true);
      const id = crypto.randomUUID();
      const res = await deliver({ ...webTrial(userId), id });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true, applied: true });
      await settle();
      expect(entitlementActive((await profile(token)).entitlement.expiresAt, Date.now())).toBe(true);
      expect(error).toHaveBeenCalledWith(`[eait] appsflyer web purchase failed, event ${id} INITIAL_PURCHASE: TypeError`);
    } finally { error.mockRestore(); }
  });
});
