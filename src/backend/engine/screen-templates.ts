// Onboarding screen templates (ieat-app#3167): the admin's verbs and the serving half.
//
// The admin page and the eait-admin MCP both reach these through `/admin/api/*`, so there is one
// set of rules for Kirill and the coordinator. Serving never throws: a template that cannot be
// read is a slot the client skips, and onboarding walks the compiled flow.

import {
  EXAMPLE_SEED_PHOTOS, isTimezone, keptStrings, localTime, ROUTES, pickArmScreen, resolveScreen, TEMPLATE_KEY, validateArmScreens, validateScreenTemplate,
  type ArmScreens, type Lang, type ScreenTemplateDraft, type ServedScreens, type TemplateSlot,
} from "@eait/shared";
import { imageMime } from "../llm/port.ts";
import type { OnboardingVariant } from "../store.ts";
import type { EngineDeps } from "./deps.ts";

type Result<T = object> = ({ ok: true } & T) | { ok: false; errors: string[]; conflict?: true };

/** The public URL an asset is fetched from. */
export const templateAssetUrl = (sha256: string) => ROUTES.onboardingAsset(sha256);

/** Append the next revision of `key`, after every check `validateScreenTemplate` makes. */
export async function saveScreenTemplate(
  deps: EngineDeps, adminId: string, key: string, raw: unknown,
): Promise<Result<{ version: number }>> {
  const draft = raw as ScreenTemplateDraft;
  if (!TEMPLATE_KEY.test(key)) return { ok: false, errors: ["key must be lowercase letters, digits and hyphens"] };
  const shas = Array.isArray(draft?.blocks)
    ? draft.blocks.flatMap((b) => (b?.type === "image" && typeof b.asset === "string" ? [b.asset] : []))
    : [];
  const errors = validateScreenTemplate(raw, await deps.store.knownTemplateAssets(shas));
  if (errors.length > 0) return { ok: false, errors };
  // Stored as validated: every language, cut to the keys a block reads, so nothing rides in unread.
  const { renderer, blocks, note } = draft;
  const saved = await deps.store.putScreenTemplate(key, { renderer, blocks, strings: keptStrings(draft), ...(note ? { note } : {}) }, adminId);
  return saved ? { ok: true, version: saved.version } : { ok: false, conflict: true, errors: ["another save took this version — save again"] };
}

/** Store an uploaded image, sniffed by its bytes and capped like a meal photo. */
export async function uploadTemplateAsset(deps: EngineDeps, bytes: Uint8Array): Promise<Result<{ sha256: string }>> {
  const mime = imageMime(bytes);
  if (!mime) return { ok: false, errors: ["only JPEG, PNG or WebP"] };
  if (bytes.byteLength > deps.config.maxUploadBytes) return { ok: false, errors: [`over ${deps.config.maxUploadBytes} bytes`] };
  const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  await deps.store.putTemplateAsset(sha256, mime, bytes);
  return { ok: true, sha256 };
}

/**
 * One asset for the public route, or null. A seed example meal's photo (#4021) is a file shipped in
 * `@eait/shared` named by its sha, so the seed needs no upload: the store first, then that file.
 */
export async function templateAsset(deps: EngineDeps, sha256: string) {
  const stored = await deps.store.templateAsset(sha256);
  const file = EXAMPLE_SEED_PHOTOS[sha256];
  if (stored || file === undefined) return stored;
  const bytes = new Uint8Array(await Bun.file(new URL(`../../shared/assets/img/${file}`, import.meta.url)).arrayBuffer());
  return { mime: imageMime(bytes) ?? "application/octet-stream", bytes };
}

/** The admin's list: the latest revision of every key. */
export async function listScreenTemplates(deps: EngineDeps) {
  return deps.store.listScreenTemplates();
}

/** One revision for the admin, or null. */
export async function screenTemplateRevision(deps: EngineDeps, key: string, version: number) {
  return deps.store.screenTemplate(key, version);
}

/** Every template revision an arm names that does not exist, as an error line. */
async function missingTemplates(deps: EngineDeps, screens: ArmScreens): Promise<string[]> {
  const errors: string[] = [];
  for (const [slot, entries] of Object.entries(screens)) {
    for (const [i, e] of (entries ?? []).entries()) {
      if (!(await deps.store.screenTemplate(e.template, e.version))) {
        errors.push(`screens.${slot}[${i}]: ${e.template}@${e.version} does not exist`);
      }
    }
  }
  return errors;
}

