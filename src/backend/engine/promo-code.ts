// Campaign codes (S4, #3695). A FREE code grants its days through `users.bonus_until`, the third grant
// `entitlementLive` counts — so the tier is still decided in `entitlement.ts` and nowhere here. A
// DISCOUNT code grants nothing: it resolves to the host's RevenueCat Web Billing discount code, which
// `/start/checkout` appends as `?discount_code=`. A TRIAL code grants nothing either: it resolves to
// its own RevenueCat Web Billing purchase link, whose product carries the trial. The account is an
// argument resolved from credentials, never read from the request; codes are made by the operator,
// so a client can only name one.

import type { ProfileResponse, PromoRedeemResponse } from "@eait/shared";
import type { PromoCode } from "../store.ts";
import type { EngineDeps } from "./deps.ts";
import { releaseHeldMessagesAfterAccess } from "./held-release.ts";
import { profileView } from "./profile.ts";

export type PromoRefusal = { kind: "promo-unknown" | "promo-expired" | "promo-exhausted" | "promo-already" };

const CODE = /^[A-Z0-9][A-Z0-9_-]{2,31}$/;

/** What was typed, as the stored code: trimmed, upper-cased; null when it is not shaped like a code. */
export function normalizePromoCode(input: unknown): string | null {
  const c = typeof input === "string" ? input.trim().toUpperCase() : "";
  return CODE.test(c) ? c : null;
}

const live = (c: PromoCode, now: number): boolean => c.expiresAt === null || Date.parse(c.expiresAt) > now;

/**
 * The account `on`'s session belongs to now, with its profile — itself, or the survivor a sign-in
 * merged it into, followed ONCE through `mergedInto` (#1342). A redeem can commit on A and the
 * merge land before the profile read, so the read goes through here for every kind. No ids are
 * logged. Null: the account is gone for good; the caller answers what a dead session gets today.
 */
const landedOn = async (deps: EngineDeps, on: string): Promise<{ id: string; profile: ProfileResponse } | null> => {
  const own = await profileView(deps, on);
  if (own !== null) return { id: on, profile: own };
  const survivor = await deps.store.mergedInto(on);
  if (survivor === null) return null;
  const moved = await profileView(deps, survivor);
  return moved === null ? null : { id: survivor, profile: moved };
};

/**
 * Redeem `input` for the caller. Free and trial: once per account, ever; discount: nothing is written.
 * Null when the session's account is gone and no merge left a survivor — the route's dead-session
 * answer, not a refusal word.
 */
export async function redeemPromo(deps: EngineDeps, userId: string, input: unknown): Promise<PromoRedeemResponse | PromoRefusal | null> {
  const code = normalizePromoCode(input);
  const c = code === null ? null : await deps.store.promoCode(code);
  if (c === null) {
    // A sponsor code is its own table (calodex_app#4521) and answers as a free one.
    let on = userId;
    let sponsor = code === null ? "unknown" : await deps.store.redeemSponsorCode(on, code, Date.now());
    if (sponsor === "gone") {
      // The account was merged or deleted since authentication — the merge's survivor is the
      // account this session belongs to now. Followed ONCE, as the campaign branch does; a
      // second "gone" ends the session's answer.
      const survivor = await deps.store.mergedInto(on);
      if (survivor === null) return null;
      sponsor = await deps.store.redeemSponsorCode((on = survivor), code!, Date.now());
      if (sponsor === "gone") return null;
    }
    if (sponsor !== "ok") return { kind: sponsor === "unknown" ? "promo-unknown" : "promo-already" };
    // Release first, for the account the grant was written to — before any profile read, so a
    // failed read cannot skip it. The order holds for the WRITTEN account's view only: the
    // survivor's own release runs after landedOn already read its profile.
    await releaseHeldMessagesAfterAccess(deps, on);
    const landed = await landedOn(deps, on);
    if (landed === null) return null;
    if (landed.id !== on) await releaseHeldMessagesAfterAccess(deps, landed.id);
    return { kind: "free", code: code!, percent: null, discountCode: null, trialDays: null,
      profile: landed.profile };
  }
  const now = Date.now();
  if (!live(c, now)) return { kind: "promo-expired" };
  let on = userId;
  if (c.kind === "free" || c.kind === "trial") {
    let out = await deps.store.redeemPromoCampaign(on, c.code, now);
    if (out === "gone") {
      // The account was merged or deleted since authentication — the merge's survivor is the
      // account this session belongs to now. Followed ONCE; a stale `mergedInto` or a deleted
      // account ends the session's answer, not a second chase.
      const survivor = await deps.store.mergedInto(on);
      if (survivor === null) return null;
      out = await deps.store.redeemPromoCampaign((on = survivor), c.code, now);
      if (out === "gone") return null;
    }
    if (out !== "ok") return { kind: `promo-${out}` };
  }
  // Same order as the sponsor branch: the release runs for the account the code was written to,
  // THEN the profile is read — and the survivor's held messages go too when it landed elsewhere.
  if (c.kind === "free") await releaseHeldMessagesAfterAccess(deps, on);
  const landed = await landedOn(deps, on);
  if (landed === null) return null;
  if (landed.id !== on) await releaseHeldMessagesAfterAccess(deps, landed.id);
  return { kind: c.kind, code: c.code, percent: c.kind === "discount" ? c.percent : null,
    discountCode: c.kind === "discount" ? c.discountCode : null, trialDays: c.kind === "trial" ? c.days : null,
    profile: landed.profile };
}

/** What a live campaign code makes checkout do, or null when checkout ignores it. */
export type CheckoutPromo =
  | { kind: "discount"; discountCode: string; percent: number }
  | { kind: "trial"; checkoutUrl: string; days: number };

/**
 * The checkout effect of a live DISCOUNT or TRIAL code: the RevenueCat discount code and percent, or
 * the trial purchase link and its length. Unknown, malformed, expired, FREE and shape-broken rows are
 * nothing — checkout then falls back to the plan's plain link.
 */
export async function checkoutPromo(deps: EngineDeps, input: unknown, userId?: string): Promise<CheckoutPromo | null> {
  const code = normalizePromoCode(input);
  const c = code === null ? null : await deps.store.promoCode(code);
  if (c === null || !live(c, Date.now())) return null;
  if (c.kind === "discount" && c.discountCode !== null && c.percent !== null) return { kind: "discount", discountCode: c.discountCode, percent: c.percent };
  // A TRIAL is honoured only for the account that redeemed it: the cap and the once-per-account rule
  // live in `promo_redemptions`, and a checkout that skipped the read would make both decorative.
  if (c.kind === "trial" && c.checkoutUrl !== null && c.checkoutUrl !== "" && c.days !== null
      && userId !== undefined && await deps.store.hasPromoRedemption(userId, c.code)) {
    return { kind: "trial", checkoutUrl: c.checkoutUrl, days: c.days };
  }
  return null;
}
