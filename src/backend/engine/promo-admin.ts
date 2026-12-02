// Operator administration for campaign promo codes (calodex_app#3895).
//
// The redemption engine trusts the row it is handed; this file is where an operator's input earns
// that trust. A malformed or cross-kind row must never reach `promo_codes`, because the database
// check constraints correctly refuse some of it and the redeem path would treat the rest as a dead
// or meaningless code. All validation is therefore here, in one place, before the write.

import {
  type AdminPromoCode, type AdminPromoCodesResponse, type AdminPromoResponse,
} from "@eait/shared";
import type { PromoCode } from "../store.ts";
import type { EngineDeps } from "./deps.ts";
import { normalizePromoCode } from "./promo-code.ts";

export type AdminPromoFailure = { errors: string[]; status: 404 | 409 | 422 };
export type AdminPromoOutcome = { promo: AdminPromoCode } | AdminPromoFailure;

const CREATE_KEYS = new Set(["code", "kind", "days", "discountCode", "percent", "checkoutUrl", "expiresAt", "maxRedemptions"]);

const statusOf = (row: PromoCode, nowMs: number): AdminPromoCode["status"] => {
  if (row.expiresAt !== null && Date.parse(row.expiresAt) <= nowMs) return "expired";
  if (row.maxRedemptions !== null && row.redeemed >= row.maxRedemptions) return "exhausted";
  return "live";
};

const view = (row: PromoCode, nowMs: number): AdminPromoCode => ({ ...row, status: statusOf(row, nowMs) });

const intIn = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

const absent = (v: unknown): boolean => v === undefined || v === null || v === "";

function validateCreate(input: unknown, nowMs: number): { row: Omit<PromoCode, "redeemed"> } | { errors: string[] } {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return { errors: ["body must be an object"] };
  const body = input as Record<string, unknown>;
  const errors: string[] = [];
  for (const key of Object.keys(body)) if (!CREATE_KEYS.has(key)) errors.push(`${key} is not a promo-code field`);

  const code = normalizePromoCode(body.code);
  if (code === null) errors.push("code must be 3–32 characters of A–Z, 0–9, '_' or '-'");

  const kind = body.kind;
  if (kind !== "free" && kind !== "discount" && kind !== "trial") errors.push("kind must be free, discount or trial");

  const intField = (name: "days" | "maxRedemptions" | "percent", min: number, max: number, required: boolean): number | null => {
    const v = body[name];
    if (absent(v)) {
      if (required) errors.push(`${name} is required`);
      return null;
    }
    if (!intIn(v, min, max)) {
      errors.push(`${name} must be a whole number from ${min} to ${max}`);
      return null;
    }
    return v;
  };

  const rawExpires = body.expiresAt;
  let expiresAt: string | null = null;
  if (!absent(rawExpires)) {
    if (typeof rawExpires !== "string" || Number.isNaN(Date.parse(rawExpires))) {
      errors.push("expiresAt must be an ISO timestamp");
    } else if (Date.parse(rawExpires) <= nowMs) {
      errors.push("expiresAt must be in the future");
    } else {
      expiresAt = new Date(rawExpires).toISOString();
    }
  }

  const maxRedemptions = intField("maxRedemptions", 1, 2_147_483_647, false);
  let days: number | null = null;
  let discountCode: string | null = null;
  let percent: number | null = null;
  let checkoutUrl: string | null = null;

  if (kind === "free" || kind === "trial") days = intField("days", 1, 2_147_483_647, true);
  else if (body.days !== undefined && body.days !== null) errors.push("days belongs to free and trial codes, not discount");

  if (kind === "discount") {
    const raw = body.discountCode;
    if (typeof raw !== "string" || raw.trim() === "") {
      errors.push("discountCode is required");
    } else if (raw.trim().length > 128 || /\s/.test(raw.trim())) {
      errors.push("discountCode must be one non-empty word of at most 128 characters");
    } else {
      discountCode = raw.trim();
    }
    percent = intField("percent", 1, 100, true);
    if (maxRedemptions !== null) errors.push("discount codes write no redemption rows, so maxRedemptions cannot be enforced");
  } else if (body.discountCode !== undefined && body.discountCode !== null && body.discountCode !== "") {
    errors.push("discountCode belongs to discount codes");
  }
  if (kind !== "discount" && body.percent !== undefined && body.percent !== null) errors.push("percent belongs to discount codes");

  if (kind === "trial") {
    const raw = body.checkoutUrl;
    if (typeof raw !== "string" || raw.trim() === "") {
      errors.push("checkoutUrl is required");
    } else {
      try {
        const u = new URL(raw.trim());
        if (u.protocol !== "https:") errors.push("checkoutUrl must use https");
        else if (raw.trim().length > 2048) errors.push("checkoutUrl must be at most 2048 characters");
        else if (!raw.trim().includes("{userId}")) errors.push("checkoutUrl must carry {userId}, or the purchase cannot reach the account");
        else checkoutUrl = raw.trim();
      } catch {
        errors.push("checkoutUrl must be a valid https URL");
      }
    }
  } else if (body.checkoutUrl !== undefined && body.checkoutUrl !== null && body.checkoutUrl !== "") {
    errors.push("checkoutUrl belongs to trial codes");
  }

  if (errors.length > 0 || code === null || (kind !== "free" && kind !== "discount" && kind !== "trial")) return { errors };
  return { row: { code, kind, days, discountCode, percent, checkoutUrl, expiresAt, maxRedemptions } };
}

/** Create one operator campaign code. 409, rather than an overwrite, when the text is already taken. */
export async function createAdminPromoCode(deps: EngineDeps, input: unknown, nowMs = Date.now()): Promise<AdminPromoOutcome> {
  const parsed = validateCreate(input, nowMs);
  if ("errors" in parsed) return { errors: parsed.errors, status: 422 };
  if (!(await deps.store.createPromoCode(parsed.row))) return { errors: [`${parsed.row.code} already exists`], status: 409 };
  return { promo: view({ ...parsed.row, redeemed: 0 }, nowMs) };
}

/** Every campaign code, oldest decision first by code text, with status computed at read time. */
export async function listAdminPromoCodes(deps: EngineDeps, nowMs = Date.now()): Promise<AdminPromoCodesResponse> {
  return { promos: (await deps.store.promoCodes()).map((row) => view(row, nowMs)) };
}

/** Disable one code by ending it now. Idempotent because expiry is the only off switch the schema has. */
export async function disableAdminPromoCode(deps: EngineDeps, input: unknown, nowMs = Date.now()): Promise<AdminPromoResponse | AdminPromoFailure> {
  const code = normalizePromoCode(input);
  const row = code === null ? null : await deps.store.disablePromoCode(code, nowMs);
  if (row === null) return { errors: ["no such promo code"], status: 404 };
  return { promo: view(row, nowMs) };
}
