// Onboarding content and the funnel behind it.
//
// Two jobs, and they belong together because they are two halves of one loop: the admin edits the
// words, the app reports what happened to them, and the funnel says whether the edit helped. A
// version number rides on every event so those two facts can actually be joined.
//
// What is NOT here is the sequence — that lives in `@eait/shared/onboarding.ts`, because the app
// derives the same "what comes next" without asking. This module owns storage and aggregation only.

import {
  COUNTRY_CODES, branded, DEFAULT_ONBOARDING_CONTENT, MAX_ONBOARDING_EVENTS_PER_BATCH, ONBOARDING_ACTIONS,
  ONBOARDING_PLACES, countryFromRegion, entitlementActive, entitlementLive, isReportableField, isTimezone, TEMPLATE_REF,
  localDate, localTime,
  onboardingContentFor as compiledContentFor, storedContentSet, usableContent, usableContentFor,
  DEFAULT_ORDER, FIRST_VERDICT_ARMS, FIRST_VERDICT_VERSION, isFirstVerdictArm, ONBOARDING_ORDER_VERSION, servedOrder, validateOnboardingContent, welcomeImageIn, welcomePlateIn, DEFAULT_WELCOME_IMAGE, validateOnboardingOrder,
  type AdminWindowEcho, type ContentValidation, type CountryCode, type FunnelRow, type Lang, type OnboardingContent, type OnboardingContentSet,
  type DistributionChannel, type FirstVerdictArm, type OnboardingEvent, type OnboardingFunnel, type OnboardingPlace, type OrderRefusal,
} from "@eait/shared";
import { resolveScreen, type FunnelFilters, type ServedScreen, type ServedScreens, type TemplateSlot } from "@eait/shared";
import { rendererNeeded, screensStartErrors, servedScreens, templateAssetUrl } from "./screen-templates.ts";
import type { EngineDeps } from "./deps.ts";
import { switchOn } from "./switches.ts";
import { onboardingEventContext, type AnalyticsRequest } from "./analytics.ts";
import type { AdminMetrics, AdminOnboardingAccount, AdminOnboardingEvent, AdminRange, FunnelAggregate, OnboardingExperiment, OnboardingExperimentFunnelRow, OnboardingServed, OnboardingServedRecord, OnboardingSurface, OnboardingVariant, TemplateRef } from "../store.ts";
import { adminRangeOf, adminWindowEcho } from "./admin.ts";
import { referralBonusOf } from "./entitlement.ts";

/** Every place an event may name — the questions, and the interstitial places between them. */
const PLACES: readonly string[] = ONBOARDING_PLACES;

/**
 * The copy this server serves, in ONE language.
 *
 * Falls back to that language's compiled-in copy when nothing has been saved for it, so a fresh
 * database serves a complete flow rather than an empty one, and a host whose admin has only ever
 * written German serves German to Germans and the shipped Italian to Italians. The app has the same
 * defaults compiled in — this is what makes the fetch an enhancement rather than a dependency.
 *
 * NOT ENGLISH ON A MISS. Falling back across languages would put English screens in the middle of
 * an Italian onboarding, which is the failure `LANGS_READY` exists to keep out of the picker.
 *
 * THROUGH `usableContentFor`, WHICH WRAPS THE SAME GUARD THE APP RUNS, and it earns its place here
 * for a case the app's copy cannot cover: a row saved by an OLDER BUILD of this server. The app
 * would discard such a revision on arrival and fall back — but the admin editor would load it, an
 * admin would edit two words in it, and the save would be refused for a question that has been
 * missing since before they opened the page. Serving the default instead means the editor opens on
 * something that can be saved.
 */
export async function onboardingContent(deps: EngineDeps, lang: Lang): Promise<OnboardingContent> {
  return usableContentFor(lang, await deps.store.getOnboardingContent());
}

// ── Experiments (ieat-app#2669) ───────────────────────────────────────────────────────────────
//
// A variant is a whole OnboardingContent revision for one language (and, optionally, an order of
// the places, ieat-app#2788), stored on an experiment row
// and picked server-side — the `content_version` every funnel event already carries IS the
// variant id, so nothing in the event table had to change.

/** What a caller can say about the person asking for onboarding copy. */
export interface OnboardingSignals {
  lang: Lang;
  /** Where the words will render — an experiment may rule a surface out. */
  surface: OnboardingSurface;
  /** The device locale region (or the browser's Accept-Language one): an ISO alpha-2 code. */
  region?: string | null;
  /** The device's IANA zone, for a local-hours rule. Unknown or absent means "not eligible". */
  tz?: string | null;
  /**
   * The order capability the client declared (`?order=`, ieat-app#2788). Below
   * `ONBOARDING_ORDER_VERSION` — absent included — it is enrolled in no experiment with an ordered
   * arm, and an arm it already holds serves it the live copy.
   */
  orderVersion?: number;
  /**
   * The first-verdict capability the client declared (`?verdict=`, ieat-app#3165). Below
   * `FIRST_VERDICT_VERSION` — absent included — it is enrolled in no experiment whose arms carry
   * one, and an arm it already holds serves it the live flow (`servedRaw`): an arm it cannot draw
   * would be the live flow under the arm's name, and that arm's rate would describe the live flow.
   */
  verdictVersion?: number;
  /**
   * The template renderer the client declared (`?renderer=`, ieat-app#3167). Below what an
   * experiment's templates need — absent included, which is every web request — it is enrolled in
   * no experiment holding them, and an arm it already holds serves it no screens.
   */
  renderer?: number;
}

type ClientCapability = Pick<OnboardingSignals, "orderVersion" | "verdictVersion">;

/** Whether this client can walk an arm's order. */
const readsOrder = (signals: ClientCapability): boolean => (signals.orderVersion ?? 0) >= ONBOARDING_ORDER_VERSION;

/** Whether this client can render every first-verdict arm (ieat-app#3165). */
const readsFirstVerdict = (signals: ClientCapability): boolean => (signals.verdictVersion ?? 0) >= FIRST_VERDICT_VERSION;

/**
 * FNV-1a over `userId:experimentId` — the pick inside the weights.
 *
 * Deterministic by spec, so a test can reproduce an assignment without reaching into the store,
 * and so two concurrent first requests compute the same roll for the same person. It seeds a pick,
 * it is not the assignment: the stored row is.
 */
