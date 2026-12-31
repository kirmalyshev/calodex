// The browser's drain meets the same typed-turn order as the phone's (#4650): the live composer's
// round trip and the meal-update queue's note jobs are inputs to the one shared predicate, and the
// composition with the per-meal hold (#4361) is exercised here as CODE, not grepped as source.
// `queue.ts` and `shell.ts` themselves need the DOM bun does not carry; what they hand in is this.
import { describe, expect, it } from "bun:test";
import { expireKeptTurns, finishLiveSend, noteLiveSend, outboxOrder, outboxWaits, holdWhileUpdating, type WebQueued } from "../outbox.ts";

describe("the web outbox's typed-turn order (#4650)", () => {
  const text = (capturedAt: string, focusMealId?: string, id = "typed") => ({
    id, kind: "text" as const, capturedAt, ...(focusMealId === undefined ? {} : { focusMealId }),
  });
  const noteJob = (capturedAt: string, state: "reading" | "waiting" | "done", absent = false) => ({
    capturedAt, state, update: { kind: "note" as const }, ...(absent ? { absent: true } : {}),
  });
  // The ordering fixtures are September 2026; ask the predicate as of that afternoon, so its new
  // replay-memory expiry does not read them as months old.
  const waits = (entry: Parameters<typeof outboxWaits>[0]) => outboxWaits(entry, Date.parse("2026-09-17T08:12:00.000Z"));

  it("holds typed text behind the composer's live round trip, and lets a photo go", () => {
    outboxOrder.setComposerInFlight(true);
    try {
      expect(waits(text("2026-09-17T08:11:00.000Z"))).toBe(true);
      expect(waits({ id: "photo", kind: "photo", capturedAt: "2026-09-17T08:11:00.000Z" })).toBe(false);
    } finally {
      outboxOrder.setComposerInFlight(false);
    }
  });

  it("holds only the text said after a live note job, by the instant rather than the string", () => {
    outboxOrder.setJobs([noteJob("2026-09-17T08:10:00Z", "reading")]);
    expect(waits(text("2026-09-17T08:10:00.500Z"))).toBe(true);
    expect(waits(text("2026-09-17T08:09:00.000Z"))).toBe(false);
    outboxOrder.setJobs([]);
    expect(waits(text("2026-09-17T08:10:00.500Z"))).toBe(false);
  });

  it("a note the server never saw (absent) holds nothing", () => {
    outboxOrder.setJobs([noteJob("2026-09-17T08:10:00.000Z", "waiting", true)]);
    expect(waits(text("2026-09-17T08:11:00.000Z"))).toBe(false);
    outboxOrder.setJobs([]);
  });

  it("a kept correction still waits while its own meal updates, beside the typed-turn order", () => {
    holdWhileUpdating((mealId) => mealId === "m1", async () => {});
    try {
      expect(waits(text("2026-09-17T08:11:00.000Z", "m1"))).toBe(true);
      expect(waits(text("2026-09-17T08:11:00.000Z", "m2"))).toBe(false);
      expect(waits(text("2026-09-17T08:11:00.000Z"))).toBe(false);
    } finally {
      holdWhileUpdating(() => false, async () => {});
    }
  });

  it("says whether the composer is out, so a flush can skip the jobs reread it could not use", () => {
    expect(outboxOrder.composerInFlight()).toBe(false);
    outboxOrder.setComposerInFlight(true);
    expect(outboxOrder.composerInFlight()).toBe(true);
    outboxOrder.setComposerInFlight(false);
    expect(outboxOrder.composerInFlight()).toBe(false);
  });

  it("the entry a live composer send owns waits in the drain until that send settles", () => {
    noteLiveSend("live-turn");
    try {
      expect(waits(text("2026-09-17T08:11:00.000Z", undefined, "live-turn"))).toBe(true);
      expect(waits({ id: "live-turn", kind: "photo", capturedAt: "2026-09-17T08:11:00.000Z" })).toBe(true);
      expect(waits(text("2026-09-17T08:11:00.000Z", undefined, "another-turn"))).toBe(false);
    } finally {
      finishLiveSend("live-turn");
    }
    expect(waits(text("2026-09-17T08:11:00.000Z", undefined, "live-turn"))).toBe(false);
  });
});

describe("a kept turn older than the server's replay memory", () => {
  const entry = (id: string, capturedAt: string, held?: WebQueued["held"]): WebQueued => ({
    id, userId: "u1", kind: "text", text: id, photos: [], capturedAt, ...(held ? { held } : {}),
  });

  it("is held as the unknown it now is, and never sent on its own; a fresh one still goes", async () => {
    const now = Date.parse("2026-09-18T08:00:00.000Z");
    const old = entry("old", "2026-09-17T07:59:59.000Z");
    const fresh = entry("fresh", "2026-09-17T08:00:01.000Z");
    const already = entry("already", "2026-09-17T07:00:00.000Z", { kind: "cap-exceeded", scope: "user" });
    const held: [string, unknown][] = [];
    const box = {
      entries: [old, fresh, already],
      hold: async (id: string, failure: unknown) => { held.push([id, failure]); return undefined; },
    };
    await expireKeptTurns(box, now);
    expect(held).toEqual([["old", { kind: "outcome-unknown" }]]);
    expect(outboxWaits(old, now)).toBe(true);
    expect(outboxWaits(fresh, now)).toBe(false);
  });
});
