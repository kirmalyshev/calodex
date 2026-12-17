// The thread's WORDS that are not the model's, in every language the product speaks.
//
// `chat.ts` keeps the RULES — which line a first verdict takes, when the arithmetic is spoken as
// its own sentence rather than after a dash, what a client may put in Calodex's mouth — and the
// wording of each of them is here. Same split as `onboarding-chat-copy.ts`, same reason.
//
// ONE THING THAT IS NOT COPY AND MUST NOT BECOME IT: `ScriptedLineId` itself. A client names a
// line by id and the server owns the words, so the id set is a contract between two binaries and
// is the same in every language. What varies is what each id says. That is why `scripted` is
// keyed by the union rather than by `string` — a language that forgets an id is a compile error
// instead of a TypeError inside a chat bubble — and why the ids live in `chat.ts`, not here.
//
// THE ARITHMETIC HAS TWO FORMS PER BRANCH, and that is not redundancy. English says "First one in.
// 520kcal — that leaves 930 of your 1,450" after a dash and "That leaves…" as its own sentence,
// and the old code got the second by running a regex over the first. A regex over prose is a rule
// about English grammar hiding in a string operation; four more strings are cheaper than eight
// languages' worth of capitalisation quirks, and the seven translations are free to make the pair
// identical where their language lets them.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// THE WORDS ARE IN `src/shared/locales/*/messages.po` NOW, and the templates are FUNCTIONS.
//
// Twenty of these forty-three messages interpolate a figure, and they used to do it through
// `fillCopy` — a `.replace(/\{(\w+)\}/g, …)` exported from this file and applied by the caller.
// That is a second substitution engine beside the runtime's own, and it could not be checked: a
// translation that drops `{plan}` produced a sentence with the number missing and nothing
// anywhere said so. They are ICU arguments now, and `catalogArgs` in `copy.i18n.test.ts` compares
// every language's argument set against the source — because `lingui compile --strict` does NOT,
// which was measured rather than assumed.
//
// EVERY `scripted` LINE IS A THUNK, including the ten that take nothing. They are reached by a
// runtime id (`scriptedLine`), so a mixed record of strings and functions would need a typeof at
// the one call site — and the uniform shape is what lets the id set stay a `Record` the compiler
// checks. `trial-started` is the only one with a parameter today.
// ─────────────────────────────────────────────────────────────────────────────────────────────

import { i18nFor, type I18n } from "./i18n.ts";
import type { Lang, StarterKey } from "./types.ts";
import type { PendingPhoto } from "./stream.ts";
// Type-only: `chat.ts` imports this file. Keying `scripted` by the id set rather than by
// `string` is what lets `scriptedLine` drop its `!` — a language that forgets an id is a
// compile error instead of a TypeError inside a chat bubble.
import type { ScriptedLineId } from "./chat.ts";

export interface ThreadCopy {
  /** Keyed by `ScriptedLineId`. `{price}` on `trial-started` is the one parameter any of them takes. */
  scripted: Record<ScriptedLineId, (v?: Record<string, string>) => string>;
  /**
   * Who the coach is (S9). `name` is "Calodex" in every shipped language — Kirill's ruling,
   * 2026-09-28 (#1041): the chat coach is Calodex, reversing the Gabie naming. One key, so every
   * surface that names him — Chat's avatar line, a `{coach}` placeholder, Telegram's prefix —
   * fills from this, never a literal.
   */
  coach: { name: string };
  /** One starter per `StarterKey`; `startersFor` in `chat.ts` picks and orders them for a profile. */
  coachStarters: Record<StarterKey, string>;
  /**
   * WHOLE SENTENCES, never fragments joined by code.
   *
   * The figures are bare; everything around them — "of your", "g protein", the word order — is in
   * the template. The earlier shape built "930 of your 1,450" in TypeScript and handed it over as
   * one parameter, which is an English genitive compiled into the code and unreachable by any
   * translation.
   */
  firstVerdict: {
    /** A typed meal, where the portions are a guess. */
    typed: (v: { kcal: string }) => string;
    /** The analyzer could not read the plate. */
    lowConfidence: (v: { kcal: string }) => string;
    firstIn: (v: { kcal: string }) => string;
    fixHint: string;
    /**
     * THE HEADLINE (#49): the pills' verdict in words, spoken first. `onPlan` only when every pill
     * is on plan, `caloriesOnPlan` when the calories are and a declared marker is not (its own
     * line follows), and the two share-of-day sentences for a calories pill that is high.
     */
    headline: { onPlan: string; caloriesOnPlan: string; caloriesHigh: string; caloriesVeryHigh: string; caloriesHighFirst: (v: { kcal: string; share: string }) => string };
    /** The camera caption, quoted back. */
    noted: (v: { note: string }) => string;
  };
  /**
   * #130's logged-meal verdict line — computed, never the model's. One per cap verdict that is
   * not on plan (saturated fat, sodium), said under the card it belongs to: "{nutrient} is high
   * for one meal: {eaten} of your {target}{unit}." `{nutrient}` is `verdictNoun` in
   * sentence-start case, `{unit}` the amount's symbol via `spellUnit` (g for saturated fat, mg
   * for sodium). `easyTail` is appended when the day's remaining share is small — the rule is
   * written down beside `capVerdictLines`.
   */
  capLine: {
    high: (v: { nutrient: string; eaten: string; target: string; unit: string }) => string;
    veryHigh: (v: { nutrient: string; eaten: string; target: string; unit: string }) => string;
    easyTail: string;
  };
  /**
   * The answer to a meal over half the day's allowance: no judgement, only what remains — or,
   * when nothing does, support with no numbers in it. `{left}` is the remaining kcal budget AFTER
   * the meal, formatted for the language.
   */
  bigMealLeft: (v: { left: string }) => string;
  bigMealOver: string;
}

