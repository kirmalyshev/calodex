// The browser's drain meets the same typed-turn order as the phone's (#4650): the live composer's
// round trip and the meal-update queue's note jobs are inputs to the one shared predicate, and the
// composition with the per-meal hold (#4361) is exercised here as CODE, not grepped as source.
// `queue.ts` and `shell.ts` themselves need the DOM bun does not carry; what they hand in is this.
import { describe, expect, it } from "bun:test";
import { holdWhileUpdating, outboxOrder, outboxWaits } from "../outbox.ts";

describe("the web outbox's typed-turn order (#4650)", () => {
  const text = (capturedAt: string, focusMealId?: string) => ({
    kind: "text" as const, capturedAt, ...(focusMealId === undefined ? {} : { focusMealId }),
  });
  const noteJob = (capturedAt: string, state: "reading" | "waiting" | "done", absent = false) => ({
    capturedAt, state, update: { kind: "note" as const }, ...(absent ? { absent: true } : {}),
  });

  it("holds typed text behind the composer's live round trip, and lets a photo go", () => {
    outboxOrder.setComposerInFlight(true);
    try {
      expect(outboxWaits(text("2026-09-17T08:11:00.000Z"))).toBe(true);
      expect(outboxWaits({ kind: "photo", capturedAt: "2026-09-17T08:11:00.000Z" })).toBe(false);
    } finally {
      outboxOrder.setComposerInFlight(false);
    }
  });

  it("holds only the text said after a live note job, by the instant rather than the string", () => {
    outboxOrder.setJobs([noteJob("2026-09-17T08:10:00Z", "reading")]);
    expect(outboxWaits(text("2026-09-17T08:10:00.500Z"))).toBe(true);
    expect(outboxWaits(text("2026-09-17T08:09:00.000Z"))).toBe(false);
    outboxOrder.setJobs([]);
    expect(outboxWaits(text("2026-09-17T08:10:00.500Z"))).toBe(false);
  });

  it("a note the server never saw (absent) holds nothing", () => {
    outboxOrder.setJobs([noteJob("2026-09-17T08:10:00.000Z", "waiting", true)]);
    expect(outboxWaits(text("2026-09-17T08:11:00.000Z"))).toBe(false);
    outboxOrder.setJobs([]);
  });

  it("a kept correction still waits while its own meal updates, beside the typed-turn order", () => {
    holdWhileUpdating((mealId) => mealId === "m1", async () => {});
    try {
      expect(outboxWaits(text("2026-09-17T08:11:00.000Z", "m1"))).toBe(true);
      expect(outboxWaits(text("2026-09-17T08:11:00.000Z", "m2"))).toBe(false);
      expect(outboxWaits(text("2026-09-17T08:11:00.000Z"))).toBe(false);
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
});
