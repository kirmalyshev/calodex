// Campaign codes (S4, #3695). A FREE code grants its days through `users.bonus_until`, the third grant
// `entitlementLive` counts — so the tier is still decided in `entitlement.ts` and nowhere here. A
// DISCOUNT code grants nothing: it resolves to the host's RevenueCat Web Billing discount code, which
// `/start/checkout` appends as `?discount_code=`. A TRIAL code grants nothing either: it resolves to
// its own RevenueCat Web Billing purchase link, whose product carries the trial. The account is an
// argument resolved from credentials, never read from the request; codes are made by the operator,
// so a client can only name one.

import type { PromoRedeemResponse } from "@eait/shared";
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

/** Redeem `input` for the caller. Free and trial: once per account, ever; discount: nothing is written. */
export async function redeemPromo(deps: EngineDeps, userId: string, input: unknown): Promise<PromoRedeemResponse | PromoRefusal> {
  const code = normalizePromoCode(input);
  const c = code === null ? null : await deps.store.promoCode(code);
  if (c === null) {
    // A sponsor code is its own table (calodex_app#4521) and answers as a free one.
    const sponsor = code === null ? "unknown" : await deps.store.redeemSponsorCode(userId, code, Date.now());
    if (sponsor !== "ok") return { kind: sponsor === "unknown" ? "promo-unknown" : "promo-already" };
    await releaseHeldMessagesAfterAccess(deps, userId);
    return { kind: "free", code: code!, percent: null, discountCode: null, trialDays: null,
      profile: (await profileView(deps, userId))! };
  }
  const now = Date.now();
  if (!live(c, now)) return { kind: "promo-expired" };
  if (c.kind === "free" || c.kind === "trial") {
    const out = await deps.store.redeemPromoCampaign(userId, c.code, now);
    if (out !== "ok") return { kind: `promo-${out}` };
    if (c.kind === "free") await releaseHeldMessagesAfterAccess(deps, userId);
  }
  return { kind: c.kind, code: c.code, percent: c.kind === "discount" ? c.percent : null,
    discountCode: c.kind === "discount" ? c.discountCode : null, trialDays: c.kind === "trial" ? c.days : null,
    profile: (await profileView(deps, userId))! };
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
