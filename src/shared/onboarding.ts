// Onboarding: the sequence, the questions, the editable copy, and the analytics vocabulary.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// THREE LAYERS, AND THE LINE BETWEEN THEM IS THE POINT
//
//   1. STEPS   — the profile fields onboarding must fill. Fixed in code. `targets.ts` computes a
//                calorie target from these, so the set is not editable by anyone at runtime.
//   2. SCREENS — how those fields are grouped, and the unit the copy is keyed by. Fixed in code; a
//                screen may be turned OFF only if nothing it collects reaches the arithmetic.
//   3. CONTENT — the words. What Calodex SAYS to pose each question, the option labels, the front
//                door, and the plan. Fully editable from the backend admin, validated on the write.
//
// An admin can rewrite every sentence in onboarding and cannot break the target math, cannot drop
// the sex question that every published BMR equation needs, and cannot invent a pace option the
// server would reject. `validateOnboardingContent` is where that boundary is enforced, and it is
// enforced on the WRITE, so bad copy never reaches a phone.
//
// WHAT IS *NOT* HERE, AND WHY. The conversation AROUND the questions — Calodex's reply to each answer
// and the branch logic that makes a reply speak to the branch taken — lives in `onboarding-chat.ts`,
// compiled in, under test, and NOT admin-editable. An admin text box in front of a health statistic
// is an unsubstantiated claim with no gate in front of it — the `claims.ts` reasoning — so a cited
// figure stays code. `product/design/onboarding/copy.md` quotes both halves in English.
// ─────────────────────────────────────────────────────────────────────────────────────────────
//
// FIELD-DERIVED, NOT A STEP COUNTER. The current question is whichever field is still null. A
// counter loses its place when the app is killed mid-flow or reinstalled, and the failure is not
// symmetric: being asked your height twice is annoying, but being skipped past a question the
// target math needs produces a number computed from a default nobody chose.
//
// The server owns the truth (it validates and stores), and the app derives the same value locally
// so it can render the next question without a round trip. One implementation, so they cannot
// disagree about what "next" means.

import { BRAND_TOKENS, branded } from "./brand.ts";
import { COUNTRY_NAMES } from "./country-names.generated.ts";
import type { AdminWindowEcho } from "./dates.ts";
import type { Barrier, Goal, Lang, Profile } from "./types.ts";
import { genderedRussian, LANG_TAG, type CountForms } from "./lang.ts";
import { ACTIVITY_LEVELS, BARRIERS, COUNTED_BEFORE, PACES, SEXES, SITUATIONS, STREAK_GOALS } from "./types.ts";
import { DIETS, MEDICAL_TAGS } from "./targets.ts";
import { isCustomMedicalTag, isMedicalOption } from "./restrictions.ts";
import { lintCopy } from "./claims.ts";

// ── Steps: the fields ────────────────────────────────────────────────────────────────────────

/**
 * The questions, in order. Each names the profile field that answers it.
 *
 * THE ORDER IS THE DESIGN'S (`product/design/DIRECTION.md` § The onboarding flow): goal, then who
 * you are, then your numbers, then how you move, then where you want to be and how fast. Two things
 * downstream depend on it and would be wrong if it changed:
 *
 *   - the wrong-direction check on the goal weight ("you're at 93 and asked to lose to 95") reads
 *     the current weight, so weight comes first;
 *   - the pace screen prints a landing month, which needs the activity multiplier,
 *     so activity comes before the target.
 */
export const ONBOARDING_STEPS = [
  "goal", "sex", "birth_year", "height_cm", "weight_kg", "activity", "target_weight_kg", "pace",
  "counted_before", "barriers", "situations", "diet", "medical", "country", "streak_goal_days",
] as const;
/**
 * The answer keys, in flow order. Most name the profile column the answer lands in; `diet` and
 * `medical` name the SUBSET of `restrictions` they write — `dietsOf`/`medicalOptionsOf` are the reads and
 * the server merges each PATCH view inside that one column, so no client composes it.
 */
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

/**
 * Whether a step applies to this profile at all.
 *
 * A maintaining user is asked neither a target weight nor a pace: both are questions about a
 * change they are not making, and a required field with no meaning is how a flow acquires a "skip"
 * button that then has to be handled at every later step.
 */
export function stepApplies(step: OnboardingStep, p: Profile): boolean {
  if (p.goal === "maintain" && (step === "target_weight_kg" || step === "pace")) return false;
  // A first-timer has nothing to have stopped them: "Counted calories before?" → "Never"
  // skips the barrier question (the situation one stays, reworded — its copy carries the variant).
  if (step === "barriers" && p.counted_before === "never") return false;
  return true;
}

// ── Screens: how the fields are grouped ──────────────────────────────────────────────────────

/**
 * The groups the copy is keyed by, in the order the design asks them.
 *
 * THEY ARE NO LONGER SCREENS, and the name is kept anyway. The flow is one chat now: Calodex asks one
 * question at a time and the answer arrives in the same conversation. But the grouping is still the
 * unit the admin edits, the unit the funnel counts, and the unit `SCREEN_FIELDS` binds the fields
 * to — renaming it would churn the admin, the stored content row and every funnel row already
 * recorded, for a word.
 *
 * `country` is the only one that may be switched off, and it is the only one whose field does not
 * enter the calorie arithmetic.
 */
export const ONBOARDING_SCREENS = [
  "goal", "sex", "age", "height", "weight", "activity", "target", "pace",
  "counted", "barrier", "situation", "diet", "medical", "country", "streak",
] as const;
export type OnboardingScreenId = (typeof ONBOARDING_SCREENS)[number];

/**
 * The places that are not PROFILE questions.
 *
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 * INTERSTITIALS ARE NOT SCREENS, AND THAT IS THE WHOLE REASON THEY ARE SAFE
 *
 * None of these collects a profile field. So they are absent from `ONBOARDING_STEPS`, absent from
 * `ONBOARDING_SCREENS`, and absent from `SCREEN_FIELDS` — which means the three-layer boundary
 * above, and every rule `validateOnboardingContent` enforces about it, is exactly the shape it was
 * before they existed. Adding a place a user can BE does not add a place a calorie target can come
 * from.
 *
 * `baseline` (the BMI the user's own height and weight compute, on a neutral bar) and `prelim`
 * (the mid-journey plan: burn versus the number the answers produce) sit between the questions
 * that feed them. They read the profile and write nothing; their words are code in
 * `onboarding-chat-copy.ts`, never admin copy, because one of them carries a health number.
 * `paywall_try` and `paywall_offer` are the plans sheet's B (try for free) and C (exit offer) steps
 * (ieat-app#3719): their own places, so the funnel shows who saw which screen, not three views of `paywall`.
 * `paywall` is the plans
 * sheet straight after the plan (ieat-app#3136): recorded by the app when the sheet stands in the
 * run's path, with its result as the answer — without it the funnel's last screen after a decline
 * reads "plan". `signup` is legacy: builds before sign-in became optional counted the account
 * step between the plans and `country` (ieat-app#3203), so the place stays for their events and
 * the funnel's row, but no current walk emits it. The friend's link is not a step (#3878): a code a
 * walk arrived with is applied silently at the country on every surface (#3195, #3776). `health` is
 * the post-plan Apple Health offer; on a surface
 * without it (the browser) the prompt is not emitted — see `promptsFor`.
 *
 * They are all places analytics counts, because the funnel's job is to price them. A beat that
 * costs more people than it convinces has to be visible as a drop between two rows.
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 */
export const ONBOARDING_INTERSTITIALS = [
  "welcome", "baseline", "prelim", "snap", "made_for_you", "example", "summary", "signup", "paywall", "paywall_try", "paywall_offer", "health",
] as const;
export type OnboardingInterstitial = (typeof ONBOARDING_INTERSTITIALS)[number];

/**
 * Everywhere a user can be during onboarding, in the funnel's canonical row order.
 *
 * The analytics vocabulary, and the row order of the admin's funnel table — so a drop between two
 * rows reads as a drop. Fixed in code: the questions are asked in an order the replies depend on.
 * `signup` remains at its historical position for old builds' events; it is not a step the current
 * walk emits. An experiment arm may reorder the span from the welcome to the plan only within
 * `ORDER_AFTER` (`onboarding-order.ts`), which names why each edge holds — and that arm's funnel
 * reads in the arm's order, not this one.
 */
export const ONBOARDING_PLACES = [
  "welcome", "goal", "sex", "age", "height", "weight", "activity", "baseline", "target",
  "pace", "prelim", "counted", "snap", "barrier", "situation", "made_for_you", "diet", "medical", "example", "summary", "paywall", "paywall_try", "paywall_offer", "signup", "country", "health", "streak",
] as const;
export type OnboardingPlace = OnboardingScreenId | OnboardingInterstitial;

/**
 * The progress dash's segments — the places between the welcome and the plan, in the DEFAULT walk
 * order (`onboarding/*` boards, fourteen `<i>` each). An arm's dash is `dashPlaces(order)`.
 *
 * The welcome is before the count; `signup`, `paywall`, `paywall_try`, `paywall_offer`, `country`, `health` and
 * `streak` sit past it (the phone asks the streak goal after the first verdict and its paywall; the
 * web walk no longer asks it, #3906). So the bar is `ONBOARDING_PLACES` minus those eight, and
 * `summary` — the plan — is the last segment lit.
 */
export const DASH_PLACES: readonly OnboardingPlace[] = ONBOARDING_PLACES.filter(
  (p) => !["welcome", "signup", "paywall", "paywall_try", "paywall_offer", "country", "health", "streak"].includes(p),
);

/** The dash position of a place, or -1 for a place that is not a segment (the welcome et al.). */
export const dashIndex = (place: OnboardingPlace): number => DASH_PLACES.indexOf(place);

/**
 * Which fields each group collects, in the order Calodex asks them.
 *
 * This is the mapping that makes the flow safe to resume: the question to ask is the first one the
 * profile has no answer for (`resumeAt`, in `onboarding-chat.ts`), and everything before it has an
 * answer already on the profile.
 *
 * AT MOST TWO ENTRY FIELDS PER GROUP, and the cap outlived the screens that needed it. It is
 * trivially satisfied by a chat, which has one composer and asks one thing at a time — that is
 * STRICTLY stronger, not a reason to drop the rule. The rule is what stops the next person pairing
 * three numbers back into one form:
 *
 * A number pad covers roughly the bottom 340 points of the screen and has no return key, so a
 * screen with three number fields puts the third field AND the primary button underneath a keyboard
 * there is no obvious way to close. Measured here on a 17 Pro: the goal-weight field sat exactly
 * where the keyboard's own toolbar renders, so reaching for it dismissed the keyboard instead, the
 * number went nowhere, and the only symptom was a Continue button that stayed disabled without
 * saying why. `InputAccessoryView` was built as the escape hatch and does not attach at all under
 * the New Architecture in this Expo/RN version, mounted inside the screen or hoisted above it.
 */
export const SCREEN_FIELDS: Record<OnboardingScreenId, readonly OnboardingStep[]> = {
  goal: ["goal"],
  sex: ["sex"],
  age: ["birth_year"],
  height: ["height_cm"],
  weight: ["weight_kg"],
  activity: ["activity"],
  target: ["target_weight_kg"],
  pace: ["pace"],
  counted: ["counted_before"],
  barrier: ["barriers"],
  situation: ["situations"],
  diet: ["diet"],
  medical: ["medical"],
  country: ["country"],
  streak: ["streak_goal_days"],
};

/**
 * Screens an admin may switch off, and why only these.
 *
 * A screen is optional exactly when nothing it collects reaches `explainTargets`. `country` tunes
 * what the analyzer expects to see on a plate; every other screen feeds the number. Turning one of
 * those off would not shorten onboarding, it would produce a calorie target computed from a value
 * nobody chose — which is the failure this whole subsystem is written to prevent.
 */
export const OPTIONAL_SCREENS: readonly OnboardingScreenId[] = ["country"];

export function screenIsOptional(id: OnboardingScreenId): boolean {
  return OPTIONAL_SCREENS.includes(id);
}

/** The group a given step is asked in. Total by construction — every step is in exactly one. */
export function screenForStep(step: OnboardingStep): OnboardingScreenId {
  for (const id of ONBOARDING_SCREENS) {
    if (SCREEN_FIELDS[id].includes(step)) return id;
  }
  // Unreachable while `SCREEN_FIELDS` covers `ONBOARDING_STEPS`; a test asserts it does.
  throw new Error(`no screen collects "${step}"`);
}

/**
 * Whether this BINARY can render a group the server named.
 *
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 * THE OLD-APP / NEW-SERVER CASE, WHICH IS NOT HYPOTHETICAL
 *
 * Onboarding copy is fetched at runtime, and an app on the App Store outlives the server it was
 * built against by months. So a phone WILL eventually be handed a screen id that its code has no
 * fields, no controls and no renderer for — the first time a new question is added.
 *
 * That case reached a simulator during development, from nothing more exotic than a server process
 * that had been running since before the screens were renamed. The app did not degrade: it threw
 * `Cannot read property 'some' of undefined` on every render and onboarding was a blank screen,
 * which for a user on a fresh install is an app that does not start.
 *
 * Unknown screens are therefore DROPPED, here, once. The user gets the flow their binary knows —
 * which is a complete, correct flow, because the fields are compiled in and only the words are not.
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 */
export function isKnownScreen(id: string): id is OnboardingScreenId {
  return (ONBOARDING_SCREENS as readonly string[]).includes(id);
}

// ── Content: the editable words ──────────────────────────────────────────────────────────────

/**
 * The mascot's expressions.
 *
 * A closed list, because each one is a drawn face in the app. The chat picks the mood in code —
 * concerned on a refusal, cheerful on the plan — rather than reading one out of the copy: a mood is
 * a reaction to what just happened, and an admin cannot know that from a text field.
 */
export const MASCOT_MOODS = ["wave", "happy", "think", "cheer", "care", "idle", "joy"] as const;
export type MascotMood = (typeof MASCOT_MOODS)[number];

export interface OnboardingOptionContent {
  label: string;
  /** The second line under an option. Optional, and worth having wherever a label is ambiguous. */
  hint?: string;
}

/**
 * What Calodex says to pose ONE question, and what the input looks like while it is open.
 *
 * `lines` is a list because Calodex sends bubbles, not paragraphs: "A little about you, for the
 * calorie formula. Which fits you?" is one bubble, and the age that follows it is another.
 * One entry, one bubble. The FIRST line is the question and is required; a later line may be
 * empty, and an empty line renders nothing (ieat-app#2756).
 */
export interface OnboardingAskContent {
  lines: string[];
  /**
   * Headline variants, keyed by the `counted_before` answer that selects them — the question is
   * the same, the wording speaks to the branch ("What would you want easier?" after "I count
   * now"). `askLines` falls back to `lines` when the key is absent or the field was never asked.
   */
  variants?: Record<string, string[]>;
  /** The composer's placeholder while this question is open. Typed questions only. */
  placeholder?: string;
}

export interface OnboardingScreenContent {
  id: OnboardingScreenId;
  /**
   * What Calodex says to ask each field in this group, keyed by the field name.
   *
   * REQUIRED FOR EVERY FIELD THE GROUP COLLECTS. A missing entry is a question with nothing to ask
   * it with, which in a chat is not a degraded screen — it is a conversation that stops.
   */
  asks: Record<string, OnboardingAskContent>;
  /** Per-option copy, keyed by the closed vocabulary for this group. */
  options?: Record<string, OnboardingOptionContent>;
  /** Optional screens only — see `OPTIONAL_SCREENS`. Ignored, and forced true, on required ones. */
  enabled?: boolean;
}

