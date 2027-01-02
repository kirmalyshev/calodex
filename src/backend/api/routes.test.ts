import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { beforeEach, describe, expect, it, setSystemTime, spyOn } from "bun:test";
import { grantEveryAccount } from "../dev/grant.ts";
import {
  CHANNEL_HEADER, HEALTH_RETENTION_DAYS, IDEMPOTENCY_KEY, MAX_CLIENT_ID, MAX_USER_LINE, MAX_HEALTH_DAYS_PER_BATCH, MEAL_DATES_MAX_IDS, ROUTES, TIMEZONE_HEADER, emptyHealthDay,
  dateMinus, localDate, mealFingerprint, NDJSON, OUTCOME_UNKNOWN, type ChatHistoryResponse, type PairCodeResponse, type PhotoEvent, type MealLogged, type PhotoJob,
  type DaysResponse, type DiaryFingerprintsResponse, type MealDatesResponse, type MealRecord, type ProfileResponse, type PromoRedeemResponse, type MealProposed, type PendingMealsResponse,
  type ChatEntry, type WeightsResponse,
} from "@eait/shared";
import { DEFAULT_MEAL_REMINDERS } from "@eait/shared";
import { configDefaults, type Config } from "../config.ts";
import { DEMO_NOT_FOOD, demoPorts } from "../llm/demo.ts";
import { memoryStore } from "../store.memory.ts";
import type { Store, SwitchKey } from "../store.ts";
import { drainJobs, photoJob, startJobs } from "../engine/index.ts";
import type { EngineDeps } from "../engine/index.ts";
import type { LlmPorts } from "../llm/port.ts";
import { AuthError, type Verifier } from "../auth/verify.ts";
import { createRouter } from "./routes.ts";
import { claimCode } from "../engine/pairing.ts";
import { fakePush } from "../push/fake.ts";
import { logMail } from "../mail/log.ts";

/** 64 bytes that pass the engine's magic-byte check as a JPEG. */
const jpegBytes = (fill: number) => { const b = new Uint8Array(64).fill(fill); b[0] = 0xff; b[1] = 0xd8; return b; };

/**
 * A stand-in verifier. Accepts `ok:<provider>:<subject>` and rejects everything else.
 *
 * Signature/issuer/audience verification is the provider libraries' job and is not what these
 * tests are about — what IS tested here is the link/merge/switch logic that runs on the far side
 * of a successful verification, which is where this product's own bugs would live.
 */
const testVerifier: Verifier = {
  async verify(provider, idToken, nonce) {
    const [marker, p, subject] = idToken.split(":");
    if (marker !== "ok" || p !== provider || !subject) throw new AuthError("invalid");
    if (nonce !== undefined && nonce !== "good-nonce") throw new AuthError("nonce-mismatch");
    return { provider, subject };
  },
  // Apple's server-to-server notifications have their own suite against the REAL verifier and a
  // real key set — `apple-notifications.test.ts`. A fake here would prove nothing about them.
  async verifyAppleNotification() { throw new AuthError("not-in-these-tests"); },
};

const CONFIG: Config = {
  ...configDefaults(),
  port: 0, databaseUrl: "memory://test",
  llmProvider: "demo", llmModel: "demo", llmApiKey: "unused",
  appleAudiences: ["com.eait.fit.ios"], googleAudiences: ["test.apps.googleusercontent.com"],
};

let store: Store;
let handle: (req: Request) => Promise<Response>;

const url = (p: string) => `http://localhost${p}`;

const post = (p: string, body: unknown, token?: string) =>
  handle(new Request(url(p), {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  }));

const patch = (p: string, body: unknown, token: string) =>
  handle(new Request(url(p), {
    method: "PATCH",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  }));

const del = (p: string, body: unknown, token?: string) =>
  handle(new Request(url(p), {
    method: "DELETE",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  }));

const get = (p: string, token?: string) =>
  handle(new Request(url(p), { headers: token ? { authorization: `Bearer ${token}` } : {} }));

/** A meal on the record, bypassing the analysis path — for tests about what HOLDS one. */
const seedMeal = (userId: string) => store.insertMeal({
  id: crypto.randomUUID(), user_id: userId, ts: new Date().toISOString(), date: localDate("Europe/Berlin"),
  isFood: true, items: [{ name: "Rice", grams: 200 }, { name: "Chicken", grams: 150 }],
  kcal: 500, protein_g: 40, carbs_g: 56, fat_g: 8, satfat_g: 2, fiber_g: 1, sugar_g: 0.1,
  sodium_mg: 400, verdicts: { weight: "good" }, healthScore: null, confidence: "high", notes: "", corrected: false,
  model: "test",
});

/**
 * Register a device, sign it in with Google, and complete onboarding. Returns the bearer token.
 *
 * The sign-in is not ceremony: since S8 an account with no Apple or Google identity is anonymous
 * and every analysis is refused before it is charged — the tests below are about what a signed-in
 * account can do, so this makes one, through the same attach call the app makes at sign-up.
 */
async function session(): Promise<string> {
  const res = await post(ROUTES.authDevice, { deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en-GB" });
  const { token } = await res.json() as { token: string };
  await post(ROUTES.authGoogle, { idToken: `ok:google:s-${crypto.randomUUID()}`, terms: true }, token);
  await patch(ROUTES.profile, {
    goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
    target_weight_kg: 65, activity: "some", pace: "steady", country: "gb",
    restrictions: [], complete_onboarding: true,
  }, token);
  return token;
}

/**
 * A declared body length, because since #208 these routes refuse a request that declares none.
 *
 * `new Request(url, { body: form })` sets no `content-length` — the header is added by the network
 * layer on the way out, and `Bun.serve` parses it back off the wire, so a handler in production
 * always sees one and a synthetic Request here does not. The value only has to be under the cap;
 * what is under test is the guard, not the arithmetic.
 */
const DECLARED_LENGTH = "1024";

/** A multipart photo upload. */
function photoRequest(token: string, files = 1, caption?: string): Request {
  const form = new FormData();
  for (let i = 0; i < files; i++) {
    form.append("photo", new File([jpegBytes(i + 1)], `m${i}.jpg`, { type: "image/jpeg" }));
  }
  if (caption) form.append("caption", caption);
  return new Request(url(ROUTES.photo), {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-length": DECLARED_LENGTH }, body: form,
  });
}

beforeEach(() => {
  store = grantEveryAccount(memoryStore(), 1_000_000);
  const deps: EngineDeps = { store, config: CONFIG, llm: demoPorts(), push: fakePush(), mail: logMail() };
  handle = createRouter(deps, store, testVerifier);
});

describe("auth", () => {
  it("serves health without a token — a probe that needs a session cannot tell dead from expired", async () => {
    const res = await get(ROUTES.health);
    expect(res.status).toBe(200);
  });

  it("serves the mark's three icon paths without a token — a tab bar is not a session", async () => {
    // calodex#1255: every head links /favicon.ico, /icon.svg and /apple-touch-icon.png. Any of them
    // answering 401 puts a console error on every page load — the empty `data:` icon that used to
    // suppress it is gone.
    const svg = await get("/icon.svg");
    expect(svg.status).toBe(200);
    expect(svg.headers.get("content-type")).toContain("image/svg+xml");
    expect(await svg.text()).toContain('id="eait-a1-bg"'); // the same drawing the heads interpolate

    const touch = await get("/apple-touch-icon.png");
    expect(touch.status).toBe(200);
    expect(touch.headers.get("content-type")).toBe("image/png");
    const png = new Uint8Array(await touch.arrayBuffer());
    expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    const view = new DataView(png.buffer);
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([180, 180]); // IHDR
    // iOS paints transparent corners black: the touch icon is the mark drawn SQUARE, so the
    // gradient runs to every edge and every pixel is opaque — the shape calodex.app's file is.
    // resvg's PNG is RGBA with filtered rows; unfilter to read the corners.
    expect(png[25]).toBe(6); // colour type 6 — RGBA
    const idat: number[] = [];
    for (let off = 8; off < png.length;) {
      const len = view.getUint32(off);
      if (new TextDecoder().decode(png.subarray(off + 4, off + 8)) === "IDAT") {
        idat.push(...png.subarray(off + 8, off + 8 + len));
      }
      off += 12 + len;
    }
    const raw = inflateSync(Uint8Array.from(idat));
    const stride = 180 * 4, px = new Uint8Array(180 * stride);
    for (let y = 0; y < 180; y++) {
      const f = raw[y * (stride + 1)]!;
      for (let x = 0; x < stride; x++) {
        const v = raw[y * (stride + 1) + 1 + x]!;
        const a = x >= 4 ? px[y * stride + x - 4]! : 0;
        const b = y > 0 ? px[(y - 1) * stride + x]! : 0;
        const c = x >= 4 && y > 0 ? px[(y - 1) * stride + x - 4]! : 0;
        const p = a + b - c;
        expect(f).toBeLessThanOrEqual(4);
        const pred = f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1
          : f === 4 ? (Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a
            : Math.abs(p - b) <= Math.abs(p - c) ? b : c) : 0;
        px[y * stride + x] = (v + pred) & 0xff;
      }
    }
    const corner = (x: number, y: number) => [...px.subarray(y * stride + x * 4, y * stride + x * 4 + 4)];
    expect(corner(0, 0)).toEqual([42, 133, 82, 255]);     // top: the gradient's first stop
    expect(corner(0, 179)).toEqual([30, 107, 60, 255]);   // bottom: its last — no flat wedge

    const ico = await get("/favicon.ico");
    expect(ico.status).toBe(200);
    const ib = new Uint8Array(await ico.arrayBuffer());
    expect([...ib.subarray(0, 4)]).toEqual([0, 0, 1, 0]);  // ICO magic, one entry
    expect([ib[6], ib[7]]).toEqual([64, 64]);
    expect([...ib.subarray(22, 26)]).toEqual([0x89, 0x50, 0x4e, 0x47]); // a PNG inside
  });

  it("has every head linking all three marks — one that drops them gets a 401 favicon back", () => {
    for (const file of ["../web/page/shell.ts", "./admin.page.ts", "../index.ts", "../../frontend/server/index.ts"]) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      for (const href of ["/favicon.ico", "/icon.svg", "/apple-touch-icon.png"]) {
        expect(source).toContain(`href="${href}"`);
      }
      expect(source).not.toContain('href="data:,"');
    }
  });

  it("says the analyzer is canned only when the canned PORTS are the ones answering", async () => {
    // THE FIELD THIS ONCE READ WAS DECORATIVE. It was `config.llmProvider`, which `demoConfig()`
    // writes and nothing in `src/` reads — `index.ts` chooses the ports from `process.argv` alone.
    // `EAIT__BACKEND__LLM_PROVIDER=demo` would therefore have produced `demo:true` from a process
    // serving every request through the real, billed analyzer, and `scripts/screenshots.sh` would
    // then refuse App Store frames it could have taken honestly. This is that case: config still
    // says demo, the ports answering do not.
    const real = { ...demoPorts(), canned: false };
    const handleReal = createRouter(
      { store, config: CONFIG, llm: real, push: fakePush(), mail: logMail() },
      store, testVerifier,
    );
    expect(CONFIG.llmProvider).toBe("demo");
    expect(await (await handleReal(new Request(url(ROUTES.health)))).json()).toEqual({ ok: true, demo: false });
  });

  it("says on health whether the analyzer is the canned one", async () => {
    // `scripts/screenshots.sh` is the caller that needs this and the reason it exists. A frame
    // shot against the demo analyzer carries "Demo analyzer — these numbers are canned" in the
    // picture, and that frame goes to App Store Connect and onto the landing page; #66 is what
    // that costs. The script cannot see pixels and could not see the backend either, so the walk
    // was guarded by a comment. It is a boolean and not the provider's name: which vendor is
    // answering is nobody's business on an unauthenticated probe, and canned-or-not is the only
    // part the caller can act on.
    // The harness runs `demoPorts()`, which is the canned analyzer itself.
    const res = await get(ROUTES.health);
    expect(await res.json()).toEqual({ ok: true, demo: true });
  });

  it("401s every other route without a token", async () => {
    for (const p of [ROUTES.profile, ROUTES.day, ROUTES.week]) {
      expect((await get(p)).status).toBe(401);
    }
    expect((await post(ROUTES.messages, { text: "hi" })).status).toBe(401);
  });

  it("401s a token that was never issued", async () => {
    expect((await get(ROUTES.profile, "not-a-real-token")).status).toBe(401);
  });

  it("rejects a short device id — a guessable one is an impersonatable one", async () => {
    const res = await post(ROUTES.authDevice, { deviceId: "short" });
    expect(res.status).toBe(400);
  });

  it("returns created=true once, then false for the same device", async () => {
    const deviceId = crypto.randomUUID() + crypto.randomUUID();
    const first = await (await post(ROUTES.authDevice, { deviceId })).json() as { created: boolean; userId: string };
    const second = await (await post(ROUTES.authDevice, { deviceId })).json() as { created: boolean; userId: string };
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.userId).toBe(first.userId);
  });

  it("narrows an unsupported locale to en rather than 400-ing the first request the app makes", async () => {
    const res = await post(ROUTES.authDevice, { deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "yi-IL" });
    const { token } = await res.json() as { token: string };
    const view = await (await get(ROUTES.profile, token)).json() as { profile: { lang: string } };
    expect(view.profile.lang).toBe("en");
  });
});

describe("profile", () => {
  it("422s a target weight below the healthy band, with the minimum it would take", async () => {
    const res = await post(ROUTES.authDevice, { deviceId: crypto.randomUUID() + crypto.randomUUID() });
    const { token } = await res.json() as { token: string };
    await patch(ROUTES.profile, { height_cm: 170 }, token);
    const bad = await patch(ROUTES.profile, { target_weight_kg: 40 }, token);
    expect(bad.status).toBe(422);
    const body = await bad.json() as { reason: string; minHealthyKg: number };
    expect(body.reason).toBe("target-weight-below-healthy-bmi");
    expect(body.minHealthyKg).toBe(54);
  });

  it("returns the target basis so the app can explain the number", async () => {
    const token = await session();
    const view = await (await get(ROUTES.profile, token)).json() as {
      targets: { kcal: number }; basis: { tdee: number; floorApplied: boolean }; onboarded: boolean;
    };
    expect(view.onboarded).toBe(true);
    expect(view.basis.tdee).toBeGreaterThan(0);
    expect(view.targets.kcal).toBeGreaterThanOrEqual(1200);
  });

  // ieat-app#4063 — pre-#4033 app JS reads `voiceInputEnabled`, so it must never be true again:
  // that JS has no on-device-or-nothing refusal. Clients enforcing on-device recognition read
  // `voiceInputOnDevice`, which follows the admin's `voice.input` switch on both profile views.
  it("never turns voiceInputEnabled on, and sends voiceInputOnDevice with the switch", async () => {
    type VoiceFlags = { voiceInputEnabled?: boolean; voiceInputOnDevice?: boolean };
    const token = await session();
    const flags = async () => (await (await get(ROUTES.profile, token)).json() as VoiceFlags);
    expect(await flags()).toMatchObject({ voiceInputEnabled: false, voiceInputOnDevice: false });

    // The PATCH answers the same pair — its view is assembled separately from GET's.
    const patchedOff = await patch(ROUTES.profile, { height_cm: 170 }, token);
    expect((await patchedOff.json()) as VoiceFlags).toMatchObject({ voiceInputEnabled: false, voiceInputOnDevice: false });

    await store.setSwitch("voice.input", true, crypto.randomUUID());
    expect(await flags()).toMatchObject({ voiceInputEnabled: false, voiceInputOnDevice: true });

    const patchedOn = await patch(ROUTES.profile, { height_cm: 171 }, token);
    expect((await patchedOn.json()) as VoiceFlags).toMatchObject({ voiceInputEnabled: false, voiceInputOnDevice: true });
  });

  // The distribution channel (ieat-app#2899) rides on the profile read, best-effort.
  describe("the x-eait-channel header", () => {
    const getWith = (token: string, channel?: string) => handle(new Request(url(ROUTES.profile), {
      headers: { authorization: `Bearer ${token}`, ...(channel === undefined ? {} : { [CHANNEL_HEADER]: channel }) },
    }));
    const stored = async () => {
      const rows = (await store.adminListUsers({ limit: 10, today: "2026-11-15" })).rows;
      expect(rows.length).toBe(1);
      return { channel: rows[0]!.channel, channelFirst: rows[0]!.channelFirst };
    };

    it("stores a known channel", async () => {
      const token = await session();
      expect((await getWith(token, "testflight")).status).toBe(200);
      expect(await stored()).toEqual({ channel: "testflight", channelFirst: "testflight" });
    });

    it("stores nothing for an unknown value or no header, and still answers the profile", async () => {
      const token = await session();
      for (const v of ["TestFlight", "enterprise", ""]) {
        const res = await getWith(token, v);
        expect(res.status).toBe(200);
        expect(((await res.json()) as ProfileResponse).onboarded).toBe(true);
      }
      expect((await getWith(token)).status).toBe(200);
      expect(await stored()).toEqual({ channel: null, channelFirst: null });
    });

    it("answers the profile when the channel write fails", async () => {
      const token = await session();
      store.setChannel = async () => { throw new Error("down"); };
      expect((await getWith(token, "dev")).status).toBe(200);
    });
  });

  // #77. The paywall is operator configuration the client is TOLD — computed and formatted
  // server-side, so the browser calculates nothing and the bundle compiles no price.
  describe("paywall", () => {
    const SELLING: Config["webPaywall"] = {
      yearlyCheckoutUrl: "https://pay.rev.cat/y/{userId}",
      monthlyCheckoutUrl: "https://pay.rev.cat/m/{userId}",
      yearlyPrice: 39.99,
      monthlyPrice: 4.99,
      yearlyTrialDays: 7,
      monthlyTrialDays: 0,
      exitOfferCheckoutUrl: "https://pay.rev.cat/u/{userId}",
      exitOfferPrice: 23.99,
      exitOfferRegularPrice: 39.99,
      currency: "EUR",
    };

    const sessionFor = async (webPaywall: Config["webPaywall"], locale = "en-GB",
        switches: Partial<Record<SwitchKey, boolean>> = {}) => {
      const s = memoryStore();
      for (const [key, enabled] of Object.entries(switches)) {
        await s.setSwitch(key as SwitchKey, enabled, crypto.randomUUID());
      }
      const h = createRouter(
        { store: s, config: { ...CONFIG, webPaywall }, llm: demoPorts(), push: fakePush(), mail: logMail() },
        s, testVerifier);
      const res = await h(new Request(url(ROUTES.authDevice), {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ deviceId: crypto.randomUUID() + crypto.randomUUID(), locale }),
      }));
      const { token } = await res.json() as { token: string };
      return { h, s, token };
    };

    const viewFor = async (webPaywall: Config["webPaywall"], locale = "en-GB",
        switches: Partial<Record<SwitchKey, boolean>> = {}) => {
      const { h, token } = await sessionFor(webPaywall, locale, switches);
      return (await (await h(new Request(url(ROUTES.profile), {
        headers: { authorization: `Bearer ${token}` },
      }))).json() as ProfileResponse);
    };

    it("sends both plans and the exit offer, priced and named for THIS account", async () => {
      // The offer needs the admin's web switch on top of its configuration (#3155).
      const view = await viewFor(SELLING, "en-GB", { "paywall.exit-offer.web": true });
      const userId = view.profile.user_id;
      expect(view.paywall.trialDays).toBe(7); // the one-release compatibility mirror of Yearly's
      expect(view.paywall.yearly?.trialDays).toBe(7);
      expect(view.paywall.monthly?.trialDays).toBe(0);
      // Every checkout already carries this account's id — `{userId}` is filled here, never by a
      // client, because the webhook grants the purchase to app_user_id and nothing else.
      expect(view.paywall.yearly).toEqual({
        checkoutUrl: `https://pay.rev.cat/y/${userId}`,
        price: "€39.99",
        pricePerMonth: "€3.33",
        // ieat-app#3359 — the web sheet carries the same per-month-plus-save line the phone
        // computes from StoreKit prices; the server derives it so the browser parses nothing.
        perMonthSave: "€3.33/month · save 33%",
        // ieat-app#3465 — the tag the Yearly row's name carries, the phone's `planSave`.
        save: "save 33%",
        trialDays: 7,
      });
      expect(view.paywall.monthly).toEqual({
        checkoutUrl: `https://pay.rev.cat/m/${userId}`,
        price: "€4.99",
        trialDays: 0,
      });
      expect(view.paywall.exitOffer).toEqual({
        checkoutUrl: `https://pay.rev.cat/u/${userId}`,
        price: "€23.99",
        // ieat-app#3442 (Kirill, 24 Nov 07:07): the struck price is twelve months of the monthly plan,
        // so "{percent} less than our monthly rate" is true by construction: 12 × €4.99 = €59.88.
        regularPrice: "€59.88",
        percentOff: 59,
        perMonth: "€2.00",
        trialDays: 0,
      });
    });

    it("formats the same prices in the account's own language", async () => {
      const view = await viewFor(SELLING, "de-DE", { "paywall.exit-offer.web": true });
      expect(view.paywall.yearly?.price).toBe("39,99 €");
      expect(view.paywall.exitOffer?.perMonth).toBe("2,00 €");
    });

    // #3155 — the admin's per-platform switch, sent on every response and OFF by default: a
    // configured offer whose switch is off is no offer, the same shape as one never configured.
    it("sends the exit-offer switches off by default, and then no offer however configured", async () => {
      const view = await viewFor(SELLING);
      expect(view.exitOfferEnabled).toEqual({ ios: false, web: false });
      expect(view.paywall.exitOffer).toBeNull();
    });

    it("gates the offer on the web switch alone — the ios one never speaks for it", async () => {
      const iosOnly = await viewFor(SELLING, "en-GB", { "paywall.exit-offer.ios": true });
      expect(iosOnly.exitOfferEnabled).toEqual({ ios: true, web: false });
      expect(iosOnly.paywall.exitOffer).toBeNull();
      const web = await viewFor(SELLING, "en-GB", { "paywall.exit-offer.web": true });
      const userId = web.profile.user_id;
      expect(web.exitOfferEnabled).toEqual({ ios: false, web: true });
      expect(web.paywall.exitOffer).toEqual({
        checkoutUrl: `https://pay.rev.cat/u/${userId}`,
        price: "€23.99", regularPrice: "€59.88", percentOff: 59, perMonth: "€2.00", trialDays: 0,
      });
    });

    it("arms nothing on the switch alone — an unconfigured offer stays no offer", async () => {
      const view = await viewFor({ ...SELLING, exitOfferCheckoutUrl: "" }, "en-GB",
        { "paywall.exit-offer.web": true });
      expect(view.exitOfferEnabled).toEqual({ ios: false, web: true });
      expect(view.paywall.exitOffer).toBeNull();
      // And the third leg: an offer whose own discount cannot stand is no offer, switch or no.
      // With a monthly plan the regular is twelve monthlies (#3442), so the leg is an offer that does
      // not undercut them; without one it is the configured regular price, as before.
      const noMath = await viewFor({ ...SELLING, exitOfferPrice: 59.88 }, "en-GB",
        { "paywall.exit-offer.web": true });
      expect(noMath.paywall.exitOffer).toBeNull();
      const noMonthly = await viewFor({ ...SELLING, monthlyCheckoutUrl: "", exitOfferRegularPrice: 0 }, "en-GB",
        { "paywall.exit-offer.web": true });
      expect(noMonthly.paywall.exitOffer).toBeNull();
    });

    it("re-reads the switch per response — a flip back off disarms what was armed", async () => {
      const { h, s, token } = await sessionFor(SELLING, "en-GB", { "paywall.exit-offer.web": true });
      const view = async () => (await (await h(new Request(url(ROUTES.profile), {
        headers: { authorization: `Bearer ${token}` },
      }))).json() as ProfileResponse);
      expect((await view()).paywall.exitOffer).not.toBeNull();
      await s.setSwitch("paywall.exit-offer.web", false, crypto.randomUUID());
      const off = await view();
      expect(off.exitOfferEnabled).toEqual({ ios: false, web: false });
      expect(off.paywall.exitOffer).toBeNull();
    });

    it("PATCH answers the same flags and the same gate", async () => {
      const { h, token } = await sessionFor(SELLING, "en-GB", { "paywall.exit-offer.web": true });
      const res = await h(new Request(url(ROUTES.profile), {
        method: "PATCH",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ height_cm: 171 }),
      }));
      const body = await res.json() as ProfileResponse;
      expect(body.exitOfferEnabled).toEqual({ ios: false, web: true });
      expect(body.paywall.exitOffer).not.toBeNull();
    });

    it("sends an empty paywall — plans null, offer null — when the host sells nothing", async () => {
      const view = await viewFor({ ...SELLING,
        yearlyCheckoutUrl: "", monthlyCheckoutUrl: "", exitOfferCheckoutUrl: "" });
      expect(view.paywall).toEqual({ trialDays: 7, yearly: null, monthly: null, exitOffer: null,
        promoCheckoutUrl: null, promoYearly: null, termsUrl: "", privacyUrl: "" });
    });
  });
});

