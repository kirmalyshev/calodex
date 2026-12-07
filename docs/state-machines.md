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
