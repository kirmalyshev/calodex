// The localization spine (#358). Everything the app says in more than one language goes through
// here, and nothing else does.
//
// NO FRAMEWORK, AND THAT IS THE DESIGN RATHER THAN A SHORTCUT. This repo already stores copy as
// typed constants in `shared` that both clients import, and `Lang` already exists — so the
// change is to KEY those constants by language. An i18next or an ICU catalogue buys plural rules
// and runtime loading, neither of which eight compiled-in languages need, and each costs an
// extraction step plus `.json` bundles to keep in sync with the code that reads them.
//
// THE UNIT SYSTEM IS NOT THE LANGUAGE. `de` is metric, `en` is not automatically imperial, and
// nothing here may reach `shared/targets.ts`. A string table must never move the arithmetic.
//
// Numbers and dates are `Intl.NumberFormat` / `Intl.DateTimeFormat`, which Hermes and bun both
// have. `numbers` and `monthYear` below are the only two shapes this product needs, and every
// figure in every sentence goes through one of them rather than through a hand-written table.

import { branded } from "./brand.ts";
import { dateMinus, localDate } from "./dates.ts";
import { LANGS, type Lang } from "./types.ts";

/**
 * One phrase in every language it has been written in. `en` is REQUIRED and the rest are optional,
 * which is the type-level statement of the fallback rule below — and what lets a slice land one
 * surface at a time instead of demanding all eight before anything ships.
 *
 * Holds anything, not only strings: the tables here are the product's typed constants (option
 * lists, arrays of lines, whole content trees), not a flat string catalogue.
 */
export type Localized<T> = { en: T } & Partial<Record<Lang, T>>;

/**
 * Read a phrase in one language. Bound ONCE per screen (`const say = t(lang)`) and then applied,
 * so a renderer reads its language in one place rather than threading it through every call.
 *
 * A MISSING TRANSLATION FALLS BACK AT THE KEY, NEVER AT THE SCREEN. One untranslated button is a
 * wart; a screen that throws is a crash, and an unhandled render error is a process abort in a
 * Release build rather than a red box — the failure `AGENTS.md` records from the `as MealAnalysis`
 * casts. `en` is required by the type, so this cannot return undefined.
 */
const localizedMaps = new WeakMap<object, Map<string, unknown>>();

/**
 * The table's OWN entries as a Map. A language is a string across wire and worker boundaries, so
 * `entry[lang]` must never become a way to read Object's inherited methods (`constructor` and
 * friends); `Object.entries` copies only own properties, and the lookup after it is a Map's.
 */
const ownLocalizedEntries = <T>(entry: Localized<T>): Map<string, T> => {
  let map = localizedMaps.get(entry) as Map<string, T> | undefined;
  if (!map) {
    map = new Map(Object.entries(entry) as [string, T][]);
    localizedMaps.set(entry, map as Map<string, unknown>);
  }
  return map;
};

export const t = (lang: Lang) => <T>(entry: Localized<T>): T => branded(ownLocalizedEntries(entry).get(lang) ?? entry.en);

// The type itself, re-exported so a `ui/` module — which may not reach `types.ts` — can still
// name the language it formats in (ui.test.ts's allow-list is `./`, palette, design, lang).
export type { Lang };

/**
 * WHAT THE APP HAS WORDS FOR, which is not what the server accepts.
 *
 * `LANGS` is the set the server stores, the device locale narrows to, and the model already answers
 * in — a phone set to Russian gets Russian meal names today. This is the smaller set the app can
 * render ITSELF end to end, and it is what Settings offers: a language that falls back to English
 * on every screen is worse than one that is not on the list, because choosing it looks like a bug.
 *
 * IT IS AN HONEST LIST AND `localizedGaps` IS WHAT KEEPS IT HONEST. A language only belongs here
 * once every `Localized` table in the codebase carries it, and there is a test per workspace that
 * fails by name when one does not.
 *
 * `ar` is the one `Lang` not in it: stored and answered in since ieat-app#3310 — the coach's
 * replies are plain text — but not yet RENDERED, because the UI's RTL layout is #358's ruling.
 * Filtering rather than listing keeps the gate the same for the NEXT language: added to `LANGS`
 * without its tables, it lands here anyway and the tests fail by name.
 */
export const LANGS_READY: readonly Lang[] = LANGS.filter((l) => l !== "ar");

/**
 * Each language's name IN ITSELF, and deliberately not `Localized`.
 *
 * A list of languages written in the language the reader is trying to leave is the one list they
 * cannot read. Translating these would be the bug, so they are a plain record over every `Lang` —
 * including the ones not yet in `LANGS_READY`, so adding one there needs no edit here.
 */
export const LANG_LABEL: Record<Lang, string> = {
  en: "English",
  fr: "Français",
  de: "Deutsch",
  it: "Italiano",
  es: "Español",
  vi: "Tiếng Việt",
  id: "Bahasa Indonesia",
  ru: "Русский",
  "pt-BR": "Português (Brasil)",
  ja: "日本語",
  ko: "한국어",
  "zh-Hans": "简体中文",
  "zh-Hant": "繁體中文",
  tr: "Türkçe",
  pl: "Polski",
  nl: "Nederlands",
  uk: "Українська",
  sv: "Svenska",
  th: "ไทย",
  hi: "हिन्दी",
  cs: "Čeština",
  ro: "Română",
  el: "Ελληνικά",
  hu: "Magyar",
  da: "Dansk",
  fi: "Suomi",
  no: "Norsk",
  sk: "Slovenčina",
  hr: "Hrvatski",
  sl: "Slovenščina",
  ca: "Català",
  ms: "Bahasa Melayu",
  "pt-PT": "Português (Portugal)",
  bn: "বাংলা",
  gu: "ગુજરાતી",
  kn: "ಕನ್ನಡ",
  ml: "മലയാളം",
  mr: "मराठी",
  or: "ଓଡ଼ିଆ",
  pa: "ਪੰਜਾਬੀ",
  ta: "தமிழ்",
  te: "తెలుగు",
  ar: "العربية",
  bg: "Български",
  sq: "Shqip",
};

/**
 * Each language's flag, for the welcome's language chip ("🇺🇸 EN", ieat-app#2050) — the chip's
 * code is the `Lang` itself, upper-cased. A flag marks the chip, never names the language: the
 * picker it opens lists `LANG_LABEL`. English is the US flag because the design draws it so.
 */
export const LANG_FLAG: Record<Lang, string> = {
  en: "🇺🇸",
  fr: "🇫🇷",
  de: "🇩🇪",
  it: "🇮🇹",
  es: "🇪🇸",
  vi: "🇻🇳",
  id: "🇮🇩",
  ru: "🇷🇺",
  "pt-BR": "🇧🇷",
  ja: "🇯🇵",
  ko: "🇰🇷",
  "zh-Hans": "🇨🇳",
  "zh-Hant": "🇹🇼",
  tr: "🇹🇷",
  pl: "🇵🇱",
  nl: "🇳🇱",
  uk: "🇺🇦",
  sv: "🇸🇪",
  th: "🇹🇭",
  hi: "🇮🇳",
  cs: "🇨🇿",
  ro: "🇷🇴",
  el: "🇬🇷",
  hu: "🇭🇺",
  da: "🇩🇰",
  fi: "🇫🇮",
  no: "🇳🇴",
  sk: "🇸🇰",
  hr: "🇭🇷",
  sl: "🇸🇮",
  ca: "🇪🇸",
  ms: "🇲🇾",
  "pt-PT": "🇵🇹",
  bn: "🇧🇩",
  gu: "🇮🇳",
  kn: "🇮🇳",
  ml: "🇮🇳",
  mr: "🇮🇳",
  or: "🇮🇳",
  pa: "🇮🇳",
  ta: "🇮🇳",
  te: "🇮🇳",
  ar: "🇸🇦",
  bg: "🇧🇬",
  sq: "🇦🇱",
};

