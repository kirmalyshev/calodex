// One send of a turn, and what an answer to it proves. "No answer" is never "it failed": the server
// may have run it. Both clients read these, so a fix to one is a fix to the other.

import { OUTCOME_UNKNOWN } from "./contract.ts";

/**
 * The meal a photo job wrote before it ended unknown, or null: named by the server's job, never
 * matched against the day's meals by capture time (calodex_app#2674).
 */
export function landedMealOfUnknown(result: { kind: string; mealId?: string; why?: string }): string | null {
  return result.kind === OUTCOME_UNKNOWN && typeof result.mealId === "string" && result.mealId !== "" ? result.mealId : null;
}
