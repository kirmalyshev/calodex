// The free-analysis count both clients draw (#4622): one formula, because the phone and the web
// answer the same question from the same server-computed limit. `sells` is the client's host
// capability — StoreKit being configured on the phone, a configured plan on the web — because a
// host that sells nothing has no free-analyses surface at all.

export interface FreeAnalysesProfile {
  entitlement?: { active: boolean } | null;
  limits?: { freeAnalysesLeft?: number } | null;
}

/** Free analyses left to display: 0 while selling is unavailable, without a profile, or entitled. */
export function freeAnalysesLeft(profile: FreeAnalysesProfile | null | undefined, sells: boolean): number {
  if (!sells || profile == null || profile.entitlement?.active === true) return 0;
  return Math.max(0, profile.limits?.freeAnalysesLeft ?? 0);
}
