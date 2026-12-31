import { orderThread } from "./thread-order.ts";
import { describe, expect, it } from "bun:test";
import { OUTCOME_UNKNOWN } from "./contract.ts";
import { queuedTurnAt, attemptOf, createOutbox, createOutboxOrder, joinsQueue, type OutboxEvent, type OutboxPorts, type Queued } from "./outbox.ts";
import { LOST, UNANSWERED, keptState, type RefusedTurn } from "./results.ts";

/** Thrown by the fake transport, carrying what the client's extractor would have read off it. */
class Failed extends Error { constructor(readonly turn: RefusedTurn) { super(turn.kind); } }

/** Storage, which two outboxes may share: two browser tabs over one IndexedDB. */
type Disk = { entries: Queued<string>[]; failNextSave?: boolean };

function harness(saved: Queued<string>[] | Disk = [], extra: Partial<OutboxPorts<string>> = {}) {
  const store: Disk = Array.isArray(saved) ? { entries: structuredClone(saved) } : saved;
  const sent: string[] = [];
  const released: string[] = [];
  let answer: (e: Queued<string>) => Promise<{ kind: string }> = async () => ({ kind: "logged" });
  let ids = 0;
  const ports: OutboxPorts<string> = {
    load: async () => structuredClone(store.entries),
    save: async (entries) => {
      if (store.failNextSave) { store.failNextSave = false; throw new Error("quota"); }
      store.entries = structuredClone(entries);
    },
    send: (e) => { sent.push(e.id); return answer(e); },
    failureOf: (e) => (e instanceof Failed ? e.turn : { kind: "offline" }),
    release: (e) => { released.push(...e.photos); },
    uid: () => `new-${++ids}`,
    ...extra,
  };
  const box = createOutbox(ports);
  const events: OutboxEvent<string>[] = [];
  box.subscribe((ev) => { if (ev) events.push(ev); });
  return {
    box, sent, released, events, disk: () => store.entries, store,
    answer: (fn: typeof answer) => { answer = fn; },
  };
}

const photo = (id: string, userId = "u1"): Queued<string> =>
  ({ id, userId, kind: "photo", text: null, photos: [`${id}.jpg`], capturedAt: "2026-09-17T08:00:00.000Z" });
const text = (id: string, words: string, userId = "u1", capturedAt = "2026-09-17T08:00:00.000Z"): Queued<string> =>
  ({ id, userId, kind: "text", text: words, photos: [], capturedAt });

describe("what an attempt says about a queued turn", () => {
  it("retries only what never got an answer, and holds everything the server said", () => {
    expect(attemptOf({ kind: "offline" })).toBe("retry");
    expect(attemptOf({ kind: UNANSWERED })).toBe("retry");
    for (const kind of ["subscription-required", "cap-exceeded", "analysis-failed", "not-food", "unsupported-image", OUTCOME_UNKNOWN, "internal"]) {
      expect(attemptOf({ kind })).toBe("hold");
    }
  });
});

