// The draft store's write split: typing rewrites the small words row, never every attached photo.
import { afterAll, expect, it } from "bun:test";

// Browser modules, loaded by a computed path: this tsconfig has no DOM, and a literal import would pull them into it.
const { chatDrafts, draftRows } = await import("../draft-keep.ts");

const realKeyRange = (globalThis as Record<string, unknown>).IDBKeyRange;
const realRows = { ...draftRows };
(globalThis as Record<string, unknown>).IDBKeyRange = {
  bound: (lower: string, upper: string) => ({ lower, upper }),
};

const rows = new Map<string, Record<string, unknown>>();
const writes: { key: string; row: Record<string, unknown> }[] = [];
const lowerOf = (range: unknown): string => String((range as { lower: string }).lower);
Object.assign(draftRows, {
  all: async (range: unknown) => [...rows.entries()].filter(([key]) => key.startsWith(lowerOf(range))).map(([, row]) => row),
  put: async (key: string, row: Record<string, unknown>) => { writes.push({ key, row }); rows.set(key, row); },
  deleteRange: async (range: unknown) => {
    for (const key of [...rows.keys()]) if (key.startsWith(lowerOf(range))) rows.delete(key);
  },
  saveTx: async (userId: string, place: unknown,
    decide: (storedWords: Record<string, unknown> | undefined) => { words: Record<string, unknown>; photos: Record<string, unknown> | null }) => {
    const wordsKey = `chat-draft:${userId}:${place}:words`;
    const photosKey = `chat-draft:${userId}:${place}:photos`;
    const { words, photos } = decide(rows.get(wordsKey));
    writes.push({ key: wordsKey, row: words });
    rows.set(wordsKey, words);
    if (photos !== null) { writes.push({ key: photosKey, row: photos }); rows.set(photosKey, photos); }
  },
});

afterAll(() => {
  Object.assign(draftRows, realRows);
  if (realKeyRange === undefined) delete (globalThis as Record<string, unknown>).IDBKeyRange;
  else (globalThis as Record<string, unknown>).IDBKeyRange = realKeyRange;
});

it("typing with an unchanged attachment writes the words row alone", async () => {
  const user = "draft-unit-typing";
  const photo = new File(["x"], "a.jpg", { type: "image/jpeg" });
  await chatDrafts.save(user, "plain", "", [photo]);

  writes.length = 0;
  await chatDrafts.save(user, "plain", "h", [photo]);
  await chatDrafts.save(user, "plain", "hi", [photo]);
  expect(writes.map((w) => w.key)).toEqual([`chat-draft:${user}:plain:words`, `chat-draft:${user}:plain:words`]);
  expect(writes[1]!.row.text).toBe("hi");
});

it("changing the attachment list writes the photos row, and clear takes both rows", async () => {
  const user = "draft-unit-photos";
  const first = new File(["x"], "a.jpg", { type: "image/jpeg" });
  const second = new File(["y"], "b.jpg", { type: "image/jpeg" });
  await chatDrafts.save(user, "plain", "lunch", [first]);
  writes.length = 0;
  await chatDrafts.save(user, "plain", "lunch", [first, second]);
  expect(writes.map((w) => w.key)).toContain(`chat-draft:${user}:plain:photos`);

  const kept = await chatDrafts.load(user, "plain");
  expect(kept?.text).toBe("lunch");
  expect(kept?.photos.map((f) => f.name)).toEqual(["a.jpg", "b.jpg"]);
  await chatDrafts.clear(user);
  expect([...rows.keys()].filter((key) => key.startsWith(`chat-draft:${user}:`))).toEqual([]);
  expect(await chatDrafts.load(user, "plain")).toBeNull();
});

