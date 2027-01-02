// The phone draws a reply from its thread model, so the model carries the quoted line.
import { expect, test } from "bun:test";
import type { ChatEntry } from "./contract.ts";
import { fromHistory, reconcilePage } from "./thread.ts";

const line = (quote?: ChatEntry extends infer E ? E extends { quote?: infer Q } ? Q : never : never): ChatEntry =>
  ({ id: "s1", seq: 1, ts: "2026-08-25T12:00:00.000Z", role: "user", kind: "text", text: "why so?", clientId: null, pendingId: null, ...(quote ? { quote } : {}) }) as ChatEntry;

test("a stored reply keeps the line it answers; a plain line has none", () => {
  const quote = { lineId: "a", role: "assistant" as const, text: "Butter fits." };
  expect(fromHistory([line(quote)])[0]).toMatchObject({ role: "user", quote });
  expect(fromHistory([line()])[0]).not.toHaveProperty("quote");
});

test("a page where the quoted line is gone is a change, so the reply drops its words", () => {
  const quoted = line({ lineId: "a", role: "assistant", text: "Butter fits." });
  const shown = fromHistory([quoted]);
  expect(reconcilePage([line()], shown, new Set(), false).changed).toBe(true);
  expect(reconcilePage([quoted], shown, new Set(), false).changed).toBe(false);
});
