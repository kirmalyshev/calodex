import { describe, expect, it } from "bun:test";
import { createChatCore, createInflightCount, type ChatClient, type ChatCore, type Failure, type QueuedTurn } from "./chat-core.ts";
import type { ChatEntry, ChatHistoryResponse, DeleteLineResponse, HeldMessageResponse, PendingMealsResponse, ProfileResponse } from "./contract.ts";
import type { ConfirmMealResult, HandleTextResult, MealProposed, TargetGone } from "./results.ts";
import { chatRows, hasLiveSuggestions, visibleEntries } from "./thread.ts";
import type { ThreadEntry } from "./thread.ts";

// The Chat screen's async half (#381), driven with a fake client and no renderer: the four ways a
// turn fails, the race the synchronous read in `send`'s catch exists for, and the page that lands
// while a bubble is on its way out. None of it was reachable by `bun test` while it lived in the
// screen; `04-chat` was the only witness.

const TODAY = "2026-09-10";
let seq = 0;
const base = () => ({ id: `s${++seq}`, seq, ts: `${TODAY}T12:00:00.000Z` });
const userLine = (text: string, o: { clientId?: string; pendingId?: string } = {}): ChatEntry =>
  ({ ...base(), role: "user", kind: "text", text, clientId: o.clientId ?? null, pendingId: o.pendingId ?? null });
const said = (text: string): ChatEntry => ({ ...base(), role: "assistant", kind: "text", text, speaker: null });
const page = (entries: ChatEntry[] = []): ChatHistoryResponse => ({ entries, before: null });

const deferred = <T>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};
/** Every microtask the core has queued, run out. */
const settle = () => new Promise((r) => setTimeout(r, 0));

/** What a thrown value WAS, in the terms the app's `ApiError` reports it. */
const refused = (kind: string, scope?: string): Failure => ({ kind, ...(scope ? { scope } : {}), refusal: true });
const offline: Failure = { kind: "offline", refusal: false };


function harness(o: {
  send?: () => Promise<HandleTextResult | HeldMessageResponse>;
  confirm?: () => Promise<ConfirmMealResult>;
  pages?: (ChatHistoryResponse | Promise<ChatHistoryResponse>)[];
  profile?: ProfileResponse | null;
  del?: (id: string) => Promise<DeleteLineResponse | TargetGone>;
  pendings?: () => Promise<PendingMealsResponse>;
  enqueue?: (turn: QueuedTurn) => Promise<void>;
  waiting?: () => boolean;
  inflight?: (active: boolean) => void;
  profileFn?: () => ProfileResponse | null;
  restore?: (words: string) => void;
} = {}) {
  const fake = { pages: o.pages ?? [], refreshes: 0, cancelled: [] as string[] };
  const client: ChatClient = {
    chatHistory: () => Promise.resolve(fake.pages.shift() ?? page()),
    sendMessage: o.send ?? (() => Promise.resolve({ kind: "answered", text: "ok" })),
    confirmPending: o.confirm ?? (() => Promise.reject(new Error("not in these tests"))),
    cancelPending: (id) => { fake.cancelled.push(id); return Promise.resolve({ kind: "cancelled" }); },
    pendings: o.pendings ?? (() => Promise.resolve({ proposals: [] })),
    deleteLine: o.del ?? (() => Promise.reject(new Error("not in these tests"))),
  };
  const profile = o.profile ?? null;
  let n = 0;
  const core = createChatCore({
    client: () => client,
    profile: o.profileFn ?? (() => profile),
    refreshProfile: async () => { fake.refreshes++; return profile; },
    today: () => TODAY,
    // The fake rejects with the classification itself; the app's adapter derives it from `ApiError`.
    failureOf: (e) => e as Failure,
    cache: { putChat: () => {}, putMeals: () => {} },
    seed: null,
    uid: () => `c${++n}`,
    ...(o.restore ? { restore: o.restore } : {}),
    ...(o.enqueue ? { enqueue: o.enqueue } : {}),
    ...(o.waiting ? { waiting: o.waiting } : {}),
    ...(o.inflight ? { onInflight: o.inflight } : {}),
  });
  return { core, fake };
}

const user = (core: ChatCore, id: string) =>
  core.state.entries.find((e): e is ThreadEntry & { role: "user" } => e.id === id && e.role === "user");
const errors = (core: ChatCore) => core.state.entries.filter((e) => e.role === "error");

