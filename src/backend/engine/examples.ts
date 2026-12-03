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
export async function onboardingExamples(deps: EngineDeps): Promise<{ table: ExampleTable; version: number }> {
  const stored = await deps.store.getOnboardingExamples();
  if (stored === null) return { table: DEFAULT_EXAMPLE_TABLE, version: 0 };
  // The full check (the claims sweep over every word) costs ~100 ms, so it runs once per stored
  // CONTENT per store, not per read. Keyed on a hash of the document, not the version: a hand edit or
  // a re-inserted row can change the table under the same version.
  if (isValid(deps.store, stored.table)) return stored;
  // The version stays the row's, so the admin's next save of the seed replaces the bad row.
  return { table: DEFAULT_EXAMPLE_TABLE, version: stored.version };
}

/** Whether a stored document validated, per store, by content hash; a refused one is logged once. */
const checked = new WeakMap<object, Map<bigint | number, boolean>>();

function isValid(store: object, table: ExampleTable): boolean {
  const key = Bun.hash(JSON.stringify(table));
  let seen = checked.get(store);
  if (!seen) checked.set(store, (seen = new Map()));
  const known = seen.get(key);
  if (known !== undefined) return known;
  const errors = validateExampleTable(table);
  if (errors.length > 0) {
    console.error(`[eait] onboarding_examples: stored table refused (${errors.map((e) => e.split(":")[0]).join(", ")}), serving the seed`);
  }
  // ponytail: one entry per distinct stored document; an admin saves a handful a year.
  seen.set(key, errors.length === 0);
  return errors.length === 0;
}

/**
 * Replace the table after every check `validateExampleTable` makes, the photos against the store,
 * if it is still at `version` — the one the admin read. `conflict`: another save landed since.
 */
export async function saveOnboardingExamples(
  deps: EngineDeps, raw: unknown, version: unknown,
): Promise<{ ok: true; table: ExampleTable; version: number } | { ok: false; errors: string[]; conflict?: true }> {
  if (!Number.isInteger(version) || (version as number) < 0 || (version as number) >= 2147483647) return { ok: false, errors: ["version: the version the table was read at is required"] };
  const shas = typeof raw === "object" && raw !== null
    ? Object.values(raw).flatMap((m) => (typeof (m as { photo?: unknown })?.photo === "string" ? [(m as { photo: string }).photo] : []))
    : [];
  const errors = validateExampleTable(raw, await deps.store.knownTemplateAssets(shas));
  if (errors.length > 0) return { ok: false, errors };
  const table = checkedFields(raw as ExampleTable);
  const saved = await deps.store.putOnboardingExamples(table, version as number);
  return saved === null
    ? { ok: false, conflict: true, errors: ["another save changed the table — reload it and save again"] }
    : { ok: true, table, version: saved };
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
  return exampleFor((await onboardingExamples(deps)).table, country, lang);
}
