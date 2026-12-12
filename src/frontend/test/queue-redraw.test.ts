// A meal-update job owns the chat composer's lock, so every way it stops or starts reading redraws
// the screen (calodex_app#4344).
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
    init?.method === "POST" ? json({}) : outcome) as typeof fetch;
  const stub = globalThis.fetch;
  globalThis.fetch = (async () => json({ token: "t" })) as unknown as typeof fetch;
  await signIn();
  globalThis.fetch = stub;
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
