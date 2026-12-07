import { describe, expect, test } from "bun:test";
import { uploadReduce, type UploadEvent, type UploadState } from "./upload-state.ts";

// A `Record` per union, so a new state or event without a sample fails `typecheck`.
const STATES: Record<UploadState["kind"], UploadState> = {
  idle: { kind: "idle", last: 0 },
  reading: { kind: "reading", attempt: 1 },
  logged: { kind: "logged", attempt: 1, mealId: "m1" },
  failed: { kind: "failed", attempt: 1, reason: "offline" },
};

const EVENTS: Record<UploadEvent["type"], UploadEvent> = {
  picked: { type: "picked", attempt: 1 },
  answered: { type: "answered", attempt: 1, mealId: "m1" },
  broke: { type: "broke", attempt: 1, reason: "offline" },
  retried: { type: "retried", attempt: 2 },
  dismissed: { type: "dismissed" },
};

const DISMISSED: UploadState = { kind: "idle", last: 1 };

// The legal moves, written out a second time: a move added to the table alone fails here.
const LEGAL: Record<string, UploadState> = {
  "idle picked": STATES.reading,
  "reading answered": STATES.logged,
  "reading broke": STATES.failed,
  "reading dismissed": DISMISSED,
  "logged dismissed": DISMISSED,
  "failed retried": { kind: "reading", attempt: 2 },
  "failed dismissed": DISMISSED,
};

describe("every state against every event", () => {
  for (const state of Object.values(STATES)) {
    for (const event of Object.values(EVENTS)) {
      const pair = `${state.kind} ${event.type}`;
      const next = LEGAL[pair];
      test(`${pair}: ${next ? `becomes ${next.kind}` : "refused"}`, () => {
        if (next) expect(uploadReduce(state, event)).toEqual(next);
        else expect(uploadReduce(state, event)).toBe(state);
      });
    }
  }
});

describe("a late event of an older attempt is refused", () => {
  const second: UploadState = { kind: "reading", attempt: 2 };

  test("its answer does not settle the newer attempt", () => {
    expect(uploadReduce(second, EVENTS.answered)).toBe(second);
  });

  test("its failure does not fail the newer attempt", () => {
    expect(uploadReduce(second, EVENTS.broke)).toBe(second);
  });

  const failed: UploadState = { kind: "failed", attempt: 2, reason: "offline" };

  for (const attempt of [1, 2]) {
    test(`retry ${attempt} after attempt 2 failed is refused`, () => {
      expect(uploadReduce(failed, { type: "retried", attempt })).toBe(failed);
    });
  }

  test("a dismissal does not make an old attempt new again", () => {
    const idle = uploadReduce(failed, { type: "dismissed" });
    for (const attempt of [1, 2]) expect(uploadReduce(idle, { type: "picked", attempt })).toBe(idle);
    expect(uploadReduce(idle, { type: "picked", attempt: 3 })).toEqual({ kind: "reading", attempt: 3 });
  });
});
