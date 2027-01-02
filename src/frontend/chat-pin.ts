// What the composer points at, over its field: nothing, the line being replied to, the meal being
// corrected, or her own line being edited. One value and one table; the screen acts after a move.
import type { MealRecord } from "@eait/shared";

export type Pin =
  | { state: "none" }
  | { state: "reply"; lineId: string; role: "user" | "assistant"; text: string }
  | { state: "correct"; meal: MealRecord }
  /** `stash`: the draft that was in the field, given back when the edit ends. */
  | { state: "edit"; lineId: string; text: string; stash: string };

export type PinMove =
  | { to: "none" }
  | { to: "reply"; lineId: string; role: "user" | "assistant"; text: string }
  | { to: "correct"; meal: MealRecord }
  | { to: "edit"; lineId: string; text: string; draft: string };

const MOVES: Record<Pin["state"], readonly PinMove["to"][]> = {
  none: ["reply", "correct", "edit"],
  reply: ["none", "reply", "correct", "edit"],
  correct: ["none", "reply", "correct", "edit"],
  edit: ["none", "reply", "correct", "edit"],
};

export const NO_PIN: Pin = { state: "none" };

/** The pin after a move; a move the table does not list leaves it as it is. */
export function movePin(pin: Pin, move: PinMove): Pin {
  if (!MOVES[pin.state].includes(move.to)) return pin;
  switch (move.to) {
    case "none": return NO_PIN;
    case "reply": return { state: "reply", lineId: move.lineId, role: move.role, text: move.text };
    case "correct": return { state: "correct", meal: move.meal };
    case "edit": return { state: "edit", lineId: move.lineId, text: move.text, stash: pin.state === "edit" ? pin.stash : move.draft };
  }
}
