// The onboarding question screens — `onboarding/web/01-goal.html … 14b-medical.html`. One file,
// one shape: `say` (the ask as the heading) + the screen's control + the Continue button, inside the
// shared frame (`board.ts`) and stylesheet (`board-css.ts`).
//
// EVERYTHING HERE POSTS `answer`. The boards' pickers — the wheel, the rulers, the slider — are
// drawn by `data-ctl` markup the one script drives; beneath each sits the plain input that carries
// the same name, so a browser with the script blocked answers the same question through the same
// field (the walk's `?draft=` and the toggle's POST are how a typed value crosses a unit change).

import {
  currentBrand, MAX_PROFILE_TEXT,
  basalMetabolicRate, BANDS, capNote, chatCopyFor, cmToFtIn, countText, fill, heightDisplayValue, kcalNumbers, MIN_AGE,
  minHealthyWeightKg, numbers, ONBOARDING_NEUTRAL, paceEcho, paceHeading, pacePreview, PACES, rulerLabels, RULER_TICKS,
  LB_PER_KG, lbToKg, medicalOptionValues, optionLabel, rulerTickPhase, screenOptions, screenOptionValues, spellUnit, suggestedTargetKg, targetGoalLine,
  targetRange,
  weightDisplay, weightDisplayValue,
} from "@eait/shared";
import type {
  ChatPrompt, Lang, OnboardingContent, OnboardingPlace, OnboardingScreenId, Profile,
  RulerTicks, UnitSystem,
} from "@eait/shared";
import { pageCopyFor } from "../copy.ts";
import { ctaLink, ctaSubmit, dash, hidden, optRow, say, segToggle, wtop } from "./board.ts";
import { escape, shell } from "./shell.ts";

/** The line `say` would head: the last one that says something — empty lines render nothing (ieat-app#2756). */
const headline = (lines: readonly string[]): string => {
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i]!.trim() !== "") return lines[i]!;
  return "";
};

export interface Action { name: string; value: string; label: string }

export interface QuestionView {
  /** The arm's order as served, for the dash (ieat-app#2788); absent is the default. */
  order?: readonly string[] | undefined;
  prompt: ChatPrompt;
  profile: Profile;
  content: OnboardingContent;
  /** The ask's lines — the last is the headline, the ones before a muted lead-in. */
  lines: readonly string[];
  lang: Lang;
  /** The resolved display system — `profile.units`, else the browser's region default. */
  units: UnitSystem;
  error: string | null;
  actions: readonly Action[];
  /** The form's POST target — `/start/q` carrying the `?asked=` marks. */
  action: string;
  /** The same target for the unit toggle's own POST beside the form. */
  segAction: string;
  /** The stored answer, when a question re-renders to change it (`?edit=`). */
  current: readonly string[];
  /** A typed-but-uncommitted value carried across a unit toggle — already metric. */
  draft: number | null;
  /** Back's target (#53) — the previous question's `?edit=` link, or the front door for the first. */
  back: string;
  today: Date;
  /** Pre-account only: the landing's click params (`clickParamsOf`), carried to the first answer (ieat-app#3621). */
  landing?: string | undefined;
}

const landingField = (v: QuestionView): string => v.landing ? hidden("landing", v.landing) : "";

/** The page scaffold every question shares: dash → say → (error) → [seg] → form. */
function page(v: QuestionView, opts: { seg?: string; control: string; foot?: string; echo?: string | null; sub?: string | undefined }): string {
  const error = v.error
    ? `<p class="notice" id="answer-error" role="alert">${escape(v.error)}</p>` : "";
  const actions = v.actions.map((a) =>
    `<button class="cta s" type="submit" name="${escape(a.name)}" value="${escape(a.value)}">${escape(a.label)}</button>`,
  ).join("");
  const body = `${wtop()}
<div class="wmain one q"><div class="wcol">
${dash(v.prompt.place, v.lang, { href: v.back, label: pageCopyFor(v.lang).back }, v.order)}
${say(v.lines, opts.sub)}
${opts.echo ? `<p class="qecho">${escape(opts.echo)}</p>` : ""}
${error}
${opts.seg ?? ""}
<form class="qform" method="post" action="${escape(v.action)}" novalidate>
${hidden("prompt", v.prompt.id)}${hidden("units", v.units)}${landingField(v)}
${opts.control}
${actions}
${opts.foot ?? ctaSubmit(v.content.ui.continueLabel)}
</form></div></div>`;
  // A question page's title is the product — the question itself is the h1 already on screen.
  return shell(currentBrand().name, body, v.lang, "ob");
}

