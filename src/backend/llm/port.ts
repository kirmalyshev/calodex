// The LLM capability ports.
//
// The engine depends on these FUNCTION TYPES, never on a vendor SDK. Swapping OpenRouter for
// anything else is one file (`openrouter.ts`) plus one line in the composition root, and the
// engine's tests bind fakes to the same four signatures — which is what lets cap enforcement,
// verdict gating, the correction loop and the coach's tools be tested without a billed call.

import type { ChatSpeaker, DayCalories, DayResponse, DayTotals, FoodTargets, IntakeDay, MealAnalysis, MealItem, Profile, TargetBasis } from "@eait/shared";
import { words } from "../food-index.ts";
import type { PortionPrior } from "../store.ts";

/**
 * What an analyzer returns: every number, and NO verdicts or health score — both are computed by
 * the engine from the stored row, never asked of the model.
 *
 * The model is never asked to judge — `prompt.ts` says so, and `MealAnalysisSchema` has no such
 * field, so zod strips one even when a model volunteers it. The engine derives verdicts from the
 * user's caps instead (`gatedVerdicts`), which is what makes them deterministic and auditable.
 *
 * This type exists because the old signature said `MealAnalysis`, and the implementations closed
 * the gap with `as MealAnalysis` — three casts asserting a field none of those values carried. The
 * typechecker therefore could not see that `proposed` shipped an analyzer's output straight to the
 * app with `verdicts` undefined, and `VerdictRow` indexed into it. In a Release build an unhandled
 * render error is a process abort: `RCTFatal` throws an NSException off the TurboModule queue and
 * the main thread dies wherever it happened to be, which is why three crash reports named three
 * unrelated subsystems and none of them named this.
 *
 * Saying what an analyzer really returns makes "an analysis reached a client unrepaired" a compile
 * error, which is the only version of this guarantee that holds.
 */
export type AnalyzedMeal = Omit<MealAnalysis, "verdicts" | "healthScore"> & {
  /**
   * What the model measured the portions against, when anything in the frame gave it a reference.
   * `null` when nothing did — which is a real answer, and a better one than an invented plate.
   */
  scale?: { reference: string; plate_diameter_cm?: number | undefined } | null | undefined;
  /** The one thing the model would ask to make the estimate better, if it may ask at all. */
  question?: { text: string; options: string[] } | null | undefined;
  /**
   * Whether the frame was a nutrition-facts label (ieat-app#2087): `read` when its printed numbers
   * were taken, `unreadable` when it is one and nothing legible came off it. Absent for a plate.
   * Prompt-side like the two above — the engine turns it into `MealRecord.label` or a refusal.
   */
  labelRead?: "read" | "unreadable" | null | undefined;
  /**
   * A total the USER stated in a correction ("300 kcal at most"), written as a bare number because
   * proportional rescaling over four macros x N rows is arithmetic a model cannot be trusted to do
   * in its head — it writes the number, `prepareAnalysis` does the scaling (calodex_app#4629).
   * Null on every estimate the user stated nothing about, which is nearly all of them.
   */
  statedTotalKcal?: number | null | undefined;
};
// Both live in an intersection rather than on the shared `MealAnalysis`, and that is the point of
// them being here: they are PROMPT-SIDE. They explain or continue an estimate rather than describing
// the meal, so `prepareAnalysis` strips them and no stored row, no meal card and no client ever sees
// one. Putting them on the shared type would have made every store implementation responsible for a
// field with nothing to say.

/**
 * The correction call's item (calodex#1224): `MealItem` plus the logged row it is the corrected
 * version of. `from_index` is that row's 0-based position in the meal the prompt handed over;
 * `null` — or a key a weak model never filled — means unkeyed, and the merge then matches the row
 * by name before deciding it is food the user added. Prompt-side like the fields above: it keys
 * the merge in `mergeCorrectionItems` and no stored item ever carries it.
 */
export interface CorrectionItem extends MealItem {
  from_index?: number | null | undefined;
}

