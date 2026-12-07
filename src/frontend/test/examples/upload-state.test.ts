import { describe, expect, test } from "bun:test";
import { uploadReduce, type UploadEvent, type UploadState } from "./upload-state.ts";

// A `Record` per union, so a new state or event without a sample fails `typecheck`.
const STATES: Record<UploadState["kind"], UploadState> = {
  idle: { kind: "idle" },
  reading: { kind: "reading", attempt: 1 },
  logged: { kind: "logged", mealId: "m1" },
  failed: { kind: "failed", attempt: 1, reason: "offline" },
};

const EVENTS: Record<UploadEvent["type"], UploadEvent> = {
  picked: { type: "picked", attempt: 1 },
  answered: { type: "answered", attempt: 1, mealId: "m1" },
  broke: { type: "broke", attempt: 1, reason: "offline" },
  retried: { type: "retried", attempt: 2 },
  dismissed: { type: "dismissed" },
};

// The legal moves, written out a second time: a move added to the table alone fails here.
const LEGAL: Record<string, UploadState> = {
  "idle picked": STATES.reading,
  "reading answered": STATES.logged,
  "reading broke": STATES.failed,
  "reading dismissed": STATES.idle,
  "logged dismissed": STATES.idle,
  "failed retried": { kind: "reading", attempt: 2 },
  "failed dismissed": STATES.idle,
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

  test("a retry that is not newer is refused", () => {
    expect(uploadReduce(STATES.failed, { type: "retried", attempt: 1 })).toBe(STATES.failed);
  });
});
