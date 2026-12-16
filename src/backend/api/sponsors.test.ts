// The GitHub Sponsors webhook (calodex_app#4521): signature, one code per sponsor per tier, delivery,
// and redemption of the sponsor kinds, which never touches the campaign codes.

import { beforeEach, describe, expect, it } from "bun:test";
import { configDefaults, type Config } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { memoryStore } from "../store.memory.ts";
import type { Store } from "../store.ts";
import type { EngineDeps } from "../engine/index.ts";
import { redeemPromo } from "../engine/promo-code.ts";
import { fakePush } from "../push/fake.ts";
import { fakeAnalytics } from "../analytics/fake.ts";
import { logMail } from "../mail/log.ts";
import type { MailPort } from "../mail/port.ts";
import { AuthError, type Verifier } from "../auth/verify.ts";
import { createRouter } from "./routes.ts";
import { GITHUB_SPONSORS_PATH } from "./sponsors.ts";

const SECRET = "gh-sponsors-secret-long-enough-000";
const verifier: Verifier = {
  async verify() { throw new AuthError("invalid"); },
  async verifyAppleNotification() { throw new AuthError("invalid"); },
};

let store: Store;
let handle: (req: Request) => Promise<Response>;
let deps: EngineDeps;
let sent: { to: string; subject: string; text: string }[];
let publicEmail: string | null;
let mailDown: boolean;

function mount(over: Partial<Config> = {}) {
  const config: Config = {
    ...configDefaults(), port: 0, databaseUrl: "memory://test", llmProvider: "demo", llmModel: "demo", llmApiKey: "unused",
    githubSponsorsWebhookSecret: SECRET, mailProvider: "resend", resendApiKey: "re_test", alertEmail: "ops@example.com", ...over,
  };
  store = memoryStore();
  sent = []; mailDown = false;
  const mail: MailPort = {
    ...logMail(),
    async sendAlert(to, subject, text) { if (mailDown) throw new Error("down"); sent.push({ to, subject, text }); },
  };
  deps = { store, config, llm: demoPorts(), push: fakePush(), mail, analytics: fakeAnalytics(),
    githubEmail: async () => publicEmail };
  handle = createRouter(deps, store, verifier);
}

beforeEach(() => { publicEmail = "sponsor@example.com"; mount(); });

const sign = async (body: string, secret: string) => {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return "sha256=" + Buffer.from(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))).toString("hex");
};

const event = (price: number, action = "created", over: Record<string, unknown> = {}) => ({
  action, sponsorship: { node_id: "S_1", sponsor: { id: 42, login: "octo" },
    tier: { monthly_price_in_dollars: price, is_one_time: false }, ...over },
});

const deliver = async (body: unknown, opts: { secret?: string; name?: string } = {}) => {
  const raw = JSON.stringify(body);
  return handle(new Request(`http://localhost${GITHUB_SPONSORS_PATH}`, {
    method: "POST",
    headers: { "x-github-event": opts.name ?? "sponsorship", "x-hub-signature-256": await sign(raw, opts.secret ?? SECRET) },
    body: raw,
  }));
};

describe("GitHub Sponsors webhook", () => {
  it("is absent without a secret", async () => {
    mount({ githubSponsorsWebhookSecret: "" });
    expect((await deliver(event(5))).status).toBe(404);
  });

  it("refuses a bad signature and writes nothing", async () => {
    expect((await deliver(event(5), { secret: "wrong" })).status).toBe(401);
    expect(await store.sponsorCodes()).toEqual([]);
  });

  it("issues a 2-month code for $5 and a 1-year code for $25, and mails it to the sponsor", async () => {
    expect((await deliver(event(5))).status).toBe(200);
    const [two] = await store.sponsorCodes();
    expect(two).toMatchObject({ sponsorId: "42", login: "octo", days: 60, sentTo: "sponsor@example.com" });
    expect(two!.code).toStartWith("SPONSOR2M-");
    expect(sent).toMatchObject([{ to: "sponsor@example.com" }]);
    expect(sent[0]!.text).toContain(two!.code);
    expect(sent[0]!.text).toContain("2 months");
    expect(sent[0]!.text).toStartWith("Thank you for sponsoring my work on GitHub.\n\n");

    mount();
    await deliver(event(25));
    const [year] = await store.sponsorCodes();
    expect(year).toMatchObject({ days: 365 });
    expect(year!.code).toStartWith("SPONSOR1Y-");
  });

  it("issues one code however often it is redelivered", async () => {
    await deliver(event(5));
    await deliver(event(5));
    expect(await store.sponsorCodes()).toHaveLength(1);
    expect(sent).toHaveLength(1);
  });

  it("swaps an unredeemed 2-month code for a 1-year one on an upgrade, never on a downgrade", async () => {
    await deliver(event(5));
    await deliver(event(25, "tier_changed"));
    await deliver(event(5, "tier_changed"));
    const codes = await store.sponsorCodes();
    expect(codes.map((c) => c.days)).toEqual([365]);
    expect(sent).toHaveLength(2);
  });

  it("ignores one-time tiers, cheaper tiers, other events and other actions", async () => {
    await deliver(event(5, "created", { tier: { monthly_price_in_dollars: 5, is_one_time: true } }));
    await deliver(event(2));
    await deliver(event(25, "cancelled"));
    expect((await deliver({ zen: "ok" }, { name: "ping" })).status).toBe(200);
    expect(await store.sponsorCodes()).toEqual([]);
  });

  it("alerts the operator with the code when GitHub gives no email", async () => {
    publicEmail = null;
    await deliver(event(5));
    const [c] = await store.sponsorCodes();
    expect(c!.sentTo).toBe("ops@example.com");
    expect(sent[0]!.text).toContain(c!.code);
    expect(sent[0]!.text).toContain("octo");
  });

  it("alerts the operator when the email lookup fails", async () => {
    deps.githubEmail = async () => { throw new Error("github answered 401"); };
    expect((await deliver(event(5))).status).toBe(200);
    expect(await store.sponsorCodes()).toMatchObject([{ sentTo: "ops@example.com" }]);
  });

  it("answers 502 on a failed send and delivers the same code on redelivery", async () => {
    mailDown = true;
    expect((await deliver(event(5))).status).toBe(502);
    const [before] = await store.sponsorCodes();
    expect(before!.sentTo).toBeNull();
    mailDown = false;
    await deliver(event(5));
    expect(await store.sponsorCodes()).toMatchObject([{ code: before!.code, sentTo: "sponsor@example.com" }]);
  });

  it("marks nothing sent when this instance cannot send mail", async () => {
    mount({ mailProvider: "log" });
    await deliver(event(5));
    expect(await store.sponsorCodes()).toMatchObject([{ sentTo: null }]);
    expect(sent).toEqual([]);
  });

  it("redeems a sponsor code once, even after a campaign code", async () => {
    await store.putPromoCode({ code: "FRIENDS", kind: "free", days: 7, discountCode: null, percent: null, checkoutUrl: null, expiresAt: null, maxRedemptions: null });
    const user = await store.createUser("en");
    await deliver(event(5));
    const code = (await store.sponsorCodes())[0]!.code;
    expect(await redeemPromo(deps, user, "friends")).toMatchObject({ kind: "free" });
    expect(await redeemPromo(deps, user, code.toLowerCase())).toMatchObject({ kind: "free" });
    expect(Date.parse((await store.bonusUntil(user))!) - Date.now()).toBeGreaterThan(66 * 86_400_000);
    expect(await redeemPromo(deps, await store.createUser("en"), code)).toEqual({ kind: "promo-already" });
  });
});