const THREAD = (i18n: I18n): ThreadCopy => ({
  scripted: {
    "camera-closed": (v) => i18n._("thread.scripted.camera-closed", v, { message: "No rush. The plan is on your diary — photograph the next meal when it happens. That's the whole habit, and I'll say so once tomorrow if it hasn't." }),
    "trial-started": (v) => i18n._("thread.scripted.trial-started", v, { message: "Trial's on — {price} when it ends, unless you stop it. I'll remind you the day before it ends, never the day after." }),
    "trial-day-one": (v) => i18n._("thread.scripted.trial-day-one", v, { message: "Your first day is started. At 20:30 you get one line — today against the plan, and one concrete thing for tomorrow. Nothing before that." }),
    "notify-primer": (v) => i18n._("thread.scripted.notify-primer", v, { message: "One more thing iOS is about to ask about: notifications. One a day and never more — the 20:30 line, plus a reminder the day before your trial ends if you're on one. Nothing else, ever." }),
    "restored": (v) => i18n._("thread.scripted.restored", v, { message: "Restored — you're in. A photo or a sentence both log a meal." }),
    "camera-primer": (v) => i18n._("thread.scripted.camera-primer", v, { message: "One thing first: iOS will ask for the camera. I use it for the plate and nothing else — the photo is kept with the meal so you can see it in your diary, and erased with your account." }),
    "fix-prompt": (v) => i18n._("thread.scripted.fix-prompt", v, { message: "Tell me what's off — \"half the rice\", \"no avocado\", \"it was 500\" all work. Or open the card and edit the grams yourself." }),
    "already-in": (v) => i18n._("thread.scripted.already-in", v, { message: "Good. I'm here in Chat whenever — a photo or a sentence both log a meal." }),
    "camera-denied": (v) => i18n._("thread.scripted.camera-denied", v, { message: "No camera, no problem. Pick a photo from your library, or just tell me what you ate — both get macros." }),
    "onboarding-done": (v) => i18n._("thread.scripted.onboarding-done", v, { message: "Good — that's onboarding done, and the first day started. One more thing before you go, and it's the only time I'll ask." }),
    "dropped": (v) => i18n._("thread.scripted.dropped", v, { message: "Dropped it." }),
  },
  coach: { name: i18n._("thread.coach.name", undefined, { message: "Calodex" }) },
  coachStarters: {
    consistency: i18n._("thread.coachStarters.consistency", undefined, { message: "How's my week going?" }),
    habits: i18n._("thread.coachStarters.habits", undefined, { message: "What's a lighter swap for dinner?" }),
    support: i18n._("thread.coachStarters.support", undefined, { message: "Am I getting enough protein?" }),
    ideas: i18n._("thread.coachStarters.ideas", undefined, { message: "What should I eat tonight?" }),
    eatmore: i18n._("thread.coachStarters.eatmore", undefined, { message: "What's an easy way to eat more today?" }),
  },
  firstVerdict: {
    typed: (v: { kcal: string }) => i18n._("thread.firstVerdict.typed", v, { message: "Typed, not photographed — so the portions are my guess. Take {kcal} as rough; if you know the grams, say so and I'll fix it." }),
    lowConfidence: (v: { kcal: string }) => i18n._("thread.firstVerdict.lowConfidence", v, { message: "Honest answer: I couldn't read that plate well. Take {kcal} as a rough guess and check the grams before you trust the total. A second angle next time helps." }),
    firstIn: (v: { kcal: string }) => i18n._("thread.firstVerdict.firstIn", v, { message: "First one in. {kcal}kcal." }),
    fixHint: i18n._("thread.firstVerdict.fixHint", undefined, { message: "If anything's off, say so — \"half the rice\", \"no avocado\" — or tap the card and change the grams." }),
    headline: {
      onPlan: i18n._("thread.firstVerdict.headline.onPlan", undefined, { message: "On plan." }),
      caloriesOnPlan: i18n._("thread.firstVerdict.headline.caloriesOnPlan", undefined, { message: "Calories on plan." }),
      caloriesHigh: i18n._("thread.firstVerdict.headline.caloriesHigh", undefined, { message: "A big share of your day in one meal." }),
      caloriesHighFirst: (v: { kcal: string; share: string }) => i18n._("thread.firstVerdict.headline.caloriesHighFirst", v, { message: "{kcal}kcal, about {share} of today. A lighter next meal evens it out." }),
      caloriesVeryHigh: i18n._("thread.firstVerdict.headline.caloriesVeryHigh", undefined, { message: "More than half your day in one meal." }),
    },
    noted: (v: { note: string }) => i18n._("thread.firstVerdict.noted", v, { message: "“{note}” — noted, it's in the numbers." }),
  },
  capLine: {
    high: (v) => i18n._("thread.capLine.high", v, { message: "{nutrient} is high for one meal: {eaten} of your {target}{unit}." }),
    veryHigh: (v) => i18n._("thread.capLine.veryHigh", v, { message: "{nutrient} is very high for one meal: {eaten} of your {target}{unit}." }),
    easyTail: i18n._("thread.capLine.easyTail", undefined, { message: "Go easy on it for the rest of today." }),
  },
  bigMealLeft: (v) => i18n._("thread.bigMealLeft", v, { message: "Logged. {left}kcal left today." }),
  bigMealOver: i18n._("thread.bigMealOver", undefined, { message: "Logged. One big meal doesn't ruin the day." }),
});