describe("photo", () => {
  it("logs one meal from several angles of it", async () => {
    const token = await session();
    const res = await handle(photoRequest(token, 3, "flat white and a pastry"));
    expect(res.status).toBe(200);
    const body = await res.json() as { kind: string; mealId: string };
    expect(body.kind).toBe("logged");

    const dayView = await (await get(ROUTES.day, token)).json() as { meals: unknown[] };
    expect(dayView.meals).toHaveLength(1); // one meal, not three
  });

  it("records the max edge the photo was resized to, and none when absent or out of range", async () => {
    const token = await session();
    const userId = (await store.userIdForToken(token))!;
    const post = async (n: number, edge?: string) => {
      const f = new FormData();
      f.append("photo", new File([jpegBytes(n)], "a.jpg", { type: "image/jpeg" }));
      if (edge !== undefined) f.append("maxEdge", edge);
      const res = await handle(new Request(url(ROUTES.photo), {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-length": DECLARED_LENGTH }, body: f,
      }));
      expect(res.status).toBe(200);
      return ((await res.json()) as { mealId: string }).mealId;
    };
    expect((await store.getMeal(userId, await post(1, "1280")))!.photo_max_edge).toBe(1280);
    expect((await store.getMeal(userId, await post(2)))!.photo_max_edge ?? null).toBeNull();
    expect((await store.getMeal(userId, await post(3, "100")))!.photo_max_edge ?? null).toBeNull();
    expect((await store.getMeal(userId, await post(4, "512")))!.photo_max_edge).toBe(512);
    expect((await store.getMeal(userId, await post(5, "2048")))!.photo_max_edge).toBe(2048);
    for (const [n, bad] of [[6, "511"], [7, "2049"], [8, "abc"], [9, ""]] as const) {
      expect((await store.getMeal(userId, await post(n, bad)))!.photo_max_edge ?? null).toBeNull();
    }
  });

  it("records the compression the photo was sent with on the meal, and nothing when none was sent", async () => {
    const token = await session();
    const userId = (await store.userIdForToken(token))!;
    const sent = new FormData();
    sent.append("photo", new File([jpegBytes(1)], "a.jpg", { type: "image/jpeg" }));
    sent.append("compression", "0.35");
    const res = await handle(new Request(url(ROUTES.photo), {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-length": DECLARED_LENGTH }, body: sent,
    }));
    expect(res.status).toBe(200);
    const logged = await res.json() as { mealId: string };
    expect((await store.getMeal(userId, logged.mealId))!.photo_compression).toBe(0.35);

    const plain = await (await handle(photoRequest(token))).json() as { mealId: string };
    expect((await store.getMeal(userId, plain.mealId))!.photo_compression ?? null).toBeNull();

    // Out of range or not a number is a field the comparison cannot group by — recorded as none,
    // not as a refusal: the photo still logs.
    const bad = new FormData();
    bad.append("photo", new File([jpegBytes(2)], "b.jpg", { type: "image/jpeg" }));
    bad.append("compression", "5");
    const badRes = await handle(new Request(url(ROUTES.photo), {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-length": DECLARED_LENGTH }, body: bad,
    }));
    expect(badRes.status).toBe(200);
    const badLogged = await badRes.json() as { mealId: string };
    expect((await store.getMeal(userId, badLogged.mealId))!.photo_compression ?? null).toBeNull();
  });

  it("records neither coefficient when a client keeps its own full-size copy (#4309)", async () => {
    const token = await session();
    const userId = (await store.userIdForToken(token))!;
    const f = new FormData();
    f.append("photo", new File([jpegBytes(1)], "a.jpg", { type: "image/jpeg" }));
    f.append("compression", "0.9");
    f.append("maxEdge", "4032");
    const res = await handle(new Request(url(ROUTES.photo), {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-length": DECLARED_LENGTH }, body: f,
    }));
    const meal = (await store.getMeal(userId, ((await res.json()) as { mealId: string }).mealId))!;
    expect([meal.photo_compression ?? null, meal.photo_max_edge ?? null]).toEqual([null, null]);
  });

  it("attaches another angle to a logged meal, and charges nothing for it (#304)", async () => {
    const token = await session();
    const logged = await (await handle(photoRequest(token))).json() as { mealId: string };

    const form = new FormData();
    form.append("photo", new File([jpegBytes(7)], "second.jpg", { type: "image/jpeg" }));
    const res = await handle(new Request(url(ROUTES.mealPhotos(logged.mealId)), {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-length": DECLARED_LENGTH }, body: form,
    }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ mealId: logged.mealId, photos: 2 });
    // The GET by position — the route `PhotoStrip` fetches — now answers for the new one.
    expect((await handle(new Request(url(ROUTES.mealPhoto(logged.mealId, 1)), {
      headers: { authorization: `Bearer ${token}` },
    }))).status).toBe(200);
  });

  it("answers the attach once per repeat key: the same key twice stores the photos once (#5893)", async () => {
    const token = await session();
    const logged = await (await handle(photoRequest(token))).json() as { mealId: string };
    const at = url(ROUTES.mealPhotos(logged.mealId));
    const key = crypto.randomUUID();
    const post = (headers: Record<string, string>) => {
      const f = new FormData();
      f.append("photo", new File([jpegBytes(7)], "second.jpg", { type: "image/jpeg" }));
      return handle(new Request(at, {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-length": DECLARED_LENGTH, ...headers }, body: f,
      }));
    };

    // The header first, as the other two routes read it.
    const first = await post({ "idempotency-key": key });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ mealId: logged.mealId, photos: 2 });
    // The answer lost on the wire: the same key again is the SAME answer, and the meal gains nothing.
    const replay = await post({ "idempotency-key": key });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual({ mealId: logged.mealId, photos: 2 });
    expect(await store.getPhotos((await store.userIdForToken(token))!, logged.mealId)).toHaveLength(2);

    // The form field reads the same — and is REPEATED, or dropping it from the route would pass
    // for a keyless send that simply lands. The same field key twice stores the photos once.
    const fieldKey = crypto.randomUUID();
    const fieldPost = () => {
      const f = new FormData();
      f.append("photo", new File([jpegBytes(9)], "third.jpg", { type: "image/jpeg" }));
      f.append("clientId", fieldKey);
      return handle(new Request(at, {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-length": DECLARED_LENGTH }, body: f,
      }));
    };
    const third = await fieldPost();
    expect(await third.json()).toEqual({ mealId: logged.mealId, photos: 3 });
    const thirdReplay = await fieldPost();
    expect(await thirdReplay.json()).toEqual({ mealId: logged.mealId, photos: 3 });
    expect(await store.getPhotos((await store.userIdForToken(token))!, logged.mealId)).toHaveLength(3);
    // And a keyless send behaves as it always has.
    const plain = await post({});
    expect(await plain.json()).toEqual({ mealId: logged.mealId, photos: 4 });
  });

  it("guards the attach like the upload it is: length, size, a part, and the meal's owner", async () => {
    const token = await session();
    const logged = await (await handle(photoRequest(token))).json() as { mealId: string };
    const at = url(ROUTES.mealPhotos(logged.mealId));
    const auth = { authorization: `Bearer ${token}` };
    const withPhoto = () => {
      const f = new FormData();
      f.append("photo", new File([jpegBytes(7)], "s.jpg", { type: "image/jpeg" }));
      return f;
    };

    // No length at all is refused rather than read as zero — the #208 guard, on this route too.
    expect((await handle(new Request(at, { method: "POST", headers: { ...auth, "content-type": "multipart/form-data; boundary=x" } }))).status).toBe(411);
    expect((await handle(new Request(at, { method: "POST", headers: { ...auth, "content-length": String(50 * 1024 * 1024) }, body: new FormData() }))).status).toBe(413);
    expect((await handle(new Request(at, { method: "POST", headers: { ...auth, "content-length": DECLARED_LENGTH }, body: new FormData() }))).status).toBe(400);

    // Another account's meal id is 409 target-gone, never a hint that the meal exists.
    const other = await session();
    const res = await handle(new Request(at, { method: "POST", headers: { authorization: `Bearer ${other}`, "content-length": DECLARED_LENGTH }, body: withPhoto() }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "target-gone" });

    // Past the meal's own limit: a 400 naming the limit, and nothing stored.
    const many = new FormData();
    for (let i = 0; i < CONFIG.maxPhotosPerMeal; i++) many.append("photo", new File([jpegBytes(i + 20)], `x${i}.jpg`, { type: "image/jpeg" }));
    const over = await handle(new Request(at, { method: "POST", headers: { ...auth, "content-length": DECLARED_LENGTH }, body: many }));
    expect(over.status).toBe(400);
    expect(await over.json()).toEqual({ error: "too-many-photos", limit: CONFIG.maxPhotosPerMeal });

    // A HEIC is 415, the same status and the same sniff that guards the charge on the upload route.
    const heicForm = new FormData();
    heicForm.append("photo", new File([new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63])], "s.heic", { type: "image/heic" }));
    const bad = await handle(new Request(at, { method: "POST", headers: { ...auth, "content-length": DECLARED_LENGTH }, body: heicForm }));
    expect(bad.status).toBe(415);
  });

  it("400s an upload with no photo part", async () => {
    const token = await session();
    const res = await handle(new Request(url(ROUTES.photo), {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-length": DECLARED_LENGTH }, body: new FormData(),
    }));
    expect(res.status).toBe(400);
  });

  it("400s more photos than one meal can plausibly have", async () => {
    const token = await session();
    expect((await handle(photoRequest(token, 9))).status).toBe(400);
  });

  it("413s an oversized declared body before parsing it", async () => {
    const token = await session();
    const res = await handle(new Request(url(ROUTES.photo), {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-length": String(50 * 1024 * 1024) },
      body: new FormData(),
    }));
    expect(res.status).toBe(413);
  });

  it("411s a request that declares no length at all, rather than reading it as zero", async () => {
    // `Number(null)` is 0, so a chunked body with no `content-length` passed the guard and reached
    // `req.formData()` — the buffering the guard exists to prevent (#208). Absent is refused, the
    // same call `web/start.ts` already makes on the Apple callback. `maxRequestBodySize` is still
    // the real backstop; this is the cheap early refusal.
    const token = await session();
    const res = await handle(new Request(url(ROUTES.photo), {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "multipart/form-data; boundary=x" },
    }));
    expect(res.status).toBe(411);
  });

  // #708: the queue re-sends a turn whose answer was lost, under the id it was first sent with.
  it("answers a re-sent photo or message from the first, logging and charging once", async () => {
    const token = await session();
    const userId = (await store.userIdForToken(token))!;
    const clientId = crypto.randomUUID();
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    const withId = () => {
      const form = new FormData();
      form.append("photo", new File([jpegBytes(1)], "m.jpg", { type: "image/jpeg" }));
      form.append("clientId", clientId);
      form.append("capturedAt", yesterday);
      return new Request(url(ROUTES.photo), {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-length": DECLARED_LENGTH, accept: NDJSON },
        body: form,
      });
    };
    const last = async (res: Response) => JSON.parse((await res.text()).trim().split("\n").at(-1)!) as { kind: string; date?: string };
    const first = await last(await handle(withId()));
    const again = await last(await handle(withId()));
    expect(first.kind).toBe("logged");
    expect(again).toEqual(first);
    // Dated by the capture, in the server's zone.
    expect(first.date).toBe(localDate(CONFIG.timezone, new Date(yesterday)));
    expect(await store.countUserAnalyses(userId)).toBe(1);

    const said = crypto.randomUUID();
    const one = await (await post(ROUTES.messages, { text: "how much protein?", clientId: said }, token)).json();
    const two = await (await post(ROUTES.messages, { text: "how much protein?", clientId: said }, token)).json();
    expect(two).toEqual(one);
    expect(await store.countUserAnalyses(userId)).toBe(2);
    const thread = await (await get(ROUTES.messages, token)).json() as { entries: { role: string; clientId?: string | null }[] };
    expect(thread.entries.filter((e) => e.clientId === said)).toHaveLength(1);
  });

  // #414: a turn id that never had a job row is not a running job. Its kept answer is served, and
  // an unsettled claim — a turn the pre-jobs version accepted, dead long past its bound by now —
  // is the unknown, not a "running" that no worker holds.
  it("reads a bare turn through the job route as its outcome, never as running", async () => {
    const token = await session();
    const userId = (await store.userIdForToken(token))!;
    const unsettled = crypto.randomUUID();
    await store.claimTurn(userId, unsettled);
    const res = await get(ROUTES.photoJob(unsettled), token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ kind: "settled", jobId: unsettled, result: { kind: OUTCOME_UNKNOWN } });
    const answered = crypto.randomUUID();
    await store.claimTurn(userId, answered);
    await store.settleTurn(userId, answered, { kind: "subscription-required" });
    const got = await get(ROUTES.photoJob(answered), token);
    expect(await got.json()).toEqual({ kind: "settled", jobId: answered, result: { kind: "subscription-required" } });
    expect((await get(ROUTES.photoJob(crypto.randomUUID()), token)).status).toBe(404);
  });

  // A replay calls no model, so the address allowance is not what it spends — and a replay refused
  // there is held by the client, whose "Send again" is a NEW id: the second meal (#708 review).
  it("lets a re-sent turn past the address limit that a new turn meets", async () => {
    const token = await session();
    const deps: EngineDeps = { store, config: { ...CONFIG, analysisRateLimitPerDay: 1 }, llm: demoPorts(), push: fakePush(), mail: logMail() };
    handle = createRouter(deps, store, testVerifier);
    const said = crypto.randomUUID();
    const send = (key: string) => handle(new Request(url(ROUTES.messages), {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", [IDEMPOTENCY_KEY]: key },
      body: JSON.stringify({ text: "how much protein?", clientId: key }),
    }));
    const first = await send(said);
    expect(first.status).toBe(200);
    const again = await send(said);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(await first.json());
    expect((await send(crypto.randomUUID())).status).toBe(429);
  });

  it("402s an account with no subscription — the status the app opens the paywall on (#2364)", async () => {
    // No grant: an account as production creates it.
    store = memoryStore();
    const deps: EngineDeps = { store, config: CONFIG, llm: demoPorts(), push: fakePush(), mail: logMail() };
    handle = createRouter(deps, store, testVerifier);
    const token = await session();
    const res = await handle(photoRequest(token));
    expect(res.status).toBe(402);
    expect(await res.json()).toEqual({ error: "subscription-required" });
  });

  it("403s, not 401s, before onboarding — a 401 sends the client into a refresh loop it cannot win", async () => {
    const res = await post(ROUTES.authDevice, { deviceId: crypto.randomUUID() + crypto.randomUUID() });
    const { token } = await res.json() as { token: string };
    expect((await handle(photoRequest(token))).status).toBe(403);
  });
});