// ── The option screens (01 goal · 04 sex · 08 activity · 11 counted/barrier/situation · 14 diet · 14b medical) ──

const TILE_ICON: Record<string, Record<string, string>> = {
  diet: {
    balanced: "balanced", wholefood: "wholefood", mediterranean: "mediterranean",
    flexitarian: "flexitarian", pescatarian: "pescatarian", vegetarian: "vegetarian", vegan: "vegan",
  },
};

/** The boards' desktop columns (`.c2`, `.c4` in board-css); every other list stays one column.
 *  `tight` is the barrier list's 10px gap — the iOS `optsUnderSub` under its "Pick all that fit". */
const OPT_GRID: Partial<Record<string, string>> = { activity: " c4", barrier: " c2 tight", situation: " c2", diet: " diet", medical: " medical" };

/**
 * Every option screen is the board's list (ieat-app#2050): one full-width row per answer, the
 * picked one in the accent. Goal and sex carry the words alone, struggles and diet an icon, the
 * multi-selects a checkbox, activity its count as a badge.
 */
/** The own-condition row's words, from the served content; the headline when an older one has none. */
const ownCondition = (v: QuestionView): string =>
  v.content.screens.find((x) => x.id === "medical")?.asks?.medical?.placeholder ?? headline(v.lines);

function optionControl(v: QuestionView): string {
  const place = v.prompt.place;
  const opts = screenOptions(v.content, place as OnboardingScreenId);
  // `screenOptionValues` is the list the prompt does not pin; `optionLabel` names what the
  // content does not label. The content's order is the order.
  const values = place === "medical" ? medicalOptionValues(v.content, v.lang)
    : [...(v.prompt.options ?? screenOptionValues(place as OnboardingScreenId, v.lang, v.profile.goal))];
  const chosen = new Set(v.current);
  const multi = v.prompt.kind === "chips";
  // Nothing is preselected on the goal — the first answer is the whole plan's direction, and a
  // quiet default is an answer nobody gave.
  return `<div class="opts${OPT_GRID[place] ?? ""}">` + values.map((o) => {
    const c = opts[o];
    const label = c?.label ?? optionLabel(place as OnboardingScreenId, o, v.lang);
    if (place === "activity") {
      // The four bands: the count is the badge, the row's words are its hint ("No workouts").
      return optRow({ value: o, label: c?.hint ?? label, badge: label, checked: chosen.has(o) });
    }
    const row = optRow({
      value: o,
      label,
      multi,
      icon: TILE_ICON[place]?.[o],
      // A diet answers "no restriction" as `balanced` — the board draws it selected, and storing
      // it and storing nothing mean the same thing to the analyzer.
      checked: chosen.has(o) || (place === "diet" && chosen.size === 0 && o === "balanced"),
    });
    return place === "medical" && o === "none"
      ? `<input class="medown" name="medical_limitations" type="text" maxlength="${MAX_PROFILE_TEXT}"` +
        ` placeholder="${escape(ownCondition(v))}" aria-label="${escape(ownCondition(v))}" value="${escape(v.profile.medical_limitations ?? "")}">` + row
      : row;
  }).join("") + `</div>`;
}

// ── The number screens (05 age · 06 height · 07 weight · 09 target) ────────────────────────────

