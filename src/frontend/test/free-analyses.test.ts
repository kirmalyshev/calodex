import { describe, expect, test } from "bun:test";
import type { ProfileResponse } from "@eait/shared/contract";
import {
  freeAnalysesLeftOf, parsePayHash, postAnalysisPaywallDue, webDockBlocked, webSells,
} from "../free-analyses.ts";

const selling = {
  yearly: { checkoutUrl: "https://pay.example/y/u", price: "€39.99", trialDays: 3, pricePerMonth: "€3.33", perMonthSave: null, save: null },
  monthly: { checkoutUrl: "https://pay.example/m/u", price: "€4.99", trialDays: 0 },
  trialDays: 3,
  exitOffer: null,
  promoCheckoutUrl: null,
  promoYearly: null,
  termsUrl: "",
  privacyUrl: "",
};
const notSelling = { ...selling, yearly: null, monthly: null };

const profile = (opts: { sells?: boolean; active?: boolean; left?: number; required?: boolean }) => ({
  paywall: opts.sells === false ? notSelling : selling,
  entitlement: { active: opts.active === true, expiresAt: null, trial: false },
  limits: {
    subscriptionRequired: opts.required ?? (opts.active !== true && (opts.left ?? 0) === 0),
    freeAnalysesLeft: opts.left ?? 0,
  },
}) as unknown as ProfileResponse;

describe("web free analyses (#3942)", () => {
  test("webSells is true only when at least one plan is configured", () => {
    expect(webSells(profile({ sells: true }))).toBe(true);
    expect(webSells(profile({ sells: false }))).toBe(false);
    expect(webSells(null)).toBe(false);
  });

  test("freeAnalysesLeftOf reports server count only while unentitled on a selling host", () => {
    expect(freeAnalysesLeftOf(profile({ left: 3 }))).toBe(3);
    expect(freeAnalysesLeftOf(profile({ left: 1 }))).toBe(1);
    expect(freeAnalysesLeftOf(profile({ left: 0 }))).toBe(0);
    expect(freeAnalysesLeftOf(profile({ left: 3, active: true }))).toBe(0);
    expect(freeAnalysesLeftOf(profile({ left: 1_000_000, sells: false }))).toBe(0);
  });

  test("webDockBlocked swaps logging for the subscribe dock only at 0 left while unentitled on a selling host", () => {
    expect(webDockBlocked(profile({ left: 3, required: false }))).toBe(false);
    expect(webDockBlocked(profile({ left: 0, required: true }))).toBe(true);
    expect(webDockBlocked(profile({ left: 0, required: true, active: true }))).toBe(false);
    expect(webDockBlocked(profile({ left: 0, required: true, sells: false }))).toBe(false);
  });

  test("postAnalysisPaywallDue is true while unentitled on a selling host", () => {
    expect(postAnalysisPaywallDue(profile({ left: 2 }))).toBe(true);
    expect(postAnalysisPaywallDue(profile({ left: 0 }))).toBe(true);
    expect(postAnalysisPaywallDue(profile({ active: true }))).toBe(false);
    expect(postAnalysisPaywallDue(profile({ sells: false }))).toBe(false);
  });

  test("parsePayHash distinguishes post_analysis, blocked, and settings", () => {
    expect(parsePayHash("#/pay?after=analysis")).toEqual({ blocked: false, afterAnalysis: true, source: "post_analysis" });
    expect(parsePayHash("#/pay?blocked")).toEqual({ blocked: true, afterAnalysis: false, source: "blocked" });
    expect(parsePayHash("#/pay")).toEqual({ blocked: false, afterAnalysis: false, source: "settings" });
  });
});
