import { describe, expect, test } from "bun:test";
import { PHOTO_QUEUE_MOVES, PHOTO_QUEUE_STATES, canMove, move, type PhotoQueueState } from "./photo-queue.ts";

// Every write either client makes to a queued job's state today (#4625, #4611 step 2).
// `new` is the row a client creates; the rest are moves. Phone sites: `src/mobile/lib/photo-queue.ts`.
// Web sites: `src/platform/src/frontend/queue.ts`. Part 1 pins the web sites; the phone's join in part 2.
type From = "new" | PhotoQueueState;
const WRITE_SITES: [string, From, PhotoQueueState][] = [
  // web
  ["web: enqueue photo", "new", "reading"],
  ["web: enqueue update", "new", "reading"],
  ["web: restore a job the server runs", "new", "reading"],
  ["web: restore a listed waiting job", "waiting", "reading"],
  ["web: POST threw, no answer", "reading", "waiting"],
  ["web: back online", "waiting", "reading"],
  ["web: update settled failed", "reading", "failed"],
  ["web: update settled refused", "reading", "refused"],
  ["web: photo answered a question", "reading", "question"],
  ["web: photo settled failed", "reading", "failed"],
  ["web: photo settled refused", "reading", "refused"],
  ["web: Try again (failed)", "failed", "reading"],
  ["web: Try again (refused)", "refused", "reading"],
  // phone
  ["phone: enqueue photo or update", "new", "reading"],
  ["phone: restore a waiting correction", "new", "waiting"],
  ["phone: restore a running job", "new", "reading"],
  // restoreSaved (src/mobile/lib/photo-queue.ts) creates the persisted rows in their saved state, not in reading.
  ["phone: restoreSaved a failed row", "new", "failed"],
  ["phone: restoreSaved an unsent row", "new", "unsent"],
  ["phone: restoreSaved a refused row", "new", "refused"],
  ["phone: resend a waiting job", "waiting", "reading"],
  ["phone: resend an unsent photo", "unsent", "reading"],
  ["phone: automatic retry or follow", "reading", "reading"],
  ["phone: correction without a body", "waiting", "failed"],
  ["phone: correction without a body (unsent)", "unsent", "failed"],
  ["phone: correction send threw, queued", "reading", "waiting"],
  ["phone: send threw, kept in outbox", "reading", "unsent"],
  ["phone: send threw, not queueable", "reading", "failed"],
  ["phone: correction landed", "reading", "done"],
  ["phone: photo answered a question", "reading", "question"],
  ["phone: settled failed", "reading", "failed"],
  ["phone: settled refused", "reading", "refused"],
  ["phone: Try again", "failed", "reading"],
  ["phone: Try again (refused)", "refused", "reading"],
];

describe("photo queue states", () => {
  test("every state a client writes is one state of the union", () => {
    for (const [, from, to] of WRITE_SITES) {
      expect(from === "new" || PHOTO_QUEUE_STATES.includes(from)).toBe(true);
      expect(PHOTO_QUEUE_STATES.includes(to)).toBe(true);
    }
  });

  test("every write site today is a row of the table", () => {
    for (const [site, from, to] of WRITE_SITES) {
      expect({ site, legal: canMove(from, to) }).toEqual({ site, legal: true });
    }
  });

  test("every row of the table is written by some site today (no speculative rows)", () => {
    const rows = Object.entries(PHOTO_QUEUE_MOVES).flatMap(([from, tos]) => tos.map((to) => `${from}->${to}`)).sort();
    const sites = [...new Set(WRITE_SITES.map(([, from, to]) => `${from}->${to}`))].sort();
    expect(rows).toEqual(sites);
  });

  test("a move the table does not list is refused and leaves the job as it was", () => {
    const job = { state: "question" as PhotoQueueState };
    expect(canMove("question", "reading")).toBe(false);
    expect(canMove("done", "reading")).toBe(false);
    expect(canMove("refused", "done")).toBe(false);
    expect(canMove("waiting", "question")).toBe(false);
    expect(move(job, "reading")).toBe(false);
    expect(job.state).toBe("question");
  });

  test("a listed move is applied", () => {
    const job = { state: "failed" as PhotoQueueState };
    expect(move(job, "reading")).toBe(true);
    expect(job.state).toBe("reading");
  });
});