describe("offers that held messages made", () => {
  const offer = (pendingId: string, held?: true) => ({
    kind: "proposed", pendingId, date: TODAY, expiresAt: "2999-01-01T00:00:00.000Z", verdictInline: "", verdictLabels: [],
    analysis: { isFood: true, kcal: 1, protein_g: 0, carbs_g: 0, fat_g: 0, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0, items: [], verdicts: {}, score: null },
    ...(held ? { held } : {}),
  }) as unknown as PendingMealsResponse["proposals"][number];
  const open = (core: ChatCore) => core.state.entries.flatMap((e) => e.role === "assistant" && e.result.kind === "proposed" ? [e.result.pendingId] : []);

  it("are all restored, and none is cancelled for another", async () => {
    const { core, fake } = harness({ pendings: () => Promise.resolve({ proposals: [offer("h1", true), offer("h2", true)] }) });
    core.refresh(); await settle(); await settle();
    expect(open(core)).toEqual(["h1", "h2"]);
    expect(fake.cancelled).toEqual([]);
  });

  it("keeps the words of a send that landed as held when the page cannot be read", async () => {
    const { core } = harness({ pages: [Promise.reject(new Error("connection down"))] });
    await core.landed({ kind: "held" } as unknown as HeldMessageResponse, { id: "line-1", text: "two eggs" });
    expect(core.state.entries.flatMap((e) => e.role === "user" ? [e.text] : [])).toEqual(["two eggs"]);
  });

  it("keep the mark when words correct them, and survive the estimate after", async () => {
    const answers = [offer("h1"), offer("p2")];
    const { core, fake } = harness({
      pendings: () => Promise.resolve({ proposals: [offer("h1", true)] }),
      send: () => Promise.resolve(answers.shift() as unknown as HandleTextResult),
    });
    core.refresh(); await settle(); await settle();
    await core.send("half that");
    await core.send("a banana");
    expect(open(core)).toEqual(["h1", "p2"]);
    expect(fake.cancelled).toEqual([]);
  });

  it("survive a new estimate said in the thread", async () => {
    const { core, fake } = harness({
      pendings: () => Promise.resolve({ proposals: [offer("h1", true)] }),
      send: () => Promise.resolve(offer("p2") as unknown as HandleTextResult),
    });
    core.refresh(); await settle(); await settle();
    await core.send("a banana");
    expect(open(core)).toEqual(["h1", "p2"]);
    expect(fake.cancelled).toEqual([]);
  });
});

describe("a message typed in flight (calodex_app#4630)", () => {
  it("is queued behind the running turn, not dropped", async () => {
    // The prod shape: a correction still in the model, the user types again, `inflight > 0` made
    // `send` return undefined and the words were gone. The outbox already owns "kept turns go
    // first"; an in-flight send is the same ordering need.
    const gate = deferred<HandleTextResult>();
    const enqueued: QueuedTurn[] = [];
    const { core } = harness({
      send: () => gate.promise,
      enqueue: async (t) => { enqueued.push(t); },
    });
    const first = core.send("half that");
    expect(first).not.toBeUndefined();
    const second = core.send("and no oil");
    expect(second).not.toBeUndefined();
    await settle();
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]!.text).toBe("and no oil");
    gate.resolve({ kind: "answered", text: "ok" });
    await first;
    await second;
  });

  it("reports a confirm overlapping a send as one opening and one close, not a close per round trip", async () => {
    const sending = deferred<HandleTextResult>();
    const confirming = deferred<ConfirmMealResult>();
    const inflight: boolean[] = [];
    const { core } = harness({
      send: () => sending.promise,
      confirm: () => confirming.promise,
      inflight: (active) => inflight.push(active),
    });
    const sent = core.send("half that");
    const confirmed = core.confirm("entry", "pending");
    await settle();
    expect(inflight).toEqual([true]);
    sending.resolve({ kind: "answered", text: "ok" });
    await sent;
    expect(inflight).toEqual([true]);
    confirming.reject(refused("internal"));
    await confirmed;
    expect(inflight).toEqual([true, false]);
  });

  it("a throwing inflight consumer cannot trap the count or skip a confirm's settling cleanup", async () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      const { core } = harness({
        inflight: () => { throw new Error("consumer failed"); },
      });
      await core.send("two eggs");
      expect(core.state.busy).toBe(false);
      await core.confirm("entry", "pending");
      expect(core.state.settling.has("entry")).toBe(false);
    } finally {
      console.warn = warn;
    }
  });

  it("the zero-crossing count ignores an extra end and reports the consumer after its own bookkeeping", () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      const order: string[] = [];
      const count = createInflightCount(
        (busy) => order.push(`busy:${busy}`),
        (active) => { order.push(`active:${active}`); throw new Error("consumer failed"); },
      );
      count.end();
      expect(order).toEqual([]);
      count.begin();
      count.begin();
      count.end();
      expect(order).toEqual(["busy:true", "active:true"]);
      count.end();
      expect(order).toEqual(["busy:true", "active:true", "busy:false", "active:false"]);
      count.end();
      expect(order).toEqual(["busy:true", "active:true", "busy:false", "active:false"]);
    } finally {
      console.warn = warn;
    }
  });

  it("keeps the drain closed until the running turn settles, not merely until the queued one is kept (#4650)", async () => {
    // The outbox has no knowledge of the live turn; the core says when its count of composer-blocking
    // round trips crosses zero. The queued send's own bookkeeping finishes long before the turn it is
    // waiting behind, and must not be the signal that opens the drain.
    const gate = deferred<HandleTextResult>();
    const inflight: boolean[] = [];
    const { core } = harness({
      send: () => gate.promise,
      enqueue: async () => {},
      inflight: (active) => inflight.push(active),
    });
    const first = core.send("half that");
    const second = core.send("and no oil");
    await second;
    expect(inflight).toEqual([true]);
    gate.resolve({ kind: "answered", text: "ok" });
    await first;
    expect(inflight).toEqual([true, false]);
  });
});

