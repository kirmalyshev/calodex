// A canned analyzer. Powers `--demo` and gives the engine tests something to bind to.
//
// It is deliberately NOT random: the same input produces the same numbers, so a screenshot taken
// today matches one taken next week and a failing test fails the same way twice. It also never
// pretends to be accurate — the notes say what it is, because a demo that looks like a real
// estimate is a demo someone eventually screenshots as evidence the product works.

import { dateMinus } from "@eait/shared";
import { toLean, widen } from "./lean.ts";
import type { AnalyzedMeal, AnalyzePhoto, Coach, LlmPorts, OnCall, RouteText } from "./port.ts";
import { clampDayOffset } from "./port.ts";
import { storedPhotoRead, storedTextRead } from "./stored-reads.ts";

/** Stable small integer from a string — the seed for every canned number below. */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

const PLATES = [
  { name: "Grilled chicken breast", name_en: "chicken breast", grams: 180, per100: 165, p: 31, c: 0, f: 3.6 },
  { name: "Basmati rice", name_en: "white rice, cooked", grams: 200, per100: 130, p: 2.7, c: 28, f: 0.3 },
  { name: "Mixed salad with olive oil", name_en: "green salad with dressing", grams: 120, per100: 90, p: 1.5, c: 4, f: 8 },
  { name: "Scrambled eggs", name_en: "scrambled eggs", grams: 150, per100: 149, p: 10, c: 1.6, f: 11 },
  { name: "Sourdough toast", name_en: "sourdough bread", grams: 70, per100: 260, p: 9, c: 48, f: 2 },
  { name: "Greek yoghurt", name_en: "greek yoghurt, plain", grams: 170, per100: 59, p: 10, c: 3.6, f: 0.4 },
];

/**
 * Fat the cook used, as its own row.
 *
 * The prompt now tells the real analyzer to list what it infers from sheen or dressing rather than
 * fold it into another item's numbers, so the canned one does the same. A fake may be poorer than
 * the real thing; it may not answer a different shape, or the row nothing renders is the row nothing
 * ever notices.
 */
const COOKING_FAT = {
  name: "Olive oil (cooking)", name_en: "cooking oil", grams: 10, per100: 884, p: 0, c: 0, f: 100,
  role: "cooking-fat",
} as const;

function plateFor(seed: number): AnalyzedMeal {
  const count = 2 + (seed % 2);
  // The stride must not wrap onto itself within `count` steps: `i * 3` over six plates put i=0 and
  // i=2 on the same entry, so every three-item meal was [X, Y, X] — the duplicated row in every
  // screenshot this repo has ever taken. A test pins the distinctness rather than the stride.
  const items: ((typeof PLATES)[number] | typeof COOKING_FAT)[] =
    Array.from({ length: count }, (_, i) => PLATES[(seed + i * 2) % PLATES.length]!);
  // Every fourth plate was cooked in something. Pushed BEFORE the sums, so the totals still describe
  // the items — the thing `prepareAnalysis` checks.
  if (seed % 4 === 0) items.push(COOKING_FAT);
  const scaled = items.map((it) => ({
    name: it.name,
    name_en: it.name_en,
    grams: it.grams,
    ...("role" in it ? { role: it.role } : {}),
    kcal: Math.round((it.per100 * it.grams) / 100),
    protein_g: Math.round((it.p * it.grams) / 100 * 10) / 10,
    carbs_g: Math.round((it.c * it.grams) / 100 * 10) / 10,
    fat_g: Math.round((it.f * it.grams) / 100 * 10) / 10,
    kcal_per_100g: it.per100,
  }));
  const sum = (k: "kcal" | "protein_g" | "carbs_g" | "fat_g") =>
    Math.round(scaled.reduce((n, it) => n + it[k], 0) * 10) / 10;

  const kcal = sum("kcal");
  return {
    isFood: true,
    // What it says it measured against — null on one plate in five, because "nothing in the frame
    // gave me a reference" is an answer the real analyzer is told to give and the app has to survive.
    scale: seed % 5 === 2 ? null : { reference: "dinner plate", plate_diameter_cm: 27 },
    items: scaled,
    kcal,
    protein_g: sum("protein_g"),
    carbs_g: sum("carbs_g"),
    fat_g: sum("fat_g"),
    satfat_g: Math.round(sum("fat_g") * 0.3 * 10) / 10,
    fiber_g: Math.round(kcal / 200),
    sugar_g: Math.round(sum("carbs_g") * 0.15 * 10) / 10,
    sodium_mg: 300 + (seed % 700),
    confidence: seed % 5 === 0 ? "low" : seed % 3 === 0 ? "medium" : "high",
    // The plate it is least sure of is the one worth a question — the same plate `logPhotoMeal`
    // would put one to a user about, which is what makes the chips reachable from `--demo` and
    // from the E2E suite. Keyed off the same fifth as the confidence above, and not separately:
    // a question on a plate the card calls confident is a question nothing would ever ask.
    ...(seed % 5 === 0
      ? { question: { text: "Was it cooked in oil, or dry?", options: ["In oil", "Dry"] } }
      : {}),
    notes: "Demo analyzer — these numbers are canned, not an estimate of a real photograph.",
  };
}