describe("chat and editing", () => {
  it("proposes, then logs on confirm", async () => {
    const token = await session();
    const proposed = await (await post(ROUTES.messages, { text: "two eggs and toast" }, token)).json() as
      { kind: string; pendingId: string };
    expect(proposed.kind).toBe("proposed");

    const confirmed = await (await post(ROUTES.pendingConfirm(proposed.pendingId), {}, token)).json() as { kind: string };
    expect(confirmed.kind).toBe("logged");
  });

  it("410s a confirm for a pending meal that is already gone", async () => {
    const token = await session();
    expect((await post(ROUTES.pendingConfirm(crypto.randomUUID()), {}, token)).status).toBe(410);
  });

  it("lists the caller's live proposals as their turns sent them, and forgets one once logged (#530)", async () => {
    const token = await session();
    const proposed = await (await post(ROUTES.messages, { text: "two eggs and toast" }, token)).json() as MealProposed;
    expect(proposed.kind).toBe("proposed");
    const listed = async (t: string) => (await (await get(ROUTES.pending, t)).json() as PendingMealsResponse).proposals;
    expect(await listed(token)).toEqual([proposed]);
    // Scoped by the caller: another account sees none of it.
    expect(await listed(await session())).toEqual([]);
    await post(ROUTES.pendingConfirm(proposed.pendingId), {}, token);
    expect(await listed(token)).toEqual([]);
  });

  it("400s an empty message rather than spending a model call on it", async () => {
    const token = await session();
    // A question comes back with the coach's chips, bounded like every other client-bound list.
    const asked = await (await post(ROUTES.messages, { text: "how's my week going?" }, token)).json() as
      { kind: string; text: string; suggestions?: string[] };
    expect(asked.kind).toBe("answered");
    expect(asked.text).toContain("Demo");
    expect(asked.suggestions!.length).toBeGreaterThan(0);
    expect(asked.suggestions!.length).toBeLessThanOrEqual(3);
    expect((await post(ROUTES.messages, { text: "   " }, token)).status).toBe(400);
    // The line is stored in the thread; the shared cap the app applies is the one the server enforces.
    expect((await post(ROUTES.messages, { text: "x".repeat(MAX_USER_LINE + 1) }, token)).status).toBe(400);
    expect((await handle(photoRequest(token, 1, "y".repeat(MAX_USER_LINE + 1)))).status).toBe(400);
  });

  it("serves the thread back, newest page first, with a cursor", async () => {
    const token = await session();
    await post(ROUTES.messages, { text: "how much protein?", clientId: "x".repeat(MAX_CLIENT_ID + 1) }, token);
    const res = await get(`${ROUTES.messages}?limit=1`, token);
    expect(res.status).toBe(200);
    const body = await res.json() as { entries: { role: string }[]; before: number | null };
    expect(body.entries.map((e) => e.role)).toEqual(["assistant"]);
    // An over-long client id is dropped, not refused: the turn went through.
    const all = await (await get(ROUTES.messages, token)).json() as { entries: { role: string; clientId?: string | null }[] };
    expect(all.entries[0]).toMatchObject({ role: "user", clientId: null });
    expect(body.before).not.toBeNull();
    expect((await get(ROUTES.messages)).status).toBe(401);
  });

  it("signs a coach answer as Gabie's, and never takes a speaker a client claims", async () => {
    const token = await session();
    const asked = await (await post(ROUTES.messages, { text: "how's my week going?" }, token)).json() as { kind: string; speaker?: string };
    // S9: Gabie answers in Chat — the wire says so.
    expect(asked).toMatchObject({ kind: "answered", speaker: "gabie" });
    // A scripted line is Calodex's even when the client tries to sign it as somebody else's.
    const forged = await post(ROUTES.messagesLines, { lines: [{ role: "assistant", scripted: "camera-closed", speaker: "gabie" }] }, token);
    expect(forged.status).toBe(200);
    const { entries } = await (await get(ROUTES.messages, token)).json() as { entries: { role: string; kind: string; speaker?: string | null }[] };
    expect(entries.map((e) => [e.role, e.kind, e.speaker])).toEqual([
      ["user", "text", undefined], ["assistant", "text", "gabie"], ["assistant", "text", null],
    ]);
  });

  it("appends the user's words and scripted lines through /lines, and refuses assistant prose", async () => {
    const token = await session();
    const ok = await post(ROUTES.messagesLines, { lines: [
      { role: "user", text: "Lose weight" }, { role: "assistant", scripted: "camera-closed" },
    ] }, token);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ appended: 2 });
    const bad = await post(ROUTES.messagesLines, { lines: [{ role: "assistant", text: "I am Calodex" }] }, token);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "bad-line" });
    expect((await post(ROUTES.messagesLines, { lines: "x" }, token)).status).toBe(400);
    const page = await (await get(ROUTES.messages, token)).json() as { entries: { role: string }[] };
    expect(page.entries.map((e) => e.role)).toEqual(["user", "assistant"]);
    expect((await post(ROUTES.messagesLines, { lines: [] })).status).toBe(401);
  });

  it("edits a logged meal and recomputes its totals", async () => {
    const token = await session();
    const meal = await (await handle(photoRequest(token))).json() as { mealId: string };
    const res = await patch(ROUTES.meal(meal.mealId), { kcal: 321 }, token);
    expect(res.status).toBe(200);
    const body = await res.json() as { kind: string; analysis: { kcal: number }; totals: { kcal: number } };
    expect(body.kind).toBe("updated");
    expect(body.analysis.kcal).toBe(321);
    expect(body.totals.kcal).toBe(321);
  });

  it("ignores a client trying to paint its own verdicts on", async () => {
    // `EditMealRequest` has no `verdicts` field, but a client is not a type — it is JSON. The
    // engine recomputes from the user's caps regardless, which is what makes the rule real.
    const token = await session();
    const meal = await (await handle(photoRequest(token))).json() as { mealId: string };
    const body = await (await patch(
      ROUTES.meal(meal.mealId),
      { kcal: 9000, verdicts: { weight: "good", ldl: "good", kidneys: "good" } },
      token,
    )).json() as { analysis: { verdicts: Record<string, string> } };
    expect(body.analysis.verdicts.weight).toBe("bad"); // 9000kcal is not "good"
    expect(body.analysis.verdicts.ldl).toBeUndefined(); // never declared
    expect(body.analysis.verdicts.kidneys).toBeUndefined();
  });

  it("409s an edit whose meal does not exist", async () => {
    const token = await session();
    const res = await patch(ROUTES.meal(crypto.randomUUID()), { kcal: 1 }, token);
    expect(res.status).toBe(409);
  });

  it("cannot reach another session's meal", async () => {
    const a = await session();
    const b = await session();
    const meal = await (await handle(photoRequest(a))).json() as { mealId: string };
    expect((await patch(ROUTES.meal(meal.mealId), { kcal: 1 }, b)).status).toBe(409);
  });

  // #608. A user's own lines, by id. Both routes are scoped: another account's id is 409, never 404.
  //
  // There is no `GET /v1/meals/:id` route — only `PATCH` matches `mealMatch` in routes.ts, so a GET
  // on that path falls through to the router's own 404 regardless of whether the meal exists. The
  // brief's tests read the meal back that way; here they read it through `store.getMeal` instead,
  // resolving `userId` the way the file's other tests do (`store.userIdForToken`).
  describe("DELETE and PATCH /v1/messages/:id", () => {
    /** One photo turn; the user's photo line id and its meal id. */
    async function photoLine(token: string, caption?: string) {
      const logged = await (await handle(photoRequest(token, 1, caption))).json() as { kind: string; mealId: string };
      expect(logged.kind).toBe("logged");
      const { entries } = await (await get(ROUTES.messages, token)).json() as ChatHistoryResponse;
      const line = entries.find((e) => e.role === "user" && e.kind === "photo");
      if (!line) throw new Error("no photo line");
      return { lineId: line.id, mealId: logged.mealId, entries };
    }
    function editRequest(token: string, lineId: string, text: string, files = 0, stream = false): Request {
      const form = new FormData();
      form.append("text", text);
      for (let i = 0; i < files; i++) form.append("photo", new File([jpegBytes(i + 7)], `a${i}.jpg`, { type: "image/jpeg" }));
      return new Request(url(ROUTES.message(lineId)), {
        method: "PATCH", body: form,
        headers: { authorization: `Bearer ${token}`, "content-length": DECLARED_LENGTH, ...(stream ? { accept: "application/x-ndjson" } : {}) },
      });
    }

    it("deletes a photo line with its meal and cards; another account's id is 409", async () => {
      const token = await session();
      const { lineId, mealId } = await photoLine(token);
      expect((await del(ROUTES.message(lineId), {}, await session())).status).toBe(409);
      const res = await del(ROUTES.message(lineId), {}, token);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ kind: "deleted", mealId });
      const { entries } = await (await get(ROUTES.messages, token)).json() as ChatHistoryResponse;
      expect(entries.some((e) => e.id === lineId || (e.kind === "meal" && e.mealId === mealId))).toBe(false);
      const userId = (await store.userIdForToken(token))!;
      expect(await store.getMeal(userId, mealId)).toBeNull();
    });

    it("refuses to delete an assistant line", async () => {
      const token = await session();
      const { entries } = await photoLine(token);
      const card = entries.find((e) => e.role === "assistant")!;
      expect((await del(ROUTES.message(card.id), {}, token)).status).toBe(400);
    });

    it("edits a photo line: the numbers and the words change in place, as a stream", async () => {
      const token = await session();
      const { lineId, mealId, entries: before } = await photoLine(token, "rice");
      const res = await handle(editRequest(token, lineId, "rice, and an egg", 1, true));
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/x-ndjson");
      const lines = (await res.text()).split("\n").filter((l) => l.trim() !== "").map((l) => JSON.parse(l) as { kind: string });
      expect(lines.some((l) => l.kind === "item")).toBe(true);
      expect(lines.at(-1)).toMatchObject({ kind: "updated", mealId, via: "reanalysis" });
      const { entries } = await (await get(ROUTES.messages, token)).json() as ChatHistoryResponse;
      expect(entries.map((e) => e.id)).toEqual(before.map((e) => e.id));
      const line = entries.find((e) => e.id === lineId);
      expect(line && line.kind === "photo" ? line.text : null).toBe("rice, and an egg");
      const userId = (await store.userIdForToken(token))!;
      const meal = await store.getMeal(userId, mealId);
      expect(meal?.photos).toBe(2);
      expect(meal?.corrected).toBe(false);
    });

    it("answers JSON without the accept header, and 400 on a text line, 409 on another account's", async () => {
      const token = await session();
      const { lineId } = await photoLine(token);
      expect((await handle(editRequest(token, lineId, "x"))).status).toBe(200);
      expect((await handle(editRequest(await session(), lineId, "x"))).status).toBe(409);
      await post(ROUTES.messages, { text: "what is a good breakfast?" }, token);
      const { entries } = await (await get(ROUTES.messages, token)).json() as ChatHistoryResponse;
      const text = entries.findLast((e) => e.role === "user" && e.kind === "text")!;
      expect((await handle(editRequest(token, text.id, "y"))).status).toBe(400);
    });

    it("caps the words and the angles, and needs a length", async () => {
      const token = await session();
      const { lineId } = await photoLine(token);
      expect((await handle(editRequest(token, lineId, "x".repeat(MAX_USER_LINE + 1)))).status).toBe(400);
      const many = await handle(editRequest(token, lineId, "x", CONFIG.maxPhotosPerMeal));
      expect(many.status).toBe(400);
      expect(await many.json()).toMatchObject({ error: "too-many-photos" });
      const noLength = new Request(url(ROUTES.message(lineId)), { method: "PATCH", headers: { authorization: `Bearer ${token}`, "content-type": "multipart/form-data; boundary=x" } });
      expect((await handle(noLength)).status).toBe(411);
    });
  });

  // #61. The meal screen's delete: the same semantics as the line's, for a caller holding a meal id.
  describe("DELETE /v1/meals/:id", () => {
    /** Every way a line can name a meal: a photo line's and a card's `mealId`, a typed line's `pendingId`. */
    const namesMeal = (e: ChatEntry, mealId: string): boolean =>
      ((e.kind === "photo" || e.kind === "meal") && e.mealId === mealId) ||
      (e.role === "user" && e.kind === "text" && e.pendingId === mealId);

    it("deletes the meal, its photos, its cards and the line that carried it", async () => {
      const token = await session();
      const logged = await (await handle(photoRequest(token))).json() as { kind: string; mealId: string; date: string };
      expect(logged.kind).toBe("logged");
      const { entries } = await (await get(ROUTES.messages, token)).json() as ChatHistoryResponse;
      const line = entries.find((e) => e.role === "user" && e.kind === "photo" && e.mealId === logged.mealId);
      if (!line) throw new Error("no photo line");

      const res = await del(ROUTES.meal(logged.mealId), {}, token);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ kind: "deleted", mealId: logged.mealId, date: logged.date });

      const userId = (await store.userIdForToken(token))!;
      expect(await store.getMeal(userId, logged.mealId)).toBeNull();
      expect(await store.getPhotos(userId, logged.mealId)).toEqual([]);
      const after = await (await get(ROUTES.messages, token)).json() as ChatHistoryResponse;
      expect(after.entries.some((e) => e.id === line.id || namesMeal(e, logged.mealId))).toBe(false);
    });

    it("409s another account's meal id and an unknown one, deleting nothing", async () => {
      const token = await session();
      const logged = await (await handle(photoRequest(token))).json() as { mealId: string };
      const res = await del(ROUTES.meal(logged.mealId), {}, await session());
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ error: "target-gone" });
      expect((await del(ROUTES.meal(crypto.randomUUID()), {}, token)).status).toBe(409);
      // And nothing of the meal's owner's was touched.
      const userId = (await store.userIdForToken(token))!;
      expect(await store.getMeal(userId, logged.mealId)).not.toBeNull();
      const { entries } = await (await get(ROUTES.messages, token)).json() as ChatHistoryResponse;
      expect(entries.some((e) => namesMeal(e, logged.mealId))).toBe(true);
    });
  });
});

describe("diary", () => {
  it("400s a date that is not a calendar date", async () => {
    const token = await session();
    expect((await get(`${ROUTES.day}?date=2026-02-31`, token)).status).toBe(400);
    expect((await get(`${ROUTES.day}?date=nope`, token)).status).toBe(400);
  });

  it("400s an out-of-range week window", async () => {
    const token = await session();
    expect((await get(`${ROUTES.week}?days=0`, token)).status).toBe(400);
    expect((await get(`${ROUTES.week}?days=${HEALTH_RETENTION_DAYS + 1}`, token)).status).toBe(400);
    // The intake series on the health screen covers the same span as the health rows.
    expect((await get(`${ROUTES.week}?days=${HEALTH_RETENTION_DAYS}`, token)).status).toBe(200);
  });
});

// ── The range reads (#84) ───────────────────────────────────────────────────────────────────
//
// `GET /v1/diary/days` is what Home's week strip and Progress's "This week" bars read; the streak
// travels inside the same answer because a streak a client counted is a streak that disagrees.
// Dates here are written out relative to the server's zone — `localDate(CONFIG.timezone)` is what
// the engine calls "today", which is exactly the thing under test.

const aMeal = (userId: string, date: string, kcal: number): MealRecord => ({
  id: crypto.randomUUID(), user_id: userId, ts: `${date}T12:00:00.000Z`, date,
  isFood: true, items: [], kcal, protein_g: 10, carbs_g: 40, fat_g: 15, satfat_g: 4,
  fiber_g: 1, sugar_g: 1, sodium_mg: 10,
  verdicts: { weight: "good" }, healthScore: null, confidence: "high", notes: "", corrected: false, model: "test",
});

const TODAY = () => localDate(CONFIG.timezone);

