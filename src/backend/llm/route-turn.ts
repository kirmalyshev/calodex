// What a typed message IS, and the analysis behind it: the rules both model ports follow
// (calodex_app#4899). A port brings only the call: `ask` runs one step on its provider.

import type { z } from "zod";
import type { AnalyzedMeal, RouteResult, RouteText } from "./port.ts";
import { clampDayOffset, degenerateEstimate } from "./port.ts";
import {
  CorrectionAnalysisSchema, DEGENERATE_ESTIMATE_RETRY, MealAnalysisSchema, RouteSchema,
  buildRouteText, buildTextCorrectionText, buildTextMealText, type Prompts,
} from "./prompt.ts";

export interface RouteStep<T> {
  /** The call's name on the metrics row and in the errors. */
  name: "route" | "text-meal" | "text-correction";
  prompt: "route" | "text_meal" | "text_correction";
  user: string;
  images: Uint8Array[];
  schema: z.ZodType<T>;
  /** The whole turn's, shared by its steps. */
  deadline: number;
  onDelta?: ((text: string) => void) | undefined;
  signal?: AbortSignal | undefined;
  /** What an aborted call is metered as. */
  abortedStatus?: (() => string) | undefined;
}
export type AskRoute = <T>(step: RouteStep<T>) => Promise<T>;

