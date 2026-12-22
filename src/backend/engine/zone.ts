// Whose midnight ends the day (calodex_app#4899): the account's own, by the clock of the phone in its
// hand. `config.timezone` is the INSTANCE's zone and only the fallback for an account that never said.
//
// Every engine function dates by `deps.config.timezone`, so the zone is chosen ONCE, where a request, a
// job, a chat message or a push tick starts working for an account, and the deps handed on carry it.
// The admin's own reports span accounts and keep the instance's.
import { isTimezone } from "@eait/shared";
import type { EngineDeps } from "./deps.ts";

/** The zone an account dates its days in: its own, when a device has reported a usable one. */
export const zoneOf = (deps: EngineDeps, reported: string | null): string =>
  reported !== null && isTimezone(reported) ? reported : deps.config.timezone;

export const inZone = (deps: EngineDeps, zone: string): EngineDeps =>
  zone === deps.config.timezone ? deps : {
    ...deps, instanceZone: deps.instanceZone ?? deps.config.timezone, config: { ...deps.config, timezone: zone },
  };

/**
 * `deps` for one account's work. `device` is the zone the request itself named and who asked: it dates
 * this request, and is kept for the pushes. A browser's never replaces a phone's: the pushes follow the phone.
 */
export async function forAccount(
  deps: EngineDeps, userId: string, device?: { zone: string | null; by: "app" | "web" },
): Promise<EngineDeps> {
  const stored = await deps.store.timezoneOf(userId);
  if (!device || device.zone === null || !isTimezone(device.zone)) return inZone(deps, zoneOf(deps, stored));
  if (device.zone !== stored) {
    // Best effort, like the channel: a lost write is repeated by the next request.
    await deps.store.setTimezone(userId, device.zone, device.by).catch((e: unknown) =>
      console.error(`[eait] timezone not saved: ${(e as Error | null)?.name ?? "error"}`));
  }
  return inZone(deps, device.zone);
}