/**
 * The front door. What this is, before the first question.
 *
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 * WHY THE FIRST THING THE APP SAYS IS WHAT IT WILL NOT ASK FOR
 *
 * Across seven calorie apps and 2,792 low-star reviews, the billing cluster is the largest
 * complaint for every single one — floor 15%, median 27%, the category leader at 48%
 * (`marketing/research/2026-07-28-category-billing-crossread.md` §1). The same doc's §3 finds the
 * pattern: the harder a paywall sits in front of first value, the more the reviews reach for
 * "scam", "misleading", "tricked".
 *
 * This app has no email field of its own. It DOES get a paywall (decision 2026-08-24,
 * marketing/DECISIONS.md): at the very end, after the first photo's verdict, behind a 7-day trial —
 * never in front of the number or the first verdict, which is what §3 says must not be withheld.
 *
 * THE TRUST POINT HAS BEEN NARROWED TWICE, and each time by something that shipped. "No card, no
 * email, no name — nothing to cancel later" was the welcome's first line: the paywall took the
 * card and the cancelling (a trial takes one, and there is then something to cancel), and issue
 * #95 took the email, because sign-in now asks both providers for the address. What is left is the
 * half that is still true — you can use the whole app without an account at all — and it is the
 * half that was always doing the work.
 *
 * THREE RULES ON THE WORDING, all enforced by a test over the WHOLE of the content below — a rule
 * that reads one screen is a rule that moves the sentence to the next one:
 *   - never name a competitor. All seven have the complaint; naming one invites a fair-comparison
 *     argument we lose.
 *   - never claim "free" bare. `design-notes.md` § The plans allows exactly two qualified forms,
 *     "free to try" and "N days free"; §5 of the cross-read rules out the unqualified claim by
 *     name.
 *   - never promise away the card, the trial, or the cancelling. This is the rule that did not
 *     exist, which is how a sentence contradicting docs/PAYWALL.md survived the merge that added
 *     the paywall — asserted in four E2E flows the whole time, one of which shoots the App Store
 *     screenshots. A promise about billing is the one kind of copy a reviewer's memory cannot hold.

 * ─────────────────────────────────────────────────────────────────────────────────────────────
 */
export interface OnboardingWelcomeContent {
  /** The headline, then its subtitle (ieat-app#2050). May be EMPTY or hold empty lines — an empty line renders nothing (ieat-app#2756). */
  lines: string[];
  /** The primary button — "Get started". */
  cta: string;
  /** The second door — "I already have an account". */
  signin: string;
  /** Which bundled hero the screen draws — a `WELCOME_IMAGE_KEYS` member. Absent: the app's default. */
  image?: WelcomeImageKey;
  /**
   * An uploaded plate that replaces the bundled one (#4321), so an experiment can give a country its
   * own dish. The app downloads it and draws `image` (or the default) until it lands. A client that
   * predates the field ignores it, which is why it is not a new value of `image`.
   */
  plate?: WelcomePlateAsset;
  /**
   * A country's own uploaded plate, over `plate` (#4321). STORED only: the server resolves the
   * reader's country and serves the result as `plate`.
   */
  plates?: Partial<Record<Exclude<CountryCode, "other">, WelcomePlateAsset>>;
}

/** A plate's figures and the sha256 of its photo in the onboarding asset store. */
export interface WelcomePlateAsset extends WelcomePlate {
  photo: string;
}

/**
 * What an experiment arm shows before the plans sheet (ieat-app#3165, T1). `own-meal`: the account
 * is let through for ONE analysis, so the user photographs their own meal and the sheet opens on its
 * first verdict. `welcome-plate`: no analysis — a verdict worked on the welcome plate they already
 * saw, computed against their plan, then the sheet. Absent: the live flow, the sheet straight after
 * sign-up. A client declares `?verdict=FIRST_VERDICT_VERSION` when it can render every arm here;
 * the server enrols no other client in an experiment whose arms carry one. A new arm bumps the
 * version, which takes the clients that cannot draw it out — `ONBOARDING_ORDER_VERSION`'s rule.
 */
export const FIRST_VERDICT_ARMS = ["own-meal", "welcome-plate"] as const;
export type FirstVerdictArm = typeof FIRST_VERDICT_ARMS[number];
export const FIRST_VERDICT_VERSION = 1;
export const isFirstVerdictArm = (v: unknown): v is FirstVerdictArm =>
  (FIRST_VERDICT_ARMS as readonly unknown[]).includes(v);

/**
 * The welcome heroes an experiment may name (ieat-app#2669).
 *
 * A KEY, never a URL: the images are bundled in the app (`lib/hero.ts` → `WELCOME_IMAGES`, which
 * also carries each one's chip figures — nutrient numbers shown as fact, so they live in code a
 * reviewer reads, not in an admin field). An absent `image` means the app's default, and an app
 * that does not know a key draws its default too. A new image is a new entry here, its file under
 * `assets/img` (the web) and its asset in the app repo — all ship through a PR.
 */
export const WELCOME_IMAGE_KEYS = ["french-toast", "grain-bowl", "cordon-bleu", "chicken-rice", "krapao"] as const;
export type WelcomeImageKey = (typeof WELCOME_IMAGE_KEYS)[number];

/**
 * The welcome plates — the figures a hero's chips draw as fact, and the alt text a paywall hero
 * reads aloud (ieat-app#2863). They are nutrient values shown to a stranger: every entry names
 * where the numbers came from, never "looks about right". In shared so the web paywall describes
 * the same plate the phone does (ieat-app#3359).
 */
export interface WelcomePlate {
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
}

/** The hero shown when `welcome.image` is absent or names a key this build does not carry. */
export const DEFAULT_WELCOME_IMAGE: WelcomeImageKey = "french-toast";

// The analyzer reported calories per item and nutrient totals for the whole photo (#1285, #1288).
const frenchToastItems = [
  { name: "French toast", grams: 280, kcal: 560 },
  { name: "Maple syrup", grams: 40, kcal: 120 },
  { name: "Powdered sugar", grams: 10, kcal: 40 },
  { name: "Mixed berries", grams: 60, kcal: 25 },
  { name: "Mint", grams: 2, kcal: 1 },
] as const;

export const FRENCH_TOAST_READING = {
  items: frenchToastItems,
  kcal: frenchToastItems.reduce((sum, item) => sum + item.kcal, 0),
  proteinG: 14.6,
  carbsG: 116.2,
  fatG: 24.21,
  satFatG: 4.5,
  fiberG: 4.5,
  sugarG: 80,
  sodiumMg: 300,
} as const;

export const WELCOME_PLATES: Record<WelcomeImageKey, WelcomePlate> = {
  "french-toast": {
    kcal: FRENCH_TOAST_READING.kcal,
    proteinG: Math.round(FRENCH_TOAST_READING.proteinG),
    carbsG: Math.round(FRENCH_TOAST_READING.carbsG),
    fatG: Math.round(FRENCH_TOAST_READING.fatG),
  },
  "grain-bowl": {
    // The analyzer's own read of the bowl photo (`stored-reads.json` "grainbowl", summed):
    // quinoa 120 g, broccoli, pepper, cucumber, carrot, tomato, celery, 10 g olive oil.
    kcal: 345, proteinG: 8, carbsG: 50, fatG: 12,
  },
  // The three country plates (calodex_app#4321) are estimates from each photo, shown to Kirill
  // on the boards: no analyzer read and no weighed portion behind them.
  "cordon-bleu": { kcal: 890, proteinG: 50, carbsG: 75, fatG: 43 },
  "chicken-rice": { kcal: 870, proteinG: 57, carbsG: 68, fatG: 40 },
  krapao: { kcal: 710, proteinG: 39, carbsG: 64, fatG: 33 },
};

/** Each hero's photo under `assets/img`, for the web surfaces. The app bundles its own copy. */
export const WELCOME_IMAGE_FILES = {
  "french-toast": "frenchtoast.webp",
  "grain-bowl": "hero.webp",
  "cordon-bleu": "plate-de.webp",
  "chicken-rice": "plate-br.webp",
  krapao: "plate-th.webp",
} as const satisfies Record<WelcomeImageKey, string>;

/** The bundled plate a country sees (calodex_app#4321). A country not here sees the default. */
export const COUNTRY_WELCOME_IMAGES: Partial<Record<CountryCode, WelcomeImageKey>> = {
  de: "cordon-bleu", br: "chicken-rice", th: "krapao",
};

/** The bundled hero for a reader in `region`. A hero an arm or an admin chose outranks the country's. */
export function welcomeImageIn(image: string | undefined, region: string | null | undefined): WelcomeImageKey {
  const chosen = image !== undefined && Object.hasOwn(WELCOME_PLATES, image);
  return chosen ? image as WelcomeImageKey : COUNTRY_WELCOME_IMAGES[countryFromRegion(region)] ?? DEFAULT_WELCOME_IMAGE;
}

/** The uploaded plate a reader in `region` sees: their country's, else the default; none = bundled. */
export function welcomePlateIn(
  welcome: Pick<OnboardingWelcomeContent, "plate" | "plates">, region: string | null | undefined,
): WelcomePlateAsset | undefined {
  const country = countryFromRegion(region);
  return (country !== "other" ? welcome.plates?.[country] : undefined) ?? welcome.plate;
}

/** The key a content block's `image` resolves to — absent and unknown both land on the default. */
export function welcomeImageKey(key: string | undefined): WelcomeImageKey {
  return key !== undefined && Object.hasOwn(WELCOME_PLATES, key)
    ? key as WelcomeImageKey
    : DEFAULT_WELCOME_IMAGE;
}

/**
 * The arithmetic being done, as a card in the conversation.
 *
 * The incumbent's equivalent is a progress animation over nothing. This one prints the arithmetic
 * from `TargetBasis`, which was computed before the card was drawn. Labels only: every NUMBER on it
 * comes from the profile response, so no admin edit can make it say something that was not
 * computed.
 */
export interface OnboardingBuildingContent {
  /** Under the counting loader — "Building your personal plan". */
  lines: string[];
  /** The card's label — "Your daily plan". */
  title: string;
  /**
   * The reveal rows' labels. Their VALUES are computed (`planRows`), never editable — a row the
   * arithmetic did not produce is a claim, not a label.
   */
  rows: { calories: string; protein: string; carbs: string; fat: string; diet: string };
  /**
   * The declared-limit row's value, per cap-bearing tag; `{n}` is the cap, filled. A declaration
   * carrying no numeric cap (`lowsugar`) draws no row — there is no limit to print.
   */
  limitCap: { ldl: string; kidneys: string };
  /** Appears only once the count reaches 100 — "Show me the plan". */
  cta: string;
  /** One tap behind the floor marker — the floor explainer card. `{floor}` is filled. */
  floorTitle: string;
  floorBody: string;
}

/** The payoff — the plan card. Editable too, because it is the most-read thing in the flow. */
export interface OnboardingSummaryContent {
  /** "Your plan". */
  lines: string[];
  kcalLabel: string;
  /**
   * The marker under the kcal figure, shown when the share cap or the floor decided the number —
   * "capped for safety · never below {floor}". `{floor}` is filled from `targets.ts`.
   */
  floorMarker: string;
  /** The macro cards' labels. `satfat` renders only when the user declared it — hence "you asked". */
  macros: { protein: string; carbs: string; fat: string; satfat: string };
  /** One tap behind the marker — the share-cap explainer, `{share}` filled from `targets.ts`. */
  capNote: string;
  /** The plan's button. The phone's plan button is `continueLabel`, not this. */
  cta: string;
}

/**
 * The words around the questions the screens themselves need — the one Continue, the failed-save
 * line, the pickers' spoken labels and the wheel's unit word (ieat-app#2757). REQUIRED, every one:
 * an empty Continue is a door with no handle.
 */
export interface OnboardingUiContent {
  /** The one button under every screen that answers something. */
  continueLabel: string;
  /** A failed answer save: the answer is still on screen, Continue sends it again. */
  saveKept: string;
  /** The composer's idle placeholder on the surfaces that have one (the web's). */
  idlePlaceholder: string;
  /** VoiceOver's hint on a row whose tap IS the answer — activation also advances. */
  optionContinues: string;
  /** The steppers' spoken −/+ and the stepper's own button. */
  stepper: { less: string; more: string; continue: string };
  /**
   * The unit word beside a wheel's numeral — "32 years". `yearsCount` is the same word as a
   * whole counted template — the wheel's rows, where a language declines it per number.
   */
  units: { years: string; yearsCount: CountForms };
}

/**
 * The beats between the questions — the explainers that ask nothing (ieat-app#2757). `ageWhy` and
 * `echo` are optional and may hide: an empty string renders nothing (ieat-app#2756). The rest are
 * required — a beat with no words is a dead screen.
 */
export interface OnboardingBeatsContent {
  /** Under the age question: why it is asked. May be empty (hidden). */
  ageWhy: string;
  /**
   * The answer said back under the activity question — `{rest}` is the computed resting burn, may
   * be empty (hidden). `days` is retired (ieat-app#3192: the Target screen prints no burn line); a
   * stored revision may still carry it and nothing reads it. It is still SERVED as "" (a hidden line):
   * a shipped build's `usableBeats` requires a string there and would otherwise discard the whole
   * beats block. Drop it only after the OTA that stops reading it.
   */
  echo: { rest: string; days?: string };
  /**
   * The BMI beat's words. The band labels stay code (`bmiRangeLabel`, shared with Progress) —
   * only the title, the "BMI" glyph and the one-line explanation move.
   */
  baseline: { title: string; bmi: string; what: string };
  /**
   * The mid-journey plan beat: burn vs the plan's kcal, the gap named as the pace.
   * `{delta}`/`{burn}` are computed.
   */
  prelim: { title: string; burn: string; gap: string; eat: string; perDay: string; keepTitle: string };
}

/**
 * The target ruler's own words (ieat-app#2757). `markers` are the labels ON the ruler — each
 * carries `{weight}`, a formatted weight WITH unit (weightDisplay); the sign's role is carried by
 * picking down/up, because "−" is U+2212, not a hyphen. `suggestion` is the line the web `/start`
 * offers under the ruler — `{weight}` the suggested figure, `{pct}` the distance as a share.
 * All required — a ruler with no words is a dead control.
 */
export interface OnboardingTargetContent {
  markers: { lowest: string; now: string; nowLowest: string; deltaDown: string; deltaUp: string };
  suggestion: { down: string; up: string };
}

/**
 * The pace screen's words (ieat-app#2757). `rate`/`rateSuffix` stay required for the already-shipped
 * clients that compose the rate from them; current clients format it through `paceRateLine` instead.
 * `result` is the projection line current clients read. `echo` — the
 * answer said back above the pick — may be empty and renders nothing (ieat-app#2756). `{rate}` is
 * the projected rate with unit; `{target}`/`{month}` the projection's figure and month (a stored
 * `result` may still carry a ` · …{kcal}…` segment: it is cut off when read, and a new save is
 * refused for it — ieat-app#3192); `{from}`/`{to}` the user's two weights. `capMarker`/`floorMarker` stay code —
 * the cap and floor's own explanation is bound to `explainTargets`, not editable copy.
 */
export interface OnboardingPaceContent {
  /** Already-shipped clients compose their big number from this; current clients use `paceRateLine`.
   * @deprecated */
  rate: string;
  /** Already-shipped clients compose their big number from this; current clients use `paceRateLine`.
   * @deprecated */
  rateSuffix: string;
  /** "{target} around {month}" — a stored revision may still carry a trailing " · …{kcal}…" segment, cut when read; a new save with `{kcal}` is refused (ieat-app#3192). */
  result: string;
  /** The pace question per goal ("How fast you want to lose weight"), whole sentences. Absent → the language's compiled-in heading; blank → the `asks.pace` line. */
  heading?: { lose: string; gain: string };
  echo: string;
}

/**
 * The plan screen's words (ieat-app#2757) — the card titles, the goal headline in its four shapes,
 * the answers card's rows, the sat-fat declaration, the first-step card, the loader's caption and
 * the journey chart's aria name. `changeAnytime` may be empty and renders nothing (ieat-app#2756).
 * The waterfall's own words (`howCalc`, the bar names, `method`/`methodSource`) stay code — shared
 * with the You screen and bound to `explainTargets`. `planCopyFor.goalLine` is dead copy and did
 * not move.
 */
export interface OnboardingPlanContent {
  /** "Your weight" / "Every day" / "Your info" / "Based on your answers" — the card titles. */
  weightTitle: string;
  everyDay: string;
  infoTitle: string;
  basedOn: string;
  /** "You can change this anytime" — may be empty (hidden). */
  changeAnytime: string;
  /**
   * The headline's four shapes — `{kg}`/`{month}`/`{range}` are computed. `maintain` is the ONE
   * maintain title, deduped from `planCopyFor.goalStay` and `chatCopyFor.plan.goalMaintain`.
   */
  goal: { lose: string; gain: string; maintain: string; maintainRange: string };
  /** The answers card's rows — `{kg}`/`{month}` computed on the target row's value. */
  info: { startWeight: string; goalWeight: string; activity: string; target: string; targetLose: string; targetGain: string };
  /** The declared saturated-fat limit — `{g}` formatted. */
  satFat: { label: string; asked: string; perDay: string };
  /** The last card — `{kcal}` is the day's target. */
  first: { title: string; step: string };
  /** The loader's goal caption — `{kg}`/`{month}` computed. */
  loader: { goal: string; lose: string; gain: string };
  /** The journey chart's aria name — `{from}`/`{to}`/`{month}` are the endpoints and the month. */
  chart: { estimateAria: string };
}