/**
 * What the correction call answered: the plate, keyed back to the logged one.
 * `removed_item_indexes` is the list of logged positions the answer says the user's words took
 * off — the ONLY drops a correction may make, because an answer that re-emits fewer items than
 * the meal holds is not the person asking for a deletion (#1224: "the rice was 200 g" answered
 * with the rice alone had the whole rest of the meal written out from under it).
 */
export interface CorrectedMeal extends Omit<AnalyzedMeal, "items"> {
  items: CorrectionItem[];
  removed_item_indexes?: number[] | null | undefined;
}

export function correctionPosition(row: CorrectionItem, stored: readonly MealItem[]): number | null {
  const i = row.from_index;
  return typeof i === "number" && Number.isInteger(i) && i >= 0 && i < stored.length ? i : null;
}

export function exactItemName(a: MealItem, b: MealItem): boolean {
  const fold = (s: string) => s.toLowerCase();
  return fold(a.name) === fold(b.name)
    || (a.name_en !== undefined && b.name_en !== undefined && fold(a.name_en) === fold(b.name_en));
}

/** Whether a keyed row may describe the food at its position without renaming a merely containing one. */
export function correctionPositionMatch(row: CorrectionItem, target: MealItem, stored: readonly MealItem[]): boolean {
  return exactItemName(target, row) || (itemNameMatch(target, row) && !stored.some(b => exactItemName(b, row)));
}

/**
 * Null means the answer is unusable: two weights for the same food and position, or a keyed row
 * whose position names a food its name does not match while exactly one other logged food exactly
 * matches it. That exact position excuses the contradiction when the answer removes it or another
 * row exactly claims it; an unkeyed exact row counts because the merge claims it by name.
 */
export function distinctCorrectionRows(
  items: readonly CorrectionItem[], stored: readonly MealItem[], removed?: readonly number[] | null,
): CorrectionItem[] | null {
  // Only an explicit claim can repeat. An unkeyed portion may be extra, and two
  // different foods at one position may be a split. Deduplicate before applying a cap.
  const rows: CorrectionItem[] = [];
  for (const row of items) {
    const i = correctionPosition(row, stored);
    if (i !== null && !itemNameMatch(stored[i]!, row)) {
      const exact = stored.flatMap((b, j) => j !== i && exactItemName(b, row) ? [j] : []);
      if (exact.length === 1) {
        const j = exact[0]!;
        const claimed = items.some((other) => {
          const at = correctionPosition(other, stored);
          return (at === j || at === null) && exactItemName(stored[j]!, other);
        });
        if (!removed?.includes(j) && !claimed) return null;
      }
    }
    const prior = i === null ? undefined : rows.find(r => r.from_index === i && r.name === row.name);
    if (!prior) rows.push(row);
    else if (prior.grams !== row.grams) return null;
  }
  return rows;
}

/**
 * One name says another: the match `mergeCorrectionItems` makes between an answered row and a
 * stored one, exported so `degenerateEstimate` keys a row to the same stored item the merge will.
 * Exact `name` or `name_en` first — then either one's token set containing the other's, so an
 * unkeyed "Fried rice" finds the logged "Fried rice" and not plain "Rice".
 */
export function itemNameMatch(a: MealItem, b: MealItem): boolean {
  const setsOf = (it: MealItem): Set<string>[] =>
    [it.name_en, it.name]
      .map((n) => (typeof n === "string" ? new Set(words(n)) : new Set<string>()))
      .filter((s) => s.size > 0);
  const contains = (x: Set<string>, y: Set<string>): boolean => {
    const [small, big] = x.size <= y.size ? [x, y] : [y, x];
    for (const w of small) if (!big.has(w)) return false;
    return true;
  };
  return a.name === b.name || (a.name_en !== undefined && a.name_en === b.name_en)
    || setsOf(a).some((x) => setsOf(b).some((y) => contains(x, y)));
}

