// What a revocation does when a statement fails halfway through it.
//
// `revokeAppleIdentity` is three or four writes with no transaction around them, and Apple's
// answer to a 500 is to send the message again. That makes the ORDER a correctness property: every
// step must be safe to repeat, and the one that destroys the lookup key — the `identities` row the
// subject resolves through — must be the last one. Destroy it early and the redelivery resolves to
// nothing, answers 200, and the session the user revoked stays alive with nothing in any log.

import { beforeEach, describe, expect, it } from "bun:test";
import { emptyHealthDay } from "@eait/shared";
import { configDefaults, type Config } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { fakePush } from "../push/fake.ts";
import { fakeAnalytics } from "../analytics/fake.ts";
import { logMail } from "../mail/log.ts";
import { memoryStore } from "../store.memory.ts";
import type { Store } from "../store.ts";
import { AuthError, type IdentityVerifier } from "../auth/verify.ts";
import { isAnonymous, revokeAppleIdentity, signInWithProvider, type EngineDeps } from "./index.ts";

const CONFIG: Config = {
  ...configDefaults(),
  port: 0, databaseUrl: "memory://test",
  llmProvider: "demo", llmModel: "demo", llmApiKey: "unused",
  appleAudiences: ["com.eait.fit.ios"], googleAudiences: ["test.apps.googleusercontent.com"],
};

let store: Store;
const depsFor = (s: Store): EngineDeps => ({ store: s, config: CONFIG, llm: demoPorts(), push: fakePush(), mail: logMail() });

/** The ticked boxes a sign-up carries — the terms box is what the call cannot be made without. */
const CONSENT = { terms: true, marketing: false };

beforeEach(() => { store = memoryStore(); });

const device = () => crypto.randomUUID() + crypto.randomUUID();

/** One store method throws the first time it is called. A connection reset, a statement timeout. */
function failsOnce(inner: Store, method: keyof Store): Store {
  let thrown = false;
  return new Proxy(inner, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (prop !== method || typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        if (!thrown) {
          thrown = true;
          throw new Error(`${String(prop)}: connection reset`);
        }
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  }) as Store;
}

/** Every store call the revocation makes. A failure in any of them must survive one redelivery. */
const STEPS: (keyof Store)[] = ["identityFor", "revokeTokensFor", "revokeMcpConnections", "removeIdentity"];

/**
 * One delivery, then the redelivery Apple sends after a 500. Returns the outcome that stuck.
 *
 * The first call is allowed to succeed: the two paths do not make the same writes, so a step that
 * only the other path touches never bites here. What must hold either way is the state afterwards.
 */
async function redelivered(deps: EngineDeps, subject: string): Promise<string> {
  const first = await revokeAppleIdentity(deps, subject, Date.now()).catch(() => null);
  return first ?? await revokeAppleIdentity(deps, subject, Date.now());
}

describe("a revocation interrupted halfway through", () => {
  for (const step of STEPS) {
    it(`completes on Apple's redelivery when ${String(step)} failed the first time`, async () => {
      // Apple-only: the account must end up erased AND signed out, not stranded in between.
      const userId = await store.createUser("en");
      await store.addIdentity(userId, "apple", "interrupted");
      const token = await store.issueToken(userId);

      const flaky = depsFor(failsOnce(store, step));
      expect(await redelivered(flaky, "interrupted")).toBe("deleted");

      expect(await store.userIdForToken(token)).toBeNull();
      expect(await store.getProfile(userId)).toBeNull();
      expect(await store.userIdForIdentity("apple", "interrupted")).toBeNull();
    });

    it(`completes on Apple's redelivery for a linked account when ${String(step)} failed`, async () => {
      // The same account with a device on it: unlinked, signed out, and still there.
      const { userId } = await store.upsertDeviceUser(device(), "en");
      await store.addIdentity(userId, "apple", "interrupted-linked");
      const token = await store.issueToken(userId);

      const flaky = depsFor(failsOnce(store, step));
      expect(await redelivered(flaky, "interrupted-linked")).toBe("unlinked");

      expect(await store.userIdForToken(token)).toBeNull();
      expect(await store.userIdForIdentity("apple", "interrupted-linked")).toBeNull();
      expect(await store.getProfile(userId)).not.toBeNull();
    });
  }
});

