// The photo queue's rows at rest: a photo picked on Home survives a reload until the server has its
// meal or the person removes it. Beside the outbox in one IndexedDB store, one record per row, so two
// tabs never write over each other. Health data: gone on landing, on Remove and on sign-out.

import { idb } from "./outbox.ts";

export interface KeptPhoto {
  /** The row's own name; `id` is its current attempt and changes. */
  key: string;
  id: string;
  /** The account it was picked under. It is never sent under another. */
  userId: string;
  photos: File[];
  compress: number | undefined;
  maxEdge: number | undefined;
  capturedAt: string;
  state: "reading" | "failed" | "refused";
  words: string | null;
  unanswered: boolean;
  paywalled: boolean;
  down: boolean;
}

const PREFIX = "photo:";
const range = () => IDBKeyRange.bound(PREFIX, `${PREFIX}\uffff`);

/** An object, so a test without IndexedDB can stand in for it. */
export const keeper = {
  put: async (row: KeptPhoto): Promise<void> => { await idb("readwrite", (s) => s.put(row, PREFIX + row.key)); },
  remove: async (key: string): Promise<void> => { await idb("readwrite", (s) => s.delete(PREFIX + key)); },
  all: (): Promise<KeptPhoto[]> => idb<KeptPhoto[]>("readonly", (s) => s.getAll(range())),
  clear: async (): Promise<void> => { await idb("readwrite", (s) => s.delete(range())); },
};