/**
 * The analyzer's degenerate answer: `isFood` true with items that CANNOT be what they claim.
 *
 * 1. No items (#248), except a correction that only removes food and leaves computable totals.
 * 2. Any item at `grams <= 0` — a food item on a plate always has positive weight; `0 g` is a
 *    refused portion, not an ingredient (calodex_app#4663).
 * 3. Every item reporting `kcal <= 0` with no usable density (`grams × kcal_per_100g / 100`
 *    rounding to 0) while the meal total is `> 0` — the meal claims calories no item carries and
 *    nothing can be derived from density. (An item with `grams > 0` and `kcal_per_100g > 0` whose
 *    `kcal` is 0 is COMPUTABLE — `prepareAnalysis` derives `grams × kcal_per_100g / 100` — and a
 *    0 kcal drink with `meal.kcal === 0` stays valid.)
 * 4. An item whose macros outweigh the portion — protein, carbs and fat are all part of its
 *    mass, so their sum past `grams` (100 g of fat inside 20 g of butter, calodex#1213) is not
 *    an estimate but a contradiction. ONE reported macro outweighing the portion contradicts it
 *    on its own: a row need not report all three for 60 g of fat inside 50 g to be impossible.
 *    The 2 g slack covers per-macro rounding, never physics.
 * 5. An item denser than pure fat — reported `kcal` past 9.5 kcal/g + 5, or `kcal_per_100g`
 *    past 1000 claiming the same through a density `prepareAnalysis` would derive from
 *    (calodex#1213). The real ceiling is ~9 (an oil is 8.8); the slack is for reported
 *    rounding — a drizzle is 1 g of oil at a rounded 10 kcal — not for food.
 *
 * Checks 4 and 5 judge WHAT THE MODEL SAID, so they run only on a row that matches NO stored
 * item (calodex#1213). `kept` carries the stored items the model was answering over (the
 * correction's focus meal); each answered row is matched to one by `from_index`, else by the name
 * match `mergeCorrectionItems` applies (`itemNameMatch`). A matched row is the person's own
 * arithmetic — the stored figure, or a correction that raises it on purpose — and what this gives
 * up is deliberate: a correction that turns 20 g of butter into 900 kcal is accepted. On confirm
 * the proposal's own items are the `kept` ones, so only the old empty/zero checks run — the
 * numbers were already checked when they were proposed or corrected.
 *
 * Every path routes through this single check: the LLM transports retry once on it
 * (`DEGENERATE_ESTIMATE_RETRY`), and the engine refuses it loudly as `analysis-failed` rather than
 * storing a broken meal silently.
 */
export function degenerateEstimate(
  analysis: Pick<AnalyzedMeal, "isFood" | "kcal"> & { items: readonly CorrectionItem[] },
  kept: readonly MealItem[] = [],
  removed?: readonly number[] | null,
): boolean {
  if (!analysis.isFood) return false;
  if (analysis.items.length === 0) {
    // A removal alone has no new numbers to trust. Reconciliation needs every
    // surviving row's four totals and a positive sum, or it keeps the empty answer.
    if (!removed?.length || removed.some(i => !Number.isInteger(i) || i < 0 || i >= kept.length)) return true;
    const drops = new Set(removed);
    let kcal = 0;
    for (const [i, row] of kept.entries()) {
      if (drops.has(i)) continue;
      if (row.kcal === undefined || ![row.kcal, row.protein_g, row.carbs_g, row.fat_g].every(Number.isFinite)) return true;
      kcal += row.kcal;
    }
    return kcal <= 0;
  }
  // Where a row came from: the stored item its `from_index` names, else the merge's name match.
  const fresh = (it: CorrectionItem): boolean => {
    const i = it.from_index;
    if (typeof i === "number" && Number.isInteger(i) && i >= 0 && i < kept.length) return false;
    return !kept.some((k) => itemNameMatch(k, it));
  };
  for (const it of analysis.items) {
    if (!Number.isFinite(it.grams) || it.grams <= 0) return true;
    if (!fresh(it)) continue;
    const { protein_g: p, carbs_g: c, fat_g: f } = it;
    // Each reported macro is part of the item's mass: one heavier than the portion contradicts
    // it alone, whatever the row leaves unreported.
    if ((p ?? 0) > it.grams + 2 || (c ?? 0) > it.grams + 2 || (f ?? 0) > it.grams + 2) return true;
    // A macro left unreported is missing data, not a contradiction — only a complete row can be weighed.
    if (typeof p === "number" && typeof c === "number" && typeof f === "number" && p + c + f > it.grams + 2) return true;
    // `kcal` and `kcal_per_100g` are two claims that can disagree — each impossible figure is judged.
    if (
      (typeof it.kcal === "number" && it.kcal > it.grams * 9.5 + 5)
      || (typeof it.kcal_per_100g === "number" && it.kcal_per_100g > 1000)
    ) return true;
  }
  const hasDerivableKcal = (it: AnalyzedMeal["items"][number]): boolean =>
    it.grams > 0
    && typeof it.kcal_per_100g === "number"
    && it.kcal_per_100g > 0
    && Math.round((it.grams * it.kcal_per_100g) / 100) > 0;
  if (
    analysis.kcal > 0
    && analysis.items.every((it) => typeof it.kcal === "number" && it.kcal <= 0 && !hasDerivableKcal(it))
  ) {
    return true;
  }
  return false;
}

