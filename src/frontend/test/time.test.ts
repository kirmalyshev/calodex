import { expect, test } from "bun:test";

const load = (name: string) => import(`../${name}.ts`);

test("a meal's time is the account's zone, not the browser's", async () => {
  const { timeFmt } = await load("shell");
  expect(timeFmt(new Date("2026-12-21T17:05:00Z"), "Asia/Tokyo")).toBe("02:05");
  expect(timeFmt(new Date("2026-12-21T17:05:00Z"), "Europe/Berlin")).toBe("18:05");
});