/**
 * The legacy account step, the Apple Health offer, the Live Activity step and the first meal's
 * beats (ieat-app#2757, area d). Every string is REQUIRED — none hides. What stays code: the
 * provider buttons, terms and consent lines and `phoneCopyFor.email` (legal, shared with the
 * standalone sign-in), the Profile referral card, the Health sync diagram's chips and the dimmed
 * Today backdrop, the camera and the first verdict's sheet.
 */
export interface OnboardingSignupContent { heading: string; line: string }
export interface OnboardingHealthContent { title: string; body: string }
/** The three step titles the Live Activity cycles through, and its button. */
export interface OnboardingLiveActivityContent { titles: [string, string, string]; go: string }
export interface OnboardingFirstMealContent {
  ask: string; react: string; photo: string; tell: string; keepGoing: string; correct: string; afterAsk: string;
}

/**
 * The refusals (ieat-app#2757, area e): what Calodex says when an answer is not a number, an age is
 * ambiguous, a target points the wrong way from the weight, and after the goal is flipped. All
 * REQUIRED, none hide. `{weight}`/`{target}` are the two figures that disagree, `{year}` the year the
 * digits would mean, `{age}` the age. What stays code: the under-age stop and the below-healthy
 * card (safety), the cap/floor explanation, `switched.lose` (the pacing brake), the computed promises and `goalEdit.*` (Settings).
 */
export interface OnboardingRefusalsContent {
  invalid: { age: string; height_cm: string; weight_kg: string; target_weight_kg: string };
  ambiguousAge: { line: string; confirm: string };
  direction: { gain: string; lose: string; switchToLose: string; switchToGain: string; above: string; below: string };
  /** Only `gain`: `lose` carries the pacing brake ("faster isn't better") and stays in code. */
  switched: { gain: string };
}

export interface OnboardingContent {
  /**
   * Bumped on every admin save.
   *
   * Carried on every analytics event, so a funnel can be read per version — which is the whole
   * point of making the copy editable. "Completion went up" is only a claim if you know which
   * words were on screen.
   */
  version: number;
  welcome: OnboardingWelcomeContent;
  screens: OnboardingScreenContent[];
  building: OnboardingBuildingContent;
  summary: OnboardingSummaryContent;
  ui: OnboardingUiContent;
  beats: OnboardingBeatsContent;
  target: OnboardingTargetContent;
  pace: OnboardingPaceContent;
  plan: OnboardingPlanContent;
  signup: OnboardingSignupContent;
  health: OnboardingHealthContent;
  liveActivity: OnboardingLiveActivityContent;
  firstMeal: OnboardingFirstMealContent;
  refusals: OnboardingRefusalsContent;
}

/**
 * The option vocabulary each group may label, keyed by group.
 *
 * Sourced from the domain constants rather than retyped, so adding a pace or a restriction tag
 * makes the validator demand a label for it instead of letting the app render a blank row.
 */
/**
 * The ISO 3166-1 countries, and `other`.
 *
 * THE RULE THAT SETS THIS LIST: ISO 3166-1 alpha-2, complete. It was `de | gb | us | other`
 * while the product shipped in eight, then the dominant home of every shipped language — and
 * still a person in Serbia met a question whose only true entry was "Somewhere else" (#4195).
 * The question is where somebody shops, not which market we tuned for, so the answer set is the
 * standard's whole list rather than a cohort. `country-names.test.ts` pins the set and count.
 *
 * THE CODES ARE ISO 3166-1 alpha-2, lowercased, because that is what a region subtag and a
 * country-coded TLD already are — `countryFromRegion` and `suggestFromEmail` both read one
 * without a mapping table, so a country joins this list and those two start answering with it in
 * the same commit. `gb` rather than `uk` is the standard's own spelling of it.
 *
 * NOTHING REQUIRES A ROW PER MEMBER OF THIS LIST. The code reaches a line in the analyzer's prompt
 * naming where the user shops, and the example meal's table (`onboarding-example.ts`), which is
 * `Partial` and falls back to its default row — so growing the list costs no table anywhere,
 * and the NAMES come from CLDR, baked at build time (`countryLabel`), rather than from copy.
 */
export const COUNTRY_CODES = [
  "ad", "ae", "af", "ag", "ai", "al", "am", "ao", "aq", "ar", "as", "at",
  "au", "aw", "ax", "az", "ba", "bb", "bd", "be", "bf", "bg", "bh", "bi",
  "bj", "bl", "bm", "bn", "bo", "bq", "br", "bs", "bt", "bv", "bw", "by",
  "bz", "ca", "cc", "cd", "cf", "cg", "ch", "ci", "ck", "cl", "cm", "cn",
  "co", "cr", "cu", "cv", "cw", "cx", "cy", "cz", "de", "dj", "dk", "dm",
  "do", "dz", "ec", "ee", "eg", "eh", "er", "es", "et", "fi", "fj", "fk",
  "fm", "fo", "fr", "ga", "gb", "gd", "ge", "gf", "gg", "gh", "gi", "gl",
  "gm", "gn", "gp", "gq", "gr", "gs", "gt", "gu", "gw", "gy", "hk", "hm",
  "hn", "hr", "ht", "hu", "id", "ie", "il", "im", "in", "io", "iq", "ir",
  "is", "it", "je", "jm", "jo", "jp", "ke", "kg", "kh", "ki", "km", "kn",
  "kp", "kr", "kw", "ky", "kz", "la", "lb", "lc", "li", "lk", "lr", "ls",
  "lt", "lu", "lv", "ly", "ma", "mc", "md", "me", "mf", "mg", "mh", "mk",
  "ml", "mm", "mn", "mo", "mp", "mq", "mr", "ms", "mt", "mu", "mv", "mw",
  "mx", "my", "mz", "na", "nc", "ne", "nf", "ng", "ni", "nl", "no", "np",
  "nr", "nu", "nz", "om", "pa", "pe", "pf", "pg", "ph", "pk", "pl", "pm",
  "pn", "pr", "ps", "pt", "pw", "py", "qa", "re", "ro", "rs", "ru", "rw",
  "sa", "sb", "sc", "sd", "se", "sg", "sh", "si", "sj", "sk", "sl", "sm",
  "sn", "so", "sr", "ss", "st", "sv", "sx", "sy", "sz", "tc", "td", "tf",
  "tg", "th", "tj", "tk", "tl", "tm", "tn", "to", "tr", "tt", "tv", "tw",
  "tz", "ua", "ug", "um", "us", "uy", "uz", "va", "vc", "ve", "vg", "vi",
  "vn", "vu", "wf", "ws", "ye", "yt", "za", "zm", "zw",
  "other",
] as const;
export type CountryCode = (typeof COUNTRY_CODES)[number];

/**
 * The country's name in the reader's language, from CLDR — read from `COUNTRY_NAMES`, generated
 * at build time (`src/scripts/country-names.ts`) because Hermes has no `Intl.DisplayNames`.
 *
 * NOT A COPY TABLE, and that is the same call this PR already made for month names: a hand-written
 * table of 249 ISO regions in forty-five languages is ~11,000 strings an admin would be handed a
 * text box for, and our own month table had Spanish, Russian and Vietnamese wrong at once before it was
 * deleted. A country's name is data, not voice — `Deutschland`, `Германия`, `Việt Nam` — and CLDR
 * has it right; it is baked in at build time, so it is a snapshot, regenerated by the script. If ISO itself changes, the change is one code here plus regenerating the names.
 *
 * `other` IS NOT A REGION and is never passed to `Intl`: it is the sentinel meaning "none of
 * these", it needs the product's own voice ("Somewhere else"), and it is the one
 * option whose label stays in the editable content. This returns the code for it so a caller's
 * `content label ?? countryLabel(...)` finds the written one.
 */
export function countryLabel(code: CountryCode, lang: Lang): string {
  if (code === "other") return code;
  return COUNTRY_NAMES[lang][code]!;
}

/** What a country search matches: the name in the reader's language and the English one. */
export function countrySearchNames(code: Exclude<CountryCode, "other">, lang: Lang): string[] {
  const local = countryLabel(code, lang);
  const en = countryLabel(code, "en");
  return local === en ? [local] : [local, en];
}

/**
 * Lowercase, punctuation folded to the form a person types: combining marks stripped except in
 * the Indic blocks (whose vowel signs are letters of the word, not decoration), apostrophes
 * straightened, `&` read as `and`, hyphens read as spaces, and a `St`/`St.` prefix with more text
 * after it read as `saint`. `/start`'s inline script embeds this same function, so the server,
 * the page and the clients cannot drift into three search dialects.
 */
export function countrySearchFold(s: string): string {
  return s.toLowerCase().normalize("NFD")
    .replace(/\p{M}/gu, function (mark) {
      var code = mark.charCodeAt(0);
      return code >= 0x0900 && code <= 0x0dff ? mark : "";
    })
    .replace(/[’‘\u02bc]/g, "'").replace(/&/g, "and").replace(/-/g, " ")
    .replace(/\bst\.?(?=\s+\S)/g, "saint")
    .replace(/\s+/g, " ").trim();
}

/** Keep self-contained: /start embeds this function with the shared fold. */
export function rankCountries(
  ordered: readonly CountryCode[], query: string,
  names: (code: Exclude<CountryCode, "other">) => string[], fold: (s: string) => string,
): { options: CountryCode[]; suggestions: boolean } {
  const q = fold(query);
  if (!q) return { options: [...ordered], suggestions: false };
  const exact: CountryCode[] = [], prefix: CountryCode[] = [], contains: CountryCode[] = [];
  const candidates = new Map<CountryCode, string[]>();
  for (const code of ordered) {
    if (code === "other") continue;
    const labels = names(code).map(fold);
    if (labels.includes(q)) exact.push(code);
    else if (labels.some(n => n.startsWith(q))) prefix.push(code);
    else if (labels.some(n => n.includes(q))) contains.push(code);
    else candidates.set(code, labels);
  }
  const options = [...exact, ...prefix, ...contains];
  const chars = Array.from(q);
  function oneEdit(name: string): boolean {
    const target = Array.from(name);
    if (Math.abs(chars.length - target.length) > 1) return false;
    let i = 0;
    while (i < chars.length && chars[i] === target[i]) i++;
    const tail = (a: string[], start: number) => a.slice(start).join("");
    if (chars.length > target.length) return tail(chars, i + 1) === tail(target, i);
    if (chars.length < target.length) return tail(chars, i) === tail(target, i + 1);
    return tail(chars, i + 1) === tail(target, i + 1) ||
      (chars[i] === target[i + 1] && chars[i + 1] === target[i] &&
       tail(chars, i + 2) === tail(target, i + 2));
  }
  const fallback = !options.length && chars.length >= 5;
  if (fallback) {
    for (const [code, labels] of candidates) if (labels.some(oneEdit)) options.push(code);
  }
  const suggestions = fallback && options.length > 0;
  options.push("other");
  return { options, suggestions };
}

/** True when the query is inside the country's local or English name (`other` never matches). */
export function countryMatches(code: CountryCode, lang: Lang, query: string): boolean {
  if (code === "other") return false;
  const q = countrySearchFold(query);
  return q !== "" && countrySearchNames(code, lang).some((n) => countrySearchFold(n).includes(q));
}

/**
 * The flag a country draws (the 16-country board): the two regional indicators the code
 * spells — computed, because a table of flags is that many things to keep. `other` is a
 * sentinel, not a region: it gets no flag, and its caller draws the ellipsis instead. A code this
 * list does not carry is still rendered — a raw region string can land on a profile — so the
 * guard answers null rather than throwing.
 */
export function countryFlag(code: string): string | null {
  if (!/^[a-z]{2}$/.test(code)) return null;
  return String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 97));
}

/**
 * The options for the country question, in the order this reader should see them.
 *
 * SORTED BY THE NAME ON SCREEN, with `Intl.Collator`, because a list in code order is one nobody
 * scans and "alphabetical" is not one order across the languages — Austria files
 * under Ö in German and А in Russian. `other` is pinned last: it is the answer we are trying to
 * get away from, and an alphabet should not be able to promote it.
 *
 * `suggestionFirst` runs over the RESULT, so a suggestion still arrives at the top.
 */
/**
 * True when an option's label comes from CLDR rather than from the editable content.
 *
 * ONE PREDICATE, THREE READERS: the content validator does not demand a label for it, the admin
 * editor does not draw a text box for it, and the question renderer falls back to `countryLabel`
 * when the content has none. Three copies of "except the countries" is one of them eventually
 * disagreeing — an admin handed a box whose value is then ignored, or a save refused for a label
 * the editor never offered.
 *
 * `other` is excluded: it is a sentinel, not a region, and "Somewhere else" is the product's
 * voice. It stays in the content, in every language, and stays required.
 */
export const optionLabelIsData = (id: OnboardingScreenId, value: string): boolean =>
  id === "country" && value !== "other";

export function countryOptions(lang: Lang): CountryCode[] {
  const compare = new Intl.Collator(LANG_TAG[lang]).compare;
  return [
    ...COUNTRY_CODES.filter((c) => c !== "other")
      .sort((a, b) => compare(countryLabel(a, lang), countryLabel(b, lang))),
    "other",
  ];
}

/**
 * The device's region, mapped onto the ISO country list (`COUNTRY_CODES`).
 *
 * WHY THIS EXISTS AT ALL: the country question is a full stop in front of the payoff that buys the
 * user nothing — it tunes which products the analyzer expects to see, and the phone already knows
 * the answer. Asked, it costs roughly a seventh of the people still in the flow. Read from the
 * locale, it costs nothing and is right for almost everyone.
 *
 * "other" IS A REAL ANSWER, not a failure. A region outside ISO 3166 maps to it exactly as a
 * user picking it would — and so does a device that reports no region at all. There is no null
 * return and no unknown state for a caller to invent behaviour around.
 *
 * The country never reaches `explainTargets`, which is why guessing here is safe and why `country`
 * is the sole member of `OPTIONAL_SCREENS`. A wrong guess changes which brands the analyzer expects,
 * and the user can correct it in settings; it cannot move a calorie target.
 */
export function countryFromRegion(region: string | null | undefined): CountryCode {
  const code = (region ?? "").trim().toLowerCase();
  return (COUNTRY_CODES as readonly string[]).includes(code) && code !== "other"
    ? (code as CountryCode)
    : "other";
}

/**
 * Everything that might say where somebody shops, in the order it deserves to be believed.
 *
 * A REGION IS AN ANSWER; A LANGUAGE AND AN ADDRESS ARE HINTS. That distinction is the whole design.
 * The region is a setting the user chose about where they are, so it skips the question. A language
 * says which supermarket they might know, not which one they are standing in, and an email domain
 * says where they opened an account once — both are worth SEEDING the question with and neither is
 * worth answering it with. A hint that skipped the question would be the #359 defect again, wearing
 * a better guess.
 */
export type CountrySignals = {
  /** Region codes the device or the browser reported, strongest first. */
  regions?: readonly (string | null | undefined)[];
  /** Language codes or tags, same order. A tag's region half is read too. */
  languages?: readonly (string | null | undefined)[];
  /** The address the account signs in with. NEVER leaves the server — see `suggestFromEmail`. */
  email?: string | null;
};

export type CountryResolution = {
  /** The best answer we have. `other` means we have nothing, not that they live nowhere. */
  country: CountryCode;
  /** Put the question to the user. False only when a region answered it outright. */
  ask: boolean;
};

/**
 * What we know about where this user shops, and whether it is good enough not to ask.
 *
 * WHY THE ASK CAME BACK. `country = other` reached prod on an account in Germany (#359): the phone
 * reported a region outside the curated list — an expat with a US App Store region and a German SIM
 * is the ordinary case, not the exotic one — and nothing asked, because the question was switched
 * off wholesale on the strength of the device knowing the answer. It does not always know.
 *
 * So the question is asked EXACTLY when the device could not answer it. That is the cheap half of
 * the trade the original note priced: asked of everybody it cost roughly a seventh of the people
 * still in the flow, and asked only of the people it is load-bearing for it costs that fraction of
 * a much smaller group. `onboarding_events` can measure the real number.
 */