describe("the outbox", () => {
  it("survives a restart: what was added is what the next process loads", async () => {
    const h = harness();
    await h.box.ready;
    await h.box.add(photo("a"));
    await h.box.add(text("b", "two eggs"));
    const again = harness(h.disk());
    await again.box.ready;
    expect(again.box.entries.map((e) => e.id)).toEqual(["a", "b"]);
  });

  it("sends in order, once each, and lets go of a photo only once the server has it", async () => {
    const h = harness([photo("a"), text("b", "two eggs"), photo("c")]);
    await h.box.ready;
    await h.box.drain("u1");
    expect(h.sent).toEqual(["a", "b", "c"]);
    expect(h.released).toEqual(["a.jpg", "c.jpg"]);
    expect(h.box.entries).toEqual([]);
    expect(h.disk()).toEqual([]);
    expect(h.events.map((e) => e.kind === "sent" && e.entry.id)).toEqual(["a", "b", "c"]);
  });

  it("stops at the first turn that still cannot get through, and keeps it and everything after", async () => {
    const h = harness([photo("a"), photo("b")]);
    await h.box.ready;
    h.answer(async () => { throw new Failed({ kind: "offline" }); });
    await h.box.drain("u1");
    expect(h.sent).toEqual(["a"]);
    expect(h.box.entries.map((e) => e.id)).toEqual(["a", "b"]);
    expect(h.released).toEqual([]);
    // Back online: the same ids go, so a turn that DID reach the server is answered from it.
    h.answer(async () => ({ kind: "logged" }));
    await h.box.drain("u1");
    expect(h.sent).toEqual(["a", "a", "b"]);
  });

  it("holds a refused turn where it is, with the refusal, and the turn behind it goes on", async () => {
    const h = harness([text("a", "a banana"), photo("b")]);
    await h.box.ready;
    h.answer(async () => { throw new Failed({ kind: "cap-exceeded", scope: "user" }); });
    await h.box.drain("u1");
    expect(h.box.entries[0]).toMatchObject({ id: "a", held: { kind: "cap-exceeded", scope: "user" } });
    expect(h.disk()[0]!.held).toEqual({ kind: "cap-exceeded", scope: "user" });
    h.answer(async () => ({ kind: "logged" }));
    await h.box.drain("u1");
    // Each held turn steps aside and is never sent again; the one behind it is tried, not stopped (#2686).
    expect(h.sent).toEqual(["a", "b"]);
    expect(h.box.entries.map((e) => e.id)).toEqual(["a", "b"]);
  });

  it("sends the unheld turns behind a held head, in order, and never the held one again", async () => {
    const h = harness([photo("a"), photo("b"), photo("c")]);
    await h.box.ready;
    h.answer(async (e) => { if (e.id === "a") throw new Failed({ kind: "cap-exceeded", scope: "user" }); return { kind: "logged" }; });
    await h.box.drain("u1");
    expect(h.sent).toEqual(["a", "b", "c"]);
    expect(h.box.entries.map((e) => e.id)).toEqual(["a"]);
    expect(h.box.entries[0]!.held).toBeDefined();
  });

  it("steps over a held turn in the middle, and a queue that is all held sends nothing more", async () => {
    const h = harness([photo("a"), photo("b"), photo("c")]);
    await h.box.ready;
    h.answer(async (e) => { if (e.id === "b") throw new Failed({ kind: "cap-exceeded", scope: "user" }); return { kind: "logged" }; });
    await h.box.drain("u1");
    expect(h.sent).toEqual(["a", "b", "c"]);
    expect(h.box.entries.map((e) => e.id)).toEqual(["b"]);
    h.sent.length = 0;
    await h.box.drain("u1");
    expect(h.sent).toEqual([]);
    expect(h.box.sending).toBeNull();
  });

  it("holds another account's turns apart from this one's held turn", async () => {
    const h = harness([photo("a"), photo("x", "u2")]);
    await h.box.ready;
    h.answer(async (e) => { if (e.id === "a") throw new Failed({ kind: "cap-exceeded", scope: "user" }); return { kind: "logged" }; });
    await h.box.drain("u1");
    await h.box.drain("u2");
    expect(h.sent).toEqual(["a", "x"]);
    expect(h.box.entries.map((e) => e.id)).toEqual(["a"]);
  });

  it("holds a photo whose file is gone as lost, and goes on to the turns behind it", async () => {
    const h = harness([photo("a"), photo("b")]);
    await h.box.ready;
    h.answer(async (e) => { if (e.id === "a") throw new Failed({ kind: LOST }); return { kind: "logged" }; });
    await h.box.drain("u1");
    expect(h.sent).toEqual(["a", "b"]);
    expect(h.box.entries).toMatchObject([{ id: "a", held: { kind: LOST } }]);
  });

  it("asks again after a hold under a NEW id — the old one is the turn that was refused", async () => {
    const h = harness([photo("a"), photo("b")]);
    await h.box.ready;
    h.answer(async () => { throw new Failed({ kind: "subscription-required" }); });
    await h.box.drain("u1");
    h.answer(async () => ({ kind: "logged" }));
    // Not awaited by `resend` — a caller holding its controls must not hold them for a whole drain.
    await h.box.resend("a", "u1");
    await h.box.drain("u1");
    expect(h.sent).toEqual(["a", "b", "new-1"]);
    expect(h.box.entries.map((e) => e.id)).toEqual(["b"]);
  });

  it("asks again under the SAME id after a hold nothing answered (calodex_app#4899)", async () => {
    const h = harness([photo("a")]);
    await h.box.ready;
    h.answer(async () => { throw new Failed({ kind: "internal" }); });
    await h.box.drain("u1");
    expect(h.box.entries[0]).toMatchObject({ id: "a", held: { kind: "internal" }, open: true });
    h.answer(async () => ({ kind: "logged" }));
    await h.box.resend("a", "u1");
    await h.box.drain("u1");
    expect(h.sent).toEqual(["a", "a"]);
    expect(h.box.entries).toEqual([]);
  });

  it("holds a waiting entry in place rather than adding a second copy", async () => {
    const h = harness([text("a", "two eggs")]);
    await h.box.ready;
    const held = await h.box.hold("a", { kind: OUTCOME_UNKNOWN });
    expect(held).toMatchObject({ id: "a", held: { kind: OUTCOME_UNKNOWN } });
    expect(h.disk().map((e) => e.id)).toEqual(["a"]);
    expect(h.disk()[0]?.held).toEqual({ kind: OUTCOME_UNKNOWN });
    expect(h.events.at(-1)).toMatchObject({ kind: "held", entry: { id: "a" } });
    // A server-said unknown is not open: her explicit resend is a new turn id, never the spent one.
    await h.box.resend("a", "u1");
    expect(h.disk()[0]?.id).toBe("new-1");
  });

  it("an open hold keeps its id for the one manual retry that may be the first answer", async () => {
    const h = harness([text("a", "two eggs")]);
    await h.box.ready;
    await h.box.hold("a", { kind: "internal" });
    expect(h.disk()[0]?.open).toBe(true);
    await h.box.resend("a", "u1");
    expect(h.disk()[0]?.id).toBe("a");
  });

  it("discards a turn and its photos", async () => {
    const h = harness([photo("a"), photo("b")]);
    await h.box.ready;
    await h.box.discard("a");
    expect(h.released).toEqual(["a.jpg"]);
    expect(h.disk().map((e) => e.id)).toEqual(["b"]);
  });

  it("sends nothing of another account's, and moves a merged account's turns to the survivor", async () => {
    const h = harness([photo("a", "anon"), photo("b", "real")]);
    await h.box.ready;
    await h.box.drain("real");
    expect(h.sent).toEqual(["b"]);
    await h.box.retag("anon", "real");
    await h.box.drain("real");
    expect(h.sent).toEqual(["b", "a"]);
  });

  it("drains one at a time however often it is asked", async () => {
    const h = harness([photo("a"), photo("b")]);
    await h.box.ready;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    h.answer(async () => { await gate; return { kind: "logged" }; });
    const one = h.box.drain("u1");
    const two = h.box.drain("u1");
    release();
    await Promise.all([one, two]);
    expect(h.sent).toEqual(["a", "b"]);
  });

  it("a drain asked for while one runs is not the one that is running — it gets its own pass", async () => {
    // The in-flight drain's send is a connection that is still dead; the call made under it is
    // Send again's `flush`, whose whole point is an attempt the running drain already lost.
    // Folding it into that run keeps the turn until the next interval (#239).
    const h = harness([photo("a")]);
    await h.box.ready;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    h.answer(async () => { await gate; throw new Failed({ kind: "offline" }); });
    const one = h.box.drain("u1");
    while (h.box.sending !== "a") await new Promise((r) => setTimeout(r, 0));
    const two = h.box.drain("u1");
    h.answer(async () => ({ kind: "logged" }));
    release();
    await Promise.all([one, two]);
    expect(h.sent).toEqual(["a", "a"]);
    expect(h.box.entries).toEqual([]);
  });

  it("forgets everything, photos included, on sign-out", async () => {
    const h = harness([photo("a"), text("b", "hi")]);
    await h.box.ready;
    await h.box.clear();
    expect(h.released).toEqual(["a.jpg"]);
    expect(h.disk()).toEqual([]);
  });

  it("keeps the turns of the account it is told to keep, and only those", async () => {
    const h = harness([photo("a"), text("b", "hi")]);
    await h.box.ready;
    await h.box.clear(h.box.entries[0]!.userId);
    expect(h.box.entries.map((e) => e.id)).toEqual(["a", "b"]);
    await h.box.clear("somebody-else");
    expect(h.box.entries).toEqual([]);
    expect(h.released).toEqual(["a.jpg"]);
  });

  it("believes nothing it could not save, so a turn its caller was told was not kept is never sent", async () => {
    const h = harness();
    await h.box.ready;
    h.store.failNextSave = true;
    await expect(h.box.add(photo("a"))).rejects.toThrow("quota");
    expect(h.box.entries).toEqual([]);
    await h.box.drain("u1");
    expect(h.sent).toEqual([]);
  });

  it("writes against what storage holds now, so a second tab's turn is not overwritten", async () => {
    const shared: Disk = { entries: [] };
    const a = harness(shared);
    const b = harness(shared);
    await Promise.all([a.box.ready, b.box.ready]);
    await a.box.add(photo("from-a"));
    // B loaded before A wrote; its own add must not replace A's entry with its stale list.
    await b.box.add(text("from-b", "a pear"));
    expect(shared.entries.map((e) => e.id)).toEqual(["from-a", "from-b"]);
    await a.box.drain("u1");
    expect(a.sent).toEqual(["from-a", "from-b"]);
    expect(shared.entries).toEqual([]);
  });

  it("keeps the order of writes made together", async () => {
    const h = harness();
    await h.box.ready;
    await Promise.all([h.box.add(photo("a")), h.box.add(photo("b")), h.box.add(photo("c"))]);
    expect(h.disk().map((e) => e.id)).toEqual(["a", "b", "c"]);
  });

  it("holds a refused turn as it is NOW, so a merge that moved it while it was out is not undone", async () => {
    const h = harness([photo("a", "anon")]);
    await h.box.ready;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    h.answer(async () => { await gate; throw new Failed({ kind: "subscription-required" }); });
    const draining = h.box.drain("anon");
    // Once it is out, not before: a retag queued ahead of the pick simply moves it first.
    while (h.box.sending !== "a") await new Promise((r) => setTimeout(r, 0));
    await h.box.retag("anon", "real");
    release();
    await draining;
    expect(h.disk()[0]).toMatchObject({ id: "a", userId: "real", held: { kind: "subscription-required" } });
  });

  it("reads a lost photo as a hold, shown as refused, never retried", () => {
    expect(attemptOf({ kind: LOST })).toBe("hold");
    expect(keptState({ kind: LOST })).toBe("refused");
  });

  it("takes a new turn at the end whenever something of the account's is waiting anywhere in it", () => {
    const held = { ...photo("a"), held: { kind: "subscription-required" } };
    // Waiting, even behind a held head: a turn said now goes after it, or it lands first and the
    // waiting one's estimate replaces it later.
    expect(joinsQueue([photo("a")], "u1")).toBe(true);
    expect(joinsQueue([held, photo("b")], "u1")).toBe(true);
    // Only held: nothing will go on its own before a decision, so a turn said now goes now.
    expect(joinsQueue([held], "u1")).toBe(false);
    expect(joinsQueue([photo("a", "other")], "u1")).toBe(false);
    expect(joinsQueue([], "u1")).toBe(false);
  });

  it("will not discard the turn on its way, and says it is on its way until it is gone", async () => {
    const h = harness([photo("a")]);
    await h.box.ready;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    h.answer(async () => { await gate; return { kind: "logged" }; });
    const draining = h.box.drain("u1");
    await new Promise((r) => setTimeout(r, 0));
    expect(await h.box.discard("a")).toBe(false);
    const seen: (string | null)[] = [];
    h.box.subscribe(() => { seen.push(h.box.entries.length > 0 ? h.box.sending : "gone"); });
    release();
    await draining;
    // Never "waiting" again with the entry still there: sending clears only once it is gone.
    expect(seen).not.toContain(null);
    expect(h.sent).toEqual(["a"]);
  });

  it("says which turn is on its way, so it is not offered for discarding as though it were not", async () => {
    const h = harness([photo("a")]);
    await h.box.ready;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    h.answer(async () => { await gate; return { kind: "logged" }; });
    expect(h.box.sending).toBeNull();
    const draining = h.box.drain("u1");
    await new Promise((r) => setTimeout(r, 0));
    expect(h.box.sending).toBe("a");
    release();
    await draining;
    expect(h.box.sending).toBeNull();
  });

  it("never both sends a turn and reports it discarded, however the two interleave", async () => {
    const h = harness([photo("a")]);
    await h.box.ready;
    // Discard's write is out (read, then save); a drain started now must not read storage behind it.
    const discarding = h.box.discard("a");
    const draining = h.box.drain("u1");
    const gone = await discarding;
    await draining;
    expect(gone && h.sent.includes("a")).toBe(false);
  });
});


