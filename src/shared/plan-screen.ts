// What "Your plan" says, computed once for the phone and the web app: the goal line, the weight
// curve, the daily targets, "Your info" and the floor line. Every kcal figure is the server's
// (`explainTargets`), and the weight arc is `WeightsResponse.projection`; nothing is estimated here.

import type { PlanProjection } from "./contract.ts";
import { healthLabel } from "./health-copy.ts";
import { fill, kcalNumbers, numbers, spellUnit } from "./lang.ts";
import { maintainRange, weightDeltaDisplay, weightDisplay } from "./onboarding-chat.ts";
import { screenOptions, type OnboardingContent } from "./onboarding.ts";
import { planJourney, type PlanJourney } from "./plan-reveal.ts";
import { youCopyFor } from "./app/you-copy.ts";
import type { TargetBasis } from "./targets.ts";
import type { FoodTargets, Lang, Profile } from "./types.ts";

export interface PlanScreenInput {
  profile: Profile;
  targets: FoodTargets;
  basis: TargetBasis;
  /** `null` while the weights are loading, and whenever the server has no honest arc. */
  projection: PlanProjection | null;
  /** The weights have not answered and nothing is held for them. */
  pending?: boolean;
  content: OnboardingContent;
  lang: Lang;
  today: Date;
}

export interface PlanScreen {
  /** The goal line and the curve are still to come: a client keeps their place. */
  waiting: boolean;
  title: string | null;
  /** Under the title when keeping the weight. */
  range: string | null;
  curve: { heading: string; journey: PlanJourney; startLabel: string; targetLabel: string; aria: string } | null;
  daily: {
    heading: string;
    sub: string | null;
    kcal: number;
    macros: { kind: "protein" | "carbs" | "fat"; label: string; text: string }[];
  };
  infoHeading: string;
  infoSub: string;
  info: { id: "start" | "weight" | "goal" | "activity" | "satfat"; label: string; text: string }[];
  floor: string;
}

/** A goal line too long for one line breaks into two of like length. A script with no spaces wraps itself. */
export function balancedLines(line: string, oneLine = 24): string {
  if (line.length <= oneLine) return line;
  const mid = line.length / 2;
  let at = -1;
  for (let i = line.indexOf(" "); i !== -1; i = line.indexOf(" ", i + 1)) {
    if (at === -1 || Math.abs(i - mid) < Math.abs(at - mid)) at = i;
  }
  return at === -1 ? line : `${line.slice(0, at)}\n${line.slice(at + 1)}`;
}

/** A held arc stands in for the answer only while the profile it was drawn for has not moved. */
export function heldArc(held: PlanProjection | null, p: Profile): PlanProjection | null {
  return held && held.currentKg === p.weight_kg && held.targetKg === p.target_weight_kg ? held : null;
}

export function planScreen(input: PlanScreenInput): PlanScreen {
  const { profile: p, targets, basis, content, lang, today } = input;
  const P = content.plan;
  const n = numbers(lang);
  const gram = spellUnit(lang, "g");
  const weight = (kg: number) => weightDisplay(kg, p.units, lang);
  const maintain = p.goal === "maintain";
  // An arc is drawn only toward a target, from a known weight, inside the horizon.
  const arc = !maintain && input.projection && !input.projection.beyondHorizon ? input.projection : null;
  const current = arc?.currentKg ?? p.weight_kg;

  let title: string | null = null;
  let range: string | null = null;
  let curve: PlanScreen["curve"] = null;
  if (maintain && current !== null) {
    title = fill(P.goal.maintain, { kg: weight(current) });
    range = fill(P.goal.maintainRange, { range: maintainRange(current, p.units, lang) });
  } else if (arc) {
    const gain = arc.targetKg > arc.currentKg;
    title = fill(gain ? P.goal.gain : P.goal.lose, {
      kg: weightDeltaDisplay(arc.currentKg, arc.targetKg, p.units, lang), month: arc.month,
    });
    const startLabel = weight(arc.currentKg);
    const targetLabel = weight(arc.targetKg);
    curve = {
      heading: P.weightTitle,
      journey: planJourney(gain ? "gain" : "lose", today, arc.weeks, lang, targetLabel.length),
      startLabel,
      targetLabel,
      aria: fill(P.chart.estimateAria, { from: startLabel, to: targetLabel, month: arc.month }),
    };
  }

  const info: PlanScreen["info"] = [];
  const add = (id: PlanScreen["info"][number]["id"], label: string, text: string) => info.push({ id, label, text });
  if (arc) add("start", P.info.startWeight, weight(arc.startKg));
  // Once, when the start and today read the same.
  if (current !== null && (!arc || weight(arc.startKg) !== weight(current))) add("weight", healthLabel("weight_kg", lang), weight(current));
  const goalWeight = maintain
    ? current === null ? null : maintainRange(current, p.units, lang)
    : p.target_weight_kg === null ? null : weight(p.target_weight_kg);
  if (goalWeight !== null) add("goal", P.info.goalWeight, goalWeight);
  const activity = p.activity === null ? undefined : screenOptions(content, "activity")[p.activity]?.hint;
  if (activity) add("activity", healthLabel("activity", lang), activity);
  if (targets.satfat_g !== undefined && targets.satfat_g !== null) {
    add("satfat", P.satFat.label, fill(P.satFat.perDay, { g: `${n(targets.satfat_g)}${gram}` }));
  }

  const macro = (kind: "protein" | "carbs" | "fat", value: number) =>
    ({ kind, label: content.summary.macros[kind], text: `${n(value)}${gram}` });

  return {
    waiting: input.pending === true && !maintain && p.weight_kg !== null && p.target_weight_kg !== null,
    title,
    range,
    curve,
    daily: {
      heading: P.everyDay,
      sub: P.changeAnytime || null,
      kcal: targets.kcal,
      macros: [macro("protein", targets.protein_g), macro("carbs", targets.carbs_g), macro("fat", targets.fat_g)],
    },
    infoHeading: P.infoTitle,
    infoSub: P.basedOn,
    info,
    floor: fill(youCopyFor(lang).floorMarker, { floor: kcalNumbers(lang)(basis.floorKcal) }),
  };
}