describe("send's four failure branches", () => {
  it("a refusal the user can answer keeps its words, marked refused, across the next page", async () => {
    const { core } = harness({ send: () => Promise.reject(refused("subscription-required")) });
    await core.send("two eggs and toast");
    expect(user(core, "c1")).toMatchObject({ text: "two eggs and toast", refused: true });
    expect(errors(core)).toEqual([{ id: "c2", role: "error", kind: "subscription-required", for: "c1" }]);
    // The server keeps no line for a refused turn, and the words and the ask under them outlive it:
    // after a purchase they are what gets sent, not something to type again (#261).
    core.refresh(); await settle();
    expect(user(core, "c1")?.refused).toBe(true);
    expect(errors(core)).toHaveLength(1);
  });

  it("a refusal that is final leaves the words plain, and the next page takes them and the notice", async () => {
    const { core } = harness({ send: () => Promise.reject(refused("cap-exceeded", "user")) });
    await core.send("a banana");
    const bubble = user(core, "c1")!;
    expect(bubble.failed).toBeUndefined();
    expect(bubble.refused).toBeUndefined();
    expect(errors(core)).toEqual([{ id: "c2", role: "error", kind: "cap-exceeded", scope: "user" }]);
    core.refresh(); await settle();
    expect(core.state.entries).toEqual([]);
  });

  it("analysis-failed marks the words not sent, with no sample to speak of (#2364)", async () => {
    const { core, fake } = harness({ send: () => Promise.reject(refused("analysis-failed")) });
    await core.send("a banana");
    expect(fake.refreshes).toBe(0);
    expect(user(core, "c1")?.failed).toBe(true);
    expect(errors(core)).toEqual([{ id: "c2", role: "error", kind: "analysis-failed" }]);
  });

  it("a turn that never landed is marked not sent, and survives a page that does not carry it", async () => {
    const { core } = harness({ send: () => Promise.reject(offline) });
    await core.send("a banana");
    expect(user(core, "c1")?.failed).toBe(true);
    expect(errors(core)).toEqual([{ id: "c2", role: "error", kind: "offline" }]);
    core.refresh(); await settle();
    // The words live in exactly one place until the user taps them back into the box.
    expect(user(core, "c1")?.failed).toBe(true);
  });
});

describe("a page that lands while the turn is out", () => {
  // THE RACE THE SYNCHRONOUS READ EXISTS FOR. A page drains the in-flight id the moment it
  // reconciles, before anything has rendered, and `send`'s catch reads that set to decide whether
  // its bubble was superseded. As reducer state the read would see a stale value and mark the words
  // "not sent" over a line the server already has.
  it("supersedes the bubble, and a lost answer after it says only that the card never came", async () => {
    const turn = deferred<HandleTextResult>();
    const { core, fake } = harness({ send: () => turn.promise });
    const sending = core.send("two eggs")!;
    // The server wrote the words and proposed a meal; its answer is what went missing.
    const landed = userLine("two eggs", { clientId: "c1", pendingId: "p1" });
    fake.pages.push(page([landed]));
    core.refresh(); await settle();
    expect(core.state.entries.map((e) => e.id)).toEqual([landed.id]);

    turn.reject(offline);
    await sending;
    expect(core.state.entries.map((e) => e.id)).toEqual([landed.id, "unanswered:c1"]);
    expect(user(core, "c1")).toBeUndefined();
    expect(errors(core).map((e) => e.role === "error" && e.kind)).toEqual(["unanswered"]);
  });

  it("says nothing at all when the landed turn proposed nothing", async () => {
    const turn = deferred<HandleTextResult>();
    const { core, fake } = harness({ send: () => turn.promise });
    const sending = core.send("how was my week?")!;
    const landed = userLine("how was my week?", { clientId: "c1" });
    fake.pages.push(page([landed, said("A good one.")]));
    core.refresh(); await settle();

    turn.reject(offline);
    await sending;
    expect(core.state.entries.map((e) => e.id)).toEqual([landed.id, expect.stringMatching(/^s/)]);
    expect(errors(core)).toEqual([]);
    // No profile round trip for a turn with nothing to say.
    expect(fake.refreshes).toBe(0);
  });

  it("keeps a bubble that went out after the page was asked for and before it landed", async () => {
    // The screen reconciled against the list as last RENDERED, so the bubble was dropped until the
    // next focus. The core reads its own list, which is the latest one.
    const gate = deferred<ChatHistoryResponse>();
    const turn = deferred<HandleTextResult>();
    const { core } = harness({ send: () => turn.promise, pages: [gate.promise] });
    core.refresh();
    await settle();
    void core.send("a banana");
    gate.resolve(page([said("earlier")]));
    await settle();
    expect(user(core, "c1")?.text).toBe("a banana");
  });
});