it("a revocation disconnects the account's AI assistants too", async () => {
  const { userId } = await store.upsertDeviceUser(device(), "en");
  await store.addIdentity(userId, "apple", "with-assistant");
  await store.openMcpConnection(userId, { clientId: "https://claude.ai/c", clientName: "Claude" }, {
    accessHash: "a".repeat(64), accessExpiresAt: Date.now() + 60_000, refreshHash: "b".repeat(64), refreshExpiresAt: Date.now() + 60_000,
  });
  expect(await revokeAppleIdentity(depsFor(store), "with-assistant", Date.now())).toBe("unlinked");
  expect(await store.mcpConnections(userId)).toEqual([]);
});

describe("an account carrying two Apple identities", () => {
  it("loses only the revoked one", async () => {
    // Possible: signing into an account that already has Apple with a SECOND Apple ID links it.
    // Deciding "nothing is left" by counting providers rather than rows would erase this account
    // while a subject that can still sign in points at it.
    const userId = await store.createUser("en");
    await store.addIdentity(userId, "apple", "first-apple");
    await store.addIdentity(userId, "apple", "second-apple");

    expect(await revokeAppleIdentity(depsFor(store), "first-apple", Date.now())).toBe("unlinked");

    expect(await store.getProfile(userId)).not.toBeNull();
    expect(await store.userIdForIdentity("apple", "first-apple")).toBeNull();
    expect(await store.userIdForIdentity("apple", "second-apple")).toBe(userId);
  });
});

describe("a delivery that predates the link it names", () => {
  // Apple's notifications carry no expiry and its deliveries are not ordered, so "this user just
  // revoked" and "this is a copy of a message about a link that has since been replaced" arrive
  // looking identical. The second one must do nothing: applied, it tears down a link the user
  // re-granted after the revocation, and on an account whose only way in is Apple it erases
  // everything the user has logged since. Same rule as `putEntitlement` and `weight_measured_at`.

  it("is ignored, leaving the identity and every session alone", async () => {
    const { userId } = await store.upsertDeviceUser(device(), "en");
    await store.addIdentity(userId, "apple", "re-linked");
    const token = await store.issueToken(userId);
    const beforeTheLink = Date.now() - 2 * 24 * 60 * 60 * 1000;

    expect(await revokeAppleIdentity(depsFor(store), "re-linked", beforeTheLink)).toBe("stale");

    expect(await store.userIdForIdentity("apple", "re-linked")).toBe(userId);
    expect(await store.userIdForToken(token)).toBe(userId);
  });

  it("does not erase an account rebuilt on the same Apple id", async () => {
    // The worst version: Apple-only account revoked and deleted, the user comes back, signs in
    // again, and a copy of the original message arrives. Ignoring it is the difference between a
    // returning user and a second erasure.
    const rebuilt = await store.createUser("en");
    await store.addIdentity(rebuilt, "apple", "rebuilt");

    expect(await revokeAppleIdentity(depsFor(store), "rebuilt", Date.now() - 60 * 60 * 1000)).toBe("stale");

    expect(await store.getProfile(rebuilt)).not.toBeNull();
    expect(await store.userIdForIdentity("apple", "rebuilt")).toBe(rebuilt);
  });

  it("applies when the event is newer than the link, which is every real revocation", async () => {
    const userId = await store.createUser("en");
    await store.addIdentity(userId, "apple", "ordinary");
    expect(await revokeAppleIdentity(depsFor(store), "ordinary", Date.now())).toBe("deleted");
  });

  it("applies when the event carries no usable time at all", async () => {
    // A revocation that cannot be ordered is still a revocation, and refusing it would leave the
    // session alive. Unorderable means unorderable — never a licence to ignore.
    const userId = await store.createUser("en");
    await store.addIdentity(userId, "apple", "no-time");
    expect(await revokeAppleIdentity(depsFor(store), "no-time", null)).toBe("deleted");
  });
});

