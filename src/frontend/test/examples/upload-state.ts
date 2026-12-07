// The reference for AGENTS.md "Explicit state machines"; docs/state-machines.md explains it.
// No product code imports it: its tests keep it true.

/** One value. Data that exists in one state is a field of that variant and of no other. */
export type UploadState =
  // `last` is the newest attempt ever started (0: none), so a dismissal cannot make an old id new again.
  | { kind: "idle"; last: number }
  | { kind: "reading"; attempt: number }
  | { kind: "logged"; attempt: number; mealId: string }
  | { kind: "failed"; attempt: number; reason: string };

export type UploadEvent =
  | { type: "picked"; attempt: number }
  | { type: "answered"; attempt: number; mealId: string }
  | { type: "broke"; attempt: number; reason: string }
  | { type: "retried"; attempt: number }
  | { type: "dismissed" };

type Table = {
  [K in UploadState["kind"]]: {
    [T in UploadEvent["type"]]?: (
      state: Extract<UploadState, { kind: K }>,
      event: Extract<UploadEvent, { type: T }>,
    ) => UploadState;
  };
};

/** Every legal move. A pair that is not here is refused. */
export const UPLOAD_TRANSITIONS: Table = {
  idle: {
    picked: (s, e) => (e.attempt > s.last ? { kind: "reading", attempt: e.attempt } : s),
  },
  reading: {
    // An answer to an older attempt is refused: it must not settle the one now running.
    answered: (s, e) => (e.attempt === s.attempt ? { kind: "logged", attempt: s.attempt, mealId: e.mealId } : s),
    broke: (s, e) => (e.attempt === s.attempt ? { kind: "failed", attempt: s.attempt, reason: e.reason } : s),
    dismissed: (s) => ({ kind: "idle", last: s.attempt }),
  },
  logged: {
    dismissed: (s) => ({ kind: "idle", last: s.attempt }),
  },
  failed: {
    retried: (s, e) => (e.attempt > s.attempt ? { kind: "reading", attempt: e.attempt } : s),
    dismissed: (s) => ({ kind: "idle", last: s.attempt }),
  },
};

/** Pure: no request, no timer, no DOM. A refused event returns the SAME object, so a caller can tell. */
export function uploadReduce(state: UploadState, event: UploadEvent): UploadState {
  // The one cast: TypeScript cannot correlate the row with the column; `Table` checked both above.
  const move = UPLOAD_TRANSITIONS[state.kind][event.type] as
    | ((state: UploadState, event: UploadEvent) => UploadState)
    | undefined;
  return move ? move(state, event) : state;
}