describe("one turn at a time", () => {
  it("is busy while a send is out, and refuses a second send until it lands, with no outbox to hold it", async () => {
    // A client with no outbox cannot queue the words: the refusal stands there, unchanged. The
    // production clients both carry one, and for them calodex_app#4630 queues the turn — the test
    // beside this one. The busy signal itself is untouched either way.
    const turn = deferred<HandleTextResult>();
    const { core } = harness({ send: () => turn.promise });
    const first = core.send("one")!;
    expect(core.state.busy).toBe(true);
    expect(core.send("two")).toBeUndefined();
    turn.resolve({ kind: "answered", text: "hi" });
    await first;
    expect(core.state.busy).toBe(false);
    expect(core.state.entries.map((e) => e.role)).toEqual(["user", "assistant"]);
  });

  it("sends nothing for words that are only whitespace", () => {
    const { core } = harness();
    expect(core.send("   ")).toBeUndefined();
    expect(core.state.entries).toEqual([]);
  });
});

describe("the store", () => {
  it("tells no one when a page changes nothing, and keeps the same snapshot", async () => {
    // `useSyncExternalStore` compares snapshots by identity, so a fresh object holding the same
    // values is a whole-screen render — on every focus — for nothing.
    const hi = said("hi");
    const { core } = harness({ pages: [page([hi]), page([hi])] });
    core.refresh(); await settle();
    const before = core.state;
    let told = 0;
    core.subscribe(() => { told++; });
    core.refresh(); await settle();
    expect(told).toBe(0);
    expect(core.state).toBe(before);
  });
});

describe("the composer can turn into the ask", () => {
  // The screen swaps the camera and the composer for "Subscribe" once the profile says so; a refusal
  // is how a profile that has not caught up learns it (#2364: there is no sample to run out of).
  const plenty = { limits: { subscriptionRequired: false }, entitlement: { active: false } } as ProfileResponse;

  // Only an admin's grant lets an unpaid turn through, and the profile carries no count: any such
  // turn may have been the grant's last, so it re-reads — an entitled account's never does.
  // A composer send runs as a job (#1347) and only its outcome comes back through `landed`: it was
  // charged all the same, so it re-reads on the same rule as a live send.
  it("a job-sent turn on a grant re-reads the profile too, a subscriber's does not", async () => {
    const granted = harness({ profile: plenty });
    await granted.core.landed({ kind: "answered", text: "About 40g." }, { id: "j1", text: "how much protein?" }); await settle();
    expect(granted.fake.refreshes).toBe(1);
    const paid = harness({ profile: { limits: { subscriptionRequired: false }, entitlement: { active: true } } as ProfileResponse });
    await paid.core.landed({ kind: "answered", text: "About 40g." }, { id: "j1", text: "how much protein?" }); await settle();
    expect(paid.fake.refreshes).toBe(0);
  });

  it("a turn on a grant re-reads the profile, a subscriber's does not", async () => {
    const granted = harness({ profile: plenty });
    await granted.core.send("two eggs and toast"); await settle();
    expect(granted.fake.refreshes).toBe(1);
    const paid = harness({ profile: { limits: { subscriptionRequired: false }, entitlement: { active: true } } as ProfileResponse });
    await paid.core.send("two eggs and toast"); await settle();
    expect(paid.fake.refreshes).toBe(0);
  });

  it("a subscription-required refusal re-reads it, so the ask replaces the composer", async () => {
    const { core, fake } = harness({ profile: plenty, send: () => Promise.reject(refused("subscription-required")) });
    await core.send("two eggs and toast"); await settle();
    expect(fake.refreshes).toBe(1);
  });
});