export function resolveCountry(signals: CountrySignals): CountryResolution {
  for (const region of signals.regions ?? []) {
    const code = countryFromRegion(region);
    if (code !== "other") return { country: code, ask: false };
  }
  return { country: suggestCountry(signals), ask: true };
}

/**
 * The best HINT, when no region answered. Language before email: it is a live setting on the device
 * in front of them, where an address is where they opened an account years ago.
 */
function suggestCountry(signals: CountrySignals): CountryCode {
  for (const tag of signals.languages ?? []) {
    // A tag carries its own region ("de-AT", "en-GB"), and that half is a region like any other.
    // Read as the first two-letter subtag AFTER the language, so a script subtag ("zh-Hans-CN")
    // does not hide it — the same rule `/start` applies to `Accept-Language`.
    const [language, ...rest] = (tag ?? "").trim().toLowerCase().split(/[-_]/);
    const fromRegion = countryFromRegion(rest.find((part) => /^[a-z]{2}$/.test(part)));
    if (fromRegion !== "other") return fromRegion;
    const fromLanguage = LANGUAGE_COUNTRY[language ?? ""];
    if (fromLanguage) return fromLanguage;
    // A script subtag names the market a bare language cannot: "zh-Hans" reads China and
    // "zh-Hant" reads Taiwan, where a bare "zh" is the same coin flip "en" is. Scripts are
    // exactly four letters — a two-letter one was already tried as a region, so `es-SV` is
    // El Salvador, not Sweden, however `sv` maps as a language.
    const fromScript = LANGUAGE_COUNTRY[
      rest.find((part) => /^[a-z]{4}$/.test(part) && LANGUAGE_COUNTRY[part] !== undefined) ?? ""
    ];
    if (fromScript) return fromScript;
  }
  return suggestFromEmail(signals.email);
}

/**
 * The language a speaker's market can be guessed from, when one market dominates it.
 *
 * ONLY ENGLISH AND SPANISH SUGGEST NOTHING ON PURPOSE, and that is the rule rather than a gap.
 * English names the United Kingdom and the United States, and a coin flip is not a suggestion —
 * it is a wrong answer half the time, offered first. Spanish is the same shape: Spain and Mexico
 * are both on the list and both large, and which one this app's Spanish readers are in is not
 * something the language tag knows. Every entry below has one market that is most of its
 * speakers; German still suggests Germany with Austria and Switzerland now on the list, because
 * 84 million against 14 is not the English situation. `onboarding.test.ts` audits
 * all of this against the per-language spec, so adding a country or a language is what grows it.
 * `hans`/`hant` are script subtags, not languages — a tag that carries one ("zh-Hans") falls here
 * only after the base language itself has said nothing. Bare `zh` stays unmapped, the same coin
 * flip `en` is; bare `pt` points at Brazil — `pt-PT` resolves on its own region subtag first, so
 * the only reader a bare `pt` hints at is the one whose tag never said, and Portugal is the
 * smaller half of that guess by twenty to one.
 *
 * Getting it wrong costs one position in a sorted list on the app, while the web preselects the
 * guess for explicit confirmation — which is why a dominant guess is worth making and a coin flip is not.
 */
const LANGUAGE_COUNTRY: Record<string, CountryCode | undefined> = {
  de: "de", fr: "fr", it: "it", vi: "vn", id: "id", ru: "ru", hr: "hr", ca: "es",
  pt: "br", nl: "nl", pl: "pl", uk: "ua", sv: "se", da: "dk", fi: "fi", no: "no",
  ja: "jp", ko: "kr", tr: "tr", cs: "cz", sk: "sk", sl: "si", ro: "ro", hu: "hu",
  el: "gr", th: "th", ms: "my", bn: "bd",
  hi: "in", gu: "in", kn: "in", ml: "in", mr: "in", or: "in", pa: "in", ta: "in", te: "in",
  bg: "bg", sq: "al",
  hans: "cn", hant: "tw",
};

/**
 * The country an email address names, or `other`.
 *
 * THE ADDRESS ITSELF NEVER TRAVELS. This runs where the address already is — the server, which
 * holds it on `identities` — and only its answer, a two-letter code the user is about to be shown
 * as a chip, goes anywhere. The app is never told the address (`/v1/auth/identities` returns the
 * provider and a date), and this must not become the reason it is.
 *
 * IT USUALLY SAYS NOTHING, and that is expected rather than a gap to close. Gmail, Outlook and
 * Apple's private relay are most addresses and carry no country; the domains that do are the
 * country-coded ones, which is why this is a TLD read and not a directory of providers. Add a
 * provider only when a real address has been seen to miss.
 */
/**
 * ccTLDs whose registrations are broadly generic rather than territorial. `.io` is a technology
 * suffix, `.me` a personal one, `.tv` media, `.co` company, and so on: reading them as Anguilla,
 * Montenegro or Tuvalu would make most guesses wrong, and the web confirms a wrong guess with one
 * tap. A real geographic address in one of these territories loses the hint, which is the safer
 * direction — it asks rather than preselecting a wrong country.
 */
const GENERIC_USE_CCTLDS = new Set([
  "ac", "ai", "am", "bz", "cc", "cf", "co", "cx", "fm", "ga", "gg", "gq", "io", "is", "la", "ly", "me", "ml", "nu", "pw", "sh", "so", "st", "tk", "to", "tv", "vc", "ws",
]);

function suggestFromEmail(email: string | null | undefined): CountryCode {
  const domain = (email ?? "").trim().toLowerCase().split("@")[1] ?? "";
  const tld = domain.split(".").pop() ?? "";
  if (GENERIC_USE_CCTLDS.has(tld)) return "other";
  // `.uk` is the country's own top level; `gb` is the code the profile stores.
  return countryFromRegion(tld === "uk" ? "gb" : tld);
}

/**
 * The option list with the suggestion at the front.
 *
 * The whole of how a suggestion is expressed, on both surfaces: the app's chips and the browser's
 * radio list both render this array in order, so the first entry is the one under the thumb. No
 * pre-selection, no second piece of state, and nothing on screen that says where the guess came
 * from — a chip labelled "from your email" would tell the user something about their address that
 * they did not ask us to work out.
 *
 * `other` is never promoted. It is a suggestion to give up, and it is the value #359 is about.
 */
export function suggestionFirst<T extends string>(
  values: readonly T[],
  suggested: string | null | undefined,
): T[] {
  if (!suggested || suggested === "other" || !values.includes(suggested as T)) return [...values];
  return [suggested as T, ...values.filter((v) => v !== suggested)];
}

/**
 * The per-option labels for one group, from the content. A stale cache falls back to the raw value.
 *
 * Here rather than in the chat screen because settings edits the same fields with the same
 * vocabulary, and two copies of this lookup is two places for a group to lose its labels.
 */
export function screenOptions(
  content: OnboardingContent,
  id: OnboardingScreenId,
): Record<string, OnboardingOptionContent> {
  return content.screens.find((x) => x.id === id)?.options ?? {};
}

/** The admin's one medical list, alphabetized in the reader's language; none stays last. */
export function medicalOptionValues(content: OnboardingContent, lang: Lang): string[] {
  const opts = screenOptions(content, "medical");
  const compare = new Intl.Collator(LANG_TAG[lang]).compare;
  return Object.keys(opts).filter((id): boolean => isMedicalOption(id))
    .sort((a, b) => compare(opts[a]!.label, opts[b]!.label) || a.localeCompare(b))
    .concat("none");
}

export const SCREEN_OPTIONS: Partial<Record<OnboardingScreenId, readonly string[]>> = {
  goal: ["lose", "maintain", "gain"],
  sex: SEXES,
  activity: ACTIVITY_LEVELS,
  pace: PACES,
  counted: COUNTED_BEFORE,
  // The full stored vocabulary — `screenOptionValues` narrows it by goal for the renderer.
  barrier: BARRIERS,
  situation: SITUATIONS,
  streak: STREAK_GOALS.map(String),
  diet: DIETS,
  // "none" is a drawn row ("None of these"), not a tag — answering with it stores [].
  medical: [...MEDICAL_TAGS, "none"],
  country: COUNTRY_CODES,
};

/**
 * The option values for a screen, in the order this reader should see them.
 *
 * `SCREEN_OPTIONS` is a constant because a pace and an activity level are ORDINAL — their order is
 * the meaning, and it is the same in every language. A country list is not: it is names that
 * want sorting by the alphabet of whoever is reading. Both clients call this rather than
 * indexing the constant, so neither has to know which screens are which.
 */
export const screenOptionValues = (id: OnboardingScreenId, lang: Lang, goal: Goal | null = null): readonly string[] =>
  id === "country" ? countryOptions(lang) : id === "barrier" ? barrierValues(goal) : SCREEN_OPTIONS[id] ?? [];

/**
 * The barrier options this goal is offered: the six everyone sees, plus the one that names this
 * branch's own failure — a maintainer's "My weight kept creeping back", a gainer's "Hard to eat
 * enough". Neither exists for a loser, whose branch ends at `nobody`. `null` is answered as the
 * base list: the question runs after the goal is picked, so a missing goal means a stale walk.
 */
export function barrierValues(goal: Goal | null | undefined): readonly Barrier[] {
  const extra = goal === "maintain" ? "creeping" : goal === "gain" ? "not_enough" : null;
  return extra === null ? BARRIERS.slice(0, 6) : [...BARRIERS.slice(0, 6), extra];
}

/**
 * The fallback label for an option the content does not name — CLDR's, or the bare value.
 *
 * The bare value is a last resort that should never render: it means an admin deleted a label for
 * an option whose name is not data, and it is better than a blank chip.
 */
export const optionLabel = (id: OnboardingScreenId, value: string, lang: Lang): string =>
  optionLabelIsData(id, value) ? countryLabel(value as CountryCode, lang) : value;

/**
 * An activity level in words — the option's line ("No workouts"), not its count ("0"): what a
 * summary says back, where a bare "0" next to "Activity" reads as a score (ieat-app#2050).
 */
export const activityWords = (content: OnboardingContent, level: string, lang: Lang): string => {
  const o = screenOptions(content, "activity")[level];
  return o?.hint ?? o?.label ?? optionLabel("activity", level, lang);
};

/**
 * The plan reveal's timing, as DATA — the design's strip (ob-building), verbatim: the count runs
 * 0 → 100 % in 3.5 s while the six rows tick in at these marks (calories, protein, carbs, fat,
 * diet, the declared limit), the button appears only at 100 %, and the plan opens a second later
 * if nobody taps. Exported so neither client hand-types a number that is the animation.
 */
export const PLAN_REVEAL = {
  durationMs: 3500,
  rowTicksMs: [500, 1000, 1600, 2100, 2700, 3300],
  /** A row's own fade once its tick lands. */
  rowFadeMs: 400,
  autoOpenDelayMs: 1000,
} as const;

/**
 * The estimate chart's entrance marks (15-plan), as data like PLAN_REVEAL: the area rises behind
 * the line that is already drawing, the end dot pops, the target chip follows — each a delay the
 * page hands to the shared verbs via `--d`, never a number a renderer retypes.
 */
export const PLAN_CHART_TICKS_MS = { area: 600, endDot: 1100, targetChip: 1200 } as const;

// ── The defaults ─────────────────────────────────────────────────────────────────────────────

/**
 * The copy the app ships with, and the row the server seeds its table from.
 *
 * COMPILED INTO THE APP ON PURPOSE. The first bubble of onboarding must render before any network
 * call returns — a fresh install on a hotel wifi should not stare at a spinner — so the binary
 * carries a complete, correct flow and the server's copy replaces it when it arrives. That also
 * means a backend outage degrades onboarding to "the words are a version old", not to "the app
 * does not work".
 *
 * `product/design/onboarding/copy.md` quotes every sentence below that the phone shows; change both
 * in the same change.
 */
