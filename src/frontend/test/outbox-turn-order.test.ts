// The browser's drain meets the same typed-turn order as the phone's (#4650): the live composer's
// round trip and the meal-update queue's note jobs are inputs to the one shared predicate, and the
// composition with the per-meal hold (#4361) is exercised here as CODE, not grepped as source.
// `queue.ts` and `shell.ts` themselves need the DOM bun does not carry; what they hand in is this.
import { describe, expect, it } from "bun:test";
import { finishLiveSend, noteLiveSend, outboxOrder, outboxWaits, holdWhileUpdating, type WebQueued } from "../outbox.ts";
import { createOutbox } from "../../shared/outbox.ts";

describe("the web outbox's typed-turn order (#4650)", () => {
  const text = (capturedAt: string, focusMealId?: string, id = "typed") => ({
    id, kind: "text" as const, capturedAt, ...(focusMealId === undefined ? {} : { focusMealId }),
  });
  const noteJob = (capturedAt: string, state: "reading" | "waiting" | "done", absent = false) => ({
    capturedAt, state, update: { kind: "note" as const }, ...(absent ? { absent: true } : {}),
  });
  const waits = (entry: Parameters<typeof outboxWaits>[0]) => outboxWaits(entry);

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

describe("a kept turn captured days ago, never sent", () => {
  it("goes out on the drain by itself, once — the server answers its replay, whenever it arrives", async () => {
    // The server never forgets a turn's ID: the claim row stays after the answer is swept, so a
    // replay is answered the unknown rather than run again — age alone is no reason to hold a turn.
    const old: WebQueued = {
      id: "two-days", userId: "u1", kind: "text", text: "two boiled eggs", photos: [],
      capturedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
    };
    const disk: WebQueued[] = [structuredClone(old)];
    const sent: string[] = [];
    const box = createOutbox<File>({
      load: async () => structuredClone(disk),
      save: async (entries) => { disk.splice(0, disk.length, ...structuredClone(entries)); },
      send: (entry) => { sent.push(entry.id); return Promise.resolve({ kind: "logged" }); },
      waits: outboxWaits,
      failureOf: () => ({ kind: "offline" }),
      release: () => {},
      uid: () => "minted",
    });
    await box.ready;
    await box.drain("u1");
    expect(sent).toEqual(["two-days"]);
    expect(disk).toEqual([]);
  });
});