interface RulerCfg {
  /** The control's own unit — cm | in | kg | lb — and its display-space value/bounds. */
  ticks: RulerTicks;
  val: number; min: number; max: number; step: number;
  /** `ftin` draws the bign as two numerals ("5 ft 8 in") and labels as 5′8″. */
  fmt: "int" | "ftin";
  vertical: boolean;
  /** The word under the big numeral (spelled — `spellUnit` for kg/cm, the copy's for years). */
  smalls: string;
  /** The unit word the live delta and labels speak ("kg" | "lb" | "cm"). */
  unitWord: string;
  /** The target ruler's refused zone and the "now" marker, in the control's own unit. */
  floor?: { at: number; label: string } | undefined;
  now?: { at: number; label: string } | undefined;
  /** The ONE label the floor/now pair merges into when the marks sit within one
      tick (ieat-app#1201) — `target.nowLowest`, drawn at the floor's mark. */
  merged?: string | undefined;
  delta?: { dn: string; up: string } | undefined;
  /** The target's goal line per ruler value (display units, one decimal) — the script swaps it as
      the needle moves; a value with no honest date has no entry and draws nothing. */
  goals?: Record<string, string> | undefined;
  settle?: boolean | undefined;
  /** `marks` draws the marker labels INSTEAD of the numbered scale — the target board, where the
      "lowest" and "now" words would overprint the numbers. */
  marks?: boolean | undefined;
}

/** A display number on a ruler — integers as integers, halves formatted in the page's language. */
function numfmt(lang: Lang, v: number): string {
  return Math.abs(v % 1) < 1e-9 ? String(Math.round(v)) : numbers(lang)(v);
}