export const DEFAULT_ONBOARDING_CONTENT_RAW: OnboardingContent = {
  // Bumped whenever a word below changes, which is what makes the funnel readable: events carry the
  // contentVersion they were recorded against, so "did the new copy help" is a question the data
  // can answer instead of a matter of opinion. v4 cut "No card … nothing to cancel later" from the
  // welcome — the hard paywall sells a subscription behind a seven-day trial, and a trial takes a
  // card, so the line became false the day that shipped. v5 IS THE CHAT FLOW: the copy is Calodex's
  // side of a conversation now, so the screens carry `asks` and nothing that described a screen.
  //
  // FIVE, NOT FOUR, AND THE MERGE IS WHY. Both this branch and the paywall's copy fix landed on
  // "4", and the version is the join key between a funnel row and the words that produced it —
  // two different flows sharing one number is exactly the meaningless average the counter exists
  // to prevent. v6 asks for an age rather than a year of birth — and predates the first shipped
  // binary, so the REVERSE dead end (age-worded copy on a binary whose parser wanted a year) has
  // no installed base; reword this question again after launch only behind a client-version gate,
  // because `usableContent` checks structure, not meaning, in that direction. v7 is three
  // questions shorter — why now, the hardest moment and eating out are gone, so a v6 funnel has
  // rows a v7 one cannot, and reading the two under one number would compare a fourteen-place
  // flow with an eleven-place one. The words did not change; the FLOW they are counted against
  // did, and that is the same join the number exists for. v8 rewrites the welcome's second and
  // third lines: the verdict is named before the questions, and the billing sentence is the
  // landing's. v9 (issue #95) replaces the welcome's opening claim: "No email, no name." became
  // "No account needed to start.", because sign-in now asks Apple and Google for the address and
  // the old sentence was a privacy promise the product had stopped keeping. It is the most
  // consequential copy change this file has had, so a funnel row tagged v8 and one tagged v9 were
  // answering under different promises — which is exactly what this number exists to keep apart.
  // The claim cannot come back: `retired-no-email` in `claims.ts` refuses it on the admin write,
  // and `usableWelcome` refuses a stored revision that still carries it on the read. v10 (#609)
  // adds one clause to the weight question: the iPhone app keeps that number current from Apple
  // Health, and a newer one moves the target on every surface, the browser included. v11 grows
  // the country question from four options to fifteen: it offered Germany, the UK, the US and
  // "Somewhere else" while the product shipped in eight languages, so a Vietnamese, Indonesian,
  // Italian, Spanish or Russian reader had exactly one true answer and it was the sentinel. The
  // labels left this file with it — a country's name is CLDR's, not an admin's. Bumped because a
  // funnel row for a four-chip screen and one for a fifteen-chip screen are not the same screen.
  // v12 is the v5 redesign's copy (issue #42): the age question asks "How old are you?" plainly,
  // and the activity options answer in plain frequencies — "A little each week" — rather than
  // effort labels. v13 (#50) drops 'No account needed to start.': the web asks for a sign-in
  // before the first question, and one content tree cannot say it on the phone only.
  // v14 is targets v2 (#81): the activity question's five levels became three — few/some/many —
  // and the sex question gained "other". A stored v13 revision carries neither, so the validator
  // retires it and every language falls back to this.
  //
  // v15 IS ONBOARDING V2 (#82): the conversation becomes Cal AI-shaped plain screens, one question
  // each — twelve screens where seven used to be, the struggles eight became five stored picks,
  // the restrictions screen split into `diet` (seven single-choice) and `medical` (multi-select,
  // "None of these" a drawn row). The legacy sign-up beat stays between the plan and the country.
  // A stored v14 revision names screens and asks this shape cannot satisfy, so it falls back whole.
  // v16 (#1078): the activity question's three bands became four — 0 / 1–2 / 3–4 / 5+ — and `few`
  // moved from "0–2" to "1–2". A stored v15 labels the new `few` "0–2" and has no `none` at all,
  // so `usableContent` retires it and every language falls back to this. v17 (ieat-app#2050)
  // rewrites the welcome as a title and a subtitle — "A plan built around you" — over the photo.
  // v18 (eait#719, the Oct 2026 polish): the `struggles` screen is replaced by `counted`,
  // `barrier` and `situation`; a stored v17 revision has no asks for them, so `usableContent`
  // retires it and every language falls back to this. Same bump for the welcome line, "Height",
  // "Your weight" and "Where do you eat?" — different words under the same number is the average
  // the counter exists to prevent. v19 (eait#726): the age headline is "Your age?" — same
  // question, new words, same reason to bump. v20 (ieat-app#2756): the welcome drops its
  // headline — `lines` may be empty, and the button is "Get started". v24 (ieat-app#2757): `ui`
  // and `beats` join — the words around the questions move out of `onboarding-chat-copy`. 21–23
  // are skipped: stored saves and experiment arms took them on the shared counter, and a compiled
  // revision may never reuse a number that was already issued. v29 (ieat-app#3176): the plan
  // line and the baseline title drop their "Here is …" lead-in in every language — new words,
  // new number.
  // v30 (#4020): diet is a set and the medical list gains three localized rows plus own text.
  // v31 (#4218): the country ask reads "Which country do you live in?" with a one-line why, in every language.
  // v32 (calodex_app#4764): the goal ask is "What's your goal?" — same question, new words, same funnel rule.
  version: 32,
  welcome: {
    lines: [],
    cta: "Get started",
    signin: "I already have an account",
  },
  screens: [
    {
      id: "goal",
      asks: {
        goal: { lines: ["What's your goal?"] },
      },
      options: {
        lose: { label: "Lose weight" },
        maintain: { label: "Keep my weight" },
        gain: { label: "Gain weight" },
      },
    },
    {
      id: "sex",
      asks: {
        sex: { lines: ["What's your sex?"] },
      },
      options: {
        male: { label: "Male" },
        female: { label: "Female" },
        other: { label: "Other" },
      },
    },
    {
      id: "age",
      asks: {
        // Asked as an AGE and stored as a year — `checkNumber` in `onboarding-chat.ts` converts.
        birth_year: {
          lines: ["Your age?"],
          placeholder: "Your age",
        },
      },
    },
    {
      id: "height",
      asks: {
        height_cm: {
          lines: ["Height"],
          placeholder: "Height in cm",
        },
      },
    },
    {
      id: "weight",
      asks: {
        weight_kg: {
          lines: ["Your weight"],
          placeholder: "Weight in kg",
        },
      },
    },
    {
      id: "activity",
      asks: {
        activity: {
          lines: ["How active are your days?"],
        },
      },
      options: {
        // Targets v2/#1078: four levels id'd by their icons — the range is the label, the line
        // beneath is the hint.
        none: { label: "0", hint: "No workouts" },
        few: { label: "1–2", hint: "Workouts now and then" },
        some: { label: "3–4", hint: "A few workouts a week" },
        many: { label: "5+", hint: "Dedicated athlete" },
      },
    },
    {
      id: "target",
      asks: {
        target_weight_kg: {
          lines: ["What weight are you aiming for?"],
          placeholder: "Goal weight in kg",
        },
      },
    },
    {
      id: "pace",
      asks: {
        pace: { lines: ["How fast?"] },
      },
      options: {
        easy: { label: "Gentle" },
        steady: { label: "Steady" },
        push: { label: "Brisk" },
      },
    },
    {
      id: "counted",
      asks: {
        counted_before: { lines: ["Counted calories before?"] },
      },
      options: {
        never: { label: "Never" },
        stopped: { label: "Tried, stopped" },
        onoff: { label: "On and off" },
        now: { label: "I count now" },
      },
    },
    {
      id: "barrier",
      asks: {
        barriers: {
          lines: ["What stopped you?", "Pick all that fit"],
          variants: {
            onoff: ["What got in the way?", "Pick all that fit"],
            now: ["What would you want easier?", "Pick all that fit"],
          },
        },
      },
      options: {
        too_long: { label: "It took too long" },
        forgot: { label: "I forgot" },
        invisible: { label: "I couldn't see it working" },
        no_idea: { label: "I didn't know what to eat" },
        stressful: { label: "It felt stressful" },
        nobody: { label: "Nobody to ask" },
        creeping: { label: "My weight kept creeping back" },
        not_enough: { label: "Hard to eat enough" },
      },
    },
    {
      id: "situation",
      asks: {
        situations: {
          lines: ["When is logging hardest?"],
          variants: {
            never: ["When do you expect logging to be hardest?"],
          },
        },
      },
      options: {
        workdays: { label: "Busy workdays" },
        eating_out: { label: "Eating out" },
        cooking: { label: "Cooking for others" },
        snacks: { label: "Snacks and drinks" },
        evenings: { label: "Evenings and weekends" },
      },
    },
    {
      id: "diet",
      asks: {
        diet: { lines: ["Do you follow a diet?", "Pick all that apply."] },
      },
      options: {
        balanced: { label: "Balanced" },
        wholefood: { label: "Whole-food" },
        mediterranean: { label: "Mediterranean" },
        flexitarian: { label: "Flexitarian" },
        pescatarian: { label: "Pescatarian" },
        vegetarian: { label: "Vegetarian" },
        vegan: { label: "Vegan" },
      },
    },
    {
      id: "medical",
      asks: {
        medical: { lines: ["Any medical limits?"], placeholder: "Your own condition" },
      },
      options: {
        kidneys: { label: "Kidney condition" },
        ldl: { label: "High cholesterol" },
        lowsugar: { label: "Diabetes risk" },
        med_bp: { label: "High blood pressure" },
        med_iron: { label: "Iron deficiency" },
        med_joints: { label: "Joint or knee pain" },
        none: { label: "None of these" },
      },
    },
    {
      id: "country",
      asks: {
        country: { lines: ["Which country do you live in?", "It helps us recognise the foods and brands where you shop."], placeholder: "Search" },
      },
      // ON, AND ASKED OF ALMOST NOBODY. `enabled` is the admin's switch — "this question may be
      // asked at all" — and it is no longer what decides who meets it. `resolveCountry` does, on
      // both surfaces: a device or a browser that reports an ISO region answers the question and
      // it is never put, and only the users whose region is absent or outside the standard are
      // asked. That is roughly the cost of the old off-switch for almost everyone, and an answer
      // for the people the guess was failing.
      //
      // IT WAS OFF, AND THAT SHIPPED `country = other` TO PROD. An account in Germany was analysed
      // against a country called "other" because the phone reported a region outside the three and
      // nothing asked (#359, #365). Settings could always correct it; nobody knew to.
      //
      // Still the one group that may be switched off at all, because it is the one whose field
      // never reaches `explainTargets`. An admin who switches it off gets the old behaviour back.
      enabled: true,
      options: {
        other: { label: "Somewhere else" },
      },
    },
    {
      id: "streak",
      asks: {
        streak_goal_days: { lines: ["Pick a streak to aim for"] },
      },
      options: {
        "7": { label: "7 days" },
        "14": { label: "14 days" },
        "30": { label: "30 days" },
        "50": { label: "50 days" },
      },
    },
  ],
  building: {
    lines: ["Building your personal plan"],
    title: "Your daily plan",
    rows: { calories: "Calories", protein: "Protein", carbs: "Carbs", fat: "Fat", diet: "Diet" },
    limitCap: { ldl: "sat fat ≤ {n}g", kidneys: "sodium ≤ {n}mg" },
    cta: "Show me the plan",
    floorTitle: "We stopped at {floor}kcal",
    floorBody: "The arithmetic wanted to go lower. We don't set targets below this without medical supervision, so this is where yours sits. It'll also say so on your diary.",
  },
  summary: {
    lines: ["Your plan"],
    kcalLabel: "kcal a day",
    floorMarker: "capped for safety · never below {floor}",
    macros: {
      protein: "Protein",
      carbs: "Carbs",
      fat: "Fat",
      satfat: "Saturated fat · you asked",
    },
    capNote: "That pace is above the daily-change limit, so yours is capped: {share}% of what your body burns in a day.",
    // R0 of the retention plan: onboarding ends with ONE unambiguous instruction, and the thing
    // being asked for is the first photo. "Start logging" points at a diary, which is an empty list
    // and a second decision.
    cta: "Photograph your first meal",
  },
  ui: {
    continueLabel: "Continue",
    saveKept: "Couldn't save that. Your answer is still here. Continue sends it again.",
    idlePlaceholder: "Message Calodex…",
    optionContinues: "Selects and continues",
    stepper: { continue: "Continue", less: "Less", more: "More" },
    units: { years: "years", yearsCount: { one: "{n} year", other: "{n} years" } },
  },
  beats: {
    ageWhy: "Your metabolism changes with age, so we factor that in",
    echo: { rest: "At rest: {rest}kcal a day", days: "" },
    baseline: { title: "Where you're starting", bmi: "BMI", what: "Body mass index" },
    prelim: {
      title: "Your plan", burn: "You burn", gap: "{delta} your pace",
      eat: "You eat", perDay: "kcal a day", keepTitle: "You burn about {burn}kcal",
    },
  },
  target: {
    markers: {
      lowest: "{weight} · lowest we set",
      now: "{weight} · now",
      nowLowest: "{weight} · now · lowest we set",
      deltaDown: "− {weight}",
      deltaUp: "+ {weight}",
    },
    suggestion: {
      down: "I suggest {weight}, about {pct}% down, a good first goal",
      up: "I suggest {weight}, about {pct}% up, a good first goal",
    },
  },
  pace: {
    rate: "{rate} a week",
    rateSuffix: "a week",
    result: "{target} around {month}",
    heading: { lose: "How fast you want to lose weight", gain: "How fast you want to gain weight" },
    echo: "From {from} to {to}.",
  },
  plan: {
    weightTitle: "Your weight",
    everyDay: "Every day",
    infoTitle: "Your info",
    basedOn: "Based on your answers",
    changeAnytime: "You can change this anytime",
    goal: {
      lose: "Goal: lose {kg} by {month}",
      gain: "Goal: gain {kg} by {month}",
      maintain: "Goal: stay around {kg}",
      maintainRange: "Range: {range}",
    },
    info: {
      startWeight: "Starting weight", goalWeight: "Goal weight", activity: "Activity",
      target: "Target", targetLose: "lose {kg} by {month}", targetGain: "gain {kg} by {month}",
    },
    satFat: { label: "Saturated fat", asked: "Saturated fat · you asked", perDay: "≤ {g} a day" },
    first: {
      title: "Your first step",
      step: "Photograph your next meal. {app_name} checks it against {kcal}kcal.",
    },
    loader: { goal: "Your goal", lose: "−{kg} by {month}", gain: "+{kg} by {month}" },
    chart: { estimateAria: "Estimated weight: {from} now, {to} around {month}" },
  },
  signup: { heading: "Save your plan", line: "Your plan and meals follow you to a new phone." },
  health: { title: "Sync with Apple Health", body: "Weight and activity come in. Your meals go to Health." },
  liveActivity: { titles: ["Questions", "Your plan", "Almost done"], go: "Continue" },
  firstMeal: {
    ask: "One meal on me. Photo, or just tell me?",
    react: "No problem. Try me first",
    photo: "Take a photo",
    tell: "Tell me what you ate",
    keepGoing: "Keep going",
    correct: "Correct meal",
    afterAsk: "That was one. Want this for every meal?",
  },
  refusals: {
    invalid: {
      age: "That doesn't look like an age — try something like 34.",
      height_cm: "In centimetres — something like 175.",
      weight_kg: "In kilograms — roughly is fine.",
      target_weight_kg: "A number in kg — like 70.",
    },
    ambiguousAge: {
      line: "Want to be sure I read that right — if you meant the year {year}, send all four digits.",
      confirm: "I'm {age}",
    },
    direction: {
      gain: "You're at {weight}kg and asked to gain to {target} — that's not a gain from here. If the goal changed, we can switch it; otherwise give me a number above {weight}.",
      lose: "You're at {weight}kg and asked to lose to {target} — that's not a loss from here. If the goal changed, we can switch it; otherwise give me a number below {weight}.",
      switchToLose: "Switch to losing",
      switchToGain: "Switch to gaining",
      above: "A number above {weight}…",
      below: "A number below {weight}…",
    },
    switched: {
      gain: "Switched — gaining it is. Where would you like to be, in kg?",
    },
  },
};

// ── Validation: the boundary an admin cannot cross ───────────────────────────────────────────

const MAX_LINE = 240;
const MAX_LABEL = 60;
const MAX_HINT = 90;
const MAX_BODY = 400;
/** One question is at most four bubbles. Past that Calodex is lecturing, not asking. */
const MAX_ASK_LINES = 4;
/** The front door is read in about three seconds or it is not read. */
const MAX_WELCOME_LINES = 4;

export type ContentValidation =
  | { ok: true; content: OnboardingContent }
  | { ok: false; errors: string[] };

const isStr = (v: unknown): v is string => typeof v === "string";

/**
 * Validate admin-supplied content against the shape the app can render.
 *
 * Run on the WRITE, never on the read: a phone that has already fetched broken copy is a phone
 * with a broken onboarding, and no amount of client-side tolerance recovers the question the user
 * was on. Refusing the save is the only place this can be fixed while someone is watching.
 *
 * Every rule here exists because breaking it produces something specific and bad:
 *   - a missing required screen           → a profile field nobody was asked for, and a target
 *                                           computed from a default
 *   - a missing ask                       → a question Calodex has no sentence for: the conversation
 *                                           stops on a field the arithmetic needs
 *   - a missing option label              → a tappable chip rendering as blank space
 *   - an option key outside the vocabulary → a value the server's own patch validator will 422
 *   - an over-long line                   → a bubble clipped on a 5.4-inch phone, invisible on the
 *                                           reviewer's device and on ours
 */
/**
 * The claim rules that are DECIDABLE on onboarding copy.
 *
 * Not the marketing set: this surface's own honest answers are "Lose weight" and "Diabetes", and
 * `weight-promise` and `disease-term` cannot tell those from a claim. The root AGENTS.md names
 * that exact problem as the reason the web gate covers `PAGE_COPY` and not the rendered page.
 * What IS decidable here is a promise the product has retired, and the billing family: free,
 * trial, price. Those are a fixed vocabulary — "free to try", "N days free", ONE meal on the
 * house, and no card/trial/cancel promised away — so an admin or an experiment variant typing
 * "Free forever" or "Three meals on me" is refused the same way "No email, no name." is. The
 * five opt-in rules live in `claims.ts`, kept out of the default set because the notification
 * and web copies write "free trial" and "free week" HONESTLY (ieat-app#2766).
 *
 * Exported because the test that sweeps the compiled tables reads the same list — two lists that
 * must agree are two lists that eventually will not.
 */
export const ONBOARDING_CLAIM_RULES = [
  "retired-no-email", "unqualified-free", "billing-promise", "competitor", "free-meals", "price",
] as const;

/**
 * Every sentence in a revision that a user will read, keyed well enough to find it again.
 *
 * Walks the whole structure rather than naming fields, because a rule that reads one screen is a
 * rule that moves the sentence to the next one — the same reason `onboarding.test.ts` scans the
 * serialized default instead of the welcome alone. Non-strings are skipped; ids and version are
 * not copy.
 */
function claimFields(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (node: unknown, at: string) => {
    if (typeof node === "string") { out[at] = node; return; }
    if (Array.isArray(node)) { node.forEach((v, i) => walk(v, `${at}[${i}]`)); return; }
    if (typeof node === "object" && node !== null) {
      for (const [k, v] of Object.entries(node)) {
        if (k === "id") continue;
        walk(v, at === "" ? k : `${at}.${k}`);
      }
    }
  };
  walk(raw, "");
  return out;
}

