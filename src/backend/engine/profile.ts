// Profile reads and writes, and the validation that makes onboarding safe.
//
// The onboarding SEQUENCE lives in `@eait/shared` (`onboarding.ts`) because the app needs the same
// answer to "what comes next" in order to render without a round trip. What lives HERE is the part
// that must not be client-side: the validation. Every rejection below is a refusal the app has to
// re-ask, and the target-weight one is a safety guard — a client that decided to skip it would
// simply be told no.

import { MAX_USER_LINE, MAX_PROFILE_TEXT,
  BARRIERS, COUNTED_BEFORE, DIETS, LANGS, MEDICAL_TAGS, PACES, RESTRICTION_TAGS, SEXES, SITUATIONS, STREAK_GOALS, STRUGGLES, UNITS,
  againstGoal, checkTargetWeight, explainTargets,
  ageFrom, isAcceptableWeightKg, isDietTag, isMedicalTag, dateMinus, localDate, migrateActivityLevel, offerMath,
  paywallPrice, perMonth, threadCopyFor, payCopyFor, yearlySave, yearlySaveLine,
  type Lang, type Pace, type PatchProfileRequest, type Profile,
  type ExitOfferSwitches, type Limits, type PaywallPromo, type ProfileRejected, type ProfileResponse, type WebPaywall,
  ROUTES,
} from "@eait/shared";
import { isCustomMedicalTag, screenOptions } from "@eait/shared";
import { onboardingContent } from "./onboarding.ts";
import { FILLABLE_FIELDS, MICRO_GOAL_MAX, MIN_AGE, microGoals } from "@eait/shared";
import type { ProfilePatch } from "../store.ts";
import type { EngineDeps } from "./deps.ts";
import { emailSignInEnabled } from "../mail/choose.ts";
import { evaluateMilestones } from "./milestones.ts";
import { typedWeightDate } from "./weights.ts";
import { switchOn } from "./switches.ts";
import { promoOf } from "./promo.ts";
import { adminValueOf } from "./values.ts";
import { dailyPhotoCap, entitlementFor, freeAnalysesRemaining } from "./entitlement.ts";
import { referralView } from "./referral.ts";
import { analyticsServerContext } from "./analytics.ts";
import { isStaffAccount } from "./notify.ts";
import { MAX_WINDOW_DAYS } from "./diary.ts";
import { legalUrls } from "../brand.ts";

/**
 * The limits THIS server enforces, so the client stops guessing at them.
 *
 * Every one of them is env-configured and therefore differs per environment. Sending them is what
 * keeps the app from offering four photo slots to a server that accepts two.
 */
async function limitsOf(deps: EngineDeps, userId: string, entitled: boolean): Promise<Limits> {
  const freeAnalysesLeft = !entitled && deps.config.paywall
    ? await freeAnalysesRemaining(deps, userId)
    : 0;
  return {
    maxUploadBytes: deps.config.maxUploadBytes,
    maxPhotosPerMeal: deps.config.maxPhotosPerMeal,
    // The constant the routes refuse with (`text too long`, `caption too long`).
    maxTextChars: MAX_USER_LINE,
    // The SAME function and the SAME count `checkCaps` refuses with. Anything else here is the
    // app promising an allowance the server will not honour.
    dailyPhotoCap: dailyPhotoCap(deps.config),
    // The paywall's own answer (`checkCaps`), from the same effective − spent as `freeAnalysesLeft`.
    subscriptionRequired: !entitled && deps.config.paywall && freeAnalysesLeft === 0,
    // Remaining free analyses for an unentitled account (#3942); 0 when entitled, paywall off, or spent.
    freeAnalysesLeft,
    heldMessagesCap: deps.config.heldMessagesCap,
    // Sign-in is optional, never owed. The field stays for shipped builds that still read it.
    identityOwed: false,
    // The SAME bound `/v1/diary/week` refuses with. It governs which days can be MARKED, not which
    // can be opened: `/v1/diary/day` answers for any date, and the picker offers every past one.
    diaryWindowDays: MAX_WINDOW_DAYS,
    // THE RUNNING SERVER'S PER-CALL BUDGET, not the one the app was compiled against.
    // `EAIT__BACKEND__LLM_TIMEOUT_MS` is set explicitly in production, so this is the only channel
    // by which a phone can learn it — and it is sent PER CALL because how many budgets a turn
    // spends depends on the route, which only the caller knows.
    modelCallTimeoutMs: deps.config.llmTimeoutMs,
    // The same predicate the email routes 404 on, so the button and the route cannot disagree.
    emailSignIn: emailSignInEnabled(deps.config),
    // The admin's knob (ieat-app#3421), read per profile so a set lands on the next fetch —
    // an OTA-free answer on every client that sends a photo.
    photoCompression: await adminValueOf(deps, "photo.compression"),
    photoMaxEdge: await adminValueOf(deps, "photo.max_edge_px"),
  };
}