/** Structural diagnostic for logs when `degenerateEstimate` refuses an analysis (never names food or user text). */
export function degenerateEstimateSummary(analysis: Pick<AnalyzedMeal, "items" | "kcal">): string {
  const zeroGrams = analysis.items.filter((it) => !Number.isFinite(it.grams) || it.grams <= 0).length;
  const zeroKcal = analysis.items.filter((it) => typeof it.kcal === "number" && it.kcal <= 0).length;
  const impossible = analysis.items.filter((it) =>
    (typeof it.kcal === "number" && it.kcal > (it.grams ?? 0) * 9.5 + 5)
    || (typeof it.kcal_per_100g === "number" && it.kcal_per_100g > 1000)
    || ((it.protein_g ?? 0) + (it.carbs_g ?? 0) + (it.fat_g ?? 0) > (it.grams ?? 0) + 2)).length;
  return `kcal=${analysis.kcal}, items=${analysis.items.length}, zeroGrams=${zeroGrams}, zeroKcal=${zeroKcal}, impossible=${impossible}`;
}

/**
 * The gateway refused before any tokens were generated, so the call was billed NOTHING.
 *
 * The engine charges an analysis BEFORE the model is asked, because a call that ran costs money
 * whether or not it returned anything usable — and a cap that only counts successes is a cap a
 * retry loop walks straight through. That reasoning does not reach a request the gateway turned
 * away: no inference happened, no invoice moved, and the account is given its analysis back
 * (`store.undoAnalysis`). Anything else — a timeout, a truncation, a reply that would not parse —
 * may have cost real money and stays charged.
 *
 * It is a TYPE rather than a status field on the message because the engine must not decide this
 * by reading an error string, and only the implementation that saw the response knows which
 * statuses of its own gateway mean "never routed" (`openrouter.ts`).
 */
/**
 * The image formats the provider decodes, read from the magic bytes and never from a filename or
 * a content-type header. HEIC — what an iPhone set to High Efficiency captures — is not one of
 * them, and the provider answers it with a 400 that stays charged.
 */
export function imageMime(bytes: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  return null;
}

/**
 * Told, once per HTTP call, what the provider said that call cost in US dollars — OpenRouter's
 * `usage.cost`, in credits, which are dollars — or null when the call ended without saying: an
 * error status, a timeout, a gateway that does not price. Never an estimate (#484).
 */
export type OnCost = (usd: number | null) => void;

