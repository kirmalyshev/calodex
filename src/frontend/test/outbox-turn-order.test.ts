// The browser's drain meets the same typed-turn order as the phone's (#4650): the live composer's
// round trip and the meal-update queue's note jobs are inputs to the one shared predicate.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const outbox = readFileSync(join(import.meta.dir, "..", "outbox.ts"), "utf8");
const queue = readFileSync(join(import.meta.dir, "..", "queue.ts"), "utf8");
const shell = readFileSync(join(import.meta.dir, "..", "shell.ts"), "utf8");

describe("the web outbox's typed-turn order (#4650)", () => {
  it("the drain asks the shared order, beside the older meal-update hold", () => {
    expect(outbox).toContain("export const outboxOrder = createOutboxOrder();");
    expect(outbox).toContain("waits: (entry) => outboxOrder.waits(entry) || (entry.focusMealId !== undefined && mealBusy(entry.focusMealId)),");
  });

  it("the queue hands its whole job list to the order on every change", () => {
    expect(queue).toContain("outboxOrder.setJobs(jobs);");
  });

  it("a live takeTurn is an input, and a lifted hold asks the flush again", () => {
    expect(shell).toContain("outboxOrder.setComposerInFlight(true);");
    expect(shell).toContain("outboxOrder.setComposerInFlight(false);");
    expect(shell).toContain("if (err instanceof Unauthenticated) { outstanding = null; outboxOrder.setComposerInFlight(false); await render(); return; }");
    expect(shell).toContain("outboxOrder.subscribe(() => { void flush(); });");
  });
});