export function validateOnboardingContent(input: unknown): ContentValidation {
  const errors: string[] = [];
  const push = (m: string) => { errors.push(m); };

  if (typeof input !== "object" || input === null) {
    return { ok: false, errors: ["content must be an object"] };
  }
  const raw = input as Record<string, unknown>;

  const version = raw.version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    push("version must be a positive integer");
  }

  /** A required, non-empty, length-capped string. Returns nothing; it reports. */
  const str = (v: unknown, at: string, max: number) => {
    if (!isStr(v) || v.trim() === "") push(`${at} is required`);
    else if (v.length > max) push(`${at} is over ${max} characters`);
  };

  /** A line that may hide: a string under the cap, empty allowed — an empty line renders nothing (ieat-app#2756). */
  const optLine = (v: unknown, at: string) => {
    if (!isStr(v) || v.length > MAX_LINE) push(`${at} must be a string under ${MAX_LINE} characters`);
  };

  /** A list of Calodex bubbles: one to `max`, each a real sentence. */
  const bubbles = (v: unknown, at: string, max: number) => {
    if (!Array.isArray(v) || v.length < 1 || v.length > max) {
      push(`${at} must be 1 to ${max} lines`);
      return;
    }
    for (const [i, line] of v.entries()) str(line, `${at}[${i}]`, MAX_LINE);
  };

  /** A question's bubbles: the FIRST line is the question and stays required; the rest are subtitles that may hide. */
  const askBubbles = (v: unknown, at: string, max: number) => {
    if (!Array.isArray(v) || v.length < 1 || v.length > max) {
      push(`${at} must be 1 to ${max} lines`);
      return;
    }
    str(v[0], `${at}[0]`, MAX_LINE);
    for (const [i, line] of v.slice(1).entries()) optLine(line, `${at}[${i + 1}]`);
  };

  /**
   * A template whose `{…}`s are all keys code fills — an invented one renders a literal brace, a
   * dropped one a figure missing. `requiredPh` must be present whenever the template is non-empty
   * (a hideable line may be EMPTY and legitimately carry none).
   */
  const tmpl = (v: unknown, at: string, opts: { required?: boolean; allowed?: readonly string[]; requiredPh?: readonly string[]; max?: number }) => {
    const { required = false, allowed = [], requiredPh = [], max = MAX_LABEL } = opts;
    if (!isStr(v)) { push(`${at} must be a string`); return; }
    if (required && v.trim() === "") { push(`${at} is required`); return; }
    if (v.length > max) { push(`${at} is over ${max} characters`); return; }
    const found = [...v.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);
    for (const ph of found) {
      if (!allowed.includes(ph) && !(BRAND_TOKENS as readonly string[]).includes(ph)) push(`${at} has {${ph}}, which nothing fills`);
    }
    for (const ph of requiredPh) {
      if (v !== "" && !found.includes(ph)) push(`${at} drops {${ph}} — the figure it stands for disappears`);
    }
  };

  /** A block of lines where every one may hide — 0 to `max`, empty entries allowed. */
  const freeLines = (v: unknown, at: string, max: number, per = optLine) => {
    if (!Array.isArray(v) || v.length > max) {
      push(`${at} must be 0 to ${max} lines`);
      return;
    }
    for (const [i, line] of v.entries()) per(line, `${at}[${i}]`);
  };

  if (!Array.isArray(raw.screens)) {
    return { ok: false, errors: [...errors, "screens must be an array"] };
  }

  const seen = new Set<string>();
  const screens: OnboardingScreenContent[] = [];

  for (const [i, entry] of raw.screens.entries()) {
    const at = `screens[${i}]`;
    if (typeof entry !== "object" || entry === null) { push(`${at} must be an object`); continue; }
    const s = entry as Record<string, unknown>;

    const id = s.id;
    if (!isStr(id) || !(ONBOARDING_SCREENS as readonly string[]).includes(id)) {
      push(`${at}.id "${String(id)}" is not a known screen`);
      continue;
    }
    if (seen.has(id)) { push(`${at}.id "${id}" appears twice`); continue; }
    seen.add(id);
    const screenId = id as OnboardingScreenId;

    // The asks. One per field this group collects, and nothing else: an ask for a field that is
    // asked somewhere else is copy that will never be spoken, which is worse than an error because
    // the admin watches it save and believes they changed something.
    const asks = s.asks as Record<string, unknown> | undefined;
    if (typeof asks !== "object" || asks === null) {
      push(`${at}.asks is required`);
    } else {
      for (const key of Object.keys(asks)) {
        if (!(SCREEN_FIELDS[screenId] as readonly string[]).includes(key)) {
          push(`${at}.asks has "${key}", which "${screenId}" does not collect`);
        }
      }
      for (const field of SCREEN_FIELDS[screenId]) {
        const a = asks[field] as Record<string, unknown> | undefined;
        if (typeof a !== "object" || a === null) { push(`${at}.asks is missing "${field}"`); continue; }
        askBubbles(a.lines, `${at}.asks.${field}.lines`, MAX_ASK_LINES);
        if (a.variants !== undefined) {
          if (typeof a.variants !== "object" || a.variants === null) {
            push(`${at}.asks.${field}.variants must be an object`);
          } else {
            for (const [key, lines] of Object.entries(a.variants as Record<string, unknown>)) {
              if (!(COUNTED_BEFORE as readonly string[]).includes(key)) {
                push(`${at}.asks.${field}.variants has "${key}", which no answer selects`);
              } else {
                askBubbles(lines, `${at}.asks.${field}.variants.${key}`, MAX_ASK_LINES);
              }
            }
          }
        }
        if (a.placeholder !== undefined
          && (!isStr(a.placeholder) || a.placeholder.length > MAX_LABEL)) {
          push(`${at}.asks.${field}.placeholder must be a string under ${MAX_LABEL} characters`);
        }
      }
    }

    const vocabulary = SCREEN_OPTIONS[screenId];
    if (vocabulary) {
      const opts = s.options as Record<string, unknown> | undefined;
      if (typeof opts !== "object" || opts === null) {
        push(`${at}.options is required for "${screenId}"`);
      } else {
        for (const key of Object.keys(opts)) {
          if (!vocabulary.includes(key) && !(screenId === "medical" && isCustomMedicalTag(key))) push(`${at}.options has unknown option "${key}"`);
        }
        for (const key of vocabulary) {
          const o = opts[key] as Record<string, unknown> | undefined;
          if (typeof o !== "object" || o === null) {
            // A country's name is CLDR's, so its absence is the normal case and not an omission.
            if (!optionLabelIsData(screenId, key)) push(`${at}.options is missing "${key}"`);
            continue;
          }
          if (!isStr(o.label) || o.label.trim() === "") push(`${at}.options.${key}.label is required`);
          else if (o.label.length > MAX_LABEL) push(`${at}.options.${key}.label is over ${MAX_LABEL} characters`);
          if (o.hint !== undefined && (!isStr(o.hint) || o.hint.length > MAX_HINT)) {
            push(`${at}.options.${key}.hint must be a string under ${MAX_HINT} characters`);
          }
        }
        if (screenId === "medical") {
          if (Object.keys(opts).length > 32) push(`${at}.options has too many medical options`);
          for (const [key, value] of Object.entries(opts)) {
            if (!isCustomMedicalTag(key)) continue;
            const option = value as Record<string, unknown> | null;
            if (!option || !isStr(option.label) || option.label.trim() === "" || option.label.length > MAX_LABEL) {
              push(`${at}.options.${key}.label is required under ${MAX_LABEL} characters`);
            }
          }
        }
      }
    } else if (s.options !== undefined) {
      push(`${at}.options is not used by "${screenId}"`);
    }

    if (s.enabled !== undefined && typeof s.enabled !== "boolean") {
      push(`${at}.enabled must be a boolean`);
    }
    // A required screen cannot be switched off, whatever the payload says. Rejected rather than
    // coerced: silently ignoring an admin's edit teaches them the toggle works when it does not.
    if (s.enabled === false && !screenIsOptional(screenId)) {
      push(`"${screenId}" cannot be disabled — its answer is used to compute the calorie target`);
    }

    screens.push(entry as OnboardingScreenContent);
  }

  for (const id of ONBOARDING_SCREENS) {
    if (!seen.has(id)) push(`screens is missing "${id}"`);
  }

  // ADMIN-TYPED RUSSIAN GETS THE GENDER CHECK TOO, and this is the only place it can run.
  //
  // `genderedRussian` is a build-time guard over the COMPILED-IN tables — and a stored revision
  // REPLACES those for every user, so without this the whole check was a rule about strings an
  // admin could overwrite through the editor without anything looking. It needs no `lang`: a
  // string in any other language has no Cyrillic in it and cannot match.
  for (const g of genderedRussian(raw)) {
    push(`${g.at} tells a Russian reader their gender ("${g.text}") — Russian past tense`
      + " and short adjectives agree, so this greets half your readers as the wrong person");
  }
  // Order is NOT content any more: the chat asks in the order `ONBOARDING_STEPS` fixes, because
  // the replies read answers the earlier questions produced. What is checked here is that every
  // group is present exactly once.

  // ── The interstitials ──────────────────────────────────────────────────────────────────────
  //
  // Same discipline as a group, for the same reason: an empty line renders as an empty bubble on
  // the one beat that has no question to fall back on.

  const wel = raw.welcome as Record<string, unknown> | undefined;
  if (typeof wel !== "object" || wel === null) push("welcome is required");
  else {
    // The welcome's words take NO fills, so a `{…}` in any of them is a literal brace on the
    // first screen a stranger reads — every field runs `tmpl` with the empty allowed set.
    freeLines(wel.lines, "welcome.lines", MAX_WELCOME_LINES, (line, at) => tmpl(line, at, { max: MAX_LINE }));
    tmpl(wel.cta, "welcome.cta", { required: true, max: MAX_LABEL });
    tmpl(wel.signin, "welcome.signin", { required: true, max: MAX_LABEL });
    // The image is a key into the app's bundled registry, never a URL — an admin cannot point the
    // welcome at an upload (#2669). An app that does not know a newer key draws its default.
    if (wel.image !== undefined && !(WELCOME_IMAGE_KEYS as readonly string[]).includes(wel.image as string)) {
      push("welcome.image is not a bundled key");
    }
    const plateAt = (raw: unknown, at: string) => {
      const p = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
      if (typeof p.photo !== "string" || !/^[0-9a-f]{64}$/.test(p.photo)) push(`${at}.photo must be an uploaded image's sha256`);
      const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
      if (!num(p.kcal) || p.kcal <= 0) push(`${at}.kcal must be above zero`);
      for (const g of ["proteinG", "carbsG", "fatG"]) {
        const v = p[g];
        if (!num(v) || v < 0) push(`${at}.${g} must be zero or more`);
      }
    };
    if (wel.plate !== undefined) plateAt(wel.plate, "welcome.plate");
    if (wel.plates !== undefined) {
      if (typeof wel.plates !== "object" || wel.plates === null || Array.isArray(wel.plates)) push("welcome.plates must be a map of countries");
      else {
        for (const [country, row] of Object.entries(wel.plates)) {
          if (country === "other" || !(COUNTRY_CODES as readonly string[]).includes(country)) push(`welcome.plates.${country} is not a country`);
          else plateAt(row, `welcome.plates.${country}`);
        }
      }
    }
  }

  const strTable = (v: unknown, at: string, keys: readonly string[], max: number) => {
    if (typeof v !== "object" || v === null) { push(`${at} is required`); return; }
    const o = v as Record<string, unknown>;
    for (const key of keys) str(o[key], `${at}.${key}`, max);
    for (const key of Object.keys(o)) {
      if (!keys.includes(key)) push(`${at}.${key} is not a used key`);
    }
  };

  const bld = raw.building as Record<string, unknown> | undefined;
  if (typeof bld !== "object" || bld === null) push("building is required");
  else {
    bubbles(bld.lines, "building.lines", MAX_ASK_LINES);
    str(bld.title, "building.title", MAX_LABEL);
    strTable(bld.rows, "building.rows", ["calories", "protein", "carbs", "fat", "diet"], MAX_LABEL);
    strTable(bld.limitCap, "building.limitCap", ["ldl", "kidneys"], MAX_LABEL);
    str(bld.cta, "building.cta", MAX_LABEL);
    str(bld.floorTitle, "building.floorTitle", MAX_LABEL);
    str(bld.floorBody, "building.floorBody", MAX_BODY);
  }

  const sum = raw.summary as Record<string, unknown> | undefined;
  if (typeof sum !== "object" || sum === null) push("summary is required");
  else {
    bubbles(sum.lines, "summary.lines", MAX_ASK_LINES);
    str(sum.kcalLabel, "summary.kcalLabel", MAX_LABEL);
    str(sum.floorMarker, "summary.floorMarker", MAX_LABEL);
    strTable(sum.macros, "summary.macros", ["protein", "carbs", "fat", "satfat"], MAX_LABEL);
    str(sum.capNote, "summary.capNote", MAX_BODY);
    str(sum.cta, "summary.cta", MAX_LABEL);
  }

  const ui = raw.ui as Record<string, unknown> | undefined;
  if (typeof ui !== "object" || ui === null) push("ui is required");
  else {
    tmpl(ui.continueLabel, "ui.continueLabel", { required: true });
    tmpl(ui.saveKept, "ui.saveKept", { required: true, max: MAX_BODY });
    tmpl(ui.idlePlaceholder, "ui.idlePlaceholder", { required: true });
    tmpl(ui.optionContinues, "ui.optionContinues", { required: true });
    const stepper = ui.stepper as Record<string, unknown> | undefined;
    if (typeof stepper !== "object" || stepper === null) push("ui.stepper is required");
    else {
      for (const k of Object.keys(stepper)) {
        if (!["less", "more", "continue"].includes(k)) push(`ui.stepper.${k} is not a used key`);
      }
      for (const k of ["less", "more", "continue"]) {
        tmpl(stepper[k], `ui.stepper.${k}`, { required: true });
      }
    }
    const un = ui.units as Record<string, unknown> | undefined;
    if (typeof un !== "object" || un === null) push("ui.units is required");
    else {
      for (const k of Object.keys(un)) {
        if (!["years", "yearsCount"].includes(k)) push(`ui.units.${k} is not a used key`);
      }
      tmpl(un.years, "ui.units.years", { required: true });
      const yc = un.yearsCount as Record<string, unknown> | undefined;
      if (typeof yc !== "object" || yc === null) push("ui.units.yearsCount is required");
      else {
        tmpl(yc.other, "ui.units.yearsCount.other", { required: true, allowed: ["n"], requiredPh: ["n"] });
        for (const k of ["zero", "one", "two", "few", "many"]) {
          if (yc[k] !== undefined) tmpl(yc[k], `ui.units.yearsCount.${k}`, { allowed: ["n"], requiredPh: ["n"] });
        }
        for (const k of Object.keys(yc)) {
          if (!["zero", "one", "two", "few", "many", "other"].includes(k)) push(`ui.units.yearsCount.${k} is not a plural category`);
        }
      }
    }
    for (const k of Object.keys(ui)) {
      if (!["continueLabel", "saveKept", "idlePlaceholder", "optionContinues", "stepper", "units"].includes(k)) {
        push(`ui.${k} is not a used key`);
      }
    }
  }

  // The beats: `ageWhy`/`echo` may hide (empty renders nothing, ieat-app#2756); the rest stay
  // required — a beat with no words is a dead screen. Every `{…}` must be one code fills, and a
  // non-empty template keeps the figure it exists to say.
  const beats = raw.beats as Record<string, unknown> | undefined;
  if (typeof beats !== "object" || beats === null) push("beats is required");
  else {
    tmpl(beats.ageWhy, "beats.ageWhy", { max: MAX_LINE });
    const echo = beats.echo as Record<string, unknown> | undefined;
    if (typeof echo !== "object" || echo === null) push("beats.echo is required");
    else {
      for (const k of Object.keys(echo)) {
        if (!["rest", "days"].includes(k)) push(`beats.echo.${k} is not a used key`);
      }
      tmpl(echo.rest, "beats.echo.rest", { allowed: ["rest"], requiredPh: ["rest"], max: MAX_LINE });
      // Retired (#3192) and read by nothing here, but a SHIPPED build's `usableBeats` requires a string
      // and discards the whole beats block without one: a save must keep it (an empty string hides the line).
      if (typeof echo.days !== "string") push("beats.echo.days must be a string (leave it empty: shipped builds still require the key)");
    }
    const base = beats.baseline as Record<string, unknown> | undefined;
    if (typeof base !== "object" || base === null) push("beats.baseline is required");
    else {
      for (const k of Object.keys(base)) {
        if (!["title", "bmi", "what"].includes(k)) push(`beats.baseline.${k} is not a used key`);
      }
      tmpl(base.title, "beats.baseline.title", { required: true });
      tmpl(base.bmi, "beats.baseline.bmi", { required: true });
      tmpl(base.what, "beats.baseline.what", { required: true, max: MAX_BODY });
    }
    const prelim = beats.prelim as Record<string, unknown> | undefined;
    if (typeof prelim !== "object" || prelim === null) push("beats.prelim is required");
    else {
      for (const k of Object.keys(prelim)) {
        if (!["title", "burn", "gap", "eat", "perDay", "keepTitle"].includes(k)) push(`beats.prelim.${k} is not a used key`);
      }
      tmpl(prelim.title, "beats.prelim.title", { required: true });
      tmpl(prelim.burn, "beats.prelim.burn", { required: true });
      tmpl(prelim.gap, "beats.prelim.gap", { required: true, allowed: ["delta"], requiredPh: ["delta"], max: MAX_LINE });
      tmpl(prelim.eat, "beats.prelim.eat", { required: true });
      tmpl(prelim.perDay, "beats.prelim.perDay", { required: true });
      tmpl(prelim.keepTitle, "beats.prelim.keepTitle", { required: true, allowed: ["burn"], requiredPh: ["burn"], max: MAX_LINE });
    }
    for (const k of Object.keys(beats)) {
      if (!["ageWhy", "echo", "baseline", "prelim"].includes(k)) push(`beats.${k} is not a used key`);
    }
  }

  // The target ruler's markers and the pace screen's numbers (ieat-app#2757). `pace.echo` may
  // hide; everything else is required. `{weight}`/`{rate}`/`{target}`/`{month}`/`{kcal}`/`{pct}`/
  // `{from}`/`{to}` are computed fills — invented placeholders refuse, dropped ones too.
  const target = raw.target as Record<string, unknown> | undefined;
  if (typeof target !== "object" || target === null) push("target is required");
  else {
    for (const k of Object.keys(target)) {
      if (!["markers", "suggestion"].includes(k)) push(`target.${k} is not a used key`);
    }
    const markers = target.markers as Record<string, unknown> | undefined;
    if (typeof markers !== "object" || markers === null) push("target.markers is required");
    else {
      for (const k of Object.keys(markers)) {
        if (!["lowest", "now", "nowLowest", "deltaDown", "deltaUp"].includes(k)) push(`target.markers.${k} is not a used key`);
      }
      for (const k of ["lowest", "now", "nowLowest", "deltaDown", "deltaUp"]) {
        tmpl(markers[k], `target.markers.${k}`, { required: true, allowed: ["weight"], requiredPh: ["weight"] });
      }
    }
    const suggestion = target.suggestion as Record<string, unknown> | undefined;
    if (typeof suggestion !== "object" || suggestion === null) push("target.suggestion is required");
    else {
      for (const k of Object.keys(suggestion)) {
        if (!["down", "up"].includes(k)) push(`target.suggestion.${k} is not a used key`);
      }
      for (const k of ["down", "up"]) {
        tmpl(suggestion[k], `target.suggestion.${k}`, { required: true, allowed: ["weight", "pct"], requiredPh: ["weight", "pct"], max: MAX_LINE });
      }
    }
  }

  const pace = raw.pace as Record<string, unknown> | undefined;
  if (typeof pace !== "object" || pace === null) push("pace is required");
  else {
    for (const k of Object.keys(pace)) {
      if (!["rate", "rateSuffix", "result", "heading", "echo"].includes(k)) push(`pace.${k} is not a used key`);
    }
    tmpl(pace.rate, "pace.rate", { required: true, allowed: ["rate"], requiredPh: ["rate"], max: MAX_LINE });
    tmpl(pace.rateSuffix, "pace.rateSuffix", { required: true });
    tmpl(pace.result, "pace.result", { required: true, allowed: ["target", "month"], requiredPh: ["target", "month"], max: MAX_LINE });
    const heading = pace.heading as Record<string, unknown> | undefined;
    if (heading !== undefined) {
      if (typeof heading !== "object" || heading === null) push("pace.heading must be an object");
      else {
        for (const k of Object.keys(heading)) if (k !== "lose" && k !== "gain") push(`pace.heading.${k} is not a used key`);
        for (const k of ["lose", "gain"]) tmpl(heading[k], `pace.heading.${k}`, { max: MAX_LINE });
      }
    }
    tmpl(pace.echo, "pace.echo", { allowed: ["from", "to"], requiredPh: ["from", "to"], max: MAX_LINE });
  }

  // The plan screen's own words (ieat-app#2757) — titles, the four goal shapes, the rows, the
  // loader's caption, the chart's aria. `changeAnytime` may hide; everything else is required.
  const plan = raw.plan as Record<string, unknown> | undefined;
  if (typeof plan !== "object" || plan === null) push("plan is required");
  else {
    for (const k of Object.keys(plan)) {
      if (!["weightTitle", "everyDay", "infoTitle", "basedOn", "changeAnytime", "goal", "info", "satFat", "first", "loader", "chart"].includes(k)) {
        push(`plan.${k} is not a used key`);
      }
    }
    tmpl(plan.weightTitle, "plan.weightTitle", { required: true });
    tmpl(plan.everyDay, "plan.everyDay", { required: true });
    tmpl(plan.infoTitle, "plan.infoTitle", { required: true });
    tmpl(plan.basedOn, "plan.basedOn", { required: true });
    tmpl(plan.changeAnytime, "plan.changeAnytime", { max: MAX_LINE });
    const g = plan.goal as Record<string, unknown> | undefined;
    if (typeof g !== "object" || g === null) push("plan.goal is required");
    else {
      for (const k of Object.keys(g)) {
        if (!["lose", "gain", "maintain", "maintainRange"].includes(k)) push(`plan.goal.${k} is not a used key`);
      }
      tmpl(g.lose, "plan.goal.lose", { required: true, allowed: ["kg", "month"], requiredPh: ["kg", "month"], max: MAX_LINE });
      tmpl(g.gain, "plan.goal.gain", { required: true, allowed: ["kg", "month"], requiredPh: ["kg", "month"], max: MAX_LINE });
      tmpl(g.maintain, "plan.goal.maintain", { required: true, allowed: ["kg"], requiredPh: ["kg"], max: MAX_LINE });
      tmpl(g.maintainRange, "plan.goal.maintainRange", { required: true, allowed: ["range"], requiredPh: ["range"], max: MAX_LINE });
    }
    const inf = plan.info as Record<string, unknown> | undefined;
    if (typeof inf !== "object" || inf === null) push("plan.info is required");
    else {
      for (const k of Object.keys(inf)) {
        if (!["startWeight", "goalWeight", "activity", "target", "targetLose", "targetGain"].includes(k)) push(`plan.info.${k} is not a used key`);
      }
      tmpl(inf.startWeight, "plan.info.startWeight", { required: true });
      tmpl(inf.goalWeight, "plan.info.goalWeight", { required: true });
      tmpl(inf.activity, "plan.info.activity", { required: true });
      tmpl(inf.target, "plan.info.target", { required: true });
      tmpl(inf.targetLose, "plan.info.targetLose", { required: true, allowed: ["kg", "month"], requiredPh: ["kg", "month"], max: MAX_LINE });
      tmpl(inf.targetGain, "plan.info.targetGain", { required: true, allowed: ["kg", "month"], requiredPh: ["kg", "month"], max: MAX_LINE });
    }
    const sf = plan.satFat as Record<string, unknown> | undefined;
    if (typeof sf !== "object" || sf === null) push("plan.satFat is required");
    else {
      for (const k of Object.keys(sf)) {
        if (!["label", "asked", "perDay"].includes(k)) push(`plan.satFat.${k} is not a used key`);
      }
      tmpl(sf.label, "plan.satFat.label", { required: true });
      tmpl(sf.asked, "plan.satFat.asked", { required: true });
      tmpl(sf.perDay, "plan.satFat.perDay", { required: true, allowed: ["g"], requiredPh: ["g"], max: MAX_LINE });
    }
    const fr = plan.first as Record<string, unknown> | undefined;
    if (typeof fr !== "object" || fr === null) push("plan.first is required");
    else {
      for (const k of Object.keys(fr)) {
        if (!["title", "step"].includes(k)) push(`plan.first.${k} is not a used key`);
      }
      tmpl(fr.title, "plan.first.title", { required: true });
      tmpl(fr.step, "plan.first.step", { required: true, allowed: ["kcal"], requiredPh: ["kcal"], max: MAX_BODY });
    }
    const lo = plan.loader as Record<string, unknown> | undefined;
    if (typeof lo !== "object" || lo === null) push("plan.loader is required");
    else {
      for (const k of Object.keys(lo)) {
        if (!["goal", "lose", "gain"].includes(k)) push(`plan.loader.${k} is not a used key`);
      }
      tmpl(lo.goal, "plan.loader.goal", { required: true });
      tmpl(lo.lose, "plan.loader.lose", { required: true, allowed: ["kg", "month"], requiredPh: ["kg", "month"], max: MAX_LINE });
      tmpl(lo.gain, "plan.loader.gain", { required: true, allowed: ["kg", "month"], requiredPh: ["kg", "month"], max: MAX_LINE });
    }
    const ch = plan.chart as Record<string, unknown> | undefined;
    if (typeof ch !== "object" || ch === null) push("plan.chart is required");
    else {
      for (const k of Object.keys(ch)) {
        if (!["estimateAria"].includes(k)) push(`plan.chart.${k} is not a used key`);
      }
      tmpl(ch.estimateAria, "plan.chart.estimateAria", { required: true, allowed: ["from", "to", "month"], requiredPh: ["from", "to", "month"], max: MAX_BODY });
    }
  }

  // Area (d) (ieat-app#2757): signup, Health, Live Activity, first meal. All required.
  const strBlock = (key: string, keys: readonly string[]) => {
    const b = (raw as Record<string, unknown>)[key] as Record<string, unknown> | undefined;
    if (typeof b !== "object" || b === null) { push(`${key} is required`); return; }
    for (const k of Object.keys(b)) if (!keys.includes(k)) push(`${key}.${k} is not a used key`);
    for (const k of keys) tmpl(b[k], `${key}.${k}`, { required: true, max: MAX_BODY });
  };
  strBlock("signup", ["heading", "line"]);
  strBlock("health", ["title", "body"]);
  strBlock("firstMeal", ["ask", "react", "photo", "tell", "keepGoing", "correct", "afterAsk"]);
  const la = raw.liveActivity as Record<string, unknown> | undefined;
  if (typeof la !== "object" || la === null) push("liveActivity is required");
  else {
    for (const k of Object.keys(la)) if (!["titles", "go"].includes(k)) push(`liveActivity.${k} is not a used key`);
    if (!Array.isArray(la.titles) || la.titles.length !== 3) push("liveActivity.titles must be 3 lines");
    else for (const [i, x] of la.titles.entries()) tmpl(x, `liveActivity.titles[${i}]`, { required: true });
    tmpl(la.go, "liveActivity.go", { required: true });
  }

  // Area (e) (ieat-app#2757): the refusals. All required; the figures they name must survive.
  const rf = raw.refusals as Record<string, Record<string, unknown> | undefined> | undefined;
  if (typeof rf !== "object" || rf === null) push("refusals is required");
  else {
    const grp = (g: string, spec: Record<string, readonly string[]>) => {
      const b = rf[g];
      if (typeof b !== "object" || b === null) { push(`refusals.${g} is required`); return; }
      for (const k of Object.keys(b)) if (!(k in spec)) push(`refusals.${g}.${k} is not a used key`);
      for (const [k, ph] of Object.entries(spec)) tmpl(b[k], `refusals.${g}.${k}`, { required: true, allowed: ph, requiredPh: ph, max: MAX_BODY });
    };
    for (const k of Object.keys(rf)) if (!["invalid", "ambiguousAge", "direction", "switched"].includes(k)) push(`refusals.${k} is not a used key`);
    grp("invalid", { age: [], height_cm: [], weight_kg: [], target_weight_kg: [] });
    grp("ambiguousAge", { line: ["year"], confirm: ["age"] });
    grp("direction", { gain: ["weight", "target"], lose: ["weight", "target"], switchToLose: [], switchToGain: [], above: ["weight"], below: ["weight"] });
    grp("switched", { gain: [] });
  }

  // THE CLAIMS GATE, the same one the notification copy and the landing page run. Onboarding copy
  // is the third editable public surface: an admin can write anything into it and it reaches every
  // phone that fetches a revision. `retired-no-email` is why this is here — "No email, no name."
  // was Calodex's third welcome bubble until issue #95, and nothing stopped an admin typing it back.
  // The free/trial/price rules joined it for #2766 — the signup line and the first-meal offer are
  // editable too, and "Three meals on me" or "Free forever" is the same class of typed-in claim.
  for (const v of lintCopy(claimFields(raw), ONBOARDING_CLAIM_RULES)) {
    errors.push(`${v.field} contains a ${v.pattern} claim: "${v.span}"`);
  }

  // THE WELCOME GETS THE FULL SET (ieat-app#2669). The rest of the copy opts into the scoped list
  // because its own legitimate answers are "Lose weight" and "Diabetes" — the welcome has no such
  // answers, and it is the first marketing-shaped sentence a stranger reads, so every rule runs
  // against its lines and its button.
  const welFull = typeof wel === "object" && wel !== null ? claimFields({ lines: wel.lines, cta: wel.cta }) : {};
  for (const v of lintCopy(welFull)) {
    errors.push(`welcome.${v.field} contains a ${v.pattern} claim: "${v.span}"`);
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    content: {
      version: version as number,
      welcome: raw.welcome as OnboardingWelcomeContent,
      screens,
      building: raw.building as OnboardingBuildingContent,
      summary: raw.summary as OnboardingSummaryContent,
      ui: raw.ui as OnboardingUiContent,
      beats: raw.beats as OnboardingBeatsContent,
      target: raw.target as OnboardingTargetContent,
      pace: raw.pace as OnboardingPaceContent,
      plan: raw.plan as OnboardingPlanContent,
      signup: raw.signup as OnboardingSignupContent,
      health: raw.health as OnboardingHealthContent,
      liveActivity: raw.liveActivity as OnboardingLiveActivityContent,
      firstMeal: raw.firstMeal as OnboardingFirstMealContent,
      refusals: raw.refusals as OnboardingRefusalsContent,
    },
  };
}

