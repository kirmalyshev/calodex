// The example meal on the `example` beat (#4021): the admin's table, its save gate, and the row one
// reader is served. The rules are `onboarding-example.ts`; this is where they meet the store.

import {
  DEFAULT_EXAMPLE_TABLE, countryFromRegion, exampleFor, validateExampleTable,
  type ExampleMeal, type ExampleTable, type Lang, type ServedExample,
} from "@eait/shared";
import type { EngineDeps } from "./deps.ts";

/**
 * The saved table, or the seed when no admin has saved one — or when the saved one no longer
 * validates (a row written before a rule existed, or by hand), so a bad row is a log line, never a
 * 500 on `/v1/onboarding` and `/start`. The log names the fields, never their words.
 */
export async function onboardingExamples(deps: EngineDeps): Promise<ExampleTable> {
  const stored = await deps.store.getOnboardingExamples();
  if (stored === null) return DEFAULT_EXAMPLE_TABLE;
  const errors = validateExampleTable(stored);
  if (errors.length === 0) return stored;
  console.error(`[eait] onboarding_examples: stored table refused (${errors.map((e) => e.split(":")[0]).join(", ")}), serving the seed`);
  return DEFAULT_EXAMPLE_TABLE;
}

/** Replace the table after every check `validateExampleTable` makes, the photos against the store. */
export async function saveOnboardingExamples(
  deps: EngineDeps, raw: unknown,
): Promise<{ ok: true; table: ExampleTable } | { ok: false; errors: string[] }> {
  const shas = typeof raw === "object" && raw !== null
    ? Object.values(raw).flatMap((m) => (typeof (m as { photo?: unknown })?.photo === "string" ? [(m as { photo: string }).photo] : []))
    : [];
  const errors = validateExampleTable(raw, await deps.store.knownTemplateAssets(shas));
  if (errors.length > 0) return { ok: false, errors };
  const table = checkedFields(raw as ExampleTable);
  await deps.store.putOnboardingExamples(table);
  return { ok: true, table };
}

/** The table rebuilt from exactly the fields `validateExampleTable` checked, so nothing unchecked is stored. */
function checkedFields(table: ExampleTable): ExampleTable {
  const meal = (m: ExampleMeal): ExampleMeal => ({
    photo: m.photo, alt: m.alt, title: m.title, kcal: m.kcal, protein_g: m.protein_g, carbs_g: m.carbs_g, fat_g: m.fat_g,
    items: m.items.map((i) => ({ grams: i.grams, kcal: i.kcal, name: i.name })),
    flags: m.flags,
  });
  return Object.fromEntries(Object.entries(table).map(([k, m]) => [k, meal(m as ExampleMeal)])) as ExampleTable;
}

/**
 * The meal one reader sees. `places` are what might say where they are, most believed first (an
 * answered country, then a device or browser region); the first that names a country picks the row,
 * and none — unknown, `other`, absent — is the default.
 */
export async function servedExample(deps: EngineDeps, places: readonly (string | null | undefined)[], lang: Lang): Promise<ServedExample> {
  const country = places.map(countryFromRegion).find((c) => c !== "other") ?? "other";
  return exampleFor(await onboardingExamples(deps), country, lang);
}
