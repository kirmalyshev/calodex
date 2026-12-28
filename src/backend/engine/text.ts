// Free text: the chat surface's whole engine.
//
// One turn starts with one model call that decides among four intents, rather than a keyword
// router that guesses. The context it decides with — today's meals, the week's sums, the focused
// meal, the thread's tail — is assembled here as STRUCTURED data, not as a replayed transcript: the
// question people actually ask is "how much protein have I had", and a transcript answers that far
// worse than the rows do. A question then goes to the coach (`coach.ts`), which is the one intent
// that may spend more calls: the thread, the plan, and two tools over the user's own rows.

import { modelCopy } from "./model-copy.ts";
import {
  type FoodTargets, type HandleTextResult, type MealAnalysis, type MealProposed, type MealRecord, type MealRedated,
  type PhotoEvent, type Profile, streamCopyFor,
} from "@eait/shared";
import { TEXT_MODEL_CALLS, dateMinus, healthScore, keepsALine, localDate, scriptedLine, verdictInlineText, verdictLabels, windowStart } from "@eait/shared";
import type { EngineDeps } from "./deps.ts";
import type { ChatAppend, ChatIntent, HeldMessage, PendingMeal } from "../store.ts";
import { normalizePromptText } from "../llm/prompt.ts";
import { itemScanner } from "../llm/partial.ts";
import { clampDayOffset, degenerateEstimate, degenerateEstimateSummary, type AnalyzedMeal } from "../llm/port.ts";
import { prepareAnalysis } from "./analysis.ts";
import { groundWhenOn } from "./ground.ts";
import { charge, checkCaps, refundGatewayRefusal, refusedOutcome, type JobCharge } from "./caps.ts";
import { applyCorrection, changeLine, dropOtherPendings, mergeCorrectionItems, redateMeal, sumTotals, toAnalysis } from "./meals.ts";
import { dayLedger, gatedVerdicts, judged } from "./day-ledger.ts";
import { afterCorrection, remember } from "./chat.ts";
import { COACH_HISTORY_LINES, ROUTER_RECENT_LINES, coachTurn, recentLines } from "./coach.ts";
import { eatenAt, once } from "./turns.ts";

// How long a proposed text meal stays confirmable is `config.pendingTtlMs` (`EAIT__BACKEND__PENDING_TTL_MINUTES`),
// read from deps at the point of use rather than frozen into a module constant here.

/** Days of history handed to the router as context, counting today. */
const CONTEXT_DAYS = 7;

/**
 * Is this message one of the options Calodex offered, rather than something the user wrote?
 *
 * Compared through `normalizePromptText` — the same sink the options were stored through — then
 * lower-cased, so case and stray whitespace do not decide it. A chip sends its option verbatim, so
 * this is exact-match on the designed path; a person who happens to TYPE "in oil" has answered the
 * question too, and gets the same reading.
 */
function isOneOf(text: string, options: readonly string[]): boolean {
  const key = (s: string) => normalizePromptText(s).toLowerCase();
  const said = key(text);
  return said !== "" && options.some((o) => key(o) === said);
}

/**
 * What the model may know when somebody other than the person wrote the prompt (#1180): its words go back
 * to them, and it repeats what it is asked to. No health or food-avoidance answer, and neither cap,
 * because each exists only for a declared condition. The meals and the week stay: an assistant reads those.
 */
function withoutHealth(profile: Profile, { satfat_g: _ldl, sodium_mg: _kidneys, ...targets }: FoodTargets): { profile: Profile; targets: FoodTargets } {
  return {
    profile: { ...profile, restrictions: [], medical_limitations: null, food_allergies: null, product_limitations: null },
    targets,
  };
}

export interface HandleTextInput {
  text: string;
  /**
   * The meal a correction or re-date applies to — or the proposal still standing, whose id IS the
   * meal's id the moment it is confirmed.
   *
   * Safe to accept from the client because every store read is user-scoped: naming someone else's
   * meal or proposal resolves to null rather than to their row, and the intents that need a focus
   * are refused when it is absent. Asserted by test.
   */
  focusMealId?: string;
  /**
   * Server-internal: true only when a meal-update job carries words typed in that meal's own
   * correction box. Never accepted from the messages contract, where the same `focusMealId` is
   * also chat's automatic focus.
   */
  focusMealNote?: boolean;
  /**
   * Server-internal: this turn may only PROPOSE a new meal (#1180). A connected assistant's words are
   * not the person's, so a reading that would change a logged meal at once, amend the offer standing
   * in the app or answer a question is `not-food`, and writes nothing. Charged like any read. The model is told
   * nothing of the person's health or chat, because the assistant reads its answer.
   */
  newMealOnly?: boolean;
  /** The phone's id for this turn, stored on the user line: a second request carrying it is answered from the first (#708). */
  clientId?: string;
  /** When the words were sent. A queued turn reads "yesterday" against the day it was typed. */
  capturedAt?: string;
  /** A queued job's run: its charge is written under `owner`'s lease, reused across attempts, and `lost()` ends it when the lease is gone. */
  job?: JobCharge;
  /** Server-internal: a row accepted before access, now being answered. Its user line is already in the thread. */
  held?: HeldMessage;
  /** The failed held line this send stands in for; deleted only with the write that keeps this turn's own line. */
  replacesLineId?: string;
}

