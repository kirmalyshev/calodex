// The web photo queue against a scripted server: what each answer does to the row (calodex_app#4899).
import { afterAll, beforeAll, beforeEach, expect, it } from "bun:test";

// Browser modules, loaded by a computed path: this tsconfig has no DOM, and a literal import would pull them into it.
const load = (name: string) => import(`../${name}.ts`);
const [{ api, forget, signIn }, queue, { forgetProfile, refreshProfile, setRedraw }, { keeper }] = await Promise.all(["api", "queue", "shell", "queue-keep"].map(load));

const real = { fetch: globalThis.fetch, FileReader: (globalThis as Record<string, unknown>).FileReader };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Every request the queue made, and the script that answers it. */
let posts: string[] = [];
let postTokens: (string | null)[] = [];
let mints: string[] = [];
let bearerNumber = 0;
let profileAnswer: (token: string | null) => Response = () => json({ profile: { user_id: "account" }, entitlement: { active: false } });
let answer: (method: string, url: string, id: string | null, token: string | null) => Response | Promise<Response> = () => json({});

/** What the browser holds at rest: the rows a reload brings back. */
const rest = new Map<string, Record<string, unknown>>();
Object.assign(keeper, {
  put: async (row: Record<string, unknown>) => { rest.set(String(row.key), row); },
  remove: async (key: string) => { rest.delete(key); },
  all: async () => [...rest.values()],
  clear: async () => { rest.clear(); },
});

beforeAll(async () => {
  (globalThis as Record<string, unknown>).FileReader = class {
    result = ""; onload: (() => void) | null = null;
    readAsDataURL() { this.result = "data:,"; queueMicrotask(() => this.onload?.()); }
  };
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (url === "/start/session/token") return json({ token: mints.shift() ?? "t" });
    const method = init?.method ?? "GET";
    const auth = new Headers(init?.headers).get("authorization");
    const token = auth?.startsWith("Bearer ") ? auth.slice("Bearer ".length) : null;
    const id = init?.body instanceof FormData ? String(init.body.get("clientId"))
      : typeof init?.body === "string" ? String((JSON.parse(init.body) as { clientId?: string }).clientId ?? "") || null
      : null;
    if (method === "POST" && id !== null) { posts.push(id); postTokens.push(token); }
    if (String(url).endsWith("/profile")) return profileAnswer(token);
    return await answer(method, String(url), id, token);
  }) as unknown as typeof fetch;
  setRedraw(async () => {});
  await signIn();
});
beforeEach(async () => {
  posts = []; postTokens = []; bearerNumber += 1; mints = [`t${bearerNumber}`];
  profileAnswer = () => json({ profile: { user_id: "account" }, entitlement: { active: false } });
  rest.clear(); forgetProfile(); forget(); await signIn();
  for (const j of queue.jobsNow()) queue.dropJob(j);
});
afterAll(() => { globalThis.fetch = real.fetch; (globalThis as Record<string, unknown>).FileReader = real.FileReader; setRedraw(null); forget(); });

const photo = () => new File(["x"], "a.jpg", { type: "image/jpeg" });
const PROFILE = { profile: { user_id: "account" }, entitlement: { active: false } };
const settled = (result: unknown) => json({ kind: "settled", jobId: "j", result });
const profileFor = (userId: string) => ({ ...PROFILE, profile: { user_id: userId }, limits: { maxPhotosPerMeal: 4, maxUploadBytes: 1_000_000, freeAnalysesLeft: 0 } });

/** A server that knows which account each bearer belongs to. */
const twoAccountAnswers = () => {
  const owners = new Map([["token-a", "account-a"], ["token-b", "account-b"]]);
  let firstLive = true;
  const ownerOf = (token: string | null): string | undefined =>
    token === "token-a" && !firstLive ? undefined : owners.get(token ?? "");
  return {
    answer: (method: string, url: string, _id: string | null, token: string | null) => {
      const owner = ownerOf(token);
      if (method === "POST") {
        if (owner === undefined) return json({ error: "unauthenticated" }, 401);
        if (token === "token-a") { firstLive = false; return new Response("", { status: 502 }); }
        return json({}, 202);
      }
      return settled({ kind: "outcome-unknown" });
    },
    signInFirst: async () => {
      profileAnswer = (token) => {
        const owner = ownerOf(token);
        return owner === undefined ? json({ error: "unauthenticated" }, 401) : json(profileFor(owner));
      };
      mints = ["token-a"]; forget(); await signIn();
    },
    mintSecond: () => { mints = ["token-b"]; },
  };
};

it("F1: a photo whose outcome is unknown stays, whatever other meal the day holds near it", async () => {
  answer = (method, url) => method === "POST" ? json({}, 202)
    : url.includes("/diary/day") ? json({ meals: [{ id: "main-course", ts: new Date().toISOString() }] })
    : settled({ kind: "outcome-unknown" });
  await queue.enqueue([photo()]);
  await Bun.sleep(20);
  expect(queue.jobsNow().map((j: { state: string }) => j.state)).toEqual(["failed"]);
});

