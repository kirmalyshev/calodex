import { describe, expect, test } from "bun:test";
import { moveDelivery, TICKS, tickOfLine, tickOfQueued, type Delivery, type Tick } from "./ticks.ts";

// written out a second time on purpose (docs/state-machines.md)
const LEGAL: readonly (readonly [Tick, Tick])[] = [
  ["sending", "sent"], ["sending", "delivered"], ["sending", "failed"],
  ["sent", "delivered"], ["sent", "failed"], ["sent", "sending"],
  ["delivered", "failed"],
  ["failed", "sending"],
];

describe("chat ticks", () => {
  test("every pair: the listed moves happen, every other is refused", () => {
    for (const from of TICKS) {
      for (const to of TICKS) {
        const now: Delivery = { state: from, attempt: "a" };
        const next = moveDelivery(now, { to, attempt: "a" });
        const legal = LEGAL.some(([f, t]) => f === from && t === to);
        expect([from, to, next.state, next === now]).toEqual([from, to, legal ? to : from, !legal]);
      }
    }
  });

  test("a late answer of an older attempt is refused", () => {
    const second: Delivery = { state: "sent", attempt: "b" };
    for (const to of TICKS) expect(moveDelivery(second, { to, attempt: "a" })).toBe(second);
  });

  test("only a resend of a failed message takes a new attempt", () => {
    expect(moveDelivery({ state: "failed", attempt: "a" }, { to: "sending", attempt: "b" })).toEqual({ state: "sending", attempt: "b" });
    const inFlight: Delivery = { state: "sent", attempt: "a" };
    expect(moveDelivery(inFlight, { to: "sending", attempt: "b" })).toBe(inFlight);
  });

  test("a kept turn reads clock, one tick or the red mark", () => {
    expect(tickOfQueued({ id: "a" }, null)).toBe("sending");
    expect(tickOfQueued({ id: "a" }, "b")).toBe("sending");
    expect(tickOfQueued({ id: "a" }, "a")).toBe("sent");
    expect(tickOfQueued({ id: "a", held: { kind: "text-limit" } }, null)).toBe("failed");
  });

  test("a line the thread gives back has arrived, unless its turn failed", () => {
    expect(tickOfLine({})).toBe("delivered");
    expect(tickOfLine({ held: "waiting" })).toBe("delivered");
    expect(tickOfLine({ held: "failed" })).toBe("failed");
  });
});
