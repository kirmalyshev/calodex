// The SET readers of the `restrictions` column. `targets.ts` keeps the single-tag cap vocabulary
// (the calorie floor's file, untouched); this adds the multi-diet read and the admin-managed
// medical option ids, which reach the coach prompt and never a cap.
import { DIETS, DIET_TAGS, MEDICAL_TAGS, isMedicalTag, type Diet, type MedicalTag } from "./targets.ts";

/** A medical answer: a capped tag, or an admin-managed `med_*` option from onboarding content. */
export type MedicalOptionId = MedicalTag | `med_${string}`;

/** An admin-managed medical option id (`med_` + a lowercase slug). It carries no cap rule. */
export const isCustomMedicalTag = (v: string): v is `med_${string}` => /^med_[a-z][a-z0-9_]{1,30}$/.test(v);

/** Any medical answer a profile may store. */
export const isMedicalOption = (v: string): v is MedicalOptionId => isMedicalTag(v) || isCustomMedicalTag(v);

/** Every diet the user selected, in vocabulary order; ["balanced"] when none is. */
export function dietsOf(restrictions: readonly string[]): Diet[] {
  const picked = DIET_TAGS.filter((t) => restrictions.includes(t));
  return picked.length ? picked : ["balanced"];
}

/** Toggle one diet in a multi-select: Balanced alone clears the rest; unticking the last diet lands on Balanced. */
export function toggleDiet(picked: readonly Diet[], value: Diet): Diet[] {
  if (value === "balanced") return ["balanced"];
  const next = new Set<Diet>(picked.filter((d) => d !== "balanced"));
  if (next.has(value)) next.delete(value);
  else next.add(value);
  const out = DIETS.filter((d) => next.has(d));
  return out.length ? out : ["balanced"];
}

/** The medical answers stored: capped tags in vocabulary order, then `med_*` ids sorted. */
export function medicalOptionsOf(restrictions: readonly string[]): MedicalOptionId[] {
  return [...MEDICAL_TAGS.filter((t) => restrictions.includes(t)), ...restrictions.filter(isCustomMedicalTag).sort()];
}