/**
 * ONE METRICS ROW PER PROVIDER CALL — the call's measurements, never its content (#602).
 *
 * Fires once per HTTP call, alongside `onCost` (which stays the billing aggregate). `call` is the
 * transport's name for the request — `meal_analysis`, `route`, `text-meal`, `text-correction`,
 * `coach` — which the engine maps to the `kind` an `llm_calls` row carries. `modelServed`,
 * `provider`, `generationId` and the token counts come off the provider's response — nulls when
 * the call ended without one. `status` is `ok`, `http_<n>`, `timeout`, `aborted` (the turn's own
 * cutoff), `error`, `unused` (a speculative call the router did not take), `schema_retry` (a reply that failed validation and was retried), `parse_error`
 * (the same on the last attempt) or `truncated`. `fallbackUsed` is served !== requested, read off
 * the response rather than asked. `images`/`imageBytes` are a count and a sum — never the bytes.
 */
export interface LlmCallMetric {
  call: string;
  modelRequested: string;
  modelServed: string | null;
  provider: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  reasoningTokens: number | null;
  costUsd: number | null;
  msFirstByte: number | null;
  msFirstItem: number | null;
  msTotal: number;
  status: string;
  attempt: number;
  fallbackUsed: boolean;
  generationId: string | null;
  images: number;
  imageBytes: number;
  /**
   * What the provider said on a call it refused — its own error body, truncated and scrubbed of
   * token shapes before it is stored (ieat-app#3435). Null when the call answered, and for
   * failures that never reached the wire (timeout, parse_error): those have no provider words.
   */
  errorBody: string | null;
}
export type OnCall = (metric: LlmCallMetric) => void;

/**
 * The model's own answer, before parsing and matching (ieat-app#3422).
 *
 * `LlmCallMetric` is the call's measurements and never its content — this is the content. It fires
 * once, on the reply that satisfied the schema: a schema_retry's text is a failed answer the retry
 * already paid to replace, and the row the engine stores is the one the meal was made from.
 * `modelServed` comes off the response like the metric's; `promptKey`/`promptVersion` name the
 * `llm_prompts` revision the port sent, null on the compiled-in fallback. The engine writes it to
 * `recognitions`; a port that cannot hand its text over does not fire, and the row stores null.
 */
export interface RawAnswer {
  text: string;
  modelServed: string | null;
  promptKey: string;
  promptVersion: number | null;
}

export class GatewayRefusal extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "GatewayRefusal";
  }
}

/**
 * The gateway statuses that name the OPERATOR's account rather than a model that fell over:
 * 401 is the key itself refused, 402 is out of credit (ieat-app#3435). A turn that hit one was
 * billed nothing and is refunded — and the operator is alerted on the metric, not on a funnel
 * somebody reads a week later. 429/503 are load, not credit, and stay generic analysis-failed.
 */
export const CREDIT_CLASS = new Set([401, 402]);

export interface PhotoInput {
  /** Several images are ANGLES OF ONE MEAL, not several meals. One analysis, one billed call. */
  images: Uint8Array[];
  profile: Profile;
  targets: FoodTargets;
  caption?: string;
  /** The capture is a nutrition-facts label: read the printed per-serving numbers (ieat-app#2087). */
  label?: boolean | undefined; // false: a plate, say nothing about labels
  /** HH:MM local — lets the model infer breakfast/lunch/dinner, which measurably helps portioning. */
  localTime?: string;
  /** Foods this user has logged before, most-eaten first. A prior for IDENTIFICATION only; it must
   *  never touch a number. */
  repertoire?: readonly string[];
  /**
   * What this user's own corrections say their portions of a food weigh, most corrected first.
   *
   * The one prior here that MAY change a number, and the reason it may is that the numbers are the
   * user's, measured against the model's earlier reads of the same food. The store's type, because
   * a second shape for three fields is a second thing to keep in step.
   */
  portionPriors?: readonly PortionPrior[];
  /**
   * The admin's `prompt.photo-lean` switch (#607), read per request by the engine. ON asks for the
   * lean prompt and schema (`llm/lean.ts`) and the answer comes back widened to the same
   * `AnalyzedMeal` — the port's promise does not change with the prompt's price.
   */
  lean?: boolean | undefined;
  onCost?: OnCost | undefined;
  /** One metrics row per HTTP call — the call's measurements, never its content (#602). */
  onCall?: OnCall | undefined;
  /** The answer itself, once, on the reply the schema accepted — the review row's content (#3422). */
  onRaw?: ((answer: RawAnswer) => void) | undefined;
  /**
   * The turn's cutoff, set by `once` — the fetch aborts with it, so a call nobody is waiting for
   * stops holding the socket and the budget (#276). Never the caller's to write.
   */
  signal?: AbortSignal | undefined;
}