function rulerControl(v: QuestionView, cfg: RulerCfg): string {
  const t = cfg.ticks;
  const tickMinor = `repeating-linear-gradient(${cfg.vertical ? "180deg" : "90deg"},var(--line) 0 1.5px,transparent 1.5px ${t.pxPerUnit}px)`;
  const tickMajor = `repeating-linear-gradient(${cfg.vertical ? "180deg" : "90deg"},var(--ink) 0 1.5px,transparent 1.5px ${t.pxPerUnit * t.majorEvery}px)`;
  // The server draws labels for the window the ruler opens on — the mask hides the edges, so a
  // first drag never pops a label in. The script repaints from the same pitch after that.
  const centre = cfg.vertical ? 190 : 330;
  const halfSpan = (cfg.vertical ? 380 : 660) / 2 / t.pxPerUnit;
  const at = (u: number) => Math.round(centre + (cfg.vertical ? cfg.val - u : u - cfg.val) * t.pxPerUnit);
  const labels = cfg.marks ? "" : rulerLabels(t, Math.ceil(cfg.val - halfSpan), Math.floor(cfg.val + halfSpan))
    .map((lv) => {
      // iOS keeps a label wholly inside the ruler — an end value clamps in from the edge
      // rather than bleeding under the fade. 14px clears the centred glyph.
      const px = cfg.vertical ? at(lv) : Math.min(Math.max(at(lv), 22), centre * 2 - 22);
      const pos = cfg.vertical ? `top:${px}px` : `left:${px}px`;
      return `<span class="lbl" style="${pos}">${escape(cfg.fmt === "ftin" ? t.format(lv) : numfmt(v.lang, lv))}</span>`;
    }).join("");
  const tint = cfg.floor && !cfg.vertical
    ? `<div class="tint" style="width:${Math.max(0, at(cfg.floor.at))}px"></div>`
    : "";
  const markers = !cfg.vertical ? [
    cfg.floor ? `<span class="lbl lo" style="left:${at(cfg.floor.at)}px">${escape(cfg.floor.label)}</span>` : "",
    cfg.now ? `<span class="lbl hi" style="left:${at(cfg.now.at)}px">${escape(cfg.now.label)}</span>` : "",
    // `.mg` waits hidden for the script's `rulerMarkerLayout`: merged shows it
    // alone, stacked drops `.lo` a row, flat leaves it unseen.
    cfg.floor && cfg.merged ? `<span class="lbl mg" style="left:${at(cfg.floor.at)}px;visibility:hidden">${escape(cfg.merged)}</span>` : "",
  ].join("") : "";
  const bign = cfg.fmt === "ftin"
    ? `<div class="bign num"><span class="bv">${cmToFtIn(cfg.val * 2.54).ft}′</span><small>ft</small> ` +
      `<span class="bv bv2">${cmToFtIn(cfg.val * 2.54).in}″</span><small>in</small></div>`
    : `<div class="bign num"><span class="bv">${escape(numfmt(v.lang, cfg.val))}</span><small>${escape(cfg.smalls)}</small></div>`;
  // `hidden` would pin the pill shut for the script, which shows it by style alone — the markup
  // draws the delta the page opened on, empty when the needle sits on `now`.
  const delta = cfg.delta && cfg.now ? cfg.val - cfg.now.at! : 0;
  const live = cfg.delta && cfg.now
    ? `<div class="live${delta < 0 ? " dn" : delta > 0 ? " up" : ""}">${
        delta === 0 ? "" : escape(fill(delta < 0 ? cfg.delta!.dn : cfg.delta!.up, {
          weight: `${numfmt(v.lang, Math.abs(delta))}${cfg.unitWord}`,
        }))}</div>`
    : "";
  // The board's tick scale: a short line per unit, a longer one per `majorEvery` — the vertical
  // ruler runs them 22/40 px deep from its right edge, the horizontal one 22/38 px up from its
  // floor. The script shifts the same two layers by the same phases when the value moves.
  // iOS draws ONE tick row — majors are the same 18px row, only ink-dark (#2565).
  const bg = cfg.vertical
    ? `${tickMinor} 100% ${rulerTickPhase(t, centre, cfg.val)}px/22px 100% no-repeat,` +
      `${tickMajor} 100% ${rulerTickPhase(t, centre, cfg.val, true)}px/40px 100% no-repeat`
    : `${tickMinor} ${rulerTickPhase(t, centre, cfg.val)}px 100%/100% 18px repeat-x,` +
      `${tickMajor} ${rulerTickPhase(t, centre, cfg.val, true)}px 100%/100% 18px repeat-x`;
  const ruler = `<div class="${cfg.vertical ? "vruler" : "ruler"}" role="slider" tabindex="0"` +
    ` aria-label="${escape(headline(v.lines))}"` +
    ` aria-valuemin="${cfg.min}" aria-valuemax="${cfg.max}" aria-valuenow="${cfg.val}"` +
    ` aria-orientation="${cfg.vertical ? "vertical" : "horizontal"}"` +
    ` style="background:${bg}">${tint}${cfg.marks ? "" : `<div class="lbls">${labels}</div>`}${markers}` +
    `<div class="now${cfg.settle ? " settle" : ""}"></div></div>`;
  // The height board pairs the number with its standing ruler (`.vpick`); the weight boards sit
  // the number ABOVE a full-width ruler with the delta pill under it — one row, two layouts.
  return `<div class="ctl" data-ctl="ruler" data-min="${cfg.min}" data-max="${cfg.max}"` +
    ` data-val="${cfg.val}" data-px="${t.pxPerUnit}" data-every="${t.labelEvery}"` +
    ` data-major="${t.majorEvery}" data-step="${cfg.step}" data-fmt="${cfg.fmt}" data-unitword="${escape(cfg.unitWord)}"` +
    (cfg.floor ? ` data-floor="${cfg.floor.at}"` : "") +
    (cfg.now ? ` data-now="${cfg.now.at}"` : "") +
    (cfg.delta ? ` data-dn="${escape(cfg.delta.dn)}" data-up="${escape(cfg.delta.up)}"` : "") +
    `>` +
    (cfg.vertical ? `<div class="vpick">${bign}${ruler}</div>` : `${bign}${ruler}${live}`) +
    (cfg.goals ? `<p class="goal d d17 num" data-goals="${escape(JSON.stringify(cfg.goals))}">` +
      `${escape(cfg.goals[String(Math.round(cfg.val * 10) / 10)] ?? "")}</p>` : "") +
    `</div>`;
}

/** The plain field every scripted control degrades to — the same `answer` name, always posted. */
function numAlt(v: QuestionView, input: string, unitWord: string, labelled = "answer"): string {
  const q = headline(v.lines);
  return `<div class="numalt"><label class="lab" for="${labelled}">${escape(q)}</label>${input}` +
    `<span class="uname">${escape(unitWord)}</span></div>`;
}

