// The rows one day is computed from: what was eaten, that day's Apple Health burn and the day before.
// Every engine function that needs a day's calories asks here; the arithmetic is `dayCalories` alone.

import {
  dateMinus, dayCalories, healthScore, verdictsFromTargets, visibleVerdicts,
  type DailyTotals, type DayCalories, type DayResponse, type FoodTargets, type MealItem, type MealRecord, type MealVerdicts, type Profile, type TargetBasis,
} from "@eait/shared";
import type { EngineDeps } from "./deps.ts";
import { catalogMicros } from "./ground.ts";

export interface LedgerDay {
  calories: DayCalories;
  /** The day's targets: its kcal is `calories.target`, and the macros follow it. */
  targets: FoodTargets;
  basis: TargetBasis;
  /** Apple Health's active energy that day; null with no reading or with the add-back off. */
  activeKcal: number | null;
}

/**
 * Any day from `since` on. `eaten` is for a caller that has just summed the day's own meals, so its
 * figures and its totals come from one read.
 */
export async function dayLedger(
  deps: EngineDeps, userId: string, profile: Profile, since: string,
): Promise<(date: string, eaten?: Pick<DailyTotals, "kcal" | "guessed">) => LedgerDay> {
  const [health, totals] = await Promise.all([
    profile.addback_burned ? deps.store.healthDaysSince(userId, since) : [],
    deps.store.totalsSince(userId, dateMinus(since, 1)),
  ]);
  const active = new Map(health.map((h) => [h.date, h.active_kcal]));
  const ate = new Map(totals.map((t) => [t.date, t]));
  return (date, eaten) => {
    const activeKcal = active.get(date) ?? null;
    return {
      ...dayCalories(profile, {
        eaten: eaten ?? ate.get(date) ?? { kcal: 0, guessed: false },
        activeKcal, yesterdayEaten: ate.get(dateMinus(date, 1))?.kcal ?? null,
      }),
      activeKcal,
    };
  };
}

/** One day's goal breakdown (`DayResponse.goal`), built in one place for the diary and the coach. */
export const dayGoal = ({ calories, basis, activeKcal }: LedgerDay): DayResponse["goal"] => ({
  plan: calories.plan, burned: calories.burned, rollover: calories.rollover,
  active: activeKcal, usual: basis.activityDeltaKcal, floor: basis.floorKcal,
});

/** One day's calories. Null without a profile. */
export async function dayOf(deps: EngineDeps, userId: string, date: string, eaten?: Pick<DailyTotals, "kcal" | "guessed">): Promise<LedgerDay | null> {
  const profile = await deps.store.getProfile(userId);
  return profile && (await dayLedger(deps, userId, profile, date))(date, eaten);
}

/** A meal's verdicts against its day's targets, and only the ones the account declared. */
function verdictsOf(
  a: { kcal: number; satfat_g: number; sodium_mg: number; items?: readonly MealItem[] }, targets: FoodTargets, profile: Profile,
): MealVerdicts {
  // Belt and braces, both cheap, both on a medical claim: derive only declared dimensions, then
  // filter for declared dimensions again.
  const verdicts = visibleVerdicts(verdictsFromTargets(a, targets), profile.restrictions);
  // A model 0 on a nutrient the catalog did not supply is "unknown", not "none": judging it
  // paints "on plan" over a figure nobody has.
  const known = catalogMicros(a.items ?? []);
  if (!(a.satfat_g > 0) && known.satfat_g === undefined) delete verdicts.ldl;
  if (!(a.sodium_mg > 0) && known.sodium_mg === undefined) delete verdicts.kidneys;
  return verdicts;
}

/** The verdicts of a meal about to be shown or written, on the day it belongs to. */
export async function gatedVerdicts(deps: EngineDeps, userId: string, a: {
  kcal: number; satfat_g: number; sodium_mg: number; items?: readonly MealItem[];
}, date: string): Promise<MealVerdicts> {
  const profile = await deps.store.getProfile(userId);
  if (!profile) return {};
  return verdictsOf(a, (await dayLedger(deps, userId, profile, date))(date).targets, profile);
}

/**
 * Stored meals as they are judged NOW. A day's target moves after a meal is written (a burn arrives,
 * yesterday is corrected), so the row's stored verdict is history and every read that shows a meal
 * comes through here.
 */
export async function judged<M extends MealRecord>(deps: EngineDeps, userId: string, meals: readonly M[]): Promise<M[]> {
  const profile = meals.length === 0 ? null : await deps.store.getProfile(userId);
  if (!profile) return [...meals];
  const on = await dayLedger(deps, userId, profile, meals.reduce((d, m) => (m.date < d ? m.date : d), meals[0]!.date));
  return meals.map((m) => judgedOn(on(m.date), profile, m));
}

/** `judged`, for a caller that already holds the ledger. */
export function judgedOn<M extends MealRecord>(day: LedgerDay, profile: Profile, m: M): M {
  const verdicts = verdictsOf(m, day.targets, profile);
  return { ...m, verdicts, healthScore: healthScore({ ...m, verdicts }, profile.restrictions) };
}
