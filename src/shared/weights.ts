// The profile's weight pair during an anonymous-session merge.
//
// `weight_kg` and `weight_measured_at` are one measurement, never two independent fields: the
// first is what the scale said, the second is what Apple Health imports compare against before
// they may replace it. The merge therefore chooses a SIDE — the session's overlay pair or the
// surviving account's pair — and writes both halves of that side together.

/** True when `incoming` is strictly newer. An unknown existing time loses — anything beats nothing. */
export function isNewerMeasurement(incoming: string, existing: string | null): boolean {
  const at = Date.parse(incoming);
  if (Number.isNaN(at)) return false;
  if (existing === null) return true;
  const prev = Date.parse(existing);
  return Number.isNaN(prev) || at > prev;
}

/** The two halves of one weight measurement, in the shape `ProfilePatch` writes them. */
export interface ProfileWeightPair {
  weight_kg: number;
  weight_measured_at: string | null;
}

/** The days one side of a merge weighed in on, typed and imported. */
export interface MergeWeightLog {
  manualWeightDates: readonly string[];
  healthWeightDates: readonly string[];
}

export interface MergeProfileWeightInput {
  /** The session's weight pair, present only when the sign-in overlay really carries a weight. */
  overlay: ProfileWeightPair | undefined;
  /** The surviving account's pre-merge pair and its half of the weigh-in log. */
  account: {
    weight_kg: number | null;
    weight_measured_at: string | null;
  } & MergeWeightLog;
  /** The anonymous session's half of the weigh-in log. */
  session: MergeWeightLog;
}

/**
 * The weight pair a merge leaves on the surviving account, or null when the merge may not touch it.
 *
 * The sign-in overlay is the gate: an account that finished onboarding sends none, and its pair is
 * exactly as it was. With an overlay the newer measurement wins by `weight_measured_at` — except on
 * a shared day whose merged-log entry is the surviving account's own.
 */
export function mergeProfileWeight(input: MergeProfileWeightInput): ProfileWeightPair | null {
  const { overlay, account, session } = input;
  if (overlay === undefined) return null;
  if (account.weight_kg === null) return overlay;

  const held = new Set([...account.manualWeightDates, ...account.healthWeightDates]);
  const accountManual = new Set(account.manualWeightDates);
  const sessionManual = new Set(session.manualWeightDates);
  const overlaps = [...session.manualWeightDates, ...session.healthWeightDates].filter((date) => held.has(date));
  // The exception is for a shared day whose LOG entry is the account's. A typed account entry
  // always is; with no typed entry on either side, the imported rows collide and the account's
  // survives. A typed session entry over an imported account one is the opposite case: the log's
  // own manual-over-imported rule keeps the session's entry, so the measurement comparison decides.
  const sameDayHeldByAccount = overlaps.some((date) => accountManual.has(date) || !sessionManual.has(date));
  const kept: ProfileWeightPair = {
    weight_kg: account.weight_kg,
    weight_measured_at: account.weight_measured_at,
  };
  if (sameDayHeldByAccount) return kept;
  return isNewerMeasurement(overlay.weight_measured_at ?? "", account.weight_measured_at) ? overlay : kept;
}