export async function handleText(
  deps: EngineDeps,
  userId: string,
  input: HandleTextInput,
  /** The streamed route's line writer: `item` events as the analysis produces them (#70). */
  onEvent?: (event: PhotoEvent) => void,
): Promise<HandleTextResult> {
  return once(deps, userId, input.clientId, TEXT_MODEL_CALLS, (d) => textTurn(d, userId, input, onEvent));
}

export async function textTurn(
  deps: EngineDeps,
  userId: string,
  input: HandleTextInput,
  onEvent?: (event: PhotoEvent) => void,
): Promise<HandleTextResult> {
  const found = await deps.store.getProfile(userId);
  if (!found || found.onboarded_at === null) return { kind: "not-onboarded" };
  // Bound after the check, so the hoisted `route` below sees a `Profile` and never a null.
  const profile = found;

  const zone = deps.config.timezone;
  // The day the turn was TYPED, which a queued turn sent tomorrow is not (#708): "today" and
  // "yesterday" in its words mean that day. The caps and the charge are the day it is sent.
  const today = localDate(zone, eatenAt(input.capturedAt));
  const chargeDay = localDate(zone);

  const refusal = await checkCaps(deps, userId, chargeDay, "text", input.job?.analysisId != null);
  if (refusal) return refusal;
  const charged = await charge(deps, userId, chargeDay, "text", "photo", input.job);
  if (!("analysisId" in charged)) return charged;
  const { analysisId, fresh, onCost, onCall } = charged;

  const focus = input.focusMealId
    ? await deps.store.getMealVersioned(userId, input.focusMealId)
    : null;
  // A proposal is a meal that has not logged yet: its id is the id the meal is written under, so
  // a client naming it means this row — and when nothing was named, the offer still standing is
  // the plate "only half the bread" talks about (#1117). Both lookups refuse an expired row, so a
  // stale id degrades the same as none.
  let focusPending: PendingMeal | null = null;
  if (focus === null && input.newMealOnly !== true) {
    const standing = await deps.store.pendingsFor(userId);
    // A held turn's thread stops at its own line, so its automatic focus does too: only an offer
    // a HELD message before that line made is in its past. A live offer — even one standing newer —
    // belongs to a later turn and is never the plate this correction speaks about. Naming that live
    // offer is no focus at all; it never falls back to an older held one.
    const heldSourceSeq = async (pending: PendingMeal): Promise<number | null> => {
      if (input.held === undefined || pending.heldClientId == null) return null;
      const source = await deps.store.getHeldMessage(userId, pending.heldClientId);
      return source !== null && source.lineSeq < input.held.lineSeq ? source.lineSeq : null;
    };
    const named = input.focusMealId !== undefined
      ? await deps.store.getPending(userId, input.focusMealId)
      : null;
    focusPending = input.held === undefined
      ? named ?? standing.at(-1) ?? null
      : named !== null && (await heldSourceSeq(named)) !== null ? named : null;
    if (focusPending === null && input.held !== undefined && input.focusMealId === undefined) {
      let newestSeq = -1;
      for (const pending of standing) {
        const seq = await heldSourceSeq(pending);
        if (seq !== null && seq > newestSeq) {
          focusPending = pending;
          newestSeq = seq;
        }
      }
    }
  }
  const focusAnalysis: MealAnalysis | null = focus !== null
    ? toAnalysis(focus)
    : focusPending?.analysis ?? null;
  // The stored photos, for the correction call only — `routeText` decides where they go.
  /** A meal's stored originals as the model reads them (#4309). */
  const modelPhotos = async (mealId: string) =>
    (await modelCopy(deps, (await deps.store.getPhotos(userId, mealId)).map((p) => p.bytes))).images;

  const loadFocusImages = focus && (focus.photos ?? 0) > 0
    ? () => modelPhotos(focus.id)
    : undefined;

  const heldStillReleased = async (): Promise<boolean> => {
    if (input.held === undefined) return true;
    const current = await deps.store.getHeldMessage(userId, input.held.clientId);
    return current?.state === "released";
  };

  // The framing below is only ever attached to a turn that IS the answer, and the chips send an
  // option verbatim — so "is this message one of the options" is the whole test. Anything the user
  // typed themselves goes to the router exactly as it did before the question existed, which is
  // what stops "how much protein have I had today?" being read as a correction of their lunch
  // because a question happened to be standing on it.
  const answering = focus?.question && isOneOf(input.text, focus.question.options)
    ? focus.question
    : null;

  const todayRows = await deps.store.mealsForDate(userId, today);
  // `windowStart`, not `dateMinus`: it is the expression that MEANS a length, so `CONTEXT_DAYS`
  // days counting today. `dateMinus(today, CONTEXT_DAYS)` was one day wider than its own constant
  // said, and nothing tested the length — which is the whole of why it survived (#182). The router
  // and the coach now reason over the same seven days the sentence "this week" claims.
  const week = await deps.store.totalsSince(userId, windowStart(today, CONTEXT_DAYS));
  const { calories, targets } = (await dayLedger(deps, userId, profile, today))(today, sumTotals(todayRows));
  // Read ONCE for the turn: the router sees the tail, the coach the window. The message itself is
  // not in it — `keep` writes it after the turn — so neither has to skip it. `discussed` is the
  // meal the thread last showed, for the coach's "this meal" when no pin names one (#3309).
  const { lines: history, discussed: threadDiscussed, discussedMealId } = await recentLines(deps, userId, COACH_HISTORY_LINES,
    input.held === undefined ? {} : { beforeSeq: input.held.lineSeq });
  // `discussed` mapped back into `todayRows` — the index space the router's `mealIndex` speaks.
  const specCorrIndex = discussedMealId === null ? -1 : todayRows.findIndex((m) => m.id === discussedMealId);

  // The turn's own clock, for the latency the admin page reads — the same record the photo turn
  // writes (#70): receipt-to-first-call in `queue` (the caps and the day's rows live in it),
  // call-to-first-item, call-to-settled across every call the turn makes. Written ONCE.
  const receivedAt = Date.now();
  const clock = { calledAt: 0, firstItem: null as number | null };
  // The catalog grounding's own ms, summed over the branch's calls — most turns ground once, a
  // turn that grounds nothing reports null rather than zero (#602).
  let groundMs: number | null = null;
  const ground = async <T>(p: Promise<T>): Promise<T> => {
    const g0 = Date.now();
    try { return await p; } finally { groundMs = (groundMs ?? 0) + (Date.now() - g0); }
  };
  const reportTiming = () => void deps.store.recordTiming(userId, analysisId, {
    queue: Math.max(0, clock.calledAt - receivedAt),
    firstItem: clock.firstItem,
    total: Date.now() - clock.calledAt,
    ground: groundMs,
  }).then(
    (landed) => { if (!landed) console.error(`[eait] timing not recorded: analysis ${analysisId} is gone`); },
    (e: unknown) => { console.error(`[eait] timing not recorded: ${(e as Error)?.message ?? e}`); },
  );

  // The items of the analysis behind the routing call — the focused `text-meal`/`text-correction`
  // calls are the ones that can take tens of seconds (#70), and a streamed turn draws each row as
  // the model closes it rather than the whole card at the end. The routing decision itself never
  // streams: it is a decision, and the port forwards `onDelta` to the analysis calls only.
  const weighing = streamCopyFor(profile.lang).weighing;
  const onDelta = onEvent === undefined ? undefined : itemScanner((index, item) => {
    if (clock.firstItem === null) clock.firstItem = Date.now() - clock.calledAt;
    onEvent({ kind: "item", index, item, line: weighing });
  });

  let routed: Awaited<ReturnType<typeof deps.llm.routeText>>;
  try {
    clock.calledAt = Date.now();
    routed = await deps.llm.routeText({
      text: input.text, calories,
      ...(input.newMealOnly === true ? withoutHealth(profile, targets) : { profile, targets }),
      todayMeals: todayRows.map((m) => ({
        mealId: m.id, items: m.items, kcal: m.kcal, protein_g: m.protein_g,
        carbs_g: m.carbs_g, fat_g: m.fat_g, satfat_g: m.satfat_g, fiber_g: m.fiber_g, sugar_g: m.sugar_g, sodium_mg: m.sodium_mg,
      })),
      week,
      // The meal a `mealIndex` names, resolved where the rows live — the same analysis and photos
      // a named focus would have handed over (#1347).
      resolveMeal: async (index) => {
        const m = todayRows[index];
        if (!m) return null;
        return {
          analysis: toAnalysis(m),
          loadImages: async () => (m.photos ?? 0) > 0 ? modelPhotos(m.id) : [],
        };
      },
      ...(onDelta !== undefined ? { onDelta } : {}),
      ...(focusAnalysis ? { focusMeal: focusAnalysis } : {}),
      ...(input.focusMealNote === true ? { focusMealNote: true } : {}),
      ...(loadFocusImages ? { loadFocusImages } : {}),
      // A chip's words are two of them. "In oil" says nothing on its own, and without the question
      // beside it the router reads it as a new meal or as small talk.
      ...(answering ? { question: answering } : {}),
      ...(input.newMealOnly === true ? {} : { recent: history.slice(-ROUTER_RECENT_LINES) }),
      // The thread's meal counts beside today's: past midnight the day is empty, and "the rice was
      // 200 g" is still about the dinner above it (calodex#1244).
      mayCorrect: input.newMealOnly !== true && (todayRows.length > 0 || threadDiscussed !== null),
      // The meal a bare send most likely corrects: the one the thread last showed, when it is
      // still one of today's — the only rows the router's `mealIndex` can name. It lets the
      // correction call fire beside the router instead of after it (calodex#1258).
      ...(focusAnalysis === null && discussedMealId !== null && specCorrIndex >= 0
        ? { specCorrectionIndex: specCorrIndex } : {}),
      onCost, onCall,
    });
  } catch (e) {
    // Given back when the gateway refused before generating anything — the same rule as the photo
    // path, and the same `fresh` bound: a charge a dead attempt left stays on the ledger (#2679).
    const refunded = fresh && await refundGatewayRefusal(deps, userId, analysisId, e);
    console.error(`[eait] text routing failed: ${(e as Error).message}${refunded ? " (analysis refunded)" : ""}`);
    reportTiming();
    // Same rule as the photo path (ieat-app#3435): a refunded credit-class refusal is our side.
    return refusedOutcome(e, refunded);
  }

  // The model that wrote the answer, when there is one — the coach's.
  let answeredBy: string | null = null;
  // A failure's timing is data too — the coach's throw lands inside `route()` as the fallback or
  // as `analysis-failed`, so settled is settled whatever the branch; and a `route()` that threw
  // itself still wrote a charged row whose latency is the failure (#602).
  let result: Awaited<ReturnType<typeof route>>;
  try {
    result = await route();
  } finally {
    reportTiming();
  }
  // ONE QUESTION, ONE FRAMED TURN. Spent by the turn that was framed as its answer, whatever the
  // router made of it — a correction clears it through `editMeal` anyway, and every other intent
  // would otherwise leave the framing standing over the next message, and the one after that.
  // Housekeeping, so it can never fail the turn it rides on: that turn is already billed.
  if (answering && focus) {
    await deps.store.updateMeal(userId, focus.id, { question: null }).catch((e) => {
      console.error(`[eait] question clear failed: ${(e as Error)?.message ?? e}`);
    });
  }
  // ONE LIVE OFFER, and the server holds it (#69). A `proposed` turn settles which estimate stands:
  // every other live pending is retired here, because a screen that does not ask (Telegram) or a
  // cancel lost on the wire left the older offer's "Log it" able to log a second meal. The retired
  // offer's carrier line reads "Dropped it." — written BEFORE `keep` puts this turn's words in, so
  // the stored order pairs it with the line that made that offer rather than marking this turn's
  // line "Not logged". A FRESH proposal only: an amended or re-dated one keeps its offer's carrier
  // line, and a dropped line after it would read as that line's "No".
  if (result.kind === "proposed" && input.held === undefined) {
    const superseded = await dropOtherPendings(deps, userId, result.pendingId);
    if (superseded > 0 && result.pendingId !== focusPending?.id) {
      await remember(deps, userId, [{
        role: "assistant", kind: "text", speaker: "gabie", text: scriptedLine("dropped", profile.lang),
      }]);
    }
  }
  await keep(deps, userId, input.text, result, input.clientId ?? null, { intent: routed.intent, model: answeredBy, analysisId }, focus, focusPending, profile, input.held, input.replacesLineId);
  return result;

  async function route(): Promise<HandleTextResult> {
    if (input.newMealOnly === true && routed.intent !== "meal") return { kind: "not-food" };
    switch (routed.intent) {
      case "answer": {
        // The router said it is a question; the coach answers it, with the thread and the tools.
        try {
          // "This meal" is the pin when the client named one — a logged meal or the offer it
          // points at — else the card or live offer the thread last showed (#3309).
          const discussed = focus !== null || (focusPending !== null && focusPending.id === input.focusMealId)
            ? focusAnalysis
            : threadDiscussed;
          const answered = await coachTurn(deps, userId, { text: input.text, profile, discussed, todayRows, week, history, today, onCost, onCall });
          answeredBy = deps.config.llmChatModel;
          return answered;
        } catch (e) {
          // The router writes no sentence to fall back on: it computes nothing about the person's
          // day, and once showed a pending meal's 13 g of protein as all the day had left — 95 g was
          // really left (calodex#1220). A failed
          // coach is a failed turn — `analysis-failed`, the honest refusal — rather than a guess
          // shown as fact.
          console.error(`[eait] coach failed: ${(e as Error)?.message ?? e}`);
          return { kind: "analysis-failed" };
        }
      }

      case "meal": {
        // Confirm-first. The model just turned prose into numbers, and the user is the only one who
        // knows whether it understood them — so nothing is written until they say so. The prompt
        // NAMES the resolved date, which is the misparse guard for "yesterday" and friends.
        const date = dateMinus(today, routed.dayOffset);
        const pendingId = crypto.randomUUID();
        // The verdicts are DERIVED here, because the analyzer does not supply them and this result
        // does not pass through a store row that would. Attached before the pending is written so the
        // card the user confirms carries the same judgement as the card they were shown; the write
        // itself recomputes anyway, since the caps can move while a proposal sits.
        // A typed meal is rough by construction — the portions are a guess however
        // sure the model is of the dish — the card's low-confidence read uses this field.
        const { analysis: reconciled } = prepareAnalysis(
          (await ground(groundWhenOn(deps, "grounding.text", routed.analysis, profile.country))).analysis,
          { allowStatedTotal: false },
        );
        // The router's intent names food, but the analysis behind it may still answer otherwise —
        // or claim food while naming not one item of it (#248: the analyzer declining a vague
        // description with `items: []` at `isFood: true`). The first is the photo path's own
        // refusal; the second is a failed estimate. Refused before the pending is written, or a
        // confirm logs a 0kcal "Meal" whose every verdict reads on plan.
        if (!reconciled.isFood) return { kind: "not-food" };
        if (degenerateEstimate(reconciled)) {
          console.error(`[eait] refusing degenerate text meal estimate (${degenerateEstimateSummary(reconciled)})`);
          return { kind: "analysis-failed" };
        }
        const verdicts = await gatedVerdicts(deps, userId, reconciled, date);
        const analysis: MealAnalysis = {
          ...reconciled,
          confidence: "low",
          verdicts,
          // Same rule as the verdicts above: the score is computed HERE because the proposal the
          // card renders never passes through a store row that would attach it.
          healthScore: healthScore({ ...reconciled, verdicts }, profile.restrictions),
        };
        // A held line deleted while the model ran is a removed row by now: its turn may be paid
        // for, but no offer may answer a message that is gone. The write below is still guarded by
        // `writeHeldAnswer`; this read is only what keeps the common case from writing the pending
        // row at all, and a race with it is unwound when the answer write refuses.
        if (!(await heldStillReleased())) return { kind: "meal-changed" };
        // Every new proposal sweeps the expired ones: their words have no reason to stay. Housekeeping,
        // so it can never fail the turn it rides on — that turn is already billed.
        await deps.store.pruneExpiredPendings().catch((e) => {
          console.error(`[eait] pending sweep failed: ${(e as Error)?.message ?? e}`);
        });
        // ONE MOMENT, WRITTEN ONCE AND SENT (#367). The row is refused after it and the card stops
        // offering its button at it, so the two must be the same instant rather than two calls to
        // the clock a few milliseconds apart.
        const expiresAt = Date.now() + deps.config.pendingTtlMs;
        await deps.store.putPending({
          id: pendingId, userId, analysis, date, expiresAt,
          // Only a held turn keeps its typing instant into confirmation. An ordinary proposal is
          // live now: confirming it logs the meal at confirmation, however long the words waited.
          ...(input.held !== undefined ? { capturedAt: eatenAt(input.capturedAt).toISOString(), heldClientId: input.held.clientId } : {}),
        });
        return {
          kind: "proposed", pendingId, analysis, date, expiresAt: new Date(expiresAt).toISOString(),
          // The card's verdict words, in the account's language, composed where the verdict was.
          verdictInline: verdictInlineText(analysis.verdicts, profile.lang),
          verdictLabels: verdictLabels(analysis.verdicts, profile.lang),
        } satisfies MealProposed;
      }

      case "correction": {
        // The target is the focus meal, the live proposal — or, on a send that named none, the one
        // of today's meals the router's `mealIndex` resolved (#1347). A correction that lands on no
        // row is a refusal the screen can word, never an empty 200: the analysis is charged by now,
        // and a turn that renders nothing leaves the user charged with no idea why.
        const contextTarget = focus === null && routed.mealIndex !== undefined ? todayRows[routed.mealIndex] ?? null : null;
        if (!focus && !focusPending && !contextTarget) return { kind: "target-gone", on: "correction" };
        // No verdict repair needed on this branch: `applyCorrection` writes through `editMeal`, which
        // recomputes them from the stored row like every other write. The totals still need
        // reconciling — a correction is an analysis like any other. `removed_item_indexes` is
        // taken off first: it keys the merge below, and it is prompt-side — no stored row's
        // business.
        const { removed_item_indexes, ...modelPlate } = routed.analysis;
        const { analysis: reconciled } = prepareAnalysis((await ground(groundWhenOn(deps, "grounding.text", modelPlate, profile.country))).analysis);
        // The same gate a fresh meal takes (#248): a correction that comes back not-food or with no
        // items is a failed estimate, and writing it would zero the meal it claims to fix. The
        // target's stored items go in as `kept`: a row matched to one is exempt from the
        // impossibility checks — a stored claim is the person's own arithmetic (calodex#1213).
        const kept = focus?.items ?? focusPending?.analysis.items ?? contextTarget?.items ?? [];
        if (!reconciled.isFood || degenerateEstimate(reconciled, kept)) {
          if (reconciled.isFood) console.error(`[eait] refusing degenerate text correction estimate (${degenerateEstimateSummary(reconciled)})`);
          return { kind: "analysis-failed" };
        }
        // The answer is trusted to CHANGE items, never to remove them (calodex#1224): merged back
        // against the plate it was computed over, `from_index` keying each returned row to a logged
        // one and `removed_item_indexes` the only list allowed to drop one — then re-reconciled,
        // because the kept items move the totals.
        const corrected = (stored: Pick<MealAnalysis, "items" | "kcal" | "satfat_g" | "fiber_g" | "sugar_g" | "sodium_mg">): AnalyzedMeal => {
          const { analysis } = prepareAnalysis({ ...reconciled, items: mergeCorrectionItems(stored.items, reconciled.items, removed_item_indexes) });
          // A kept item's micros are the STORED ones; the answer's own figures describe only the
          // plate it returned. The stored figure scaled by the kcal move is the estimate
          // `editMeal` makes of an items-only patch — the partial answer's never stands in.
          if (!analysis.items.some((it) => stored.items.includes(it))) return analysis;
          const f = stored.kcal > 0 ? analysis.kcal / stored.kcal : 1;
          const scale = (n: number) => Math.round(n * f * 10) / 10;
          return { ...analysis, satfat_g: scale(stored.satfat_g), fiber_g: scale(stored.fiber_g), sugar_g: scale(stored.sugar_g), sodium_mg: scale(stored.sodium_mg) };
        };
        if (focus === null && contextTarget !== null) {
          // The router picked this meal from the list read at turn start, so the correction was
          // computed from THAT snapshot (#2695). Read it again with its version: if the numbers moved
          // during the model call the correction is refused, otherwise the write is held to the
          // version just read.
          const fresh = await deps.store.getMealVersioned(userId, contextTarget.id);
          if (!fresh) return { kind: "target-gone", on: "correction" };
          if (!sameNumbers(fresh, contextTarget)) return { kind: "meal-changed" };
          if (!(await heldStillReleased())) return { kind: "meal-changed" };
          return applyCorrection(deps, userId, fresh.id, corrected(fresh), fresh.version);
        }
        if (focus !== null) {
          // The version the focus was READ at: the model call between that read and the write is
          // the window a PATCH can land in (#2695), so the write must be held to it.
          if (!(await heldStillReleased())) return { kind: "meal-changed" };
          return applyCorrection(deps, userId, focus.id, corrected(focus), focus.version);
        }
        if (!(await heldStillReleased())) return { kind: "meal-changed" };
        return amendPending(deps, userId, focusPending!, corrected(focusPending!.analysis), profile, heldStillReleased);
      }

      case "redate": {
        if (!focus && !focusPending) return { kind: "target-gone", on: "redate" };
        // The ONE sanctioned way a meal's date changes, shared with `POST /v1/meals/:id/redate`:
        // an offset against the day the turn was TYPED — a queued turn sent tomorrow still means
        // its own "yesterday". Macros untouched; a manual edit cannot reach this field at all.
        if (focus !== null) {
          if (!(await heldStillReleased())) return { kind: "meal-changed" };
          return redateMeal(deps, userId, focus.id, routed.dayOffset, { at: eatenAt(input.capturedAt) });
        }
        // Same move on an offer still standing: the pending's day shifts, nothing else. Settled
        // mid-turn, the row's meal carries the correction the way `amendPending`'s race does.
        const date = dateMinus(today, clampDayOffset(routed.dayOffset));
        // A column write (#2695): the turn's own read of the offer may predate an amend, and
        // writing that read back whole would undo the correction.
        if (!(await heldStillReleased())) return { kind: "meal-changed" };
        if (await deps.store.setPendingDate(userId, focusPending!.id, date)) {
          const now = (await deps.store.getPending(userId, focusPending!.id)) ?? { ...focusPending!, date };
          // Verdicts recomputed, never the stored ones: the card must describe today's targets.
          const verdicts = await gatedVerdicts(deps, userId, now.analysis, now.date);
          return {
            kind: "proposed", pendingId: now.id,
            analysis: { ...now.analysis, verdicts, healthScore: healthScore({ ...now.analysis, verdicts }, profile.restrictions) },
            date: now.date,
            expiresAt: new Date(now.expiresAt).toISOString(),
            verdictInline: verdictInlineText(verdicts, profile.lang),
            verdictLabels: verdictLabels(verdicts, profile.lang),
          } satisfies MealProposed;
        }
        const meal = await deps.store.getMeal(userId, focusPending!.id);
        if (meal === null) return { kind: "target-gone", on: "redate" };
        if (!(await heldStillReleased())) return { kind: "meal-changed" };
        return redateMeal(deps, userId, meal.id, routed.dayOffset, { at: eatenAt(input.capturedAt) });
      }
    }
  }
}