/**
 * `onDelta` receives each piece of VISIBLE content as the model writes it — never reasoning —
 * so the engine can show item rows before the reply is whole. Optional: without it the call is
 * one request and one reply, as it was.
 */
export type AnalyzePhoto = (input: PhotoInput, onDelta?: (text: string) => void) => Promise<AnalyzedMeal>;

/**
 * What free text turned out to mean.
 *
 * `dayOffset` is whole days back from today, `[0, 7]`. It is CLAMPED at every construction site
 * rather than typed as a bounded number: models commonly emit `null` for "today", and rejecting the
 * whole response over its date field loses a fully correct analysis to a retry loop.
 */
export type RouteResult =
  /** No words: the reply is the coach's, and a sentence of the router's is never shown (calodex#1220). */
  | { intent: "answer" }
  | { intent: "meal"; analysis: AnalyzedMeal; dayOffset: number }
  /** `mealIndex` names which of `todayMeals` the message corrects when no meal is in focus; with one, it is absent. */
  | { intent: "correction"; analysis: CorrectedMeal; mealIndex?: number }
  | { intent: "redate"; dayOffset: number };

/**
 * One of today's logged meals as the text side sees it.
 *
 * The items keep their grams and `kcal_per_100g` because that is what a reference resolves
 * against: "2 more slices of the pizza" is the logged item's grams taken as one unit's weight
 * and its density copied over. A list of names and meal totals — what this used to be — left
 * the model nothing to copy, and it fell back to a generic portion (#441).
 */
export interface RecentMeal {
  /** The row's own id: the engine resolves a `mealIndex` back to it; the router never prints it. */
  mealId: string;
  items: MealItem[];
  kcal: number;
  protein_g: number;
  /** The meal-level numbers no item carries — a context correction rebuilds its totals from them. */
  carbs_g: number;
  fat_g: number;
  satfat_g: number;
  fiber_g: number;
  sugar_g: number;
  sodium_mg: number;
}

export interface TextInput {
  text: string;
  /** The earlier line these words reply to, already cut to `MAX_QUOTE`. */
  quoted?: Quoted;
  profile: Profile;
  /** Today's targets, and today's calories against them. */
  targets: FoodTargets;
  calories: DayCalories;
  /** Today's meals, so "what have I eaten" is answered from data rather than from a transcript. */
  todayMeals: RecentMeal[];
  /** The last week's per-day sums — the other half of the router's context. */
  week: DayTotals[];
  /** The meal a correction would apply to. Absent means only a `mealIndex`-named one is. */
  focusMeal?: MealAnalysis;
  /**
   * True only when these words were typed in the focus meal's own correction box. Chat's automatic
   * focus must never set it: it is the difference between a correction note and a message that
   * merely follows a meal.
   */
  focusMealNote?: boolean;
  /**
   * Loads the focus meal's stored photos; present only when it has some. A loader rather than the
   * bytes because only the CORRECTION call carries them — and since calodex#1258 that call fires
   * speculatively beside the router, so a question asked while a meal stands in focus reads the
   * row and sends it on a call that is then thrown away: the price of a correction not waiting
   * on the router.
   */
  loadFocusImages?: () => Promise<Uint8Array[]>;
  /**
   * Resolves a `mealIndex` the router picked out of `todayMeals` to that meal's full analysis and
   * stored photos, for the correction call behind a send that names no meal (#1347). Null when the
   * index does not land on a logged row.
   */
  resolveMeal?: (index: number) => Promise<{ analysis: MealAnalysis; loadImages: () => Promise<Uint8Array[]> } | null>;
  /**
   * The `todayMeals` index the engine believes a correction would target on a send that names no
   * meal — the one the thread last showed (calodex#1258). Lets the correction call fire beside
   * the router instead of after it; a router `mealIndex` naming a different row discards the
   * speculation and resolves that one serially.
   */
  specCorrectionIndex?: number;
  /**
   * The question Calodex asked about that meal, still unanswered.
   *
   * Present only when there is one to answer, because the prompt line it produces tells the model
   * this message IS the answer — a standing instruction to read every message as a correction.
   */
  question?: { text: string; options: string[] };
  /**
   * The last few lines of the thread, oldest first, so "what about dinner?" after a meal routes
   * as a question rather than as a plate called "dinner". Context for the DECISION only; the
   * coach gets the longer window.
   */
  recent?: CoachHistoryLine[];
  /**
   * False only when these words cannot be about a meal already there: none is logged today, none
   * stands in the thread, or the caller takes nothing but a new meal. It is what lets a failed
   * routing call still offer the meal the parallel analysis read (calodex#1225). Absent means
   * maybe, and then the turn fails: "the rice was 200 g" offered as a new meal counts the rice
   * twice (calodex#1244).
   */
  mayCorrect?: boolean;
  /**
   * Each piece of VISIBLE content the analysis calls write — the focused `text-meal` and
   * `text-correction` calls, never the routing call, whose reply is a decision rather than a
   * meal. The engine scans them for item rows to stream (#70). Optional, as on `AnalyzePhoto`.
   */
  onDelta?: ((text: string) => void) | undefined;
  onCost?: OnCost | undefined;
  /** One metrics row per HTTP call the route makes — measurements, never content (#602). */
  onCall?: OnCall | undefined;
  /** The turn's cutoff — every fetch the route makes aborts with it (#276). Set by `once`. */
  signal?: AbortSignal | undefined;
}