describe("two deliveries for the same subject at once", () => {
  it("never erases an account a device could still reach", async () => {
    // One removes the Apple row; the other must not then read a single remaining row, assume it is
    // the one it came to remove, and delete a user whose device identity was working.
    const { userId } = await store.upsertDeviceUser(device(), "en");
    await store.addIdentity(userId, "apple", "concurrent");

    // A delay anywhere before the write is enough to interleave two deliveries.
    const slow = new Proxy(store, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (prop !== "revokeTokensFor" || typeof value !== "function") return value;
        return async (...args: unknown[]) => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    }) as Store;

    const deps = depsFor(slow);
    await Promise.all([
      revokeAppleIdentity(deps, "concurrent", Date.now()),
      revokeAppleIdentity(deps, "concurrent", Date.now()),
    ]);

    expect(await store.getProfile(userId)).not.toBeNull();
    expect((await store.listIdentities(userId)).map((i) => i.provider)).toEqual(["device"]);
  });
});

/**
 * The address, and the only thing it is: a column on the identity. It is never an account key —
 * `subject` still is — so every one of these asserts on what got STORED, not on who was resolved.
 */
describe("the address the provider vouched for", () => {
  /** Accepts `<subject>` and hands back whatever address the test named, verified. */
  const verifierFor = (email?: string): IdentityVerifier => ({
    async verify(provider, idToken) {
      if (idToken === "") throw new AuthError("invalid");
      return { provider, subject: idToken, ...(email !== undefined ? { email } : {}) };
    },
  });

  const emailOf = async (subject: string, s: Store = store) =>
    (await s.identityFor("apple", subject))?.email ?? null;

  it("stores it on an account created by the sign-in itself", async () => {
    const deps = depsFor(store);
    await signInWithProvider(deps, verifierFor("new@example.com"), "apple", "fresh", undefined, null, "en", CONSENT);
    expect(await emailOf("fresh")).toBe("new@example.com");
  });

  it("stores it when the identity is linked to the anonymous account already in hand", async () => {
    const deps = depsFor(store);
    const anon = (await store.upsertDeviceUser(device(), "en")).userId;
    const out = await signInWithProvider(deps, verifierFor("link@example.com"), "apple", "linked", undefined, anon, "en", CONSENT);
    expect(out.outcome).toBe("linked");
    expect(await emailOf("linked")).toBe("link@example.com");
  });

  it("stores it on the SURVIVING account when an anonymous session merges into a real one", async () => {
    // The merge drops the anonymous account's identities, so the address has to land on the one
    // that is still there afterwards — which is the account the identity resolved to, not the
    // session that was signed in.
    const deps = depsFor(store);
    const real = await store.createUser("en");
    await store.addIdentity(real, "apple", "merger");
    const anon = (await store.upsertDeviceUser(device(), "en")).userId;

    const out = await signInWithProvider(deps, verifierFor("merge@example.com"), "apple", "merger", undefined, anon, "en", CONSENT);
    expect(out.outcome).toBe("merged");
    expect(out.userId).toBe(real);
    expect(await emailOf("merger")).toBe("merge@example.com");
  });

  it("joins the anonymous person to the real one in analytics, only when the accounts merged (ieat-app#3196)", async () => {
    const analytics = fakeAnalytics();
    const deps = { ...depsFor(store), analytics };
    const real = await store.createUser("en");
    await store.addIdentity(real, "apple", "joined");
    const anon = (await store.upsertDeviceUser(device(), "en")).userId;
    expect((await signInWithProvider(deps, verifierFor(), "apple", "joined", undefined, anon, "en", CONSENT)).outcome).toBe("merged");
    expect(analytics.merged).toEqual([{ into: real, from: anon }]);

    const other = await store.createUser("en");
    await store.addIdentity(other, "apple", "someone-else");
    expect((await signInWithProvider(deps, verifierFor(), "apple", "someone-else", undefined, real, "en", CONSENT)).outcome).toBe("switched");
    expect(analytics.merged).toEqual([{ into: real, from: anon }]);
  });

  it("stores it for a returning user, whose sign-in links nothing at all", async () => {
    // The whole reason this is not folded into `addIdentity`. Every account that signed in before
    // the scope was requested reaches this path and no other.
    const deps = depsFor(store);
    const real = await store.createUser("en");
    await store.addIdentity(real, "apple", "returning");

    const out = await signInWithProvider(deps, verifierFor("back@example.com"), "apple", "returning", undefined, null, "en", CONSENT);
    expect(out.outcome).toBe("switched");
    expect(await emailOf("returning")).toBe("back@example.com");
  });

  it("keeps the stored address when a later token carries none", async () => {
    // Apple sends an address on the FIRST authorization only. Every sign-in after that looks like
    // this, and treating it as "the user has no address" would erase the one we were given.
    const deps = depsFor(store);
    await signInWithProvider(deps, verifierFor("first@example.com"), "apple", "once", undefined, null, "en", CONSENT);
    await signInWithProvider(deps, verifierFor(), "apple", "once", undefined, null, "en", CONSENT);
    expect(await emailOf("once")).toBe("first@example.com");
  });

  it("does NOT fail the sign-in when the address write throws, on the path that has already merged", async () => {
    // The reason this write is guarded at all. By the time it runs the merge has COMMITTED: the
    // meals have moved and the anonymous device identity is gone. A throw here would surface as a
    // 500 and "sign-in didn't complete", the retry would take `switched` with the merge already
    // done, and for Apple the address is spent — it comes in the first authorization only.
    const store = memoryStore();
    const real = await store.createUser("en");
    await store.addIdentity(real, "apple", "guarded");
    const anon = (await store.upsertDeviceUser(device(), "en")).userId;

    const deps = depsFor(failsOnce(store, "setIdentityEmail"));
    const out = await signInWithProvider(deps, verifierFor("kept@example.com"), "apple", "guarded", undefined, anon, "en", CONSENT);

    expect(out.outcome).toBe("merged");
    expect(out.userId).toBe(real);
    expect(out.token).toBeTruthy();
    // The merge stands, which is the whole point: `mergeUsers` deleted the anonymous account, so
    // there is nothing left to retry into and the sign-in had to succeed.
    expect(await store.getProfile(anon)).toBeNull();
    // And the address is simply absent rather than the sign-in being lost with it.
    expect(await emailOf("guarded", store)).toBeNull();
  });

  it("writes nothing when the provider sent no address at all", async () => {
    const deps = depsFor(store);
    await signInWithProvider(deps, verifierFor(), "apple", "silent", undefined, null, "en", CONSENT);
    expect(await emailOf("silent")).toBeNull();
  });
});