/** Whether two reads of one meal carry the same numbers: what a correction is computed from. */
function sameNumbers(a: MealRecord, b: MealRecord): boolean {
  return a.kcal === b.kcal && a.protein_g === b.protein_g && a.carbs_g === b.carbs_g && a.fat_g === b.fat_g &&
    JSON.stringify(a.items) === JSON.stringify(b.items);
}

/**
 * The "Wrong? Just say so" turn on an offer still standing (#1117): the pending is rewritten with
 * the corrected analysis and re-proposed under its own id — the card keeps its place, the meal it
 * is confirmed into keeps the id, and the one confirm still lands once. The verdicts and score are
 * recomputed here exactly as a fresh proposal computes them, because the analyzer never supplies
 * them and this result never passes through a store row that would.
 */
async function amendPending(
  deps: EngineDeps, userId: string, held: PendingMeal, reconciled: AnalyzedMeal, profile: Profile,
  heldStillReleased: () => Promise<boolean>,
): Promise<HandleTextResult> {
  const verdicts = await gatedVerdicts(deps, userId, reconciled, held.date);
  const analysis: MealAnalysis = {
    ...reconciled,
    confidence: "low",
    verdicts,
    healthScore: healthScore({ ...reconciled, verdicts }, profile.restrictions),
  };
  // A corrected offer is a new offer — its clock starts over, like the first one's did.
  const expiresAt = Date.now() + deps.config.pendingTtlMs;
  if (!(await deps.store.updatePending(userId, { ...held, analysis, expiresAt }))) {
    // The offer settled while the turn ran: confirmed — and the meal carrying its id still owns
    // the correction — or expired or cancelled, which is the gone it honestly is.
    const meal = await deps.store.getMeal(userId, held.id);
    if (meal === null) return { kind: "target-gone", on: "correction" };
    if (!(await heldStillReleased())) return { kind: "meal-changed" };
    // Pinned to 0: the confirm's insert created the meal at version 0, and a manual edit since
    // moved it, which makes this correction stale (#2695).
    return applyCorrection(deps, userId, held.id, reconciled, 0);
  }
  // The day is whatever the row holds NOW: `updatePending` never writes it, so a redate that landed
  // while this turn ran stands (#2695).
  const date = (await deps.store.getPending(userId, held.id))?.date ?? held.date;
  return {
    kind: "proposed", pendingId: held.id, analysis, date,
    expiresAt: new Date(expiresAt).toISOString(),
    verdictInline: verdictInlineText(analysis.verdicts, profile.lang),
    verdictLabels: verdictLabels(analysis.verdicts, profile.lang),
  } satisfies MealProposed;
}