/** A line the person replied to, and who wrote it. */
export interface Quoted { role: "user" | "assistant"; text: string }

export type RouteText = (input: TextInput) => Promise<RouteResult>;

// ── The coach ────────────────────────────────────────────────────────────────────────────────

/**
 * What the coach knows before it reads the message: the plan and why it is what it is, the day
 * so far, the week's sums, the meal in focus, and the clock. Everything else it asks a tool for.
 */
export interface CoachContext {
  profile: Profile;
  /** Today's targets, and today's calories against them. */
  targets: FoodTargets;
  calories: DayCalories;
  basis: TargetBasis;
  /** How today's goal was reached — the exact `DayResponse.goal` figures from `dayLedger`. */
  goal: DayResponse["goal"];
  /** The server's calendar date and local time — "tonight" has to mean something. */
  today: string;
  localTime: string;
  /** `time` is the local "HH:MM" the meal was logged, so the coach can name it ("the chicken rice at 21:22"). */
  todayMeals: { time: string; items: string[]; kcal: number; protein_g: number }[];
  /** Each day against its own target. */
  week: IntakeDay[];
  focusMeal?: MealAnalysis;
  /** "around March 2027", or null when no honest projection exists. */
  projection: string | null;
}

/** One replayed line of the thread. A card or a photo is already a one-line note by here. */
export interface CoachHistoryLine {
  role: "user" | "assistant";
  text: string;
  /** On an assistant line: who said it. Absent is Calodex. */
  speaker?: ChatSpeaker;
}

export interface CoachInput {
  text: string;
  /** As on {@link TextInput}. */
  quoted?: Quoted | undefined;
  context: CoachContext;
  /** Oldest first, and never including the message itself. */
  history: CoachHistoryLine[];
  onCost?: OnCost | undefined;
  /** One metrics row per HTTP call — every round is a provider call (#602). */
  onCall?: OnCall | undefined;
  /** The turn's cutoff — every round's fetch aborts with it (#276). Set by `once`. */
  signal?: AbortSignal | undefined;
}

/**
 * The tools, as closures the ENGINE built: each is already scoped to the one account whose turn
 * this is, so the port never sees a user id and cannot reach a row on its own. Keyed by the name
 * the model calls, which must be one `COACH_TOOL_DEFS` describes. Arguments arrive parsed but
 * unvalidated; every closure validates its own.
 */
