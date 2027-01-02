import { describe, expect, it } from "bun:test";
import { createChatCore, type ChatClient, type ChatCore } from "./chat-core.ts";
import type { ChatEntry, PendingMealsResponse } from "./contract.ts";
import type { ConfirmMealResult, HandleTextResult } from "./results.ts";

// Ten meals sent one after another: the server holds an offer before its answer reaches the phone,
// so a page load can show a newer offer than the answer that lands next (#1526).

const TODAY = "2026-09-10";
type Offer = PendingMealsResponse["proposals"][number];
const IDS = Array.from({ length: 10 }, (_, i) => `p${i + 1}`);
const offer = (pendingId: string): Offer => ({
  kind: "proposed", pendingId, date: TODAY, verdictInline: "", verdictLabels: [],
  expiresAt: new Date(Date.UTC(2999, 0, 1, 0, 0, Number(pendingId.slice(1)))).toISOString(),
  analysis: { isFood: true, kcal: 1, protein_g: 0, carbs_g: 0, fat_g: 0, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0, items: [], verdicts: {}, score: null },
}) as unknown as Offer;

/** `slow`: the server still lists an offer whose cancel is on its way. */
function server({ slow = false } = {}) {
  const held = new Map<string, Offer>();
  const lines: ChatEntry[] = [];
  const cancelled: string[] = [];
  const client: ChatClient = {
    chatHistory: () => Promise.resolve({ entries: [...lines], before: null }),
    pendings: () => Promise.resolve({ proposals: [...held.values()] }),
    cancelPending: (id) => { cancelled.push(id); if (!slow) held.delete(id); return Promise.resolve({ kind: "cancelled" }); },
    sendMessage: () => Promise.reject(new Error("not here")),
    confirmPending: (id) => { held.delete(id); return Promise.resolve({ kind: "logged", mealId: id, analysis: offer(id).analysis, date: TODAY, totals: {}, hint: null } as unknown as ConfirmMealResult); },
    deleteLine: () => Promise.reject(new Error("not here")),
  };
  /** The server has read the words and holds the offer; the answer is still on its way. */
  const read = (id: string) => {
    held.set(id, offer(id));
    lines.push({ id: `s-${id}`, seq: lines.length + 1, ts: `${TODAY}T12:00:00.000Z`, role: "user", kind: "text", text: id, clientId: `c-${id}`, pendingId: id });
  };
  return { client, read, cancelled, held };
}

function core(client: ChatClient): ChatCore {
  let n = 0;
  return createChatCore({
    client: () => client, profile: () => null, refreshProfile: async () => null, today: () => TODAY,
    failureOf: () => ({ kind: "offline", refusal: false }), cache: { putChat: () => {}, putMeals: () => {} }, seed: null, uid: () => `u${++n}`,
  });
}

const answer = (c: ChatCore, id: string) => c.landed(offer(id) as unknown as HandleTextResult, { id: `c-${id}`, text: id });
const buttons = (c: ChatCore) => c.state.entries.flatMap((e) => e.role === "assistant" && e.result.kind === "proposed" ? [e.result.pendingId] : []);

describe("ten offers with late answers (#1526)", () => {
  for (const [name, order] of [
    ["in order", IDS],
    ["out of order", ["p2", "p1", "p4", "p3", "p6", "p5", "p8", "p7", "p10", "p9"]],
  ] as const) {
    for (const ahead of [0, 1, 3]) {
      it(`${name}, the server ${ahead} ahead of the answers: the newest is never cancelled and keeps the one card`, async () => {
        const s = server();
        const c = core(s.client);
        let reads = 0;
        for (const [i, id] of order.entries()) {
          while (reads < Math.min(IDS.length, i + 1 + ahead)) s.read(IDS[reads++]!);
          if (!s.held.has(id) && !s.cancelled.includes(id)) while (!s.held.has(id)) s.read(IDS[reads++]!);
          await answer(c, id);
        }
        expect(s.cancelled).not.toContain("p10");
        expect(buttons(c)).toEqual(["p10"]);
        // Nothing with buttons was cancelled, and nothing else is left standing on the server.
        expect([...s.held.keys()]).toEqual(["p10"]);
      });
    }
  }

  it("an older answer landing after the newer offer was logged brings no buttons back", async () => {
    const s = server();
    const c = core(s.client);
    s.read("p1");
    s.read("p2");
    c.refresh();
    await new Promise((done) => setTimeout(done, 0));
    const card = c.state.entries.find((e) => e.role === "assistant" && e.result.kind === "proposed")!;
    await c.confirm(card.id, "p2");
    await answer(c, "p1");
    expect(buttons(c)).toEqual([]);
  });

  it("a typed send whose answer lands after a newer offer is on screen cancels itself, not the newer", async () => {
    const s = server();
    let land!: (r: HandleTextResult) => void;
    const c = core({ ...s.client, sendMessage: () => new Promise((done) => { land = done; }) });
    const out = c.send("p1")!;
    s.read("p1");
    s.read("p2");
    c.refresh();
    await new Promise((done) => setTimeout(done, 0));
    land(offer("p1") as unknown as HandleTextResult);
    await out;
    expect(s.cancelled).toEqual(["p1"]);
    expect(buttons(c)).toEqual(["p2"]);
  });

  const tick = () => new Promise((done) => setTimeout(done, 0));

  // Wherever its card stood (under its own line, or restored at the end), also after page loads.
  for (const slow of [false, true]) {
    it(`a cancelled offer shows no buttons after answers and page loads${slow ? ", the cancel still on its way" : ""}`, async () => {
      const s = server({ slow });
      const c = core(s.client);
      for (const id of ["p1", "p2", "p3"]) s.read(id);
      c.refresh();
      await tick();
      for (const id of ["p1", "p2", "p3"]) await answer(c, id);
      c.refresh();
      await tick();
      expect(s.cancelled.sort()).toEqual(["p1", "p2"]);
      expect(buttons(c)).toEqual(["p3"]);
    });
  }

  it("two offers with one stamp leave one card, and it is not the cancelled one", async () => {
    const s = server();
    const same = (id: string) => ({ ...offer(id), expiresAt: offer("p1").expiresAt }) as unknown as HandleTextResult;
    const c = core(s.client);
    await c.landed(same("p1"), { id: "c-p1", text: "p1" });
    await c.landed(same("p2"), { id: "c-p2", text: "p2" });
    expect(buttons(c)).toEqual(["p2"]);
    expect(s.cancelled).toEqual(["p1"]);
  });
});
