# Explicit state machines

The rule is in the root [`AGENTS.md`](../AGENTS.md), under "Explicit state machines". The reference
example is a photo upload:
[`upload-state.ts`](../src/frontend/test/examples/upload-state.ts) and
[its tests](../src/frontend/test/examples/upload-state.test.ts).
Run them with `bun test ./src/frontend/test/examples`. No product code imports the example, so it is
not unused code to delete.

## Why

Three booleans have eight combinations, and a thing with four states uses four of them. The other
four are bugs that the types allow. One named value cannot hold them, and one table says which move
may follow which.

## The parts

1. **One state value.** A union (or one column). No other field implies the state.
2. **Data on its state.** `mealId` exists only on `logged`, so "failed, with a meal" does not compile.
3. **One transition table**, next to the type. `UPLOAD_TRANSITIONS` lists every legal move.
4. **Every writer asks the table** and refuses the rest. Here the refusal returns the same object.
5. **No side effects in a transition.** The caller sends the request after the move, and only when
   the state it got back is a new one.
6. **An attempt id.** `answered` and `broke` name their attempt. The answer of attempt 1 arriving
   during attempt 2 changes nothing. `idle` keeps the last id, so a dismissal cannot make an old one
   new again.
7. **A test of every pair**, with the legal moves written out a second time.

## A database column

A column often has more than one writer. Each one asks the same table, and the write itself names
the state it moves from: `update … set status = ? where id = ? and status = ?`. A check on a row read
earlier is not enough, because another writer can move it in between. No row changed means the move
was refused. For a late event, the attempt id goes in the same `where`.

## When not to

Two states are a boolean. Flags that are independent stay separate booleans: when every combination
is legal, there is no machine. A state that only the clock changes ("stale after a minute") is
computed from a stored time, not stored.

## Held typed messages

A typed message accepted before access is one state value in `held_messages.state`; the table is
`HELD_MESSAGE_TRANSITIONS` in `src/backend/store.ts`:

| from | to | when |
|---|---|---|
| `held` | `released` | access is live and no earlier held message of the account is still running |
| `held` | `removed` | the person deletes the line before it is released |
| `released` | `removed` | the person deletes the line after the release but before its answer lands |
| `released` | `answered` | its answer is written into the reserved thread positions, in the same write |
| `released` | `failed` | its turn ends without an answer, including a worker loss that is never retried |

Terminal states are `answered`, `failed` and `removed`. Every store write names the state it moves
from in its `where` (or the memory store's equivalent guard), so a second trigger cannot release the
same row twice and a late settle cannot reopen a terminal row. A transition itself still queues no
job: the engine acts after `held → released`, and the scan reads the table rather than memory.
`released → answered` is the deliberate exception to "no side effects": the patch of the held user
line, the assistant lines in their reserved positions and the terminal state are ONE store write,
because a worker dying between the answer and a separate settle would leave a visible answer on a
row still marked as running.

The words in `held_messages.text` are working state, not history. They clear when the row settles,
whatever terminal state it reaches; deleting its thread line moves a still-active row to `removed`
and clears the copy on a terminal one without inventing a transition the table does not have.
A `failed` line goes only in the same store write that keeps its resend; when that write fails, the line stands.

A released turn's past ends at its own user line, and its focus follows the same boundary. A pending
offer may be that turn's focus only when `heldClientId` names a held message whose `lineSeq` is
smaller than the turn's own; among those the newest line wins. An ordinary live offer, and an offer
made by a later held line, are outside the turn's past even when they stand newer in `pendingsFor`.
That newest-line choice is the AUTOMATIC focus only. When the client names a live offer in
`focusMealId`, the held turn has no focus at all; it never falls back to an older held offer in its
place.