describe("the days read", () => {
  it("answers every day of the range, oldest first, logged or empty", async () => {
    const token = await session();
    const uid = (await store.userIdForToken(token))!;

    const today = TODAY();
    const d = (back: number) => dateMinus(today, back);
    await store.insertMeal(aMeal(uid, d(2), 800));
    await store.insertMeal(aMeal(uid, d(2), 800));
    await store.insertMeal(aMeal(uid, d(0), 1600));

    const res = await get(`${ROUTES.days}?from=${d(3)}&to=${d(0)}`, token);
    expect(res.status).toBe(200);
    const out = await res.json() as DaysResponse;

    expect(out.days.map((day) => day.date)).toEqual([d(3), d(2), d(1), d(0)]);
    expect(out.days[0]).toMatchObject({ logged: false, kcal: 0, when: "past" });
    expect(out.days[1]).toMatchObject({ logged: true, kcal: 1600, when: "past" });
    expect(out.days[2]).toMatchObject({ logged: false, kcal: 0, when: "past" });
    expect(out.days[3]).toMatchObject({ logged: true, kcal: 1600, when: "today" });
    // The day's plan is sent once, not repeated per row: the session() profile's kcal target.
    const me = await (await get(ROUTES.profile, token)).json() as ProfileResponse;
    expect(out.targetKcal).toBe(me.targets.kcal);
    // Two logged days back, one blank between: the forgiving streak bends over it.
    expect(out.streak).toBe(2);
  });

  it("marks a day after today empty rather than zero — a day not yet is not a day eaten at zero", async () => {
    const token = await session();
    const today = TODAY();
    const res = await get(`${ROUTES.days}?from=${today}&to=${dateMinus(today, -2)}`, token);
    expect(res.status).toBe(200);
    const out = await res.json() as DaysResponse;
    expect(out.days.map((day) => day.when)).toEqual(["today", "future", "future"]);
    expect(out.days[1]!.logged).toBe(false);
    expect(out.days[1]!.kcal).toBeNull();
    expect(out.days[2]!.kcal).toBeNull();
  });

  it("counts the streak from yesterday while today is still open, and stops at a blank day", async () => {
    const token = await session();
    const uid = (await store.userIdForToken(token))!;
    const today = TODAY();
    const d = (back: number) => dateMinus(today, back);

    await store.insertMeal(aMeal(uid, d(1), 1600));
    await store.insertMeal(aMeal(uid, d(2), 1600));
    await store.insertMeal(aMeal(uid, d(3), 1600));
    // d(4) and d(5) blank → two in a row end the run at three, even though d(6) is also logged.
    await store.insertMeal(aMeal(uid, d(6), 1600));

    const out = await (await get(`${ROUTES.days}?from=${d(6)}&to=${today}`, token)).json() as DaysResponse;
    expect(out.streak).toBe(3);

    // One logged meal today and the same run reads four.
    await store.insertMeal(aMeal(uid, d(0), 1600));
    const today2 = await (await get(`${ROUTES.days}?from=${d(6)}&to=${today}`, token)).json() as DaysResponse;
    expect(today2.streak).toBe(4);
  });

  it("counts nobody else's meals", async () => {
    const token = await session();
    const other = (await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en")).userId;
    const today = TODAY();
    await store.insertMeal(aMeal(other, dateMinus(today, 1), 900));

    const out = await (await get(`${ROUTES.days}?from=${dateMinus(today, 2)}&to=${today}`, token)).json() as DaysResponse;
    expect(out.streak).toBe(0);
    expect(out.days.every((day) => !day.logged)).toBe(true);
  });

  it("answers meal fingerprints for the account's last eight days, every day explicit", async () => {
    const token = await session();
    const uid = (await store.userIdForToken(token))!;
    const today = TODAY();
    const oldest = dateMinus(today, 7);
    const yesterday = dateMinus(today, 1);
    const first = { ...aMeal(uid, today, 600), id: "00000000-0000-4000-8000-000000000001" };
    const second = { ...aMeal(uid, today, 700), id: "00000000-0000-4000-8000-000000000002" };
    const older = aMeal(uid, oldest, 800);
    const zero = { ...aMeal(uid, today, 0), protein_g: 0, carbs_g: 0, fat_g: 0, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0 };
    await store.insertMeal(second);
    await store.insertMeal(first);
    await store.insertMeal(older);
    await store.insertMeal(zero);
    await store.insertMeal(aMeal(uid, dateMinus(today, 8), 900));
    const other = (await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en")).userId;
    await store.insertMeal(aMeal(other, today, 900));

    const res = await get(ROUTES.diaryFingerprints, token);
    expect(res.status).toBe(200);
    const out = await res.json() as DiaryFingerprintsResponse;
    expect(out.today).toBe(today);
    expect(Object.keys(out.days).sort()).toEqual(Array.from({ length: 8 }, (_, i) => dateMinus(oldest, -i)));
    expect(out.days[today]!.map((m) => m.id)).toEqual([first.id, second.id]);
    expect(out.days[oldest]!.map((m) => m.id)).toEqual([older.id]);
    expect(out.days[yesterday]).toEqual([]);
    for (const row of [...out.days[today]!, ...out.days[oldest]!]) expect(row.h).toMatch(/^[0-9a-f]{8}$/);
    expect(out.days[today]!.find((row) => row.id === first.id)?.h).toBe(mealFingerprint(first));
    expect(out.days[dateMinus(today, 8)]).toBeUndefined();
  });

  it("answers a fresh account with eight empty fingerprint days and no token with 401", async () => {
    const { token } = await (await post(ROUTES.authDevice, {
      deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en",
    })).json() as { token: string };
    const res = await get(ROUTES.diaryFingerprints, token);
    expect(res.status).toBe(200);
    const out = await res.json() as DiaryFingerprintsResponse;
    expect(Object.keys(out.days)).toHaveLength(8);
    expect(Object.values(out.days)).toEqual(Array.from({ length: 8 }, () => []));
    expect((await get(ROUTES.diaryFingerprints)).status).toBe(401);
  });

  it("400s a missing, malformed or over-31-day span; 403s a fresh account", async () => {
    const token = await session();
    const today = TODAY();
    expect((await get(`${ROUTES.days}?from=${today}`, token)).status).toBe(400);
    expect((await get(`${ROUTES.days}?from=nope&to=${today}`, token)).status).toBe(400);
    // from AFTER to is an empty span, not a mistaken one.
    expect((await get(`${ROUTES.days}?from=${today}&to=${dateMinus(today, 1)}`, token)).status).toBe(400);
    expect((await get(`${ROUTES.days}?from=${dateMinus(today, 31)}&to=${today}`, token)).status).toBe(400);
    expect((await get(`${ROUTES.days}?from=${dateMinus(today, 30)}&to=${today}`, token)).status).toBe(200);

    // A fresh account answers like the sibling diary reads: an empty diary is not a refusal —
    // `day` and `week` both answer one, and so does this: every row empty, streak zero.
    const { token: fresh } = await (await post(ROUTES.authDevice, {
      deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en",
    })).json() as { token: string };
    const blank = await get(`${ROUTES.days}?from=${today}&to=${today}`, fresh);
    expect(blank.status).toBe(200);
    expect(await blank.json() as DaysResponse).toMatchObject({
      days: [{ date: today, logged: false, when: "today" }], streak: 0,
    });
  });
});

// `GET /v1/diary/meal-dates` answers the question the fingerprint window cannot (#1543): a meal a
// mirror once saw is either still there — on whichever day it NOW sits, a move included — or it is
// not, and `null` says that without the eight days having to cover it.
describe("the meal-dates read", () => {
  it("answers the day each asked meal sits on — existing, moved, deleted and somebody else's", async () => {
    const token = await session();
    const uid = (await store.userIdForToken(token))!;
    const today = TODAY();
    const kept = aMeal(uid, dateMinus(today, 3), 600);
    const moved = aMeal(uid, today, 700);
    const gone = aMeal(uid, today, 800);
    const other = (await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en")).userId;
    const foreign = aMeal(other, today, 900);
    await store.insertMeal(kept);
    await store.insertMeal(moved);
    await store.insertMeal(gone);
    await store.insertMeal(foreign);
    await store.updateMeal(uid, moved.id, { date: dateMinus(today, 1) });
    await store.deleteMeal(uid, gone.id);
    const unknown = crypto.randomUUID();

    const asked = [kept.id, moved.id, gone.id, foreign.id, unknown];
    const res = await get(`${ROUTES.mealDates}?ids=${asked.join(",")}`, token);
    expect(res.status).toBe(200);
    const out = await res.json() as MealDatesResponse;
    // Every asked id is a key: the day for what is held, an explicit null for what is not —
    // deleted and never-mine read identically, which is the scoping rule and not a loss.
    expect(out.dates).toEqual({
      [kept.id]: dateMinus(today, 3),
      [moved.id]: dateMinus(today, 1),
      [gone.id]: null,
      [foreign.id]: null,
      [unknown]: null,
    });
  });

  it("400s a missing, empty, malformed or over-long list — never a silent null", async () => {
    const token = await session();
    const uid = (await store.userIdForToken(token))!;
    const m = aMeal(uid, TODAY(), 500);
    await store.insertMeal(m);

    expect((await get(ROUTES.mealDates, token)).status).toBe(400);
    expect((await get(`${ROUTES.mealDates}?ids=`, token)).status).toBe(400);
    // One bad id poisons the whole list: dropping it would answer "deleted" for a typo.
    expect((await get(`${ROUTES.mealDates}?ids=${m.id},not-a-uuid`, token)).status).toBe(400);
    expect((await get(`${ROUTES.mealDates}?ids=${m.id},${m.id.slice(0, -1)}`, token)).status).toBe(400);
    // A second `ids=` parameter is refused rather than silently cut: answering half a list is a
    // quiet lie about the other half.
    expect((await get(`${ROUTES.mealDates}?ids=${m.id}&ids=${m.id}`, token)).status).toBe(400);
    const tooMany = Array.from({ length: MEAL_DATES_MAX_IDS + 1 }, () => crypto.randomUUID()).join(",");
    expect((await get(`${ROUTES.mealDates}?ids=${tooMany}`, token)).status).toBe(400);
    const justEnough = Array.from({ length: MEAL_DATES_MAX_IDS }, () => crypto.randomUUID()).join(",");
    expect((await get(`${ROUTES.mealDates}?ids=${justEnough}`, token)).status).toBe(200);

    // Duplicates are one key; ids compare in lower case and are answered exactly as asked.
    const res = await get(`${ROUTES.mealDates}?ids=${m.id},${m.id},${m.id.toUpperCase()}`, token);
    expect(res.status).toBe(200);
    expect(await res.json() as MealDatesResponse).toEqual({
      dates: { [m.id]: m.date, [m.id.toUpperCase()]: m.date },
    });
  });

  it("answers not-onboarded, never stale nulls, when a sign-in merge lands mid-read", async () => {
    // The asking account must be ANONYMOUS — only those merge away. A device token, a meal held.
    const { token } = await (await post(ROUTES.authDevice, {
      deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en",
    })).json() as { token: string };
    const anon = (await store.userIdForToken(token))!;
    const m = aMeal(anon, TODAY(), 500);
    await store.insertMeal(m);
    const real = (await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en")).userId;

    // A store whose merge commits as the meals are asked for. Whichever order the engine's two
    // reads run in, the merge lands inside the gap between them: profile read first keeps a live
    // profile over a meal read that sees the move — 200 with `null` for meals that live on under
    // the survivor — which is the answer this test refuses.
    const merging = new Proxy(store, {
      get: (t, prop, recv) => prop === "mealDates"
        ? async (userId: string, ids: string[]) => { await store.mergeUsers(userId, real); return store.mealDates(userId, ids); }
        : Reflect.get(t, prop, recv),
    });
    const deps: EngineDeps = { store: merging, config: CONFIG, llm: demoPorts(), push: fakePush(), mail: logMail() };
    const res = await createRouter(deps, merging, testVerifier)(
      new Request(url(`${ROUTES.mealDates}?ids=${m.id}`), { headers: { authorization: `Bearer ${token}` } }),
    );
    expect(res.status).toBe(403);
  });

  it("answers a fresh account explicit nulls, and no token 401", async () => {
    const { token } = await (await post(ROUTES.authDevice, {
      deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en",
    })).json() as { token: string };
    const id = crypto.randomUUID();
    const res = await get(`${ROUTES.mealDates}?ids=${id}`, token);
    expect(res.status).toBe(200);
    expect(await res.json() as MealDatesResponse).toEqual({ dates: { [id]: null } });
    expect((await get(`${ROUTES.mealDates}?ids=${id}`)).status).toBe(401);
  });
});

describe("the weights read", () => {
  const healthWeight = (date: string, kg: number) => ({ ...emptyHealthDay(date), weight_kg: kg });

  it("merges the health import and the typed log, the typed word winning a shared day", async () => {
    const token = await session();
    const uid = (await store.userIdForToken(token))!;
    const today = TODAY();

    // A HealthKit backfill, a typed correction on the same day, and an older typed one.
    await store.putHealthDays(uid, [healthWeight(today, 73.4), healthWeight(dateMinus(today, 10), 74.6)]);
    await store.putWeight(uid, today, 73.2);
    await store.putWeight(uid, dateMinus(today, 30), 75.0);

    const out = await (await get(`${ROUTES.weights}?range=90D`, token)).json() as WeightsResponse;
    // Oldest first — chart order — and each date once.
    expect(out.weights).toEqual([
      { date: dateMinus(today, 30), kg: 75.0, source: "manual" },
      { date: dateMinus(today, 10), kg: 74.6, source: "health" },
      { date: today, kg: 73.2, source: "manual" },
    ]);
    // `latest` is the log's newest entry, whatever the range left in.
    expect(out.latest).toEqual({ date: today, kg: 73.2, source: "manual" });
  });

  it("still names the latest weigh-in when the selected range holds none", async () => {
    // Store-level account, so no manual row lands today: the only weigh-in predates 90D.
    const { userId } = await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
    const token = await store.issueToken(userId);
    const today = TODAY();
    await store.putWeight(userId, dateMinus(today, 100), 75.5);

    const out = await (await get(`${ROUTES.weights}?range=90D`, token)).json() as WeightsResponse;
    // `weights` honours the range — the card's empty frame — while `latest` keeps the dated
    // figure the none-in-range state shows (design-pro on #95).
    expect(out.weights).toEqual([]);
    expect(out.latest).toEqual({ date: dateMinus(today, 100), kg: 75.5, source: "manual" });
  });

  it("answers no latest at all when nothing was ever logged", async () => {
    const { userId } = await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
    const token = await store.issueToken(userId);
    const out = await (await get(ROUTES.weights, token)).json() as WeightsResponse;
    expect(out.weights).toEqual([]);
    expect(out.latest).toBeNull();
  });

  it("bounds the log by the range, in the server's own timezone", async () => {
    const token = await session();
    const uid = (await store.userIdForToken(token))!;
    const today = TODAY();
    await store.putWeight(uid, today, 73.4);
    await store.putWeight(uid, dateMinus(today, 40), 74.4);  // inside 90D, outside nothing newer
    await store.putWeight(uid, dateMinus(today, 100), 75.5); // outside 90D
    await store.putWeight(uid, dateMinus(today, 200), 76.5); // outside 6M

    const d90 = await (await get(`${ROUTES.weights}?range=90D`, token)).json() as WeightsResponse;
    expect(d90.weights.map((w) => w.date)).toEqual([dateMinus(today, 40), today]);
    const m6 = await (await get(`${ROUTES.weights}?range=6M`, token)).json() as WeightsResponse;
    expect(m6.weights.map((w) => w.date)).toEqual([dateMinus(today, 100), dateMinus(today, 40), today]);
    const all = await (await get(`${ROUTES.weights}?range=all`, token)).json() as WeightsResponse;
    expect(all.weights.map((w) => w.date)).toEqual([
      dateMinus(today, 200), dateMinus(today, 100), dateMinus(today, 40), today,
    ]);
    // And nobody else's: another account's row never surfaces here.
    const other = (await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en")).userId;
    await store.putWeight(other, today, 50.0);
    expect((await (await get(`${ROUTES.weights}?range=all`, token)).json() as WeightsResponse).weights)
      .toHaveLength(4);
  });

  it("answers the BMI off the newest weigh-in and the profile's height (#118)", async () => {
    const token = await session();
    const uid = (await store.userIdForToken(token))!;
    const today = TODAY();
    await store.patchProfile(uid, { height_cm: 172 });
    await store.putWeight(uid, today, 73.4);
    const out = await (await get(`${ROUTES.weights}?range=90D`, token)).json() as WeightsResponse;
    expect(out.bmi).toEqual({ value: 24.8, range: "18.5-24.9" });
  });

  it("answers null without a height — and nothing to another account", async () => {
    const { userId } = await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
    const token = await store.issueToken(userId);
    await store.putWeight(userId, TODAY(), 73.4);
    const out = await (await get(ROUTES.weights, token)).json() as WeightsResponse;
    expect(out.bmi).toBeNull();
  });

  it("defaults to the board's first segment and refuses a range it does not know", async () => {
    const token = await session();
    const today = TODAY();
    expect((await get(`${ROUTES.weights}`, token)).status).toBe(200);
    expect((await get(`${ROUTES.weights}?range=90D`, token)).status).toBe(200);
    expect((await get(`${ROUTES.weights}?range=nope`, token)).status).toBe(400);
    void today;
  });
});

describe("the projection on the weights read", () => {
  // An account onboarded three days ago at 70kg aiming for 65 — hand-built rather than
  // session()'s, because the store-level patch can write the onboarded_at of a PAST day, which is
  // what the goal bar's "start" needs a history older than to prove it isn't reading it.
  const accountWeighed = async () => {
    const { userId } = await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
    const token = await store.issueToken(userId);
    const today = TODAY();
    await store.patchProfile(userId, {
      goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
      target_weight_kg: 65, activity: "some", pace: "steady", country: "gb", restrictions: [],
      onboarded_at: `${dateMinus(today, 3)}T08:00:00.000Z`,
    });
    return { token, userId, today };
  };

  it("projects the plan from the latest weigh-in, starting where the plan was set", async () => {
    const { token, userId, today } = await accountWeighed();
    // The onboarding-day weigh-in, a pre-onboarding health backfill that must NOT become the
    // start, and a health same-day reading that must not beat what she typed.
    await store.putHealthDays(userId, [
      { ...emptyHealthDay(dateMinus(today, 30)), weight_kg: 74.6 },
      { ...emptyHealthDay(dateMinus(today, 3)), weight_kg: 71.1 },
    ]);
    await store.putWeight(userId, dateMinus(today, 3), 70.0);
    await store.putWeight(userId, dateMinus(today, 1), 66.0);

    const out = await (await get(ROUTES.weights, token)).json() as WeightsResponse;
    expect(out.projection).not.toBeNull();
    // The current figure is the newest LOGGED weight, not the profile's stored 70.
    expect(out.projection!.currentKg).toBe(66);
    expect(out.projection!.targetKg).toBe(65);
    // And the start is the typed onboarding value — 70, not the 74.6 backfill and not the 71.1
    // the scale reported for the same morning (the typed row wins a shared date).
    expect(out.projection!.startKg).toBe(70);
    expect(out.projection!.weeks).toBeGreaterThan(0);
    expect(out.projection!.kgPerWeek).toBeGreaterThan(0);
    expect(out.projection!.month.length).toBeGreaterThan(0);
    expect(out.projection!.beyondHorizon).toBe(false);
  });

  it("falls back to the earliest weigh-in when nothing was logged after onboarding", async () => {
    const { token, userId, today } = await accountWeighed();
    // The whole log predates the account — a HealthKit backfill of a phone that had data long
    // before the install. The plan still needs somewhere to start from.
    await store.putHealthDays(userId, [
      { ...emptyHealthDay(dateMinus(today, 60)), weight_kg: 74.6 },
      { ...emptyHealthDay(dateMinus(today, 40)), weight_kg: 74.0 },
    ]);
    const out = await (await get(ROUTES.weights, token)).json() as WeightsResponse;
    expect(out.projection!.startKg).toBe(74.6);
    expect(out.projection!.currentKg).toBe(74.0);
  });

  it("uses the stored weight when nothing was ever logged", async () => {
    const { token } = await accountWeighed();
    const out = await (await get(ROUTES.weights, token)).json() as WeightsResponse;
    expect(out.projection!.currentKg).toBe(70);
    expect(out.projection!.startKg).toBe(70);
  });

  it("writes the typed weight to the day's weigh-in row, the last write winning", async () => {
    const token = await session();
    const today = TODAY();

    await patch(ROUTES.profile, { weight_kg: 69.5 }, token);
    await patch(ROUTES.profile, { weight_kg: 69.2 }, token);

    const out = await (await get(`${ROUTES.weights}?range=90D`, token)).json() as WeightsResponse;
    // One row for today — the second typing replaced the first, onboarding's own included.
    expect(out.weights.filter((w) => w.date === today))
      .toEqual([{ date: today, kg: 69.2, source: "manual" }]);
  });

  it("does not weigh-in on a patch that clears the weight", async () => {
    const token = await session();
    await patch(ROUTES.profile, { weight_kg: null }, token);
    const out = await (await get(`${ROUTES.weights}?range=90D`, token)).json() as WeightsResponse;
    // The onboarding PATCH's own row stands; the clear wrote nothing — null is not a weigh-in.
    expect(out.weights.filter((w) => w.date === TODAY())).toHaveLength(1);
  });

  it("answers null where no honest projection exists — a maintainer has nowhere to arrive", async () => {
    const res = await post(ROUTES.authDevice, { deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en" });
    const { token } = await res.json() as { token: string };
    await patch(ROUTES.profile, {
      goal: "maintain", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
      activity: "some", country: "gb", restrictions: [], complete_onboarding: true,
    }, token);
    const out = await (await get(ROUTES.weights, token)).json() as WeightsResponse;
    expect(out.projection).toBeNull();
  });
});

describe("health", () => {
  // These routes had no test at this layer at all: the batch cap, the window bounds and the
  // not-onboarded refusal were each enforced in exactly one place and asserted in none.
  const aDay = (date: string) => ({ ...emptyHealthDay(date), steps: 8000 });

  it("stores a batch and reads it back", async () => {
    const token = await session();
    const posted = await post(ROUTES.healthDays, { days: [aDay(localDate(CONFIG.timezone))] }, token);
    expect(posted.status).toBe(200);
    expect((await posted.json() as { accepted: number }).accepted).toBe(1);

    const read = await get(`${ROUTES.healthTrend}?days=30`, token);
    expect(read.status).toBe(200);
    expect((await read.json() as { days: unknown[] }).days).toHaveLength(1);
  });

  it("400s a batch larger than the contract allows", async () => {
    const token = await session();
    const days = Array.from({ length: MAX_HEALTH_DAYS_PER_BATCH + 1 }, () => aDay("2026-03-10"));
    expect((await post(ROUTES.healthDays, { days }, token)).status).toBe(400);
  });

  it("400s an out-of-range trend window", async () => {
    const token = await session();
    expect((await get(`${ROUTES.healthTrend}?days=0`, token)).status).toBe(400);
    expect((await get(`${ROUTES.healthTrend}?days=${HEALTH_RETENTION_DAYS + 1}`, token)).status).toBe(400);
    expect((await get(`${ROUTES.healthTrend}?days=nope`, token)).status).toBe(400);
    // Everything the server keeps, in one read: what the year view asks for.
    expect((await get(`${ROUTES.healthTrend}?days=${HEALTH_RETENTION_DAYS}`, token)).status).toBe(200);
  });

  it("403s an account that has not onboarded", async () => {
    // Health data is special-category and the basis for holding it is the consent given at the end
    // of onboarding. Accepting it before then would be storing it with no basis at all.
    const res = await post(ROUTES.authDevice, {
      deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en",
    });
    const { token } = await res.json() as { token: string };
    expect((await post(ROUTES.healthDays, { days: [aDay("2026-03-10")] }, token)).status).toBe(403);
    expect((await get(`${ROUTES.healthTrend}?days=7`, token)).status).toBe(403);
  });

  it("GET /v1/health/workouts returns only this account's workouts, newest first", async () => {
    const token = await session();
    const other = await session();
    const [today, yesterday] = [dateMinus(localDate(CONFIG.timezone), 1), dateMinus(localDate(CONFIG.timezone), 2)];
    const hk = (date: string, hour: number, over: Record<string, unknown> = {}) => ({
      id: crypto.randomUUID(), kind: 37,
      start: `${date}T${String(hour).padStart(2, "0")}:00:00.000Z`,
      end: `${date}T${String(hour).padStart(2, "0")}:32:00.000Z`,
      kcal: 231, activeEnergy: true, ...over,
    });
    const newer = hk(today, 12), older = hk(yesterday, 12);
    const foreign = hk(today, 13);
    const posted = await post(ROUTES.healthDays, {
      workouts: [
        { date: yesterday, items: [older] },
        { date: today, items: [newer] },
      ],
    }, token);
    expect(posted.status).toBe(200);
    expect((await post(ROUTES.healthDays, { workouts: [{ date: today, items: [foreign] }] }, other)).status).toBe(200);

    const read = await get(`${ROUTES.healthWorkouts}?days=7`, token);
    expect(read.status).toBe(200);
    const out = await read.json() as { workouts: { date: string; items: { id: string }[] }[] };
    expect(out.workouts.map((d) => d.date)).toEqual([today, yesterday]);
    expect(out.workouts[0]!.items[0]!.id).toBe(newer.id);
    expect(out.workouts.flatMap((d) => d.items).map((w) => w.id)).not.toContain(foreign.id);
    const otherOut = await (await get(`${ROUTES.healthWorkouts}?days=7`, other)).json() as { workouts: { items: { id: string }[] }[] };
    expect(otherOut.workouts.flatMap((d) => d.items).map((w) => w.id)).toEqual([foreign.id]);
  });

  it("more workout days than the batch limit is refused", async () => {
    const token = await session();
    const workouts = Array.from({ length: MAX_HEALTH_DAYS_PER_BATCH + 1 }, (_, i) => ({ date: `2026-03-${String((i % 28) + 1).padStart(2, "0")}`, items: [] }));
    expect((await post(ROUTES.healthDays, { workouts }, token)).status).toBe(400);
  });

  it("401s without a bearer token", async () => {
    expect((await post(ROUTES.healthDays, { days: [aDay("2026-03-10")] })).status).toBe(401);
    expect((await get(`${ROUTES.healthTrend}?days=7`)).status).toBe(401);
  });
});

describe("erasure", () => {
  it("deletes the account and invalidates its token", async () => {
    const token = await session();
    await handle(photoRequest(token));
    const res = await handle(new Request(url(ROUTES.account), {
      method: "DELETE", headers: { authorization: `Bearer ${token}` },
    }));
    expect(res.status).toBe(200);
    // The token is gone with the row, so the session cannot outlive the erasure.
    expect((await get(ROUTES.profile, token)).status).toBe(401);
  });
});

describe("errors", () => {
  it("404s an unknown path", async () => {
    const token = await session();
    expect((await get("/v1/nope", token)).status).toBe(404);
  });

  it("never returns an internal error message to the client", async () => {
    const exploding: EngineDeps = {
      store, config: CONFIG,
      llm: { ...demoPorts(), routeText: async () => { throw new Error("secret query text"); } }, push: fakePush(), mail: logMail(),
    };
    const token = await session();
    handle = createRouter(exploding, store, testVerifier);
    const res = await post(ROUTES.messages, { text: "hello" }, token);
    const body = JSON.stringify(await res.json());
    expect(body).not.toContain("secret query text");
  });
});

describe("sign in with apple / google", () => {
  /**
   * A device session whose account carries a meal — seeded directly, since an anonymous account
   * (S8) cannot log one. What the merge tests exercise is the account state they care about.
   */
  async function anonymousWithAMeal(): Promise<{ token: string; userId: string }> {
    const res = await post(ROUTES.authDevice, { deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en-GB" });
    const { token } = await res.json() as { token: string };
    await patch(ROUTES.profile, { goal: "lose", weight_kg: 80, complete_onboarding: true }, token);
    const { profile } = await (await get(ROUTES.profile, token)).json() as { profile: { user_id: string } };
    await seedMeal(profile.user_id);
    return { token, userId: profile.user_id };
  }

  const signIn = (provider: "apple" | "google", subject: string, token?: string, nonce?: string) =>
    post(
      provider === "apple" ? ROUTES.authApple : ROUTES.authGoogle,
      { idToken: `ok:${provider}:${subject}`, terms: true, ...(nonce ? { nonce } : {}) },
      token,
    );

  it("creates an account when a fresh install signs in with Apple", async () => {
    const res = await signIn("apple", "apple-sub-1");
    expect(res.status).toBe(200);
    const body = await res.json() as { outcome: string; token: string; onboarded: boolean };
    expect(body.outcome).toBe("created");
    expect(body.onboarded).toBe(false); // straight to onboarding
    expect((await get(ROUTES.profile, body.token)).status).toBe(200);
  });

  it("does the same for Google", async () => {
    const body = await (await signIn("google", "google-sub-1")).json() as { outcome: string };
    expect(body.outcome).toBe("created");
  });

  it("LINKS to the anonymous account and keeps its meals — the whole point", async () => {
    const { token, userId } = await anonymousWithAMeal();
    const body = await (await signIn("apple", "apple-sub-2", token)).json() as
      { outcome: string; userId: string; token: string };

    expect(body.outcome).toBe("linked");
    expect(body.userId).toBe(userId); // same account, not a new one
    const dayView = await (await get(ROUTES.day, body.token)).json() as { meals: unknown[] };
    expect(dayView.meals).toHaveLength(1); // the meal survived signing in
  });

  it("signs a returning user into their existing account on a new device", async () => {
    const first = await (await signIn("apple", "apple-sub-3")).json() as { userId: string; token: string };
    await patch(ROUTES.profile, {
      goal: "lose", sex: "male", weight_kg: 90, complete_onboarding: true,
    }, first.token);

    // A different install. No bearer token — a fresh device.
    const second = await (await signIn("apple", "apple-sub-3")).json() as
      { userId: string; outcome: string; onboarded: boolean };
    expect(second.outcome).toBe("switched");
    expect(second.userId).toBe(first.userId);
    expect(second.onboarded).toBe(true); // and it does NOT re-onboard them
  });

  it("MERGES an anonymous session's meals into the account it signs into", async () => {
    // The account already exists from an earlier device...
    const original = await (await signIn("apple", "apple-sub-4")).json() as { token: string; userId: string };
    await patch(ROUTES.profile, {
      goal: "lose", sex: "male", weight_kg: 90, complete_onboarding: true,
    }, original.token);
    await handle(photoRequest(original.token));

    // ...and now a NEW install logs a meal anonymously, then signs in as the same person.
    const anon = await anonymousWithAMeal();
    const merged = await (await signIn("apple", "apple-sub-4", anon.token)).json() as
      { outcome: string; userId: string; token: string; mergedMeals: number };

    expect(merged.outcome).toBe("merged");
    expect(merged.userId).toBe(original.userId);
    expect(merged.mergedMeals).toBe(1);

    // Both meals are now on one account.
    const dayView = await (await get(ROUTES.day, merged.token)).json() as { meals: unknown[] };
    expect(dayView.meals).toHaveLength(2);
  });

  it("invalidates the merged-away session's old token", async () => {
    const original = await (await signIn("apple", "apple-sub-5")).json() as { token: string };
    await patch(ROUTES.profile, { goal: "lose", weight_kg: 80, complete_onboarding: true }, original.token);
    const anon = await anonymousWithAMeal();
    await signIn("apple", "apple-sub-5", anon.token);
    // The old token pointed at an account that no longer exists. It must stop working rather than
    // silently start addressing someone else's diary.
    expect((await get(ROUTES.profile, anon.token)).status).toBe(401);
  });

  it("does NOT merge two accounts that both have real identities", async () => {
    const a = await (await signIn("apple", "apple-sub-6")).json() as { token: string; userId: string };
    await patch(ROUTES.profile, { goal: "lose", weight_kg: 80, complete_onboarding: true }, a.token);
    await handle(photoRequest(a.token));

    const b = await (await signIn("google", "google-sub-6")).json() as { token: string; userId: string };
    await patch(ROUTES.profile, { goal: "gain", weight_kg: 70, complete_onboarding: true }, b.token);
    await handle(photoRequest(b.token));

    // Signed into account B, now presenting account A's Apple identity.
    const res = await (await signIn("apple", "apple-sub-6", b.token)).json() as
      { outcome: string; userId: string; mergedMeals?: number };

    expect(res.outcome).toBe("switched");
    expect(res.userId).toBe(a.userId);
    expect(res.mergedMeals).toBeUndefined();
    // B is untouched — nothing was destroyed and nothing was guessed.
    expect((await (await get(ROUTES.day, b.token)).json() as { meals: unknown[] }).meals).toHaveLength(1);
  });

  it("links a second provider to the same account", async () => {
    const a = await (await signIn("apple", "apple-sub-7")).json() as { token: string; userId: string };
    const g = await (await signIn("google", "google-sub-7", a.token)).json() as
      { outcome: string; userId: string };
    expect(g.outcome).toBe("linked");
    expect(g.userId).toBe(a.userId);

    const { identities } = await (await get(ROUTES.identities, a.token)).json() as
      { identities: { provider: string }[] };
    expect(identities.map((i) => i.provider).sort()).toEqual(["apple", "google"]);
  });

  // ── Signing out everywhere (#247) ────────────────────────────────────────────────────────

  it("ends every session of this account, including the one that asked", async () => {
    // THE MITIGATION FOR #209. An intercepted pairing code buys a full session until it idles out;
    // this is the only thing that ends it.
    const a = await (await signIn("apple", "apple-signout-all")).json() as { token: string; userId: string };
    // A second session on the same account, the way a browser gets one.
    const second = await store.issueToken(a.userId);
    expect(await store.userIdForToken(second)).toBe(a.userId);

    const res = await post(ROUTES.authSignOutEverywhere, {}, a.token);
    expect(res.status).toBe(200);

    expect(await store.userIdForToken(second)).toBeNull();
    // The calling device too, which is correct and is what the button has to say.
    expect(await store.userIdForToken(a.token)).toBeNull();
    expect((await get(ROUTES.identities, a.token)).status).toBe(401);
  });

  it("is not account deletion: signing in again gets everything back", async () => {
    const a = await (await signIn("apple", "apple-signout-keeps")).json() as { token: string; userId: string };
    await post(ROUTES.authSignOutEverywhere, {}, a.token);
    // Signed out for real — otherwise the sign-in below would prove nothing.
    expect(await store.userIdForToken(a.token)).toBeNull();

    const again = await (await signIn("apple", "apple-signout-keeps")).json() as
      { userId: string; outcome: string };
    expect(again.userId).toBe(a.userId);
    expect(again.outcome).toBe("switched");
  });

  it("touches nobody else's sessions", async () => {
    const a = await (await signIn("apple", "apple-signout-mine")).json() as { token: string };
    const b = await (await signIn("google", "google-signout-theirs")).json() as { token: string };
    await post(ROUTES.authSignOutEverywhere, {}, a.token);
    expect((await get(ROUTES.identities, b.token)).status).toBe(200);
  });

  it("needs a session of its own", async () => {
    expect((await post(ROUTES.authSignOutEverywhere, {})).status).toBe(401);
  });

  it("is a POST, so nothing else can end a session on somebody's behalf", async () => {
    const token = await session();
    expect((await get(ROUTES.authSignOutEverywhere, token)).status).not.toBe(200);
    expect(await store.userIdForToken(token)).not.toBeNull();
  });

  // ── Unlinking (#246) ─────────────────────────────────────────────────────────────────────

  it("unlinks one provider and leaves the account and its other ways in", async () => {
    const a = await (await signIn("apple", "apple-unlink-1")).json() as { token: string; userId: string };
    await signIn("google", "google-unlink-1", a.token);

    const res = await del(ROUTES.identity("google"), {}, a.token);
    expect(res.status).toBe(200);
    const body = await res.json() as { identities: { provider: string }[]; deleted: boolean };
    expect(body.deleted).toBe(false);
    expect(body.identities.map((i) => i.provider).sort()).toEqual(["apple"]);
    // The session still works: the account is there and Apple still opens it.
    expect((await get(ROUTES.identities, a.token)).status).toBe(200);
  });

  it("NEVER takes the subject from the request", async () => {
    // The rule the whole route rests on. A body naming somebody else's link names nothing: the
    // subject is resolved from the CALLER's own identities, and the provider is in the path.
    const victim = await (await signIn("apple", "apple-victim")).json() as { token: string };
    const attacker = await (await signIn("google", "google-attacker")).json() as { token: string };

    const res = await del(
      ROUTES.identity("apple"),
      { subject: "apple-victim", userId: "whatever" },
      attacker.token,
    );
    // The attacker has no Apple link of their own, so there is nothing to remove — and the
    // victim's is untouched.
    expect(res.status).toBe(404);
    const still = await (await get(ROUTES.identities, victim.token)).json() as
      { identities: { provider: string }[] };
    expect(still.identities.map((i) => i.provider)).toContain("apple");
  });

  it("erases the account when the identity removed was the last way in, and says so", async () => {
    // The delete-when-last rule is `Store.removeIdentity`'s and is left alone: a paired browser
    // session is not an identity and does not count as "this account is reachable" (#209). What is
    // added is that the caller is TOLD, rather than finding out from the next 401.
    const a = await (await signIn("apple", "apple-only-way-in")).json() as { token: string };
    const res = await del(ROUTES.identity("apple"), {}, a.token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ identities: [], deleted: true });
    // The session names nothing now.
    expect((await get(ROUTES.identities, a.token)).status).toBe(401);
  });

  it("keeps an account whose device identity is still there", async () => {
    // Signing in from an install that has a device identity LINKS rather than switches, so the
    // device row is still a way in and removing the provider does not erase anything.
    const res = await post(ROUTES.authDevice, { deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en-GB" });
    const { token } = await res.json() as { token: string };
    const linked = await (await signIn("google", "google-keeps-device", token)).json() as
      { outcome: string };
    expect(linked.outcome).toBe("linked");

    const body = await (await del(ROUTES.identity("google"), {}, token)).json() as
      { deleted: boolean; identities: { provider: string }[] };
    expect(body.deleted).toBe(false);
    expect(body.identities.map((i) => i.provider)).toEqual(["device"]);
    expect((await get(ROUTES.identities, token)).status).toBe(200);
  });

  it("refuses to unlink the device identity", async () => {
    // It is the anonymous credential the install was born with rather than something a person
    // linked, and dropping it would lock a signed-out session out of an account that still exists.
    const res = await post(ROUTES.authDevice, { deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en-GB" });
    const { token } = await res.json() as { token: string };
    expect((await del(ROUTES.identity("device"), {}, token)).status).toBe(404);
    const { identities } = await (await get(ROUTES.identities, token)).json() as
      { identities: { provider: string }[] };
    expect(identities.map((i) => i.provider)).toEqual(["device"]);
  });

  it("404s a provider this server has never heard of, and one that is not linked", async () => {
    const token = await session();
    expect((await del(ROUTES.identity("facebook" as never), {}, token)).status).toBe(404);
    expect((await del(ROUTES.identity("apple"), {}, token)).status).toBe(404);
  });

  it("needs a session of its own", async () => {
    expect((await del(ROUTES.identity("google"), {})).status).toBe(401);
  });

  it("is a no-op when the identity is already on this account", async () => {
    const a = await (await signIn("apple", "apple-sub-8")).json() as { token: string };
    const again = await (await signIn("apple", "apple-sub-8", a.token)).json() as { outcome: string };
    expect(again.outcome).toBe("already");
  });

  it("keeps apple and google subjects in separate namespaces", async () => {
    // The same string from two providers is two different people.
    const a = await (await signIn("apple", "collide")).json() as { userId: string };
    const g = await (await signIn("google", "collide")).json() as { userId: string };
    expect(g.userId).not.toBe(a.userId);
  });

  it("401s an unverifiable token and never says why", async () => {
    const res = await post(ROUTES.authApple, { idToken: "forged", terms: true });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ error: "sign-in-failed" });
  });

  it("401s a token minted for the other provider", async () => {
    // An Apple token replayed at the Google endpoint, and vice versa.
    expect((await post(ROUTES.authGoogle, { idToken: "ok:apple:x", terms: true })).status).toBe(401);
    expect((await post(ROUTES.authApple, { idToken: "ok:google:x", terms: true })).status).toBe(401);
  });

  it("401s a nonce that does not match the one this client generated", async () => {
    expect((await signIn("apple", "apple-sub-9", undefined, "replayed")).status).toBe(401);
    expect((await signIn("apple", "apple-sub-9", undefined, "good-nonce")).status).toBe(200);
  });

  it("400s a request with no idToken", async () => {
    expect((await post(ROUTES.authApple, {})).status).toBe(400);
  });

  it("400s a sign-in that did not tick the terms box — S8's required consent", async () => {
    // Before the verifier is ever called: a sign-in without consent is not one, whatever the
    // token would have proven.
    const res = await post(ROUTES.authApple, { idToken: "ok:apple:no-terms" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "terms-required" });
    // Marketing is the OTHER box — ticking it is not agreement to the terms.
    expect((await post(ROUTES.authGoogle, { idToken: "ok:google:no-terms", marketing: true })).status).toBe(400);
    // And `terms: false` is a tick that was never made, not a different one.
    expect((await post(ROUTES.authApple, { idToken: "ok:apple:no-terms", terms: false })).status).toBe(400);
  });

  it("stamps the consent boxes onto the account the sign-in lands on", async () => {
    const res = await post(ROUTES.authGoogle, { idToken: "ok:google:consented", terms: true, marketing: true });
    const { userId } = await res.json() as { userId: string };
    const consent = await store.consentOf(userId);
    expect(consent?.termsAcceptedAt).not.toBeNull();
    expect(consent?.marketingConsentAt).not.toBeNull();
  });

  it("leaves a ticked marketing box ticked — an unticked one never erases it", async () => {
    const first = await (await post(
      ROUTES.authGoogle, { idToken: "ok:google:consent-keeps", terms: true, marketing: true },
    )).json() as { userId: string };
    // A returning sign-in without the optional box ticked must not un-consent them.
    const again = await (await post(
      ROUTES.authGoogle, { idToken: "ok:google:consent-keeps", terms: true },
    )).json() as { userId: string };
    expect(again.userId).toBe(first.userId);
    const consent = await store.consentOf(first.userId);
    expect(consent?.termsAcceptedAt).not.toBeNull();
    expect(consent?.marketingConsentAt).not.toBeNull();
  });

  it("signs out by dropping only the calling token", async () => {
    const a = await (await signIn("apple", "apple-sub-10")).json() as { token: string; userId: string };
    // A second device on the same account.
    const b = await (await signIn("apple", "apple-sub-10")).json() as { token: string };

    expect((await post(ROUTES.authSignOut, {}, a.token)).status).toBe(200);
    expect((await get(ROUTES.profile, a.token)).status).toBe(401);
    // The other device stays signed in, and the data is untouched.
    expect((await get(ROUTES.profile, b.token)).status).toBe(200);
  });

  it("releases the provider subject when the account is deleted", async () => {
    const a = await (await signIn("apple", "apple-sub-11")).json() as { token: string; userId: string };
    await handle(new Request(url(ROUTES.account), {
      method: "DELETE", headers: { authorization: `Bearer ${a.token}` },
    }));
    // Signing in again is a NEW account, not a resurrection of the deleted one.
    const again = await (await signIn("apple", "apple-sub-11")).json() as { outcome: string; userId: string };
    expect(again.outcome).toBe("created");
    expect(again.userId).not.toBe(a.userId);
  });

  it("lists the device identity for an anonymous account", async () => {
    const res = await post(ROUTES.authDevice, { deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en-GB" });
    const { token } = await res.json() as { token: string };
    const { identities } = await (await get(ROUTES.identities, token)).json() as
      { identities: { provider: string }[] };
    expect(identities.map((i) => i.provider)).toEqual(["device"]);
  });
});

describe("sign-out after a merge", () => {
  it("does not let device auth walk back into the merged account", async () => {
    // The regression this guards: if a merge repointed the anonymous DEVICE identity at the real
    // account, then signing out and re-authenticating by device id would silently restore full
    // access with no credential presented — and sign-out would mean nothing.
    const deviceId = crypto.randomUUID() + crypto.randomUUID();
    const anon = await (await post(ROUTES.authDevice, { deviceId })).json() as { token: string };
    await patch(ROUTES.profile, {
      goal: "lose", sex: "male", weight_kg: 90, complete_onboarding: true,
    }, anon.token);
    await handle(photoRequest(anon.token));

    const real = await (await post(ROUTES.authApple, { idToken: "ok:apple:merge-sub", terms: true })).json() as { token: string };
    await patch(ROUTES.profile, { goal: "lose", weight_kg: 88, complete_onboarding: true }, real.token);

    const merged = await (await post(
      ROUTES.authApple, { idToken: "ok:apple:merge-sub", terms: true }, anon.token,
    )).json() as { outcome: string; userId: string; token: string };
    expect(merged.outcome).toBe("merged");

    await post(ROUTES.authSignOut, {}, merged.token);

    // Re-authenticating with the SAME device id must land on a fresh, empty account.
    const back = await (await post(ROUTES.authDevice, { deviceId })).json() as
      { userId: string; created: boolean; token: string };
    expect(back.userId).not.toBe(merged.userId);
    expect(back.created).toBe(true);
    // Empty: none of the merged account's meals are reachable from the device credential alone.
    const dayView = await (await get(ROUTES.day, back.token)).json() as { meals: unknown[] };
    expect(dayView.meals).toHaveLength(0);
    const view = await (await get(ROUTES.profile, back.token)).json() as { onboarded: boolean };
    expect(view.onboarded).toBe(false);
  });
});

describe("POST /v1/auth/pair", () => {
  it("mints a code and says when it dies", async () => {
    const token = await session();
    const res = await post(ROUTES.authPair, {}, token);
    expect(res.status).toBe(200);
    const body = await res.json() as PairCodeResponse;
    expect(body.code).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
    expect(Date.parse(body.expiresAt)).toBeGreaterThan(Date.now());
  });

  it("needs a bearer — there is nothing here for an unauthenticated caller", async () => {
    const res = await post(ROUTES.authPair, {});
    expect(res.status).toBe(401);
  });

  it("names the Telegram bot only while the connector has reached Telegram, read per request", async () => {
    // The SAME config object the connector writes the username onto after getMe, and empties again
    // on a dead token. A copy taken at router construction would keep a link to a bot that is gone.
    const s = memoryStore();
    const config: Config = { ...CONFIG };
    const h = createRouter({ store: s, config, llm: demoPorts(), push: fakePush(), mail: logMail() }, s, testVerifier);
    const res = await h(new Request("https://api.eait.fit" + ROUTES.authDevice, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceId: crypto.randomUUID() + crypto.randomUUID() }),
    }));
    const { token } = await res.json() as { token: string };
    const read = async () => (await (await h(new Request("https://api.eait.fit" + ROUTES.profile, {
      headers: { authorization: `Bearer ${token}` },
    }))).json() as ProfileResponse).telegramBot;

    expect(await read()).toBeNull();
    config.telegramBotUsername = "eait_test_bot";
    expect(await read()).toBe("eait_test_bot");
    config.telegramBotUsername = "";
    expect(await read()).toBeNull();
  });

  /**
   * THE INVARIANT, with a crafted body.
   *
   * `userId` is resolved from the credential and passed as an argument; a request that names
   * somebody else names nothing. This is the assertion that would fail the day a handler starts
   * reading the body, and it is worth more here than anywhere else on the server, because what this
   * route hands out is a link to an account.
   */
  it("mints for the BEARER's account even when the body names another user", async () => {
    const mine = await session();
    const theirs = await session();
    const victim = (await (await get(ROUTES.profile, theirs)).json() as { profile: { user_id: string } })
      .profile.user_id;

    const { code } = await (await post(ROUTES.authPair, { userId: victim }, mine)).json() as PairCodeResponse;
    const landedOn = await claimCode(
      { store, config: CONFIG, llm: demoPorts(), push: fakePush(), mail: logMail() },
      code,
    );
    expect(landedOn).not.toBe(victim);
    expect(landedOn).toBe(await store.userIdForToken(mine));
  });

  it("takes the session-minting allowance, because it mints the thing that mints a session", async () => {
    const s = memoryStore();
    const config: Config = { ...CONFIG, authRateLimitPerHour: 2 };
    const h = createRouter(
      { store: s, config, llm: demoPorts(), push: fakePush(), mail: logMail() }, s, testVerifier);
    const address = "203.0.113.77";
    const reg = await h(new Request(url(ROUTES.authDevice), {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": address },
      body: JSON.stringify({ deviceId: crypto.randomUUID() + crypto.randomUUID() }),
    }));
    const { token } = await reg.json() as { token: string };
    const pair = () => h(new Request(url(ROUTES.authPair), {
      method: "POST",
      headers: { "x-forwarded-for": address, authorization: `Bearer ${token}` },
    }));
    // The registration above already spent one of the two.
    expect((await pair()).status).toBe(200);
    const refused = await pair();
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "rate-limited" });
  });
});

// ── Per-address limits ─────────────────────────────────────────────────────────────────────────
//
// The unit tests in `ratelimit.test.ts` cover the limiter. These cover the thing it is FOR: that
// minting a second account does not buy a second allowance, which is the bypass that made the
// per-user cap decorative.
describe("rate limits", () => {
  const routerWith = (over: Partial<Config>) => {
    const s = grantEveryAccount(memoryStore(), 1_000_000);
    const config: Config = { ...CONFIG, ...over };
    return createRouter({ store: s, config, llm: demoPorts(), push: fakePush(), mail: logMail() }, s, testVerifier);
  };

  /** A device registration from a stated address, as Caddy would present it. */
  const registerFrom = (h: (r: Request) => Promise<Response>, address: string) =>
    h(new Request(url(ROUTES.authDevice), {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": address },
      body: JSON.stringify({ deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en" }),
    }));

  it("bounds how many accounts one address may mint", async () => {
    const h = routerWith({ authRateLimitPerHour: 3 });

    for (let i = 0; i < 3; i++) {
      expect((await registerFrom(h, "203.0.113.9")).status).toBe(200);
    }

    const refused = await registerFrom(h, "203.0.113.9");
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "rate-limited" });
    // Without this a client has no idea whether to retry in a second or an hour, and picks a second.
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("bounds the thread's own lines per address, like the health sync", async () => {
    const h = routerWith({ linesRateLimitPerHour: 2 });
    const address = "203.0.113.45";
    const register = await h(new Request(url(ROUTES.authDevice), {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": address },
      body: JSON.stringify({ deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en" }),
    }));
    const { token } = await register.json() as { token: string };
    const append = () => h(new Request(url(ROUTES.messagesLines), {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": address, authorization: `Bearer ${token}` },
      body: JSON.stringify({ lines: [{ role: "user", text: "hi" }] }),
    }));
    expect((await append()).status).toBe(200);
    expect((await append()).status).toBe(200);
    const third = await append();
    expect(third.status).toBe(429);
    expect(await third.json()).toEqual({ error: "rate-limited" });
  });

  it("bounds the manual edit per address too: it writes the thread and sits behind no cap", async () => {
    const h = routerWith({ linesRateLimitPerHour: 2 });
    const address = "203.0.113.46";
    const register = await h(new Request(url(ROUTES.authDevice), {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": address },
      body: JSON.stringify({ deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en" }),
    }));
    const { token } = await register.json() as { token: string };
    const patch = (body: unknown) => h(new Request(url(ROUTES.meal(crypto.randomUUID())), {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-forwarded-for": address, authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    }));
    // A body that is not an edit is a 400, before any engine call; a well-formed one on no such meal is the 409.
    const bad = await patch({ kcal: "abc" });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "bad-edit" });
    expect((await patch({ kcal: 300 })).status).toBe(409);
    const third = await patch({ kcal: 300 });
    expect(third.status).toBe(429);
    expect(await third.json()).toEqual({ error: "rate-limited" });
  });

  it("bounds the health sync, which nothing else bounds", async () => {
    // The heaviest write this API accepts — up to MAX_HEALTH_DAYS_PER_BATCH upserts in one
    // transaction — and no model is called, so none of the billed caps reach it. An account-scoped
    // bound would be worth nothing either: POST /v1/auth/device mints a fresh account for anybody
    // with a 32-character string, so resetting one costs a single request.
    const h = routerWith({ healthSyncRateLimitPerHour: 2 });
    const address = "203.0.113.44";

    const register = await h(new Request(url(ROUTES.authDevice), {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": address },
      body: JSON.stringify({ deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en" }),
    }));
    const { token } = await register.json() as { token: string };

    const sync = () => h(new Request(url(ROUTES.healthDays), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": address,
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ days: [{ ...emptyHealthDay("2026-03-10"), steps: 1 }] }),
    }));

    // 403 rather than 200: this account never onboarded. Irrelevant here — what matters is that the
    // limiter is charged BEFORE the body is read, so a refused request still costs an allowance.
    // A cap that only counts the requests it liked is a cap a retry loop walks straight through.
    expect((await sync()).status).toBe(403);
    expect((await sync()).status).toBe(403);

    const refused = await sync();
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    // A CODE, not a sentence. `ApiError.isRefusal` on the client switches on this string, and an
    // error it does not recognise is reported to the user as "couldn't reach eait" — for a request
    // that arrived, was understood, and was answered. Same code as the other per-address limit:
    // nothing has been spent, so it is not `cap-exceeded`.
    expect(await refused.json()).toEqual({ error: "rate-limited" });
  });

  it("does not let one address spend another's allowance", async () => {
    const h = routerWith({ authRateLimitPerHour: 1 });
    expect((await registerFrom(h, "203.0.113.9")).status).toBe(200);
    expect((await registerFrom(h, "203.0.113.9")).status).toBe(429);
    expect((await registerFrom(h, "198.51.100.7")).status).toBe(200);
  });

  it("reads the LAST forwarded address, so a client cannot forge its way out", async () => {
    const h = routerWith({ authRateLimitPerHour: 1 });
    // Caddy appends what it saw, so everything left of the final entry is attacker-controlled. A
    // limiter that keyed on the first value would hand this attacker a fresh bucket per request.
    const spoof = (n: number) =>
      h(new Request(url(ROUTES.authDevice), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": `10.0.0.${n}, 203.0.113.9`,
        },
        body: JSON.stringify({ deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en" }),
      }));

    expect((await spoof(1)).status).toBe(200);
    expect((await spoof(2)).status).toBe(429);
    expect((await spoof(3)).status).toBe(429);
  });

  it("counts billed analyses per address, across every account it creates", async () => {
    // The whole point. Two accounts, one address, one allowance between them — otherwise the
    // per-user cap is worth exactly one call to /v1/auth/device.
    const h = routerWith({ analysisRateLimitPerDay: 2 });
    const address = "203.0.113.9";

    const onboard = async (): Promise<string> => {
      const res = await registerFrom(h, address);
      const { token } = await res.json() as { token: string };
      // S8: a device account alone is anonymous and refused analysis — sign it in first.
      await h(new Request(url(ROUTES.authGoogle), {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ idToken: `ok:google:rl-${crypto.randomUUID()}`, terms: true }),
      }));
      await h(new Request(url(ROUTES.profile), {
        method: "PATCH",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({
          goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
          target_weight_kg: 65, activity: "some", pace: "steady", country: "gb",
          restrictions: [], complete_onboarding: true,
        }),
      }));
      return token;
    };

    const photo = (token: string) => {
      const form = new FormData();
      form.append("photo", new File([jpegBytes(7)], "m.jpg", { type: "image/jpeg" }));
      return h(new Request(url(ROUTES.photo), {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "x-forwarded-for": address, "content-length": DECLARED_LENGTH },
        body: form,
      }));
    };

    const first = await onboard();
    expect((await photo(first)).status).toBe(200);
    expect((await photo(first)).status).toBe(200);

    // A brand new account from the same address. Its own allowance is untouched — and it gets
    // nothing, because the allowance that matters is the address's.
    const second = await onboard();
    const refused = await photo(second);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "cap-exceeded", scope: "address" });
  });

  it("bounds a re-analysis by address in the same bucket as the photo it re-reads", async () => {
    const h = routerWith({ analysisRateLimitPerDay: 2 });
    const address = "203.0.113.10";
    const { token } = await (await registerFrom(h, address)).json() as { token: string };
    // S8: a device account alone is anonymous and refused analysis — sign it in first.
    await h(new Request(url(ROUTES.authGoogle), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ idToken: `ok:google:${crypto.randomUUID()}`, terms: true }),
    }));
    await h(new Request(url(ROUTES.profile), {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
        target_weight_kg: 65, activity: "some", pace: "steady", country: "gb",
        restrictions: [], complete_onboarding: true,
      }),
    }));
    const form = new FormData();
    form.append("photo", new File([jpegBytes(7)], "m.jpg", { type: "image/jpeg" }));
    // Under a key, which the photo turn claims — and which must buy a re-analysis nothing: that route
    // runs the model every time, so a claimed key there is no replay (#708 review, round 2).
    const key = crypto.randomUUID();
    const logged = await (await h(new Request(url(ROUTES.photo), {
      method: "POST", headers: { authorization: `Bearer ${token}`, "x-forwarded-for": address, "content-length": DECLARED_LENGTH, [IDEMPOTENCY_KEY]: key }, body: form,
    }))).json() as { mealId: string };
    const reanalyze = () => h(new Request(url(ROUTES.mealReanalyze(logged.mealId)), {
      method: "POST", headers: { authorization: `Bearer ${token}`, "x-forwarded-for": address, [IDEMPOTENCY_KEY]: key },
    }));
    expect((await reanalyze()).status).toBe(200);
    const refused = await reanalyze();
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "cap-exceeded", scope: "address" });
  });

  it("bounds a message edit by address in the same bucket as the photo it re-reads (#608)", async () => {
    const h = routerWith({ analysisRateLimitPerDay: 2 });
    const address = "203.0.113.11";
    const { token } = await (await registerFrom(h, address)).json() as { token: string };
    // S8: a device account alone is anonymous and refused analysis — sign it in first.
    await h(new Request(url(ROUTES.authGoogle), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ idToken: `ok:google:${crypto.randomUUID()}`, terms: true }),
    }));
    await h(new Request(url(ROUTES.profile), {
      method: "PATCH",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
        target_weight_kg: 65, activity: "some", pace: "steady", country: "gb",
        restrictions: [], complete_onboarding: true,
      }),
    }));
    const form = new FormData();
    form.append("photo", new File([jpegBytes(7)], "m.jpg", { type: "image/jpeg" }));
    await h(new Request(url(ROUTES.photo), {
      method: "POST", headers: { authorization: `Bearer ${token}`, "x-forwarded-for": address, "content-length": DECLARED_LENGTH }, body: form,
    }));
    const { entries } = await (await h(new Request(url(ROUTES.messages), { headers: { authorization: `Bearer ${token}` } }))).json() as ChatHistoryResponse;
    const line = entries.find((e) => e.role === "user" && e.kind === "photo")!;
    const edit = () => {
      const f = new FormData();
      f.append("text", "x");
      return h(new Request(url(ROUTES.message(line.id)), {
        method: "PATCH",
        headers: { authorization: `Bearer ${token}`, "x-forwarded-for": address, "content-length": DECLARED_LENGTH },
        body: f,
      }));
    };
    expect((await edit()).status).toBe(200);
    const refused = await edit();
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "cap-exceeded", scope: "address" });
  });

  it("is off when the limit is zero, and says so by allowing the request", async () => {
    // An escape hatch that has to be typed, rather than one that happens when a variable is missing.
    const h = routerWith({ authRateLimitPerHour: 0 });
    for (let i = 0; i < 25; i++) {
      expect((await registerFrom(h, "203.0.113.9")).status).toBe(200);
    }
  });
});