/**
 * The admin's per-platform arming of the decline → offer (ieat-app#3155), read on every response
 * so a flip lands on the next fetch, no deploy. `web` also gates `paywallOf`, so the offer never
 * reaches a client its switch has not armed.
 *
 * A LIVE PROMOTION SUPPRESSES BOTH (ieat-app#3604): a decline never meets a second discount while
 * one is running. The web keeps its own while the promotion has no web checkout, because nothing
 * else is discounted there (calodex_app#4906). Only this answer changes; the stored switches are not written, so the offer is
 * back on the first response after the promotion ends. `/start/checkout?plan=exit` reads this too.
 */
export async function exitOfferEnabledOf(deps: EngineDeps, promo: PaywallPromo | null): Promise<ExitOfferSwitches> {
  const webPromo = promo !== null && Boolean(deps.config.promoNewYear?.webCheckoutUrl);
  return {
    ios: promo === null && await switchOn(deps, "paywall.exit-offer.ios"),
    web: !webPromo && await switchOn(deps, "paywall.exit-offer.web"),
  };
}

/**
 * The web paywall, computed per account (#77): the operator's `EAIT__BACKEND__WEB_*` block with
 * every price formatted in the account's language and configured currency, the offer's discount
 * derived by the shared `offerMath` (never a fixed percentage), and `{userId}` filled into every
 * checkout link from THIS account — the one the credential resolved, so no client ever carries an
 * id it was not issued.
 *
 * A plan with no configured checkout is null rather than half-offered, and an exit offer whose
 * discount cannot stand — a regular price of nothing, or a saving under one percent — is no offer
 * at all: the decline then goes straight to the app. So is an offer the admin's `web` switch has
 * not armed (ieat-app#3155) — switched off is the same shape as never configured. The promotion's
 * checkout is filled only while `promo` — `promoOf`'s answer — is live (ieat-app#3604).
 */