// #608. A delete is a server write and a local removal: the line goes, its meal's cards go, the
// composer waits while it is out, and a line the server no longer has goes just the same.
describe("deleteLine", () => {
  const meal = { id: "m1", user_id: "u", ts: "2026-09-11T10:00:00.000Z", date: TODAY, isFood: true, items: [], kcal: 1, protein_g: 0, carbs_g: 0, fat_g: 0, satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0, verdicts: {}, healthScore: null, confidence: "high" as const, notes: "", corrected: false, model: "t" };
  const seeded = (): ChatHistoryResponse => ({ before: null, entries: [
    { id: "p1", seq: 1, ts: meal.ts, role: "user", kind: "photo", text: "rice", mealId: "m1" },
    { id: "c1", seq: 2, ts: meal.ts, role: "assistant", kind: "meal", event: "logged", mealId: "m1", meal, speaker: null },
    { id: "t1", seq: 3, ts: meal.ts, role: "user", kind: "text", text: "hi", clientId: null, pendingId: null },
  ] });

  it("a photo line: the line and its card go, and the day is the answer", async () => {
    const asked: string[] = [];
    const { core } = harness({ pages: [seeded()], del: async (id) => { asked.push(id); return { kind: "deleted", mealId: "m1", date: TODAY }; } });
    core.refresh(); await settle();
    expect(await core.deleteLine("p1")).toBe(TODAY);
    expect(asked).toEqual(["p1"]);
    expect(core.state.entries.map((e) => e.id)).toEqual(["t1"]);
    expect(core.state.busy).toBe(false);
  });

  it("a text line goes alone and answers null", async () => {
    const { core } = harness({ pages: [seeded()], del: async () => ({ kind: "deleted", mealId: null, date: null }) });
    core.refresh(); await settle();
    expect(await core.deleteLine("t1")).toBeNull();
    expect(core.state.entries.map((e) => e.id)).toEqual(["p1", "c1"]);
  });

  it("target-gone: the line was already gone elsewhere, so it goes here too", async () => {
    const { core } = harness({ pages: [seeded()], del: async () => ({ kind: "target-gone", on: "correction" }) });
    core.refresh(); await settle();
    expect(await core.deleteLine("t1")).toBeNull();
    expect(core.state.entries.map((e) => e.id)).toEqual(["p1", "c1"]);
  });

  it("a failure is a bubble, and the line stays", async () => {
    const { core } = harness({ pages: [seeded()], del: async () => { throw { kind: "offline" }; } });
    core.refresh(); await settle();
    expect(await core.deleteLine("t1")).toBeNull();
    // The minted error-bubble id follows the harness's own `uid` counter (`c${++n}`), not the
    // brief's `c4` — nothing else in this test calls `uid()` before the failed delete.
    expect(core.state.entries.map((e) => e.id)).toEqual(["p1", "c1", "t1", "c1"]);
    expect(core.state.entries.at(-1)).toMatchObject({ role: "error", kind: "offline" });
  });
});