/** Set (or, with `{}`, clear) one draft arm's screens. Never on control: control is the compiled flow. */
export async function saveOnboardingVariantScreens(
  deps: EngineDeps, id: string, index: number, raw: unknown,
): Promise<Result> {
  const experiment = (await deps.store.listOnboardingExperiments()).find((e) => e.id === id);
  if (!experiment) return { ok: false, errors: ["experiment not found"] };
  if (!Number.isInteger(index) || index < 0 || index >= experiment.variants.length) return { ok: false, errors: ["no such variant"] };
  if (experiment.variants[index]!.control) return { ok: false, errors: ["the control arm walks the compiled flow — it takes no screens"] };
  if (experiment.status !== "draft") return { ok: false, errors: ["only a draft's arms take screens — a running arm is frozen"] };
  const errors = validateArmScreens(raw);
  if (errors.length > 0) return { ok: false, errors };
  const screens = raw as ArmScreens;
  const missing = await missingTemplates(deps, screens);
  if (missing.length > 0) return { ok: false, errors: missing };
  const empty = Object.keys(screens).length === 0;
  experiment.variants = experiment.variants.map((v, i) => {
    if (i !== index) return v;
    const { screens: _old, ...rest } = v;
    return empty ? rest : { ...rest, screens };
  });
  const wrote = await deps.store.putOnboardingExperiment(experiment, experiment.revision);
  return wrote ? { ok: true } : { ok: false, errors: ["the experiment changed under you — reload the page"] };
}

/** The errors that keep an experiment's screens from starting: a slot or a revision that is not valid now. */
export async function screensStartErrors(deps: EngineDeps, variants: readonly OnboardingVariant[]): Promise<string[]> {
  const errors: string[] = [];
  for (const [i, v] of variants.entries()) {
    if (!v.screens) continue;
    for (const e of [...validateArmScreens(v.screens), ...(await missingTemplates(deps, v.screens))]) errors.push(`arm ${i}: ${e}`);
  }
  return errors;
}

/** The highest renderer any arm's templates need; 0 when no arm has screens. */
export async function rendererNeeded(deps: EngineDeps, variants: readonly OnboardingVariant[]): Promise<number> {
  let need = 0;
  for (const v of variants) {
    for (const entries of Object.values(v.screens ?? {})) {
      for (const e of entries ?? []) {
        const t = await deps.store.screenTemplate(e.template, e.version);
        // A revision never saved (an arm written around `saveOnboardingVariantScreens`) cannot be drawn: nobody enrols.
        need = Math.max(need, t ? t.renderer : Number.POSITIVE_INFINITY);
      }
    }
  }
  return need;
}

/**
 * The arm's screens for this client, resolved in its language at the USER's local hour (Q1). A slot
 * none of whose entries holds now is absent, so the client walks the compiled beat there. Never throws.
 */
export async function servedScreens(
  deps: EngineDeps, variant: OnboardingVariant, lang: Lang, tz: string | null | undefined, renderer: number, at: Date,
): Promise<ServedScreens | undefined> {
  if (!variant.screens) return undefined;
  try {
    // Only to a client that can draw them; the words and the order still serve without.
    if ((await rendererNeeded(deps, [variant])) > renderer) return undefined;
    const hour = typeof tz === "string" && isTimezone(tz) ? Number(localTime(tz, at).slice(0, 2)) : null;
    const slots: ServedScreens["slots"] = {};
    for (const [slot, entries] of Object.entries(variant.screens) as [TemplateSlot, NonNullable<ArmScreens[TemplateSlot]>][]) {
      const pick = pickArmScreen(entries, hour);
      if (!pick) continue;
      const t = await deps.store.screenTemplate(pick.template, pick.version);
      const served = t ? resolveScreen(t, lang, templateAssetUrl) : null;
      if (served) slots[slot] = served;
      else console.error(`[eait] screen ${pick.template}@${pick.version} not served for ${lang}: ${t ? "a string is missing" : "no such revision"}`);
    }
    return Object.keys(slots).length > 0 ? { slots } : undefined;
  } catch (err) {
    console.error("[eait] screen template read failed", err);
    return undefined;
  }
}
