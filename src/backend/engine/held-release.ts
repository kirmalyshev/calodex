// The access-grant half of the held-message chain. `photo-queue.ts` owns the scan because it owns
// the jobs the scan enqueues, while the grant paths below are modules that photo-queue itself already
// reaches through the turn pipeline. Importing the scan back from them would close a module cycle at
// load time, so this seam is deliberately tiny: it names the one follow-up every access grant shares
// and resolves the worker module only when a grant has already committed.

import type { EngineDeps } from "./deps.ts";

/**
 * Let any held words go after something may have given `userId` access. A grant is already committed
 * when this runs, so a failure here is logged rather than returned as the grant's failure. `undefined`
 * scans every account that still holds one, for grants whose beneficiary the write itself does not
 * report (a referral reward names the payer, not the referrer).
 */
export async function releaseHeldMessagesAfterAccess(deps: EngineDeps, userId?: string): Promise<void> {
  try {
    const { releaseHeldMessages } = await import("./photo-queue.ts");
    await releaseHeldMessages(deps, userId);
  } catch (e) {
    console.error(`[eait] held release scan failed: ${(e as Error)?.message ?? e}`);
  }
}