describe("the outbox order (#4650)", () => {
  const noteJob = (capturedAt: string, state: "reading" | "waiting" | "done") => ({
    capturedAt, state, update: { kind: "note" as const },
  });

  it("holds text said after a note job while the job is reading or waiting, never the text said before it", async () => {
    const order = createOutboxOrder();
    const job = noteJob("2026-09-17T08:10:00.000Z", "reading");
    order.setJobs([job]);
    const h = harness([
      text("older", "typed before", "u1", "2026-09-17T08:09:00.000Z"),
      text("newer", "typed after", "u1", "2026-09-17T08:11:00.000Z"),
    ], { waits: order.waits });
    await h.box.ready;
    await h.box.drain("u1");
    expect(h.sent).toEqual(["older"]);
    expect(h.disk().map((e) => e.id)).toEqual(["newer"]);

    job.state = "waiting";
    order.setJobs([job]);
    await h.box.drain("u1");
    expect(h.sent).toEqual(["older"]);

    job.state = "done";
    order.setJobs([job]);
    await h.box.drain("u1");
    expect(h.sent).toEqual(["older", "newer"]);
  });

  it("only a note job holds typed text: another update and a photo entry do not", async () => {
    const order = createOutboxOrder();
    order.setJobs([{ capturedAt: "2026-09-17T08:10:00.000Z", state: "reading", update: { kind: "ingredients" } }]);
    const h = harness([
      text("words", "still goes", "u1", "2026-09-17T08:11:00.000Z"),
      { ...photo("photo"), capturedAt: "2026-09-17T08:11:00.000Z" },
    ], { waits: order.waits });
    await h.box.ready;
    await h.box.drain("u1");
    expect(h.sent).toEqual(["words", "photo"]);
  });

  it("the composer's own live turn holds every typed drain until it settles", async () => {
    const order = createOutboxOrder();
    order.setComposerInFlight(true);
    const h = harness([text("a", "while it is out")], { waits: order.waits });
    await h.box.ready;
    await h.box.drain("u1");
    expect(h.sent).toEqual([]);
    order.setComposerInFlight(false);
    await h.box.drain("u1");
    expect(h.sent).toEqual(["a"]);
  });

  it("tells its owner when either live-turn input changes, so a held drain is asked again", () => {
    const order = createOutboxOrder();
    const seen: number[] = [];
    order.subscribe(() => seen.push(1));
    order.setComposerInFlight(true);
    order.setComposerInFlight(true);
    order.setComposerInFlight(false);
    order.setJobs([noteJob("2026-09-17T08:10:00.000Z", "reading")]);
    order.setJobs([noteJob("2026-09-17T08:10:00.000Z", "reading")]);
    order.setJobs([]);
    expect(seen).toEqual([1, 1, 1, 1]);
  });

  it("one listener's failure does not keep the next owner from hearing the lift", () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      const order = createOutboxOrder();
      const seen: number[] = [];
      order.subscribe(() => { throw new Error("listener failed"); });
      order.subscribe(() => seen.push(1));
      order.setComposerInFlight(true);
      expect(seen).toEqual([1]);
    } finally {
      console.warn = warn;
    }
  });

  it("compares capture instants, not ISO text: a later millisecond holds however it is written", () => {
    const order = createOutboxOrder();
    order.setJobs([noteJob("2026-09-17T08:10:00Z", "reading")]);
    // .500 later than the job's whole second — a string compare misses it, the instant does not.
    expect(order.waits({ kind: "text", capturedAt: "2026-09-17T08:10:00.500Z" })).toBe(true);
    order.setJobs([noteJob("2026-09-17T08:10:00.500Z", "reading")]);
    // And the whole second is the earlier turn here, so it still goes first.
    expect(order.waits({ kind: "text", capturedAt: "2026-09-17T08:10:00Z" })).toBe(false);
  });

  it("holds text captured at the note's own instant: a tie cannot prove the text is older", () => {
    const order = createOutboxOrder();
    order.setJobs([noteJob("2026-09-17T08:10:00.000Z", "reading")]);
    expect(order.waits({ kind: "text", capturedAt: "2026-09-17T08:10:00.000Z" })).toBe(true);
  });

  it("the oldest note is the oldest instant, not the first row or the first string", () => {
    const order = createOutboxOrder();
    order.setJobs([
      noteJob("2026-09-17T08:10:00.500Z", "reading"),
      noteJob("2026-09-17T08:10:00Z", "waiting"),
    ]);
    // The second row is 500ms earlier; text at .250 is said after IT, so it waits.
    expect(order.waits({ kind: "text", capturedAt: "2026-09-17T08:10:00.250Z" })).toBe(true);
  });

  it("a note the server never saw (absent) holds nothing: it is not a live turn anywhere", () => {
    const order = createOutboxOrder();
    order.setJobs([{ ...noteJob("2026-09-17T08:10:00.000Z", "waiting"), absent: true }]);
    expect(order.waits({ kind: "text", capturedAt: "2026-09-17T08:11:00.000Z" })).toBe(false);
  });
});