/** The groups an admin has switched off, read back out of content. */
export function disabledScreens(content: OnboardingContent): OnboardingScreenId[] {
  return content.screens
    .filter((s) => s.enabled === false && isKnownScreen(s.id) && screenIsOptional(s.id))
    .map((s) => s.id);
}

/**
 * Content this binary can actually run, or the fallback.
 *
 * The mirror image of `isKnownScreen`, and it closes the other half of the same problem. That one
 * handles a server AHEAD of the app — extra screens, dropped. This one handles a server BEHIND it:
 * copy that predates a question the app now asks would silently produce a flow that never asks it,
 * and therefore a calorie target computed from a field nobody filled in. In a chat that is not even
 * a degraded flow — a question with no sentence to ask it with is a conversation that stops dead.
 *
 * So a revision is kept only when every group is present AND every field in every group has an ask.
 * Dropping a whole revision of the copy is the right trade: the words are cosmetic and the app has
 * a complete set compiled in; the questions are not, and asking all of them is the point.
 *
 * AN INTERSTITIAL IS THE EXCEPTION, and the exception is what the rule's own reasoning asks for.
 * `welcome` and `building` ask nothing, so a revision missing one cannot produce a flow that skips
 * a question — the failure the paragraph above is written against does not exist there. Charging an
 * admin every word they edited because a server predates a cosmetic block would be a penalty with
 * no defect behind it, so those fall back BLOCK BY BLOCK and the rest of the revision survives.
 */
