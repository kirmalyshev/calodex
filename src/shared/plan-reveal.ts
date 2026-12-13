// The plan reveal's geometry and clock (#402, calodex_app#4213): journey curve and date axis,
// and the one-scale "How we got there" bar breakdown + weekly pace caption.

import { fill, LANG_TAG, latn, numbers, spellUnit, t } from "./lang.ts";
import { PLAN_COPY, planCopyFor } from "./app/plan-copy.ts";
import { KCAL_PER_KG, type TargetBasis } from "./targets.ts";
import { LB_PER_KG, type UnitSystem } from "./ui/units.ts";
import type { Lang } from "./types.ts";

/** Every delay of the reveal in seconds; it is all done by `lose.continue + .3`, 3.5 s. */
export const PLAN_TIMELINE = {
  curve: { delay: 0.2, duration: 1.2 },
  fill: { delay: 0.5, duration: 0.9 },
  targetDot: 1.3,
  targetPill: 1.4,
  /** An axis label fades in as the stroke reaches it: `delay + duration × position`, 0.4 s each. */
  axis: { delay: 0.2, span: 1.2 },
  kcal: { delay: 0.6, duration: 1.2 },
  protein: { delay: 0.8, duration: 1.2 },
  macros: 1.4,
  /** Bar delays 1.5 / 1.8 / 2.1 / 2.4; a delta's figure follows its bar by `figure`. */
  bars: [1.5, 1.8, 2.1, 2.4],
  figure: 0.2,
  /** The count in the button's place, then the button. */
  lose: { count: 2.9, continue: 3.2 },
  maintain: { burn: [0.2, 0.8], plan: 0.4, tick: 1.4, count: 2.0, continue: 2.3 },
} as const;

// ── The journey ──────────────────────────────────────────────────────────────────────────────

const X0 = 14;
const X1 = 304;
const BASE = 146;
/** A tick whose MARK would crowd "Today" (44 px) or the end label (70 px) is skipped. */
const GAP_START = 44;
const GAP_END = 70;
/** The 12 px axis labels' width per char — the month ticks 600, the today and goal labels 700.
   Estimated, as the pill's is: shared geometry never asks a renderer for metrics. */
const MONTH_CHAR = 8;
const WIDE_CHAR = 8.5;
/** The room two labels keep between their edges. */
const LABEL_PAD = 8;
/** Past this many months, four evenly spaced ticks replace the months. */
const MAX_MONTHS = 8;

export interface PlanJourneyTick {
  /** `end` is the bold label under the target; `today` sits under the start. */
  kind: "today" | "month" | "end";
  label: string;
  x: number;
  delay: number;
}

export interface PlanJourney {
  viewBox: string;
  baseline: number;
  linePath: string;
  areaPath: string;
  start: { x: number; y: number; labelY: number };
  end: { x: number; y: number };
  /** The pill under (gain) or over (lose) the target dot, its right edge on the curve's end. */
  pill: { x: number; y: number; width: number; height: number; textX: number; textY: number };
  axisY: number;
  tickY: [number, number];
  ticks: readonly PlanJourneyTick[];
}

/** The date this many weeks on, rolled by the calendar like `projectionMonth`. */
function landing(from: Date, weeks: number): Date {
  const d = new Date(from.getTime());
  d.setDate(d.getDate() + weeks * 7);
  return d;
}

/** A month name from CLDR; the 15th is the anchor that no zone can move into a neighbour. */
const MONTH_FORMATS = new Map<string, Intl.DateTimeFormat>();
const monthName = (lang: Lang, year: number, month: number, withYear: boolean): string => {
  const key = `${lang} ${withYear}`;
  let fmt = MONTH_FORMATS.get(key);
  if (!fmt) MONTH_FORMATS.set(key, (fmt = new Intl.DateTimeFormat(LANG_TAG[lang], {
    month: "short", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC",
  })));
  return latn(fmt.format(new Date(Date.UTC(year, month, 15))));
};

