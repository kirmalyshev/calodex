// What the composer points at: one value, one table (docs/state-machines.md).
import { describe, expect, test } from "bun:test";
import type { MealRecord } from "@eait/shared";
import { NO_PIN, movePin, type Pin } from "../chat-pin.ts";

const meal = { id: "m1" } as MealRecord;
const reply = { to: "reply", lineId: "l1", role: "assistant", text: "Skyr." } as const;

describe("the composer's pin", () => {
  test("a reply, a correction and an edit each replace one another, and close back to none", () => {
    const replying = movePin(NO_PIN, reply);
    expect(replying).toEqual({ state: "reply", lineId: "l1", role: "assistant", text: "Skyr." });
    const correcting = movePin(replying, { to: "correct", meal });
    expect(correcting).toEqual({ state: "correct", meal });
    expect(movePin(correcting, { to: "none" })).toBe(NO_PIN);
  });

  test("closing nothing is not a move", () => {
    expect(movePin(NO_PIN, { to: "none" })).toBe(NO_PIN);
  });

  test("an edit keeps the draft that was in the field, also when another line is edited over it", () => {
    const first: Pin = movePin(NO_PIN, { to: "edit", lineId: "l1", text: "one egg", draft: "half typed" });
    expect(first).toEqual({ state: "edit", lineId: "l1", text: "one egg", stash: "half typed" });
    const second = movePin(first, { to: "edit", lineId: "l2", text: "two eggs", draft: "one egg, changed" });
    expect(second).toEqual({ state: "edit", lineId: "l2", text: "two eggs", stash: "half typed" });
  });
});
