// The screen after payment: thanks, and this person's road from today's weight to the
// target, with up to three stops from their own answers. Pure: no clock, no React Native. The words
// are `personal-road-copy.ts`; the answers are quoted from the onboarding content.
//
// Weights and dates come from the plan (`projectGoal`, `projectionMonth`, `maintainRange`,
// `weightDisplay`). The one date computed here is the first kilogram's: 7 / kgPerWeek days.

import { dateMinus, localDate } from "./dates.ts";
import { dayMonthLong, t } from "./lang.ts";
import type { MealReminders } from "./meal-reminders.ts";
import { REMINDER_TIME } from "./notifications.ts";
import { barrierValues, screenOptions } from "./onboarding.ts";
import { maintainRange, weightDisplay } from "./onboarding-chat.ts";
import { onboardingContentFor } from "./onboarding-content.ts";
import { PERSONAL_ROAD_COPY, type PersonalRoadCopy } from "./personal-road-copy.ts";
import { projectGoal, projectionMonth } from "./projection.ts";
import type { TargetBasis } from "./targets.ts";
import { BARRIERS, SITUATIONS, type Barrier, type Lang, type Profile, type Situation } from "./types.ts";
import { LB_PER_KG } from "./ui/units.ts";

export type StopId = Barrier | Situation | "review";

export interface PersonalRoad {
  /** `open`: no weight or no target known, or the target is already reached. No date does not change the shape. */
  shape: "lose" | "gain" | "keep" | "open";
  title: string;
  start: { weight: string; label: string } | null;
  /** In the order of the road. `label` is the answer in the survey's words, or the date; `text` is our line. */
  stops: { id: StopId; label: string; text: string }[];
  /** The first kilogram (imperial: the first 2 lb). */
  first: { weight: string; label: string } | null;
  /** Keep: the corridor, `label` empty. `label` is also empty when the plan gives no date. */
  end: { weight: string; label: string } | null;
}

export interface PersonalRoadInput {
  profile: Profile;
  basis: TargetBasis;
  lang: Lang;
  now: Date;
  zone: string;
  /** The saved ones, else `DEFAULT_MEAL_REMINDERS`. */
  reminders: MealReminders;
  /** iOS said no: every stop that needs a push is left out. */
  pushRefused: boolean;
}

/** The order of the day along the road: two stops are sorted by it, and two never share one. */
const ROAD = ["lunch", "photo", "cafe", "portion", "snack", "chat", "evening", "rest", "progress"] as const;
type Moment = (typeof ROAD)[number];

const ANSWERS: Record<Barrier | Situation, { line: keyof PersonalRoadCopy; moment: Moment }> = {
  too_long: { line: "onePhoto", moment: "photo" },
  forgot: { line: "remindLunch", moment: "lunch" },
  invisible: { line: "eveningEvery", moment: "evening" },
  no_idea: { line: "askHint", moment: "chat" },
  stressful: { line: "skipDay", moment: "rest" },
  nobody: { line: "askChat", moment: "chat" },
  creeping: { line: "watchProgress", moment: "progress" },
  not_enough: { line: "gainEvening", moment: "evening" },
  workdays: { line: "remindLunch", moment: "lunch" },
  eating_out: { line: "cafePhoto", moment: "cafe" },
  cooking: { line: "ownPortion", moment: "portion" },
  snacks: { line: "snackPhoto", moment: "snack" },
  evenings: { line: "eveningSummary", moment: "evening" },
};

/** The barrier that names the goal's own failure, which a clash of moments never pushes out. */
const OWN: ReadonlySet<Barrier> = new Set(["creeping", "not_enough"]);

/**
 * One answer from each question. The second place is not left empty while a chosen answer has
 * another moment, whichever question it came from. On one moment twice the situation stays, except
 * against the goal's own barrier.
 */
function pick(barriers: Barrier[], situations: Situation[]): (Barrier | Situation)[] {
  const moment = (x: Barrier | Situation): Moment => ANSWERS[x].moment;
  const [b, s] = [barriers[0], situations[0]];
  let out: (Barrier | Situation | undefined)[];
  if (b && s && moment(b) !== moment(s)) out = [b, s];
  else {
    const first = (b && OWN.has(b) ? b : undefined) ?? s ?? b;
    out = [first, first && [...barriers, ...situations].find((x) => moment(x) !== moment(first))];
  }
  return out.filter((x) => x !== undefined).sort((x, y) => ROAD.indexOf(moment(x)) - ROAD.indexOf(moment(y)));
}