/**
 * The BCP-47 tag each language formats numbers and dates with.
 *
 * A `Lang` IS NOT A LOCALE, which is why this table exists rather than passing the code straight to
 * `Intl`. Bare `en` resolves to US conventions in most ICU builds, and this product is metric,
 * Berlin-based and writes kilograms — so English here is `en-GB`. The rest name their principal
 * region, so a reader gets their own grouping and their own month names.
 *
 * NOT A UNIT SYSTEM. `Intl.NumberFormat` is asked for a decimal, never for a measurement, so
 * nothing on this line can turn a kilogram into a pound. `targets.ts` is untouched by any of it.
 */
export const LANG_TAG: Record<Lang, string> = {
  en: "en-GB",
  fr: "fr-FR",
  de: "de-DE",
  it: "it-IT",
  es: "es-ES",
  vi: "vi-VN",
  id: "id-ID",
  ru: "ru-RU",
  "pt-BR": "pt-BR",
  ja: "ja-JP",
  ko: "ko-KR",
  "zh-Hans": "zh-Hans-CN",
  "zh-Hant": "zh-Hant-TW",
  tr: "tr-TR",
  pl: "pl-PL",
  nl: "nl-NL",
  uk: "uk-UA",
  sv: "sv-SE",
  th: "th-TH-u-ca-gregory",
  hi: "hi-IN",
  cs: "cs-CZ",
  ro: "ro-RO",
  el: "el-GR",
  hu: "hu-HU",
  da: "da-DK",
  fi: "fi-FI",
  no: "no-NO",
  sk: "sk-SK",
  hr: "hr-HR",
  sl: "sl-SI",
  ca: "ca-ES",
  ms: "ms-MY",
  "pt-PT": "pt-PT",
  bn: "bn-BD-u-nu-latn",
  gu: "gu-IN-u-nu-latn",
  kn: "kn-IN-u-nu-latn",
  ml: "ml-IN-u-nu-latn",
  mr: "mr-IN-u-nu-latn",
  or: "or-IN-u-nu-latn",
  pa: "pa-IN-u-nu-latn",
  ta: "ta-IN-u-nu-latn",
  te: "te-IN-u-nu-latn",
  // Latin digits, the same pick the Indic scripts above made: the app's figures are all written
  // Western-Arabic, and RTL's own pass is #358's.
  ar: "ar-EG-u-nu-latn",
  bg: "bg-BG",
  sq: "sq-AL",
};

/**
 * Weekday names for a language a runtime ICU may not carry AT ALL. A slim ICU (Chromium's
 * non-full build, which headless runs ship) CLAIMS `sq-XK` yet formats root English — no tag
 * reaches Albanian because the data is absent, and the sq week strip read MON…SUN inside an
 * Albanian app (ieat-app#3371). CLDR's own forms, copied verbatim (checked against full ICU:
 * short hën mar mër enj pre sht die, narrow h m m e p sh d, long e hënë…e diel) — gated by
 * `intlDataMissing` so an engine that has the data still formats it, and this is a floor rather
 * than a second table.
 * Only the PURE-weekday surfaces are floored — the strip letters and the streak card's weekday.
 * Compound formats (`dayLabel`, `weekdayDayMonthAt`, `monthYear`) are knowingly not: on an engine
 * missing the language their month names are absent too, so splicing a weekday token into an
 * otherwise-English date would fix nothing.
 */
const WEEKDAY_SHORT_FALLBACK: Partial<Record<Lang, string[]>> = {
  sq: ["hën", "mar", "mër", "enj", "pre", "sht", "die"],
};
const WEEKDAY_NARROW_FALLBACK: Partial<Record<Lang, string[]>> = {
  sq: ["h", "m", "m", "e", "p", "sh", "d"],
};
const WEEKDAY_LONG_FALLBACK: Partial<Record<Lang, string[]>> = {
  sq: ["e hënë", "e martë", "e mërkurë", "e enjte", "e premte", "e shtunë", "e diel"],
};

/**
 * True when the engine holds NO locale data for the language. A claimed regional variant is not
 * proof — `supportedLocalesOf` answers `sq-XK` on an ICU whose sq data is English root — but
 * the BARE base tag it refuses is the tell that nothing is there to format with. `lookup`, not
 * the default `best fit`: an engine may best-fit `sq` to its dataless `sq-XK` entry and answer
 * `["sq"]`, which would gate the floor off on exactly the build that needs it — lookup never
 * climbs to a more specific tag.
 */
const intlDataMissing = (lang: Lang): boolean => {
  const base = LANG_TAG[lang].replace(/-.*/, "");
  return Intl.DateTimeFormat.supportedLocalesOf([base], { localeMatcher: "lookup" }).length === 0;
};

/**
 * HERMES DROPS `-u-nu`. Every Arabic and Indic tag above asks for Latin digits — the product's
 * pick, "the app's figures are all written Western-Arabic" — and Node's ICU honours it, so no test
 * run sees the engine that does not: Hermes on iOS answers Arabic-Indic anyway (ieat-app#3341).
 * Every string a formatter emits is folded back to Latin here — a no-op where the tag was
 * honoured, the pick where it was not.
 */
const INDIC_DIGITS = "٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹";
export const latn = (s: string): string => s.replace(/[٠-٩۰-۹]/g, (d) => `${INDIC_DIGITS.indexOf(d) % 10}`);

/** `Intl.NumberFormat` whose digits `latn` guarantees, for the engines that drop `-u-nu`. */
const nf = (lang: Lang, opts: Intl.NumberFormatOptions): { format: (x: number) => string } => {
  const f = new Intl.NumberFormat(LANG_TAG[lang], opts);
  return { format: (x) => latn(f.format(x)) };
};

/** `Intl.DateTimeFormat` whose digits `latn` guarantees, for the engines that drop `-u-nu`. */
const df = (lang: Lang, opts: Intl.DateTimeFormatOptions): { format: (d: Date) => string } => {
  const f = new Intl.DateTimeFormat(LANG_TAG[lang], opts);
  return { format: (d) => latn(f.format(d)) };
};

/**
 * Every figure in every sentence this product writes.
 *
 * ONE SHAPE, because the thread only ever writes one: a whole number, or one decimal place when
 * there is one to keep ("92.4kg", never "92.40kg" and never "1454"). It was
 * `toLocaleString("en-US")` in four files, which is a German reading their own weight with a
 * decimal point and their calorie target with a comma for a thousand.
 *
 * Bound once per surface, like `t`.
 */