export function paywallOf(
  deps: EngineDeps, lang: Lang, userId: string, exitOfferArmed: boolean, promo: PaywallPromo | null,
): WebPaywall {
  const w = deps.config.webPaywall;
  const ny = deps.config.promoNewYear;
  const url = (template: string) => template.replaceAll("{userId}", encodeURIComponent(userId));
  const price = (n: number) => paywallPrice(n, w.currency, lang);
  // The struck price is TWELVE MONTHS OF THE MONTHLY PLAN while one is sold (ieat-app#3442, Kirill
  // 24 Nov): the offer card says "{percent} less than our monthly rate", true by construction. With no
  // monthly plan the configured regular price stands in, as before.
  const regular = w.monthlyCheckoutUrl !== "" && w.monthlyPrice > 0 ? w.monthlyPrice * 12 : w.exitOfferRegularPrice;
  const math = offerMath(regular, w.exitOfferPrice);
  return {
    trialDays: w.yearlyTrialDays,
    yearly: w.yearlyCheckoutUrl === "" ? null : {
      checkoutUrl: url(w.yearlyCheckoutUrl),
      price: price(w.yearlyPrice),
      trialDays: w.yearlyTrialDays,
      pricePerMonth: price(perMonth(w.yearlyPrice)),
      perMonthSave: yearlySaveLine(payCopyFor(lang), lang, w.currency,
        w.monthlyCheckoutUrl === "" ? null : w.monthlyPrice, w.yearlyPrice),
      save: yearlySave(payCopyFor(lang), lang,
        w.monthlyCheckoutUrl === "" ? null : w.monthlyPrice, w.yearlyPrice),
    },
    monthly: w.monthlyCheckoutUrl === "" ? null : {
      checkoutUrl: url(w.monthlyCheckoutUrl),
      price: price(w.monthlyPrice),
      trialDays: w.monthlyTrialDays,
    },
    exitOffer: !exitOfferArmed || w.exitOfferCheckoutUrl === "" || math === null ? null : {
      checkoutUrl: url(w.exitOfferCheckoutUrl),
      price: price(w.exitOfferPrice),
      regularPrice: price(regular),
      percentOff: math.percentOff,
      perMonth: price(math.perMonth),
      trialDays: 0,
    },
    promoCheckoutUrl: promo === null || !deps.config.promoNewYear?.webCheckoutUrl
      ? null : url(deps.config.promoNewYear.webCheckoutUrl),
    // The web promotion's figures (ieat-app#3606): only while it can be bought here AND drawn —
    // its checkout, its price, and the regular yearly plan it is struck against.
    promoYearly: promo === null || ny === null || ny.webCheckoutUrl === "" || ny.webPrice <= 0 || w.yearlyCheckoutUrl === ""
      ? null : { price: price(ny.webPrice), pricePerMonth: price(perMonth(ny.webPrice)), percent: promo.percent },
    // The footer's links — the same two the `/start` pages already render, sent so the app's pay
    // surfaces never carry a second copy of where they point.
    termsUrl: legalUrls(deps.config).terms,
    privacyUrl: legalUrls(deps.config).privacy,
  };
}

/**
 * How fresh a health sync has to be before "connected" is claimed on it (`ProfileResponse.healthConnected`,
 * #97). A week, in the server's zone: the phone syncs on every launch, so a row older than that is
 * a sync that stopped.
 */
const HEALTH_CONNECTED_DAYS = 7;

/**
 * Whether this account's health sync is live: a `HealthDay` row exists inside the window.
 * Computed here rather than asked of the client, because a boolean the client could set for
 * itself would be a claim, not a fact.
 */
async function healthConnected(deps: EngineDeps, userId: string): Promise<boolean> {
  const since = dateMinus(localDate(deps.config.timezone), HEALTH_CONNECTED_DAYS - 1);
  return (await deps.store.healthDaysSince(userId, since)).length > 0;
}

export async function profileView(deps: EngineDeps, userId: string): Promise<ProfileResponse | null> {
  const profile = await deps.store.getProfile(userId);
  if (!profile) return null;
  const { targets, basis } = explainTargets(profile);
  const entitlement = await entitlementFor(deps, userId);
  const promo = await promoOf(deps, new Date(), profile.country);
  const exitOfferEnabled = await exitOfferEnabledOf(deps, promo);
  return {
    profile, targets, microGoals: microGoals(profile, targets), basis, onboarded: profile.onboarded_at !== null,
    // Computed HERE, in this server's zone — a client that subtracts the year itself is off by
    // one for the hour the zones disagree, and `ageFrom` keeps the band check honest.
    age: ageFrom(profile.birth_year, new Date(`${localDate(deps.config.timezone)}T12:00:00Z`)),
    isAdmin: await deps.store.roleOf(userId) === "admin",
    isStaff: await isStaffAccount(deps, userId),
    limits: await limitsOf(deps, userId, entitlement.active), timezone: deps.config.timezone, entitlement,
    healthConnected: await healthConnected(deps, userId),
    telegramBot: deps.config.telegramBotUsername || null,
    paywall: paywallOf(deps, profile.lang, userId, exitOfferEnabled.web, promo),
    exitOfferEnabled,
    promo,
    coachName: threadCopyFor(profile.lang).coach.name,
    hasLoggedMeal: await hasLoggedMeal(deps, userId),
    voiceInputEnabled: false,
    voiceInputOnDevice: await switchOn(deps, "voice.input"),
    donate: donateOf(deps.config),
    referral: await referralView(deps, userId),
    analytics: await analyticsServerContext(deps, userId, profile),
  };
}