describe("the outbox (#708)", () => {
  const proposed = (pendingId: string): HandleTextResult => ({
    kind: "proposed", pendingId, date: TODAY, expiresAt: "2099-01-01T00:00:00.000Z",
    verdictInline: "", verdictLabels: [],
    analysis: {
      isFood: true, items: [], kcal: 100, protein_g: 1, carbs_g: 1, fat_g: 1, satfat_g: 0, fiber_g: 0,
      sugar_g: 0, sodium_mg: 0, verdicts: {}, healthScore: null, confidence: "low", notes: "",
    },
  });

  it("a turn that never landed goes to the outbox under its own id, and its bubble is the outbox's now", async () => {
    const queued: QueuedTurn[] = [];
    const { core } = harness({ send: () => Promise.reject(offline), enqueue: async (t) => { queued.push(t); } });
    await core.send("a banana");
    expect(queued).toEqual([{ id: "c1", userId: null, text: "a banana", capturedAt: expect.any(String) }]);
    expect(Number.isNaN(Date.parse(queued[0]!.capturedAt))).toBe(false);
    expect(core.state.entries).toEqual([]);
    expect(core.state.busy).toBe(false);
    core.refresh(); await settle();
    expect(core.state.entries).toEqual([]);
  });

  it("a turn the server answered but could not finish is not queued: a re-send is answered the same way", async () => {
    const queued: QueuedTurn[] = [];
    const { core } = harness({ send: () => Promise.reject({ kind: "outcome-unknown", refusal: false }), enqueue: async (t) => { queued.push(t); } });
    await core.send("half that");
    expect(queued).toEqual([]);
    expect(user(core, "c1")?.failed).toBe(true);
  });

  it("an outbox that cannot keep it leaves the bubble not sent, as before", async () => {
    const { core } = harness({ send: () => Promise.reject(offline), enqueue: async () => { throw new Error("disk full"); } });
    await core.send("a banana");
    expect(user(core, "c1")?.failed).toBe(true);
  });

  it("a queued turn that landed as a proposal is offered like a live one, and retires the older offer", async () => {
    const { core, fake } = harness({ send: async () => proposed("p1") });
    await core.send("two eggs");
    fake.pages.push(page([userLine("toast", { clientId: "q1", pendingId: "p2" })]));
    await core.landed(proposed("p2"));
    expect(fake.cancelled).toEqual(["p1"]);
    const offers = core.state.entries.flatMap((e) => (e.role === "assistant" && e.result.kind === "proposed" ? [e.result.pendingId] : []));
    expect(offers).toEqual(["p2"]);
    expect(core.state.entries.some((e) => e.role === "user" && e.clientId === "q1")).toBe(true);
  });

  it("a drained turn's words stay over its proposal until the page carrying them lands (#3076)", async () => {
    const { core, fake } = harness();
    // The page this turn's reload reads was fetched before the server wrote the line — a focus
    // refresh in flight, a reload that raced the write: it must not take her words off the card.
    fake.pages.push(page([]));
    await core.landed(proposed("p2"), { id: "q1", text: "a bowl of porridge with berries" });
    const rows = chatRows(visibleEntries(core.state.entries));
    const last = rows[rows.length - 1];
    expect(last?.kind === "me" && last.entry.text).toBe("a bowl of porridge with berries");
    expect(last?.kind === "me" && last.outcome?.role === "assistant" && last.outcome.result.kind).toBe("proposed");
    // The stored line, once a page has it, replaces the bubble: one turn, drawn once.
    fake.pages.push(page([userLine("a bowl of porridge with berries", { clientId: "q1", pendingId: "p2" })]));
    core.refresh(); await settle();
    const words = core.state.entries.filter((e) => e.role === "user" && e.text === "a bowl of porridge with berries");
    expect(words.map((e) => "stored" in e && e.stored === true)).toEqual([true]);
  });

  // `text.ts` writes nothing for these, so no page will ever supersede the words.
  it.each([
    ["target-gone", { kind: "target-gone", on: "correction" }],
    ["a refusal", { kind: "cap-exceeded", scope: "user" }],
    ["an empty answer", { kind: "answered", text: "" }],
  ] as [string, HandleTextResult][])("a drained turn the server keeps no line for (%s) does not outlive the next page", async (_, result) => {
    const { core, fake } = harness();
    await core.landed(result, { id: "j1", text: "half that" });
    fake.pages.push(page([said("Morning.")]));
    core.refresh(); await settle();
    expect(core.state.entries.some((e) => e.role === "user")).toBe(false);
  });

  it("a job-sent turn's answer keeps its chips onto the stored line (#1347)", async () => {
    const { core, fake } = harness();
    // The send ran as a job: only its OUTCOME comes back, so `send` carries its words — the
    // stored page's say names the same clientId, and reconcilePage seats the live result's
    // suggestions under it.
    const answered = { kind: "answered" as const, text: "About 40g.", suggestions: ["What should I eat tonight?"] };
    fake.pages.push(page([userLine("how much protein?", { clientId: "j1" }), said("About 40g.")]));
    await core.landed(answered, { id: "j1", text: "how much protein?" });
    const stored = core.state.entries.find((e) => e.role === "assistant" && e.result.kind === "answered");
    expect(stored && "stored" in stored && stored.stored).toBe(true);
    expect(stored && stored.role === "assistant" && stored.result.kind === "answered" ? stored.result.suggestions : []).toEqual(["What should I eat tonight?"]);
    expect(hasLiveSuggestions(visibleEntries(core.state.entries))).toBe(true);
  });

  it("a queued turn that landed as anything else is read back from the thread", async () => {
    const { core, fake } = harness();
    fake.pages.push(page([userLine("how much protein?", { clientId: "q1" }), said("About 40g.")]));
    await core.landed({ kind: "answered", text: "About 40g." });
    expect(core.state.entries.map((e) => e.role)).toEqual(["user", "assistant"]);
    expect(core.state.entries.every((e) => "stored" in e && e.stored)).toBe(true);
  });

  it("a new turn joins the end of a queue that is still waiting, rather than reaching the server first", async () => {
    const queued: QueuedTurn[] = [];
    let sent = 0;
    const { core } = harness({
      send: async () => { sent++; return { kind: "answered", text: "ok" }; },
      enqueue: async (t) => { queued.push(t); }, waiting: () => true,
    });
    await core.send("and a beer");
    expect(sent).toBe(0);
    expect(queued.map((t) => t.text)).toEqual(["and a beer"]);
    expect(core.state.entries).toEqual([]);
  });

  it("the bubble stays until the outbox has the turn — the row with its id takes over without a gap — and is marked if it cannot", async () => {
    const seen: string[][] = [];
    let core!: ChatCore;
    ({ core } = harness({
      send: () => Promise.reject(offline),
      enqueue: async () => { seen.push(core.state.entries.map((e) => e.id)); throw new Error("disk full"); },
    }));
    await core.send("a banana");
    expect(seen).toEqual([["c1"]]);
    expect(user(core, "c1")?.failed).toBe(true);
  });

  it("keeps a turn for the account it was said under, not whichever is signed in when it fails", async () => {
    const queued: QueuedTurn[] = [];
    const turn = deferred<HandleTextResult>();
    let profile: ProfileResponse | null = { profile: { user_id: "a" } } as ProfileResponse;
    const { core } = harness({ send: () => turn.promise, enqueue: async (t) => { queued.push(t); }, profileFn: () => profile });
    const sending = core.send("a banana")!;
    profile = { profile: { user_id: "b" } } as ProfileResponse;
    turn.reject(offline);
    await sending;
    expect(queued.map((t) => t.userId)).toEqual(["a"]);
  });

  it("a queued correction whose meal is gone says so, like a live one", async () => {
    const { core } = harness();
    await core.landed({ kind: "target-gone", on: "correction" });
    expect(core.state.entries.some((e) => e.role === "assistant" && e.result.kind === "target-gone")).toBe(true);
  });
});