/**
 * What a `telegram` row is NOT: a way into an account, and a reason to stop merging.
 *
 * Both rules below read the identities table and were written before a provider existed that
 * cannot sign anybody in. `signsIn` is the one predicate they now share.
 */
describe("a transport is not a sign-in", () => {
  const verifier: IdentityVerifier = {
    async verify(provider, idToken) { return { provider, subject: idToken }; },
  };

  it("leaves an account with a connected Telegram anonymous, so the first sign-in still MERGES", async () => {
    const { userId: anon } = await store.upsertDeviceUser(device(), "en");
    await store.moveIdentity(anon, "telegram", "7000000900");
    expect(await isAnonymous(depsFor(store), anon)).toBe(true);

    // The account the sign-in lands on already exists, which is the branch that merges.
    const real = await store.createUser("en");
    await store.addIdentity(real, "apple", "merge-me");
    const out = await signInWithProvider(depsFor(store), verifier, "apple", "merge-me", undefined, anon, "en", CONSENT);

    expect(out.outcome).toBe("merged");
    expect(out.userId).toBe(real);
    // And the transport does not follow: a merge repoints no credential, `telegram` included.
    expect(await store.userIdForIdentity("telegram", "7000000900")).toBeNull();
  });

  it("erases the account when Apple's revocation takes its last sign-in identity", async () => {
    const web = await store.createUser("en");
    await store.addIdentity(web, "apple", "revoke-with-telegram");
    await store.moveIdentity(web, "telegram", "7000000901");

    expect(await revokeAppleIdentity(depsFor(store), "revoke-with-telegram", Date.now())).toBe("deleted");
    expect(await store.getProfile(web)).toBeNull();
    expect(await store.userIdForIdentity("telegram", "7000000901")).toBeNull();
  });

  it("keeps an account a device can still reach", async () => {
    const { userId } = await store.upsertDeviceUser(device(), "en");
    await store.addIdentity(userId, "apple", "revoke-keeps");
    await store.moveIdentity(userId, "telegram", "7000000902");

    expect(await revokeAppleIdentity(depsFor(store), "revoke-keeps", Date.now())).toBe("unlinked");
    expect(await store.getProfile(userId)).not.toBeNull();
    expect(await store.userIdForIdentity("telegram", "7000000902")).toBe(userId);
  });
});

