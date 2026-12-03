// The example meal on the `example` beat (#4021): the admin's table, its save gate, and the row one
// reader is served. The rules are `onboarding-example.ts`; this is where they meet the store.

import {
  DEFAULT_EXAMPLE_TABLE, countryFromRegion, exampleFor, validateExampleTable,
  type ExampleTable, type Lang, type ServedExample,
} from "@eait/shared";
import type { EngineDeps } from "./deps.ts";

/** The saved table, or the seed when no admin has saved one. */
export async function onboardingExamples(deps: EngineDeps): Promise<ExampleTable> {
  return (await deps.store.getOnboardingExamples()) ?? DEFAULT_EXAMPLE_TABLE;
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
  await deps.store.putOnboardingExamples(raw as ExampleTable);
  return { ok: true, table: raw as ExampleTable };
}

/** The meal one reader sees. `country` is a code or a device region; anything else is the default. */
export async function servedExample(deps: EngineDeps, country: string | null, lang: Lang): Promise<ServedExample> {
  return exampleFor(await onboardingExamples(deps), countryFromRegion(country), lang);
}