// #1375: an account a PURCHASE keeps in the paid tier is neither refused by nor counted in the
// per-address analysis limit — people behind one address share it, so a paying account would be
// refused far below its own allowance. Photo roads take no counter for it (the paid daily photo
// cap already bounds it); typed turns take a per-ACCOUNT counter at the same number, because the
// spend caps do not bound a typed turn at all. Gifted days and the store-review comp are not a
// purchase and are counted as ever.
describe("the analysis limit and a paid account (#1375)", () => {
  const ADDRESS = "203.0.113.50";
  let lim: { store: Store; deps: EngineDeps; handle: (req: Request) => Promise<Response> };

  const setup = (over: Partial<Config> = {}) => {
    const s = grantEveryAccount(memoryStore(), 1_000_000);
    const deps: EngineDeps = { store: s, config: { ...CONFIG, analysisRateLimitPerDay: 2, ...over }, llm: demoPorts(), push: fakePush(), mail: logMail() };
    lim = { store: s, deps, handle: createRouter(deps, s, testVerifier) };
  };

  /** Register, sign in and onboard, every request from `address` — `session()`'s shape, addressed. */
  const onboardAt = async (address: string) => {
    const res = await lim.handle(new Request(url(ROUTES.authDevice), {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": address },
      body: JSON.stringify({ deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en" }),
    }));
    const { token } = await res.json() as { token: string };
    const authed = { "content-type": "application/json", authorization: `Bearer ${token}`, "x-forwarded-for": address };
    await lim.handle(new Request(url(ROUTES.authGoogle), {
      method: "POST", headers: authed,
      body: JSON.stringify({ idToken: `ok:google:ex-${crypto.randomUUID()}`, terms: true }),
    }));
    await lim.handle(new Request(url(ROUTES.profile), {
      method: "PATCH", headers: authed,
      body: JSON.stringify({
        goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
        target_weight_kg: 65, activity: "some", pace: "steady", country: "gb",
        restrictions: [], complete_onboarding: true,
      }),
    }));
    return { token, userId: (await lim.store.userIdForToken(token))! };
  };

  /** Spend the address's allowance on fresh accounts until the next one is refused. */
  const exhaust = async (address: string) => {
    for (;;) {
      const other = await onboardAt(address);
      if ((await photo(other.token, address)).status === 429) return;
    }
  };

  const headers = (token: string, address: string) =>
    ({ authorization: `Bearer ${token}`, "x-forwarded-for": address });

  const photo = (token: string, address: string) => {
    const form = new FormData();
    form.append("photo", new File([jpegBytes(7)], "m.jpg", { type: "image/jpeg" }));
    return lim.handle(new Request(url(ROUTES.photo), {
      method: "POST", headers: { ...headers(token, address), "content-length": DECLARED_LENGTH }, body: form,
    }));
  };
  const photoQueue = (token: string, address: string) => {
    const form = new FormData();
    form.append("photo", new File([jpegBytes(8)], "m.jpg", { type: "image/jpeg" }));
    form.append("clientId", crypto.randomUUID());
    return lim.handle(new Request(url(ROUTES.photoQueue), {
      method: "POST", headers: { ...headers(token, address), "content-length": DECLARED_LENGTH }, body: form,
    }));
  };
  const say = (token: string, address: string, clientId = crypto.randomUUID()) =>
    lim.handle(new Request(url(ROUTES.messages), {
      method: "POST", headers: { ...headers(token, address), "content-type": "application/json", [IDEMPOTENCY_KEY]: clientId },
      body: JSON.stringify({ text: "how much protein?", clientId }),
    }));
  const patchMessage = (token: string, address: string, lineId: string) => {
    const form = new FormData();
    form.append("text", "x");
    return lim.handle(new Request(url(ROUTES.message(lineId)), {
      method: "PATCH", headers: { ...headers(token, address), "content-length": DECLARED_LENGTH }, body: form,
    }));
  };
  const updateQueue = (token: string, address: string, body: Record<string, unknown>) =>
    lim.handle(new Request(url(ROUTES.mealUpdateQueue), {
      method: "POST", headers: { ...headers(token, address), "content-type": "application/json" },
      body: JSON.stringify(body),
    }));

  const sub = (userId: string, expiresAt: string, trial = false, eventAt = new Date().toISOString()) =>
    lim.store.putEntitlement(userId, { expiresAt, productId: "yearly", eventAt, trial });
  const gift = async (userId: string) => {
    await lim.store.putPromoCode({
      code: "GIFT7", kind: "free", days: 7, discountCode: null, percent: null, checkoutUrl: null,
      expiresAt: null, maxRedemptions: null,
    });
    expect(await lim.store.redeemPromoCampaign(userId, "GIFT7", Date.now())).toBe("ok");
  };

  /** A photo line of the account's own, for the PATCH road — one setup turn, taken before the address is spent. */
  const ownLine = async (token: string, address: string): Promise<string> => {
    expect((await photo(token, address)).status).toBe(200);
    const { entries } = await (await lim.handle(new Request(url(ROUTES.messages), { headers: headers(token, address) }))).json() as ChatHistoryResponse;
    return entries.find((e) => e.role === "user" && e.kind === "photo")!.id;
  };
  /** A meal WITH a photo — a re-read needs one (`no-photo` is the answer without it). */
  const ownMeal = async (token: string, address: string): Promise<string> => {
    const res = await photo(token, address);
    expect(res.status).toBe(200);
    return (await res.json() as { mealId: string }).mealId;
  };

  // Every place that takes the allowance. `setup` is what the road needs beside the request itself;
  // `ok` is the status the road answers when it goes through.
  const ROADS: [string, (t: string, a: string, arg: string) => Promise<Response>, "line" | "meal" | null, number][] = [
    ["POST /v1/meals/photo", (t, a) => photo(t, a), null, 200],
    ["POST /v1/meals/photo/queue", (t, a) => photoQueue(t, a), null, 202],
    ["POST /v1/meals/:id/reanalyze", (t, a, meal) => lim.handle(new Request(url(ROUTES.mealReanalyze(meal)), { method: "POST", headers: headers(t, a) })), "meal", 200],
    ["POST /v1/meals/update/queue (reread)", (t, a, meal) => updateQueue(t, a, { kind: "reread", mealId: meal, clientId: crypto.randomUUID() }), "meal", 202],
    ["POST /v1/messages", (t, a) => say(t, a), null, 200],
    ["PATCH /v1/messages/:id", (t, a, line) => patchMessage(t, a, line), "line", 200],
    ["POST /v1/meals/update/queue (note)", (t, a) => updateQueue(t, a, { kind: "note", text: "half of it", clientId: crypto.randomUUID() }), null, 202],
  ];

  const STATES: [string, (userId: string) => Promise<unknown>, boolean][] = [
    ["free", async () => {}, false],
    ["gifted days", gift, false],
    ["trial", (u) => sub(u, new Date(Date.now() + 86_400_000).toISOString(), true), true],
    ["subscription", (u) => sub(u, new Date(Date.now() + 86_400_000).toISOString()), true],
    ["lapsed subscription", (u) => sub(u, new Date(Date.now() - 86_400_000).toISOString()), false],
    ["lifetime", (u) => lim.store.putEntitlement(u, { lifetimeProductId: "life", productId: "life", eventAt: new Date().toISOString() }), true],
  ];

  for (const [road, run, needs, ok] of ROADS) {
    for (const [state, apply, exempt] of STATES) {
      it(`${exempt ? "does not count" : "counts"} a ${state} account on ${road}`, async () => {
        setup();
        const mine = await onboardAt(ADDRESS);
        await apply(mine.userId);
        const arg = needs === "line" ? await ownLine(mine.token, ADDRESS) : needs === "meal" ? await ownMeal(mine.token, ADDRESS) : "";
        await exhaust(ADDRESS);
        const res = await run(mine.token, ADDRESS, arg);
        if (exempt) expect(res.status).toBe(ok);
        else {
          expect(res.status).toBe(429);
          expect(await res.json()).toEqual({ error: "cap-exceeded", scope: "address" });
        }
      });
    }
  }

  it("does not count a store-review account either — the comp is not a purchase", async () => {
    const sent: { to: string; code: string }[] = [];
    const s = grantEveryAccount(memoryStore(), 1_000_000);
    const deps: EngineDeps = {
      store: s, config: { ...CONFIG, analysisRateLimitPerDay: 1, storeReviewEmail: "review@eait.fit", storeReviewCode: "246810" },
      llm: demoPorts(), push: fakePush(),
      mail: { async sendSignInCode(to, code) { sent.push({ to, code }); }, async sendAlert() {} },
    };
    lim = { store: s, deps, handle: createRouter(deps, s, testVerifier) };
    const free = await onboardAt(ADDRESS);
    expect((await photo(free.token, ADDRESS)).status).toBe(200);
    // The reviewer signs in over email and is comped (`entitlementFor`), which must not exempt it.
    const res = await lim.handle(new Request(url(ROUTES.authEmailVerify), {
      method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ADDRESS },
      body: JSON.stringify({ email: "review@eait.fit", code: "246810", terms: true }),
    }));
    const { token } = await res.json() as { token: string };
    const refused = await photo(token, ADDRESS);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "cap-exceeded", scope: "address" });
  });

  it("lets a subscriber's turns past the address and leaves it whole for a free account behind it", async () => {
    setup({ analysisRateLimitPerDay: 1 });
    const paid = await onboardAt(ADDRESS);
    await sub(paid.userId, new Date(Date.now() + 86_400_000).toISOString());
    for (let i = 0; i < 3; i++) expect((await photo(paid.token, ADDRESS)).status).toBe(200);
    const free = await onboardAt(ADDRESS);
    expect((await photo(free.token, ADDRESS)).status).toBe(200);
    const next = await onboardAt(ADDRESS);
    expect((await photo(next.token, ADDRESS)).status).toBe(429);
  });

  it("bounds a paid account's typed turns per account, at the photo cap's number, with scope user", async () => {
    setup({ paidDailyPhotoCap: 2 });
    const paid = await onboardAt(ADDRESS);
    await sub(paid.userId, new Date(Date.now() + 86_400_000).toISOString());
    expect((await say(paid.token, ADDRESS)).status).toBe(200);
    expect((await say(paid.token, ADDRESS)).status).toBe(200);
    const refused = await say(paid.token, ADDRESS);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "cap-exceeded", scope: "user" });
    // The engine's own cap-exceeded sends no Retry-After; a scope-user refusal matches it.
    expect(refused.headers.get("retry-after")).toBeNull();
    // A second paid account at the same address has its own counter.
    const other = await onboardAt(ADDRESS);
    await sub(other.userId, new Date(Date.now() + 86_400_000).toISOString());
    expect((await say(other.token, ADDRESS)).status).toBe(200);
  });

  it("takes the paid typed counter on a message edit and a queued note", async () => {
    // Cap 2 with ONE photo spent: the edit would pass `checkCaps` if it ran as a photo road,
    // so the counters stay distinguishable — a `typed` miss would let every step here through.
    setup({ paidDailyPhotoCap: 2 });
    const paid = await onboardAt(ADDRESS);
    await sub(paid.userId, new Date(Date.now() + 86_400_000).toISOString());
    const line = await ownLine(paid.token, ADDRESS); // a photo charge: 1 of 2
    expect((await patchMessage(paid.token, ADDRESS, line)).status).toBe(200); // typed 1 of 2
    expect((await say(paid.token, ADDRESS)).status).toBe(200); // typed 2 of 2 — only if the edit counted
    const spent = await say(paid.token, ADDRESS);
    expect(spent.status).toBe(429);
    expect(await spent.json()).toEqual({ error: "cap-exceeded", scope: "user" });
    // Exhausted, the edit and the note refuse at the gate rather than inside.
    const refusedEdit = await patchMessage(paid.token, ADDRESS, line);
    expect(refusedEdit.status).toBe(429);
    expect(await refusedEdit.json()).toEqual({ error: "cap-exceeded", scope: "user" });
    const refusedNote = await updateQueue(paid.token, ADDRESS, { kind: "note", text: "half of it", clientId: crypto.randomUUID() });
    expect(refusedNote.status).toBe(429);
    expect(await refusedNote.json()).toEqual({ error: "cap-exceeded", scope: "user" });
  });

  it("counts a replayed turn in neither counter", async () => {
    setup({ paidDailyPhotoCap: 1 });
    const paid = await onboardAt(ADDRESS);
    await sub(paid.userId, new Date(Date.now() + 86_400_000).toISOString());
    const key = crypto.randomUUID();
    const first = await say(paid.token, ADDRESS, key);
    expect(first.status).toBe(200);
    // The typed counter is spent; the replay is answered from the claim rather than counted.
    const again = await say(paid.token, ADDRESS, key);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual(await first.json());
    const refused = await say(paid.token, ADDRESS);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "cap-exceeded", scope: "user" });
  });

  it("still refuses a subscriber at the photo cap on every photo road", async () => {
    setup({ analysisRateLimitPerDay: 100, paidDailyPhotoCap: 1 });
    const paid = await onboardAt(ADDRESS);
    await sub(paid.userId, new Date(Date.now() + 86_400_000).toISOString());
    const logged = await photo(paid.token, ADDRESS);
    expect(logged.status).toBe(200);
    const { mealId } = await logged.json() as { mealId: string };
    const refused = await photo(paid.token, ADDRESS);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "cap-exceeded", scope: "user" });
    // A re-read of the logged meal meets the same cap, scope user, on the spot.
    const reread = await lim.handle(new Request(url(ROUTES.mealReanalyze(mealId)), {
      method: "POST", headers: headers(paid.token, ADDRESS),
    }));
    expect(reread.status).toBe(429);
    expect(await reread.json()).toEqual({ error: "cap-exceeded", scope: "user" });

    // The queue roads settle the same refusal rather than refusing at enqueue — `drainJobs`
    // stops the worker, so it runs once, after both jobs have settled.
    startJobs(lim.deps);
    const clientId = crypto.randomUUID();
    const form = new FormData();
    form.append("photo", new File([jpegBytes(9)], "m.jpg", { type: "image/jpeg" }));
    form.append("clientId", clientId);
    await lim.handle(new Request(url(ROUTES.photoQueue), {
      method: "POST", headers: { ...headers(paid.token, ADDRESS), "content-length": DECLARED_LENGTH }, body: form,
    }));
    const rereadId = crypto.randomUUID();
    await updateQueue(paid.token, ADDRESS, { kind: "reread", mealId, clientId: rereadId });
    const settledFor = async (jobId: string): Promise<PhotoJob | null> => {
      const until = Date.now() + 10_000;
      let settled: PhotoJob | null = null;
      while (Date.now() < until) {
        settled = await photoJob(lim.deps, paid.userId, jobId);
        if (settled === null || settled.kind === "settled") break;
        await new Promise((r) => setTimeout(r, 15));
      }
      return settled;
    };
    expect(await settledFor(clientId)).toMatchObject({ kind: "settled", result: { kind: "cap-exceeded", scope: "user" } });
    expect(await settledFor(rereadId)).toMatchObject({ kind: "settled", result: { kind: "cap-exceeded", scope: "user" } });
    await drainJobs(lim.deps, 1000);
  });

  it("takes a lapse on the next request, not at the next token", async () => {
    setup({ analysisRateLimitPerDay: 1 });
    const free = await onboardAt(ADDRESS);
    expect((await photo(free.token, ADDRESS)).status).toBe(200);
    const paid = await onboardAt(ADDRESS);
    await sub(paid.userId, new Date(Date.now() + 86_400_000).toISOString());
    expect((await photo(paid.token, ADDRESS)).status).toBe(200);
    // `putEntitlement` orders a patch by `eventAt`, so the lapse stamps LATER than the grant —
    // a write in the same millisecond is refused and the test would pass or fail on the clock.
    await sub(paid.userId, new Date(Date.now() - 86_400_000).toISOString(), false, new Date(Date.now() + 60_000).toISOString());
    const refused = await photo(paid.token, ADDRESS);
    expect(refused.status).toBe(429);
    expect(await refused.json()).toEqual({ error: "cap-exceeded", scope: "address" });
  });

  it("resets a paid account's typed counter at the account's own midnight", async () => {
    setup({ analysisRateLimitPerDay: 1, paidDailyPhotoCap: 2 });
    // Kiritimati (UTC+14): at 09:30Z it is 23:30 THERE and mid-day at the instance's Berlin, so a
    // counter that resets at 10:30Z read the account's zone — the instance's day has not ended.
    const zoned = (token: string, clientId = crypto.randomUUID()) =>
      lim.handle(new Request(url(ROUTES.messages), {
        method: "POST",
        headers: { ...headers(token, ADDRESS), "content-type": "application/json", [TIMEZONE_HEADER]: "Pacific/Kiritimati", [IDEMPOTENCY_KEY]: clientId },
        body: JSON.stringify({ text: "how much protein?", clientId }),
      }));
    setSystemTime(new Date("2026-10-23T09:30:00Z"));
    try {
      const paid = await onboardAt(ADDRESS);
      await sub(paid.userId, new Date(Date.now() + 86_400_000).toISOString());
      expect((await zoned(paid.token)).status).toBe(200);
      expect((await zoned(paid.token)).status).toBe(200);
      const refused = await zoned(paid.token);
      expect(refused.status).toBe(429);
      expect(await refused.json()).toEqual({ error: "cap-exceeded", scope: "user" });
      // The engine's own cap-exceeded sends no Retry-After; this scope's does not either.
      expect(refused.headers.get("retry-after")).toBeNull();
      setSystemTime(new Date("2026-10-23T10:30:00Z")); // 00:30 in Kiritimati — its next day
      expect((await zoned(paid.token)).status).toBe(200);
    } finally {
      setSystemTime();
    }
  });

  it("takes no counter where a switch is off", async () => {
    // The limit off lets even a paid typed turn past any count; a paid cap of 0 lifts the typed
    // counter the way it lifts the photo one. Two sends each — one over where a count would bite.
    setup({ analysisRateLimitPerDay: 0, paidDailyPhotoCap: 1 });
    const unbounded = await onboardAt(ADDRESS);
    await sub(unbounded.userId, new Date(Date.now() + 86_400_000).toISOString());
    expect((await say(unbounded.token, ADDRESS)).status).toBe(200);
    expect((await say(unbounded.token, ADDRESS)).status).toBe(200);

    setup({ paidDailyPhotoCap: 0 });
    const paid = await onboardAt(ADDRESS);
    await sub(paid.userId, new Date(Date.now() + 86_400_000).toISOString());
    expect((await say(paid.token, ADDRESS)).status).toBe(200);
    expect((await say(paid.token, ADDRESS)).status).toBe(200);
  });
});

