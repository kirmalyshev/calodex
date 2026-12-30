import { describe, expect, test } from "bun:test";
import { orderThread, type Kept } from "./thread-order.ts";

type Row = { id: string; mine: boolean; at: number };
const me = (id: string, at: number): Row => ({ id, mine: true, at });
const them = (id: string, at: number): Row => ({ id, mine: false, at });
const held = (id: string, at: number, after?: string): Kept<Row> => ({ rows: [me(id, at)], at, sending: false, ...(after ? { after } : {}) });
const going = (id: string, at: number): Kept<Row> => ({ rows: [me(id, at)], at, sending: true });
const ids = (thread: Row[], kept: Kept<Row>[]) =>
  orderThread(thread, kept, { id: (r) => r.id, at: (r) => r.at, mine: (r) => r.mine }).map((r) => r.id);

describe("orderThread", () => {
  test("late answers in reserved positions do not move a kept turn above an older question", () => {
    expect(ids([me("a", 10), them("reply-a", 500), me("b", 50), them("reply-b", 501)], [held("c", 60)]))
      .toEqual(["a", "reply-a", "b", "reply-b", "c"]);
  });
  test("a photo not logged yesterday stands at its own time, not under today's message", () => {
    expect(ids([me("m1", 10), them("a1", 11), me("m2", 50), them("card", 51)], [held("photo", 20)]))
      .toEqual(["m1", "a1", "photo", "m2", "card"]);
  });
  test("what is being sent stands last, whatever its time, and after everything kept", () => {
    expect(ids([me("m1", 10), them("a1", 90)], [going("now", 60), held("photo", 95)])).toEqual(["m1", "a1", "photo", "now"]);
  });
  test("the stored line takes the sent one's place", () => {
    const before = ids([me("m1", 10)], [held("photo", 20), going("s", 60)]);
    const after = ids([me("m1", 10), me("s", 75)], [held("photo", 20)]);
    expect(after).toEqual(before);
  });
  test("a kept turn never comes between a message and its answer", () => {
    expect(ids([me("m1", 10), them("a1", 30), them("a2", 31), me("m2", 50)], [held("photo", 20)]))
      .toEqual(["m1", "a1", "a2", "photo", "m2"]);
  });
  test("kept turns keep the order they were said in, ties included", () => {
    expect(ids([me("m1", 10), me("m2", 50)], [held("b", 30), held("a", 20), held("c", 30)])).toEqual(["m1", "a", "b", "c", "m2"]);
  });
  test("older than every loaded page: first, and it moves into place when its page is loaded", () => {
    expect(ids([me("m3", 50)], [held("photo", 20)])).toEqual(["photo", "m3"]);
    expect(ids([me("m1", 10), me("m2", 30), me("m3", 50)], [held("photo", 20)])).toEqual(["m1", "photo", "m2", "m3"]);
  });
  test("two accounts merged, times out of order: the newer message still stands below", () => {
    expect(ids([me("a1", 10), me("b1", 40), me("a2", 15), me("new", 60)], [held("photo", 20)]))
      .toEqual(["a1", "photo", "b1", "a2", "new"]);
  });
  test("a note job whose words the server has stands under them", () => {
    expect(ids([me("m1", 10), me("line", 30), me("m2", 50)], [{ rows: [them("job", 12)], at: 12, sending: false, after: "line" }]))
      .toEqual(["m1", "line", "job", "m2"]);
  });
  test("a row with no known time is new", () => {
    expect(ids([me("m1", 10), me("live", Number.NaN)], [held("photo", 20)])).toEqual(["m1", "photo", "live"]);
  });
  test("a kept time that cannot be read stands last", () => {
    expect(ids([me("m1", 10)], [held("photo", Number.NaN)])).toEqual(["m1", "photo"]);
  });
  test("nothing kept: the same list, not a copy", () => {
    const thread = [me("m1", 10)];
    expect(orderThread(thread, [], { id: (r) => r.id, at: (r) => r.at, mine: (r) => r.mine })).toBe(thread);
  });
});
