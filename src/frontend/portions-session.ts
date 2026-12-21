// The portions stepper's bursts on the meal screen (#4537): taps move the shown count, one write goes
// out when they settle or the screen is left. The rules are `shared/meal-portions-edit.ts`.

import type { MealRecord } from "../shared/types.ts";
import {
  MEAL_PORTIONS_EDIT_IDLE, mealPortionsEditReduce, type MealPortionsEdit, type MealPortionsEditEvent,
} from "../shared/meal-portions-edit.ts";

const SETTLE_MS = 700;

export interface PortionsSession {
  step(meal: MealRecord, delta: number): void;
  /** The count to draw. `updating` is whether a write to this meal is still running. */
  shown(meal: MealRecord, updating: boolean): number;
}

export function portionsSession(write: (meal: MealRecord, portions: number) => void, settleMs = SETTLE_MS): PortionsSession {
  let state: MealPortionsEdit = MEAL_PORTIONS_EDIT_IDLE;
  let of: MealRecord | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const send = (event: MealPortionsEditEvent): void => {
    const next = mealPortionsEditReduce(state, event);
    state = next.state;
    if (next.write !== null && of !== null) write(of, next.write);
  };
  const flush = (): void => {
    clearTimeout(timer);
    removeEventListener("hashchange", flush);
    removeEventListener("pagehide", flush);
    send({ type: "submit" });
  };
  return {
    step(meal, delta) {
      if (of?.id !== meal.id) flush();
      of = meal;
      send({ type: "step", stored: meal.portions?.count ?? 1, delta });
      clearTimeout(timer);
      timer = setTimeout(flush, settleMs);
      addEventListener("hashchange", flush);
      addEventListener("pagehide", flush);
    },
    shown(meal, updating) {
      const stored = meal.portions?.count ?? 1;
      if (of?.id !== meal.id) return stored;
      // The write is over: the meal carries it, or it did not land and the stored count stands.
      if (state.kind === "submitting" && !updating) {
        send({ type: "landed", count: stored });
        send({ type: "failed" });
      }
      return state.kind === "idle" ? stored : state.count;
    },
  };
}