describe("push opens (ieat-app#1759)", () => {
  async function sendFor(t: string): Promise<string> {
    const id = crypto.randomUUID();
    await store.createSend((await store.userIdForToken(t))!, {
      id, kind: "campaign", ref: null, templateKey: "route-t", lang: "en", variant: null,
      token: "ExponentPushToken[route]", state: "accepted",
    });
    return id;
  }
  const opened = async () =>
    (await store.pushOpenStats({ from: null, to: null }, "UTC")).filter((r) => r.templateKey === "route-t").reduce((n, r) => n + r.opened, 0);

  it("records an open, once, however often it is reported", async () => {
    const t = await session();
    const sendId = await sendFor(t);
    for (let i = 0; i < 2; i++) {
      const res = await post(ROUTES.pushOpen, { sendId, action: "tap" }, t);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    }
    expect(await opened()).toBe(1);
  });

  it("answers the same for another account's send and records nothing", async () => {
    const mine = await session();
    const theirs = await session();
    const sendId = await sendFor(theirs);
    const res = await post(ROUTES.pushOpen, { sendId }, mine);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await opened()).toBe(0);
  });

  it("refuses a body that is not an open, and needs a session", async () => {
    const t = await session();
    for (const body of [{}, { sendId: "" }, { sendId: 4 }, { sendId: "x", action: "swipe" }]) {
      expect((await post(ROUTES.pushOpen, body, t)).status).toBe(400);
    }
    expect((await post(ROUTES.pushOpen, { sendId: "x" })).status).toBe(401);
  });
});