/** The date axis on a real time scale, its month names from `Intl`. */
export function planJourneyTicks(from: Date, weeks: number, lang: Lang): PlanJourneyTick[] {
  const end = landing(from, weeks);
  const span = end.getTime() - from.getTime();
  const at = (x: number) => (x - X0) / (X1 - X0);
  const delay = (pos: number) => +(PLAN_TIMELINE.axis.delay + PLAN_TIMELINE.axis.span * pos).toFixed(2);
  const tick = (kind: PlanJourneyTick["kind"], label: string, pos: number): PlanJourneyTick => ({
    kind, label, x: +(X0 + (X1 - X0) * pos).toFixed(1), delay: delay(pos),
  });

  const ticks: PlanJourneyTick[] = [tick("today", "", 0)];
  const months = (end.getFullYear() - from.getFullYear()) * 12 + end.getMonth() - from.getMonth();
  const lo = at(X0 + GAP_START);
  const hi = at(X1 - GAP_END);
  // "Today" is left-anchored at X0 and the goal label right-anchored at X1, so a month tick
  // inside the band can still reach one — the gaps measure to the mark, not to the label's
  // edge. A month whose own label touches either extent is dropped ("HeuteNov", #407).
  const todayEdge = X0 + t(lang)(PLAN_COPY).today.length * MONTH_CHAR;
  const endLabel = monthName(lang, end.getFullYear(), end.getMonth(), true);
  const goalEdge = X1 - endLabel.length * WIDE_CHAR;
  const crowded = (label: string, pos: number): boolean => {
    const half = (label.length * MONTH_CHAR) / 2;
    const x = X0 + (X1 - X0) * pos;
    return x - half < todayEdge + LABEL_PAD || x + half > goalEdge - LABEL_PAD;
  };
  if (months > MAX_MONTHS) {
    // Four ticks evenly spaced between the two gaps.
    for (let k = 0; k < 4; k++) {
      const pos = lo + ((hi - lo) * k) / 3;
      const d = new Date(from.getTime() + span * pos);
      const label = monthName(lang, d.getFullYear(), d.getMonth(), false);
      if (!crowded(label, pos)) ticks.push(tick("month", label, pos));
    }
  } else {
    for (let m = 1; m < months; m++) {
      const first = new Date(from.getFullYear(), from.getMonth() + m, 1);
      const pos = (first.getTime() - from.getTime()) / span;
      if (pos < lo || pos > hi) continue;
      const label = monthName(lang, first.getFullYear(), first.getMonth(), false);
      if (!crowded(label, pos)) ticks.push(tick("month", label, pos));
    }
  }
  ticks.push(tick("end", endLabel, 1));
  return ticks;
}

/** The curve from her weight to the target: it falls for lose and rises for gain. */
export function planJourney(
  direction: "lose" | "gain", from: Date, weeks: number, lang: Lang, targetLabelLength: number,
): PlanJourney {
  const lose = direction === "lose";
  const y0 = lose ? 36 : 118;
  const y1 = lose ? 118 : 36;
  const line = `M${X0} ${y0} C120 ${y0} 196 ${y1} ${X1} ${y1}`;
  const width = Math.max(64, 16 + 9 * targetLabelLength);
  const y = lose ? 76 : 50;
  return {
    viewBox: "0 0 320 172",
    baseline: BASE,
    linePath: line,
    areaPath: `${line} L${X1} ${BASE} L${X0} ${BASE} Z`,
    start: { x: X0, y: y0, labelY: lose ? 18 : 100 },
    end: { x: X1, y: y1 },
    pill: { x: 310 - width, y, width, height: 28, textX: 310 - width / 2, textY: y + 19 },
    axisY: 168,
    tickY: [BASE, BASE + 5],
    ticks: planJourneyTicks(from, weeks, lang),
  };
}

// ── How we got there ─────────────────────────────────────────────────────────────────────────

export interface PlanHowBars {
  /** Whether the plan cuts below burn (`lose`), matches burn (`maintain`), or eats above burn (`gain`). */
  kind: "lose" | "maintain" | "gain";
  /** Basal metabolic rate in kcal (Rest segment of the burn bar). */
  restKcal: number;
  /** Daily activity delta in kcal (Activity segment of the burn bar; `restKcal + activityKcal === burnKcal`). */
  activityKcal: number;
  /** Maintenance burn = TDEE (`restKcal + activityKcal`). */
  burnKcal: number;
  /** Daily calorie target (`planKcal`). */
  targetKcal: number;
  /** Signed applied delta (`targetKcal - burnKcal`: negative on lose, 0 on maintain, positive on gain). */
  deltaKcal: number;
  /** Shared horizontal axis maximum (`Math.max(burnKcal, targetKcal)`), > 0. */
  scaleKcal: number;
  /** Fraction of `scaleKcal` spanned by the full burn bar (`1` on lose/maintain, `< 1` on gain). */
  burnShare: number;
  /** Fraction of `burnKcal` occupied by Rest (`restKcal / burnKcal`). */
  restInBurnShare: number;
  /** Fraction of `burnKcal` occupied by Activity (`activityKcal / burnKcal`). */
  activityInBurnShare: number;
  /** Fraction of `scaleKcal` occupied by the green target bar (`targetKcal / scaleKcal`). */
  targetShare: number;
  /** Fraction of `scaleKcal` occupied by the not-eaten hatched gap (`lose` only, `0` otherwise). */
  gapShare: number;
  /** Absolute not-eaten deficit in kcal (`-deltaKcal` on lose, `0` otherwise). */
  gapKcal: number;
  /** Absolute surplus in kcal (`deltaKcal` on gain, `0` otherwise). */
  surplusKcal: number;
}

