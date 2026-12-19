// The photo queue's states and the ONE table of moves between them (#4625, #4611 step 2).
// Both clients hold a queued job in one `state` value and change it only through `move`.
// Every row is a write one client makes today; a move that looks wrong stays a row and gets its own issue.
// Transport, storage and UI stay in each client. This decides nothing but whether a move is listed.

export const PHOTO_QUEUE_STATES = ["reading", "waiting", "unsent", "question", "refused", "failed", "done"] as const;
export type PhotoQueueState = (typeof PHOTO_QUEUE_STATES)[number];

/** `new` is where a job starts: a client creates the row in that state rather than moving it. */
export const PHOTO_QUEUE_MOVES: Readonly<Record<PhotoQueueState | "new", readonly PhotoQueueState[]>> = {
  // Creation, not moves: a client starts a row here. restoreSaved (phone) also starts persisted rows as failed, unsent or refused.
  new: ["reading", "waiting", "failed", "unsent", "refused"],
  reading: ["reading", "waiting", "unsent", "question", "refused", "failed", "done"],
  waiting: ["reading", "failed"],
  unsent: ["reading", "failed"],
  failed: ["reading"],
  refused: ["reading"],
  question: [],
  done: [],
};

export function canMove(from: PhotoQueueState | "new", to: PhotoQueueState): boolean {
  return PHOTO_QUEUE_MOVES[from].includes(to);
}

/** Moves the job to `to` if the table lists the move. A refused move changes nothing and returns false. */
export function move(job: { state: PhotoQueueState }, to: PhotoQueueState): boolean {
  if (!canMove(job.state, to)) return false;
  job.state = to;
  return true;
}
