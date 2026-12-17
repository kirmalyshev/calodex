// The portions stepper's edit session (calodex_app#4531): ONE pure machine, so the phone and the
// web cannot disagree on what a burst is. The stored meal is the server's; taps move only this
// state. `submit` is the debounce or the leave flush — it answers the count to write as data, and
// the caller performs the queue write. Nothing here writes, navigates or reads a clock.

import { MAX_MEAL_PORTIONS } from "./contract.ts";

export type MealPortionsEdit =
  | { kind: "idle" }
  | { kind: "editing"; count: number }
  | { kind: "submitting"; count: number };

export const MEAL_PORTIONS_EDIT_IDLE: MealPortionsEdit = { kind: "idle" };

export type MealPortionsEditEvent =
  /** One stepper tap. `stored` is the meal's current server-side count. */
  | { type: "step"; stored: number; delta: number }
  /** The debounce fired, or the user is leaving: queue the session's final count. */
  | { type: "submit" }
  /** A portions write restored or otherwise observed already running for this meal. */
  | { type: "observed"; count: number }
  /** The queue refused the write synchronously because another update already owns the meal. */
  | { type: "queue-refused" }
  /** The queued write ended without the meal landing the count. */
  | { type: "failed" }
  /** A refreshed meal arrived with this server-side count. */
  | { type: "landed"; count: number };

export type MealPortionsEditResult = {
  state: MealPortionsEdit;
  /** The one portions write the caller must queue, or none. */
  write: number | null;
};

const MEAL_PORTIONS_EDIT_MOVES: Record<MealPortionsEdit["kind"], readonly MealPortionsEdit["kind"][]> = {
  idle: ["editing", "submitting"],
  editing: ["editing", "idle", "submitting"],
  submitting: ["idle"],
};

const move = (from: MealPortionsEdit, to: MealPortionsEdit): MealPortionsEdit =>
  MEAL_PORTIONS_EDIT_MOVES[from.kind].includes(to.kind) ? to : from;

const clamp = (count: number): number => Math.min(MAX_MEAL_PORTIONS, Math.max(1, count));
const clean = (state: MealPortionsEdit, write: number | null = null): MealPortionsEditResult => ({ state, write });

export function mealPortionsEditReduce(state: MealPortionsEdit, event: MealPortionsEditEvent): MealPortionsEditResult {
  switch (event.type) {
    case "step": {
      if (state.kind === "submitting") return clean(state);
      const shown = state.kind === "editing" ? state.count : event.stored;
      const count = clamp(shown + event.delta);
      if (count === event.stored) {
        return state.kind === "editing" ? clean(move(state, MEAL_PORTIONS_EDIT_IDLE)) : clean(state);
      }
      if (count === shown) return clean(state);
      return clean(move(state, { kind: "editing", count }));
    }
    case "submit":
      if (state.kind !== "editing") return clean(state);
      return clean(move(state, { kind: "submitting", count: state.count }), state.count);
    case "observed":
      return state.kind === "idle" ? clean(move(state, { kind: "submitting", count: event.count })) : clean(state);
    case "queue-refused":
    case "failed":
      return state.kind === "submitting" ? clean(move(state, MEAL_PORTIONS_EDIT_IDLE)) : clean(state);
    case "landed":
      return state.kind === "submitting" && event.count === state.count
        ? clean(move(state, MEAL_PORTIONS_EDIT_IDLE))
        : clean(state);
  }
}
