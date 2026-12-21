// The meals of an account's OWN day, for what is sent on its own clock (calodex_app#4899). The diary
// dates a meal in the instance's zone; a push goes out at the account's 20:30.
import { dateMinus, localDate, type MealRecord } from "@eait/shared";
import type { EngineDeps } from "./deps.ts";

/**
 * The day `meal` falls on in `zone`. A meal the clock dated (its date is its instant's day in the
 * instance's zone) follows the instant; one the person put on another day stays where they put it.
 */
const dayIn = (zone: string, instance: string, meal: Pick<MealRecord, "ts" | "date">): string =>
  meal.date === localDate(instance, new Date(meal.ts)) ? localDate(zone, new Date(meal.ts)) : meal.date;

/** The meals of `date` as `zone` counts it. The two zones are under a day apart, so the neighbours cover it. */
export async function mealsOfLocalDay(deps: EngineDeps, userId: string, zone: string, date: string): Promise<MealRecord[]> {
  if (zone === deps.config.timezone) return deps.store.mealsForDate(userId, date);
  const days = await Promise.all([dateMinus(date, 1), date, dateMinus(date, -1)].map((d) => deps.store.mealsForDate(userId, d)));
  return days.flat().filter((m) => dayIn(zone, deps.config.timezone, m) === date);
}
