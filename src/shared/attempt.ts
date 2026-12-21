// One send of a turn, and what an answer to it proves. "No answer" is never "it failed": the server
// may have run it. Both clients read these, so a fix to one is a fix to the other.

import { OUTCOME_UNKNOWN } from "./contract.ts";
import { outcomeUnknown } from "./results.ts";

/**
 * The meal a photo job wrote before it ended unknown, or null: named by the server's job, never
 * matched against the day's meals by capture time (calodex_app#2674).
 */
export function landedMealOfUnknown(result: { kind: string; mealId?: string; why?: string }): string | null {
  return result.kind === OUTCOME_UNKNOWN && typeof result.mealId === "string" && result.mealId !== "" ? result.mealId : null;
}

/** Whether an HTTP status says nothing about the turn itself: a 5xx or a 429. A follow is asked again on it. */
export const followAgain = (status: number): boolean => status === 429 || status >= 500;

/**
 * Whether an HTTP error answered the turn. Our own named refusal did, and so did any other 4xx; an
 * edge's 5xx and `internal` leave it open, like no response at all. A turn left open is sent again
 * under the SAME id, which the server runs once; only an answered one gets a new id.
 */
export const answeredTurn = (status: number, kind?: string): boolean =>
  kind !== undefined ? !outcomeUnknown(kind) : !followAgain(status);