const numInput = (v: QuestionView, val: number, min: number, max: number, step: number): string =>
  `<input type="number" id="answer" name="answer" value="${val}" min="${min}" max="${max}"` +
  ` step="${step}" inputmode="decimal" required` +
  (v.error !== null ? ` aria-invalid="true" aria-describedby="answer-error"` : "") + `>`;

function ageControl(v: QuestionView): { control: string } {
  const val = v.draft ?? (v.current[0] !== undefined ? Number(v.current[0]) : null)
    ?? (v.profile.birth_year ? v.today.getUTCFullYear() - v.profile.birth_year : ONBOARDING_NEUTRAL.ageYears);
  const min = MIN_AGE, max = 100;
  const years = countText(v.lang);
  // The wheel starts at MIN_AGE, as the phone's does (polish.md §9): it cannot give an under-age
  // answer, so the stop arrives only through a typed year the server refuses.
  const rowClass = (a: number) => {
    const d = Math.abs(a - val);
    return `wr${d === 0 ? " on" : d === 1 ? " o1" : d === 2 ? " o2" : ""}`;
  };
  const rows: string[] = [];
  for (let a = min; a <= max; a++)
    rows.push(`<div class="${rowClass(a)}">${escape(years(v.content.ui.units.yearsCount, a))}</div>`);
  // The slider's value is the row it sits on: a refused "3" is shown back in the field, not the wheel.
  const onWheel = Math.min(max, Math.max(min, Math.round(Number.isFinite(val) ? val : ONBOARDING_NEUTRAL.ageYears)));
  const wheel = `<div class="ctl" data-ctl="wheel" data-min="${min}" data-val="${val}">` +
    `<div class="wheelbox"><div class="wheel" role="slider" tabindex="0" aria-label="${escape(headline(v.lines))}"` +
    ` aria-valuemin="${min}" aria-valuemax="${max}" aria-valuenow="${onWheel}"` +
    ` aria-valuetext="${escape(years(v.content.ui.units.yearsCount, onWheel))}">${rows.join("")}</div></div></div>`;
    // The wheel draws ages; the typed fallback also takes a four-digit year — `checkNumber`
  // reads one — so the field's own bounds must not refuse what the server would accept.
  return { control: wheel + numAlt(v, numInput(v, val, 5, 2100, 1), v.content.ui.units.years) };
}

function unitsSeg(v: QuestionView, which: "height" | "weight"): string {
  // The labels go through `spellUnit` like the values they switch to (iOS does the same): "cm"
  // and "kg" are Cyrillic in Russian, while the imperial side stays Latin everywhere — ft/in/lb
  // are what the ruler and the big numeral draw in every language.
  const labels = which === "height"
    ? [{ value: "metric", label: spellUnit(v.lang, "cm") }, { value: "imperial", label: spellUnit(v.lang, "ft, in") }]
    : [{ value: "metric", label: spellUnit(v.lang, "kg") }, { value: "imperial", label: spellUnit(v.lang, "lb") }];
  return segToggle(labels, v.units, v.segAction,
    hidden("from", v.prompt.id) + hidden("draft", v.draft !== null ? String(v.draft) : "") + landingField(v));
}

/**
 * Above every value the engine stores (height ≤ 250 cm, weight ≤ `MAX_WEIGHT_KG`), so any answer a
 * person has is drawn as it is; only a number no person has is held here.
 */
export const MAX_DRAWN_VALUE = 1000;

/**
 * The metric value a ruler control draws. A refused answer is shown back as typed (#53) and
 * `?draft=` takes any positive number; the ruler, its labels and the target's goal lines are drawn
 * from the value held under `MAX_DRAWN_VALUE`. Not a number: none.
 */
function drawable(n: number | null | undefined): number | null {
  return n === null || n === undefined || !Number.isFinite(n) ? null : Math.min(MAX_DRAWN_VALUE, Math.max(0, n));
}

