import { expect, test } from "bun:test";
import { sortPicked } from "../attach.ts";

const f = (name: string, type: string) => ({ name, type });

test("every picked file is taken or refused, none dropped", () => {
  const files = [f("a.jpg", "image/jpeg"), f("b.heic", "image/heic"), f("c.png", "image/png"), f("d", ""), f("e.webp", "image/webp")];
  const { take, refused } = sortPicked(files, 2);
  expect(take.map((x) => x.name)).toEqual(["a.jpg", "c.png"]);
  expect(refused.map((r) => [r.file.name, r.why])).toEqual([["b.heic", "kind"], ["d", "kind"], ["e.webp", "count"]]);
});

test("no room takes nothing, and a wrong kind is still said to be the wrong kind", () => {
  expect(sortPicked([f("a.jpg", "image/jpeg"), f("b.pdf", "application/pdf")], -1).refused.map((r) => r.why)).toEqual(["count", "kind"]);
});
