// The chat composer's unfinished turn at rest. Beside the outbox in the same IndexedDB store,
// keyed by account: words survive a reload, photos ride as the Files they were picked as, and a
// second account in this browser neither reads nor overwrites them. Health data: gone on sign-out.
//
// WORDS AND PHOTOS ARE SEPARATE ROWS under the account's prefix. `arm()` runs on every keystroke,
// and one row holding both would write every attached original again for every letter. The small
// words row is written then; the photos row only when the attachment list itself changes.

import { idb } from "./outbox.ts";

export interface KeptChatDraft {
  /** The account the words were typed under. The key already names it; the row carries it too,
      so a read never trusts a key alone. */
  userId: string;
  text: string;
  photos: File[];
  updatedAt: string;
}

interface WordsRow {
  userId: string;
  text: string;
  updatedAt: string;
}

interface PhotosRow {
  userId: string;
  photos: File[];
  updatedAt: string;
}

type DraftRow = WordsRow | PhotosRow;

const PREFIX = "chat-draft:";
const accountPrefix = (userId: string): string => `${PREFIX}${userId}:`;
const wordsKey = (userId: string): string => `${accountPrefix(userId)}words`;
const photosKey = (userId: string): string => `${accountPrefix(userId)}photos`;
const accountRange = (userId: string) => IDBKeyRange.bound(accountPrefix(userId), `${accountPrefix(userId)}\uffff`);
const allRange = () => IDBKeyRange.bound(PREFIX, `${PREFIX}\uffff`);

/** The storage primitives, as an object so a test without IndexedDB can stand in for them. */
export const draftRows = {
  all: (range: IDBKeyRange): Promise<DraftRow[]> => idb<DraftRow[]>("readonly", (s) => s.getAll(range)),
  put: async (key: string, row: DraftRow): Promise<void> => { await idb("readwrite", (s) => s.put(row, key)); },
  deleteRange: async (range: IDBKeyRange): Promise<void> => { await idb("readwrite", (s) => s.delete(range)); },
};

/** The photos last written for each account IN THIS TAB. Files are immutable, so identity is the
    change test: typing hands the same File objects back, while a pick or removal does not. */
const writtenPhotos = new Map<string, File[]>();
const samePhotos = (a: readonly File[], b: readonly File[]): boolean =>
  a.length === b.length && a.every((f, i) => f === b[i]);

// One write after another, and every read behind them: a tab switch immediately after a keystroke
// otherwise reads the row before the input's own transaction has landed, and a clear on Send can
// be put back by the older save finishing after it.
let queue: Promise<void> = Promise.resolve();
const serialized = <T>(op: () => Promise<T>): Promise<T> => {
  const run = queue.then(op, op);
  queue = run.then(() => {}, () => {});
  return run;
};

const isWords = (row: DraftRow): row is WordsRow => typeof (row as WordsRow).text === "string";
const isPhotos = (row: DraftRow): row is PhotosRow => Array.isArray((row as PhotosRow).photos);

/** An object, so a test without IndexedDB can stand in for it. */
export const chatDrafts = {
  load: (userId: string): Promise<KeptChatDraft | null> => serialized(async () => {
    const rows = (await draftRows.all(accountRange(userId))).filter((row) => row.userId === userId);
    const words = rows.find(isWords);
    const photoRow = rows.find(isPhotos);
    const photos = photoRow?.photos ?? [];
    writtenPhotos.set(userId, [...photos]);
    if (words === undefined && photoRow === undefined) return null;
    return {
      userId,
      text: words?.text ?? "",
      photos,
      updatedAt: [words?.updatedAt ?? "", photoRow?.updatedAt ?? ""].sort().at(-1) ?? "",
    };
  }),
  save: (userId: string, text: string, photos: File[]): Promise<void> => serialized(async () => {
    if (text === "" && photos.length === 0) {
      await draftRows.deleteRange(accountRange(userId));
      writtenPhotos.set(userId, []);
      return;
    }
    const prior = writtenPhotos.get(userId);
    const photosChanged = prior === undefined || !samePhotos(prior, photos);
    const updatedAt = new Date().toISOString();
    await draftRows.put(wordsKey(userId), { userId, text, updatedAt });
    if (photosChanged) await draftRows.put(photosKey(userId), { userId, photos, updatedAt });
    writtenPhotos.set(userId, [...photos]);
  }),
  clear: (userId?: string): Promise<void> => serialized(async () => {
    await draftRows.deleteRange(userId === undefined ? allRange() : accountRange(userId));
    if (userId === undefined) writtenPhotos.clear();
    else writtenPhotos.delete(userId);
  }),
};
