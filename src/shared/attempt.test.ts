import { expect, test } from "bun:test";
import { answeredTurn, attemptIds, followAgain, landedMealOfUnknown } from "./attempt.ts";

test("an unknown outcome landed only when the server names its meal by job id", () => {
  expect(landedMealOfUnknown({ kind: "outcome-unknown", why: "error", mealId: "m1" })).toBe("m1");
  expect(landedMealOfUnknown({ kind: "outcome-unknown", why: "timeout" })).toBeNull();
  expect(landedMealOfUnknown({ kind: "outcome-unknown", mealId: "" })).toBeNull();
  expect(landedMealOfUnknown({ kind: "analysis-failed", mealId: "m1" })).toBeNull();
});

test("a failed follow is asked again on a 5xx or a 429 only", () => {
  for (const s of [429, 500, 502, 503]) expect(followAgain(s)).toBe(true);
  for (const s of [400, 401, 404]) expect(followAgain(s)).toBe(false);
});

test("a refusal of ours answers the turn; an edge failure or `internal` does not", () => {
  expect(answeredTurn(402, "subscription-required")).toBe(true);
  expect(answeredTurn(503, "provider-down")).toBe(true);
  expect(answeredTurn(400)).toBe(true);
  expect(answeredTurn(409, "outcome-unknown")).toBe(true);
  expect(answeredTurn(500, "internal")).toBe(false);
  expect(answeredTurn(502)).toBe(false);
  expect(answeredTurn(429)).toBe(false);
});

test("one intended write keeps its id until it is settled", () => {
  let n = 0;
  const ids = attemptIds(() => `id${++n}`);
  const first = ids.current();
  expect(ids.current()).toBe(first);
  ids.settled();
  expect(ids.current().clientId).toBe("id2");
});
