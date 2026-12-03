// Free analyses for unentitled accounts (#3942): pure predicates and post-analysis paywall state
// shared by Home, the photo queue, `#/log`, and `#/pay`. Every count comes from `ProfileResponse.limits`
// — never a client counter.

import type { ProfileResponse } from "@eait/shared/contract";

/** Whether this host sells plans in the browser (the web equivalent of iOS `PURCHASES_CONFIGURED`). */
export const webSells = (me: Pick<ProfileResponse, "paywall"> | null | undefined): boolean =>
  me?.paywall?.yearly != null || me?.paywall?.monthly != null;

/** Free analyses left to display on Home: 0 when entitled, when the host sells nothing, or when spent. */
export const freeAnalysesLeftOf = (
  me: Pick<ProfileResponse, "paywall" | "entitlement" | "limits"> | null | undefined,
): number => {
  if (!webSells(me) || me?.entitlement?.active) return 0;
  return Math.max(0, me?.limits?.freeAnalysesLeft ?? 0);
};

/** Whether Home's upload/composer gives way to the subscribe dock (`freeAnalysesLeft === 0`, unentitled, selling host). */
export const webDockBlocked = (
  me: Pick<ProfileResponse, "paywall" | "entitlement" | "limits"> | null | undefined,
): boolean =>
  webSells(me) && !me?.entitlement?.active && me?.limits?.subscriptionRequired === true;

/** Whether a logged meal on this host should raise `#/pay` after its verdict/row is on screen. */
export const postAnalysisPaywallDue = (
  me: Pick<ProfileResponse, "paywall" | "entitlement"> | null | undefined,
): boolean =>
  webSells(me) && me != null && !me.entitlement.active;

/** Wait after a new meal row or verdict card lands on screen before raising `#/pay` (pay-row-free.html: ~1 s). */
export const POST_ANALYSIS_DELAY_MS = 1000;

/** Hash route opened after a free analysis finishes; `pay.ts` reads it to tag `source: "post_analysis"`. */
export const PAYWALL_AFTER_ANALYSIS_HASH = "#/pay?after=analysis";

/** Parse `#/pay` query state into analytics props and close behavior. */
export function parsePayHash(hash: string): {
  blocked: boolean;
  afterAnalysis: boolean;
  source: "post_analysis" | "blocked" | "settings";
} {
  const q = hash.includes("?") ? hash.slice(hash.indexOf("?") + 1) : "";
  const params = new URLSearchParams(q);
  const afterAnalysis = params.get("after") === "analysis";
  const blocked = !afterAnalysis && params.has("blocked");
  return {
    blocked,
    afterAnalysis,
    source: afterAnalysis ? "post_analysis" : blocked ? "blocked" : "settings",
  };
}

/**
 * Pending post-analysis paywall per account (localStorage): if the tab closed while a queued
 * analysis was running or before the 1 s beat elapsed, the next open on Home shows `#/pay` once.
 */
const PENDING_PREFIX = "eait:post-analysis-paywall:";

export function markPostAnalysisPaywall(uid: string): void {
  try { localStorage.setItem(PENDING_PREFIX + uid, "1"); } catch { /* storage unavailable */ }
}

export function hasPostAnalysisPaywall(uid: string): boolean {
  try { return localStorage.getItem(PENDING_PREFIX + uid) !== null; } catch { return false; }
}

export function clearPostAnalysisPaywall(uid: string): void {
  try { localStorage.removeItem(PENDING_PREFIX + uid); } catch { /* storage unavailable */ }
}
