// The ticks under a person's own message: clock, one, two, or the red "!". No "read".
//
//   sending    clock: the client keeps it and no request is in flight
//   sent       one tick: its request is in flight
//   delivered  two ticks: the server has it. The first byte of its answer (a stream writes an empty
//              line on open), a 202 or any kept answer, or the thread giving the line back
//   failed     the red "!": refused, or given up on. It stands where the ticks were, also after two:
//              a refusal can arrive once the server already has the words

export const TICKS = ["sending", "sent", "delivered", "failed"] as const;
export type Tick = (typeof TICKS)[number];

/** `sent → sending` is a request that got no answer and waits for its retry. */
export const TICK_TRANSITIONS: Record<Tick, readonly Tick[]> = {
  sending: ["sent", "delivered", "failed"],
  sent: ["delivered", "sending", "failed"],
  delivered: ["failed"],
  failed: ["sending"],
};

/** `attempt` is the turn's `clientId`, and every event of it carries it. */
export interface Delivery { state: Tick; attempt: string }

/**
 * The move, or `now` ITSELF when the table refuses it. An event of another attempt is refused, except
 * the resend of a failed message, which may go out under a new id.
 */
export function moveDelivery(now: Delivery, event: { to: Tick; attempt: string }): Delivery {
  if (!TICK_TRANSITIONS[now.state].includes(event.to)) return now;
  if (event.attempt !== now.attempt && now.state !== "failed") return now;
  return { state: event.to, attempt: event.attempt };
}

/** A turn the outbox still holds (`sending` is `Outbox.sending`). */
export const tickOfQueued = (entry: { id: string; held?: unknown }, sending: string | null): Tick =>
  entry.held !== undefined ? "failed" : entry.id === sending ? "sent" : "sending";

/** The person's own line as the thread gives it back. */
export const tickOfLine = (line: { held?: "waiting" | "failed" | undefined }): Tick =>
  line.held === "failed" ? "failed" : "delivered";
