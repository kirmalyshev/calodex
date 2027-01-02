import { afterAll, expect, test } from "bun:test";
import { arrive } from "../chat-motion.ts";

const was = Reflect.get(globalThis, "matchMedia");
Reflect.set(globalThis, "matchMedia", () => ({ matches: false }));
afterAll(() => { Reflect.set(globalThis, "matchMedia", was); });

/** A row as `arrive` sees one: it records how long its entrance was told to wait. */
function row() {
  const waits: number[] = [];
  const node = {
    querySelector: () => null,
    getBoundingClientRect: () => ({ right: 300, bottom: 500, width: 200, height: 40 }),
    animate: (_: unknown, o: { delay?: number }) => { waits.push(o.delay ?? 0); },
  };
  return { li: node as unknown as Parameters<typeof arrive>[0], waits };
}

test("an answer that is there at once waits until her words have landed", () => {
  const before = row(), mine = row(), theirs = row();
  arrive(before.li);
  arrive(mine.li, { right: 320, bottom: 700, width: 240, height: 40 } as Parameters<typeof arrive>[1]);
  arrive(theirs.li);
  expect(before.waits).toEqual([0]);
  expect(theirs.waits[0]).toBeGreaterThan(200);
});
