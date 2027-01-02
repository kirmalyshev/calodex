// Typed words accepted before access. Holding is a store write only: no turn, no charge, no model.

import { quoteOf } from "./chat.ts";
import type { EngineDeps } from "./deps.ts";
import { unpaidRefused } from "./caps.ts";
import { entitlementFor } from "./entitlement.ts";

export interface HoldTextInput {
  text: string;
  clientId?: string;
  capturedAt?: string;
  focusMealId?: string;
  focusMealNote?: boolean;
  replacesLineId?: string;
  replyToLineId?: string;
}

/** `null` means the normal turn path; `subscription-required` is the unchanged refusal when the backlog is full. */
export type HoldOutcome = { kind: "held"; clientId: string } | { kind: "subscription-required" } | null;

/**
 * Hold one typed message when the caller asked for it and this account is already behind the paywall.
 * An account with a free analysis left is not held: its words run now, as they always did.
 */
export async function holdUnpaidText(deps: EngineDeps, userId: string, input: HoldTextInput, requested = true): Promise<HoldOutcome> {
  if (input.clientId === undefined) return null;
  // A claimed turn is a replay before anything else is asked: access may have ended since its
  // answer, and holding it here would write the same words as a second message.
  if ((await deps.store.getTurn(userId, input.clientId)) !== null) return null;
  // A replay is the first send, whenever it arrives and whether this request repeated the opt-in:
  // running it as a new turn would make the release answer the same words a second time.
  if ((await deps.store.getHeldMessage(userId, input.clientId)) !== null) return { kind: "held", clientId: input.clientId };
  if (!requested) return null;
  if ((await entitlementFor(deps, userId)).active) return null;
  if (!deps.config.paywall || !(await unpaidRefused(deps, userId))) return null;
  const quoted = input.replyToLineId !== undefined ? await quoteOf(deps, userId, input.replyToLineId) : null;
  const row = await deps.store.holdMessage(userId, {
    ...(quoted ? { replyTo: quoted.lineId } : {}),
    clientId: input.clientId,
    text: input.text,
    focusMealId: input.focusMealId ?? null,
    focusMealNote: input.focusMealNote === true,
    capturedAt: input.capturedAt ?? null,
    timezone: deps.config.timezone,
    maxActive: deps.config.heldMessagesCap,
    ...(input.replacesLineId !== undefined ? { replacesLineId: input.replacesLineId } : {}),
  });
  if (row === "cap") return { kind: "subscription-required" };
  return { kind: "held", clientId: row.clientId };
}
