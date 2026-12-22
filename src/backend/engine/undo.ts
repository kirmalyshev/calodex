// Taking back what a connected assistant did (#1180, docs/mcp.md).
//
// ONLY A CHANGE MADE OVER MCP LEAVES A COPY. Deleting a meal in the app is immediate and keeps
// nothing: no caller there passes a ticket. The copy lasts a day, and goes sooner with a disconnect, a
// deletion in the app or the account.

import type { MealRecord } from "@eait/shared";
import type { UndoTicket } from "../store.ts";
import { hashToken } from "../auth/tokens.ts";
import type { EngineDeps } from "./deps.ts";
import { afterCorrection, remember } from "./chat.ts";
import { gatedVerdicts, judged } from "./day-ledger.ts";
import { changeLine, sumTotals } from "./meals.ts";
import { evaluateMilestones } from "./milestones.ts";

export const UNDO_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * The ticket of one change. ITS ID IS MADE FROM THE CALL, not drawn: an assistant that lost the answer
 * asks again, and the same call must find the change it already made instead of making it twice.
 */
export async function undoTicket(connectionId: string, ...call: unknown[]): Promise<UndoTicket> {
  const h = await hashToken(JSON.stringify([connectionId, ...call]));
  const id = `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
  return { id, connectionId, expiresAt: Date.now() + UNDO_TTL_MS };
}

export type UndoResult = { kind: "undone"; meal: MealRecord } | { kind: "expired" } | { kind: "meal-changed" };

/**
 * Put the meal back as it was. Refused as `meal-changed` when anything has written to it since: the
 * newer change may be the person's own. The verdicts are computed again, because the targets they are
 * read against can have moved.
 */
export async function undoChange(deps: EngineDeps, userId: string, connectionId: string, undoId: string): Promise<UndoResult> {
  const undo = await deps.store.mealUndo(userId, connectionId, undoId);
  if (undo === null) return { kind: "expired" };
  const { before, afterVersion } = undo;
  const changed = await deps.store.getMeal(userId, before.id);
  // By the day it is on NOW: the person may have moved it since, which an undo leaves alone.
  const verdicts = await gatedVerdicts(deps, userId, before, changed?.date ?? before.date);

  if (afterVersion === null) {
    const meal = await deps.store.restoreDeletedMeal(userId, connectionId, undoId, verdicts);
    if (meal === null) return { kind: "meal-changed" };
    await evaluateMilestones(deps, userId);
    return { kind: "undone", meal };
  }

  const meal = await deps.store.updateMealIfVersion(userId, before.id, {
    items: before.items, kcal: before.kcal, protein_g: before.protein_g, carbs_g: before.carbs_g, fat_g: before.fat_g,
    satfat_g: before.satfat_g, fiber_g: before.fiber_g, sugar_g: before.sugar_g, sodium_mg: before.sodium_mg,
    verdicts, notes: before.notes, corrected: before.corrected, question: before.question ?? null,
    label: before.label ?? null, portions: before.portions ?? null,
  }, afterVersion);
  // The version moved, or the meal is gone. A second undo of the same change lands here too.
  if (meal === null || meal === "conflict" || changed === null) return { kind: "meal-changed" };
  await evaluateMilestones(deps, userId);
  // The thread says what the numbers are now, as it did when the correction moved them.
  const profile = await deps.store.getProfile(userId);
  await remember(deps, userId, async () => afterCorrection(
    deps, userId, meal, sumTotals(await deps.store.mealsForDate(userId, meal.date)), profile ? changeLine((await judged(deps, userId, [changed]))[0]!, meal, profile) : null,
  ));
  return { kind: "undone", meal };
}