/** The caption that answers the rough plate with its oil question, whatever bytes the photo arrived as (#4309). */
const DEMO_OIL_CAPTION = "my lunch";

/**
 * The caption that makes this analyzer say there is no food in the picture.
 *
 * `not-food` is a real branch on both sides and nothing could reach either of them. `logPhotoMeal`
 * returns `{ kind: "not-food" }` before it charges anything, and the camera draws a panel from it
 * ("No food in that one") — while this analyzer answered `isFood: true` to every image ever handed
 * to it, so the whole path was dead code to every test and every demo.
 *
 * KEYED ON THE CAPTION BECAUSE THE CAPTION IS ALL THERE IS. This analyzer cannot see the picture —
 * it seeds from the caption and two byte counts — so the caption is the only channel a test has for
 * saying "there is no food in this one", and `routeText` below already branches on what the user
 * wrote for the same reason. The real analyzer reaches the same verdict by looking, which is the
 * difference between a fake that is POORER than the real thing and one that behaves differently:
 * the refusal, the uncharged cap and the panel are all the production ones.
 *
 * TYPED WORDS carrying it read as not food too: the engine refuses them where it refuses a real
 * not-food reading of a typed meal, which is also how a held line ends up failed.
 */
export const DEMO_NOT_FOOD = "no food in this one";

/**
 * A caption that holds the answer open: the pieces arrive 8 s apart instead of 150 ms (#305).
 *
 * The camera's pending state (the photos two to a row, Calodex's line and the empty card — #607) is
 * on screen only between Analyze and the card, about a second against this analyzer, and an
 * accessibility audit racing a one-second window is a flaky gate. The a11y walk types this caption
 * so the screen stays pending long enough to audit. Keyed on the caption for the reason
 * `DEMO_NOT_FOOD` is: it is the only channel a test has into a fake that cannot see the picture.
 */
export const DEMO_HOLD = "hold the plate";

/**
 * The caption that asks about GRAMS rather than oil (#148): "Was the rice about 250g?", and the
 * chips a grams correction rides on. Keyed on the caption for the reason `DEMO_NOT_FOOD` is — a
 * fake that cannot see the picture has only the words to branch on, and this is the question kind
 * whose chips carry a number rather than an either/or.
 */
export const DEMO_GRAMS_QUESTION = "about the grams";

/** The grams question itself — the least-certain item's name and its own grams, verbatim. */
const DEMO_GRAMS_Q = {
  text: "Was the rice about 250g?",
  options: ["Yes, about that", "Half that", "More like 400g"],
};

/** The beat between the pieces `analyzePhoto` writes, for this caption. */
export function demoPieceDelayMs(caption: string | undefined): number {
  return (caption ?? "").toLowerCase().includes(DEMO_HOLD) ? 8_000 : 150;
}

/**
 * The label scan, canned (ieat-app#2087): one serving, one item. The caption is the only channel
 * into a fake that cannot see the picture, so "unreadable" in it is a frame with no legible label.
 */
export const DEMO_UNREADABLE_LABEL = "unreadable";
/** A caption naming a nutrition label is read as one without the flag: the web's auto-detect path. */
export const DEMO_LABEL = "nutrition label";
function labelRead(caption: string): AnalyzedMeal {
  if (caption.includes(DEMO_UNREADABLE_LABEL)) return { ...nothingOnThePlate(), labelRead: "unreadable" };
  return {
    isFood: true,
    items: [{ name: "Granola bar", name_en: "Granola bar", grams: 40, kcal_per_100g: 475, kcal: 190, protein_g: 4, carbs_g: 26, fat_g: 8 }],
    kcal: 190, protein_g: 4, carbs_g: 26, fat_g: 8,
    satfat_g: 1.5, fiber_g: 2, sugar_g: 9, sodium_mg: 85,
    confidence: "high",
    notes: "Demo analyzer — read from a nutrition label.",
    labelRead: "read",
  };
}