describe("words the server holds for an account without access", () => {
  const heldPage = (clientId: string): ChatHistoryResponse => page([{ ...userLine("two eggs", { clientId }), held: "waiting" } as ChatEntry]);

  it("stay one plain message, with nothing drawn under it", async () => {
    const { core } = harness({ send: () => Promise.resolve({ kind: "held", clientId: "c1" }), pages: [heldPage("c1")] });
    await core.send("two eggs");
    await settle();
    expect(core.state.entries.map((e) => e.role)).toEqual(["user"]);
    expect(core.state.entries[0]).toMatchObject({ text: "two eggs", held: "waiting" });
    expect(core.state.busy).toBe(false);
  });

  it("held from the queue: the thread is read back and nothing else is drawn", async () => {
    const { core } = harness({ pages: [heldPage("q1")] });
    await core.landed({ kind: "held", clientId: "q1" }, { id: "q1", text: "two eggs" });
    await settle();
    expect(core.state.entries.map((e) => e.role)).toEqual(["user"]);
  });
});

describe("two held lines answered after a purchase: an offer, then not food", () => {
  const ts = (m: number) => new Date(Date.UTC(2026, 0, 1, 12, m)).toISOString();
  const line = (id: string, seq: number, text: string, pendingId: string | null, held?: "waiting" | "failed"): ChatEntry =>
    ({ id, seq, ts: ts(seq), role: "user", kind: "text", text, clientId: `c-${id}`, pendingId, ...(held ? { held } : {}) });
  const offer = {
    kind: "proposed", pendingId: "p-eggs", held: true, date: TODAY, expiresAt: ts(59),
    analysis: { isFood: true, items: [], kcal: 493, protein_g: 58, carbs_g: 5, fat_g: 26, satfat_g: 5, fiber_g: 1, sugar_g: 1, sodium_mg: 1, confidence: "high", notes: "", healthScore: null, verdicts: {} },
  } as unknown as MealProposed;
  /** The rows as drawn: each of the person's lines with what stands under it. */
  const drawn = (core: ChatCore) => chatRows(core.state.entries, Date.parse(ts(10))).flatMap((r) => r.kind === "me"
    ? [`${r.entry.role === "user" ? r.entry.text : ""} | ${r.outcome?.role === "assistant" ? r.outcome.result.kind : "-"} | ${r.state}`]
    : []);
  const answered = () => page([line("1", 1, "two eggs and toast", "p-eggs"), line("2", 2, "half that", null, "failed")]);
  const want = ["two eggs and toast | proposed | ok", "half that | - | failed"];

  const read = async (pages: ChatHistoryResponse[], reads: number) => {
    const { core } = harness({ pages, pendings: async () => ({ proposals: [offer] }) });
    for (let i = 0; i < reads; i++) { core.refresh(); await settle(); }
    return drawn(core);
  };

  it("keeps the offer under its own line when the thread is read again", async () => {
    expect(await read([answered(), answered()], 2)).toEqual(want);
  });

  it("takes a page that only marks a waiting line as failed", async () => {
    const waiting = page([line("2", 2, "half that", null, "waiting")]);
    const failed = page([line("2", 2, "half that", null, "failed")]);
    const { core } = harness({ pages: [waiting, failed] });
    for (let i = 0; i < 2; i++) { core.refresh(); await settle(); }
    expect(drawn(core)).toEqual(["half that | - | failed"]);
  });

  it("in the phone's order (thread read before the answer, offers after it) is right by the next tick", async () => {
    const early = page([line("1", 1, "two eggs and toast", null, "waiting"), line("2", 2, "half that", null, "waiting")]);
    expect(await read([early, answered()], 2)).toEqual(want);
  });

  const toast = { ...offer, pendingId: "p-toast" };
  const two = () => page([line("1", 1, "two eggs", "p-eggs"), line("2", 2, "toast", "p-toast")]);
  const both = ["two eggs | proposed | ok", "toast | proposed | ok"];
  const open = async (o: Parameters<typeof harness>[0]) => {
    const h = harness(o);
    h.core.refresh();
    await settle();
    return h;
  };
  const again = async (core: ChatCore, times = 1) => { for (let i = 0; i < times; i++) { core.refresh(); await settle(); } };

  it("stands two offers each under its own line, in the order written, however often they are read", async () => {
    const { core } = await open({ pages: [two(), two(), two(), two()], pendings: async () => ({ proposals: [offer, toast] }) });
    expect(drawn(core)).toEqual(both);
    const ids = core.state.entries.map((e) => e.id);
    await again(core, 3);
    expect(core.state.entries.map((e) => e.id)).toEqual(ids);
    expect(drawn(core)).toEqual(both);
  });

  it("keeps an offer whose line is not on the loaded page", async () => {
    const without = () => page([line("2", 2, "half that", null, "failed")]);
    const { core } = await open({ pages: [without(), without()], pendings: async () => ({ proposals: [offer] }) });
    await again(core);
    expect(core.state.entries.filter((e) => e.role === "assistant").map((e) => e.role === "assistant" && e.result.kind)).toEqual(["proposed"]);
  });

  it("leaves a turn typed after the purchase last", async () => {
    const { core } = await open({ pages: [answered(), answered(), answered()], pendings: async () => ({ proposals: [offer] }) });
    await core.send("a banana");
    expect(drawn(core)).toEqual([...want, "a banana | - | ok"]);
  });

  it("stands an ordinary offer corrected in Chat under the words that made it after a read", async () => {
    const { held: _, ...plain } = offer;
    const fixed: MealProposed = { ...plain, analysis: { ...plain.analysis, kcal: 246 } };
    const before = () => page([line("1", 1, "two eggs and toast", "p-eggs")]);
    // The server leaves the correcting line without an offer id of its own.
    const after = () => page([...before().entries, { id: "2", seq: 2, ts: ts(2), role: "user", kind: "text", text: "half that", clientId: "c1", pendingId: null }]);
    let proposals = [plain];
    const { core } = await open({
      pages: [before(), after(), after()], pendings: async () => ({ proposals }),
      send: async () => { proposals = [fixed]; return fixed; },
    });
    await core.send("half that");
    await again(core);
    expect(drawn(core)).toEqual(["two eggs and toast | proposed | ok", "half that | - | ok"]);
  });

  it("drops the unanswered notice once the offer it missed is read back", async () => {
    const landed = { ...line("1", 1, "two eggs and toast", "p-eggs"), clientId: "c1" };
    let proposals: MealProposed[] = [];
    const { core } = harness({
      pages: [page([landed])], pendings: async () => ({ proposals }),
      send: () => { proposals = [offer]; return Promise.reject(offline); },
    });
    await core.send("two eggs and toast");
    core.refresh(); await settle();
    expect(errors(core)).toEqual([]);
    expect(drawn(core)).toEqual(["two eggs and toast | proposed | ok"]);
  });

  // A restart starts with an empty list: the page comes first, the offer after it, and every
  // later read merges the two again.
  it("stands a live offer in its words' row after a restart, whatever the page holds after them", async () => {
    const after = () => page([line("1", 1, "two eggs and toast", "p-eggs"), { id: "2", seq: 2, ts: ts(2), role: "assistant", kind: "text", text: "Anything else?", speaker: null }]);
    const { core } = await open({ pages: [after(), after(), after()], pendings: async () => ({ proposals: [offer] }) });
    expect(drawn(core)).toEqual(["two eggs and toast | proposed | ok"]);
    await again(core, 2);
    expect(drawn(core)).toEqual(["two eggs and toast | proposed | ok"]);
  });

  it("seats a job-sent turn's offer, landed before any page had its line", async () => {
    const words = () => page([line("1", 1, "two eggs and toast", "p-eggs"), line("2", 2, "half that", null, "failed")]);
    const { core } = harness({ pages: [page([]), words()], pendings: async () => ({ proposals: [offer] }) });
    await core.landed(offer, { id: "c-1", text: "two eggs and toast" });
    await again(core);
    expect(drawn(core)).toEqual(want);
  });

  it("keeps the words out of the box when a send fails after its offer is on screen", async () => {
    const landed = { ...line("1", 1, "two eggs and toast", "p-eggs"), clientId: "c1" };
    const restored: string[] = [];
    const sent = deferred<HandleTextResult>();
    const { core } = harness({
      pages: [page([landed])], pendings: async () => ({ proposals: [offer] }),
      send: () => sent.promise, restore: (words) => restored.push(words),
    });
    const sending = core.send("two eggs and toast");
    core.refresh(); await settle();
    sent.reject(offline); await sending;
    expect(errors(core)).toEqual([]);
    expect(restored).toEqual([]);
  });

  for (const action of ["confirm", "cancel"] as const) {
    it(`leaves the second offer where it is after the first is ${action === "confirm" ? "logged" : "refused"}`, async () => {
      let open_ = [offer, toast];
      const { core } = await open({
        pages: [two(), two(), two(), two()], pendings: async () => ({ proposals: open_ }),
        confirm: async () => ({ kind: "logged", mealId: "p-eggs", analysis: offer.analysis, date: TODAY, totals: {}, hint: null } as unknown as ConfirmMealResult),
      });
      const first = core.state.entries.find((e) => e.role === "assistant" && e.result.kind === "proposed" && e.result.pendingId === "p-eggs")!;
      open_ = [toast];
      await core[action](first.id, "p-eggs");
      await again(core);
      expect(drawn(core).at(-1)).toBe("toast | proposed | ok");
    });
  }
});