export const numbers = (lang: Lang) => {
  const whole = wholeNumbers(lang);
  const tenth = nf(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return (x: number): string =>
    Math.round(x * 10) % 10 === 0 ? whole(x) : tenth.format(Math.round(x * 10) / 10);
};

/**
 * A figure ROUNDED TO A WHOLE NUMBER, which is what the thread and the 20:30 line write.
 *
 * TWO HELPERS AND NOT ONE, because the two are about different things. A WEIGHT keeps its tenth —
 * "93.5kg" is a number somebody typed and 93 is a different weight. A kcal or a gram of protein
 * does not: they are estimates from a photo, and "74.8 of the 104g protein" claims a precision the
 * analyzer does not have. That distinction was two private `n()` helpers in two files before #358,
 * and unifying them on the wrong one is how the protein figure grew a decimal point.
 */
export const wholeNumbers = (lang: Lang) => {
  const format = nf(lang, { maximumFractionDigits: 0 });
  return (x: number): string => format.format(Math.round(x));
};

/**
 * A KCAL FIGURE — `wholeNumbers` with the grouping off ("1434", never "1 434" or "1,434", ieat-app#1364).
 * One formatter for every kcal figure on every surface; grams and weights keep `wholeNumbers`/`numbers`.
 */
export const kcalNumbers = (lang: Lang) => {
  const format = nf(lang, { maximumFractionDigits: 0, useGrouping: false });
  return (x: number): string => format.format(Math.round(x));
};

/** A share of the day as the language writes a percentage ("44%", "%44", "44 %"), from a 0–1 fraction. */
export const percentNumbers = (lang: Lang) => {
  const format = nf(lang, { style: "percent", maximumFractionDigits: 0 });
  return (x: number): string => format.format(x);
};

/**
 * ALWAYS one decimal — the opposite of `numbers`' "keeps a tenth when there is one". The BMI
 * figure is the case (#174): a BMI is written 25.0 even when it is 25.00, because the scale's
 * meaning lives in the decimal.
 */
export const decimalNumbers = (lang: Lang) => {
  const format = nf(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return (x: number): string => format.format(Math.round(x * 10) / 10);
};

/** The decimal mark a language writes inside a typed number ("." or "," for the shipped languages). */
export const decimalSeparator = (lang: Lang): string =>
  decimalNumbers(lang)(0).match(/0([^0-9])0/)?.[1] ?? ".";

/**
 * A typed decimal field's display formatter: no grouping, because a field is not a sentence, and
 * the language's own decimal mark. `numbers` localizes a figure already written into copy; this is
 * for the value a user can still edit.
 */
export const decimalInputNumbers = (lang: Lang) => {
  const mark = decimalSeparator(lang);
  return (x: number): string => {
    const rounded = Math.round(x * 10) / 10;
    const canonical = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
    return canonical.replace(".", mark);
  };
};

/**
 * The text of a typed decimal field, cleaned rather than interpreted. ASCII digits stay digits,
 * either keyboard decimal mark becomes the language's own, letters drop out, and only the first
 * decimal mark survives — the display-side half of `parseDecimalInput`.
 */
export const cleanDecimalInput = (lang: Lang, raw: string): string => {
  const mark = decimalSeparator(lang);
  let seen = false;
  let out = "";
  for (const ch of raw.trim()) {
    if (/[0-9]/.test(ch)) {
      out += ch;
    } else if (ch === mark || ch === "." || ch === ",") {
      if (!seen) {
        out += mark;
        seen = true;
      }
    }
  }
  return out;
};

/** A typed decimal as a number, through the language's mark; either keyboard mark is accepted. */
export const parseDecimalInput = (lang: Lang, raw: string): number => {
  const clean = cleanDecimalInput(lang, raw);
  return clean === "" ? NaN : Number(clean.replace(decimalSeparator(lang), "."));
};

/**
 * A WHOLE NUMBER CARRYING ITS SIGN — "+450", "−500" — for the deltas the boards draw signed (the
 * basis rows' "your days" and "your pace"). Hermes' `Intl.NumberFormat` silently ignores
 * `signDisplay` (#333), so the sign is stapled on here — "+" for a gain, U+2212 for a loss — and
 * `Intl` is asked only for the magnitude, which it does localize. A small cut keeps its sign: a
 * pace of −0.3 rounds to −0 and reads "−0", exactly as `signDisplay: "always"` drew it.
 */
export const signedWholeNumbers = (lang: Lang) => {
  const format = nf(lang, { maximumFractionDigits: 0 });
  return (x: number): string => {
    const rounded = Math.round(x);
    return (rounded < 0 || Object.is(rounded, -0) ? "−" : "+") + format.format(Math.abs(rounded));
  };
};

/**
 * The step a guessed figure is rounded to: ten (#47). One number per thing, never a number and its
 * error — so a guess shows itself by its PRECISION ("about 1 820"), not by a ± or a band beside it.
 * Ten keeps a day of 1 822 reading 1 820, where fifty would move it to 1 800.
 */
const GUESS_STEP = 10;

/**
 * A guessed figure's own value, rounded to the step.
 *
 * A VALUE, NOT A FORMATTER, because `dayBudget` has to subtract AFTER rounding: the headline and
 * the line under it are one subtraction apart, and rounding each at format time makes "about
 * 1 820 eaten" and "about 280 left" add up to something that is not the plan. The step divides
 * itself, so a figure already rounded comes back unchanged.
 */
export const toGuessStep = (x: number): number => Math.round(x / GUESS_STEP) * GUESS_STEP;

/**
 * How this language SPELLS the kilocalorie, for the four places that concatenate it onto a figure.
 *
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 * A SPELLING, NOT A UNIT. This is the same quantity in all eight — nothing here picks a different
 * unit, and `targets.ts` is as untouched by it as by `LANG_TAG`. Russian writes the kilocalorie in
 * Cyrillic and the other seven use the Latin symbol; that is the `LANG_LABEL` situation, not the
 * imperial one, and the distinction is the whole reason this constant is allowed to exist.
 *
 * WHY IT EXISTS AT ALL. Every sentence that mentions kcal carries the word in its own template, so
 * this is only for the figures code builds: the plan card's headline, the diary's, and a Telegram
 * meal line. Those sat next to translated prose — a Russian plan card read "1 500kcal" with
 * "Порог — 1500ккал." two lines under it, on one card.
 *
 * A CHART AXIS IS STILL NOT PROSE. `HEALTH_FIELDS.unit` stays SI (`kg`, `km`, `ms`, `ml/kg/min`)
 * and this does not license changing it: an axis label is a symbol beside a scale, and what made
 * these four wrong is that they are read inside a sentence. `spellUnit` below is that same test
 * applied to the other units, for the one place they are read inside one.
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 */
export const UNIT_KCAL: Record<Lang, string> = {
  en: "kcal", fr: "kcal", de: "kcal", it: "kcal", es: "kcal", vi: "kcal", id: "kcal", ru: "ккал",
  "pt-BR": "kcal", ja: "kcal", ko: "kcal", "zh-Hans": "千卡", "zh-Hant": "大卡", tr: "kcal", pl: "kcal", nl: "kcal",
  uk: "ккал", sv: "kcal", th: "kcal", hi: "kcal", cs: "kcal", ro: "kcal", el: "kcal", hu: "kcal",
  da: "kcal", fi: "kcal", no: "kcal", sk: "kcal", hr: "kcal", sl: "kcal", ca: "kcal", ms: "kcal", "pt-PT": "kcal",
  bn: "kcal", gu: "kcal", kn: "kcal", ml: "kcal", mr: "kcal", or: "kcal", pa: "kcal", ta: "kcal", te: "kcal",
  ar: "kcal",
  bg: "ккал", sq: "kcal",
};

/**
 * How this language spells a `HEALTH_FIELDS.unit`, for the ONE place a unit is read aloud.
 *
 * ON AN AXIS, DO NOT CALL THIS. `HEALTH_FIELDS.unit` is the axis's own symbol beside a scale and
 * stays SI, exactly as `UNIT_KCAL`'s note above says. What this is for is `trendSummary`, which is
 * the chart rendered as a SENTENCE for VoiceOver — so by the rule that made the four kcal sites
 * wrong, a Russian hearing "девяносто четыре точка два kg" mid-clause is the same defect.
 *
 * Only Cyrillic differs; the other seven use the Latin symbol and fall through unchanged. An
 * unknown unit is returned as it came, because a unit this table has never heard of is more likely
 * a new field than a translation gap, and a `%` is a `%` everywhere.
 */
const UNIT_SPELLING: Partial<Record<Lang, Record<string, string>>> = {
  ru: { kg: "кг", cm: "см", km: "км", g: "г", mg: "мг", min: "мин", ms: "мс", bpm: "уд/мин",
        kcal: "ккал", "ml/kg/min": "мл/кг/мин" },
  uk: { kg: "кг", cm: "см", km: "км", g: "г", mg: "мг", min: "хв", ms: "мс", bpm: "уд/хв",
        kcal: "ккал", "ml/kg/min": "мл/кг/хв" },
  bg: { kg: "кг", cm: "см", km: "км", g: "г", mg: "мг", min: "мин", ms: "мс", bpm: "уд/мин",
        kcal: "ккал", "ml/kg/min": "мл/кг/мин" },
  // Only the two that are WORDS rather than symbols. `kg`, `cm`, `km`, `ms`, `%` and
  // `ml/kg/min` are the same in both, and de/fr/it/es need nothing at all.
  // `bpm` is the one unit here that is not an SI symbol but an abbreviated PHRASE, so it is
  // the one that translates. Spanish writes `latidos por minuto`; fr/it/de all use `bpm`.
  es: { bpm: "lpm" },
  vi: { min: "phút", bpm: "nhịp/phút" },
  id: { min: "menit", bpm: "denyut/menit" },
};

export const spellUnit = (lang: Lang, unit: string): string => UNIT_SPELLING[lang]?.[unit] ?? unit;

/**
 * One `{placeholder}` per declared key, and a key with nothing to fill it left alone.
 *
 * Left alone rather than blanked, because a brace on screen is a bug somebody reports and a silent
 * gap in a sentence is one nobody does. The copy tables' own tests assert every table fills.
 *
 * It was born in `onboarding-chat.ts` and copied privately into three more modules; it lives here
 * now so a copy table can fill a template without importing that file's whole graph — a phone
 * shipped "13 {unit}" because the only formatter cheap enough to reach took a `Record` that let
 * the caller forget a key (kirmalyshev-org/ieat-app#1010). A template that must not ship raw is
 * filled by ONE function beside its table, not by callers holding this.
 */
export const fill = (template: string, params: Record<string, string>): string =>
  template.replace(/\{(\w+)\}/g, (whole, key: string) => params[key] ?? whole);

/**
 * A month and a year, as the plan's projection names one: "November 2026", "novembre 2026".
 *
 * `Intl.DateTimeFormat` rather than a table of month names. `projection.ts` used to carry twelve
 * English strings and a comment saying Hermes had once answered a numeric month for
 * `toLocaleString` — that was a reduced-ICU build, both runtimes this ships on carry a full one,
 * and twelve names in a table is eighty-four names the day a second language lands.
 */
export const monthYear = (lang: Lang, at: Date): string =>
  df(lang, { month: "long", year: "numeric", timeZone: "UTC" }).format(at);

/**
 * A `YYYY-MM` as the picker's month title, in the reader's language: "August 2026",
 * "août 2026". The calendar maths stay in `dates.ts`; the SPOKEN form is `monthYear`'s, because a
 * `YYYY-MM` hardcoded to `en-GB` is how the title stayed English under a German account (#1464).
 */
export const monthLabel = (lang: Lang, month: string): string =>
  monthYear(lang, new Date(`${month}-01T12:00:00Z`));

/** "31 December" in the reader's language: a date on the road after payment. French writes the first as "1er", which `Intl` does not. */
export const dayMonthLong = (lang: Lang) => {
  const f = df(lang, { timeZone: "UTC", day: "numeric", month: "long" });
  return { format: (d: Date): string => (lang === "fr" ? f.format(d).replace(/^1 /, "1er ") : f.format(d)) };
};

/** "24 Aug" in the reader's language — the day-of-month axes (trend charts, the weight chart). */
export const dayMonth = (lang: Lang) =>
  df(lang, { timeZone: "UTC", day: "numeric", month: "short" });

/**
 * A `YYYY-MM-DD` day as "24 Aug", the year joining when it is not `today`'s: an "All" axis that
 * began "21 May" read as later than 1Y's "3 Oct" when it was a year earlier (ieat-app#1230).
 */
export const dayMonthOn = (lang: Lang, date: string, today: string): string =>
  df(lang, {
    timeZone: "UTC", day: "numeric", month: "short", ...(date.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }),
  }).format(new Date(`${date}T12:00:00Z`));

/**
 * An INSTANT's day — "26 Sep", the year joining only when it is not this one — in the ACCOUNT's
 * zone. For `YYYY-MM-DD` day strings (which are already dates, not instants) use `dayMonth` on a
 * UTC noon anchor instead.
 */
export const dayMonthAt = (lang: Lang, zone: string, at: Date): string => {
  const sameYear = localDate(zone, at).slice(0, 4) === localDate(zone).slice(0, 4);
  return df(lang, {
    day: "numeric", month: "short", timeZone: zone, ...(sameYear ? {} : { year: "numeric" }),
  }).format(at);
};

/** "Sat 26 Sep" — a short weekday with the day, for "until {date}" style lines. Account's zone. */
export const weekdayDayMonthAt = (lang: Lang, zone: string, at: Date): string =>
  df(lang, {
    weekday: "short", day: "numeric", month: "short", timeZone: zone,
  }).format(at);

/**
 * The two days a person has a WORD for, in the sentence case each language writes mid-sentence.
 *
 * A hand table and not `Intl.RelativeTimeFormat`: Hermes carries `Intl.Collator`,
 * `Intl.DateTimeFormat` and `Intl.NumberFormat` only (`src/mobile/AGENTS.md`), and `new` on the
 * rest is `undefined` used as a constructor — a process abort on a real phone that a browser
 * never shows.
 */
export const DAY_WORDS: Localized<{ today: string; yesterday: string }> = {
  en: { today: "today", yesterday: "yesterday" },
  fr: { today: "aujourd'hui", yesterday: "hier" },
  de: { today: "heute", yesterday: "gestern" },
  it: { today: "oggi", yesterday: "ieri" },
  es: { today: "hoy", yesterday: "ayer" },
  vi: { today: "hôm nay", yesterday: "hôm qua" },
  id: { today: "hari ini", yesterday: "kemarin" },
  ru: { today: "сегодня", yesterday: "вчера" },
  "pt-BR": { today: "hoje", yesterday: "ontem" },
  ja: { today: "今日", yesterday: "昨日" },
  ko: { today: "오늘", yesterday: "어제" },
  "zh-Hans": { today: "今天", yesterday: "昨天" },
  "zh-Hant": { today: "今天", yesterday: "昨天" },
  tr: { today: "bugün", yesterday: "dün" },
  pl: { today: "dzisiaj", yesterday: "wczoraj" },
  nl: { today: "vandaag", yesterday: "gisteren" },
  uk: { today: "сьогодні", yesterday: "учора" },
  sv: { today: "idag", yesterday: "igår" },
  th: { today: "วันนี้", yesterday: "เมื่อวาน" },
  hi: { today: "आज", yesterday: "कल" },
  cs: { today: "dnes", yesterday: "včera" },
  ro: { today: "astăzi", yesterday: "ieri" },
  el: { today: "σήμερα", yesterday: "χθες" },
  hu: { today: "ma", yesterday: "tegnap" },
  da: { today: "i dag", yesterday: "i går" },
  fi: { today: "tänään", yesterday: "eilen" },
  no: { today: "i dag", yesterday: "i går" },
  sk: { today: "dnes", yesterday: "včera" },
  hr: { today: "danas", yesterday: "jučer" },
  sl: { today: "danes", yesterday: "včeraj" },
  ca: { today: "avui", yesterday: "ahir" },
  ms: { today: "hari ini", yesterday: "semalam" },
  "pt-PT": { today: "hoje", yesterday: "ontem" },
  bn: { today: "আজ", yesterday: "গতকাল" },
  gu: { today: "આજે", yesterday: "ગઈકાલે" },
  kn: { today: "ಇಂದು", yesterday: "ನಿನ್ನೆ" },
  ml: { today: "ഇന്ന്", yesterday: "ഇന്നലെ" },
  mr: { today: "आज", yesterday: "काल" },
  or: { today: "ଆଜି", yesterday: "ଗତକାଲି" },
  pa: { today: "ਅੱਜ", yesterday: "ਕੱਲ੍ਹ" },
  ta: { today: "இன்று", yesterday: "நேற்று" },
  te: { today: "ఈరోజు", yesterday: "నిన్న" },
  bg: { today: "днес", yesterday: "вчера" },
  sq: { today: "sot", yesterday: "dje" },
};

/**
 * How a stored `YYYY-MM-DD` is spoken to a person, in the reader's language.
 *
 * An ISO date is a machine's format. "Logging to 2026-08-27 — look right?" asks the user to parse a
 * timestamp in order to answer a yes/no question about their lunch, and the diary's own header said
 * the same thing.
 *
 * Sentence form ("today", not "Today"), because most uses here are mid-sentence; a heading applies
 * `textTransform: "capitalize"` rather than this returning two shapes.
 */
export function dayLabel(lang: Lang, date: string, today: string): string {
  const words = t(lang)(DAY_WORDS);
  if (date === today) return words.today;
  if (date === dateMinus(today, 1)) return words.yesterday;
  // Midday UTC, so the label cannot slip a day on either side of the date line while formatting a
  // value that carries no time at all.
  return df(lang, {
    timeZone: "UTC", weekday: "short", day: "numeric", month: "short",
  }).format(new Date(`${date}T12:00:00Z`)).replace(",", "");
}

/** "9:41" — a clock time in the account's zone, for "expires at {time}" style lines. */
export const timeAt = (lang: Lang, zone: string, at: Date): string =>
  df(lang, { hour: "numeric", minute: "2-digit", timeZone: zone }).format(at);

/**
 * The seven single letters a week is captioned with — the Today strip and Progress's bars and
 * streak dots all draw Monday first, as the boards do. CLDR's `narrow` weekday rather than a
 * table: the last hand-written table of period names got three languages wrong at once, and 56
 * initials is the same table again. The UTC noon anchor keeps the day fixed regardless of the
 * reader's zone, as `dayLabel` does.
 */
export const weekdayLetters = (lang: Lang): string[] => {
  const fallback = WEEKDAY_NARROW_FALLBACK[lang];
  if (fallback && intlDataMissing(lang)) return [...fallback];
  const fmt = df(lang, { weekday: "narrow", timeZone: "UTC" });
  // 2026-09-21 was a Monday, so `+ i` walks Monday → Sunday.
  return Array.from({ length: 7 }, (_, i) => fmt.format(new Date(Date.UTC(2026, 8, 21 + i, 12))));
};

/**
 * The seven SHORT weekday names the F week strip captions its cells with — "Mon"…"Sun",
 * uppercased by the stylesheet's rule (MON…SUN, #1288). Same reasoning as `weekdayLetters`:
 * CLDR's `short`, never a table — with ONE exception: pt-PT, whose CLDR and Apple `short` is the
 * whole word, carries Portugal's own letters in `WEEKDAY_SHORT_PT_PT` (calodex#1262). The
 * UTC-noon anchor holds the day.
 */
export const weekdayShort = (lang: Lang): string[] => {
  if (lang === "pt-PT") return [...WEEKDAY_SHORT_PT_PT];
  const fallback = WEEKDAY_SHORT_FALLBACK[lang];
  if (fallback && intlDataMissing(lang)) return [...fallback];
  const fmt = df(lang, { weekday: "short", timeZone: "UTC" });
  return Array.from({ length: 7 }, (_, i) => fmt.format(new Date(Date.UTC(2026, 8, 21 + i, 12))));
};

// pt-PT: CLDR and Apple (macOS) give the full words as short; Portugal writes these (calodex#1262).
const WEEKDAY_SHORT_PT_PT = ["seg", "ter", "qua", "qui", "sex", "sáb", "dom"];

/** The long weekday name of a `YYYY-MM-DD` — the streak card's sentence slots. Same gated floor. */
export const weekdayLong = (lang: Lang, date: string): string => {
  const at = new Date(`${date}T12:00:00Z`);
  const fallback = WEEKDAY_LONG_FALLBACK[lang];
  if (fallback && intlDataMissing(lang)) return fallback[(at.getUTCDay() + 6) % 7] ?? "";
  return df(lang, { weekday: "long", timeZone: "UTC" }).format(at);
};

/**
 * The forms one counted noun needs, keyed by CLDR plural category. `other` is required because
 * every language has it and it is the fallback for a category the writer did not fill; the rest
 * are only the ones the language's own grammar asks for (`vi` and `id` have just `other`, `ru`
 * carries `one`/`few`/`many`). A WHOLE template per form — "{n} days", never a word stapled onto
 * a number — so the sentence's word order is the translator's, as every template here is.
 */
export interface CountForms {
  zero?: string;
  one?: string;
  two?: string;
  few?: string;
  many?: string;
  other: string;
}

/**
 * `Intl.PluralRules`' answer for one of the EIGHT `Lang`s, by hand — the fallback for a runtime
 * that does not carry the constructor. Hermes, the phone's engine, ships only Collator,
 * DateTimeFormat and NumberFormat: `new Intl.PluralRules` there is `undefined` used as a
 * constructor, which is a process abort on whatever screen runs it (the Progress tab's streak,
 * ieat-app#977). These are CLDR's cardinal rules over whole numbers — a rule is code, not copy,
 * which is why it lives beside `countText` and not in a table.
 */
const oneIfOne = (n: number): Intl.LDMLPluralRule => (n === 1 ? "one" : "other");
const PLURAL_CATEGORY: Record<Lang, (n: number) => Intl.LDMLPluralRule> = {
  en: oneIfOne,
  de: oneIfOne,
  it: oneIfOne,
  es: oneIfOne,
  // French files 0 with 1.
  fr: (n) => (n === 0 || n === 1 ? "one" : "other"),
  // vi and id have no cardinal categories — `other` is the whole grammar.
  vi: () => "other",
  id: () => "other",
  // Russian's four-way split: 1-but-not-11 takes `one`, 2–4-but-not-12–14 take `few`, and a
  // trailing 0, 5–9 or the 11–14 teens take `many`.
  ru: (n) => {
    const i = Math.trunc(Math.abs(n));
    const i10 = i % 10;
    const i100 = i % 100;
    if (i10 === 1 && i100 !== 11) return "one";
    if (i10 >= 2 && i10 <= 4 && (i100 < 12 || i100 > 14)) return "few";
    if (i10 === 0 || (i10 >= 5 && i10 <= 9) || (i100 >= 11 && i100 <= 14)) return "many";
    return "other";
  },
  // CLDR: Portuguese files 0 and 1 together; the CJK languages have no cardinal categories.
  "pt-BR": (n) => (Math.trunc(Math.abs(n)) <= 1 ? "one" : "other"),
  ja: () => "other",
  ko: () => "other",
  "zh-Hans": () => "other",
  "zh-Hant": () => "other",
  tr: oneIfOne,
  // Polish: 1 takes `one`; 2–4 (not 12–14) take `few`; everything else whole is `many`.
  pl: (n) => {
    const i = Math.trunc(Math.abs(n));
    const i10 = i % 10;
    const i100 = i % 100;
    if (i === 1) return "one";
    if (i10 >= 2 && i10 <= 4 && (i100 < 12 || i100 > 14)) return "few";
    return "many";
  },
  nl: oneIfOne,
  // CLDR. Ukrainian splits like Russian (one / few / many); Czech adds `many` for fractions, which
  // whole numbers never reach; Romanian's `few` is 0 and 2–19 (and the 12–19 teens of every hundred).
  uk: (n) => {
    const i = Math.trunc(Math.abs(n));
    const i10 = i % 10;
    const i100 = i % 100;
    if (i10 === 1 && i100 !== 11) return "one";
    if (i10 >= 2 && i10 <= 4 && (i100 < 12 || i100 > 14)) return "few";
    return "many";
  },
  sv: oneIfOne,
  th: () => "other",
  hi: (n) => (Math.trunc(Math.abs(n)) <= 1 ? "one" : "other"),
  cs: (n) => {
    const i = Math.trunc(Math.abs(n));
    if (i === 1) return "one";
    if (i >= 2 && i <= 4) return "few";
    return "other";
  },
  ro: (n) => {
    const i = Math.trunc(Math.abs(n));
    if (i === 1) return "one";
    if (i === 0 || (i % 100 >= 2 && i % 100 <= 19)) return "few";
    return "other";
  },
  el: oneIfOne,
  hu: oneIfOne,
  // CLDR (whole numbers). Croatian splits like Russian but has no `many`; Slovenian has a dual;
  // Slovak matches Czech; Portuguese (Portugal) is one / other for the numbers a count shows.
  da: oneIfOne,
  fi: oneIfOne,
  no: oneIfOne,
  sk: (n) => {
    const i = Math.trunc(Math.abs(n));
    if (i === 1) return "one";
    if (i >= 2 && i <= 4) return "few";
    return "other";
  },
  hr: (n) => {
    const i = Math.trunc(Math.abs(n));
    const i10 = i % 10;
    const i100 = i % 100;
    if (i10 === 1 && i100 !== 11) return "one";
    if (i10 >= 2 && i10 <= 4 && (i100 < 12 || i100 > 14)) return "few";
    return "other";
  },
  sl: (n) => {
    const i100 = Math.trunc(Math.abs(n)) % 100;
    if (i100 === 1) return "one";
    if (i100 === 2) return "two";
    if (i100 === 3 || i100 === 4) return "few";
    return "other";
  },
  ca: oneIfOne,
  ms: () => "other",
  "pt-PT": oneIfOne,
  // CLDR: the Indic scripts file 0 with 1 (bn gu kn pa, as hi does); the rest are one / other.
  bn: (n) => (Math.trunc(Math.abs(n)) <= 1 ? "one" : "other"),
  gu: (n) => (Math.trunc(Math.abs(n)) <= 1 ? "one" : "other"),
  kn: (n) => (Math.trunc(Math.abs(n)) <= 1 ? "one" : "other"),
  pa: (n) => (Math.trunc(Math.abs(n)) <= 1 ? "one" : "other"),
  ml: oneIfOne,
  mr: oneIfOne,
  or: oneIfOne,
  ta: oneIfOne,
  te: oneIfOne,
  // CLDR: Arabic uses all six categories — 0 is `zero`, 1 is `one`, 2 is `two`, 3–10 of every
  // hundred is `few`, 11–99 is `many`, and a round hundred (and anything past it) is `other`.
  ar: (n) => {
    const i = Math.trunc(Math.abs(n));
    if (i === 0) return "zero";
    if (i === 1) return "one";
    if (i === 2) return "two";
    const i100 = i % 100;
    if (i100 >= 3 && i100 <= 10) return "few";
    if (i100 >= 11 && i100 <= 99) return "many";
    return "other";
  },
  // CLDR: Bulgarian and Albanian are one / other — `1 ден`/`1 ditë`, everything else plural.
  bg: oneIfOne,
  sq: oneIfOne,
};

/**
 * Which form a count takes. The category is `Intl.PluralRules`' where the runtime has it, and
 * `PLURAL_CATEGORY`'s where it does not — a RULE (Russian's 2–4 land on `few`, 5+ on `many`), and
 * rules are code, not copy: the table beside this holds only wording. Whole numbers, because a
 * count of days is exact and a tenth of a day is a weight's precision. Bound once per surface,
 * like `t`.
 */
export const countText = (lang: Lang) => {
  const rules = typeof Intl.PluralRules === "function" ? new Intl.PluralRules(LANG_TAG[lang]) : null;
  const category = rules === null ? PLURAL_CATEGORY[lang] : (n: number) => rules.select(n);
  const whole = wholeNumbers(lang);
  return (forms: CountForms, n: number): string =>
    (forms[category(n)] ?? forms.other).replace("{n}", whole(n));
};

/**
 * Items joined the way this language lists them — "high cholesterol and kidney disease" —
 * `Intl.ListFormat`'s conjunction where the runtime carries it. Hermes does not (#977: `new
 * Intl.ListFormat` is the same `undefined` constructor as `PluralRules`), so there the join is
 * the comma the grammar would use anyway — the degradation `chat-thread`'s opener already made
 * by hand before this helper existed.
 */
export const listConjunction = (lang: Lang, parts: readonly string[]): string =>
  typeof Intl.ListFormat === "function"
    ? new Intl.ListFormat(LANG_TAG[lang], { style: "long", type: "conjunction" }).format(parts)
    : parts.join(", ");

/**
 * The language tags a browser asked for, BEST FIRST.
 *
 * SORTED ON `q`, not merely stripped of it. Browsers do send their list in descending order, but
 * RFC 9110 does not require it and an API client will not — and the failure is silent, because the
 * first tag is still a real language. `en;q=0.1, de;q=0.9` served the front door in English.
 *
 * Here rather than in `web/start.ts` because it was there, while `api/routes.ts` hand-rolled a
 * weaker one — a header whose first entry carried a weight narrowed to English. Two parsers for
 * one header in one binary is exactly the drift `narrowLang` below was written to end.
 */
export function acceptLanguageTags(header: string | null | undefined): string[] {
  return (header ?? "")
    .split(",")
    .map((part) => {
      const [tag, ...params] = part.split(";");
      const q = params.map((p) => /^\s*q=([\d.]+)\s*$/i.exec(p)?.[1]).find((v) => v !== undefined);
      return { tag: (tag ?? "").trim(), q: q === undefined ? 1 : Number(q) };
    })
    .filter((e) => e.tag !== "" && e.tag !== "*" && Number.isFinite(e.q) && e.q > 0)
    // A STABLE sort, so equal weights keep the order the client sent them in.
    .map((e, i) => ({ ...e, i }))
    .sort((a, b) => (b.q - a.q) || (a.i - b.i))
    .map((e) => e.tag);
}

/** A tag's region: the first two-letter subtag after the language, so "zh-Hant-TW" answers "TW". */
export const regionOfTag = (tag: string): string | undefined =>
  tag.split("-").slice(1).find((part) => /^[A-Za-z]{2}$/.test(part));

/**
 * A client-supplied locale, narrowed to a language this server stores. Unknown is English.
 *
 * ONE COPY, because there were three: `/v1/auth/device` narrowing a phone's locale, `/start`
 * reading `Accept-Language`, and the Telegram connector reading `from.language_code`. Each took the
 * first two characters and compared against `LANGS`, and the day a three-letter code or a language
 * with a script subtag arrives they would have to be fixed three times — in two workspaces.
 *
 * It narrows to `LANGS` and NOT to `LANGS_READY`: this is what the server will STORE and what the
 * model answers in, which is the wider claim. A phone in a language the app has no screens for
 * still gets its meal names in that language, which is what it got before any of this.
 *
 * THE `;q=` IS STRIPPED HERE, not by the caller. An `Accept-Language` entry carries a weight —
 * `de;q=0.9` — and dropping only the region subtag left the whole tag unrecognised, so a browser
 * that ranked its languages got English. `/start` had its own parser that handled this while other
 * routes did not, which is the three-parsers-in-two-workspaces situation this function
 * was written to end, reappearing inside one binary. Anything after `;` is a parameter, never a
 * language, so it cannot belong to the caller.
 */
export function narrowLang(locale: string | null | undefined): Lang {
  const parts = (locale ?? "").split(";")[0]!.trim().toLowerCase().split(/[-_]/);
  const head = parts[0] ?? "";
  // Two languages are keyed by more than their primary subtag: Chinese by script, Portuguese by the
  // variant the app has words for. A region (`zh-TW`, `zh-HK`) or a bare `zh` resolves to a script.
  if (head === "zh") {
    const hant = parts.includes("hant") || ["tw", "hk", "mo"].includes(parts[parts.length - 1]!);
    return hant ? "zh-Hant" : "zh-Hans";
  }
  if (head === "pt") return parts[1] === "pt" ? "pt-PT" : "pt-BR";
  if (head === "nb" || head === "nn") return "no";
  return (LANGS as readonly string[]).includes(head) ? (head as Lang) : "en";
}

/**
 * An `Accept-Language` header as ONE language: the first tag this product speaks, else English.
 * Not `narrowLang(tags[0])` — that reads `pt-BR,fr;q=0.9` as English before it reaches the French.
 */
export const acceptLang = (header: string | null | undefined): Lang =>
  narrowLang(acceptLanguageTags(header).find((tag) => narrowLang(tag) !== "en" || /^en\b/i.test(tag)));

/** Every language, in a stable order, for a picker. `LANGS` is the source; this is its array form. */
export const ALL_LANGS: readonly Lang[] = LANGS;

// ── The check that keeps `LANGS_READY` honest ────────────────────────────────────────────────

/** One table that claims to speak a language it has no words in. */
export interface LocalizedGap {
  /** Where it is, as a path through the module's exports: `CHAT_COPY`. */
  table: string;
  lang: Lang;
}

const IS_LANG = new Set<string>(LANGS);

/**
 * Every `Localized<T>` under `root` that is missing a language `ready` claims.
 *
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 * PROSE IN A MARKDOWN FILE GOES STALE; A RED TEST DOES NOT
 *
 * A language reaches `LANGS_READY` when every table has its words, and the only way that stays
 * true through the next copy change is for the next copy change to fail. So each workspace has one
 * test that hands this function `import * as everything` and asserts an empty answer — which means
 * a new table, or a new sentence in an old one, is checked the moment it is exported, with no
 * registry to remember to add it to and no extraction step to run.
 *
 * A TABLE IS DETECTED BY SHAPE, not by a marker: a plain object whose keys are ALL `Lang` codes and
 * which carries `en`. That is exactly `Localized<T>`, and nothing else in this codebase has that
 * shape by accident — an ordinary copy record is keyed by its own vocabulary (`title`, `lose`,
 * `kidneys`), and the one record keyed by every language on purpose (`LANG_LABEL`, `LANG_TAG`) is
 * complete by construction and so reports nothing.
 *
 * Detection STOPS at the table. What sits under `en` is the value, whatever shape it has, and
 * walking into it would report a sentence twice per language it is written in.
 * ─────────────────────────────────────────────────────────────────────────────────────────────
 */
export function localizedGaps(root: unknown, ready: readonly Lang[] = LANGS_READY): LocalizedGap[] {
  const gaps: LocalizedGap[] = [];
  // A module graph has cycles, and `export *` re-exports mean one object is reached twice. Both
  // would otherwise be an infinite walk or a doubled report.
  const seen = new WeakSet<object>();

  const walk = (node: unknown, at: string) => {
    if (typeof node !== "object" || node === null) return;
    if (seen.has(node)) return;
    seen.add(node);

    if (Array.isArray(node)) {
      node.forEach((v, i) => { walk(v, `${at}[${i}]`); });
      return;
    }

    const keys = Object.keys(node);
    if (keys.length > 0 && keys.every((k) => IS_LANG.has(k)) && Object.hasOwn(node, "en")) {
      for (const lang of ready) if (!Object.hasOwn(node, lang)) gaps.push({ table: at, lang });
      return;
    }

    for (const [k, v] of Object.entries(node)) walk(v, at === "" ? k : `${at}.${k}`);
  };

  walk(root, "");
  return gaps;
}

/** `localizedGaps` as a sentence per gap, for a test that has to name what to go and write. */
export const describeGaps = (gaps: readonly LocalizedGap[]): string[] =>
  gaps.map((g) => `${g.table} has no ${g.lang} (${LANG_LABEL[g.lang]})`);

// ── The check that keeps the Russian from deciding who the reader is ─────────────────────────

/**
 * A Russian sentence that has picked a gender for the person reading it.
 *
 * WHY THIS IS A TEST AND NOT A STYLE NOTE. Russian past tense and short adjectives agree with the
 * speaker's gender — there is no neutral form — so `что ты ел?` greets every woman using this app
 * as a man. It shipped on the chat composer's placeholder, in three surfaces at once, and no
 * reviewer who does not read Russian could have seen it: the string is correct, idiomatic,
 * complete, and wrong about half the people who read it. English has nothing that behaves this
 * way, so reviewing the English source could not catch it either.
 *
 * IT NEEDS NO LANGUAGE BUCKET. A string in any other language has no Cyrillic in it, so nothing
 * here can match one — which means it walks every string in the graph and asks the question of all
 * of them, and a table that stops being `Localized` does not slip out of the check.
 *
 * HOW IT DECIDES. A gendered WORD is only a defect when it describes the READER, so a hit needs
 * two things near each other: a gendered form, and a second-person marker (`ты`, `тебе`, `твой`…).
 * A first-person marker (`я`, `мне`, `мой`) nearer to the word than any second-person one EXEMPTS
 * it, because that is Calodex talking about himself and his gender is his own to have. The window is
 * counted in TOKENS OF ANY SCRIPT, so `Ты {days} дней подряд записывал еду` and `Ты 5 дней подряд
 * держался плана` are caught — an earlier version counted Cyrillic words only, which quietly
 * exempted every templated sentence in the codebase.
 *
 * WHAT IT CANNOT DO, stated because the alternative is a false claim. Russian drops the pronoun
 * constantly, and `Отлично справился сегодня` is gendered with no marker of person at all — while
 * `Записал.` is Calodex saying "noted" about himself and is perfectly fine. The two are
 * indistinguishable without understanding the sentence, so pro-drop is NOT covered and a check
 * that guessed would fire on Calodex's own voice every second line. `validateOnboardingContent` and
 * `validateNotificationCopy` run this on admin-typed Russian, which is where a human is present to
 * read the rejection; for the compiled-in tables it is a reviewer's job, and `AGENTS.md` says so.
 */
// TWO CLASSES, because they need different evidence.
//
// GATED: a past-tense verb, and the numeral-adjective `один`. These are only about the reader when
// a second-person marker is nearby — `один раз` is "once" and `Записал.` is Calodex.
const RU_GENDERED_GATED = new RegExp(
  "^(?:"
  + "[а-яё]+л(?:а|ся|ась)?"
  + "|(?:с?мог|привык|замёрз|исчез|промок|достиг)(?:ла)?|нёс|вёз|пёк"
  + "|один|одна"
  + ")$", "iu");

// Nouns that end in `-л` and are not verbs. `ккал` is the one this corpus actually contains; the
// list is short on purpose, because a long one is a way of not fixing the pattern.
const RU_NOT_A_VERB = new Set(["ккал", "стол", "угол", "мл", "рубль", "апрель", "июль", "триал", "триала"]);

// STANDALONE: short adjectives and participles. `Готов?` is a whole screen's call to action and
// carries no pronoun at all, and `поправь граммы сам` has only an imperative. These are gendered
// wherever they appear, so they need no second-person marker — only the absence of a first-person
// one, which is still Calodex describing himself.
const RU_GENDERED_ALONE = new RegExp(
  "^(?:"
  + "готов|уверен|рад|должен|должн|сам|сама|прав|голоден|голодн|сыт|занят|доволен|довольн"
  + "|согласен|согласн|болен|больн|беременн|уставш|одинок|подписан|зарегистрирован|новичок"
  // ONLY the feminine `-а`. Neuter (`готово`, `само`) describes a thing and never a person, and
  // `самая` is the superlative particle — both were firing on ordinary copy.
  + ")а?$", "iu");

// The reader, as a PERSON. Deliberately no possessives: in `твой вес не подходил` the past tense
// agrees with `вес`, so `твой` marks a masculine THING and says nothing about who is reading.
const RU_SECOND = /(?<![а-яё])(?:ты|тебе|тебя|тобой)(?![а-яё])/giu;
const RU_FIRST = /(?<![а-яё])(?:я|мне|меня|мной|мой|моя|моё|мои|моего|мою)(?![а-яё])/giu;

/**
 * How many tokens either side of a gendered word a person marker still governs it from.
 *
 * FOUR, measured rather than picked: the longest real case is `Ты 5 дней подряд держался плана`,
 * where the verb is four tokens from the pronoun. Five let `первый день начался … прежде чем ты`
 * match across a sentence boundary — there the verb agrees with `день`, and the reader's gender is
 * nowhere in it.
 */
const RU_WINDOW = 4;

// A gendered word that agrees with a THING named right beside it: the plan is ready, there is one
// limit, one code, the subscription renews by itself. Whole phrases rather than words, so the same
// words about the reader («Ты готов?», «Ты один») are still caught.
const RU_AGREES_WITH_THING = /(?<![а-яё])(?:план готов|лимит один|один код|подписка продлится сама)(?![а-яё])/giu;

/** Every string under `root` that tells a Russian reader what gender they are. */
export function genderedRussian(root: unknown): { at: string; text: string }[] {
  const found: { at: string; text: string }[] = [];
  const seen = new WeakSet<object>();

  const hits = (text: string): string[] => {
    if (!/[а-яё]/i.test(text)) return [];
    // Split into tokens ONCE and work in token indices, so a `{placeholder}`, a digit or a Latin
    // word costs exactly one step of the window rather than ending the match.
    const tokens = text.replace(RU_AGREES_WITH_THING, "…").split(/\s+/);
    const at = (re: RegExp, i: number): boolean => { re.lastIndex = 0; return re.test(tokens[i] ?? ""); };
    const nearest = (re: RegExp, i: number): number => {
      for (let d = 1; d <= RU_WINDOW; d++) {
        if (at(re, i - d) || at(re, i + d)) return d;
      }
      return Infinity;
    };
    const out: string[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const word = (tokens[i] ?? "").replace(/[^\p{L}]/gu, "");
      if (RU_NOT_A_VERB.has(word.toLowerCase())) continue;
      // `Друг прислал …` agrees with the friend, a third person, and says nothing about the
      // reader. But not when `друг` is a VOCATIVE — in `Ты, друг, пришёл?` the verb agrees with
      // `ты`, so the `ты` right before `друг` keeps the skip off (ieat-app#2766).
      if (/^друг$/iu.test((tokens[i - 1] ?? "").replace(/[^\p{L}]/gu, ""))
        && !/^ты$/iu.test((tokens[i - 2] ?? "").replace(/[^\p{L}]/gu, ""))) continue;
      const alone = RU_GENDERED_ALONE.test(word);
      if (!alone && !RU_GENDERED_GATED.test(word)) continue;
      const second = nearest(RU_SECOND, i);
      // A gated word says nothing about the reader unless the reader is in the sentence.
      if (!alone && second === Infinity) continue;
      // Calodex, about Calodex — but only when he is actually there. With NEITHER marker present both
      // distances are Infinity, and `Infinity <= Infinity` had been exempting every standalone.
      const first = nearest(RU_FIRST, i);
      if (first !== Infinity && first <= second) continue;
      out.push(tokens.slice(Math.max(0, i - 1), i + 1).join(" "));
    }
    return out;
  };

  const walk = (node: unknown, path: string): void => {
    if (typeof node === "string") {
      for (const h of hits(node)) found.push({ at: path, text: h });
      return;
    }
    if (typeof node !== "object" || node === null || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { node.forEach((v, i) => { walk(v, `${path}[${i}]`); }); return; }
    for (const [k, v] of Object.entries(node)) walk(v, path === "" ? k : `${path}.${k}`);
  };
  walk(root, "");
  return found;
}
