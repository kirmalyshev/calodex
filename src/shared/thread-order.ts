/** One kept turn: its rows, its placement time, and whether it is on its way now. */
export type Kept<R> = {
  rows: readonly R[];
  at: number;
  sending: boolean;
  /** The row that already holds its words, when the server wrote them. */
  after?: string;
};

type Read<R> = { id: (row: R) => string; at: (row: R) => number; mine: (row: R) => boolean };

/**
 * A kept turn stands at its own time, before the next newer turn of hers; one on its way stands
 * last, where its stored line will land. Never between a message and its answer.
 */
export function orderThread<R>(thread: readonly R[], kept: readonly Kept<R>[], read: Read<R>): readonly R[] {
  if (kept.length === 0) return thread;
  const slotOf = (k: Kept<R>): number => {
    if (k.sending) return thread.length;
    const line = k.after === undefined ? -1 : thread.findIndex((r) => read.id(r) === k.after);
    if (line >= 0) return line + 1;
    if (Number.isNaN(k.at)) return thread.length;
    // A reply can be written much later into a reserved position under its question.
    const i = thread.findIndex((r) => read.mine(r) && !(read.at(r) <= k.at));
    return i < 0 ? thread.length : i;
  };
  const placed = kept
    .map((k) => ({ k, slot: slotOf(k) }))
    .sort((a, b) => a.slot - b.slot || Number(a.k.sending) - Number(b.k.sending) || (a.k.at - b.k.at || 0));
  const out: R[] = [];
  let from = 0;
  for (const { k, slot } of placed) {
    out.push(...thread.slice(from, slot), ...k.rows);
    from = slot;
  }
  out.push(...thread.slice(from));
  return out;
}
