// The chat composer's unfinished turn at rest. Beside the outbox in the same IndexedDB store,
// keyed by account: words survive a reload, photos ride as the Files they were picked as, and a
// second account in this browser neither reads nor overwrites them. Health data: gone on sign-out.

import { idb } from "./outbox.ts";

export interface KeptChatDraft {
  /** The account the words were typed under. The key already names it; the row carries it too,
      so a read never trusts a key alone. */
  userId: string;
  text: string;
  photos: File[];
  updatedAt: string;
}

const PREFIX = "chat-draft:";
const key = (userId: string): string => PREFIX + userId;
const range = () => IDBKeyRange.bound(PREFIX, `${PREFIX}\uffff`);

// One write after another, and every read behind them: a tab switch immediately after a keystroke
// otherwise reads the row before the input's own transaction has landed, and a clear on Send can
// be put back by the older save finishing after it.
let queue: Promise<void> = Promise.resolve();
const serialized = <T>(op: () => Promise<T>): Promise<T> => {
  const run = queue.then(op, op);
  queue = run.then(() => {}, () => {});
  return run;
};

/** An object, so a test without IndexedDB can stand in for it. */
export const chatDrafts = {
  load: (userId: string): Promise<KeptChatDraft | null> => serialized(async () => {
    const row = await idb<KeptChatDraft | undefined>("readonly", (s) => s.get(key(userId)));
    return row?.userId === userId ? row : null;
  }),
  save: (userId: string, text: string, photos: File[]): Promise<void> => serialized(async () => {
    if (text === "" && photos.length === 0) {
      await idb("readwrite", (s) => s.delete(key(userId)));
      return;
    }
    const row: KeptChatDraft = { userId, text, photos, updatedAt: new Date().toISOString() };
    await idb("readwrite", (s) => s.put(row, key(userId)));
  }),
  clear: (userId?: string): Promise<void> => serialized(async () => {
    if (userId !== undefined) {
      await idb("readwrite", (s) => s.delete(key(userId)));
      return;
    }
    await idb("readwrite", (s) => s.delete(range()));
  }),
};