describe("the language an account is born in", () => {
  const verifier: IdentityVerifier = {
    async verify(provider, idToken) { return { provider, subject: idToken }; },
  };

  it("is the one the caller resolved, not English", async () => {
    // `/start` reads `Accept-Language` for the front door and then hands the browser to Apple or
    // Google. This is the ONLY path that surface has to an account, so an `en` hardcoded here is
    // not a default that something later corrects — it is the whole of German web onboarding
    // rendering in English, with the picker that would fix it living behind the onboarding the
    // user cannot read.
    const deps = depsFor(store);
    const out = await signInWithProvider(deps, verifier, "apple", "neu", undefined, null, "de", CONSENT);
    expect(out.outcome).toBe("created");
    expect((await store.getProfile(out.userId))?.lang).toBe("de");
  });

  it("is never re-decided for an account that already exists", async () => {
    // A returning user's language is THEIRS — set in Settings, possibly months ago. A sign-in from
    // a borrowed laptop with a French browser must not rewrite it.
    const deps = depsFor(store);
    const mine = await store.createUser("ru");
    await store.addIdentity(mine, "apple", "back");
    await signInWithProvider(deps, verifier, "apple", "back", undefined, null, "fr", CONSENT);
    expect((await store.getProfile(mine))?.lang).toBe("ru");
  });
});

/**
 * The ticked boxes, on the account the sign-in lands on (S8). `recordConsent` is where the proof
 * goes, and the ticket's rule is that the SURVIVING account carries it — so every branch below
 * asserts on who got the stamp, not only that one exists.
 */