it("F1: an unknown outcome that names its meal landed", async () => {
  answer = (method) => method === "POST" ? json({}, 202) : settled({ kind: "outcome-unknown", mealId: "m1" });
  await queue.enqueue([photo()]);
  await Bun.sleep(20);
  expect(queue.jobsNow()).toEqual([]);
});

it("F2: one failed status read does not fail a photo the server is still reading", async () => {
  let asked = 0;
  answer = (method, url) => method === "POST" ? json({}, 202) : url.endsWith("/profile") ? json(PROFILE) : ++asked === 1 ? new Response("", { status: 502 }) : settled({ kind: "outcome-unknown", mealId: "m1" });
  await queue.enqueue([photo()]);
  await Bun.sleep(20);
  expect(queue.jobsNow().map((j: { state: string }) => j.state)).toEqual(["reading"]);
  await Bun.sleep(3100);
  expect(queue.jobsNow()).toEqual([]);
});

it("F2: an upload an edge failed waits, and goes again under its own id", async () => {
  answer = () => new Response("", { status: 502 });
  await queue.enqueue([photo()]);
  await Bun.sleep(20);
  expect(queue.jobsNow().map((j: { state: string }) => j.state)).toEqual(["waiting"]);
});

it("F2: Try again keeps the id of a turn the server never answered, and mints one for an answered turn", async () => {
  answer = (method) => method === "POST" ? json({}, 202) : json({ error: "not-found" }, 404);
  await queue.enqueue([photo()]);
  await Bun.sleep(20);
  queue.retry(queue.jobsNow()[0]);
  await Bun.sleep(20);
  expect(posts[1]).toBe(posts[0]!);
  answer = (method) => method === "POST" ? json({}, 202) : settled({ kind: "analysis-failed" });
  queue.retry(queue.jobsNow()[0]);
  await Bun.sleep(20);
  expect(posts[2]).toBe(posts[0]!);
  queue.retry(queue.jobsNow()[0]);
  await Bun.sleep(20);
  expect(posts[3]).not.toBe(posts[0]!);
});

it("F3: a waiting photo is at rest, goes again without an `online` event, and is let go when it lands", async () => {
  answer = () => new Response("", { status: 502 });
  await queue.enqueue([photo()]);
  await Bun.sleep(20);
  expect([...rest.values()].map((r) => [r.id, r.state])).toEqual([[posts[0], "reading"]]);
  answer = (method, url) => url.endsWith("/profile") ? json(PROFILE) : method === "POST" ? json({}, 202) : settled({ kind: "outcome-unknown", mealId: "m1" });
  await queue.flushQueue();
  await Bun.sleep(20);
  expect(posts[1]).toBe(posts[0]!);
  expect([queue.jobsNow().length, rest.size]).toEqual([0, 0]);
});

it("F3: signing out takes the rows and the photos at rest", async () => {
  answer = () => new Response("", { status: 502 });
  await queue.enqueue([photo()]);
  await Bun.sleep(20);
  await queue.clearQueue();
  expect([queue.jobsNow().length, rest.size]).toEqual([0, 0]);
});

it("F16: a photo waiting for one account never goes out under another", async () => {
  answer = () => new Response("", { status: 502 });
  await queue.enqueue([photo()]);
  await Bun.sleep(20);
  queue.jobsNow()[0].userId = "somebody-else";
  answer = (method, url) => url.endsWith("/profile") ? json(PROFILE) : json({}, 202);
  await queue.flushQueue();
  await Bun.sleep(20);
  expect(posts).toHaveLength(1);
  expect([queue.jobsNow().length, rest.size]).toEqual([0, 0]);
});

it("F16: a photo picked before the profile loaded is kept under its account, so a reload brings it back", async () => {
  profileAnswer = () => json({ ...PROFILE, profile: { user_id: "me" } });
  answer = () => new Response("", { status: 502 });
  await queue.enqueue([photo()]);
  await Bun.sleep(20);
  expect([...rest.values()].map((r) => r.userId)).toEqual(["me"]);
});

it("a queued photo is posted only under the account it belongs to", async () => {
  const accounts = twoAccountAnswers();
  answer = accounts.answer;
  await accounts.signInFirst();
  await refreshProfile();
  await queue.enqueue([photo()]);
  await Bun.sleep(20);
  const job = queue.jobsNow()[0];
  expect([job.state, postTokens]).toEqual(["waiting", ["token-a"]]);

  accounts.mintSecond();
  queue.retry(job);
  await Bun.sleep(20);

  expect(postTokens.length).toBeGreaterThan(0);
  expect(postTokens.every((token) => token === "token-a")).toBe(true);
  expect([queue.jobsNow().length, rest.size]).toEqual([0, 0]);
});