/**
 * ICU writes "апрель 2027 г." (ru, bg) and "квітень 2027 р." (uk); the screen drops the
 * abbreviation. The space before it is whatever white space the runtime's ICU wrote — an
 * ordinary one in bun, U+00A0 or U+202F on a phone — so `\s`, not a literal.
 */
export function dropYearAbbrev(month: string): string {
  return month.replace(/\s[гр]\.$/, "");
}

export function personalRoad(input: PersonalRoadInput): PersonalRoad {
  const { profile: p, basis, lang, now, zone, reminders } = input;
  const say = t(lang)(PERSONAL_ROAD_COPY);
  const fill = (text: string, token: string, value: string) => text.replace(`{${token}}`, value);
  const weight = (kg: number) => weightDisplay(kg, p.units, lang);

  const goal = p.goal ?? "maintain";
  const current = p.weight_kg;
  const target = goal === "maintain" ? current : p.target_weight_kg;
  // Already at or past the target: no road, so none can run the wrong way.
  const arrived = current !== null && target !== null
    && (goal === "lose" ? current <= target : goal === "gain" && current >= target);
  const shape = current === null || target === null || arrived ? "open" : goal === "maintain" ? "keep" : goal;

  // Calendar days in the account's zone, held at noon UTC so no offset moves the date.
  const today = localDate(zone, now);
  const dayLabel = (days: number) => dayMonthLong(lang).format(new Date(`${dateMinus(today, -days)}T12:00:00Z`));

  const evening = `${String(REMINDER_TIME.hour).padStart(2, "0")}:${String(REMINDER_TIME.minute).padStart(2, "0")}`;
  // A line that needs a push is left out before the rule picks, so the next answer takes its place.
  const can = (x: Barrier | Situation) => {
    const { moment } = ANSWERS[x];
    if (moment === "lunch") return !input.pushRefused && reminders.lunch.on;
    if (moment === "evening") return !input.pushRefused && reminders.evening !== false;
    return true;
  };
  const offered = barrierValues(goal);
  // The goal's own barrier goes first, then the survey's order.
  const barriers = BARRIERS.filter((x) => p.barriers?.includes(x) && offered.includes(x) && can(x))
    .sort((a, b) => Number(OWN.has(b)) - Number(OWN.has(a)));
  const situations = SITUATIONS.filter((x) => p.situations?.includes(x) && can(x));
  const content = onboardingContentFor(lang);
  const stops: PersonalRoad["stops"] = pick(barriers, situations).map((id) => {
    const barrier = (BARRIERS as readonly string[]).includes(id);
    const { line, moment } = ANSWERS[id];
    return {
      id,
      label: screenOptions(content, barrier ? "barrier" : "situation")[id]!.label,
      text: fill(say[line], "time", moment === "lunch" ? reminders.lunch.time : evening),
    };
  });

  const road: PersonalRoad = {
    shape,
    title: say.titleOpen,
    start: current === null ? null : { weight: weight(current), label: say.today },
    stops,
    first: null,
    end: null,
  };
  if (current === null || target === null || shape === "open") return road;

  if (shape === "keep") {
    road.title = fill(say.titleKeep, "weight", weight(current));
    road.end = { weight: maintainRange(current, p.units, lang), label: "" };
    stops.push({ id: "review", label: dayLabel(7), text: say.weighIn });
    return road;
  }

  const projection = projectGoal(p, basis);
  const dated = projection && !projection.beyondHorizon ? projection : null;
  road.title = fill(say.titleReach, "weight", weight(target));
  road.end = {
    weight: weight(target),
    label: dated
      ? fill(say.endByPlan, "month", dropYearAbbrev(projectionMonth(new Date(`${today}T12:00:00`), dated.weeks, lang)))
      : "",
  };
  const step = p.units === "imperial" ? 2 / LB_PER_KG : 1;
  if (dated && dated.kgToGo > step) {
    const next = weight(current + Math.sign(target - current) * step);
    // Never the goal or today's weight as SHOWN: whole pounds can round two weights into one.
    if (next !== road.end.weight && next !== road.start!.weight) {
      road.first = { weight: next, label: fill(say.aroundDate, "date", dayLabel(Math.round((7 * step) / dated.kgPerWeek))) };
    }
  }
  return road;
}
