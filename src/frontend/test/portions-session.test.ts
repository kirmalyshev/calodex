import { expect, it } from "bun:test";
import type { MealRecord } from "../../shared/types.ts";
import { portionsSession } from "../portions-session.ts";

const meal = (portions?: number, id = "m") => ({ id, ...(portions ? { portions: { count: portions } } : {}) }) as unknown as MealRecord;

it("quick taps are one write of where they ended (#4537)", async () => {
  const writes: number[] = [];
  const s = portionsSession((_m, n) => writes.push(n), 5);
  for (let i = 0; i < 4; i++) s.step(meal(), 1);
  s.step(meal(), -1);
  expect(s.shown(meal(), false)).toBe(4);
  expect(writes).toEqual([]);
  await Bun.sleep(15);
  expect(writes).toEqual([4]);
  expect(s.shown(meal(), true)).toBe(4);
  expect(s.shown(meal(4), false)).toBe(4);
  s.step(meal(4), 1);
  await Bun.sleep(15);
  expect(writes).toEqual([4, 5]);
  // It did not land: the stored count is drawn again.
  expect(s.shown(meal(4), false)).toBe(4);
});

it("leaving the screen sends the burst, and tapping back to the stored count sends nothing", async () => {
  const writes: number[] = [];
  const s = portionsSession((_m, n) => writes.push(n), 1000);
  s.step(meal(2), 1);
  dispatchEvent(new Event("hashchange"));
  expect(writes).toEqual([3]);
  expect(s.shown(meal(3), false)).toBe(3);
  s.step(meal(3), 1);
  s.step(meal(3), -1);
  dispatchEvent(new Event("pagehide"));
  expect(writes).toEqual([3]);
});
