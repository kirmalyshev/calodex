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
  /** A copy of the stamp the photos row carried when this row was written (#1476). Two tabs share
      the rows but not their memory: a save compares this stamp with the one THIS tab last wrote,
      in the same transaction as its puts, and a missing row or a different stamp means another tab
      rewrote or cleared the pair — the photos row is written again rather than left a gap. Rows
      today's build wrote have no stamp; they load exactly as before. */
  photosStamp?: string;
  updatedAt: string;
}

interface PhotosRow {
  userId: string;
  place: ChatDraftPlace;
  photos: File[];
  /** The repeat key this exact list is sent under. Written durably BEFORE the upload and dropped
      with the row's next rewrite, so the key never outlives the list it was bound to. */
  key?: string;
  /** This write of the row's name. Same list re-sealed keeps it; a changed list mints a new one. */
  stamp?: string;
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
  /** Read the words row and write the rows `decide` picks — in ONE readwrite transaction, so no
      other tab's write can land between the stamp's comparison and the puts it decided (#1476).
      The photos row itself is never read here: a keystroke must not load every attached File. */
  saveTx: async (userId: string, place: ChatDraftPlace,
    decide: (storedWords: WordsRow | undefined) => { words: WordsRow; photos: PhotosRow | null }): Promise<void> => {
    await idb("readwrite", (s) => {
      const get = s.get(wordsKey(userId, place));
      get.onsuccess = () => {
        const { words, photos } = decide(get.result as WordsRow | undefined);
        s.put(words, wordsKey(userId, place));
        if (photos !== null) s.put(photos, photosKey(userId, place));
      };
      return get;
    });
  },
};

/** The photos last written for each account+place IN THIS TAB, with the stamp the photos row was
    left carrying. Files are immutable, so identity is the change test: typing hands the same File
    objects back, while a pick or removal does not. The stamp is the CROSS-TAB test (#1476): what
    this tab cannot see in its own memory it reads off the words row, in the save's transaction. */
const writtenPhotos = new Map<string, { list: File[]; stamp: string | undefined }>();
const newStamp = (): string => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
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
    writtenPhotos.set(cacheKey(userId, place), { list: [...photos], stamp: photoRow?.stamp });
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
    const cache = cacheKey(userId, place);
    const stamp = writtenPhotos.get(cache)?.stamp;
    await draftRows.put(photosKey(userId, place), {
      userId, place, photos, key, updatedAt: new Date().toISOString(),
      // Sealing binds a key to the list it already is — the stamp stays, so the words row's copy
      // of it still matches and no keystroke reads a foreign write into this.
      ...(stamp !== undefined ? { stamp } : {}),
    });
    writtenPhotos.set(cache, { list: [...photos], stamp });
  }),
  /** The composer's state. `photos: null` says the attachment list is UNKNOWN — the read of it
      failed and the composer opened empty: the words row alone follows the field then, and the
      stored photos row is left exactly as it is until the person changes the attachments or sends
      (#1476 — one refused IndexedDB read must not cost the kept photos). */
  save: (userId: string, place: ChatDraftPlace, text: string, photos: File[] | null, photoKey?: string): Promise<void> => serialized(async () => {
    if (writesClosed) return;
    const cache = cacheKey(userId, place);
    if (photos === null) {
      if (text === "") await draftRows.deleteRange(IDBKeyRange.only(wordsKey(userId, place)));
      else await draftRows.put(wordsKey(userId, place), { userId, place, text, updatedAt: new Date().toISOString() });
      return;
    }
    if (text === "" && photos.length === 0) {
      await draftRows.deleteRange(placeRange(userId, place));
      writtenPhotos.set(cache, { list: [], stamp: undefined });
      return;
    }
    const prior = writtenPhotos.get(cache);
    const photosChanged = prior === undefined || !samePhotos(prior.list, photos);
    const memoryStamp = prior?.stamp;
    const updatedAt = new Date().toISOString();
    let finalStamp: string | undefined = memoryStamp;
    await draftRows.saveTx(userId, place, (storedWords) => {
      // Missing or different: another tab rewrote or cleared the pair since this tab wrote last,
      // and its photos row cannot be trusted to be there — write it again. A words row with no
      // stamp at all (today's build) reads as undefined and simply joins the scheme on this write.
      const foreign = storedWords === undefined || storedWords.photosStamp !== memoryStamp;
      // An empty unchanged list needs no rewrite: the row is absent or empty either way. A changed
      // one always writes, so a removal never leaves the dropped photo behind in the row. And a
      // list this tab has never stamped — rows today's build wrote carry none — is rewritten once
      // WITH one: the comparison can only bite once the pair carries a stamp at all, so the first
      // write under this build joins the scheme or a second tab's clear stays invisible (#1476).
      const writePhotos = photosChanged || (foreign && photos.length > 0) || (memoryStamp === undefined && photos.length > 0);
      let stamp = memoryStamp;
      if (writePhotos && (photosChanged || stamp === undefined)) stamp = newStamp();
      finalStamp = writePhotos ? stamp : memoryStamp;
      return {
        words: { userId, place, text, updatedAt, ...(finalStamp !== undefined ? { photosStamp: finalStamp } : {}) },
        photos: writePhotos ? {
          userId, place, photos, updatedAt,
          // The rewrite keeps the repeat key exactly when the caller still holds it for THIS list
          // (#5893): a key the list outgrew never arrives here, because a pick or a removal
          // invalidates it before the save.
          ...(photoKey !== undefined ? { key: photoKey } : {}),
          ...(stamp !== undefined ? { stamp } : {}),
        } : null,
      };
    });
    writtenPhotos.set(cache, { list: [...photos], stamp: finalStamp });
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