it("draining offline A then B keeps failed B below A and its answer after reload", async () => {
  const h = harness([text("A", "first", "u1", new Date(10).toISOString()), text("B", "second", "u1", new Date(20).toISOString())]);
  h.answer(async (entry) => {
    if (entry.id === "B") throw new Failed({ kind: "analysis-failed" });
    return { kind: "answered" };
  });
  await h.box.ready;
  await h.box.drain("u1");
  const again = harness(h.disk());
  await again.box.ready;
  const [b] = again.box.entries;
  expect(b?.id).toBe("B");
  const thread = [{ id: "A", at: 100 }, { id: "answer", at: 101 }];
  const at = queuedTurnAt(b!);
  expect(orderThread(thread, [{ rows: [{ id: b!.id, at }], at, sending: false }], {
    id: r => r.id, at: r => r.at, mine: r => r.id === "A",
  }).map(r => r.id)).toEqual(["A", "answer", "B"]);
});

it("loads older holds unchanged and timestamps new live refusals", async () => {
  const old = { ...photo("old"), held: { kind: "not-food" } };
  const h = harness([old]);
  await h.box.ready;
  expect(h.box.entries).toEqual([old]);
  expect(queuedTurnAt(h.box.entries[0]!)).toBe(Date.parse(old.capturedAt));
  const start = Date.now();
  await h.box.add({ ...old, id: "new" });
  expect(Date.parse(h.disk()[1]!.heldAt!)).toBeGreaterThanOrEqual(start);
});
