import { expect, test } from "bun:test";
import { rollDay } from "../day-roll.ts";

test("midnight moves today, and the screen that was looking at it", () => {
  expect(rollDay({ today: "2026-12-20", viewing: "2026-12-20" }, "2026-12-21")).toEqual({ today: "2026-12-21", viewing: "2026-12-21" });
  expect(rollDay({ today: "2026-12-20", viewing: "2026-12-18" }, "2026-12-21")).toEqual({ today: "2026-12-21", viewing: "2026-12-18" });
  const at = { today: "2026-12-20", viewing: "2026-12-18" };
  expect(rollDay(at, "2026-12-20")).toBe(at);
});