/** The thread's words in one language. English for one nobody has written yet. */
export const threadCopyFor = (lang: Lang): ThreadCopy => THREAD(i18nFor(lang));

// ── What the analyzer says while it is still thinking (#663) ────────────────────────────────
//
// IN THE CATALOG rather than as literals in `stream.ts`, for the reason it was a `Localized` table
// before: literals there were invisible to every check. The web app writes `pendingLine` straight
// into the DOM (`frontend/main.ts`), so a German mid-photo watched "Reading the plate…" under a
// fully translated composer.

export interface StreamCopy {
  /** Shown while the analyzer works: the first item row replaces it once one closes. */
  reading: string;
  weighing: string;
  /** The four steps of the card, in order. */
  steps: readonly [string, string, string, string];
  /** A queued photo's step line, 1 to 4 (ieat-app#1318). */
  queue: readonly [string, string, string, string];
}

const STREAM = (i18n: I18n): StreamCopy => ({
  queue: [
    i18n._("stream.queue.0", undefined, { message: "Uploading photo · 1 of 4" }),
    i18n._("stream.queue.1", undefined, { message: "Finding the food · 2 of 4" }),
    i18n._("stream.queue.2", undefined, { message: "Weighing portions · 3 of 4" }),
    i18n._("stream.queue.3", undefined, { message: "Counting nutrients · 4 of 4" }),
  ],
  reading: i18n._("stream.reading", undefined, { message: "Reading the plate…" }),
  weighing: i18n._("stream.weighing", undefined, { message: "Weighing portions…" }),
  steps: [
    i18n._("stream.steps.0", undefined, { message: "Reading the plate" }),
    i18n._("stream.steps.1", undefined, { message: "Naming what's on it" }),
    i18n._("stream.steps.2", undefined, { message: "Weighing portions" }),
    i18n._("stream.steps.3", undefined, { message: "Checking against your plan" }),
  ],
});

/** The analyzer's progress words, in one language. */
export const streamCopyFor = (lang: Lang): StreamCopy => STREAM(i18nFor(lang));

/** The one push when a queued photo is counted with the app closed (ieat-app#1318). Figures arrive formatted. */
export function queuedPushCopy(lang: Lang, v: { names: string; kcal: string; left: string | null; over: string | null }): { title: string; body: string } {
  const i18n = i18nFor(lang);
  return {
    title: i18n._("stream.push.title", { names: v.names, kcal: v.kcal }, { message: "{names} · {kcal}kcal" }),
    body: v.over !== null
      ? i18n._("stream.push.over", { over: v.over }, { message: "Counted. {over}kcal over today." })
      : i18n._("stream.push.left", { left: v.left }, { message: "Counted. {left}kcal left today." }),
  };
}

/**
 * Calodex's one line while the turn is pending, and it only moves forward: a row outranks the reading
 * line, and a schema retry still holds a row. The stream carries nothing between
 * the last row and the answer, so there is no later step to show — the card replaces the line.
 *
 * Moved here from `stream.ts`: the words are Lingui-backed, so they live beside their table. The
 * web bundle — which ships no catalog — does not call this; its pending line is the `line` each
 * PhotoProgress event carries, sent already worded.
 */
export function pendingLine(p: PendingPhoto, lang: Lang): string {
  const copy = streamCopyFor(lang);
  return p.items.length > 0 ? copy.weighing : copy.reading;
}

/** The analyzer's steps as the card lists them: what is done, what is happening, what is left (#663). */
export function pendingSteps(p: PendingPhoto, lang: Lang): { label: string; state: "done" | "now" | "next" }[] {
  const at = p.items.length > 0 ? 2 : 0;
  return streamCopyFor(lang).steps.map((label, i) =>
    ({ label, state: i < at ? "done" : i === at ? "now" : "next" }));
}
