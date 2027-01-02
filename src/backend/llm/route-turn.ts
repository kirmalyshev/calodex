// What a typed message IS, and the analysis behind it: the rules both model ports follow
// (calodex_app#4899). A port brings only the call: `ask` runs one step on its provider.

import type { z } from "zod";
import type { MealAnalysis } from "@eait/shared";
import type { AnalyzedMeal, CorrectedMeal, RouteResult, RouteText } from "./port.ts";
import { clampDayOffset, degenerateEstimate, distinctCorrectionRows } from "./port.ts";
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
): Promise<RouteResult> {
  const text = buildRouteText({
    text: input.text, profile: input.profile, targets: input.targets,
    todayMeals: input.todayMeals, week: input.week,
    ...(input.focusMeal !== undefined ? { focusMeal: input.focusMeal } : {}),
    ...(input.focusMealNote === true ? { focusMealNote: true } : {}),
    ...(input.question !== undefined ? { question: input.question } : {}),
    ...(input.quoted !== undefined ? { quoted: input.quoted } : {}),
    ...(input.recent !== undefined ? { recent: input.recent } : {}),
  });
  // THE WHOLE TURN SHARES ONE DEADLINE, as `coach` does (#153): the routing call and the focused
  // analysis behind it are one wait on the phone.
  const deadline = Date.now() + timeoutMs;

  // THE MEAL ANALYSIS DOES NOT WAIT ON THE ROUTER (#70). The focused `text-meal` call needs
  // nothing the routing call produces — its inputs are the words, the profile and the day — so
  // on a turn with no focus meal it is fired NOW, in parallel, and awaited when the intent is
  // `meal`. Measured on the shipped provider: routing 3–9 s,
  // the analysis ~25 s, strictly sequential until this — a meal logged over chat waited on both
  // ends of a call that could have started at once. A question or a re-date is the price: one
  // analysis the intent never uses, aborted the moment the router says so (a few cents of a cent).
  //
  // Not with a focus meal: the parallel call would be the CORRECTION prompt, which attaches the
  // meal's stored photographs. calodex#1258 measured that sequential wait as the whole of a typed
  // correction's 28–40 s, so the correction call now joins the speculation below — and a question
  // asked over a meal in focus pays for one thrown-away call carrying the photos (see
  // `loadFocusImages`), the price of the wait it removes.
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
  const mealText = buildTextMealText({
    text: input.text, profile: input.profile, targets: input.targets, todayMeals: input.todayMeals,
    ...(input.quoted !== undefined ? { quoted: input.quoted } : {}),
  });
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

  // THE CORRECTION CALL JOINS THE SPECULATION (calodex#1258). Its whole input is known before the
  // router answers whenever the turn already names its target: the meal in focus, or
  // `specCorrectionIndex` — the engine's pick of the `todayMeals` row the thread is about. Prod's
  // `llm_calls` measured the sequential shape: ~4 s routing, then ~15 s correction strictly after
  // it — a typed correction paid both waits end to end. Fired beside the router it pays the longer
  // of the two; a router answer that does not take it aborts it, metered `unused` like the meal
  // speculation above. `mayCorrect === false` means the words cannot be one — the speculation
  // would only ever be thrown away. Its deltas are buffered like the meal speculation's.
  //
  // Its abort is its OWN, not the meal speculation's: it carries the meal's stored photos, so a
  // router answer that disagrees — another intent, another `mealIndex` — must stop its fetch the
  // moment the answer is in, not after the call the answer chose finishes.
  const specCorrAbort = new AbortController();
  const specCorrCutoff = input.signal === undefined
    ? specCorrAbort.signal
    : AbortSignal.any([specCorrAbort.signal, input.signal]);
  const specCorrBuffered: string[] = [];
  let specCorrConfirmed = false;
  const specCorrDelta = input.onDelta === undefined ? undefined
    : (d: string) => { if (specCorrConfirmed) input.onDelta!(d); else specCorrBuffered.push(d); };
  /** The speculation's resolved target — kept so a confirmed `mealIndex` never resolves the row twice. */
  const specTarget: Promise<{ analysis: MealAnalysis; loadImages?: (() => Promise<Uint8Array[]>) | undefined } | null> =
    input.mayCorrect === false
      ? Promise.resolve(null)
      : input.focusMeal !== undefined
        ? Promise.resolve({ analysis: input.focusMeal, loadImages: input.loadFocusImages })
        : input.specCorrectionIndex !== undefined && input.resolveMeal !== undefined
          ? input.resolveMeal(input.specCorrectionIndex)
          : Promise.resolve(null);
  const specCorr: Promise<{ analysis: CorrectedMeal; user: string; images: Uint8Array[] } | null> =
    specTarget.then(async (target) => {
      if (target === null || specCorrCutoff.aborted) return null;
      const images = target.loadImages === undefined ? [] : await target.loadImages();
      if (specCorrCutoff.aborted) return null;
      const user = buildTextCorrectionText({
        text: input.text, profile: input.profile, targets: input.targets,
        focusMeal: target.analysis,
        ...(input.question !== undefined ? { question: input.question } : {}),
        ...(input.quoted !== undefined ? { quoted: input.quoted } : {}),
        ...(images.length ? { photos: images.length } : {}),
      });
      const analysis = await ask({
        name: "text-correction", prompt: "text_correction", user, images,
        schema: CorrectionAnalysisSchema, deadline,
        onDelta: specCorrDelta, signal: specCorrCutoff,
        abortedStatus: () => specCorrCutoff.reason === speculationUnused ? "unused" : "aborted",
      });
      return { analysis, user, images };
    });
  specCorr.catch(() => {});

  let out: (Awaited<typeof routing> & { analysis?: AnalyzedMeal | undefined }) | undefined;
  try {
    out = await routing;
  } catch (e) {
    // The classifier failed, but the speculation it fired in parallel may already hold a whole
    // analysis — a meal the model read is kept, never dropped for the route's failure. First on
    // the `openai` dialect (calodex#1207), now everywhere: OpenRouter's router overran its own
    // 400-token bound and lost a typed meal the same way (calodex#1225). `isFood` says whether
    // there is one to keep: a question the meal prompt could not make food of still throws the
    // route's error. The deltas replay only on success — a turn that fails must not first stream
    // the items of a meal that does not exist.
    //
    // ONLY WHEN THE WORDS CANNOT BE A CORRECTION. Telling the two apart was the failed call's whole
    // job, and the meal prompt reads "the rice was 200 g" as a plate of rice: offered as new after
    // the rice was logged, it counts twice (calodex#1244). Otherwise the turn fails, visibly, and
    // the user sends it again.
    if (spec !== null && input.mayCorrect === false) {
      try {
        const analysis = await spec;
        if (analysis.isFood && !degenerateEstimate(analysis)) {
          specConfirmed = true;
          if (input.onDelta !== undefined) for (const d of specBuffered) input.onDelta(d);
          out = { intent: "meal", analysis };
        }
      } catch { /* the route's own error is the one that names the failure */ }
    }
    if (out === undefined) {
      specAbort.abort(speculationUnused);
      specCorrAbort.abort(speculationUnused);
      throw e;
    }
  }
  /** The spec is this branch's analysis: confirm it (replaying what streamed early) and await it. */
  const takeSpec = async () => {
    specConfirmed = true;
    if (input.onDelta !== undefined) for (const d of specBuffered) input.onDelta(d);
    return await spec!;
  };

  // The decision and the work are separate calls. The router only classifies: its schema has no
  // place for an analysis (calodex#1244), and the focused call asks for `MealAnalysisSchema` alone —
  // the shape the photo path gets right every time — which is what produces the numbers. A salvaged
  // speculation above is already that call's answer.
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
  // The speculation lives or dies on the router's answer alone: an answer it cannot serve —
  // another intent, a `mealIndex` naming another meal — stops its fetch NOW, before the call the
  // answer chose runs, not after it. A focus turn takes it whenever the intent is a correction.
  const specTaken = out.intent === "correction"
    && (input.focusMeal !== undefined || mealIndex === input.specCorrectionIndex);
  if (!specTaken) specCorrAbort.abort(speculationUnused);
  // The speculation's resolved row is reused when the router agrees with its guess — the row is
  // read once, not twice. When the speculation never resolved it (`mayCorrect` gated it off, or
  // the row was already gone) the serial resolve stands in for it, as before.
  const resolved = input.focusMeal === undefined && mealIndex !== undefined && input.resolveMeal !== undefined
    ? await (mealIndex === input.specCorrectionIndex ? specTarget : Promise.resolve(null))
      ?? await input.resolveMeal(mealIndex)
    : null;
  const correctionFocus = input.focusMeal ?? resolved?.analysis;
  // The gate is handed the stored items it answers over: a row matched to one — by `from_index`
  // or the merge's name match — is the person's own arithmetic and skips the impossibility
  // checks; only a row answering over nothing stored is judged on its numbers (calodex#1213).
  const kept = correctionFocus?.items ?? [];
  if (out.intent === "correction" && correctionFocus) {
    // A speculation aimed at THIS target is the call itself, in flight since the turn began —
    // confirm it BEFORE awaiting, so what streamed early replays at once and the rest passes
    // through live while the call is still out, exactly like `takeSpec` below. Its own failure
    // lands `null` here and the serial call below is the retry it earned — and what the failed
    // spec streamed stays streamed: a body that completed and failed the parse ends at depth 0,
    // so the serial call's document trips itemScanner's `{`-at-depth-0 reset and its rows
    // re-emit, the reset a schema retry already relies on. A spec cut MID-document leaves the
    // scanner mid-item and no reset can fire; the rows it drew stay until the answer lands —
    // the end state a mid-stream failure has always produced.
    specCorrConfirmed = specTaken;
    if (specTaken && input.onDelta !== undefined) for (const d of specCorrBuffered) input.onDelta(d);
    const specHit = specTaken ? await specCorr.catch(() => null) : null;
    // The stored photographs ride along as image parts, and ONLY here: the routing call above
    // runs on every text turn from a meal screen and must not pay for images. A meal with none
    // sends the plain string it always did.
    const images = specHit?.images
      ?? (input.loadFocusImages ? await input.loadFocusImages() : (await resolved?.loadImages?.() ?? []));
    const correction = specHit?.user ?? buildTextCorrectionText({
      text: input.text, profile: input.profile, targets: input.targets,
      focusMeal: correctionFocus,
      ...(input.question !== undefined ? { question: input.question } : {}),
      ...(input.quoted !== undefined ? { quoted: input.quoted } : {}),
      ...(images.length ? { photos: images.length } : {}),
    });
    const step = {
      name: "text-correction", prompt: "text_correction", images, schema: CorrectionAnalysisSchema, deadline,
      onDelta: input.onDelta, signal: input.signal,
    } as const;
    let analysis = specHit?.analysis ?? await ask({ ...step, user: correction });
    // One more draw on the degenerate answer — see the meal branch below.
    if (degenerateEstimate(analysis, kept, analysis.removed_item_indexes) ||
        (analysis.isFood && distinctCorrectionRows(analysis.items, kept, analysis.removed_item_indexes) === null)) {
      analysis = await ask({ ...step, user: correction + DEGENERATE_ESTIMATE_RETRY });
    }
    out = { ...out, analysis };
  } else if (out.intent === "meal" && !out.analysis) {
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
  // the CORRECTION prompt answers for itself all stop its fetch — what it generated so far was
  // already billed either way.
  if (!specConfirmed) specAbort.abort(speculationUnused);
  if (!specCorrConfirmed) specCorrAbort.abort(speculationUnused);

  // The one place a `RouteResult` is constructed. Every dayOffset-bearing branch clamps, and a
  // branch that claims something this call cannot do — a correction or a re-date with no focus
  // meal — degrades to `answer` rather than throwing: the coach reads the message and can ask
  // which meal was meant, which is a better reply than an exception.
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

  return { intent: "answer" } satisfies RouteResult;
}