/**
 * The B2a "How we got there" breakdown on one shared horizontal scale from 0 to `max(burn, target)`.
 * Returns `null` when anthropometrics are incomplete (`usedFallbackBand`, `bmr`/`tdee` null) so
 * surfaces never invent numbers the engine did not compute.
 */
export function planHowBars(basis: TargetBasis, planKcal = basis.planKcal): PlanHowBars | null {
  if (basis.bmr === null || basis.tdee === null || basis.activityDeltaKcal === null) return null;
  if (basis.tdee <= 0 || planKcal <= 0) return null;
  const restKcal = basis.bmr;
  const activityKcal = basis.activityDeltaKcal;
  const burnKcal = basis.tdee;
  const targetKcal = planKcal;
  const deltaKcal = targetKcal - burnKcal;
  const scaleKcal = Math.max(burnKcal, targetKcal);
  const kind: PlanHowBars["kind"] = deltaKcal < 0 ? "lose" : deltaKcal > 0 ? "gain" : "maintain";
  const gapKcal = deltaKcal < 0 ? -deltaKcal : 0;
  const surplusKcal = deltaKcal > 0 ? deltaKcal : 0;
  return {
    kind,
    restKcal,
    activityKcal,
    burnKcal,
    targetKcal,
    deltaKcal,
    scaleKcal,
    burnShare: burnKcal / scaleKcal,
    restInBurnShare: restKcal / burnKcal,
    activityInBurnShare: activityKcal / burnKcal,
    targetShare: targetKcal / scaleKcal,
    gapShare: gapKcal / scaleKcal,
    gapKcal,
    surplusKcal,
  };
}

function weeklyPaceLine(weeklyKg: number, sign: "" | "−" | "+", units: UnitSystem | null | undefined, lang: Lang): string | null {
  if (!Number.isFinite(weeklyKg) || weeklyKg <= 0) return null;
  const imperial = units === "imperial";
  const shown = Math.round((imperial ? weeklyKg * LB_PER_KG : weeklyKg) * 10) / 10;
  if (shown <= 0) return null;
  const unit = spellUnit(lang, imperial ? "lb" : "kg");
  const rate = `${sign}${numbers(lang)(shown)} ${unit}`;
  return fill(planCopyFor(lang).pacePerWeek, { rate });
}

/**
 * The pace picker's positive rate in the plan screen's short form (`0.3 kg / week`). No sign:
 * the picker's own echo already says the direction, and the figure appears once.
 */
export function paceRateLine(
  ratePerWeek: number,
  units: UnitSystem | null | undefined,
  lang: Lang,
): string | null {
  return weeklyPaceLine(ratePerWeek, "", units, lang);
}

/**
 * The same line split for the two-size big number both pace screens draw. The split is shared
 * because the decimal separator is localized — each client slicing for itself is how a comma
 * locale loses its figure size.
 */
export function paceRateParts(
  ratePerWeek: number,
  units: UnitSystem | null | undefined,
  lang: Lang,
): { line: string; num: string; rest: string } | null {
  const line = paceRateLine(ratePerWeek, units, lang);
  const num = line?.match(/^[\d.,]+/)?.[0] ?? "";
  return line === null || num === "" ? null : { line, num, rest: line.slice(num.length).trimStart() };
}

/**
 * The single pace caption under the gap/surplus (`−0.5 kg / week`, `−1.1 lb / week`, `+0.2 kg / week`),
 * computed from the plan's real applied calorie delta (`KCAL_PER_KG`). Returns `null` for maintain
 * (`deltaKcal === 0`) or when the rate rounds to 0.0 in the user's units.
 */
export function planPaceLine(
  deltaKcal: number,
  units: UnitSystem | null | undefined,
  lang: Lang,
): string | null {
  if (!Number.isFinite(deltaKcal) || deltaKcal === 0) return null;
  const weeklyKg = (Math.abs(deltaKcal) * 7) / KCAL_PER_KG;
  return weeklyPaceLine(weeklyKg, deltaKcal < 0 ? "−" : "+", units, lang);
}