it("keeps plain and meal drafts apart, clears one place, and clears the account on sign-out", async () => {
  const user = "draft-unit-places";
  const plainPhoto = new File(["p"], "plain.jpg", { type: "image/jpeg" });
  const mealPhoto = new File(["m"], "meal.jpg", { type: "image/jpeg" });
  await chatDrafts.save(user, "plain", "plain words", [plainPhoto]);
  await chatDrafts.save(user, "meal:first", "first correction", [mealPhoto]);
  await chatDrafts.save(user, "meal:second", "second correction", []);

  expect((await chatDrafts.load(user, "plain"))?.text).toBe("plain words");
  expect((await chatDrafts.load(user, "plain"))?.photos[0]?.name).toBe("plain.jpg");
  expect((await chatDrafts.load(user, "meal:first"))?.text).toBe("first correction");
  expect((await chatDrafts.load(user, "meal:first"))?.photos[0]?.name).toBe("meal.jpg");
  expect((await chatDrafts.load(user, "meal:second"))?.text).toBe("second correction");
  expect(rows.get(`chat-draft:${user}:plain:photos`)).toBeDefined();
  expect(rows.get(`chat-draft:${user}:meal:first:photos`)).toBeDefined();

  await chatDrafts.clear(user, "meal:first");
  expect(await chatDrafts.load(user, "meal:first")).toBeNull();
  expect((await chatDrafts.load(user, "plain"))?.text).toBe("plain words");
  expect((await chatDrafts.load(user, "meal:second"))?.text).toBe("second correction");

  await chatDrafts.clear(user);
  expect(await chatDrafts.load(user, "plain")).toBeNull();
  expect(await chatDrafts.load(user, "meal:second")).toBeNull();
});

// kirmalyshev-org/calodex_app#5893: the photos row carries the repeat key the focused meal's upload
// goes out under — durable before the POST, dropped the moment the list it is bound to changes.
it("a sealed key survives typing but not a changed list", async () => {
  const user = "draft-unit-key";
  const photo = new File(["x"], "a.jpg", { type: "image/jpeg" });
  const other = new File(["y"], "b.jpg", { type: "image/jpeg" });
  await chatDrafts.save(user, "meal:m1", "", [photo]);
  await chatDrafts.sealKey(user, "meal:m1", [photo], "key-one");

  // Typing rewrites the words row alone; the key in the photos row is not touched.
  await chatDrafts.save(user, "meal:m1", "words", [photo]);
  expect((await chatDrafts.load(user, "meal:m1"))?.photoKey).toBe("key-one");

  // A pick or a removal is a new list, and the key bound to the old one is gone with it.
  await chatDrafts.save(user, "meal:m1", "words", [photo, other]);
  expect((await chatDrafts.load(user, "meal:m1"))?.photoKey).toBeUndefined();

  // A keyless row — the shape every build before this one writes — answers undefined, and a seal writes it.
  expect((await chatDrafts.load(user, "meal:m1"))?.photoKey).toBeUndefined();
  await chatDrafts.sealKey(user, "meal:m1", [photo, other], "key-two");
  expect((await chatDrafts.load(user, "meal:m1"))?.photoKey).toBe("key-two");
});

it("a rotation rewrites the key under the same list", async () => {
  const user = "draft-unit-rotate";
  const photo = new File(["x"], "a.jpg", { type: "image/jpeg" });
  await chatDrafts.save(user, "meal:m2", "", [photo]);
  await chatDrafts.sealKey(user, "meal:m2", [photo], "key-old");
  await chatDrafts.sealKey(user, "meal:m2", [photo], "key-new");
  expect((await chatDrafts.load(user, "meal:m2"))?.photoKey).toBe("key-new");
  expect((await chatDrafts.load(user, "meal:m2"))?.photos.map((f) => f.name)).toEqual(["a.jpg"]);
});

