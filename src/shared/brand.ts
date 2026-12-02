// The app's brand as a value (ieat-app#2821). Copy carries `{app_name}` and `{domain}`; `branded` fills
// them where copy is resolved (`t` in lang.ts, `onboardingServedFor`, and the exported `DEFAULT_ONBOARDING_CONTENT`), so every accessor keeps its `(lang)` signature.
// This file imports nothing at runtime: lang.ts ships in the browser bundle and on Hermes.
//
// Grammar that assumes today's name, to review per language when a second brand has one:
// `rg "\p{L}['’]\{app\}|\{app\}[\p{L}'’-]"` — French/Catalan elision, Korean particles, Turkish
// vowel harmony, Finnish/Hungarian case endings, Indic suffixes after a hyphen.

export const APPS = ["eait", "calodex"] as const;
export type AppId = (typeof APPS)[number];

export interface Brand {
  readonly app: AppId;
  readonly name: string;
  readonly storeName: string;
  readonly domain: string;
  readonly mailFrom: string;
}

export const BRANDS: Readonly<Record<AppId, Brand>> = {
  eait: { app: "eait", name: "eait", storeName: "eait", domain: "eait.fit", mailFrom: "eait <login@eait.fit>" },
  // The sender stays on eait.fit until calodex.app has a verified mail domain (ieat-app#2840). Same App Store record.
  calodex: { app: "calodex", name: "Calodex", storeName: "Calodex: AI calorie tracker", domain: "calodex.app", mailFrom: "Calodex <login@eait.fit>" },
};

/**
 * The request header that picks the brand's words and mail sender. Never an auth, scoping, limit or
 * entitlement input. The one thing persisted from it is `push_tokens.app`, for push wording.
 */
export const APP_HEADER = "x-eait-app";

/** The brand a header or column names, or null when it names none. */
export const knownApp = (raw?: string | null): AppId | null => ((APPS as readonly string[]).includes(raw ?? "") ? (raw as AppId) : null);

/** The brand of anything that names none: the store app is Calodex (ieat-app#3154). */
export const DEFAULT_APP: AppId = "calodex";

/** `knownApp`, falling back to the default brand: for copy, where a wrong word beats a refusal. */
export const parseApp = (raw?: string | null): AppId => knownApp(raw) ?? DEFAULT_APP;

export const BRAND_TOKENS = ["app_name", "domain", "d_app_name", "qu_app_name", "app_name_s", "az", "Az", "app_name_tel", "nouvel"] as const;

/** What each token stands for. `d_app_name`/`qu_app_name` elide before a vowel or h (French, Catalan); `app_name_s` is the genitive ending (Swedish, Danish, Norwegian, German), an apostrophe after s, x or z. `az`/`Az` are the Hungarian definite article for the name ("az eait", "a Calodex"), `nouvel` the French "new" before the name ("nouvel eait", "nouveau Calodex"), `app_name_tel` its instrumental ("eait-tel", "Calodex-szel"). */
export const brandValues = (b: Brand = source()): Record<(typeof BRAND_TOKENS)[number], string> => {
  const elide = /^[aeiouhàâäéèêëîïôöùûüœ]/i.test(b.name);
  const huVowel = /^[aeiouáéíóöőúüű]/i.test(b.name);
  return {
    app_name: b.name,
    domain: b.domain,
    d_app_name: elide ? `d'${b.name}` : `de ${b.name}`,
    qu_app_name: elide ? `qu'${b.name}` : `que ${b.name}`,
    app_name_s: /[sxz]$/i.test(b.name) ? "'" : "s",
    nouvel: elide ? "nouvel" : "nouveau",
    az: huVowel ? "az" : "a",
    Az: huVowel ? "Az" : "A",
    app_name_tel: `${b.name}-${/[sxz]$/i.test(b.name) ? "szel" : "tel"}`,
  };
};

let source: () => Brand = () => BRANDS[DEFAULT_APP];
/**
 * The server points it at the request's brand (backend/brand.ts). A client with a non-default brand
 * must call it once before its first render; nothing outside the server does yet. Outside a request
 * and with no source installed the brand is `DEFAULT_APP`.
 */
export const setBrandSource = (src: () => Brand): void => { source = src; };
export const currentBrand = (): Brand => source();

const cache = new WeakMap<object, Map<AppId, unknown>>();
const fill = (s: string, b: Brand): string => {
  if (!s.includes("{")) return s;
  const v = brandValues(b);
  return s.replace(/\{(app_name|domain|d_app_name|qu_app_name|app_name_s|az|Az|app_name_tel|nouvel)\}/g, (_, k: keyof typeof v) => v[k]);
};

export function branded<T>(v: T, b: Brand = source()): T {
  if (typeof v === "string") return fill(v, b) as T;
  if (v === null || (typeof v !== "object" && typeof v !== "function")) return v;
  const obj = v as object;
  const hit = cache.get(obj)?.get(b.app);
  if (hit !== undefined) return hit as T;
  let out: unknown;
  // A function leaf is invoked as a FUNCTION, never looked up or dispatched as a method: no
  // receiver travels with it, and the `typeof` branch above is the callable check.
  if (typeof v === "function") out = (...a: unknown[]) => branded(Reflect.apply(v as (...x: unknown[]) => unknown, undefined, a), b);
  else if (Array.isArray(v)) {
    const m = v.map((x) => branded(x, b));
    out = m.every((x, i) => x === v[i]) ? v : m;
  } else if (Object.getPrototypeOf(v) === Object.prototype) {
    const e = Object.entries(v);
    const m = e.map(([k, x]) => [k, branded(x, b)] as const);
    // Nothing inside carried a token: hand back the table itself, so identity holds and nothing is copied.
    out = m.every(([, x], i) => x === e[i]![1]) ? v : Object.fromEntries(m);
  } else return v;
  let per = cache.get(obj);
  if (!per) cache.set(obj, (per = new Map()));
  per.set(b.app, out);
  return out as T;
}