export type CoachTools = Record<string, (args: Record<string, unknown>) => Promise<unknown>>;

export interface CoachReply {
  reply: string;
  /** Already through `cleanSuggestions`: chips, or none. */
  suggestions: string[];
  /**
   * The one nutrient the answer is about, as the model NAMED it — a string, not yet a
   * `CoachNutrient`: the reply schema asks for the enum, and prose tolerated past it does not
   * have to be one. The engine validates against `COACH_NUTRIENTS` and fills the figures itself —
   * the model's choice is the subject, never the numbers.
   */
  focus?: string;
}

/**
 * The agent behind a question. Runs the model against the context and the history, executes the
 * tool calls it makes through `tools`, and returns what it finally said. Every call it makes is
 * billed — the router already generated this turn — so a gateway status here is a plain error.
 */
export type Coach = (input: CoachInput, tools: CoachTools) => Promise<CoachReply>;

/**
 * Tool rounds one turn may take before the model is made to answer. The bound on a tool-happy
 * model running the meter: each round is a billed completion, and two tools over a bounded
 * window do not need more than this to answer any question this product asks.
 */
export const MAX_COACH_ROUNDS = 4;

/**
 * The tools' bounds, here because two files read them: the engine's closures enforce them
 * (`engine/coach.ts`) and the definitions the model reads state them (`prompt.ts`). A bound the
 * model is not told is one it cannot respect — and a row cap it is not told is a partial window
 * summed as a whole one.
 */
/** The widest `get_meals` window, and the most rows one call returns — the newest. */
export const COACH_MEALS_WINDOW_DAYS = 31;
export const COACH_MEALS_LIMIT = 60;
/** The furthest back `get_health` reaches. */
export const COACH_HEALTH_DAYS = 90;

export interface LlmPorts {
  analyzePhoto: AnalyzePhoto;
  routeText: RouteText;
  coach: Coach;
  /**
   * True when these ports invent their answers — set by `demoPorts()` and by nothing else.
   *
   * IT LIVES ON THE PORTS BECAUSE THE PORTS ARE WHAT ANSWER. The canned analyzer writes "Demo
   * analyzer — these numbers are canned, not an estimate of a real photograph" into the meal card,
   * so a store screenshot taken against it carries that sentence in the PICTURE, where no test and
   * no claims gate can read it. `GET /health` reports this so `scripts/screenshots.sh` can refuse
   * to take those frames (#66).
   *
   * The first version read `config.llmProvider`, which is written by `demoConfig()` and read by
   * NOTHING: `index.ts` picks the ports from `process.argv` alone, so
   * `EAIT__BACKEND__LLM_PROVIDER=demo` would have made the probe answer `demo:true` while the real,
   * billed analyzer served every request. A flag on the object that does the work cannot disagree
   * with the work.
   *
   * REQUIRED, NOT OPTIONAL, AND THAT IS THE WHOLE VALUE OF IT. `routes.ts` reads it as
   * `canned === true`, so an absent field means "real" — and the next canned implementation that
   * forgets to set it (an offline provider, an e2e stub, a fallback) makes the probe answer
   * `demo:false` from a process serving invented meals, the screenshot walk take the analyzer
   * frames, and "Demo analyzer — these numbers are canned" ship to App Store Connect and the
   * landing page. That is #66 exactly. Required makes forgetting a compile error instead.
   */
  canned: boolean;
}

/** Clamp to an integer in `[0, MAX_DAY_OFFSET]`, warning when the value was out of contract. */
export const MAX_DAY_OFFSET = 7;
export function clampDayOffset(v: unknown): number {
  const n = Math.round(Number(v ?? 0));
  if (!Number.isFinite(n)) return 0;
  if (n < 0 || n > MAX_DAY_OFFSET) {
    console.warn(`[eait] dayOffset out of contract: ${String(v)} -> clamped`);
    return Math.min(MAX_DAY_OFFSET, Math.max(0, n));
  }
  return n;
}
