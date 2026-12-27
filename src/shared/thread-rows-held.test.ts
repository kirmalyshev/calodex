// A message the server holds for an account without access: what the thread draws for it.
import { describe, expect, it } from "bun:test";
import type { ChatEntry } from "./contract.ts";
import { fromHistory, threadRows } from "./thread-rows.ts";

const line = (held?: "waiting" | "failed"): ChatEntry => ({
  id: "m1", seq: 1, ts: "2026-05-01T10:00:00.000Z", role: "user", kind: "text",
  text: "two eggs", clientId: "c1", pendingId: null, ...(held ? { held } : {}),
});
const state = (held?: "waiting" | "failed") => {
  const row = threadRows(fromHistory([line(held)]))[0]!;
  return row.kind === "me" ? row.state : null;
};

describe("a held message in the thread", () => {
  it("is a plain message while it waits", () => expect(state("waiting")).toBe("ok"));
  it("is a failed send when its turn ended without an answer", () => expect(state("failed")).toBe("failed"));
});

describe("what a client needs to act on a held line", () => {
  it("carries which state it is in and when it was written", () => {
    expect(fromHistory([line("waiting")])[0]).toMatchObject({ held: "waiting", at: "2026-05-01T10:00:00.000Z" });
    expect(fromHistory([line("failed")])[0]).toMatchObject({ held: "failed", at: "2026-05-01T10:00:00.000Z" });
    expect(fromHistory([line()])[0]).not.toHaveProperty("held");
  });
});