/** The operator's donation links, per provider — null while its variable is unset (#200). */
const donateOf = (config: EngineDeps["config"]): ProfileResponse["donate"] => ({
  github: config.donateGithubUrl || null,
  kofi: config.donateKofiUrl || null,
  buyMeACoffee: config.donateBmcUrl || null,
});

/**
 * "Has this account ever logged a meal", read the way the diary reads its window — `totalsSince`
 * answers only days that have something, so a year of history deep enough to matter is still one
 * scoped query. `1970` predates every meal that can exist; the date is a bound `totalsSince`
 * needs, not a decision about history.
 */
export const hasLoggedMeal = async (deps: EngineDeps, userId: string): Promise<boolean> =>
  (await deps.store.totalsSince(userId, "1970-01-01")).length > 0;

export type PatchOutcome =
  | { ok: true; view: ProfileResponse }
  | { ok: false; rejected: ProfileRejected };

/**
 * Apply a profile patch after validating it.
 *
 * Every rejection here is a REFUSAL the app must re-ask, never a warning it may click past. The
 * target-weight check is the one that matters most: it is the anorexia guard, and the users it
 * exists for are exactly the ones who would dismiss a warning.
 */
export async function patchProfile(
  deps: EngineDeps,
  userId: string,
  req: PatchProfileRequest,
  attempt = 0,
): Promise<PatchOutcome | null> {
  const current = await deps.store.getProfile(userId);
  if (!current) return null;

  const patch: ProfilePatch = {};
  const MAX_COUNTRY = 64;
  const reject = (field: keyof PatchProfileRequest, reason: ProfileRejected["reason"], extra?: Partial<ProfileRejected>): PatchOutcome =>
    ({ ok: false, rejected: { error: "invalid-profile", field, reason, ...extra } });

  // `LANGS`, NOT `LANGS_READY`, and the difference is the whole point of there being two lists.
  //
  // `LANGS` is what this server STORES and what the model is told to answer in; `LANGS_READY` is
  // what a client may OFFER in its picker, because every table is complete enough to render it end
  // to end. They happen to be equal today. Validating the write against the narrower one would
  // make a language unstorable until the last table was translated — and since fallback happens at
  // the KEY, a language in `LANGS` but not `LANGS_READY` renders as a few English strings inside
  // an otherwise translated app, with the coach answering correctly. That is the designed
  // behaviour, not a bug to refuse at the boundary.
  if (req.lang !== undefined) {
    if (!(LANGS as readonly string[]).includes(req.lang)) return reject("lang", "out-of-range");
    patch.lang = req.lang as Lang;
  }
  if (req.goal !== undefined) {
    if (req.goal !== null && !["lose", "maintain", "gain"].includes(req.goal)) return reject("goal", "out-of-range");
    patch.goal = req.goal;
  }
  if (req.sex !== undefined) {
    if (req.sex !== null && !(SEXES as readonly string[]).includes(req.sex)) return reject("sex", "out-of-range");
    patch.sex = req.sex;
  }
  // Asked as an AGE; the server does the subtraction, with its own clock — see the contract's
  // comment on `age`. The reject names `birth_year` because that is the field the app's stop
  // handler and the editor's copy are keyed by.
  if (req.age !== undefined) {
    if (!Number.isInteger(req.age) || req.age < MIN_AGE || req.age > 100) {
      return reject("birth_year", "age-below-minimum");
    }
    patch.birth_year = new Date().getUTCFullYear() - req.age;
  }
  if (req.birth_year !== undefined) {
    if (req.birth_year !== null) {
      const age = new Date().getUTCFullYear() - req.birth_year;
      // Refused, not clamped. A 14-year-old handed an adult's deficit is the failure mode, and
      // growth-phase energy needs are not what Mifflin-St Jeor models.
      if (!Number.isInteger(req.birth_year) || age < MIN_AGE || age > 100) {
        return reject("birth_year", "age-below-minimum");
      }
    }
    patch.birth_year = req.birth_year;
  }
  if (req.height_cm !== undefined) {
    if (req.height_cm !== null && (!Number.isFinite(req.height_cm) || req.height_cm < 100 || req.height_cm > 250)) {
      return reject("height_cm", "out-of-range");
    }
    patch.height_cm = req.height_cm;
  }
  if (req.weight_kg !== undefined) {
    if (req.weight_kg !== null && !isAcceptableWeightKg(req.weight_kg)) {
      return reject("weight_kg", "out-of-range");
    }
    patch.weight_kg = req.weight_kg;
    // Stamped HERE, on the server, because the client does not get to assert when something was
    // weighed. This is the other half of the Apple Health clobber guard: an import wins only if its
    // sample is newer than this, so a number the user typed a moment ago survives the next sync.
    patch.weight_measured_at = req.weight_kg === null ? null : new Date().toISOString();
  }
  if (req.target_weight_kg !== undefined) {
    if (req.target_weight_kg !== null) {
      if (!Number.isFinite(req.target_weight_kg) || req.target_weight_kg < 30 || req.target_weight_kg > 400) {
        return reject("target_weight_kg", "out-of-range");
      }
      // Checked against the height being SET in this same patch when there is one, so a client that
      // sends height and target together cannot slip past the guard by ordering its fields.
      const height = req.height_cm !== undefined ? req.height_cm : current.height_cm;
      const check = checkTargetWeight(req.target_weight_kg, height);
      if (!check.ok) {
        return reject("target_weight_kg", "target-weight-below-healthy-bmi", { minHealthyKg: check.minHealthyKg });
      }
    }
    patch.target_weight_kg = req.target_weight_kg;
  }
  if (req.activity !== undefined) {
    // Stored values migrate with the enum (targets v2, decision 7): a build still speaking the
    // five-level vocabulary lands migrated rather than refused. A word from no vocabulary still is.
    const activity = req.activity === null ? null : migrateActivityLevel(req.activity);
    if (req.activity !== null && activity === null) return reject("activity", "out-of-range");
    patch.activity = activity;
  }
  if (req.pace !== undefined) {
    if (req.pace !== null && !(PACES as readonly string[]).includes(req.pace)) {
      return reject("pace", "out-of-range");
    }
    patch.pace = req.pace as Pace | null;
  }
  if (req.units !== undefined) {
    if (req.units !== null && !(UNITS as readonly string[]).includes(req.units)) {
      return reject("units", "out-of-range");
    }
    patch.units = req.units;
  }
  if (req.struggles !== undefined) {
    if (req.struggles !== null && !Array.isArray(req.struggles)) return reject("struggles", "out-of-range");
    // Filtered against the closed vocabulary, walking IT rather than the request — the stored
    // order is the list order, which is what the on-track caption's "first pick" reads.
    patch.struggles = req.struggles === null
      ? null
      : STRUGGLES.filter((t) => (req.struggles as unknown[]).includes(t));
  }
  if (req.counted_before !== undefined) {
    if (req.counted_before !== null && !(COUNTED_BEFORE as readonly string[]).includes(req.counted_before)) {
      return reject("counted_before", "out-of-range");
    }
    patch.counted_before = req.counted_before;
  }
  if (req.barriers !== undefined) {
    if (req.barriers !== null && !Array.isArray(req.barriers)) return reject("barriers", "out-of-range");
    patch.barriers = req.barriers === null
      ? null
      : BARRIERS.filter((t) => (req.barriers as unknown[]).includes(t));
  }
  if (req.situations !== undefined) {
    if (req.situations !== null && !Array.isArray(req.situations)) return reject("situations", "out-of-range");
    patch.situations = req.situations === null
      ? null
      : SITUATIONS.filter((t) => (req.situations as unknown[]).includes(t));
  }
  if (req.streak_goal_days !== undefined) {
    if (req.streak_goal_days !== null && !(STREAK_GOALS as readonly number[]).includes(req.streak_goal_days)) {
      return reject("streak_goal_days", "out-of-range");
    }
    patch.streak_goal_days = req.streak_goal_days;
  }
  for (const key of ["fiber_goal_g", "sugar_goal_g", "sodium_goal_mg"] as const) {
    const v = req[key];
    if (v === undefined) continue;
    const max = MICRO_GOAL_MAX[key === "fiber_goal_g" ? "fiber_g" : key === "sugar_goal_g" ? "sugar_g" : "sodium_mg"];
    if (v !== null && !(Number.isInteger(v) && v >= 1 && v <= max)) return reject(key, "out-of-range");
    patch[key] = v;
  }
  for (const key of ["milestone_celebrations", "streak_on_home", "addback_burned", "addback_rollover", "meal_focus_offer"] as const) {
    const v = req[key];
    if (v === undefined) continue;
    if (typeof v !== "boolean") return reject(key, "out-of-range");
    patch[key] = v;
  }
  if (req.country !== undefined) {
    if (req.country !== null && (typeof req.country !== "string" || req.country.length > MAX_COUNTRY)) {
      return reject("country", "out-of-range");
    }
    patch.country = req.country;
  }
  // ONE COLUMN, THREE WRITERS (onboarding v2): `restrictions` replaces the array outright, `diet`
  // replaces its diet subset and `medical` its medical subset, merged on the server so no client
  // ever composes it. `restrictions` sent WITH either of them is two spellings of one column —
  // refused as ambiguous rather than arbitrated.
  if (req.restrictions !== undefined && (req.diet !== undefined || req.medical !== undefined)) {
    return reject("restrictions", "out-of-range");
  }
  if (req.restrictions !== undefined) {
    if (!Array.isArray(req.restrictions)) return reject("restrictions", "out-of-range");
    // Filtered against the CLOSED vocabulary rather than rejected: an unknown tag is a client that
    // is ahead of or behind the server, and dropping it is recoverable where a 422 is not. Anything
    // outside the list is meaningless to `targetsFor` and to the prompt anyway. Walking the
    // vocabulary rather than the body bounds, dedupes and orders the result in one step.
    const given = req.restrictions as unknown[];
    // An admin medical id is not in that vocabulary and an older client cannot know it, so it stays.
    patch.restrictions = [...RESTRICTION_TAGS.filter((t) => given.includes(t)),
      ...current.restrictions.filter(isCustomMedicalTag)];
  }
  if (req.diet !== undefined) {
    if (req.diet !== null && (Array.isArray(req.diet)
      ? req.diet.some((d) => !(DIETS as readonly string[]).includes(d))
      : !(DIETS as readonly string[]).includes(req.diet))) {
      return reject("diet", "out-of-range");
    }
  }
  if (req.medical !== undefined) {
    // The list the user was shown: control's, plus the arm they hold when an experiment runs.
    const allowed = { ...screenOptions(await onboardingContent(deps, current.lang), "medical") };
    const running = await deps.store.runningOnboardingExperiment(current.lang);
    const held = running && await deps.store.onboardingAssignment(userId, running.id);
    const arm = held ? running.variants.find((v) => v.content.version === held.variant_id) : undefined;
    if (arm) Object.assign(allowed, screenOptions(arm.content, "medical"));
    if (req.medical !== null && (!Array.isArray(req.medical) ||
        (req.medical as unknown[]).some((t) => typeof t !== "string" || t === "none" ||
          !(Object.hasOwn(allowed, t) || (isCustomMedicalTag(t) && current.restrictions.includes(t)))))) {
      return reject("medical", "out-of-range");
    }
  }
  if (req.diet !== undefined || req.medical !== undefined) {
    const diet = req.diet === undefined ? undefined : new Set(
      req.diet === null ? [] : Array.isArray(req.diet) ? req.diet : [req.diet],
    );
    // Balanced is the empty set: alone it clears, beside another diet it adds nothing.
    diet?.delete("balanced");
    const medical = req.medical === undefined
      ? undefined
      : new Set(req.medical ?? []);
    const base = RESTRICTION_TAGS.filter((t) =>
      isDietTag(t)
        ? diet === undefined ? current.restrictions.includes(t) : diet.has(t)
        : isMedicalTag(t)
          ? medical === undefined ? current.restrictions.includes(t) : medical.has(t)
          : current.restrictions.includes(t));
    const custom = (medical === undefined ? current.restrictions : [...medical])
      .filter(isCustomMedicalTag).sort();
    patch.restrictions = [...base, ...new Set(custom)];
  }
  for (const f of ["medical_limitations", "food_allergies", "product_limitations"] as const) {
    if (req[f] === undefined) continue;
    // Prose about a person's body, bounded like everything else that crosses this boundary.
    if (req[f] !== null && (typeof req[f] !== "string" || req[f].length > MAX_PROFILE_TEXT)) return reject(f, "out-of-range");
    patch[f] = req[f];
  }

  const merged = { ...current, ...patch } as Profile;
  // Goal and bodyweight are the minimum for any target at all. Everything else degrades to the
  // flat band, which is safe; missing these two makes the number meaningless. Held for an
  // onboarded account too, not only on the completing PATCH: the meal gates run `explainTargets`
  // on whatever is stored, so a later `{ weight_kg: null }` would hand them a profile completion
  // itself refuses.
  if (req.complete_onboarding) {
    if (merged.goal === null || merged.weight_kg === null) return reject("complete_onboarding", "out-of-range");
  } else if (current.onboarded_at !== null) {
    // Only what THIS request touches: an account that onboarded before this rule with a null goal
    // or weight must still be able to change an unrelated field.
    if (req.goal === null) return reject("goal", "out-of-range");
    if (req.weight_kg === null) return reject("weight_kg", "out-of-range");
  }
  // The stored target against what this patch changes around it (calodex_app#4899). A target being
  // SET on the wrong side of the weight is refused; one already stored gives way to a new goal or a
  // corrected height, the way `reconcileGoalEdit` reads them: an intent and a fact.
  const { goal, weight_kg: weight, target_weight_kg: target } = merged;
  if (target !== null) {
    const goalMoved = patch.goal !== undefined && patch.goal !== current.goal;
    const targetMoved = patch.target_weight_kg !== undefined && target !== current.target_weight_kg;
    const against = goal !== null && weight !== null && againstGoal(goal, weight, target);
    if (targetMoved && against) return reject("target_weight_kg", "target-against-goal");
    if (!targetMoved && ((goalMoved && against)
      || (patch.height_cm !== undefined && !checkTargetWeight(target, merged.height_cm).ok))) {
      patch.target_weight_kg = null;
      merged.target_weight_kg = null;
    }
  }
  // A maintainer is asked neither a target nor a pace (`stepApplies`). Leaving maintain after
  // onboarding brings both into scope. The target is NOT required with the goal: the web walk asks
  // one field per PATCH and the target question does not exist while the goal is `maintain`, so a
  // refusal would leave the goal unchangeable there. A null target degrades to the flat band
  // (`explainTargets`), and the walk or the editor asks for it next.
  let paceDefaulted = false;
  if (current.onboarded_at !== null && current.goal === "maintain" && merged.goal !== "maintain"
      && merged.pace === null) {
    // The profile editor has no pace row. The middle option stands in until it is asked, and is
    // recorded as system-filled below, not as the person's answer.
    patch.pace = "steady";
    paceDefaulted = true;
  }
  // Once, and only once: a retried patch, a re-answered medical or a web /start run on an
  // onboarded account carries `complete_onboarding` again, and the stamp anchors the push cadence,
  // the weigh-in slot floor and the admin's per-day counts. It means "the plan exists" (the questionnaire's
  // last answer: medical in the app), NOT "the onboarding run is over": country and streak come after it and are not
  // stored as finished. The one reader that needs the end of the run derives it from the first
  // meal (`hasLoggedMeal`, in `resumeTo`) rather than from a second stamp (ieat-app#2696).
  if (req.complete_onboarding && current.onboarded_at === null) {
    patch.onboarded_at = new Date().toISOString();
  }

  // PROVENANCE (ieat-app#2676): a `filled` write marks the fields it carries as system-filled; any
  // other write to a field makes it the user's, so it leaves the list.
  const was = current.filled_fields ?? [];
  if (req.filled === true) {
    // `filled` is for what the system can know without asking, and it never replaces an answer.
    const fillable = FILLABLE_FIELDS as readonly string[];
    if (req.complete_onboarding || Object.keys(patch).some((k) => !fillable.includes(k))) {
      return reject("filled", "out-of-range");
    }
    for (const k of Object.keys(patch)) {
      if (current[k as keyof Profile] != null && !was.includes(k)) delete (patch as Record<string, unknown>)[k];
    }
  }
  const written = Object.keys(patch).filter((k) => k !== "onboarded_at");
  if (written.length > 0) {
    const next = req.filled === true
      ? [...new Set([...was, ...written])]
      : was.filter((f) => !written.includes(f));
    if (next.length !== was.length || next.some((f, i) => f !== was[i])) patch.filled_fields = next;
  }

  if (paceDefaulted) {
    patch.filled_fields = [...new Set([...(patch.filled_fields ?? current.filled_fields ?? []), "pace"])];
  }

  // Composed from `current`: if another answer moved the list since, this one is worked out again.
  if (patch.restrictions !== undefined) {
    if (!(await deps.store.swapRestrictions(userId, current.restrictions, patch.restrictions))) {
      if (attempt >= 5) throw new Error("restrictions kept moving under a profile patch");
      return patchProfile(deps, userId, req, attempt + 1);
    }
    delete patch.restrictions;
  }
  const profile = await deps.store.patchProfile(userId, patch);

  // A typed weight is also a weigh-in (#84): the log the Progress chart draws has a manual half,
  // and this is where it is written, dated by `typedWeightDate` — and the last write of a day wins,
  // so retyping a weight corrects the chart rather than adding a second point to it.
  if (patch.weight_kg !== undefined && patch.weight_kg !== null) {
    await deps.store.putWeight(userId, await typedWeightDate(deps, userId), patch.weight_kg);
    await evaluateMilestones(deps, userId);
  }

  const { targets, basis } = explainTargets(profile);
  const entitlement = await entitlementFor(deps, userId);
  const promo = await promoOf(deps, new Date(), profile.country);
  const exitOfferEnabled = await exitOfferEnabledOf(deps, promo);
  return {
    ok: true,
    view: {
      profile, targets, microGoals: microGoals(profile, targets), basis, onboarded: profile.onboarded_at !== null,
      age: ageFrom(profile.birth_year, new Date(`${localDate(deps.config.timezone)}T12:00:00Z`)),
      isAdmin: await deps.store.roleOf(userId) === "admin",
    isStaff: await isStaffAccount(deps, userId),
      limits: await limitsOf(deps, userId, entitlement.active), timezone: deps.config.timezone, entitlement,
      healthConnected: await healthConnected(deps, userId),
      telegramBot: deps.config.telegramBotUsername || null,
      paywall: paywallOf(deps, profile.lang, userId, exitOfferEnabled.web, promo),
      exitOfferEnabled,
      promo,
      coachName: threadCopyFor(profile.lang).coach.name,
      donate: donateOf(deps.config),
      hasLoggedMeal: await hasLoggedMeal(deps, userId),
      voiceInputEnabled: false,
      voiceInputOnDevice: await switchOn(deps, "voice.input"),
      // The FIRST answer to the country question is where a pending friend's link is applied
      // (#3878: no step is asked). An empty link reads as
      // "no program" to every shipped build. A later edit, or the system's own fill, keeps the link:
      // the phone and the web You screen store this response and draw the invite card from it.
      referral: {
        ...await referralView(deps, userId),
        ...(req.country !== undefined && !req.filled && (current.country === null || (current.filled_fields ?? []).includes("country"))
          ? { link: "" } : {}),
      },
      analytics: await analyticsServerContext(deps, userId, profile),
    },
  };
}
