// The chat composer's unfinished turn at rest. Beside the outbox in the same IndexedDB store,
// keyed by account AND by the place the composer is sending in: plain chat or one focused meal.
// Words survive a reload, photos ride as the Files they were picked as, and a second account in
// this browser neither reads nor overwrites them. Health data: gone on sign-out.
//
// WORDS AND PHOTOS ARE SEPARATE ROWS under the account+place prefix. `arm()` runs on every
// keystroke, and one row holding both would write every attached original again for every letter.
// The small words row is written then; the photos row only when the attachment list itself changes.

import { idb } from "./outbox.ts";

/** The composer place a draft belongs to: plain chat, or the meal whose correction it is. */
export type ChatDraftPlace = "plain" | `meal:${string}`;
export const chatDraftPlace = (focusMealId: string | null): ChatDraftPlace =>
  focusMealId === null ? "plain" : `meal:${focusMealId}`;

export interface KeptChatDraft {
  /** The account the words were typed under. The key already names it; the row carries it too,
      so a read never trusts a key alone. */
  userId: string;
  text: string;
  photos: File[];
  /** The repeat key exactly THIS photo list goes out under (kirmalyshev-org/calodex_app#5893):
      sealed before the upload, gone with any pick or removal, absent on rows older builds wrote. */
  photoKey?: string;
  updatedAt: string;
}

interface WordsRow {
  userId: string;
  place: ChatDraftPlace;
  text: string;
  updatedAt: string;
}

interface PhotosRow {
  userId: string;
  place: ChatDraftPlace;
  photos: File[];
  /** The repeat key this exact list is sent under. Written durably BEFORE the upload and dropped
      with the row's next rewrite, so the key never outlives the list it was bound to. */
  key?: string;
  updatedAt: string;
}

type DraftRow = WordsRow | PhotosRow;

const PREFIX = "chat-draft:";
const accountPrefix = (userId: string): string => `${PREFIX}${userId}:`;
const placePrefix = (userId: string, place: ChatDraftPlace): string => `${accountPrefix(userId)}${place}:`;
const wordsKey = (userId: string, place: ChatDraftPlace): string => `${placePrefix(userId, place)}words`;
const photosKey = (userId: string, place: ChatDraftPlace): string => `${placePrefix(userId, place)}photos`;
const accountRange = (userId: string) => IDBKeyRange.bound(accountPrefix(userId), `${accountPrefix(userId)}\uffff`);
const placeRange = (userId: string, place: ChatDraftPlace) =>
  IDBKeyRange.bound(placePrefix(userId, place), `${placePrefix(userId, place)}\uffff`);
const allRange = () => IDBKeyRange.bound(PREFIX, `${PREFIX}\uffff`);

/** The storage primitives, as an object so a test without IndexedDB can stand in for them. */
export const draftRows = {
  all: (range: IDBKeyRange): Promise<DraftRow[]> => idb<DraftRow[]>("readonly", (s) => s.getAll(range)),
  put: async (key: string, row: DraftRow): Promise<void> => { await idb("readwrite", (s) => s.put(row, key)); },
  deleteRange: async (range: IDBKeyRange): Promise<void> => { await idb("readwrite", (s) => s.delete(range)); },
};

/** The photos last written for each account+place IN THIS TAB. Files are immutable, so identity is
    the change test: typing hands the same File objects back, while a pick or removal does not. */
const writtenPhotos = new Map<string, File[]>();
const cacheKey = (userId: string, place: ChatDraftPlace): string => `${userId}\u001f${place}`;
const accountCachePrefix = (userId: string): string => `${userId}\u001f`;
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
const rowIs = (row: DraftRow, userId: string, place: ChatDraftPlace): boolean =>
  row.userId === userId && row.place === place;

// Sign-out closes writes BEFORE it clears (#1476): a send that was out when it began can still
// throw into its catch afterwards, and that catch re-arms the composer — a save then would write
// the draft back under the rows the teardown just removed. The latch reopens when a composer
// loads for a signed-in account, which no path of the teardown or the failed send ever calls.
let writesClosed = false;

/** An object, so a test without IndexedDB can stand in for it. */
export const chatDrafts = {
  /** The sign-out's first step: no save lands after this until a signed-in composer loads again. */
  closeWrites: (): void => { writesClosed = true; },
  load: (userId: string, place: ChatDraftPlace): Promise<KeptChatDraft | null> => serialized(async () => {
    writesClosed = false;
    const rows = (await draftRows.all(placeRange(userId, place))).filter((row) => rowIs(row, userId, place));
    const words = rows.find(isWords);
    const photoRow = rows.find(isPhotos);
    const photos = photoRow?.photos ?? [];
    writtenPhotos.set(cacheKey(userId, place), [...photos]);
    if (words === undefined && photoRow === undefined) return null;
    return {
      userId,
      text: words?.text ?? "",
      photos,
      ...(photoRow?.key !== undefined ? { photoKey: photoRow.key } : {}),
      updatedAt: [words?.updatedAt ?? "", photoRow?.updatedAt ?? ""].sort().at(-1) ?? "",
    };
  }),
  /** Bind the repeat key to exactly this list, durably, BEFORE the upload that uses it. The row is
      rewritten whole — the photos with it — so a read never finds a key beside the wrong list. */
  sealKey: (userId: string, place: ChatDraftPlace, photos: File[], key: string): Promise<void> => serialized(async () => {
    if (writesClosed) return;
    await draftRows.put(photosKey(userId, place), { userId, place, photos, key, updatedAt: new Date().toISOString() });
    writtenPhotos.set(cacheKey(userId, place), [...photos]);
  }),
  /** The composer's state. `photos: null` says the attachment list is UNKNOWN — the read of it
      failed and the composer opened empty: the words row alone follows the field then, and the
      stored photos row is left exactly as it is until the person changes the attachments or sends
      (#1476 — one refused IndexedDB read must not cost the kept photos). */
  save: (userId: string, place: ChatDraftPlace, text: string, photos: File[] | null): Promise<void> => serialized(async () => {
    if (writesClosed) return;
    const key = cacheKey(userId, place);
    if (photos === null) {
      if (text === "") await draftRows.deleteRange(IDBKeyRange.only(wordsKey(userId, place)));
      else await draftRows.put(wordsKey(userId, place), { userId, place, text, updatedAt: new Date().toISOString() });
      return;
    }
    if (text === "" && photos.length === 0) {
      await draftRows.deleteRange(placeRange(userId, place));
      writtenPhotos.set(key, []);
      return;
    }
    const prior = writtenPhotos.get(key);
    const photosChanged = prior === undefined || !samePhotos(prior, photos);
    const updatedAt = new Date().toISOString();
    await draftRows.put(wordsKey(userId, place), { userId, place, text, updatedAt });
    if (photosChanged) await draftRows.put(photosKey(userId, place), { userId, place, photos, updatedAt });
    writtenPhotos.set(key, [...photos]);
  }),
  clear: (userId?: string, place?: ChatDraftPlace): Promise<void> => serialized(async () => {
    await draftRows.deleteRange(
      userId === undefined ? allRange()
        : place === undefined ? accountRange(userId)
          : placeRange(userId, place),
    );
    if (userId === undefined) writtenPhotos.clear();
    else if (place !== undefined) writtenPhotos.delete(cacheKey(userId, place));
    else for (const key of [...writtenPhotos.keys()]) {
      if (key.startsWith(accountCachePrefix(userId))) writtenPhotos.delete(key);
    }
  }),
};