export async function routeTurn(
  input: Parameters<RouteText>[0], P: Prompts, ask: AskRoute, timeoutMs: number,
  /**
   * `specOnRouteFailure`: keep the speculative analysis when the routing call fails and it
   * already found food — the `openai` dialect's trade (calodex#1207), where a small local model
   * can overrun the route call's bound while the meal prompt it fired in parallel succeeds.
   * A speculation that found NO food is the same salvage in the other direction (calodex#1212):
   * the turn reads as a question and goes to the coach instead of dying with the router.
   * OpenRouter leaves it off: its router is reliable, and a silent salvage could hide its failure.
   */
  opts: { specOnRouteFailure?: boolean } = {},
): Promise<RouteResult> {
  const text = buildRouteText({
    text: input.text, profile: input.profile, targets: input.targets,
    todayMeals: input.todayMeals, week: input.week,
    ...(input.focusMeal !== undefined ? { focusMeal: input.focusMeal } : {}),
    ...(input.focusMealNote === true ? { focusMealNote: true } : {}),
    ...(input.question !== undefined ? { question: input.question } : {}),
    ...(input.recent !== undefined ? { recent: input.recent } : {}),
  });
  // THE WHOLE TURN SHARES ONE DEADLINE, as `coach` does (#153): the routing call and the focused
  // analysis behind it are one wait on the phone.
  const deadline = Date.now() + timeoutMs;

  // THE MEAL ANALYSIS DOES NOT WAIT ON THE ROUTER (#70). The focused `text-meal` call needs
  // nothing the routing call produces — its inputs are the words, the profile and the day — so
  // on a turn with no focus meal it is fired NOW, in parallel, and awaited when the intent is
  // `meal` and the router did not do the work. Measured on the shipped provider: routing 3–9 s,
  // the analysis ~25 s, strictly sequential until this — a meal logged over chat waited on both
  // ends of a call that could have started at once. A question or a re-date is the price: one
  // analysis the intent never uses, aborted the moment the router says so (a few cents of a cent).
  //
  // Not with a focus meal: the parallel call would be the CORRECTION prompt, which attaches the
  // meal's stored photographs — and a question asked over a meal in focus must not read a row of
  // them, let alone pay to send them (see `loadFocusImages`). Those turns stay sequential.
  //
  // Its deltas are BUFFERED until the router confirms the intent: an `answer` turn must not
  // stream the items of a meal that does not exist. On confirm they replay in order and the
  // rest pass through live.
  const specAbort = new AbortController();
  // The abort reason, not the controller's state, says WHY the speculation ended: the turn's
  // outer cutoff aborts the combined signal first, while a router answer the analysis does not
  // serve aborts it with this sentinel (#4532).
  const speculationUnused = new Error("speculative analysis unused");
  const specCutoff = input.signal === undefined
    ? specAbort.signal
    : AbortSignal.any([specAbort.signal, input.signal]);
  const specBuffered: string[] = [];
  let specConfirmed = false;
  const specDelta = input.onDelta === undefined ? undefined
    : (d: string) => { if (specConfirmed) input.onDelta!(d); else specBuffered.push(d); };
  const routing = ask({ name: "route", prompt: "route", user: text, images: [], schema: RouteSchema, deadline, signal: input.signal });
  const mealText = buildTextMealText({ text: input.text, profile: input.profile, targets: input.targets, todayMeals: input.todayMeals });
  const meal = { name: "text-meal", prompt: "text_meal", images: [] as Uint8Array[], schema: MealAnalysisSchema, deadline } as const;
  const spec = input.focusMeal === undefined
    ? ask({
      ...meal, user: mealText, onDelta: specDelta, signal: specCutoff,
      // A deliberate discard is not a failed analysis (#4532): the sentinel's reason meters the
      // row as unused; the turn's own cutoff still meters it as aborted.
      abortedStatus: () => specCutoff.reason === speculationUnused ? "unused" : "aborted",
    })
    : null;
  // Settled either way: an intent that does not use it must not leave a rejection unlistened.
  spec?.catch(() => {});

  let out: (Omit<Awaited<typeof routing>, "analysis"> & { analysis?: AnalyzedMeal | undefined }) | undefined;
  try {
    out = await routing;
  } catch (e) {
    // The classifier failed, but the speculation it fired in parallel may already hold a whole
    // analysis — the opted-in port keeps that meal rather than drop it for the route's failure
    // (calodex#1207). `isFood` says whether there is one to keep: a question the meal prompt
    // could not make food of still throws the route's error. The deltas replay only on success —
    // a turn that fails must not first stream the items of a meal that does not exist.
    if (spec !== null && opts.specOnRouteFailure === true) {
      try {
        const analysis = await spec;
        if (analysis.isFood && !degenerateEstimate(analysis)) {
          specConfirmed = true;
          if (input.onDelta !== undefined) for (const d of specBuffered) input.onDelta(d);
          out = { intent: "meal", analysis };
        } else if (!analysis.isFood) {
          // The speculation is itself the classifier's evidence: the meal prompt read the same
          // words and found no food, so this was never a meal turn — a question or small talk.
          // An empty `answer` hands it to the coach, which answers it or fails honestly (calodex#1212):
          // `handleText` refuses only when the coach fails AND there is no text to fall back on.
          out = { intent: "answer", text: "" };
        }
      } catch { /* the route's own error is the one that names the failure */ }
    }
    if (out === undefined) {
      specAbort.abort(speculationUnused);
      throw e;
    }
  }
  /** The spec is this branch's analysis: confirm it (replaying what streamed early) and await it. */
  const takeSpec = async () => {
    specConfirmed = true;
    if (input.onDelta !== undefined) for (const d of specBuffered) input.onDelta(d);
    return await spec!;
  };

  // The decision and the work, separated — but only when the model made us.
  //
  // The router prompt asks for "a full analysis, same rules as a photo", and those rules live in
  // the ANALYSIS prompt, which this call never sees. grok-4.5 answers `intent: "meal"` with no analysis on
  // every food message, and keeps doing it when `complete()` feeds the validation error back. A
  // second call that asks ONLY for `MealAnalysisSchema` — the shape the photo path gets right
  // every time — is what actually produces the numbers.
  //
  // Deliberately not the default path: a router that supplies the analysis costs one call, and
  // this only spends a second one when the first came back without it — or with the degenerate
  // version of one (`isFood` true, not one item), which the same focused call replaces (#248).
  //
  // A CORRECTION GETS ITS OWN PROMPT, and the difference is not cosmetic. The meal prompt carries
  // the user's message and nothing else, so a chip's "In oil" analysed as a meal is a plate
  // consisting of one serving of oil — which `applyCorrection` then writes over the food they
  // actually ate. The correction prompt is handed the plate and the standing question instead.
  // With no focus meal there is nothing to correct, the switch below degrades to `answer`
  // whatever comes back, and buying an analysis first is buying one to throw away.
  // A correction's target: the meal in focus, or the one of today's meals the router's
  // `mealIndex` names (#1347 — a chat send that names no meal). `resolveMeal` hands the resolved
  // row's analysis and stored photos to the same correction call the focus path makes.
  const mealIndex = typeof out.mealIndex === "number" && Number.isInteger(out.mealIndex) && out.mealIndex >= 0 && out.mealIndex < input.todayMeals.length
    ? out.mealIndex : undefined;
  const resolved = input.focusMeal === undefined && mealIndex !== undefined && input.resolveMeal !== undefined
    ? await input.resolveMeal(mealIndex) : null;
  const correctionFocus = input.focusMeal ?? resolved?.analysis;
  if (out.intent === "correction" && (!out.analysis || degenerateEstimate(out.analysis)) && correctionFocus) {
    // The stored photographs ride along as image parts, and ONLY here: the routing call above
    // runs on every text turn from a meal screen and must not pay for images. A meal with none
    // sends the plain string it always did.
    const images = input.loadFocusImages ? await input.loadFocusImages() : (await resolved?.loadImages() ?? []);
    const correction = buildTextCorrectionText({
      text: input.text, profile: input.profile, targets: input.targets,
      focusMeal: correctionFocus,
      ...(input.question !== undefined ? { question: input.question } : {}),
      ...(images.length ? { photos: images.length } : {}),
    });
    const step = {
      name: "text-correction", prompt: "text_correction", images, schema: CorrectionAnalysisSchema, deadline,
      onDelta: input.onDelta, signal: input.signal,
    } as const;
    let analysis = await ask({ ...step, user: correction });
    // One more draw on the degenerate answer — see the meal branch below.
    if (degenerateEstimate(analysis)) {
      analysis = await ask({ ...step, user: correction + DEGENERATE_ESTIMATE_RETRY });
    }
    out = { ...out, analysis };
  } else if (out.intent === "meal" && (!out.analysis || degenerateEstimate(out.analysis))) {
    const again = { ...meal, onDelta: input.onDelta, signal: input.signal };
    // `spec` IS this call, already in flight since the turn began — null only when a focus meal
    // was present, whose speculation is the correction prompt and not this one.
    let analysis = spec !== null ? await takeSpec() : await ask({ ...again, user: mealText });
    // The degenerate answer to a description it will not itemise is `isFood` with NOT ONE ITEM
    // (#248): schema-valid, and refusing it hands the user a failure over a real meal. One more
    // draw — with the emptiness named in the prompt this time — lands the items; a second empty
    // is still refused by the caller, never retried forever.
    if (degenerateEstimate(analysis)) {
      analysis = await ask({ ...again, user: mealText + DEGENERATE_ESTIMATE_RETRY });
    }
    out = { ...out, analysis };
  }
  // The speculation the intent did not take is done here: a question, a re-date, a correction
  // the CORRECTION prompt answers for itself, and a router that supplied the analysis all stop
  // its fetch — what it generated so far was already billed either way.
  if (!specConfirmed) specAbort.abort(speculationUnused);

  // The one place a `RouteResult` is constructed. Every dayOffset-bearing branch clamps, and a
  // branch that claims something this call cannot do — a correction or a re-date with no focus
  // meal — degrades to `answer` rather than throwing, because the model usually explains itself
  // in `text` and an exception is a worse reply than that explanation.
  //
  // An EMPTY `text` on an `answer` is passed through, not refused here. It used to be refused,
  // because the router's sentence was the reply and an empty one reached the phone as a blank
  // bubble. The reply is the coach's now, and the router's sentence is only its fallback — so the
  // decision "is there anything to say" belongs to `handleText`, which has the coach's answer in
  // hand: it refuses with `analysis-failed` only when the coach failed AND this text is empty.
  // A small router model answers `answer` with no text often enough that refusing here would
  // take the coach down with it.
  switch (out.intent) {
    case "meal":
      if (!out.analysis) break;
      return { intent: "meal", analysis: out.analysis, dayOffset: clampDayOffset(out.dayOffset) };
    case "correction":
      if (!out.analysis || (input.focusMeal === undefined && (mealIndex === undefined || resolved === null))) break;
      return { intent: "correction", analysis: out.analysis, ...(input.focusMeal === undefined ? { mealIndex: mealIndex! } : {}) };
    case "redate":
      if (!input.focusMeal) break;
      return { intent: "redate", dayOffset: clampDayOffset(out.dayOffset) };
    case "answer":
      break;
  }

  return { intent: "answer", text: (out.text ?? "").trim() } satisfies RouteResult;
}