export function usableContent(
  candidate: unknown,
  fallback: OnboardingContent = DEFAULT_ONBOARDING_CONTENT,
): OnboardingContent {
  if (typeof candidate !== "object" || candidate === null) return fallback;
  const c = candidate as Partial<OnboardingContent>;
  if (typeof c.version !== "number" || !Array.isArray(c.screens)) return fallback;
  const byId = new Map(c.screens.map((s) => [s?.id, s]));
  for (const id of ONBOARDING_SCREENS) {
    const screen = byId.get(id);
    if (!screen) return fallback;
    const asks = screen.asks;
    if (typeof asks !== "object" || asks === null) return fallback;
    for (const field of SCREEN_FIELDS[id]) {
      const ask = asks[field];
      if (!ask || !Array.isArray(ask.lines) || ask.lines.length === 0
        || typeof ask.lines[0] !== "string" || ask.lines[0].trim() === "") return fallback;
    }
    // The option labels are the vocabulary's too. A revision from before a key existed renders the
    // bare id for it — and a REUSED key keeps its old label, which is worse: a stored v15 `few`
    // still reads "0–2" where it now means 1–2 (#1078). Same rule the write validator holds.
    const vocabulary = SCREEN_OPTIONS[id];
    if (vocabulary) {
      const opts = screen.options;
      if (typeof opts !== "object" || opts === null) return fallback;
      for (const key of vocabulary) {
        if (optionLabelIsData(id, key)) continue;
        const o = opts[key];
        if (typeof o !== "object" || o === null || typeof o.label !== "string" || o.label === "") {
          return fallback;
        }
      }
    }
  }
  return {
    version: c.version,
    welcome: usableWelcome(c.welcome) ? c.welcome : fallback.welcome,
    screens: c.screens,
    building: usableBlock(c.building, ["title", "cta", "floorTitle", "floorBody"])
        && hasKeys(c.building?.rows, ["calories", "protein", "carbs", "fat", "diet"])
        && hasKeys(c.building?.limitCap, ["ldl", "kidneys"])
      ? c.building
      : fallback.building,
    // The summary carries the plan card's every label, so a revision from before one of them
    // renders a card with a hole in it. Filled the same way rather than half-adopted.
    summary: usableBlock(c.summary, ["kcalLabel", "floorMarker", "capNote", "cta"])
        && hasKeys(c.summary?.macros, ["protein", "carbs", "fat", "satfat"])
      ? c.summary
      : fallback.summary,
    // `ui` is all-required — a missing or emptied key is a dead control, so the whole block
    // falls back. `beats` follows the same shape; `ageWhy`/`echo` only need to be strings,
    // because empty IS a valid revision there (ieat-app#2756).
    ui: usableUi(c.ui) ? c.ui : fallback.ui,
    beats: usableBeats(c.beats) ? c.beats : fallback.beats,
    target: usableTarget(c.target) ? c.target : fallback.target,
    pace: usablePace(c.pace) ? c.pace : fallback.pace,
    plan: usablePlan(c.plan) ? c.plan : fallback.plan,
    signup: hasKeys(c.signup, ["heading", "line"]) ? c.signup : fallback.signup,
    health: hasKeys(c.health, ["title", "body"]) ? c.health : fallback.health,
    liveActivity: usableLiveActivity(c.liveActivity) ? c.liveActivity : fallback.liveActivity,
    refusals: usableRefusals(c.refusals) ? c.refusals : fallback.refusals,
    firstMeal: hasKeys(c.firstMeal, ["ask", "react", "photo", "tell", "keepGoing", "correct", "afterAsk"]) ? c.firstMeal : fallback.firstMeal,
  };
}

/** A `ui` block with every required word this binary reads. */
function usableUi(u: OnboardingUiContent | undefined): u is OnboardingUiContent {
  if (typeof u !== "object" || u === null) return false;
  return hasKeys(u, ["continueLabel", "saveKept", "idlePlaceholder", "optionContinues"])
    && hasKeys(u.stepper, ["less", "more", "continue"])
    && hasKeys(u.units, ["years"])
    && hasKeys(u.units?.yearsCount, ["other"]);
}

/** A `beats` block — required tables whole, hideable lines merely present. */
function usableBeats(b: OnboardingBeatsContent | undefined): b is OnboardingBeatsContent {
  if (typeof b !== "object" || b === null) return false;
  const o = b as unknown as Record<string, unknown>;
  return typeof o.ageWhy === "string"
    && hasKeys(b.baseline, ["title", "bmi", "what"])
    && hasKeys(b.prelim, ["title", "burn", "gap", "eat", "perDay", "keepTitle"])
    && typeof b.echo === "object" && b.echo !== null
    && typeof b.echo.rest === "string";
}

/** A block with bubbles and every key this binary reads. Missing one means the block is a version behind. */
function usableBlock<T extends { lines?: unknown }>(block: T | undefined, keys: readonly string[]): block is T {
  if (typeof block !== "object" || block === null) return false;
  if (!Array.isArray(block.lines) || block.lines.length === 0) return false;
  const b = block as unknown as Record<string, unknown>;
  return keys.every((k) => typeof b[k] === "string" && b[k] !== "");
}

/** The target ruler's words — every marker and both suggestion lines whole, or the block falls back. */
function usableTarget(t: OnboardingTargetContent | undefined): t is OnboardingTargetContent {
  if (typeof t !== "object" || t === null) return false;
  return hasKeys(t.markers, ["lowest", "now", "nowLowest", "deltaDown", "deltaUp"])
    && hasKeys(t.suggestion, ["down", "up"]);
}

/** The pace screen's words — required lines whole; `echo` only needs to be a string (empty hides). */
function usablePace(p: OnboardingPaceContent | undefined): p is OnboardingPaceContent {
  if (typeof p !== "object" || p === null) return false;
  return hasKeys(p, ["rate", "rateSuffix", "result"]) && typeof p.echo === "string";
}

/** The plan screen's words — required titles, rows and lines whole; `changeAnytime` only needs to be a string. */
function usablePlan(p: OnboardingPlanContent | undefined): p is OnboardingPlanContent {
  if (typeof p !== "object" || p === null) return false;
  return hasKeys(p, ["weightTitle", "everyDay", "infoTitle", "basedOn"])
    && typeof p.changeAnytime === "string"
    && hasKeys(p.goal, ["lose", "gain", "maintain", "maintainRange"])
    && hasKeys(p.info, ["startWeight", "goalWeight", "activity", "target", "targetLose", "targetGain"])
    && hasKeys(p.satFat, ["label", "asked", "perDay"])
    && hasKeys(p.first, ["title", "step"])
    && hasKeys(p.loader, ["goal", "lose", "gain"])
    && hasKeys(p.chart, ["estimateAria"]);
}

/**
 * The first-meal words a client should draw: the served block when it is whole, else `fallback`.
 * A failed, empty or partial answer must leave the compiled-in words on screen, never blank them.
 */
export function usableFirstMeal(served: unknown, fallback: OnboardingFirstMealContent): OnboardingFirstMealContent {
  return hasKeys(served as OnboardingFirstMealContent | undefined, ["ask", "react", "photo", "tell", "keepGoing", "correct", "afterAsk"])
    ? served as OnboardingFirstMealContent : fallback;
}

/** The refusals — every group whole, every string set. */
function usableRefusals(r: OnboardingRefusalsContent | undefined): r is OnboardingRefusalsContent {
  return typeof r === "object" && r !== null
    && hasKeys(r.invalid, ["age", "height_cm", "weight_kg", "target_weight_kg"])
    && hasKeys(r.ambiguousAge, ["line", "confirm"])
    && hasKeys(r.direction, ["gain", "lose", "switchToLose", "switchToGain", "above", "below"])
    && hasKeys(r.switched, ["gain"]);
}

/** The Live Activity's three titles and its button — every one set. */
function usableLiveActivity(v: OnboardingLiveActivityContent | undefined): v is OnboardingLiveActivityContent {
  return typeof v === "object" && v !== null && hasKeys(v, ["go"])
    && Array.isArray(v.titles) && v.titles.length === 3 && v.titles.every((x) => typeof x === "string" && x !== "");
}

/** A nested string table — `building.rows`, `summary.macros` — with every key present and set. */
function hasKeys<T>(v: T | undefined, keys: readonly string[]): v is T {
  if (typeof v !== "object" || v === null) return false;
  const o = v as Record<string, unknown>;
  return keys.every((k) => typeof o[k] === "string" && o[k] !== "");
}

/**
 * A stored welcome is usable when it is shaped right AND makes no claim the product has retired.
 *
 * THE SECOND HALF IS THE READ-SIDE HALF OF THE WRITE GATE, and without it the write gate fixes
 * nothing that is already saved. `onboardingContent` returns the STORED revision and falls back to
 * the compiled default only when one is unusable, so a host whose admin saved "No email, no name."
 * before issue #95 would go on serving it after the binary that retired it shipped — indefinitely,
 * and re-shipping the app would not change it. Refusing it here swaps THAT BLOCK for the shipped
 * one and leaves the rest of the admin's revision alone, which is the narrowest repair available.
 */
function usableWelcome(w: OnboardingWelcomeContent | undefined): w is OnboardingWelcomeContent {
  if (typeof w !== "object" || w === null) return false;
  if (!Array.isArray(w.lines)) return false;
  if (typeof w.cta !== "string" || w.cta === "") return false;
  if (typeof w.signin !== "string" || w.signin === "") return false;
  return lintCopy(claimFields({ lines: w.lines, cta: w.cta, signin: w.signin }), ONBOARDING_CLAIM_RULES).length === 0;
}

// ── Analytics ────────────────────────────────────────────────────────────────────────────────

/**
 * What can happen at an onboarding place.
 *
 * Deliberately small. A funnel needs to answer three questions — how many saw this question, how
 * many answered it, and how many left — and every extra verb is a column nobody reads.
 *
 * `back` is kept in the vocabulary and is no longer emitted: the chat has no back button, because a
 * conversation is corrected by saying the next thing rather than by rewinding. Rows already
 * recorded against it are still readable, which is the reason to keep the word rather than to
 * rewrite history.
 *
 * `leave` is the app going to the background while a place is on screen — the drop-off signal the
 * funnel had no word for: a run that never answers has no `back` to blame. Its `ms` is the dwell
 * on that place since its `view` (ieat-app#2652).
 */
export const ONBOARDING_ACTIONS = ["view", "answer", "back", "reject", "complete", "leave"] as const;
export type OnboardingAction = (typeof ONBOARDING_ACTIONS)[number];

/**
 * One thing that happened during onboarding.
 *
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 * WHAT IS DELIBERATELY NOT IN HERE
 *
 * No weight, no height, no year of birth, and no free text. Those are the answers, and the answers
 * to this particular questionnaire are health data about an identified person. The funnel needs to
 * know a question WAS answered, not what with — so `value` carries an enumerated choice (`lose`,
 * `moderate`, `de`) and nothing else, and the numeric questions send no value at all.
 *
 * `struggles`/`diet`/`medical` are enumerable picks, sent the way `restrictions` always was: the
 * vocabulary ids, never free text. (The v2 struggles list is tamer than the retired eight —
 * "busy schedule", not "binge episodes" — and the medical tags are the same disclosure the old
 * restrictions answer already sent.)
 *
 * This is not a nicety. Analytics rows outlive the account that produced them in most systems, and
 * the account here can be deleted on demand under 5.1.1(v); a funnel that had recorded someone's
 * body weight would make that promise false.
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 */
export interface OnboardingEvent {
  /** Client-generated. The server upserts on it, so a retried batch is not a doubled funnel. */
  id: string;
  /** Which run of onboarding this was — a reinstall is a new one. */
  sessionId: string;
  place: OnboardingPlace;
  action: OnboardingAction;
  /** Which copy was on screen. The reason `version` exists at all. */
  contentVersion: number;
  /** Milliseconds this question was on screen before the event. Absent on `view`. */
  ms?: number;
  /** The field this event is about, on `answer` and `reject`. */
  field?: string;
  /** ENUMERATED answers only — see the note above. Never a number, never free text. */
  value?: string;
  /** Client clock, ISO. The server stamps its own arrival time separately. */
  at: string;
  /**
   * The served template this screen was drawn from, `key@version` (ieat-app#3196). Client-reported,
   * because only the client knows which slot it rendered; it labels the row and gates nothing.
   */
  template?: string;
  /**
   * The offering the paywall had drawn when the step happened (ieat-app#3401). Client-reported like
   * `template`, for the same reason: only the device knows which offering RevenueCat handed it.
   */
  paywallOffering?: string;
}

/** `key@version`, the one shape a reported template takes. */
export const TEMPLATE_REF = /^[a-z0-9][a-z0-9_-]{0,63}@\d{1,6}$/;

/** Fields whose answer may be sent as `value`. Everything else is recorded as answered, no more.
 * The enumerated picks are reportable — a tag list is already what `restrictions` sent — while a
 * typed number or free text never is. `paywall` is not a question: its "answer" is the sheet's
 * three-word result (purchased / declined / failed), enumerable like the picks (ieat-app#3136). */
export const REPORTABLE_FIELDS: readonly (OnboardingStep | "paywall")[] = [
  "goal", "sex", "activity", "pace", "counted_before", "barriers", "situations",
  "streak_goal_days", "diet", "medical", "country", "paywall",
];

export function isReportableField(field: string): boolean {
  return (REPORTABLE_FIELDS as readonly string[]).includes(field);
}

/** One row of the admin funnel: how a question performed. */
export interface FunnelRow {
  place: OnboardingPlace;
  /** Every showing of the screen, revisits included. */
  views: number;
  /** Distinct onboarding runs that saw the screen. */
  people: number;
  /**
   * Distinct runs that saw this screen OR ANY LATER ONE in the default order (ieat-app#3339) — what the
   * path's step counts. A run whose early screens were never recorded (an older build, a lost outbox)
   * is still at every step it went past, so a step never holds more people than the one before it.
   * The main funnel's rows carry it; an experiment arm's table (its own order) does not.
   */
  reached?: number;
  answers: number;
  backs: number;
  rejects: number;
  /** Median ms from view to answer. Whole seconds is what the admin renders. */
  medianMs: number | null;
}

export interface OnboardingFunnel {
  /** Distinct onboarding runs seen in the window. The denominator for everything else. */
  sessions: number;
  /** Runs that reached `complete`. */
  completed: number;
  /**
   * Conversion to paid (kirmalyshev/calodex#812) — the funnel's last step, read off the
   * server's entitlement record (`users.entitlement_*`), never off a client event. A run
   * counts as converted when its account's earliest recorded grant event came at or after
   * the run's first event: a record older than that describes a payment this run did not cause.
   */
  paid: {
    /** Runs in the window whose account went on to hold an entitlement record — counted per RUN, so an account that onboarded twice converts twice. */
    converted: number;
    /** Of `converted`: the CURRENT period is a free trial and no lifetime unlock is held. An OVERLAY — a trialing monthly run counts here AND in `monthly`, so the plan columns plus `trial` sum past `converted`. */
    trial: number;
    /** Of `converted`: the runs that were shown the paywall — the numerator of "paywall → paid", which web purchases (never shown it) cannot inflate. */
    viaPaywall: number;
    /** Of `converted`: a lifetime unlock is held. */
    lifetime: number;
    /** Of `converted`, not lifetime: the subscription product's id names "month" / "year|annual" / neither. */
    monthly: number;
    yearly: number;
    other: number;
    /**
     * Median ms from a converted run's first event to the earliest instant either grant
     * clock holds. Each grant's clock keeps its LATEST event, so for a renewal the figure
     * is measured to that renewal — the first entitlement is exactly the first only when
     * nothing newer overwrote it. Null when nothing converted.
     */
    medianMs: number | null;
  };
  /** The window this was read over (ieat-app#2776) — instants for the range control, `days` for `?days=N`. */
  range: AdminWindowEcho;
  contentVersion: number;
  /** When a paywall view was first recorded at all (ISO), or null: a window older than this has no paywall numbers to read (ieat-app#3339). */
  paywallSince: string | null;
  rows: FunnelRow[];
  /** Every value each dimension holds in the window, sorted, whatever filters narrowed the counts (ieat-app#3196). */
  dimensions: FunnelDimensions;
  /** Each `app_version` in `dimensions` and the builds its events carry, for the compare columns' labels (ieat-app#4518). */
  builds: Record<string, string[]>;
}

/** The funnel's single-value dimensions (ieat-app#3196): the stamped event context, and the account's `acq_source`. */
export const FUNNEL_DIMENSIONS = ["surface", "app_version", "lang", "country", "acq_source"] as const;
export type FunnelDimension = (typeof FUNNEL_DIMENSIONS)[number];
export type FunnelDimensions = Record<FunnelDimension, string[]> & { arm: { experiment_id: string; arm: string }[] };
/** What narrows the funnel: each key present keeps only the events whose value equals it. */
export type FunnelFilters = Partial<Record<FunnelDimension | "experiment_id" | "arm", string>>;

/** The compiled-in English flow with the brand filled: what a client draws before the server answers. The raw table, tokens intact, is `DEFAULT_ONBOARDING_CONTENT_RAW`. */
export const DEFAULT_ONBOARDING_CONTENT: OnboardingContent = branded(DEFAULT_ONBOARDING_CONTENT_RAW);