it("a foreign rewrite of the pair puts the photos row back, and a matching stamp writes words alone", async () => {
  const user = "draft-unit-stamp";
  const photo = new File(["x"], "a.jpg", { type: "image/jpeg" });
  await chatDrafts.save(user, "plain", "", [photo]);
  const photosRowKey = `chat-draft:${user}:plain:photos`;
  const stamp = (rows.get(photosRowKey) as { stamp?: string }).stamp;
  expect(typeof stamp).toBe("string");

  // Same tab typing: the stamps match, the words row alone is written.
  writes.length = 0;
  await chatDrafts.save(user, "plain", "h", [photo]);
  expect(writes.map((w) => w.key)).toEqual([`chat-draft:${user}:plain:words`]);

  // Another tab clears the pair, then this tab types: the photos row comes back with the words.
  rows.delete(photosRowKey);
  rows.delete(`chat-draft:${user}:plain:words`);
  writes.length = 0;
  await chatDrafts.save(user, "plain", "hi", [photo]);
  expect(writes.map((w) => w.key)).toContain(photosRowKey);
  expect((rows.get(photosRowKey) as { photos: unknown[] }).photos).toHaveLength(1);
});

it("a rewrite keeps the key the caller passes and drops none into a changed list", async () => {
  const user = "draft-unit-stamp-key";
  const photo = new File(["x"], "a.jpg", { type: "image/jpeg" });
  await chatDrafts.save(user, "plain", "", [photo]);
  await chatDrafts.sealKey(user, "plain", [photo], "key-1");
  expect((rows.get(`chat-draft:${user}:plain:photos`) as { key?: string }).key).toBe("key-1");

  // A foreign clear, then a keystroke with the key still held: the rewritten row carries it.
  rows.delete(`chat-draft:${user}:plain:photos`);
  rows.delete(`chat-draft:${user}:plain:words`);
  await chatDrafts.save(user, "plain", "h", [photo], "key-1");
  expect((rows.get(`chat-draft:${user}:plain:photos`) as { key?: string }).key).toBe("key-1");

  // The list changes: the key must not outlive it.
  const other = new File(["y"], "b.jpg", { type: "image/jpeg" });
  await chatDrafts.save(user, "plain", "h", [photo, other]);
  expect((rows.get(`chat-draft:${user}:plain:photos`) as { key?: string }).key).toBeUndefined();
});

it("a load of rows without any stamp behaves as before and joins the scheme on write", async () => {
  const user = "draft-unit-legacy";
  const photo = new File(["x"], "a.jpg", { type: "image/jpeg" });
  rows.set(`chat-draft:${user}:plain:words`, { userId: user, place: "plain", text: "legacy", updatedAt: "x" });
  rows.set(`chat-draft:${user}:plain:photos`, { userId: user, place: "plain", photos: [photo], updatedAt: "x" });
  const kept = await chatDrafts.load(user, "plain");
  expect(kept?.text).toBe("legacy");
  expect(kept?.photos.map((f) => f.name)).toEqual(["a.jpg"]);

  // The first write under this build JOINS the scheme: the unchanged list is rewritten once with
  // a stamp, or a second tab's clear would never read as foreign — neither row carries a stamp
  // for the comparison to bite on (#1476, legacy rows).
  writes.length = 0;
  await chatDrafts.save(user, "plain", "legacy+", [photo]);
  expect(writes.map((w) => w.key)).toContain(`chat-draft:${user}:plain:photos`);
  const stamp = (rows.get(`chat-draft:${user}:plain:photos`) as { stamp?: string }).stamp;
  expect(typeof stamp).toBe("string");

  // The two-tab case across the join: another tab clears the pair and types words alone (no stamp
  // on its row), then this tab types — its photos row must come back.
  rows.delete(`chat-draft:${user}:plain:photos`);
  rows.set(`chat-draft:${user}:plain:words`, { userId: user, place: "plain", text: "the other tab", updatedAt: "y" });
  writes.length = 0;
  await chatDrafts.save(user, "plain", "legacy++", [photo]);
  expect(writes.map((w) => w.key)).toContain(`chat-draft:${user}:plain:photos`);
  expect((rows.get(`chat-draft:${user}:plain:photos`) as { photos: unknown[] }).photos).toHaveLength(1);
});