describe("push delivered beacon", () => {
  async function sendFor(t: string): Promise<string> {
    const id = crypto.randomUUID();
    await store.createSend((await store.userIdForToken(t))!, {
      id, kind: "campaign", ref: null, templateKey: "deliv-t", lang: "en", variant: null,
      token: "ExponentPushToken[deliv]", state: "accepted",
    });
    return id;
  }
  const delivered = async () =>
    (await store.pushOpenStats({ from: null, to: null }, "UTC")).filter((r) => r.templateKey === "deliv-t").reduce((n, r) => n + r.delivered, 0);

  it("records a delivery once, however often it is reported", async () => {
    const t = await session();
    const sendId = await sendFor(t);
    for (let i = 0; i < 2; i++) {
      const res = await post(ROUTES.pushDelivered, { sendId }, t);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    }
    expect(await delivered()).toBe(1);
  });

  it("answers the same for another account's send and records nothing", async () => {
    const mine = await session();
    const sendId = await sendFor(await session());
    const res = await post(ROUTES.pushDelivered, { sendId }, mine);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await delivered()).toBe(0);
  });

  it("refuses a body without a send id, and needs a session", async () => {
    const t = await session();
    for (const body of [{}, { sendId: "" }, { sendId: 4 }]) {
      expect((await post(ROUTES.pushDelivered, body, t)).status).toBe(400);
    }
    expect((await post(ROUTES.pushDelivered, { sendId: "x" })).status).toBe(401);
  });
});

describe("push consent (tips and offers)", () => {
  it("is off by default, turns on with a moment, off again, and needs a session and a boolean", async () => {
    const t = await session();
    expect(await (await get(ROUTES.pushConsent, t)).json()).toEqual({ offers: false, at: null, notifications: true, mealReminders: DEFAULT_MEAL_REMINDERS, webPushKey: null });
    const on = await (await post(ROUTES.pushConsent, { offers: true }, t)).json() as { offers: boolean; at: string };
    expect(on.offers).toBe(true);
    expect(Date.parse(on.at)).toBeGreaterThan(0);
    expect(await (await get(ROUTES.pushConsent, t)).json()).toEqual(on);
    expect(await (await post(ROUTES.pushConsent, { offers: false }, t)).json()).toEqual({ offers: false, at: null, notifications: true, mealReminders: DEFAULT_MEAL_REMINDERS, webPushKey: null });
    for (const body of [{}, { offers: "yes" }]) expect((await post(ROUTES.pushConsent, body, t)).status).toBe(400);
    expect((await get(ROUTES.pushConsent)).status).toBe(401);
  });
});

describe("push tokens", () => {
  const token = () => `ExponentPushToken[${crypto.randomUUID().slice(0, 12)}]`;

  it("registers a token and reads it back off the store", async () => {
    const t = await session();
    const pushToken = token();
    const res = await post(ROUTES.pushToken, { token: pushToken, platform: "ios" }, t);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ registered: true });
    const userId = (await store.userIdForToken(t))!;
    expect(await store.pushTokensFor(userId)).toEqual([{ token: pushToken, platform: "ios", app: "eait" }]);
  });

  it("stores the zone the app reports on open, and ignores one it cannot use", async () => {
    const t = await session();
    const userId = (await store.userIdForToken(t))!;
    const tz = async () => (await store.pushAudience()).find((r) => r.userId === userId)?.timezone;
    await post(ROUTES.pushToken, { token: token(), platform: "ios", timezone: "Asia/Tokyo" }, t);
    expect(await tz()).toBe("Asia/Tokyo");
    // An unusable zone is not a reason to refuse the token: the registration still lands, the zone stays.
    const res = await post(ROUTES.pushToken, { token: token(), platform: "ios", timezone: "Mars/Base" }, t);
    expect(res.status).toBe(200);
    expect(await tz()).toBe("Asia/Tokyo");
  });

  it("is idempotent — the app re-registers on every launch", async () => {
    const t = await session();
    const pushToken = token();
    await post(ROUTES.pushToken, { token: pushToken, platform: "ios" }, t);
    await post(ROUTES.pushToken, { token: pushToken, platform: "ios" }, t);
    const userId = (await store.userIdForToken(t))!;
    expect(await store.pushTokensFor(userId)).toHaveLength(1);
  });

  it("unregisters, and says so when there was nothing to unregister", async () => {
    const t = await session();
    const pushToken = token();
    await post(ROUTES.pushToken, { token: pushToken, platform: "ios" }, t);
    const first = await del(ROUTES.pushToken, { token: pushToken }, t);
    expect(await first.json()).toEqual({ registered: false });
    const again = await del(ROUTES.pushToken, { token: pushToken }, t);
    expect(again.status).toBe(200);
    const userId = (await store.userIdForToken(t))!;
    expect(await store.pushTokensFor(userId)).toEqual([]);
  });

  it("refuses a body that is not a push token", async () => {
    const t = await session();
    for (const body of [
      {}, { token: "" }, { token: "not-a-token", platform: "ios" },
      { token: `ExponentPushToken[${"x".repeat(300)}]`, platform: "ios" },
      { token: token(), platform: "windows" },
      { token: token() },
    ]) {
      expect((await post(ROUTES.pushToken, body, t)).status).toBe(400);
    }
  });

  it("needs a session, on both methods", async () => {
    expect((await post(ROUTES.pushToken, { token: token(), platform: "ios" })).status).toBe(401);
    expect((await del(ROUTES.pushToken, { token: token() })).status).toBe(401);
  });

  it("keeps one account's device out of another's list", async () => {
    const mine = await session();
    const theirs = await session();
    const pushToken = token();
    await post(ROUTES.pushToken, { token: pushToken, platform: "ios" }, theirs);
    const mineId = (await store.userIdForToken(mine))!;
    expect(await store.pushTokensFor(mineId)).toEqual([]);
    // And a token this account does not hold is not this account's to drop.
    const res = await del(ROUTES.pushToken, { token: pushToken }, mine);
    expect(res.status).toBe(200);
    const theirsId = (await store.userIdForToken(theirs))!;
    expect(await store.pushTokensFor(theirsId)).toHaveLength(1);
  });

  it("is bounded per address, like every other unbilled write here", async () => {
    // `POST /v1/auth/device` mints an account for anybody with a 32-character string, so an
    // account-scoped bound is worth one extra HTTP call to reset. Every token accepted is a row
    // that lives until the account is deleted, and `isPushToken` only checks a shape — a caller
    // can invent as many valid-looking ones as it likes.
    const s = memoryStore();
    const config = { ...CONFIG, linesRateLimitPerHour: 3 };
    const h = createRouter({ store: s, config, llm: demoPorts(), push: fakePush(), mail: logMail() }, s, testVerifier);
    const res = await h(new Request(url(ROUTES.authDevice), {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceId: crypto.randomUUID() + crypto.randomUUID() }),
    }));
    const { token: bearer } = await res.json() as { token: string };
    const register = (n: number) => h(new Request(url(ROUTES.pushToken), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ token: `ExponentPushToken[flood-${n}]`, platform: "ios" }),
    }));

    for (let i = 0; i < 3; i++) expect((await register(i)).status).toBe(200);
    const refused = await register(99);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBeTruthy();
    // Its OWN counter: the lines allowance is spent separately, exactly as the meal editor's is.
    const lines = await h(new Request(url(ROUTES.messagesLines), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ lines: [{ role: "user", text: "hi" }] }),
    }));
    expect(lines.status).not.toBe(429);
  });

  it("erases the device with the account", async () => {
    const t = await session();
    await post(ROUTES.pushToken, { token: token(), platform: "ios" }, t);
    const userId = (await store.userIdForToken(t))!;
    await handle(new Request(url(ROUTES.account), {
      method: "DELETE", headers: { authorization: `Bearer ${t}` },
    }));
    expect(await store.pushTokensFor(userId)).toEqual([]);
  });
});

describe("the streamed photo route", () => {
  /** The stream, read whole and parsed line by line. */
  async function ndjson(res: Response): Promise<PhotoEvent[]> {
    return (await res.text()).split("\n").filter(Boolean).map((l) => JSON.parse(l) as PhotoEvent);
  }
  const streamed = (token: string, files = 1, caption?: string) => {
    const req = photoRequest(token, files, caption);
    req.headers.set("accept", NDJSON);
    return handle(req);
  };

  it("streams NDJSON when asked: the reading line and the items — each carrying its words — then the result as the last line", async () => {
    const token = await session();
    const res = await streamed(token);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(NDJSON);
    const events = await ndjson(res);
    // `reading` opens the stream — the client's pending line, already worded, never composed there.
    expect(events[0]).toEqual({ kind: "reading", line: expect.any(String) });
    const last = events.at(-1) as MealLogged;
    expect(last.kind).toBe("logged");
    expect(events.filter((e) => e.kind === "item").length).toBe(last.analysis.items.length);
    for (const e of events) if (e.kind === "item") expect(typeof e.line).toBe("string");
  });

  it("carries a reply's quoted line, and ignores an id it cannot quote", async () => {
    const token = await session();
    type Thread = { entries: { id: string; role: string; kind: string; text: string; quote?: unknown }[] };
    const thread = async () => (await (await handle(new Request(url(ROUTES.messages), { headers: { authorization: `Bearer ${token}` } }))).json() as Thread).entries;
    await post(ROUTES.messages, { text: "how did my week go?" }, token);
    const coach = (await thread()).at(-1)!;
    expect((await post(ROUTES.messages, { text: "and the protein?", replyToLineId: coach.id }, token)).status).toBe(200);
    // A client that sends something else gets the turn it would have had without the field.
    expect((await post(ROUTES.messages, { text: "and the fat?", replyToLineId: 42 }, token)).status).toBe(200);
    const mine = (await thread()).filter((e) => e.role === "user");
    expect(mine.map((e) => e.quote)).toEqual([undefined, { lineId: coach.id, role: "assistant", text: coach.text }, undefined]);
  });

  it("answers JSON, as before, without the accept header", async () => {
    const token = await session();
    const res = await handle(photoRequest(token));
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(((await res.json()) as { kind: string }).kind).toBe("logged");
  });

  it("puts an engine refusal on the last line of a 200 stream", async () => {
    const token = await session();
    const res = await streamed(token, 1, DEMO_NOT_FOOD);
    expect(res.status).toBe(200);
    const events = await ndjson(res);
    expect(events.at(-1)).toEqual({ kind: "not-food" });
  });

  it("words a throw after the meal was logged as an unknown outcome, never as a failed analysis (#514)", async () => {
    const token = await session();
    // The day's totals are read AFTER the insert, so a store failing there fails a turn whose meal
    // is already in the diary.
    const read = store.mealsForDate;
    store.mealsForDate = async () => { throw new Error("the database went away"); };
    const events = await ndjson(await streamed(token));
    store.mealsForDate = read;
    expect(events.at(-1)).toEqual({ kind: OUTCOME_UNKNOWN });
    const day = await (await get(ROUTES.day, token)).json() as { meals: unknown[] };
    expect(day.meals.length).toBe(1);
  });

  it("logs the meal even when the reader cancels after the first line — the charge stood, so the diary must too", async () => {
    const token = await session();
    const reader = (await streamed(token)).body!.getReader();
    expect((await reader.read()).done).toBe(false);
    await reader.cancel();
    // The demo analyzer is still streaming its chunks into a closed stream. The meal lands anyway.
    for (let i = 0; i < 40; i++) {
      const day = await (await get(ROUTES.day, token)).json() as { meals: unknown[] };
      if (day.meals.length === 1) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("the meal never landed after the reader cancelled");
  });

  it("still 413s an oversized body on the streaming path", async () => {
    const token = await session();
    const res = await handle(new Request(url(ROUTES.photo), {
      method: "POST", body: new FormData(),
      headers: { authorization: `Bearer ${token}`, accept: NDJSON, "content-length": String(50 * 1024 * 1024) },
    }));
    expect(res.status).toBe(413);
  });
});

describe("the stream's keepalive", () => {
  it("writes blank lines while the analyzer is silent, and the client's splitter ignores them", async () => {
    const slow: LlmPorts = {
      ...demoPorts(),
      analyzePhoto: async (input, onDelta) => {
        await new Promise((r) => setTimeout(r, 120));
        return demoPorts().analyzePhoto(input, onDelta);
      },
    };
    const deps: EngineDeps = { store, config: CONFIG, llm: slow, push: fakePush(), mail: logMail() };
    const h = createRouter(deps, store, testVerifier, { streamKeepaliveMs: 20 });
    const res = await post(ROUTES.authDevice, { deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en-GB" });
    const { token } = await res.json() as { token: string };
    // Signed in, like every account that may analyse — an anonymous one is refused (S8).
    await h(new Request(url(ROUTES.authGoogle), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ idToken: `ok:google:ka-${crypto.randomUUID()}`, terms: true }),
    }));
    await patch(ROUTES.profile, {
      goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
      target_weight_kg: 65, activity: "some", pace: "steady", country: "gb",
      restrictions: [], complete_onboarding: true,
    }, token);
    const req = photoRequest(token);
    req.headers.set("accept", NDJSON);
    const text = await (await h(req)).text();
    const raw = text.split("\n");
    // At least three blank lines in ~120 ms of silence, and the last line is still the result.
    expect(raw.filter((l) => l === "").length).toBeGreaterThanOrEqual(3);
    const lines = raw.filter(Boolean).map((l) => JSON.parse(l) as PhotoEvent);
    expect(lines.at(-1)!.kind).toBe("logged");
  });
});

describe("the text turn, streamed (#508)", () => {
  it("answers as its last line, past the keepalives", async () => {
    const slow: LlmPorts = {
      ...demoPorts(),
      routeText: async (...args) => {
        await new Promise((r) => setTimeout(r, 120));
        return demoPorts().routeText(...args);
      },
    };
    const deps: EngineDeps = { store, config: CONFIG, llm: slow, push: fakePush(), mail: logMail() };
    const h = createRouter(deps, store, testVerifier, { streamKeepaliveMs: 20 });
    const res = await h(new Request(url(ROUTES.messages), {
      method: "POST",
      headers: { authorization: `Bearer ${await session()}`, "content-type": "application/json", accept: NDJSON },
      body: JSON.stringify({ text: "how did my week go?" }),
    }));
    expect(res.headers.get("content-type")).toBe(NDJSON);
    const raw = (await res.text()).split("\n");
    expect(raw.filter((l) => l === "").length).toBeGreaterThanOrEqual(3);
    expect((JSON.parse(raw.filter(Boolean).at(-1)!) as { kind: string }).kind).toBe("answered");
  });

  // A proxy holds the headers until the first byte (Caddy does), and a client's two ticks are that
  // answer: the first byte goes out before the turn has done anything.
  it("writes an empty line on open, before the turn has answered", async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const blocked: LlmPorts = {
      ...demoPorts(),
      routeText: async (...args) => { await held; return demoPorts().routeText(...args); },
    };
    const deps: EngineDeps = { store, config: CONFIG, llm: blocked, push: fakePush(), mail: logMail() };
    const h = createRouter(deps, store, testVerifier, { streamKeepaliveMs: 60_000 });
    const res = await h(new Request(url(ROUTES.messages), {
      method: "POST",
      headers: { authorization: `Bearer ${await session()}`, "content-type": "application/json", accept: NDJSON },
      body: JSON.stringify({ text: "how did my week go?" }),
    }));
    const reader = res.body!.getReader();
    const first = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), 500))]);
    release();
    expect(first === null ? null : new TextDecoder().decode(first.value)).toBe("\n");
    while (!(await reader.read()).done);
  });

  it("refuses in-band once the stream has begun, and with a status before it", async () => {
    // A fresh device account has no profile, and the ENGINE is what says so, after the 200 went out.
    const minted = await post(ROUTES.authDevice, { deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en-GB" });
    const { token } = await minted.json() as { token: string };
    const turn = (text: string) => handle(new Request(url(ROUTES.messages), {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: NDJSON },
      body: JSON.stringify({ text }),
    }));
    const streamed = await turn("two eggs");
    expect(streamed.status).toBe(200);
    expect(JSON.parse((await streamed.text()).trim().split("\n").at(-1)!)).toEqual({ kind: "not-onboarded" });
    // What the route refuses before the engine runs is still a status, stream or no stream.
    expect((await turn(" ")).status).toBe(400);
  });

  it("answers JSON, as before, without the accept header", async () => {
    const res = await post(ROUTES.messages, { text: "how did my week go?" }, await session());
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(((await res.json()) as { kind: string }).kind).toBe("answered");
  });
});

describe("GET /v1/meals/:id/photos/:n", () => {
  it("returns the caller's photo with its sniffed mime, and nothing to anyone else", async () => {
    const token = await session();
    const logged = await (await handle(photoRequest(token, 2))).json() as { mealId: string };
    const res = await get(ROUTES.mealPhoto(logged.mealId, 1), token);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual(Array.from(jpegBytes(2)));

    expect((await get(ROUTES.mealPhoto(logged.mealId, 2), token)).status).toBe(404);
    expect((await get(ROUTES.mealPhoto(logged.mealId, 0), await session())).status).toBe(404);
    expect((await get(ROUTES.mealPhoto(logged.mealId, 0))).status).toBe(401);
  });
});