function hashPick(userId: string, experimentId: string): number {
  let h = 0x811c9dc5;
  const s = `${userId}:${experimentId}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Whether the signals pass every rule the experiment set. A missing needed signal is a no. */
function eligible(rules: OnboardingExperiment["rules"], signals: OnboardingSignals, at: Date): boolean {
  const surfaces = rules.surfaces ?? [];
  if (surfaces.length > 0 && !surfaces.includes(signals.surface)) return false;

  const countries = rules.countries ?? [];
  if (countries.length > 0) {
    if (typeof signals.region !== "string" || signals.region.trim() === "") return false;
    if (!countries.includes(countryFromRegion(signals.region))) return false;
  }

  if (rules.hours) {
    // The zone is checked against the runtime's own list: a name Intl cannot date is "not
    // eligible", not an exception.
    if (typeof signals.tz !== "string" || !isTimezone(signals.tz)) return false;
    const hour = Number(localTime(signals.tz, at).slice(0, 2));
    const [from, to] = rules.hours;
    if (!(from <= to ? hour >= from && hour < to : hour >= from || hour < to)) return false;
  }

  return true;
}

/** The arm `seed` rolls into, by integer weight. Null when no arm carries weight. */
function pickVariant(variants: readonly OnboardingVariant[], seed: number): OnboardingVariant | null {
  const total = variants.reduce((s, v) => s + Math.max(0, v.weight), 0);
  if (total <= 0) return null;
  let roll = seed % total;
  for (const v of variants) {
    roll -= Math.max(0, v.weight);
    if (roll < 0) return v;
  }
  return variants[variants.length - 1] ?? null;
}

/**
 * The variant this user serves, or null for control.
 *
 * STICKY BY THE STORED ROW, assigned on first eligibility and never recomputed: the targeting
 * inputs drift (local hour, region, a language switch), so a user who opened onboarding at 23:00
 * keeps their variant at 09:00. `putOnboardingAssignment` returns the row that WON — under a
 * concurrent first request the answer is what is stored, not what was picked here.
 *
 * Not eligible means no row: a later request that HAS the missing signal can still enroll them.
 * A user whose language changed since assignment gets control in the new language — the row keys
 * on the experiment, which is per language.
 *
 * Never throws for a store problem: an experiment must never stop onboarding, so a failed read
 * logs one line and serves control — `switchOn`'s rule, applied to the tables behind it too.
 */
export async function assignVariant(
  deps: EngineDeps,
  userId: string,
  signals: OnboardingSignals,
  at: Date = new Date(),
): Promise<{ experiment: OnboardingExperiment; variant: OnboardingVariant } | null> {
  // OFF means invisible: no reads, no writes, every request control.
  if (!(await switchOn(deps, "onboarding.experiments"))) return null;
  try {
    const experiment = await deps.store.runningOnboardingExperiment(signals.lang);
    if (!experiment) return null;

    const stored = await deps.store.onboardingAssignment(userId, experiment.id);
    if (stored) {
      const variant = experiment.variants.find((v) => v.content.version === stored.variant_id);
      return variant ? { experiment, variant } : null;
    }

    if (!eligible(experiment.rules, signals, at)) return null;
    // An ordered arm closes the WHOLE experiment to a client that cannot walk it, rather than handing
    // it control: control would then be the arm the old builds are in, and the arms would stop
    // comparing like with like.
    if (experiment.variants.some((v) => v.order) && !readsOrder(signals)) return null;
    if (experiment.variants.some((v) => v.firstVerdict) && !readsFirstVerdict(signals)) return null;
    // The same rule for template screens (ieat-app#3167): a client that cannot draw every arm's
    // templates enters no arm, so control never ends up holding only the old builds.
    if ((await rendererNeeded(deps, experiment.variants)) > (signals.renderer ?? 0)) return null;
    const picked = pickVariant(experiment.variants, hashPick(userId, experiment.id));
    if (!picked) return null;

    const row = await deps.store.putOnboardingAssignment(userId, experiment.id, picked.content.version);
    const variant = experiment.variants.find((v) => v.content.version === row.variant_id);
    return variant ? { experiment, variant } : null;
  } catch (err) {
    console.error(`[eait] onboarding experiment read failed for ${signals.lang}`, err);
    return null;
  }
}

/**
 * The copy this server serves — the assigned variant when one applies, control otherwise.
 *
 * The words half of `onboardingServedFor` — for a caller that needs no order: `web/start.ts`'s
 * pages past the walk and `chat.ts` (ieat-app#2669). A variant that fails the shape check the app runs
 * falls back BLOCK BY BLOCK to control, through the same `usableContent` — an experiment that was
 * not saved for every field cannot produce a flow that skips a question.
 *
 * `userId` may be null: `/start`'s front door and pre-account question walk render before an
 * account exists, and a visitor nobody can assign is control by definition.
 */
export async function onboardingContentFor(
  deps: EngineDeps,
  userId: string | null,
  signals: OnboardingSignals,
): Promise<OnboardingContent> {
  // The WORDS a client with these signals is shown — the same rule as the order, so a reader quoting
  // them (the chat resolving a stored ask line, a /start page) says what that client's screen said
  // (ieat-app#2788). A caller that cannot walk an ordered arm it holds reads the live copy, because
  // that is what such a client renders.
  return (await onboardingServedFor(deps, userId, signals)).content;
}

/**
 * `onboardingContentFor` with the arm's ORDER beside the words (ieat-app#2788) — what
 * `GET /v1/onboarding` answers. The order is only ever handed to a client that declared it can walk
 * one. A client below that holding an ordered arm already (assigned on another surface or a newer
 * build) gets the live copy and no order: the words of an arm walked in the wrong order would be a
 * third arm nobody designed, and its events then count as fell back, beside the arm's rate.
 */
export async function onboardingServedFor(
  deps: EngineDeps,
  userId: string | null,
  signals: OnboardingSignals,
  at: Date = new Date(),
): Promise<{ content: OnboardingContent; order?: readonly OnboardingPlace[]; firstVerdict?: FirstVerdictArm; screens?: ServedScreens; experiment?: { id: string; arm: string } | null }> {
  const control = usableContentFor(signals.lang, await deps.store.getOnboardingContent());
  const served = await servedRaw(deps, userId, signals, control, at);
  // The ONE place stored and variant copy is branded: the editor and the clone read it raw.
  return { ...served, content: branded(withPlate(served.content, control, signals.region)) };
}

/**
 * `onboardingServedFor` for `GET /v1/onboarding`, and a record of what it served (ieat-app#3194):
 * the version, language, surface and each slot's template, which the admin's journal joins to a
 * run. The record is an afterthought to the answer — a failure to write it is logged, never thrown.
 */
export async function serveOnboarding(
  deps: EngineDeps,
  userId: string,
  signals: OnboardingSignals,
  at: Date = new Date(),
): ReturnType<typeof onboardingServedFor> {
  const served = await onboardingServedFor(deps, userId, signals, at);
  const screens: OnboardingServed["screens"] = {};
  for (const [slot, s] of Object.entries(served.screens?.slots ?? {}) as [TemplateSlot, ServedScreen][]) {
    screens[slot] = { template: s.template, version: s.version };
  }
  const version = served.content.version;
  // Not awaited: the answer does not wait on its own bookkeeping. The log names no account and
  // carries no driver message (one can quote the user id): the error's name and code only.
  void (async () => deps.store.recordOnboardingServed(userId, { contentVersion: version, lang: signals.lang, surface: signals.surface, screens, experiment: served.experiment ?? null }))()
    .catch((err: unknown) => {
      const e = err as { name?: unknown; code?: unknown } | null;
      console.error(`[eait] onboarding serving not recorded (content v${version}, ${signals.surface}): ${String(e?.name ?? "Error")} ${String(e?.code ?? "")}`.trimEnd());
    });
  return served;
}

/** An arm held from a capable client, asked for by one that is not, is the live flow. */
const drawsArm = (variant: OnboardingVariant, signals: ClientCapability): boolean =>
  !(variant.order && !readsOrder(signals)) && !(variant.firstVerdict && !readsFirstVerdict(signals));

async function servedRaw(
  deps: EngineDeps,
  userId: string | null,
  signals: OnboardingSignals,
  control: OnboardingContent,
  at: Date,
): Promise<{ content: OnboardingContent; order?: readonly OnboardingPlace[]; firstVerdict?: FirstVerdictArm; screens?: ServedScreens; experiment?: { id: string; arm: string } | null }> {
  if (userId === null) return { content: control };
  const assigned = await assignVariant(deps, userId, signals, at);
  if (!assigned) return { content: control };
  const { order, firstVerdict } = assigned.variant;
  if (!drawsArm(assigned.variant, signals)) return { content: control };
  // Screens only to a client that can draw them (ieat-app#3167); never throws.
  const screens = await servedScreens(deps, assigned.variant, signals.lang, signals.tz, signals.renderer ?? 0, at);
  const content = usableContent(assigned.variant.content, control);
  const servedArm = content.version === assigned.variant.content.version;
  return {
    content,
    ...(order ? { order } : {}),
    ...(firstVerdict ? { firstVerdict } : {}),
    ...(screens ? { screens } : {}),
    experiment: servedArm ? { id: assigned.experiment.id, arm: String(assigned.variant.content.version) } : null,
  };
}

/**
 * Save admin-edited copy for ONE language, leaving the other seven exactly as they were.
 *
 * THE MERGE IS THE STORE'S. This used to read the whole set, spread its own language over it and
 * write the lot back — safe while nobody else is saving, and a lost update the moment two admins
 * save two languages at once. `putOnboardingContent` does it with `jsonb_set` on the locked row.
 *
 * The version is assigned by the STORE, not accepted from the admin and no longer computed here:
 * it is the join key between a funnel row and the words that produced it, and an admin who saves
 * twice with the same number silently merges two experiments into one meaningless average. Two
 * concurrent saves computing it from the same read did exactly that.
 *
 * ONE COUNTER ACROSS ALL EIGHT LANGUAGES. Counting per language would let a German save and an
 * English save both land on 7 — two revisions, different words, one number, which is the same
 * meaningless average wearing a translation. The compiled-in revisions share a number because they
 * ARE one editorial revision; every save after that takes the next number nobody has used, in
 * whichever language it was made. What is passed from here is only the FLOOR, which is a compiled-in
 * constant rather than a read.
 */
export async function saveOnboardingContent(
  deps: EngineDeps,
  input: unknown,
  lang: Lang,
): Promise<ContentValidation> {
  // The validator wants a version, so it gets the FLOOR — the compiled-in revision plus one, which
  // is the lowest number a save may land on. The store decides the real one against the row it is
  // writing, under its lock, and hands it back; that number is what goes to the admin, because a
  // concurrent save in another language may legitimately have taken the one asked for.
  const floor = compiledContentFor(lang).version + 1;
  const withVersion =
    typeof input === "object" && input !== null
      ? { ...(input as Record<string, unknown>), version: floor }
      : input;

  const result = validateOnboardingContent(withVersion);
  if (!result.ok) return result;
  const missing = await missingPlatePhoto(deps, result.content);
  if (missing) return { ok: false, errors: [missing] };
  const version = await deps.store.putOnboardingContent(lang, result.content, floor);
  return { ...result, content: { ...result.content, version } };
}

/** A welcome plate naming a photo nobody uploaded would leave every phone on the default forever. */
async function missingPlatePhoto(deps: EngineDeps, content: OnboardingContent): Promise<string | null> {
  const { plate, plates } = content.welcome;
  const named: [string, string][] = [
    ...(plate ? [["welcome.plate", plate.photo] as [string, string]] : []),
    ...Object.entries(plates ?? {}).map(([c, p]) => [`welcome.plates.${c}`, p.photo] as [string, string]),
  ];
  const known = await deps.store.knownTemplateAssets(named.map(([, sha]) => sha));
  const missing = named.find(([, sha]) => !known.has(sha));
  return missing ? `${missing[0]}.photo: no such image — upload it first` : null;
}

/** The live copy with its plate resolved for one reader: the uploaded one, else their country's
 *  bundled one. An experiment arm never carries its own upload: welcome and every paywall must draw
 *  one plate (#2857), and only the live copy reaches them all. */
function withPlate(content: OnboardingContent, control: OnboardingContent, region: string | null | undefined): OnboardingContent {
  const { plate: _own, plates: _map, ...welcome } = content.welcome;
  const plate = welcomePlateIn(control.welcome, region);
  const image = welcomeImageIn(welcome.image, region);
  return {
    ...content,
    welcome: plate ? { ...welcome, plate } : image === DEFAULT_WELCOME_IMAGE ? welcome : { ...welcome, image },
  };
}

/** The arm this account already holds, read without assigning one. A failed read is control. */
async function assignedArm(deps: EngineDeps, userId: string, lang: Lang): Promise<OnboardingVariant | undefined> {
  if (!(await switchOn(deps, "onboarding.experiments"))) return undefined;
  try {
    const experiment = await deps.store.runningOnboardingExperiment(lang);
    const stored = experiment && await deps.store.onboardingAssignment(userId, experiment.id);
    return stored ? experiment.variants.find((v) => v.content.version === stored.variant_id) : undefined;
  } catch (err) {
    console.error(`[eait] onboarding experiment read failed for ${lang}`, err);
    return undefined;
  }
}

/** The same plate for a surface that reads no onboarding copy (the paywalls): an upload, and the
 *  bundled hero when it is not the default. The words the welcome was served (`servedRaw`'s
 *  checks), and it enrols nobody. */
export async function welcomeHeroFor(deps: EngineDeps, userId: string, lang: Lang, client: ClientCapability & Pick<OnboardingSignals, "region">) {
  const control = await onboardingContent(deps, lang);
  const arm = await assignedArm(deps, userId, lang);
  const { welcome } = arm && drawsArm(arm, client) ? usableContent(arm.content, control) : control;
  // The image is the arm's and the upload is the live copy's, as `withPlate` serves the welcome.
  const plate = welcomePlateIn(control.welcome, client.region);
  const image = welcomeImageIn(welcome.image, client.region);
  return { ...(plate ? { plate } : {}), ...(image === DEFAULT_WELCOME_IMAGE ? {} : { image }) };
}

/** Restore the shipped copy for one language. The undo button for an edit that went wrong. */
export async function resetOnboardingContent(deps: EngineDeps, lang: Lang): Promise<OnboardingContent> {
  const floor = compiledContentFor(lang).version + 1;
  const restored = { ...compiledContentFor(lang), version: floor };
  return { ...restored, version: await deps.store.putOnboardingContent(lang, restored, floor) };
}


/**
 * Accept a batch of funnel events.
 *
 * SANITISED, NOT TRUSTED. The app is the only intended caller, but the route is authenticated with
 * a user's own token, so anything here reaches the table if it is let through:
 *
 *   - an unknown `place` or `action` becomes a row nobody's query counts, and a funnel with an
 *     unbounded vocabulary cannot be indexed or read;
 *   - `value` is dropped for any field not on the reportable list, which is the mechanism that
 *     keeps body weight and free text out of analytics even if a client sends them. The rule is
 *     enforced on the WRITE — a client-side promise about what it sends is not a control;
 *   - strings are truncated, because an event id is a primary key and a megabyte of it is a
 *     denial-of-service with extra steps.
 *
 * Returns how many rows were new. A duplicate is not an error: the app retries batches.
 */
export async function recordOnboardingEvents(
  deps: EngineDeps,
  userId: string,
  events: unknown,
  request: AnalyticsRequest,
): Promise<number> {
  if (!Array.isArray(events)) return 0;

  const clean: OnboardingEvent[] = [];
  for (const raw of events.slice(0, MAX_ONBOARDING_EVENTS_PER_BATCH)) {
    if (typeof raw !== "object" || raw === null) continue;
    const e = raw as Record<string, unknown>;

    const id = str(e.id, 100);
    const sessionId = str(e.sessionId, 100);
    const place = str(e.place, 40);
    const action = str(e.action, 20);
    if (!id || !sessionId) continue;
    if (!PLACES.includes(place)) continue;
    if (!(ONBOARDING_ACTIONS as readonly string[]).includes(action)) continue;

    const field = str(e.field, 40);
    const contentVersion = Number.isInteger(e.contentVersion) ? (e.contentVersion as number) : 0;
    const ms = Number.isFinite(e.ms) ? Math.max(0, Math.round(e.ms as number)) : undefined;
    // The privacy rule, enforced server-side. A value for a field that is not enumerated is
    // discarded rather than the event being rejected — losing one column beats losing the funnel.
    const value = field && isReportableField(field) ? str(e.value, 120) : "";
    const template = str(e.template, 72);
    // Client-reported like `template` (ieat-app#3401): the offering the device had drawn, a label
    // only — bounded, and only carried when non-empty.
    const paywallOffering = str(e.paywallOffering, 72);

    clean.push({
      id,
      sessionId,
      place: place as OnboardingPlace,
      action: action as OnboardingEvent["action"],
      contentVersion,
      at: isoOrNow(e.at),
      ...(ms !== undefined ? { ms } : {}),
      ...(field ? { field } : {}),
      ...(value ? { value } : {}),
      ...(TEMPLATE_REF.test(template) ? { template } : {}),
      ...(paywallOffering ? { paywallOffering } : {}),
    });
  }

  if (clean.length === 0) return 0;
  // The context is the SERVER's to stamp (ieat-app#3196): the request's headers, the account's row
  // and its held arm. Of the body, only `template` and `paywallOffering` are read; every other
  // context-shaped key is not.
  const context = await onboardingEventContext(deps, userId, request).catch((e: unknown) => {
    const err = e as { name?: string; code?: string } | null;
    console.error(`[eait] onboarding: event context read failed: ${err?.name ?? "error"} ${err?.code ?? "-"}`);
    return { ...request, lang: null, country: null, experiment_id: null, arm: null, template: null, paywall_offering: null };
  });
  return deps.store.recordOnboardingEvents(userId, clean, context);
}

/**
 * The numbers past the funnel (#377).
 *
 * ONE PAIR THAT MATTERS, not a wall. The funnel answers how far into onboarding people get and
 * nothing else; these answer the two questions an operator acts on — **what is being spent** (the
 * bill, per day beside the count) and **whether anybody came back**.
 *
 * SPEND IS WHAT THE PROVIDER REPORTED (#484): `costUsd` is a floor whenever `unpriced` is not
 * zero, and nothing here prices a call itself.
 */
export async function adminMetrics(
  deps: EngineDeps,
  window: number | { days?: number; from?: Date | null; to?: Date | null },
): Promise<AdminMetrics & { range: AdminWindowEcho; timezone: string }> {
  const ask = typeof window === "number" ? { days: window } : window;
  return {
    ...await deps.store.adminMetrics({
      ...ask,
      today: localDate(deps.config.timezone),
      timezone: deps.config.timezone,
    }),
    range: adminWindowEcho(ask),
    // The zone the days above are dated in — the same field pushOpenView already carries. The
    // page's comparison card walks instance-zone days, so it cannot guess it (#2779).
    timezone: deps.config.timezone,
  };
}

/** The funnel, in the canonical row order — including legacy rows no current walk emits. */
export async function onboardingFunnel(
  deps: EngineDeps, range: AdminRange & { days?: number } | number, includeTesters = false, filters: FunnelFilters = {},
): Promise<OnboardingFunnel> {
  const ask = adminRangeOf(range, 30, 365);
  // TESTERS out unless asked (ieat-app#2899): a TestFlight sandbox purchase is not a conversion.
  const agg = await deps.store.onboardingFunnel(ask, deps.config.campaignStaffIds, includeTesters, filters);
  // THE NEWEST REVISION IN ANY LANGUAGE, because the counter is one counter (`store.putOnboardingContent`) and
  // this row names which words the numbers below were collected against. Reading English's alone
  // would report a stale number on a host whose last edit was German.
  const set = storedContentSet(await deps.store.getOnboardingContent());
  const contentVersion = Math.max(
    DEFAULT_ONBOARDING_CONTENT.version,
    ...Object.values(set).map((c) => c?.version).filter((v): v is number => typeof v === "number"),
  );
  // The canonical row order, which is what makes a drop between two rows readable as a drop.
  // `signup` is a legacy row in it: old builds' events still validate and read here. While an
  // experiment with an ordered arm runs this mixes arms walked in other orders; each arm's own
  // table (`onboardingExperiments`) reads in that arm's order (ieat-app#2788).
  const order = ONBOARDING_PLACES as readonly OnboardingPlace[];
  const byPlace = new Map(agg.rows.map((r) => [r.place, r]));

  const rows: FunnelRow[] = order.map((place) => {
    const r = byPlace.get(place);
    return {
      place,
      views: r?.views ?? 0,
      people: r?.people ?? 0,
      reached: agg.reached[place] ?? 0,
      answers: r?.answers ?? 0,
      backs: r?.backs ?? 0,
      rejects: r?.rejects ?? 0,
      medianMs: r?.medianMs ?? null,
    };
  });

  return {
    sessions: agg.sessions,
    completed: agg.completed,
    paid: paidStep(agg.paid),
    range: adminWindowEcho(ask),
    contentVersion,
    paywallSince: agg.paywallSince,
    rows,
    dimensions: agg.dimensions,
    builds: agg.builds,
  };
}

/**
 * Which plan a stored product id names — the same month-beats-year test the web client's
 * renewal line and `referralRewardDays` apply (minus the latter's config ceiling): `month`
 * means monthly, `year|annual` yearly, anything else is reported as itself rather than
 * guessed. A lifetime unlock is its own column, not a name test.
 */
export function productPlan(productId: string, lifetimeProductId: string | null): "lifetime" | "monthly" | "yearly" | "other" {
  if (lifetimeProductId !== null) return "lifetime";
  if (/month/i.test(productId)) return "monthly";
  if (/year|annual/i.test(productId)) return "yearly";
  return "other";
}

/** The aggregate's product counts classified into the funnel's paid step. */
function paidStep(paid: FunnelAggregate["paid"]): OnboardingFunnel["paid"] {
  const out = { converted: paid.converted, viaPaywall: paid.viaPaywall, trial: paid.trial, lifetime: 0, monthly: 0, yearly: 0, other: 0, medianMs: paid.medianMs };
  for (const p of paid.products) {
    if (p.lifetime) { out.lifetime += p.n; continue; }
    out[productPlan(p.productId, null)] += p.n;
  }
  return out;
}

/**
 * One row of the per-account funnel (kirmalyshev/calodex#812) — who started, how far they
 * got, and what their account's own entitlement record says. `paywall` and `paid` are the
 * engine's verdicts over the store's raw fields.
 */
export interface AdminOnboardingUserRow {
  userId: string;
  lang: string;
  country: string | null;
  startedAt: string | null;
  lastPlace: string | null;
  sessions: number;
  completed: boolean;
  /**
   * The paywall stood in this run's path: a screen that presents it (`summary`, `health`) or
   * the sheet itself (`paywall`) was seen and no recorded grant predates that view — an
   * already-entitled account is walked past it instead.
   * The caveat `paid.medianMs` carries applies here too: each grant clock keeps its LATEST
   * event, so a renewal after the run reads "entitled after the view" for an account that was
   * already paying when it saw the screen.
   */
  paywall: boolean;
  /**
   * The sheet's own answer, from the newest `paywall` event carrying a value —
   * `purchased` / `declined` / `failed`, or null on a run whose build never recorded the
   * place (ieat-app#3136). Rendered beside `lastPlace`, so a decline reads "paywall · declined".
   */
  paywallResult: string | null;
  /** Whether the exit offer was shown, off the stored funnel evidence (the `paywall_offer` place,
   *  or 1.1.52's `paywall` row stamped `exit_offer`). */
  exitOfferSeen: boolean;
  /** What the offer came to: bought when RevenueCat logged an `exit_offer` purchase at or after
   *  the exposure itself; declined otherwise. Null when the offer never showed. */
  exitOfferResult: "declined" | "bought" | null;
  /**
   * The account's conversion state off its server-side record, or null — `trial` when the
   * current period is one, else the plan the product id names (the exclusive kind; the
   * aggregate's `paid.trial` is instead an OVERLAY counted beside its plan). `msFromStart` is
   * the time from this run's start to the earliest instant either grant clock holds — exactly
   * the first grant only when nothing newer overwrote its clock, and null when the grant
   * predates the run (the record says "already paying", not "this run converted"), when the
   * record holds no grant clock, or when the run has no events in the window.
   *
   * `live` is whether the record still ENTITLES, not whether it exists — a record outlives
   * the access it granted. For a trial the gate is `entitlementActive` on its own expiry: a
   * bonus week beside it makes the account entitled, never makes the trial still running.
   * For a paid plan it is `entitlementLive` whole — a cancelled monthly beside a dated
   * referral week or a banked bank still reads live, the way `adminUsers`' `entitled` does.
   */
  paid: { kind: "trial" | "monthly" | "yearly" | "lifetime" | "other"; productId: string; msFromStart: number | null; live: boolean } | null;
  /** How the app was distributed, as it last reported (ieat-app#2899); null before a build sent one. */
  channel: DistributionChannel | null;
  /** The record's latest grant came from RevenueCat's sandbox. */
  sandbox: boolean;
}

function flowRow(a: AdminOnboardingAccount, now: number): AdminOnboardingUserRow {
  let paid: AdminOnboardingUserRow["paid"] = null;
  const e = a.entitlement;
  if (e !== null) {
    const kind = e.trial === true && e.lifetimeProductId === null
      ? "trial" : productPlan(e.productId, e.lifetimeProductId);
    const live = kind === "trial" ? entitlementActive(e.expiresAt, now)
      : entitlementLive(e, now, referralBonusOf(e, a.bonusUntil, a.bankedDays, now).end);
    const delta = a.entitledAt !== null && a.startedAt !== null
      ? Date.parse(a.entitledAt) - Date.parse(a.startedAt) : null;
    paid = { kind, live, productId: e.lifetimeProductId ?? e.productId, msFromStart: delta !== null && delta >= 0 ? delta : null };
  }
  const exitBought = a.exitOfferBoughtAt !== null && a.exitOfferSeenAt !== null
    && Date.parse(a.exitOfferBoughtAt) >= Date.parse(a.exitOfferSeenAt);
  return {
    userId: a.userId, lang: a.lang, country: a.country,
    startedAt: a.startedAt, lastPlace: a.lastPlace,
    sessions: a.sessions, completed: a.completed,
    paywall: a.sawPaywallAt !== null && (a.entitlement === null
      || (a.entitledAt !== null && Date.parse(a.entitledAt) > Date.parse(a.sawPaywallAt))),
    paywallResult: a.paywallResult,
    exitOfferSeen: a.exitOfferSeen,
    exitOfferResult: !a.exitOfferSeen ? null : exitBought ? "bought" : "declined",
    paid,
    channel: a.channel,
    sandbox: a.entitlement?.sandbox === true,
  };
}

/**
 * The per-account funnel list (kirmalyshev/calodex#812): the same window and the same
 * staff-excluded population as `onboardingFunnel`, one row per account, newest first.
 */
export async function adminOnboardingUsers(
  deps: EngineDeps,
  query: { range?: AdminRange & { days?: number } | number; cursor?: string; limit?: number; leftAt?: string; includeTesters?: boolean; filters?: FunnelFilters },
): Promise<{ accounts: AdminOnboardingUserRow[]; nextCursor: string | null; range: AdminWindowEcho }> {
  const ask = adminRangeOf(query.range ?? 30, 30, 365);
  const page = await deps.store.adminOnboardingFlow({
    range: ask, staffIds: deps.config.campaignStaffIds,
    ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
    ...(query.limit !== undefined ? { limit: query.limit } : {}),
    ...(query.leftAt !== undefined ? { leftAt: query.leftAt } : {}),
    ...(query.includeTesters === true ? { includeTesters: true } : {}),
    ...(query.filters !== undefined ? { filters: query.filters } : {}),
  });
  const now = Date.now();
  return { accounts: page.rows.map((a) => flowRow(a, now)), nextCursor: page.nextCursor, range: adminWindowEcho(ask) };
}

/**
 * ONE account's onboarding flow, for the Accounts detail and the funnel list's expansion
 * (kirmalyshev/calodex#812): the summary row plus every stored event, oldest first — the
 * client groups them by `session_id`. Scoped by the `userId` argument; a staff account named
 * outright is answered, as every other account-detail read answers it. Null when no such account.
 */
export async function adminUserOnboarding(
  deps: EngineDeps, userId: string,
): Promise<(AdminOnboardingUserRow & { events: AdminOnboardingEvent[]; runs: AdminOnboardingRun[] }) | null> {
  const { rows } = await deps.store.adminOnboardingFlow({ userId, range: { from: null, to: null } });
  const a = rows[0];
  if (a === undefined) return null;
  const events = a.events ?? [];
  return { ...flowRow(a, Date.now()), events, runs: await onboardingRuns(deps, userId, events) };
}

/**
 * One run (a `session_id`) as it was served (ieat-app#3194). `served` is the serving of the run's
 * content version with the latest stamp at or before the run's first event — or, when none precedes
 * it, the earliest within `SERVED_DRIFT_MS` after (the client's clock) — or null: "not recorded",
 * never a guess. `lang` and `copy` need that record.
 */
export interface AdminOnboardingRun {
  sessionId: string;
  contentVersion: number;
  /**
   * The account's arm: `arm` is the experiments table's label, "control" or "variant N" (1-based).
   * Only an arm held at the time of the run counts: from `assigned_at` (client-clock drift allowed)
   * to the experiment's `stopped_at`. `fellBack`: the account held that arm then, but this run
   * showed another version — claimed only when a serving was recorded for the run. Null: no arm
   * held then; two held arms at this version (ambiguous); or no recorded serving to fall back from.
   */
  experiment: { id: string; arm: string; fellBack: boolean } | null;
  lang: Lang | null;
  served: { at: string; surface: OnboardingSurface; screens: OnboardingServed["screens"] } | null;
  /**
   * Each place's words as served, a plain-text render keyed by place — a template's where one
   * replaced the beat. Places whose words are code, or that the kept copy lacks, are absent. Null
   * when nothing recorded the serving, or nothing keeps exactly this version's words.
   */
  copy: Record<string, string> | null;
}

/** How far a client's clock may run behind the server's when a run is matched to its serving. */
const SERVED_DRIFT_MS = 2 * 60_000;

const armLabel = (e: OnboardingExperiment, i: number) => (e.variants[i]!.control === true ? "control" : `variant ${i + 1}`);

export async function onboardingRuns(deps: EngineDeps, userId: string, events: AdminOnboardingEvent[]): Promise<AdminOnboardingRun[]> {
  if (events.length === 0) return [];
  const served = await deps.store.onboardingServed(userId);
  const experiments = await deps.store.listOnboardingExperiments();
  const held: { e: OnboardingExperiment; i: number; assignedAt: number }[] = [];
  for (const e of experiments) {
    const as = await deps.store.onboardingAssignment(userId, e.id);
    const i = as ? e.variants.findIndex((x) => x.content.version === as.variant_id) : -1;
    if (i >= 0) held.push({ e, i, assignedAt: Date.parse(as!.assigned_at) });
  }
  const stored = storedContentSet(await deps.store.getOnboardingContent());
  const firsts = new Map<string, AdminOnboardingEvent>();
  for (const e of events) if (!firsts.has(e.sessionId)) firsts.set(e.sessionId, e);
  const runs: AdminOnboardingRun[] = [];
  for (const first of firsts.values()) {
    const v = first.contentVersion;
    const rec = servedFor(served, v, first.at);
    // Only the arms the account held AT THE TIME of the run count: from the assignment to the
    // experiment's stop. Unlike the experiment funnel's strict `e.at >= assigned_at`, the start
    // allows the client-clock drift, since a run's first event is stamped by the phone.
    const t = Date.parse(first.at);
    const live = held.filter((h) => h.assignedAt <= t + SERVED_DRIFT_MS
      && (h.e.stopped_at === null || t <= Date.parse(h.e.stopped_at)));
    // The arm this run showed (two at one version — controls cloning the same live copy — is
    // ambiguous: none); else the one arm held, in the served language when known: it fell back.
    const exacts = live.filter((h) => h.e.variants[h.i]!.content.version === v);
    const exact = exacts.length === 1 ? exacts[0]! : null;
    const others = rec === null ? [] : live.filter((h) => h.e.lang === rec.lang);
    const hit = exacts.length > 0 ? exact : others.length === 1 ? others[0]! : null;
    const experiment = hit ? { id: hit.e.id, arm: armLabel(hit.e, hit.i), fellBack: hit !== exact } : null;
    const places = new Set(events.filter((e) => e.sessionId === first.sessionId).map((e) => e.place));
    runs.push({
      sessionId: first.sessionId, contentVersion: v, experiment, lang: rec?.lang ?? null,
      served: rec ? { at: rec.servedAt, surface: rec.surface, screens: rec.screens } : null,
      copy: rec ? await runCopy(deps, experiments, stored, v, rec, places) : null,
    });
  }
  return runs;
}

/** Key order is not part of a serving (jsonb compares the same way). */
const servingKey = (r: OnboardingServed) => JSON.stringify([r.contentVersion, r.lang, r.surface,
  Object.entries(r.screens).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, s]) => [k, s!.template, s!.version])]);

/**
 * The latest serving of `v` at or before `at`; else the earliest within the drift after it; else
 * null. A DIFFERENT serving on each side of `at` (within the drift), or two different ones within the
 * drift after it with none before, is ambiguous — either could be
 * this run's — so null too; the same serving on both sides is not.
 */
function servedFor(rows: OnboardingServedRecord[], v: number, at: string): OnboardingServedRecord | null {
  const t = Date.parse(at);
  const same = rows.filter((r) => r.contentVersion === v);
  const before = same.filter((r) => Date.parse(r.servedAt) <= t);
  const after = same.filter((r) => Date.parse(r.servedAt) > t && Date.parse(r.servedAt) <= t + SERVED_DRIFT_MS);
  if (before.length > 0) {
    const pick = before.reduce((m, r) => (r.servedAt >= m.servedAt ? r : m));
    return after.some((r) => servingKey(r) !== servingKey(pick)) ? null : pick;
  }
  // ponytail: the drift only covers a client clock BEHIND the server; one running ahead can match a
  // later serving of the same version as "before". Bound it both ways if that shows up in the journal.
  if (new Set(after.map(servingKey)).size > 1) return null;
  return after.length > 0 ? after.reduce((m, r) => (r.servedAt < m.servedAt ? r : m)) : null;
}

/** A fallback with no blocks: what `usableContent` swaps in for an unusable block reads as "not kept". */
const NOT_KEPT = {} as OnboardingContent;

/**
 * The words of version `v` in the served language, from what holds exactly them: the arm whose
 * version it is (by version alone — a version names one arm, whoever was assigned), or the stored
 * row's own copy for that language when it IS version `v`. Only the blocks the phone would have used:
 * `usableContent` swaps an incomplete block for the fallback's, so that block is absent here, never
 * raw words. Compiled copy is never used: it changes without a version bump.
 */
async function runCopy(
  deps: EngineDeps, experiments: OnboardingExperiment[], stored: OnboardingContentSet, v: number,
  rec: OnboardingServedRecord, places: Set<string>,
): Promise<Record<string, string> | null> {
  const arm = experiments.flatMap((e) => (e.lang === rec.lang ? e.variants : [])).find((x) => x.content.version === v);
  const row = stored[rec.lang];
  const raw = arm ? arm.content : row?.version === v ? row : null;
  if (raw === null) return null;
  const usable = usableContent(raw, NOT_KEPT);
  if (usable === NOT_KEPT) return null;
  const content = branded(usable as Partial<OnboardingContent>);
  const copy: Record<string, string> = {};
  for (const place of places) {
    const text = placeCopy(content, place);
    if (text) copy[place] = text;
  }
  for (const [slot, ref] of Object.entries(rec.screens) as [TemplateSlot, TemplateRef][]) {
    if (!places.has(slot)) continue;
    const t = await deps.store.screenTemplate(ref.template, ref.version);
    const s = t ? resolveScreen(t, rec.lang, templateAssetUrl) : null;
    copy[slot] = s ? screenCopy(s)
      : t ? `template ${ref.template}@v${ref.version} has no ${rec.lang} copy`
      : `template ${ref.template}@v${ref.version} not found`;
  }
  return copy;
}

const lines = (xs: readonly string[] | undefined) => (xs ?? []).filter((x) => x !== "");

/** One place's admin-editable words, as text. Null where the words are code (`baseline`, `prelim`, `paywall`) or not kept. */
function placeCopy(c: Partial<OnboardingContent>, place: string): string | null {
  const screen = c.screens?.find((s) => s.id === place);
  if (screen) {
    const asks = Object.values(screen.asks ?? {}).flatMap((a) => lines(a.lines));
    const options = Object.values(screen.options ?? {}).map((o) => `• ${o.label}`);
    return [...asks, ...options].join("\n") || null;
  }
  const join = (xs: string[]) => xs.join("\n") || null;
  switch (place) {
    case "welcome": return c.welcome ? join([...lines(c.welcome.lines), `[${c.welcome.cta}]`, `[${c.welcome.signin}]`]) : null;
    case "summary": return c.summary ? join([...lines(c.summary.lines), `[${c.summary.cta}]`]) : null;
    case "signup": return c.signup ? join(lines([c.signup.heading, c.signup.line])) : null;
    case "health": return c.health ? join(lines([c.health.title, c.health.body])) : null;
    default: return null;
  }
}


/** A served template as text, block by block. */
function screenCopy(s: ServedScreen): string {
  return s.blocks.flatMap((b) => {
    switch (b.type) {
      case "headline": case "body": return [s.strings[b.text] ?? ""];
      case "bullets": return b.items.map((i) => `• ${s.strings[i.text] ?? ""}`);
      case "image": return [`[image: ${s.strings[b.alt] ?? ""}]`];
      case "cta": return [`[${s.strings[b.label] ?? ""}]`];
      default: return [];
    }
  }).join("\n");
}


// ── The admin's experiments (ieat-app#2669, PR 3) ─────────────────────────────────────────────

/**
 * The 95% Wilson score interval around a completion rate.
 *
 * A funnel's honest error bars: the normal approximation lies badly near 0 and 1, and an
 * experiment that "wins" 3/3 and loses 900/1000 means nothing without them.
 */
export function wilsonInterval(completed: number, sessions: number): { lo: number; hi: number } {
  if (sessions === 0) return { lo: 0, hi: 1 };
  const z = 1.96;
  const p = completed / sessions;
  const zz = z * z;
  const denom = 1 + zz / sessions;
  const centre = p + zz / (2 * sessions);
  const span = z * Math.sqrt((p * (1 - p) + zz / (4 * sessions)) / sessions);
  return { lo: Math.max(0, (centre - span) / denom), hi: Math.min(1, (centre + span) / denom) };
}

export interface OnboardingExperimentView {
  experiment: OnboardingExperiment;
  /** One row per arm, in the experiment's own order. `stats` is null until results exist. */
  arms: {
    variant: OnboardingVariant;
    stats: { assigned: number; sessions: number; completed: number; completed_users: number;
             fell_back: number; rate: number | null; ci: { lo: number; hi: number } | null;
             /** Assigned accounts holding a grant from at or after the assignment, and that over `assigned` (ieat-app#3196). */
             paid: number; paid_rate: number | null;
             by_surface: OnboardingExperimentFunnelRow["by_surface"] };
    /**
     * This arm's place funnel, in THIS arm's order (ieat-app#2788): its span (`order`, else the
     * default), then the fixed tail. The tail's `signup` row is legacy — old builds' events still
     * read there; no current walk emits it. Only runs that rendered this arm are counted — a run
     * that fell back walked another order, and is the arm's `fell_back` instead — so a drop between
     * two rows is a drop between two things those users met in that sequence. A beat the arm
     * removed has no row rather than a zero.
     */
    places: FunnelRow[];
  }[];
}

const noRuns = () => ({ sessions: 0, completed: 0, completed_users: 0, fell_back: 0 });

/** An arm's funnel rows in its order: the span it walks, then the tail no arm moves. */
function armPlaces(variant: OnboardingVariant): OnboardingPlace[] {
  const tail = ONBOARDING_PLACES.slice(DEFAULT_ORDER.length);
  return [...(variant.order ?? DEFAULT_ORDER), ...tail];
}

/** Every experiment with its per-variant funnel — the admin's list. */
export async function onboardingExperiments(
  deps: EngineDeps, range: AdminRange & { days?: number } | number = { from: null, to: null },
): Promise<OnboardingExperimentView[]> {
  const ask = adminRangeOf(range, 30);
  const list = await deps.store.listOnboardingExperiments();
  // The fill exists for DRAFTS, whose arms the editor opens: a draft written before a content
  // block existed would throw in `uiCard()`/`beatsCard()` and fail its save, so it is read
  // through the same block-by-block fill a phone gets — with the arm's OWN version kept, because
  // the funnel row keys on it. A running arm comes back exactly as stored: what it served is the
  // truth the admin is looking at.
  const stored = list.some((e) => e.status === "draft") ? await deps.store.getOnboardingContent() : null;
  const out: OnboardingExperimentView[] = [];
  for (const experiment of list) {
    const control = experiment.status === "draft" ? usableContentFor(experiment.lang, stored) : null;
    const funnel = await deps.store.onboardingExperimentFunnel(experiment.id, ask, deps.config.campaignStaffIds);
    const placeRows = await deps.store.onboardingExperimentPlaces(experiment.id, ask, deps.config.campaignStaffIds);
    const arms = experiment.variants.map((variant) => {
      if (control !== null) {
        const filled = usableContent(variant.content, control);
        variant = { ...variant, content: { ...filled, version: variant.content?.version ?? filled.version } };
      }
      const row = funnel.find((r) => r.variant_id === variant.content.version);
      // INTENTION TO TREAT: the rate is per ASSIGNED user — completed_users / assigned — not per
      // session, or a restart would inflate the denominator.
      const stats = row === undefined || row.assigned === 0
        ? {
            assigned: row?.assigned ?? 0, sessions: row?.sessions ?? 0,
            completed: row?.completed ?? 0, completed_users: row?.completed_users ?? 0,
            fell_back: row?.fell_back ?? 0,
            rate: null, ci: null,
            paid: row?.paid ?? 0, paid_rate: null,
            by_surface: row?.by_surface ?? { app: noRuns(), web: noRuns() },
          }
        : {
            assigned: row.assigned, sessions: row.sessions, completed: row.completed,
            completed_users: row.completed_users, fell_back: row.fell_back,
            rate: row.completed_users / row.assigned,
            ci: wilsonInterval(row.completed_users, row.assigned),
            paid: row.paid, paid_rate: row.paid / row.assigned,
            by_surface: row.by_surface,
          };
      const mine = new Map(placeRows.filter((r) => r.variant_id === variant.content.version).map((r) => [r.place, r]));
      const places: FunnelRow[] = armPlaces(variant).map((place) => {
        const r = mine.get(place);
        return {
          place, views: r?.views ?? 0, people: r?.people ?? 0, answers: r?.answers ?? 0,
          backs: r?.backs ?? 0, rejects: r?.rejects ?? 0, medianMs: r?.medianMs ?? null,
        };
      });
      return { variant, stats, places };
    });
    out.push({ experiment, arms });
  }
  return out;
}

/**
 * A new draft for a language: the control arm is a clone of the copy that serves now, at weight 1 —
 * the editor's "Clone current copy" button (ieat-app#2669). The draft holds no variant until the
 * admin adds one; control alone is a save nobody has to make to have something to compare.
 */
export async function createOnboardingExperiment(
  deps: EngineDeps, adminId: string, lang: Lang,
): Promise<OnboardingExperiment> {
  const control = await onboardingContent(deps, lang);
  const experiment: OnboardingExperiment = {
    id: crypto.randomUUID(),
    lang,
    status: "draft",
    rules: {},
    variants: [{ control: true, weight: 1, content: control }],
    created_by: adminId,
    created_at: new Date().toISOString(),
    started_at: null,
    stopped_at: null,
    revision: 1,
  };
  await deps.store.putOnboardingExperiment(experiment);
  return experiment;
}

/**
 * Sanitize the rules an admin sent. Answers {ok, rules} or {ok:false, errors} — never stores a
 * shape the engine would not read. An `hours` window is app-only, enforced HERE as well as in the
 * editor (ieat-app#2669): the web's first render has no `tz` to check one against.
 */
export function sanitizeExperimentRules(raw: unknown):
  { ok: true; rules: OnboardingExperiment["rules"] } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const out: OnboardingExperiment["rules"] = {};
  const body = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw as Record<string, unknown> : null;
  if (body === null) return { ok: false, errors: ["rules must be an object"] };

  // REFUSE, never filter: an admin typo silently dropped is a rule the experiment quietly
  // stops enforcing — "countries: ['xx']" saved as "everyone" is worse than a refused save.
  for (const key of Object.keys(body)) {
    if (!["countries", "hours", "surfaces"].includes(key)) errors.push(`unknown rule: ${key}`);
  }

  if (body.countries !== undefined) {
    if (!Array.isArray(body.countries) || body.countries.some((c) => typeof c !== "string")) {
      errors.push("countries must be an array of codes");
    } else {
      const codes = body.countries.map((c) => String(c).trim().toLowerCase());
      // Only the codes the country question itself knows — eligible() maps the region through
      // countryFromRegion, so a code outside COUNTRY_CODES could never match anyone.
      const bad = codes.filter((c) => !(COUNTRY_CODES as readonly string[]).includes(c) || c === "other");
      if (bad.length > 0) errors.push(`countries has codes the app does not know: ${bad.join(", ")}`);
      else if (codes.length > 0) out.countries = [...new Set(codes)] as CountryCode[];
    }
  }

  if (body.hours !== undefined && body.hours !== null) {
    const h = body.hours;
    const ok = Array.isArray(h) && h.length === 2
      && h.every((n) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 23);
    if (!ok) errors.push("hours must be [from, to) with whole hours 0–23");
    else if (h[0] === h[1]) errors.push("hours [h, h) matches nobody");
    else out.hours = [h[0] as number, h[1] as number];
  }

  if (body.surfaces !== undefined) {
    if (!Array.isArray(body.surfaces)
        || body.surfaces.some((s) => s !== "app" && s !== "web")) {
      errors.push("surfaces may only name 'app' and 'web'");
    } else if (body.surfaces.length > 0) {
      out.surfaces = [...new Set(body.surfaces)] as ("app" | "web")[];
    }
  }

  if (out.hours && out.surfaces?.includes("web")) {
    errors.push("an hours rule is app-only: the web's first render has no timezone to check");
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, rules: out };
}

/**
 * Update a draft's rules and weights — the one put the editor's targeting form maps to. Read,
 * shape, write: the store's own draft guard is what freezes a running row, so this answers false
 * for anything that is not a draft.
 */
export async function setOnboardingExperiment(
  deps: EngineDeps, id: string,
  input: { rules?: unknown; weights?: unknown },
): Promise<{ ok: true } | { ok: false; errors: string[] }> {
  const experiment = (await deps.store.listOnboardingExperiments()).find((e) => e.id === id);
  if (!experiment) return { ok: false, errors: ["experiment not found"] };

  if (input.rules !== undefined) {
    const rules = sanitizeExperimentRules(input.rules);
    if (!rules.ok) return rules;
    experiment.rules = rules.rules;
  }

  if (input.weights !== undefined) {
    if (!Array.isArray(input.weights) || input.weights.length !== experiment.variants.length
        || input.weights.some((w) => !Number.isInteger(w) || (w as number) < 0)) {
      return { ok: false, errors: ["weights must be a non-negative integer per variant"] };
    }
    experiment.variants = experiment.variants.map((v, i) => ({ ...v, weight: (input.weights as number[])[i]! }));
  }

  // An hours window is app-only, so a surfaces edit that re-admits the web refuses here, not in
  // the editor alone.
  if (experiment.rules.hours && experiment.rules.surfaces?.includes("web")) {
    return { ok: false, errors: ["an hours rule is app-only: the web's first render has no timezone to check"] };
  }

  const wrote = await deps.store.putOnboardingExperiment(experiment, experiment.revision);
  return wrote ? { ok: true } : { ok: false, errors: ["the experiment changed under you — reload the page"] };
}

/**
 * Write a variant's copy: the same validator a normal save goes through, a version off the shared
 * counter — never a number a live revision already carries — and a draft-only write, because a
 * running variant is frozen (ieat-app#2669).
 */
export async function saveOnboardingVariant(
  deps: EngineDeps, id: string, index: number, input: unknown,
): Promise<{ ok: true; version: number } | { ok: false; errors: string[] }> {
  const experiment = (await deps.store.listOnboardingExperiments()).find((e) => e.id === id);
  if (!experiment) return { ok: false, errors: ["experiment not found"] };
  if (!Number.isInteger(index) || index < 0 || index >= experiment.variants.length) {
    return { ok: false, errors: ["no such variant"] };
  }
  // The control IS the live copy's clone — an edited control is a variant wearing the name, and
  // the funnel would compare "the copy that serves" to something else.
  if (experiment.variants[index]!.control) {
    return { ok: false, errors: ["the control arm is the live copy's clone — it is not editable"] };
  }

  // The validator wants a version, so it gets the FLOOR — the compiled-in revision plus one, the
  // same floor a normal save validates against. The counter hands back the real one.
  const floor = compiledContentFor(experiment.lang).version + 1;
  const withVersion =
    typeof input === "object" && input !== null
      ? { ...(input as Record<string, unknown>), version: floor }
      : input;
  const result = validateOnboardingContent(withVersion);
  if (!result.ok) return { ok: false, errors: result.errors };
  const missing = await missingPlatePhoto(deps, result.content);
  if (missing) return { ok: false, errors: [missing] };

  const version = await deps.store.bumpOnboardingContentVersion(floor);
  experiment.variants = experiment.variants.map((v, i) =>
    i === index ? { ...v, content: { ...result.content, version } } : v);
  const wrote = await deps.store.putOnboardingExperiment(experiment, experiment.revision);
  return wrote
    ? { ok: true, version }
    : { ok: false, errors: ["the experiment changed under you — reload the page"] };
}

/** One order refusal, worded for the admin — the row it names is where the editor shows it. */
export function orderRefusalText(r: OrderRefusal): string {
  switch (r.rule) {
    case "must-follow": return `${r.place} must come after ${r.after}`;
    case "not-a-list": return "the order must be a list of places";
    case "unknown": return `${r.place} is not a place an arm can order`;
    case "duplicate": return `${r.place} is listed twice`;
    case "missing": return `${r.place} is a question and cannot be left out`;
    case "fixed": return r.place === "welcome" ? "the welcome must come first" : "the plan must end the order";
  }
}

/**
 * Write a draft arm's ORDER (ieat-app#2788): `validateOnboardingOrder` on the write, so an order no
 * client can walk is refused here and never reaches one. `null` clears it back to the default, and
 * so does saving the default itself. The
 * control arm walks the live order by definition, so it takes none.
 */
export async function saveOnboardingVariantOrder(
  deps: EngineDeps, id: string, index: number, order: unknown,
): Promise<{ ok: true } | { ok: false; errors: string[]; refusals?: OrderRefusal[] }> {
  const experiment = (await deps.store.listOnboardingExperiments()).find((e) => e.id === id);
  if (!experiment) return { ok: false, errors: ["experiment not found"] };
  if (!Number.isInteger(index) || index < 0 || index >= experiment.variants.length) {
    return { ok: false, errors: ["no such variant"] };
  }
  if (experiment.variants[index]!.control) {
    return { ok: false, errors: ["the control arm walks the live order — it takes no order of its own"] };
  }
  if (experiment.status !== "draft") return { ok: false, errors: ["only a draft's arms take an order — a running arm is frozen"] };
  let next: readonly OnboardingPlace[] | undefined;
  if (order !== null) {
    const refusals = validateOnboardingOrder(order);
    if (refusals.length > 0) return { ok: false, errors: refusals.map(orderRefusalText), refusals };
    // Exactly what a client walks: `servedOrder` narrows a validated list without a cast. The
    // default itself is stored as NO order — an arm holding a copy of it would keep the copy when
    // the default moves, and would read as "ordered" to the capability gate for nothing.
    const walked = servedOrder(order);
    next = walked.every((p, i) => p === DEFAULT_ORDER[i]) && walked.length === DEFAULT_ORDER.length ? undefined : walked;
  }
  experiment.variants = experiment.variants.map((v, i) => {
    if (i !== index) return v;
    const { order: _old, ...rest } = v;
    return next ? { ...rest, order: next } : rest;
  });
  const wrote = await deps.store.putOnboardingExperiment(experiment, experiment.revision);
  return wrote ? { ok: true } : { ok: false, errors: ["the experiment changed under you — reload the page"] };
}

/**
 * Write a draft arm's FIRST VERDICT (ieat-app#3165): one of `FIRST_VERDICT_ARMS`, or `null` for the
 * live flow. The control arm IS the live flow, so it takes none; a running arm is frozen, because
 * an account's arm must never change under it.
 */
export async function saveOnboardingVariantFirstVerdict(
  deps: EngineDeps, id: string, index: number, arm: unknown,
): Promise<{ ok: true } | { ok: false; errors: string[] }> {
  const experiment = (await deps.store.listOnboardingExperiments()).find((e) => e.id === id);
  if (!experiment) return { ok: false, errors: ["experiment not found"] };
  if (!Number.isInteger(index) || index < 0 || index >= experiment.variants.length) {
    return { ok: false, errors: ["no such variant"] };
  }
  if (experiment.variants[index]!.control) {
    return { ok: false, errors: ["the control arm is the live flow — it takes no first verdict"] };
  }
  if (experiment.status !== "draft") return { ok: false, errors: ["only a draft's arms take a first verdict — a running arm is frozen"] };
  if (arm !== null && !isFirstVerdictArm(arm)) {
    return { ok: false, errors: [`firstVerdict must be one of ${FIRST_VERDICT_ARMS.join(", ")}, or null`] };
  }
  experiment.variants = experiment.variants.map((v, i) => {
    if (i !== index) return v;
    const { firstVerdict: _old, ...rest } = v;
    return arm === null ? rest : { ...rest, firstVerdict: arm };
  });
  const wrote = await deps.store.putOnboardingExperiment(experiment, experiment.revision);
  return wrote ? { ok: true } : { ok: false, errors: ["the experiment changed under you — reload the page"] };
}

/** Clone the control arm — the editor's "add a variant" is a copy of the copy that serves. */
export async function addOnboardingVariant(
  deps: EngineDeps, id: string,
): Promise<{ ok: true; index: number } | { ok: false; errors: string[] }> {
  const experiment = (await deps.store.listOnboardingExperiments()).find((e) => e.id === id);
  if (!experiment) return { ok: false, errors: ["experiment not found"] };
  const control = experiment.variants.find((v) => v.control) ?? experiment.variants[0];
  if (!control) return { ok: false, errors: ["the experiment has no control to clone"] };
  // A clone gets its own version: two arms naming one revision would be indistinguishable in the
  // funnel, where content_version IS the variant's name. The clone is usable-first: a control
  // written before a content block existed produces an arm the editor cannot open and the
  // validator cannot save (ieat-app#2757).
  const floor = compiledContentFor(experiment.lang).version + 1;
  const version = await deps.store.bumpOnboardingContentVersion(floor);
  const content = usableContent(structuredClone(control.content), usableContentFor(experiment.lang, null));
  experiment.variants = [
    ...experiment.variants,
    { weight: control.weight, content: { ...content, version } },
  ];
  const wrote = await deps.store.putOnboardingExperiment(experiment, experiment.revision);
  return wrote
    ? { ok: true, index: experiment.variants.length - 1 }
    : { ok: false, errors: ["the experiment changed under you — reload the page"] };
}

/**
 * draft → running, through the store's guarded statement. An experiment with no weighted arm is
 * refused HERE — a running experiment that assigns nothing is a bug the funnel cannot show.
 */
export async function startOnboardingExperiment(
  deps: EngineDeps, id: string,
): Promise<{ ok: true } | { ok: false; errors: string[] }> {
  const experiment = (await deps.store.listOnboardingExperiments()).find((e) => e.id === id);
  if (!experiment) return { ok: false, errors: ["experiment not found"] };
  if (experiment.status !== "draft") return { ok: false, errors: ["only a draft can start"] };
  if (experiment.variants.every((v) => v.weight <= 0)) {
    return { ok: false, errors: ["no variant carries weight"] };
  }
  // ON THE WEB THE FIRST QUESTION IS ASKED BEFORE AN ACCOUNT EXISTS: /start's first answer is what
  // creates one, so nobody is assigned until then and the first question is the default's. An arm
  // that moves another question to the front would be walked "goal, then the arm" there — a
  // sequence nobody designed, counted as the arm. Such an arm runs on the app (ieat-app#2788).
  const surfaces = experiment.rules.surfaces ?? [];
  const web = surfaces.length === 0 || surfaces.includes("web");
  const first = DEFAULT_ORDER[1];
  if (web && experiment.variants.some((v) => v.order !== undefined && v.order[1] !== first)) {
    return { ok: false, errors: [`an arm that does not open on "${first}" runs on the app only — set surfaces to ["app"]`] };
  }
  // A first verdict is the app's to render (ieat-app#3165): the web declares no capability, so an
  // arm carrying one would enrol nobody there — a running card counting nothing on that surface.
  if (web && experiment.variants.some((v) => v.firstVerdict !== undefined)) {
    return { ok: false, errors: ['an arm with a first verdict runs on the app only — set surfaces to ["app"]'] };
  }
  // Template screens are the app's too (ieat-app#3167, Q4): the web declares no renderer.
  if (web && experiment.variants.some((v) => v.screens !== undefined)) {
    return { ok: false, errors: ['an arm with template screens runs on the app only — set surfaces to ["app"]'] };
  }
  // Re-checked at the start like the order: a stored arm this build does not know, or one on the
  // control (the live flow by definition), must not reach a client typed as a valid arm.
  for (const [i, v] of experiment.variants.entries()) {
    if (v.firstVerdict === undefined) continue;
    if (v.control || !isFirstVerdictArm(v.firstVerdict)) return { ok: false, errors: [`arm ${i}: not a first verdict this server can serve`] };
  }
  // Re-validated at the start: a draft saved before a rule tightened must not reach a client that
  // validates against the new rules and walks the default inside the arm (ieat-app#2788).
  for (const [i, v] of experiment.variants.entries()) {
    if (v.order === undefined) continue;
    const refusals = validateOnboardingOrder(v.order);
    if (refusals.length > 0) return { ok: false, errors: refusals.map((r) => `arm ${i}: ${orderRefusalText(r)}`) };
  }
  // A template saved into an arm must still exist at the start (ieat-app#3167).
  const screenErrors = await screensStartErrors(deps, experiment.variants);
  if (screenErrors.length > 0) return { ok: false, errors: screenErrors };
  // A running card that enrolls nobody is worse than a refused start: the switch is the gate the
  // enrolment reads, so start only once it is on.
  if (!(await switchOn(deps, "onboarding.experiments"))) {
    return { ok: false, errors: ["the onboarding.experiments switch is off — turn it on first"] };
  }
  const started = await deps.store.startOnboardingExperiment(id);
  return started
    ? { ok: true }
    : { ok: false, errors: ["another experiment is already running for this language"] };
}

/** running → stopped, the per-experiment kill switch. Stops serving variants on the next fetch. */
export async function stopOnboardingExperiment(
  deps: EngineDeps, id: string,
): Promise<{ ok: true } | { ok: false; errors: string[] }> {
  const stopped = await deps.store.stopOnboardingExperiment(id);
  return stopped ? { ok: true } : { ok: false, errors: ["the experiment is not running"] };
}

/** A bounded string, or "" for anything that is not one. */
function str(v: unknown, max: number): string {
  return typeof v === "string" ? v.slice(0, max) : "";
}

/** A client clock we can store, or ours. A phone with a wrong date must not break the insert. */
function isoOrNow(v: unknown): string {
  if (typeof v === "string") {
    const t = Date.parse(v);
    if (Number.isFinite(t)) return new Date(t).toISOString();
  }
  return new Date().toISOString();
}