function heightControl(v: QuestionView): { seg: string; control: string } {
  const stored = v.current[0] !== undefined ? Number(v.current[0]) : v.profile.height_cm;
  const cm = drawable(v.draft ?? stored) ?? ONBOARDING_NEUTRAL.heightCm;
  const t = RULER_TICKS.height[v.units];
  const val = heightDisplayValue(cm, v.units);
  // The imperial band rounds INWARD: a value the UI admits is always inside the metric band
  // `checkNumber` enforces, so no bound it shows is one the server refuses.
  const [min, max] = v.units === "imperial"
    ? [Math.ceil(heightDisplayValue(BANDS.height_cm[0], "imperial")),
       Math.floor(heightDisplayValue(BANDS.height_cm[1], "imperial"))]
    : BANDS.height_cm;
  // Imperial's plain fallback is two fields — "5 ft 8 in" is two numbers, and one box would ask a
  // user to invent a decimal nobody writes. `answer` (total inches) stays the scripted wire.
  const alt = v.units === "imperial"
    ? `<div class="numalt"><label class="lab" for="answer_ft">${escape(headline(v.lines))}</label>` +
      `<input type="number" name="answer_ft" id="answer_ft" data-alt value="${cmToFtIn(val ? Math.round(val * 2.54) : 0).ft}" min="3" max="8" step="1" inputmode="numeric" aria-label="ft">` +
      `<input type="number" name="answer_in" id="answer_in" data-alt value="${cmToFtIn(val ? Math.round(val * 2.54) : 0).in}" min="0" max="11" step="1" inputmode="numeric" aria-label="in">` +
      `<span class="uname">ft · in</span></div>` +
      `<input type="hidden" name="answer" value="${val}">`
    : numAlt(v, numInput(v, val, min, max, 1), "cm");
  const ctl = rulerControl(v, {
    ticks: t, val, min, max, step: 1,
    fmt: v.units === "imperial" ? "ftin" : "int",
    vertical: true, smalls: spellUnit(v.lang, "cm"), unitWord: spellUnit(v.lang, "cm"),
  });
  return { seg: unitsSeg(v, "height"), control: ctl + alt };
}

/** The weight rulers' stop: half a kilo, a whole pound. */
const weightStep = (units: UnitSystem): number => (units === "imperial" ? 1 : 0.5);

function weightControl(v: QuestionView): { seg: string; control: string } {
  const stored = v.current[0] !== undefined ? Number(v.current[0]) : v.profile.weight_kg;
  const kg = drawable(v.draft ?? stored) ?? ONBOARDING_NEUTRAL.weightKg;
  const t = RULER_TICKS.weight[v.units];
  const val = weightDisplayValue(kg, v.units);
  const [min, max] = v.units === "imperial"
    ? [Math.ceil(weightDisplayValue(BANDS.weight_kg[0], "imperial")),
       Math.floor(weightDisplayValue(BANDS.weight_kg[1], "imperial"))]
    : BANDS.weight_kg;
  const word = v.units === "imperial" ? "lb" : "kg";
  const ctl = rulerControl(v, {
    ticks: t, val, min, max, step: weightStep(v.units),
    fmt: "int", vertical: false, smalls: spellUnit(v.lang, word), unitWord: spellUnit(v.lang, word), settle: true,
  });
  return { seg: unitsSeg(v, "weight"), control: ctl + numAlt(v, numInput(v, val, min, max, weightStep(v.units)), spellUnit(v.lang, word)) };
}

/** The goal line for every stop on the target ruler (ieat-app#2050's 09). */
function targetGoals(v: QuestionView, min: number, max: number): Record<string, string> {
  const goals: Record<string, string> = {};
  for (let d = min; d <= max + 1e-9; d += weightStep(v.units)) {
    const key = Math.round(d * 10) / 10;
    const line = targetGoalLine(v.profile, v.units === "imperial" ? lbToKg(key) : key, v.units, v.today, v.lang, v.content);
    if (line !== null) goals[String(key)] = line;
  }
  return goals;
}

/** The ruler's lowest stop for a healthy minimum: a whole pound, up from the exact figure. */
export const targetFloor = (minKg: number, units: UnitSystem): number =>
  units === "imperial" ? Math.ceil(minKg * LB_PER_KG) : minKg;

