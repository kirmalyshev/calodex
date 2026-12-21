// The web photo queue against a scripted server: what each answer does to the row (calodex_app#4899).
import { afterAll, beforeAll, beforeEach, expect, it } from "bun:test";

// Browser modules, loaded by a computed path: this tsconfig has no DOM, and a literal import would pull them into it.
const load = (name: string) => import(`../${name}.ts`);
const [{ forget, signIn }, queue, { setRedraw }] = await Promise.all(["api", "queue", "shell"].map(load));

const real = { fetch: globalThis.fetch, FileReader: (globalThis as Record<string, unknown>).FileReader };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Every request the queue made, and the script that answers it. */
let posts: string[] = [];
let answer: (method: string, url: string, id: string | null) => Response | Promise<Response> = () => json({});

beforeAll(async () => {
  (globalThis as Record<string, unknown>).FileReader = class {
    result = ""; onload: (() => void) | null = null;
    readAsDataURL() { this.result = "data:,"; queueMicrotask(() => this.onload?.()); }
  };
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (url === "/start/session/token") return json({ token: "t" });
    const method = init?.method ?? "GET";
    const id = init?.body instanceof FormData ? String(init.body.get("clientId")) : null;
    if (method === "POST" && id !== null) posts.push(id);
    return await answer(method, String(url), id);
  }) as unknown as typeof fetch;
  setRedraw(async () => {});
  await signIn();
});
beforeEach(() => { posts = []; for (const j of queue.jobsNow()) queue.dropJob(j); });
afterAll(() => { globalThis.fetch = real.fetch; (globalThis as Record<string, unknown>).FileReader = real.FileReader; setRedraw(null); forget(); });

const photo = () => new File(["x"], "a.jpg", { type: "image/jpeg" });
const settled = (result: unknown) => json({ kind: "settled", jobId: "j", result });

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
  answer = (method) => method === "POST" ? json({}, 202) : ++asked === 1 ? new Response("", { status: 502 }) : settled({ kind: "outcome-unknown", mealId: "m1" });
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
