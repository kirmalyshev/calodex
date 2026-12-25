// A meal-update job owns the chat composer's lock: it redraws the screen when it starts and when the
// server fails, refuses or removes it (calodex_app#4344).
import { afterAll, expect, it } from "bun:test";
import type { MealRecord } from "@eait/shared";

// Browser modules, loaded by a computed path: this tsconfig has no DOM, and a literal import would pull them into it.
const load = (name: string) => import(`../${name}.ts`);
const [{ forget, signIn }, { enqueueUpdate }, { setRedraw }] = await Promise.all(["api", "queue", "shell"].map(load));

const realFetch = globalThis.fetch;
afterAll(() => { globalThis.fetch = realFetch; setRedraw(null); forget(); });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Redraws of one update job that the server ends with `outcome`. */
async function redraws(outcome: Response): Promise<number> {
  let count = 0;
  setRedraw(async () => { count++; });
  globalThis.fetch = (async (url: unknown, init?: RequestInit) =>
    url === "/start/session/token" ? json({ token: "t" }) : String(url).endsWith("/profile") ? json({ profile: { user_id: "account" } }) : init?.method === "POST" ? json({}) : outcome) as unknown as typeof fetch;
  await signIn();
  enqueueUpdate({ id: "m1", items: [], kcal: 100, photos: 0 } as unknown as MealRecord, { kind: "note", note: "x" } as never);
  await Bun.sleep(20);
  return count;
}

// One redraw when the job starts (the lock), one when it ends (the unlock).
it("a failed update job redraws the screen", async () => {
  expect(await redraws(json({ kind: "done", result: { kind: "analysis-failed" } }))).toBe(2);
});

it("a refused update job redraws the screen", async () => {
  expect(await redraws(json({ error: "not-found" }, 404))).toBe(2);
});

it("a removed update job redraws the screen", async () => {
  expect(await redraws(json({ kind: "removed" }))).toBe(2);
});