function targetControl(v: QuestionView): { seg: string; control: string } {
  const kg = drawable(v.draft ?? (v.current[0] !== undefined ? Number(v.current[0]) : null))
    ?? suggestedTargetKg(v.profile)
    ?? v.profile.weight_kg ?? ONBOARDING_NEUTRAL.weightKg;
  const t = RULER_TICKS.weight[v.units];
  const word = v.units === "imperial" ? "lb" : "kg";
  const val = weightDisplayValue(kg, v.units);
  const nowKg = v.profile.weight_kg;
  const minHealthy = v.profile.height_cm ? minHealthyWeightKg(v.profile.height_cm) : null;
  const range = targetRange(v.profile);
  const disp = (k: number) => weightDisplayValue(k, v.units);
  // The ruler STOPS at the healthy minimum (ieat-app#2050, Kirill 12 Oct): no refused zone drawn
  // under it and no "lowest we set" mark — the board has neither — but nothing below the floor can
  // be picked, and the POST still refuses one typed by hand (#1610's guard is the server's).
  const min = minHealthy !== null ? targetFloor(minHealthy, v.units) : Math.round(disp(30));
  const max = Math.round(disp(Math.max(range?.max ?? 0, (nowKg ?? 0) + 20, val + 10)));
  const now = nowKg !== null ? disp(nowKg) : undefined;
  const ctl = rulerControl(v, {
    ticks: t, val: Math.max(val, min), min, max, step: weightStep(v.units),
    fmt: "int", vertical: false, smalls: spellUnit(v.lang, word), unitWord: spellUnit(v.lang, word), settle: true,
    marks: true,
    now: now !== undefined
      ? { at: now, label: fill(v.content.target.markers.now, { weight: weightDisplay(nowKg!, v.units, v.lang) }) }
      : undefined,
    delta: { dn: v.content.target.markers.deltaDown, up: v.content.target.markers.deltaUp },
    goals: targetGoals(v, min, max),
  });
  const alt = numAlt(v, numInput(v, Math.max(val, min), min, max, weightStep(v.units)), spellUnit(v.lang, word));
  return { seg: unitsSeg(v, "weight"), control: ctl + alt };
}

// ── The pace screen (10) — three computed candidates ──────────────────────────────────────────

/** A pace result line ("72kg around March 2027") as the board's card (ieat-app#3192: no kcal under it). */
function whenCard(line: string): string {
  return `<div class="when num">${escape(line)}</div>`;
}

/**
 * The board's pace screen (ieat-app#2050): "From 80kg to 72kg." over the computed rate, the cap's
 * pill under the number, the slider with its three names under it, and where that pace lands as a
 * card. Every figure is `pacePreview`'s — the projection's, never the pace's asked rate.
 */