/** Zero everything. What the real analyzer is told to return for an image with no food in it. */
function nothingOnThePlate(): AnalyzedMeal {
  return {
    isFood: false,
    items: [],
    kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0,
    satfat_g: 0, fiber_g: 0, sugar_g: 0, sodium_mg: 0,
    confidence: "high",
    notes: "Demo analyzer — no food in this image.",
  };
}

export function demoPorts(): LlmPorts {
  /**
   * The canned `onCall`, like the canned `onCost` beside it: one metrics row per port call, named
   * for the call the real transport would have made, so `--demo` writes the same shape of record
   * a billed turn does — poorer in every field, never different in kind (#602).
   */
  const called = (onCall: OnCall | undefined, call: string, images = 0, imageBytes = 0) => onCall?.({
    call, modelRequested: "demo", modelServed: "demo", provider: "demo",
    promptTokens: null, completionTokens: null, reasoningTokens: null, costUsd: 0,
    msFirstByte: 0, msFirstItem: null, msTotal: 0,
    status: "ok", attempt: 0, fallbackUsed: false, generationId: null,
    images, imageBytes, errorBody: null,
  });

  const analyzePhoto: AnalyzePhoto = async (input, onDelta) => {
    // A canned answer costs nothing and says so, once per call like the real ports, so `--demo`
    // and every engine test walk the same record (#484).
    input.onCost?.(0);
    called(input.onCall, "meal_analysis", input.images.length, input.images.reduce((n, b) => n + b.byteLength, 0));
    const caption = (input.caption ?? "").toLowerCase();
    const meal = input.label === true || (input.label !== false && caption.includes(DEMO_LABEL)) ? labelRead(caption) : storedPhotoRead(input.images, input.profile.lang) ?? (caption.includes(DEMO_NOT_FOOD)
      ? nothingOnThePlate()
      : caption.includes(DEMO_GRAMS_QUESTION)
        // The grams question, canned like the seeded oil one — the analyzer's only other shape the
        // rough card answers (#148). The low confidence rides with it: this canned plate is a rough
        // read, not a confident one.
        ? { ...plateFor(hash(caption + input.images.length + (input.images[0]?.byteLength ?? 0))),
            confidence: "low" as const, question: DEMO_GRAMS_Q }
        : caption.includes(DEMO_OIL_CAPTION)
          ? { ...plateFor(hash(caption)), confidence: "low" as const, question: { text: "Was it cooked in oil, or dry?", options: ["In oil", "Dry"] } }
          : plateFor(hash(caption + input.images.length + (input.images[0]?.byteLength ?? 0))));
    // `prompt.photo-lean` (#607): the canned port honours the same flag the real one does — it
    // streams the lean shape, so `--demo` walks the same item events, and answers it widened.
    if (input.lean) {
      const lean = toLean(meal);
      const text = JSON.stringify(lean);
      input.onRaw?.({ text, modelServed: "demo", promptKey: "analysis_lean", promptVersion: null });
      if (onDelta) {
        const step = Math.ceil(text.length / 6);
        for (let i = 0; i < text.length; i += step) {
          await new Promise((r) => setTimeout(r, demoPieceDelayMs(input.caption)));
          onDelta(text.slice(i, i + step));
        }
      }
      return widen(lean);
    }
    const text = JSON.stringify(meal);
    // The canned answer's raw text is the JSON it returns — the same bytes the real port hands
    // the review row off the wire (ieat-app#3422).
    input.onRaw?.({ text, modelServed: "demo", promptKey: "analysis", promptVersion: null });
    if (onDelta) {
      // The real analyzer writes its JSON over seconds; the pending card is visible in `--demo`
      // and under every e2e flow only if this one does too, in pieces, with a beat between them.
      const step = Math.ceil(text.length / 6);
      for (let i = 0; i < text.length; i += step) {
        await new Promise((r) => setTimeout(r, demoPieceDelayMs(input.caption)));
        onDelta(text.slice(i, i + step));
      }
    }
    return meal;
  };

  const routeText: RouteText = async (input) => {
    input.onCost?.(0);
    called(input.onCall, "route");
    // The real port streams the analysis items the focused call writes; the demo's whole analysis
    // is one object, so its items go out in one delta — the item rows a streamed text turn draws
    // exist under `--demo` and every e2e flow for the same reason the photo demo streams (#70).
    if (input.text.toLowerCase().includes(DEMO_NOT_FOOD)) return { intent: "meal", analysis: nothingOnThePlate(), dayOffset: 0 };
    const stored = storedTextRead(input.text, input.profile.lang);
    if (stored) {
      input.onDelta?.(JSON.stringify({ items: stored.items }));
      return { intent: "meal", analysis: stored, dayOffset: 0 };
    }
    const text = input.text.toLowerCase();
    const asks = /\?|how much|how many|what|why|should i|сколько|что|wie viel|was /.test(text);

    // A canned router has no semantics to weigh, so the correction shapes it knows are triggers.
    if (input.focusMeal && /half|less|no |without|actually|instead|only|половин|без |wirklich/.test(text)) {
      const scale = /half|половин/.test(text) ? 0.5 : 0.8;
      // `verdicts` and `healthScore` are dropped deliberately: a real analyzer has neither, and a
      // fake that supplies them cannot fail the way the real one does. That difference hid a crash
      // for a whole day.
      const { verdicts: _drop, healthScore: _dropScore, ...f } = input.focusMeal;
      // Each item's NUMBERS move with its grams. Halving the portion and leaving the item's kcal
      // where it was produces a plate whose rows no longer add up to its totals — which is the exact
      // shape `prepareAnalysis` reconciles, so the fake would be manufacturing the defect and every
      // demo correction would come back downgraded and re-totalled.
      const cut = (n?: number) => (n === undefined ? undefined : Math.round(n * scale * 10) / 10);
      const corrected = {
        ...f,
        items: f.items.map((i, ix) => ({
          ...i, grams: Math.round(i.grams * scale),
          // The density is a property of the food, not of how much of it is on the plate.
          kcal: cut(i.kcal), protein_g: cut(i.protein_g), carbs_g: cut(i.carbs_g), fat_g: cut(i.fat_g),
          // The keyed contract a real correction answer follows (calodex#1224): each row is the
          // corrected version of the logged row at its own position — a fake must not be poorer.
          from_index: ix,
        })),
        kcal: Math.round(f.kcal * scale),
        protein_g: Math.round(f.protein_g * scale * 10) / 10,
        carbs_g: Math.round(f.carbs_g * scale * 10) / 10,
        fat_g: Math.round(f.fat_g * scale * 10) / 10,
        satfat_g: Math.round(f.satfat_g * scale * 10) / 10,
        fiber_g: Math.round(f.fiber_g * scale * 10) / 10,
        sugar_g: Math.round(f.sugar_g * scale * 10) / 10,
        sodium_mg: Math.round(f.sodium_mg * scale),
        notes: "Adjusted from your correction (demo analyzer).",
      };
      input.onDelta?.(JSON.stringify({ items: corrected.items }));
      return {
        intent: "correction",
        analysis: corrected,
      };
    }

    // NO MEAL IN FOCUS: the same words can still mean the day's last logged meal — what a real
    // router reads from the thread context and `todayMeals` (#1347, `mealIndex`). The demo picks
    // the engine's speculation target when it named one (calodex#1258), else the newest; a
    // correction of nothing logged stays a new meal below.
    if (!input.focusMeal && input.todayMeals.length > 0 && /half|половин/.test(text)) {
      const n = input.specCorrectionIndex ?? input.todayMeals.length - 1;
      const base = input.todayMeals[n]!;
      const cut = (v?: number) => (v === undefined ? undefined : Math.round(v / 2 * 10) / 10);
      const items = base.items.map((i, ix) => ({
        ...i, grams: Math.round(i.grams / 2),
        kcal: cut(i.kcal), protein_g: cut(i.protein_g), carbs_g: cut(i.carbs_g), fat_g: cut(i.fat_g),
        from_index: ix,
      }));
      const corrected = {
        isFood: true,
        confidence: "high",
        items,
        kcal: Math.round(base.kcal / 2),
        protein_g: Math.round(base.protein_g / 2 * 10) / 10,
        carbs_g: Math.round(base.carbs_g / 2 * 10) / 10,
        fat_g: Math.round(base.fat_g / 2 * 10) / 10,
        satfat_g: Math.round(base.satfat_g / 2 * 10) / 10,
        fiber_g: Math.round(base.fiber_g / 2 * 10) / 10,
        sugar_g: Math.round(base.sugar_g / 2 * 10) / 10,
        sodium_mg: Math.round(base.sodium_mg / 2),
        notes: "Adjusted from your correction (demo analyzer).",
      };
      input.onDelta?.(JSON.stringify({ items }));
      return { intent: "correction", analysis: corrected, mealIndex: n };
    }

    if (input.focusMeal && /yesterday|вчера|gestern|move to/.test(text)) {
      return { intent: "redate", dayOffset: clampDayOffset(/yesterday|вчера|gestern/.test(text) ? 1 : 0) };
    }

    if (asks) return { intent: "answer" };

    const meal = plateFor(hash(input.text));
    input.onDelta?.(JSON.stringify({ items: meal.items }));
    return {
      intent: "meal",
      analysis: meal,
      dayOffset: clampDayOffset(/yesterday|вчера|gestern/.test(text) ? 1 : 0),
    };
  };

  /**
   * The canned coach. It reaches for a tool on the questions a real one would — the week and
   * other days, weight and sleep and steps — so the tool path is walked by `--demo`, the engine
   * tests and the E2E flow; and it answers from what came back, marked as canned, because a demo
   * sentence that reads like advice is a demo sentence somebody screenshots.
   */
  const coach: Coach = async (input, tools) => {
    input.onCost?.(0);
    called(input.onCall, "coach");
    const text = input.text.toLowerCase();
    const { targets, calories, today, todayMeals } = input.context;
    const suggestions = ["What should I eat tonight?", "Am I getting enough protein?", "How's my week going?"];

    if (tools.get_meals && /week|yesterday|last |days|неделя|вчера|woche|gestern/.test(text)) {
      const rows = await tools.get_meals({ from: dateMinus(today, 6), to: today }) as { kcal: number }[];
      const kcal = Math.round(rows.reduce((n, m) => n + m.kcal, 0));
      return {
        reply: rows.length === 0
          ? `Nothing logged in the last seven days. Your target is ${calories.plan}kcal a day. (Demo answer.)`
          : `${rows.length} meal(s) in the last seven days, ${kcal}kcal in total against ${calories.plan} a day. (Demo answer.)`,
        suggestions,
      };
    }
    if (tools.get_health && /weight|sleep|steps|scale|вес|сон|шаг|gewicht|schlaf|schritt/.test(text)) {
      const rows = await tools.get_health({ days: 30 }) as { date: string; weight_kg?: number | null }[];
      const weighed = rows.find((r) => typeof r.weight_kg === "number");
      return {
        reply: weighed
          ? `Latest weight ${weighed.weight_kg}kg on ${weighed.date}, from ${rows.length} day(s) of health data. (Demo answer.)`
          : "No health data in the last 30 days — connect Apple Health on the health screen. (Demo answer.)",
        suggestions,
      };
    }
    // "This meal" is the card or offer the thread last showed, which the engine resolves and
    // hands over as `focusMeal` (#3309). A real coach names it and judges it against the day;
    // the canned one does too, because "I do not have that plate" is the answer this context
    // exists to make impossible.
    const shown = input.context.focusMeal;
    if (shown && /(should|can) i (still )?eat (this|it|that)|\beat this\b|\bthis (meal|plate)\b|\bis this (ok|good|fine|healthy|safe)|есть это|это есть|съест|\bmakan(an)? ini\b|\bboleh.{0,20}makan|\bharuskah\b/.test(text)) {
      const proteinLeft = Math.max(0, Math.round(targets.protein_g - todayMeals.reduce((n, m) => n + m.protein_g, 0)));
      return {
        reply: `${shown.items.map((i) => i.name).join(", ")} — about ${Math.round(shown.kcal)}kcal, against the ${calories.left}kcal and ${proteinLeft}g protein left today. (Demo answer.)`,
        suggestions,
      };
    }
    // The bar's subject, the way a real coach names it: when the question is about one nutrient.
    // The engine fills the figures; a demo that handed numbers through would be different from
    // the real thing in a way a test can see.
    const focus = /protein|protéin|eiweiß|белк|prot[ée]ine?/i.test(text) ? "protein"
      : /satur/i.test(text) ? "satfat"
      : /\bcarb|kohlenhydrat|углевод|glucid/i.test(text) ? "carbs"
      : /\bfat\b|fett\b|gras|жир/i.test(text) ? "fat"
      : /calori|kcal|kalor/i.test(text) ? "kcal"
      : undefined;
    return {
      reply: `You are at ${calories.eaten}kcal today — ${calories.left} left of your ${calories.target}, and ${targets.protein_g}g protein is the day's aim. (Demo answer.)`,
      suggestions,
      ...(focus !== undefined ? { focus } : {}),
    };
  };

  // `canned` is what `GET /health` reports and what the screenshot walk refuses to shoot against.
  return { analyzePhoto, routeText, coach, canned: true };
}