describe("GET /v1/meals/:id/card", () => {
  const pngSize = (bytes: Uint8Array) => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint32(16), height: view.getUint32(20) };
  };

  // Every card is a full render, and a loaded machine makes each one several times slower. So the
  // renders are spread over tests: one test holding all twelve ran into its limit on a busy host.
  const loggedMeal = async () => {
    const token = await session();
    const { mealId } = await (await handle(photoRequest(token))).json() as { mealId: string };
    const card = (query: string) => get(`${ROUTES.mealCard(mealId)}?format=${query}`, token);
    const png = async (query: string) => {
      const res = await card(query);
      expect(res.status).toBe(200);
      return Buffer.from(await res.arrayBuffer());
    };
    return { token, mealId, card, png };
  };

  it("returns the caller's rendered Story or Post, and no one else's meal", async () => {
    const { mealId, card } = await loggedMeal();
    const res = await card("story");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const bytes = new Uint8Array(await res.arrayBuffer());
    expect(Array.from(bytes.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(pngSize(bytes)).toEqual({ width: 1080, height: 1920 });

    expect((await card("post")).status).toBe(200);
    expect((await get(`${ROUTES.mealCard(mealId)}?format=story`, await session())).status).toBe(404);
    expect((await get(`${ROUTES.mealCard(mealId)}?format=story`)).status).toBe(401);
  });

  it("refuses a card request it cannot read", async () => {
    const { token, mealId, card } = await loggedMeal();
    expect((await get(`/v1/meals/${mealId}/card`, token)).status).toBe(400);
    for (const q of ["square", "post&basis=plate", "post&name=2", "post&frame=2", "post&kcal=no", `post&text=${"x".repeat(81)}`]) {
      expect((await card(q)).status).toBe(400);
    }
  });

  it("draws the card for a portion, and with the name on or off", async () => {
    const { png } = await loggedMeal();
    await png("post&basis=portion");
    expect((await png("post&name=1")).equals(await png("post&name=0"))).toBe(false);
  });

  it("changes the picture for each card option, and not for the defaults", async () => {
    const { png } = await loggedMeal();
    const plain = await png("post");
    for (const q of ["&frame=0", "&kcal=0", "&text=Sunday%20plate"]) expect((await png(`post${q}`)).equals(plain)).toBe(false);
    expect((await png("post&frame=1&kcal=1")).equals(plain)).toBe(true);
  });

  it("draws a text of eighty emoji, and one with a character XML forbids", async () => {
    const { png } = await loggedMeal();
    await png(`post&text=${encodeURIComponent("🍣".repeat(80))}`);
    await png("post&text=a%EF%BF%BEb");
  });

  it("serves /health while Japanese photo cards render off the event loop", async () => {
    const token = await session();
    await patch(ROUTES.profile, { lang: "ja" }, token);
    const form = new FormData();
    form.append("photo", new File([readFileSync(new URL("../web/browser/fixture-meal.png", import.meta.url))], "meal.png", { type: "image/png" }));
    const upload = await handle(new Request(url(ROUTES.photo), {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-length": DECLARED_LENGTH }, body: form,
    }));
    const logged = await upload.json() as { mealId: string };
    const cardPath = `${ROUTES.mealCard(logged.mealId)}?format=post`;
    // Warm the worker pool, so each render below is dispatched to a worker that holds the fonts.
    expect((await get(cardPath, token)).status).toBe(200);

    const posted = spyOn(Worker.prototype, "postMessage");
    try {
      let answered = 0;
      const cards = [...Array(4)].map(() => get(cardPath, token).then((res) => { answered += 1; return res; }));
      for (let i = 0; i < 200 && posted.mock.calls.length === 0; i++) await Bun.sleep(0);
      // The mechanism behind the old <200 ms bound: the renders were handed to workers, so a
      // request handled on this thread answered while rasterisation was still outstanding.
      expect(posted.mock.calls.length).toBeGreaterThan(0);
      const health = await get(ROUTES.health);
      expect(health.status).toBe(200);
      expect(answered).toBeLessThan(4);
      for (const card of await Promise.all(cards)) expect(card.status).toBe(200);
    } finally {
      posted.mockRestore();
    }
  });

  it("refuses Indic and Arabic locales, whose scripts the renderer cannot shape (ieat-app#3884)", async () => {
    const token = await session();
    const logged = await (await handle(photoRequest(token))).json() as { mealId: string };
    for (const lang of ["hi", "mr", "bn", "gu", "kn", "ml", "or", "pa", "ta", "te", "ar"]) {
      await patch(ROUTES.profile, { lang }, token);
      const res = await get(`${ROUTES.mealCard(logged.mealId)}?format=post`, token);
      expect(res.status).toBe(422);
      expect(((await res.json()) as { error: string }).error).toBe("card-language-unsupported");
    }
    for (const lang of ["en", "ja", "th"]) {
      await patch(ROUTES.profile, { lang }, token);
      expect((await get(`${ROUTES.mealCard(logged.mealId)}?format=post`, token)).status).toBe(200);
    }
  });
});

describe("POST /v1/meals/:id/reanalyze", () => {
  it("re-reads the photo for the owner and 404s a meal with none", async () => {
    const token = await session();
    const logged = await (await handle(photoRequest(token))).json() as { mealId: string };
    const res = await post(ROUTES.mealReanalyze(logged.mealId), {}, token);
    expect(res.status).toBe(200);
    expect((await res.json() as { via: string }).via).toBe("reanalysis");
    expect((await post(ROUTES.mealReanalyze(logged.mealId), {}, await session())).status).toBe(409);
    const proposed = await (await post(ROUTES.messages, { text: "a bowl of rice" }, token)).json() as { pendingId: string };
    const textMeal = await (await post(ROUTES.pendingConfirm(proposed.pendingId), {}, token)).json() as { mealId: string };
    const none = await post(ROUTES.mealReanalyze(textMeal.mealId), {}, token);
    expect(none.status).toBe(404);
    expect((await none.json() as { error: string }).error).toBe("no-photo");
  });
});

describe("email sign-in without a mailer (#569)", () => {
  it("does not exist: both routes 404 and the profile tells the client to hide the button", async () => {
    const off = memoryStore();
    const h = createRouter(
      { store: off, config: { ...CONFIG, mailProvider: "off" }, llm: demoPorts(), push: fakePush(), mail: logMail() },
      off, testVerifier,
    );
    const post = (route: string, body: unknown) =>
      h(new Request(url(route), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
    expect((await post(ROUTES.authEmailCode, { email: "a@example.com" })).status).toBe(404);
    expect((await post(ROUTES.authEmailVerify, { email: "a@example.com", code: "123456", terms: true })).status).toBe(404);

    const device = await post(ROUTES.authDevice, { deviceId: "d".repeat(32) });
    const { token } = await device.json() as { token: string };
    const profile = await h(new Request(url(ROUTES.profile), { headers: { authorization: `Bearer ${token}` } }));
    expect(((await profile.json()) as { limits: { emailSignIn: boolean } }).limits.emailSignIn).toBe(false);
  });
});

describe("POST /v1/meals/update/queue", () => {
  it("takes a note with no meal — a chat send — and still wants one on the bound kinds", async () => {
    const token = await session();
    const clientId = crypto.randomUUID();
    const res = await post(ROUTES.mealUpdateQueue, { kind: "note", text: "half that", clientId }, token);
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ kind: "queued", jobId: clientId });
    // A note that names a meal keeps working; a malformed one is refused either way.
    const bound = crypto.randomUUID();
    expect((await post(ROUTES.mealUpdateQueue, { kind: "note", mealId: crypto.randomUUID(), text: "half that", clientId: bound }, token)).status).toBe(202);
    expect((await post(ROUTES.mealUpdateQueue, { kind: "note", mealId: 5, text: "half that", clientId: crypto.randomUUID() }, token)).status).toBe(400);
    // The bound kinds still refuse the field's absence.
    expect((await post(ROUTES.mealUpdateQueue, { kind: "ingredients", edit: { kcal: 500 }, clientId: crypto.randomUUID() }, token)).status).toBe(400);
    expect((await post(ROUTES.mealUpdateQueue, { kind: "reread", clientId: crypto.randomUUID() }, token)).status).toBe(400);
  });
});

describe("promo codes (S4, #3695)", () => {
  const code = { days: null, discountCode: null, percent: null, checkoutUrl: null, expiresAt: null, maxRedemptions: null };

  it("a free code is redeemed once per account, the profile shows it live, and each refusal has its status", async () => {
    await store.putPromoCode({ ...code, code: "BLOG30", kind: "free", days: 30 });
    await store.putPromoCode({ ...code, code: "OLD", kind: "free", days: 30, expiresAt: "2020-01-01T00:00:00.000Z" });
    const token = await session();
    expect((await post(ROUTES.promoRedeem, { code: "nope" }, token)).status).toBe(422);
    expect((await post(ROUTES.promoRedeem, {}, token)).status).toBe(422);
    const expired = await post(ROUTES.promoRedeem, { code: "old" }, token);
    expect([expired.status, await expired.json()]).toEqual([410, { error: "promo-expired" }]);
    const res = await post(ROUTES.promoRedeem, { code: " blog30 " }, token);
    expect(res.status).toBe(200);
    const body = await res.json() as PromoRedeemResponse;
    expect([body.kind, body.code, body.percent, body.profile.entitlement.active]).toEqual(["free", "BLOG30", null, true]);
    const again = await post(ROUTES.promoRedeem, { code: "BLOG30" }, token);
    expect([again.status, await again.json()]).toEqual([409, { error: "promo-already" }]);
  });

  it("a discount code answers its percent and leaves the account unentitled", async () => {
    await store.putPromoCode({ ...code, code: "TEN", kind: "discount", discountCode: "RC_TEN", percent: 10 });
    const token = await session();
    const body = await (await post(ROUTES.promoRedeem, { code: "ten" }, token)).json() as PromoRedeemResponse;
    expect([body.kind, body.percent, body.profile.entitlement.active]).toEqual(["discount", 10, false]);
  });

  it("needs a bearer", async () => {
    expect((await post(ROUTES.promoRedeem, { code: "TEN" })).status).toBe(401);
  });

  it("an account deleted — not merged — under the redeem answers 401 unauthenticated", async () => {
    // #1342: redeemPromoCampaign 'gone' with mergedInto naming nobody is a delete, not a merge —
    // the session is dead, so the answer is the same one a dead token gets.
    await store.putPromoCode({ ...code, code: "BLOG30", kind: "free", days: 30 });
    const token = await session();
    const redeem = store.redeemPromoCampaign.bind(store);
    const mergedInto = store.mergedInto.bind(store);
    store.redeemPromoCampaign = () => Promise.resolve("gone" as const);
    store.mergedInto = () => Promise.resolve(null);
    try {
      const res = await post(ROUTES.promoRedeem, { code: "BLOG30" }, token);
      expect([res.status, await res.json()]).toEqual([401, { error: "unauthenticated" }]);
    } finally {
      store.redeemPromoCampaign = redeem;
      store.mergedInto = mergedInto;
    }
  });
});

describe("refer a friend (#899)", () => {
  const me = async (token: string) => await (await get(ROUTES.profile, token)).json() as ProfileResponse;
  /** Onboarded through the plan, country not yet asked — the account the country screen meets. */
  const beforeCountry = async (): Promise<string> => {
    const { token } = await (await post(ROUTES.authDevice, { deviceId: crypto.randomUUID() + crypto.randomUUID(), locale: "en-GB" })).json() as { token: string };
    await post(ROUTES.authGoogle, { idToken: `ok:google:s-${crypto.randomUUID()}`, terms: true }, token);
    await patch(ROUTES.profile, {
      goal: "lose", sex: "female", birth_year: 1990, height_cm: 165, weight_kg: 70,
      target_weight_kg: 65, activity: "some", pace: "steady", restrictions: [], complete_onboarding: true,
    }, token);
    return token;
  };

  it("the first country answer comes back with no invite link, so no shipped build asks for a friend's link; a read still has it (#3195)", async () => {
    const token = await beforeCountry();
    const written = await (await patch(ROUTES.profile, { country: "de" }, token)).json() as ProfileResponse;
    expect(written.referral.link).toBe("");
    expect((await me(token)).referral.link).toMatch(/\/r\/[A-HJ-NP-Z2-9]{6}$/);
    const other = await (await patch(ROUTES.profile, { height_cm: 171 }, token)).json() as ProfileResponse;
    expect(other.referral.link).toMatch(/\/r\//);
    // A later edit of the answer keeps the invite card's link: the phone and the web You screen store this response.
    const edited = await (await patch(ROUTES.profile, { country: "gb" }, token)).json() as ProfileResponse;
    expect(edited.referral.link).toMatch(/\/r\//);
  });

  it("the system's own country fill keeps the link, and the answer after it still blanks it (#3195)", async () => {
    const token = await beforeCountry();
    const filled = await (await patch(ROUTES.profile, { country: "de", filled: true }, token)).json() as ProfileResponse;
    expect(filled.referral.link).toMatch(/\/r\//);
    const answered = await (await patch(ROUTES.profile, { country: "de" }, token)).json() as ProfileResponse;
    expect(answered.referral.link).toBe("");
  });

  it("a friend's code entered after sign-up still earns the free week (#3195)", async () => {
    const referrer = await session();
    const friend = await session();
    await patch(ROUTES.profile, { country: "de" }, friend);
    const link = (await me(referrer)).referral.link;
    expect((await post(ROUTES.referralRedeem, { code: link }, friend)).status).toBe(200);
    const view = await me(friend);
    expect(view.referral.applied).toBe(true);
    expect(view.entitlement.active).toBe(true);
  });

  it("applies a friend's link once, and answers each refusal at its status", async () => {
    const referrer = await session();
    const friend = await session();
    const link = (await me(referrer)).referral.link;
    expect(link).toMatch(/\/r\/[A-HJ-NP-Z2-9]{6}$/);

    expect((await post(ROUTES.referralRedeem, { code: "ZZZZZZ" }, friend)).status).toBe(422);
    expect(await (await post(ROUTES.referralRedeem, { code: (await me(friend)).referral.link }, friend)).json())
      .toEqual({ error: "referral-own" });
    expect((await post(ROUTES.referralRedeem, {}, friend)).status).toBe(422);

    const res = await post(ROUTES.referralRedeem, { code: link }, friend);
    expect(res.status).toBe(200);
    const view = await res.json() as ProfileResponse;
    expect(view.referral.applied).toBe(true);
    expect(view.entitlement.active).toBe(true);

    const again = await post(ROUTES.referralRedeem, { code: link }, friend);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "referral-already" });
    // The referrer is told someone joined and is granted nothing: their week comes from a payment.
    expect((await me(referrer)).referral).toMatchObject({ joined: 1, subscribed: 0, weeksEarned: 0 });
    expect((await me(referrer)).entitlement.active).toBe(false);
  });

  it("will not take a referral through the profile", async () => {
    const referrer = await session();
    const token = await session();
    const userId = (await me(referrer)).profile.user_id;
    await patch(ROUTES.profile, { referred_by: userId, bonus_until: "2099-01-01T00:00:00.000Z" }, token);
    expect((await me(token)).referral.applied).toBe(false);
    expect((await me(token)).entitlement.active).toBe(false);
  });

  it("counts a share by its label, 204, and refuses free text", async () => {
    const token = await session();
    expect((await post(ROUTES.referralShared, { via: "whatsapp" }, token)).status).toBe(204);
    expect((await post(ROUTES.referralShared, { via: "my friend Anna" }, token)).status).toBe(400);
    expect((await post(ROUTES.referralShared, {}, token)).status).toBe(400);
  });

  it("needs a session", async () => {
    expect((await post(ROUTES.referralRedeem, { code: "K7M2QD" })).status).toBe(401);
    expect((await post(ROUTES.referralShared, { via: "copy" })).status).toBe(401);
  });
});

describe("store-review sign-in (eait#713)", () => {
  const REVIEW = { storeReviewEmail: "review@eait.fit", storeReviewCode: "246810" };
  function reviewRouter(overrides: Partial<Config>) {
    const s = memoryStore();
    const sent: { to: string; code: string }[] = [];
    const h = createRouter(
      {
        store: s, config: { ...CONFIG, authRateLimitPerHour: 1000, ...overrides }, llm: demoPorts(), push: fakePush(),
        mail: { async sendSignInCode(to, code) { sent.push({ to, code }); }, async sendAlert() {} },
      },
      s, testVerifier,
    );
    const post = (route: string, body: unknown, peer = "203.0.113.1") =>
      h(new Request(url(route), {
        method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": peer }, body: JSON.stringify(body),
      }));
    const verify = (email: string, code: string, peer?: string) => post(ROUTES.authEmailVerify, { email, code, terms: true }, peer);
    const active = async (token: string) => {
      const res = await h(new Request(url(ROUTES.profile), { headers: { authorization: `Bearer ${token}` } }));
      return ((await res.json()) as { entitlement: { active: boolean } }).entitlement.active;
    };
    return { post, verify, active, sent };
  }

  it("is off unless both values are set", async () => {
    for (const half of [{ storeReviewEmail: REVIEW.storeReviewEmail }, { storeReviewCode: REVIEW.storeReviewCode }]) {
      const r = reviewRouter(half);
      expect((await r.verify(REVIEW.storeReviewEmail, REVIEW.storeReviewCode)).status).toBe(410);
      expect((await r.post(ROUTES.authEmailCode, { email: REVIEW.storeReviewEmail })).status).toBe(204);
      expect(r.sent.map((m) => m.to)).toEqual([REVIEW.storeReviewEmail]);
    }
  });

  it("signs in the configured address with the fixed code, mails nothing, and comps the paid tier", async () => {
    const r = reviewRouter(REVIEW);
    expect((await r.post(ROUTES.authEmailCode, { email: " Review@EAIT.fit " })).status).toBe(204);
    expect(r.sent).toEqual([]);
    const res = await r.verify(" Review@EAIT.fit ", " 246810 ");
    expect(res.status).toBe(200);
    expect(await r.active(((await res.json()) as { token: string }).token)).toBe(true);
  });

  it("cannot be reached with a wrong code, and wrong tries do not burn it", async () => {
    const r = reviewRouter(REVIEW);
    for (const wrong of ["246811", "24681", "2468100", "000000", "", "x"]) {
      const res = await r.verify(REVIEW.storeReviewEmail, wrong);
      expect(res.status).not.toBe(200);
    }
    expect((await r.verify(REVIEW.storeReviewEmail, "000000")).status).toBe(401);
    expect((await r.verify(REVIEW.storeReviewEmail, REVIEW.storeReviewCode)).status).toBe(200);
  });

  it("refuses every peer once ten wrong codes landed this hour, and takes the code again after it", async () => {
    const r = reviewRouter(REVIEW);
    const start = new Date("2026-10-23T12:00:00Z");
    setSystemTime(start);
    try {
      for (let i = 0; i < 10; i++) expect((await r.verify(REVIEW.storeReviewEmail, "000000", `198.51.100.${i}`)).status).toBe(401);
      const locked = await r.verify(REVIEW.storeReviewEmail, REVIEW.storeReviewCode, "192.0.2.99");
      expect(locked.status).toBe(429);
      expect(Number(locked.headers.get("retry-after"))).toBe(3600);
      // Every other address keeps its own path while the reviewer one is locked.
      expect((await r.verify("someone@example.com", "000000")).status).toBe(410);
      setSystemTime(new Date(start.getTime() + 60 * 60_000));
      expect((await r.verify(REVIEW.storeReviewEmail, REVIEW.storeReviewCode)).status).toBe(200);
    } finally {
      setSystemTime();
    }
  });

  it("works only for that address: every other one keeps the mailed code, and is not comped", async () => {
    const r = reviewRouter(REVIEW);
    expect((await r.verify("someone@example.com", REVIEW.storeReviewCode)).status).toBe(410);
    expect((await r.post(ROUTES.authEmailCode, { email: "someone@example.com" })).status).toBe(204);
    expect(r.sent.map((m) => m.to)).toEqual(["someone@example.com"]);
    const res = await r.verify("someone@example.com", r.sent[0]!.code);
    expect(res.status).toBe(200);
    expect(await r.active(((await res.json()) as { token: string }).token)).toBe(false);
  });
});

describe("meal-changed over HTTP (ieat-app#2695)", () => {
  /** Every versioned meal write loses its race: what a PATCH landing mid-request looks like to the engine. */
  const alwaysConflicting = () => {
    const s: Store = { ...store, updateMealIfVersion: async () => "conflict" as const };
    handle = createRouter({ store: s, config: CONFIG, llm: demoPorts(), push: fakePush(), mail: logMail() }, s, testVerifier);
  };

  it("PATCH /v1/meals/:id answers 409 meal-changed after three lost races", async () => {
    const token = await session();
    const logged = await (await handle(photoRequest(token))).json() as { mealId: string };
    alwaysConflicting();
    const res = await patch(ROUTES.meal(logged.mealId), { protein_g: 9 }, token);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "meal-changed" });
  });

  it("POST /v1/meals/:id/reanalyze answers 409 meal-changed and keeps the numbers", async () => {
    const token = await session();
    const logged = await (await handle(photoRequest(token))).json() as { mealId: string };
    alwaysConflicting();
    const res = await post(ROUTES.mealReanalyze(logged.mealId), {}, token);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "meal-changed" });
  });

  it("POST /v1/messages answers 409 meal-changed for a correction pinned to its read", async () => {
    const token = await session();
    const logged = await (await handle(photoRequest(token))).json() as { mealId: string };
    alwaysConflicting();
    const res = await post(ROUTES.messages, { text: "only half of it", focusMealId: logged.mealId }, token);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "meal-changed" });
  });
});

// calodex#1516: a client seats a live offer under its words by this id, after any restart.
describe("the typed line names the offer it made", () => {
  const words = "two boiled eggs and a slice of rye bread";
  let deps: EngineDeps;
  beforeEach(() => {
    store = memoryStore();
    deps = { store, config: CONFIG, llm: demoPorts(), push: fakePush(), mail: logMail() };
    handle = createRouter(deps, store, testVerifier);
  });

  /** `session()` with the one grant an unpaid account needs to be offered a meal. */
  async function paying(): Promise<string> {
    const token = await session();
    await store.setFreeAnalyses((await store.userIdForToken(token))!, 10);
    return token;
  }

  async function lineAndOffer(token: string) {
    const { entries } = await (await get(ROUTES.messages, token)).json() as ChatHistoryResponse;
    const { proposals } = await (await get(ROUTES.pending, token)).json() as PendingMealsResponse;
    return { line: entries.find((e) => e.role === "user" && e.text === words), offers: proposals.map((p) => p.pendingId) };
  }

  it("on a plain send", async () => {
    const token = await paying();
    expect((await post(ROUTES.messages, { text: words }, token)).status).toBe(200);
    const { line, offers } = await lineAndOffer(token);
    expect(offers).toHaveLength(1);
    expect(line).toMatchObject({ pendingId: offers[0] });
  });

  it("on a streamed send", async () => {
    const token = await paying();
    const res = await handle(new Request(url(ROUTES.messages), {
      method: "POST",
      headers: { "content-type": "application/json", accept: NDJSON, authorization: `Bearer ${token}` },
      body: JSON.stringify({ text: words }),
    }));
    expect(res.headers.get("content-type")).toContain(NDJSON);
    await res.text();
    const { line, offers } = await lineAndOffer(token);
    expect(offers).toHaveLength(1);
    expect(line).toMatchObject({ pendingId: offers[0] });
  });

  it("on a send that ran as a job", async () => {
    const token = await paying();
    startJobs(deps);
    const clientId = crypto.randomUUID();
    await post(ROUTES.mealUpdateQueue, { kind: "note", text: words, clientId }, token);
    const userId = (await store.userIdForToken(token))!;
    for (let i = 0; i < 100 && (await photoJob(deps, userId, clientId))?.kind !== "settled"; i++) await Bun.sleep(20);
    await drainJobs(deps, 2000);
    const { line, offers } = await lineAndOffer(token);
    expect(offers).toHaveLength(1);
    expect(line).toMatchObject({ pendingId: offers[0] });
  });
});