/**
 * What of this turn goes in the thread. The user's words (the turn happened); the answer as text; a
 * correction or re-date as the meal it changed (`editMeal` does not write for the chat path — the
 * words must come first). A proposal writes the words and nothing else: it is not a meal until
 * confirmed, and `confirmPendingMeal` keeps the card then.
 *
 * A held turn is different in one way only: its user line was written when the message was accepted.
 * The same lines are built here, then the assistant half goes into the positions reserved behind
 * that line and the line itself is patched, rather than a second copy being appended.
 */
async function keep(
  deps: EngineDeps, userId: string, text: string, result: HandleTextResult, clientId: string | null,
  // #486: the router's decision rides on the words it read, the model on the words it wrote.
  // #525: and the words name the analysis that paid for the turn.
  how: { intent: ChatIntent; model: string | null; analysisId: string },
  // The focus meal as it stood BEFORE this turn — the change line's "before" (#119) — the pending
  // the turn amended (so its line does not steal the offer's carrier line), and the profile for
  // its language and declared restrictions.
  before: MealRecord | null, amended: PendingMeal | null, profile: Profile,
  held?: HeldMessage, replacesLineId?: string,
): Promise<void> {
  const patch = {
    pendingId: result.kind === "proposed" && result.pendingId !== amended?.id ? result.pendingId : null,
    mealId: result.kind === "updated" || result.kind === "redated" ? result.mealId : null,
    intent: how.intent,
    analysisId: how.analysisId,
  };
  const build = async (includeUser: boolean) => {
    // The words go in when they are said, so a turn taken while a proposal sits lands after them.
    // The MEAL is not written until confirmed; `confirmPendingMeal` keeps the card then.
    let supersede: string | undefined;
    const userLine: ChatAppend = {
      role: "user", kind: "text", text, clientId, intent: how.intent, analysisId: how.analysisId,
      // A proposal's line names its proposal; the meal takes that id when confirmed. An AMENDED
      // proposal's line names nothing — the id already has its carrier line, and a second one
      // would hand the correction's words to the meal screen as the meal's caption.
      pendingId: patch.pendingId,
      mealId: patch.mealId,
    };
    const lines: ChatAppend[] = includeUser ? [userLine] : [];
    if (result.kind === "answered") {
      lines.push({ role: "assistant", kind: "text", text: result.text, speaker: result.speaker ?? null, model: how.model });
    } else if (result.kind === "updated" || result.kind === "redated") {
      // #1752: a re-date keeps its card; a correction writes none — the meal's own card updates in place.
      if (result.kind === "redated") lines.push({ role: "assistant", kind: "meal", mealId: result.mealId, event: result.kind, speaker: "gabie" });
      // #119: the ONE computed line — the coach's — names the change and what the verdicts did. A
      // correction always carried a focus meal; `before` being null is the target-gone case,
      // which returned before this thunk.
      if (result.kind === "updated" && before !== null) {
        const meal = await deps.store.getMeal(userId, result.mealId);
        // calodex_app#4630: a correction that moves nothing computes a null change line, and the
        // cap lines can have nothing to add — the turn then kept the user's words and answered
        // silence, which is how the nuggets correction ended a trial. The turn always answers:
        // the fallback says the numbers did not move and asks what is off. `line` carries the
        // same sentence, because the type promises the screen the SAME line the thread holds.
        const computed = meal ? changeLine((await judged(deps, userId, [before]))[0]!, meal, profile) : null;
        const line = meal !== null && computed === null ? scriptedLine("correction-no-change", profile.lang) : computed;
        result.line = line;
        if (meal) { const after = await afterCorrection(deps, userId, meal, result.totals, line); lines.push(...after.lines); supersede = after.supersede; }
      }
    }
    return { lines, supersede };
  };

  // A refusal never was a turn, and `meal-changed` is one: a correction that lost to another write
  // wrote nothing, so no line is kept. A correction whose meal is gone changed nothing either, and
  // the app says so in a notice that is not a line.
  // An answer that came back empty is no turn: a sentence with nothing in it is not kept.
  // `keepsALine` is shared: the app's in-flight bubble waits on exactly these lines (#3076).
  if (!keepsALine(result)) {
    // A held message whose turn kept no line is FAILED, never answered: nothing stands in the
    // thread for "answered" to mean, and the words may not vanish. That covers a refusal (access
    // gone again between the release and the run), a race the correction lost, a target deleted
    // mid-turn and an answer that came back empty, beside the provider's own two failures.
    if (held !== undefined) {
      await deps.store.settleHeldMessage(userId, held.clientId, "failed")
        .catch((e: unknown) => console.error(`[eait] held message not settled: ${(e as Error)?.message ?? e}`));
    }
    return;
  }

  if (held !== undefined) {
    let written = false;
    try {
      const built = await build(false);
      if (built.supersede) await deps.store.deleteMealComments(userId, built.supersede);
      written = await deps.store.writeHeldAnswer(userId, held.clientId, patch, built.lines);
    } catch (e) {
      console.error(`[eait] held answer not written: ${(e as Error)?.message ?? e}`);
    }
    // `writeHeldAnswer` settles `released → answered` inside its own write; what is left here is
    // only the turn whose lines never landed.
    if (!written) {
      // The proposal went in before the answer write so a crash never leaves a carrier line naming
      // no row. When the carrier line is what refuses — above all because the user deleted it —
      // that row must not survive as an offer with no message behind it. An amended or re-dated
      // offer already has its own carrier line, so it is not this turn's row to drop.
      if (result.kind === "proposed" && result.pendingId !== amended?.id) {
        await deps.store.dropPending(userId, result.pendingId)
          .catch((e: unknown) => console.error(`[eait] held proposal not dropped: ${(e as Error)?.message ?? e}`));
      }
      await deps.store.settleHeldMessage(userId, held.clientId, "failed")
        .catch((e: unknown) => console.error(`[eait] held message not settled: ${(e as Error)?.message ?? e}`));
    }
    return;
  }

  await remember(deps, userId, async () => ({ ...(await build(true)), replaceFailedLineId: replacesLineId }));
}