function paceControl(v: QuestionView, echo: string | null): string {
  const opts = screenOptions(v.content, "pace");
  const previews = PACES.map((p) => pacePreview(v.profile, p, v.today, v.lang, v.content));
  const selIdx = Math.max(0, PACES.indexOf((v.current[0] ?? v.profile.pace ?? "steady") as never));
  // The big number is the COMPUTED rate, not the nominal pace — split for the bign's two sizes.
  const word = v.units === "imperial" ? "lb" : "kg";
  const rateOf = (i: number) => {
    const pr = previews[i];
    const disp = pr?.ratePerWeek == null ? null : weightDisplay(pr.ratePerWeek, v.units, v.lang);
    return {
      num: pr?.ratePerWeek == null ? "–"
        : numbers(v.lang)(Math.round(weightDisplayValue(pr.ratePerWeek, v.units) * 10) / 10),
      rest: `${disp === null ? "" : spellUnit(v.lang, word)} ${v.content.pace.rateSuffix}`,
      disp,
    };
  };
  // The marker is one tap deep: the pill is a <details>, its explanation legible with no script.
  const marker = (i: number) => {
    const pr = previews[i];
    return pr?.marker != null && pr.markerText !== null
      ? `<details class="cap"><summary><span class="note">${escape(pr.markerText)}</span></summary>` +
        `<p>${escape(capNote(v.content.summary.capNote, v.profile.goal, pr.ratePerWeek, v.lang))}</p></details>`
      : "";
  };
  const spoken = PACES.map((p, i) => [opts[p]?.label ?? p, rateOf(i).disp].filter(Boolean).join(", "));
  const variants = PACES.map((p, i) => {
    const r = rateOf(i);
    return `<div class="pacevar${i === selIdx ? " on" : ""}" data-i="${i}">` +
      `<div class="bign num rise"><span class="bv">${escape(r.num)}</span><small>${escape(r.rest)}</small></div>${marker(i)}</div>`;
  }).join("");
  const stops = PACES.map((p, i) =>
    `<div class="${i === selIdx ? "on" : ""}" data-i="${i}">${escape(opts[p]?.label ?? p)}</div>`,
  ).join("");
  const results = PACES.map((p, i) => {
    const pr = previews[i];
    return `<div class="paceres${i === selIdx ? " on" : ""}" data-i="${i}">${pr?.line ? whenCard(pr.line) : ""}</div>`;
  }).join("");
  // Without the script the three rows ARE the computed previews — "three computed pace rows, each
  // previewProjection". The radios in them are the form's truth: the slider only marks one on.
  const rows = PACES.map((p, i) => {
    const pr = previews[i];
    return optRow({
      value: p,
      label: opts[p]?.label ?? p,
      sub: [rateOf(i).disp, pr?.line, pr?.markerText].filter(Boolean).join(" · "),
      checked: i === selIdx,
    });
  }).join("");
  return `<div class="pacesel ctl" data-ctl="slider" data-val="${selIdx}">` +
    (echo ? `<p class="pecho">${escape(echo)}</p>` : "") +
    `<div class="pacevarbox">${variants}</div>` +
    // A slider to assistive technology and the keyboard (ieat-app#2984): once the script runs, the
    // radio rows below are hidden, and this track is the only way to change the pace.
    `<div class="slider" role="slider" tabindex="0" aria-label="${escape(headline(v.lines))}"` +
    ` aria-valuemin="0" aria-valuemax="${PACES.length - 1}" aria-valuenow="${selIdx}"` +
    ` aria-valuetext="${escape(spoken[selIdx]!)}" data-spoken="${escape(JSON.stringify(spoken))}"><i></i><b class="settle"></b></div>` +
    `<div class="stops">${stops}</div>` +
    `<div class="paceresbox">${results}</div></div>` +
    `<div class="pacerows opts">${rows}</div>`;
}

// ── The dispatcher ────────────────────────────────────────────────────────────────────────────

export function question(v: QuestionView): string {
  const place = v.prompt.place as OnboardingPlace;
  switch (place) {
    case "goal":
    case "sex":
    case "counted":
    case "situation":
    case "medical":
      return page(v, { control: optionControl(v) });
    case "diet":
      return page({ ...v, lines: v.lines.slice(0, 1) }, {
        control: optionControl(v), sub: v.lines[1],
      });
    case "activity": {
      const rest = basalMetabolicRate(v.profile, v.today);
      return page(v, {
        control: optionControl(v),
        echo: rest === null ? null : fill(v.content.beats.echo.rest, { rest: kcalNumbers(v.lang)(rest) }),
      });
    }
    // Every language's barrier ask is [question, "Pick all that fit"]; `say` heads with the last
    // line, and board 11b heads with the question.
    case "barrier":
      return page({ ...v, lines: [...v.lines].reverse() }, { control: optionControl(v) });
    case "age":
      return page(v, { ...ageControl(v), sub: v.content.beats.ageWhy });
    case "height": {
      const { seg, control } = heightControl(v);
      return page(v, { seg, control });
    }
    case "weight": {
      const { seg, control } = weightControl(v);
      return page(v, { seg, control });
    }
    case "target": {
      const { seg, control } = targetControl(v);
      return page(v, { seg, control });
    }
    case "pace":
      const named = { ...v, lines: [...paceHeading(v.content, v.profile.goal, v.lines, v.lang)] };
      return page(named, { control: paceControl(named, paceEcho(v.profile, v.units, v.lang, v.content)) });
    default:
      // A field prompt this file does not draw is a bug, not a page — fail loud in dev.
      return page(v, {
        control: numAlt(v, numInput(v, Number(v.current[0] ?? 0) || 0, 0, 999, 1), ""),
      });
  }
}
