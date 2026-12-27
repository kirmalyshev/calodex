// Typed words accepted before access. Holding is a store write only: no turn, no charge, no model.

import type { EngineDeps } from "./deps.ts";
import { unpaidRefused } from "./caps.ts";
import { entitlementFor } from "./entitlement.ts";

export interface HoldTextInput {
  text: string;
  clientId?: string;
  capturedAt?: string;
  focusMealId?: string;
  focusMealNote?: boolean;
}

/** `null` means the normal turn path; `subscription-required` is the unchanged refusal when the backlog is full. */
export type HoldOutcome = { kind: "held"; clientId: string } | { kind: "subscription-required" } | null;

/**
 * Hold one typed message when the caller asked for it and this account is already behind the paywall.
 * An account with a free analysis left is not held: its words run now, as they always did.
 */
export async function holdUnpaidText(deps: EngineDeps, userId: string, input: HoldTextInput): Promise<HoldOutcome> {
  if (input.clientId === undefined) return null;
  // A replay is the first send, whenever it arrives: access may have landed since the row was
  // held, and running it as a new turn would make the release answer the same words a second time.
  if ((await deps.store.getHeldMessage(userId, input.clientId)) !== null) return { kind: "held", clientId: input.clientId };
  if ((await entitlementFor(deps, userId)).active) return null;
  if (!deps.config.paywall || !(await unpaidRefused(deps, userId))) return null;
  const row = await deps.store.holdMessage(userId, {
    clientId: input.clientId,
    text: input.text,
    focusMealId: input.focusMealId ?? null,
    focusMealNote: input.focusMealNote === true,
    capturedAt: input.capturedAt ?? null,
    timezone: deps.config.timezone,
    maxActive: deps.config.heldMessagesCap,
  });
  if (row === "cap") return { kind: "subscription-required" };
  return { kind: "held", clientId: row.clientId };
}