describe("the consent the sign-up collected", () => {
  const verifier: IdentityVerifier = {
    async verify(provider, idToken) { return { provider, subject: idToken }; },
  };

  it("stamps the account a fresh sign-in creates", async () => {
    const deps = depsFor(store);
    const out = await signInWithProvider(
      deps, verifier, "apple", "fresh-consent", undefined, null, "en",
      { terms: true, marketing: true },
    );
    const consent = await store.consentOf(out.userId);
    expect(consent?.termsAcceptedAt).not.toBeNull();
    expect(consent?.marketingConsentAt).not.toBeNull();
  });

  it("stamps the session account when the identity attaches to it", async () => {
    const deps = depsFor(store);
    const anon = (await store.upsertDeviceUser(device(), "en")).userId;
    const out = await signInWithProvider(
      deps, verifier, "google", "attach-consent", undefined, anon, "en", CONSENT,
    );
    expect(out.outcome).toBe("linked");
    const consent = await store.consentOf(anon);
    expect(consent?.termsAcceptedAt).not.toBeNull();
    expect(consent?.marketingConsentAt).toBeNull();
  });

  it("merges the session's answers field-by-field into a stale account that never onboarded", async () => {
    // The overseer's call on #85: the existing account id is kept — RevenueCat's app user id,
    // the entitlement, Health days, consent history, pairing all hang on it — but the session's
    // answers are the person's CURRENT intent, so each answered field wins, while a field only
    // the stale account answered is kept. Then the session account is discarded.
    const deps = depsFor(store);
    const real = await store.createUser("en");
    await store.addIdentity(real, "apple", "stale-wins-id");
    // The stale account's partial profile: its own sex answer, and a field the walk never asks.
    await store.patchProfile(real, { sex: "male", food_allergies: "nuts" });

    const anon = (await store.upsertDeviceUser(device(), "de")).userId;
    // The session account answered the whole walk just now.
    await store.patchProfile(anon, {
      goal: "gain", sex: "female", birth_year: 1991, height_cm: 168, weight_kg: 70,
      target_weight_kg: 75, activity: "some", pace: "steady", restrictions: [],
      onboarded_at: new Date().toISOString(),
    });

    const out = await signInWithProvider(
      deps, verifier, "apple", "stale-wins-id", undefined, anon, "en", CONSENT,
    );
    expect(out.outcome).toBe("merged");
    expect(out.userId).toBe(real);

    const merged = (await store.getProfile(real))!;
    // Session wins where it answered — the goal, AND the sex the stale account had chosen.
    expect(merged.goal).toBe("gain");
    expect(merged.sex).toBe("female");
    // Stale-only field survives; the walk's completion stamp came across with the answers.
    // But `lang` is NOT a mergeable field — an existing account's language is its own setting and
    // a sign-in never re-decides it, whichever direction the session leaned.
    expect(merged.food_allergies).toBe("nuts");
    expect(merged.lang).toBe("en");
    expect(merged.onboarded_at).not.toBeNull();
    // One account holds the identity, and the session's is gone.
    expect(await store.getProfile(anon)).toBeNull();
    expect(await store.userIdForIdentity("apple", "stale-wins-id")).toBe(real);
    expect((await store.listIdentities(real)).map((i) => i.provider)).toEqual(["apple"]);
  });

  it("copies only what the session answered, never a value its row was born with (calodex_app#4899)", async () => {
    const real = await store.createUser("en");
    await store.addIdentity(real, "apple", "defaults");
    await store.patchProfile(real, { restrictions: ["celiac"], streak_on_home: false });
    const anon = (await store.upsertDeviceUser(device(), "en")).userId;
    await store.patchProfile(anon, { goal: "gain" });

    await signInWithProvider(depsFor(store), verifier, "apple", "defaults", undefined, anon, "en", CONSENT);
    expect(await store.getProfile(real)).toMatchObject({ goal: "gain", restrictions: ["celiac"], streak_on_home: false });
  });

  it("follows the surviving account's weigh-in when both sides weighed in on one day (calodex_app#5246)", async () => {
    const real = await store.createUser("en");
    await store.addIdentity(real, "apple", "same-day-weight");
    await store.patchProfile(real, { weight_kg: 80 });
    await store.putWeight(real, "2026-06-01", 80);
    const anon = (await store.upsertDeviceUser(device(), "en")).userId;
    await store.patchProfile(anon, { weight_kg: 76 });
    await store.putWeight(anon, "2026-06-01", 76);

    const out = await signInWithProvider(depsFor(store), verifier, "apple", "same-day-weight", undefined, anon, "en", CONSENT);

    expect(out.outcome).toBe("merged");
    expect((await store.getProfile(real))!.weight_kg).toBe(80);
    expect(await store.weightsSince(real, "2026-01-01")).toEqual([{ date: "2026-06-01", kg: 80 }]);
  });

  it("follows the surviving account's weigh-in when it is newer than the session's (calodex_app#5246)", async () => {
    const real = await store.createUser("en");
    await store.addIdentity(real, "apple", "account-newer-weight");
    await store.patchProfile(real, { weight_kg: 80 });
    await store.putWeight(real, "2026-07-01", 80);
    const anon = (await store.upsertDeviceUser(device(), "en")).userId;
    await store.patchProfile(anon, { weight_kg: 76 });
    await store.putWeight(anon, "2026-06-01", 76);

    const out = await signInWithProvider(depsFor(store), verifier, "apple", "account-newer-weight", undefined, anon, "en", CONSENT);

    expect(out.outcome).toBe("merged");
    expect((await store.getProfile(real))!.weight_kg).toBe(80);
  });

  it("follows the surviving account's newer Apple Health weight (calodex_app#5246)", async () => {
    const real = await store.createUser("en");
    await store.addIdentity(real, "apple", "account-health-weight");
    await store.patchProfile(real, { weight_kg: 80 });
    await store.putHealthDays(real, [{ ...emptyHealthDay("2026-07-01"), weight_kg: 80 }]);
    const anon = (await store.upsertDeviceUser(device(), "en")).userId;
    await store.patchProfile(anon, { weight_kg: 76 });
    await store.putWeight(anon, "2026-06-01", 76);

    const out = await signInWithProvider(depsFor(store), verifier, "apple", "account-health-weight", undefined, anon, "en", CONSENT);

    expect(out.outcome).toBe("merged");
    expect((await store.getProfile(real))!.weight_kg).toBe(80);
  });

  it("follows the session's weigh-in when it is newer than the account's (calodex_app#5246)", async () => {
    const real = await store.createUser("en");
    await store.addIdentity(real, "apple", "session-newer-weight");
    await store.patchProfile(real, { weight_kg: 80 });
    await store.putWeight(real, "2026-06-01", 80);
    const anon = (await store.upsertDeviceUser(device(), "en")).userId;
    await store.patchProfile(anon, { weight_kg: 76 });
    await store.putWeight(anon, "2026-07-01", 76);

    const out = await signInWithProvider(depsFor(store), verifier, "apple", "session-newer-weight", undefined, anon, "en", CONSENT);

    expect(out.outcome).toBe("merged");
    expect((await store.getProfile(real))!.weight_kg).toBe(76);
  });

  it("moves the plan's weight with the newest weigh-in, and not with an older one (calodex_app#4899)", async () => {
    const real = await store.createUser("en");
    await store.addIdentity(real, "apple", "weights");
    await store.patchProfile(real, { weight_kg: 80, onboarded_at: "2026-01-01T00:00:00.000Z" });
    await store.putWeight(real, "2026-06-01", 80);
    const session = async (date: string, kg: number) => {
      const anon = (await store.upsertDeviceUser(device(), "en")).userId;
      await store.patchProfile(anon, { weight_kg: kg });
      await store.putWeight(anon, date, kg);
      await signInWithProvider(depsFor(store), verifier, "apple", "weights", undefined, anon, "en", CONSENT);
      return (await store.getProfile(real))!.weight_kg;
    };
    expect(await session("2026-05-01", 90)).toBe(80);
    expect(await session("2026-07-01", 76)).toBe(76);
  });

  it("lets an ONBOARDED existing account keep its own answers wholesale (§F 8)", async () => {
    const deps = depsFor(store);
    const real = await store.createUser("en");
    await store.addIdentity(real, "apple", "onboarded-wins");
    await store.patchProfile(real, {
      sex: "male", onboarded_at: new Date().toISOString(),
    });
    const anon = (await store.upsertDeviceUser(device(), "en")).userId;
    await store.patchProfile(anon, {
      sex: "female", goal: "gain", onboarded_at: new Date().toISOString(),
    });

    const out = await signInWithProvider(
      deps, verifier, "apple", "onboarded-wins", undefined, anon, "en", CONSENT,
    );
    expect(out.outcome).toBe("merged");
    expect(out.userId).toBe(real);
    // The stale profile is untouched: the session's "gain"/"female" went with the dropped account.
    const kept = (await store.getProfile(real))!;
    expect(kept.sex).toBe("male");
    expect(kept.goal).toBeNull();
    expect(await store.getProfile(anon)).toBeNull();
  });

  it("stamps the SURVIVING account when an existing identity wins", async () => {
    // The answers the session collected are dropped with the anonymous account — the consent is
    // what the person just agreed to, and it belongs on the account they are now IN.
    const deps = depsFor(store);
    const real = await store.createUser("en");
    await store.addIdentity(real, "apple", "winner-consent");
    const anon = (await store.upsertDeviceUser(device(), "en")).userId;

    const out = await signInWithProvider(
      deps, verifier, "apple", "winner-consent", undefined, anon, "en",
      { terms: true, marketing: true },
    );
    expect(out.outcome).toBe("merged");
    expect(await store.consentOf(real)).toEqual({
      termsAcceptedAt: expect.any(String),
      marketingConsentAt: expect.any(String),
    });
  });

  it("stamps a returning user's account too — the tick was made now", async () => {
    const deps = depsFor(store);
    const real = await store.createUser("en");
    await store.addIdentity(real, "google", "returning-consent");
    const out = await signInWithProvider(
      deps, verifier, "google", "returning-consent", undefined, null, "en", CONSENT,
    );
    expect(out.outcome).toBe("switched");
    expect((await store.consentOf(real))?.termsAcceptedAt).not.toBeNull();
  });
});