it("a replaced bearer is proven before a queued photo goes again", async () => {
  const accounts = twoAccountAnswers();
  answer = accounts.answer;
  await accounts.signInFirst();
  await refreshProfile();
  await queue.enqueue([photo()]);
  await Bun.sleep(20);
  const job = queue.jobsNow()[0];
  expect([job.state, postTokens]).toEqual(["waiting", ["token-a"]]);

  accounts.mintSecond();
  await api("/messages", { method: "POST", body: "{}" });
  queue.retry(job);
  await Bun.sleep(20);

  expect(postTokens).toEqual(["token-a"]);
  expect([queue.jobsNow().length, rest.size]).toEqual([0, 0]);
});

it("a photo whose account was never proven is not posted after the bearer changes", async () => {
  profileAnswer = (token) => token === "token-b" ? json(profileFor("account-b")) : json({ error: "unauthenticated" }, 401);
  answer = (method) => method === "POST" ? json({}, 202) : settled({ kind: "outcome-unknown" });
  mints = ["token-a"]; forget(); await signIn();
  await queue.enqueue([photo()]);
  await Bun.sleep(20);
  expect([queue.jobsNow()[0].state, posts]).toEqual(["waiting", []]);

  mints = ["token-b"];
  await queue.flushQueue();
  await Bun.sleep(20);

  expect(posts).toEqual([]);
  expect([queue.jobsNow().length, rest.size]).toEqual([0, 0]);
});

it("a photo whose account proof was interrupted goes again under the same bearer", async () => {
  let proofs = 0;
  profileAnswer = () => {
    proofs += 1;
    if (proofs === 1) throw new Error("network down");
    return json(profileFor("account-a"));
  };
  answer = (method) => method === "POST" ? json({}, 202) : settled({ kind: "outcome-unknown", mealId: "m1" });
  mints = ["token-a"]; forget(); await signIn();
  await queue.enqueue([photo()]);
  await Bun.sleep(20);
  expect([queue.jobsNow()[0].state, posts]).toEqual(["waiting", []]);

  await queue.flushQueue();
  await Bun.sleep(20);

  expect(postTokens).toEqual(["token-a"]);
  expect(queue.jobsNow()).toEqual([]);
});

it("a queued meal update is posted only under the account it belongs to", async () => {
  const accounts = twoAccountAnswers();
  answer = accounts.answer;
  await accounts.signInFirst();
  await refreshProfile();
  queue.enqueueUpdate({ id: "m1", items: [], kcal: 100 }, { kind: "reread" });
  await Bun.sleep(20);
  const job = queue.jobsNow()[0];
  expect([job.state, postTokens]).toEqual(["failed", ["token-a"]]);

  accounts.mintSecond();
  queue.retry(job);
  await Bun.sleep(20);

  expect(postTokens.length).toBeGreaterThan(0);
  expect(postTokens.every((token) => token === "token-a")).toBe(true);
  expect(queue.jobsNow()).toEqual([]);
});

it("F4: a photo the paywall refused goes once the account has paid, from the send and from the queue", async () => {
  for (const refuse of [
    (method: string) => method === "POST" ? json({ error: "subscription-required" }, 402) : json({}),
    (method: string) => method === "POST" ? json({}, 202) : settled({ kind: "subscription-required" }),
  ]) {
    posts = [];
    answer = refuse;
    await queue.enqueue([photo()]);
    await Bun.sleep(20);
    expect(queue.jobsNow().map((j: { state: string }) => j.state)).toEqual(["failed"]);
    let active = false;
    profileAnswer = () => json({ ...PROFILE, entitlement: { active } });
    answer = (method) => method === "POST" ? json({}, 202) : settled({ kind: "outcome-unknown", mealId: "m1" });
    await queue.flushQueue();
    await Bun.sleep(20);
    expect(posts).toHaveLength(1);
    active = true;
    await queue.flushQueue();
    await Bun.sleep(20);
    expect(posts).toHaveLength(2);
    expect(queue.jobsNow()).toEqual([]);
  }
});

it("F14: more photos than one meal takes are refused before anything uploads, and said", async () => {
  const said: string[] = [];
  const g = globalThis as Record<string, unknown>;
  g.document = { createElement: () => ({ setAttribute() {}, remove() {}, set textContent(t: string) { said.push(t); } }), body: { append() {} } };
  try { await queue.enqueue(Array.from({ length: 5 }, photo)); } finally { delete g.document; }
  expect([posts, queue.jobsNow()]).toEqual([[], []]);
  expect(said.join(" ")).toContain("4");
});

it("F2: an update a 5xx met has failed, not waits, and Try again sends the same id", async () => {
  answer = () => new Response("", { status: 502 });
  queue.enqueueUpdate({ id: "m1", items: [], kcal: 100 }, { kind: "reread" });
  await Bun.sleep(20);
  const job = queue.jobsNow().find((j: { update: unknown }) => j.update !== null);
  expect(job.state).toBe("failed");
  const first = job.id;
  queue.retry(job);
  await Bun.sleep(20);
  expect(job.id).toBe(first);
  answer = () => json({ error: "cap-exceeded" }, 429);
  queue.retry(job);
  await Bun.sleep(20);
  queue.retry(job);
  expect(job.id).not.toBe(first);
  queue.dropJob(job);
});
