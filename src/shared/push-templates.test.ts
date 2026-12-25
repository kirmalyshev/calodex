import { describe, expect, test } from "bun:test";
import { LANGS, type Lang } from "./types.ts";
import { NOTIFICATION_IDS, notificationCopyFor } from "./notifications.ts";
import {
  CAMPAIGN_VARIANTS, PUSH_TEMPLATE_VARIANTS, isCampaignTemplateKey, pickVariant, pluralCategories, pushClaimErrors, pushKeyGaps,
  pushRowsFromCopy, copyFromPushRows, validatePushTemplate, validatePushText,
  type PushTemplateRow,
} from "./push-templates.ts";

const stamp = "2026-10-08T00:00:00.000Z";
const reviewedRows = (): PushTemplateRow[] =>
  LANGS.flatMap((lang) =>
    pushRowsFromCopy(lang, notificationCopyFor(lang)).map((r) => ({
      ...r, status: "reviewed" as const, reviewed_by: "t", reviewed_at: stamp, updated_at: stamp,
    })),
  );

describe("plural categories", () => {
  // CLDR 49 (ICU 79+, bundled in Bun 1.5) moved Vietnamese (`vi`) cardinal plurals from `other`
  // alone to `one`/`other` (`i = 0 or n = 1`), matching `hi`/`bn`/`gu`/`kn`. Older runtimes
  // (ICU ≤78, e.g. Bun 1.4) still report `other` alone. `pluralCategories` delegates to the
  // runtime's `Intl.PluralRules`, so both are exact CLDR answers for their respective ICU data.
  const icuMajor = Number(process.versions.icu?.split(".")[0] ?? 0);
  const want: Record<Lang, string[]> = {
    en: ["one", "other"], de: ["one", "other"],
    fr: ["one", "many", "other"], it: ["one", "many", "other"], es: ["one", "many", "other"],
    ru: ["one", "few", "many", "other"], id: ["other"], vi: icuMajor >= 79 ? ["one", "other"] : ["other"],
    "pt-BR": ["one", "many", "other"], ja: ["other"], ko: ["other"], "zh-Hans": ["other"], "zh-Hant": ["other"],
    tr: ["one", "other"], pl: ["one", "few", "many", "other"], nl: ["one", "other"],
    uk: ["one", "few", "many", "other"], sv: ["one", "other"], th: ["other"], hi: ["one", "other"],
    cs: ["one", "few", "many", "other"], ro: ["one", "few", "other"], el: ["one", "other"], hu: ["one", "other"],
    da: ["one", "other"], fi: ["one", "other"], no: ["one", "other"], sk: ["one", "few", "many", "other"],
    hr: ["one", "few", "other"], sl: ["one", "two", "few", "other"], ca: ["one", "many", "other"], ms: ["other"],
    "pt-PT": ["one", "many", "other"],
    bn: ["one", "other"], gu: ["one", "other"], kn: ["one", "other"], ml: ["one", "other"], mr: ["one", "other"],
    or: ["one", "other"], pa: ["one", "other"], ta: ["one", "other"], te: ["one", "other"],
    ar: ["zero", "one", "two", "few", "many", "other"],
    bg: ["one", "other"], sq: ["one", "other"],
  };
  for (const lang of LANGS) {
    test(`${lang} requires exactly ${want[lang].join("/")}`, () => {
      expect([...pluralCategories(lang)].sort()).toEqual([...want[lang]].sort());
    });
  }

  const block = (cats: string[]) =>
    `In {days, plural, ${cats.map((c) => `${c} {x}`).join(" ")}}`;

  test("a block with every category its language needs passes", () => {
    for (const lang of LANGS) expect(validatePushText(block(want[lang]), lang, ["days"])).toEqual([]);
  });
  test("vi plural validation enforces the runtime's CLDR category set", () => {
    const opposite = icuMajor >= 79 ? ["other"] : ["one", "other"];
    expect(validatePushText(block(opposite), "vi", ["days"]).join()).toContain("one");
  });
  test("ru without few is refused, naming it", () => {
    const errs = validatePushText(block(["one", "many", "other"]), "ru", ["days"]);
    expect(errs.join()).toContain("few");
  });
  test("en with a category English never uses is refused", () => {
    expect(validatePushText(block(["one", "few", "other"]), "en", ["days"]).join()).toContain("few");
  });
  test("a block with no other is refused", () => {
    expect(validatePushText("{days, plural, one {x}}", "en", ["days"]).join()).toContain("other");
  });
  test("a plural argument nothing fills is refused", () => {
    expect(validatePushText(block(want.en), "en", []).join()).toContain("days");
  });
});

describe("template validation", () => {
  const ok = { key: "nudge", lang: "en", variant: "default", title: "Today's meals", body: "Log what you ate." };
  test("a well-formed template passes", () => expect(validatePushTemplate(ok)).toEqual({ ok: true }));
  test("unknown key and variant are refused", () => {
    expect(validatePushTemplate({ ...ok, key: "spam" }).ok).toBe(false);
    expect(validatePushTemplate({ ...ok, variant: "empty" }).ok).toBe(false);
  });
  test("a placeholder nothing fills is refused, and a required one may not be dropped", () => {
    expect(validatePushTemplate({ ...ok, body: "Hi {name}" }).ok).toBe(false);
    const ev = { key: "evening", lang: "en", variant: "default", title: "T", body: "{eaten} {plan} {tomorrow}" };
    expect(validatePushTemplate(ev)).toEqual({ ok: true });
    expect(validatePushTemplate({ ...ev, body: "{eaten} {plan}" }).ok).toBe(false);
  });
  test("over-long body is refused", () => {
    expect(validatePushTemplate({ ...ok, body: "x".repeat(241) }).ok).toBe(false);
  });
});

describe("claims gate", () => {
  test("a health claim is refused", () => {
    expect(pushClaimErrors("Hi", "Guaranteed weight loss in a week").length).toBeGreaterThan(0);
    expect(pushClaimErrors("Hi", "Garantierter Gewichtsverlust").length).toBeGreaterThan(0);
  });
  test("a literal health value is refused", () => {
    expect(pushClaimErrors("Hi", "You ate 1800 kcal today").length).toBeGreaterThan(0);
    expect(pushClaimErrors("Hi", "Du wiegst 82 kg").length).toBeGreaterThan(0);
  });
  test("a placeholder is not a value", () => {
    expect(pushClaimErrors("Today", "{eaten} of your {plan}kcal today. {tomorrow}")).toEqual([]);
  });
});

describe("health values in eight languages", () => {
  const bad = [
    "You ate 1800 kcal", "You ate 1,800 calories", "Du hast 1.800 Kalorien", "Tu as mangé 1800 calories",
    "Hai mangiato 1800 calorie", "Has comido 1800 calorías", "Bạn đã ăn 1800 calo", "Kamu makan 1800 kalori",
    "Ты съел 1800 калорий", "Ты съел 1800 ккал", "Du wiegst 82 kg", "Du wiegst 82 Kilo", "Tu pèses 82 kilos",
    "Pesas 82 kilogramos", "Ты весишь 82 кг", "Ты весишь 82 килограмма", "You had 30 g of protein",
    "Du hattest 30 Gramm", "Tu as pris 30 grammes", "Hai preso 30 grammi", "Comiste 30 gramos",
    "Bạn ăn 30 gram", "Kamu makan 30 gram", "Ты съел 30 г белка", "Ты съел 30 грамм", "You weigh 180 lbs",
    "You weigh 180 pounds", "Pesas 180 libras", "Du wiegst 180 Pfund", "Ты весишь 180 фунтов",
    "Your BP is 120 mmHg", "Glucose 5 mmol", "Heart rate 60 bpm", "You are at 25%",
  ];
  for (const text of bad) test(`refuses "${text}"`, () => expect(pushClaimErrors("Hi", text).join()).toContain("health value"));
  const fine = ["Log your 3 meals", "Take 5 minutes", "Du hast 3 Mahlzeiten", "Tomorrow in 2 days", "Dans 3 gâteaux", "Wähle 1 gut", "{eaten} von {plan}kcal"];
  for (const text of fine) test(`allows "${text}"`, () => expect(pushClaimErrors("Hi", text)).toEqual([]));
});

describe("Russian gender guard", () => {
  test("a past-tense line to the reader is refused, a neutral one is not", () => {
    expect(pushClaimErrors("Вечер", "Что ты ел? {eaten} из {plan}ккал.").join()).toContain("gender");
    expect(pushClaimErrors("Вечер", "Запиши сегодняшнюю еду — хватит одного фото.")).toEqual([]);
  });
});

describe("the empty-day variant has no title of its own", () => {
  test("a title on it is refused, none is required", () => {
    const base = { key: "evening", lang: "en", variant: "empty", body: "Nothing — {plan} {tomorrow}" };
    expect(validatePushTemplate({ ...base, title: "" })).toEqual({ ok: true });
    expect(validatePushTemplate({ ...base, title: "Edited" }).ok).toBe(false);
  });
});

describe("completeness", () => {
  test("shipped copy, all eight languages reviewed, is complete for every key", () => {
    const rows = reviewedRows();
    for (const key of NOTIFICATION_IDS) expect(pushKeyGaps(rows, key)).toEqual([]);
  });
  test("a missing language names itself and the variant", () => {
    const rows = reviewedRows().filter((r) => !(r.key === "evening" && r.lang === "ru" && r.variant === "empty"));
    expect(pushKeyGaps(rows, "evening")).toEqual(["ru/empty"]);
    expect(pushKeyGaps(rows, "nudge")).toEqual([]);
  });
  test("a draft row does not count", () => {
    const rows = reviewedRows().map((r) =>
      r.key === "nudge" && r.lang === "vi" ? { ...r, status: "draft" as const } : r);
    expect(pushKeyGaps(rows, "nudge")).toEqual(["vi/default"]);
  });
  test("the variants table covers every id", () => {
    expect(Object.keys(PUSH_TEMPLATE_VARIANTS).sort()).toEqual([...NOTIFICATION_IDS].sort());
  });
});

describe("existing copy round-trips unchanged", () => {
  for (const lang of LANGS) {
    test(lang, () => {
      const rows = reviewedRows().filter((r) => r.lang === lang);
      expect(copyFromPushRows(rows, lang, notificationCopyFor("en"))).toEqual(notificationCopyFor(lang));
    });
    test(`${lang} passes validation and the gate`, () => {
      for (const r of pushRowsFromCopy(lang, notificationCopyFor(lang))) {
        expect(validatePushTemplate(r)).toEqual({ ok: true });
        expect(pushClaimErrors(r.title, r.body)).toEqual([]);
      }
    });
  }
});

describe("rotation", () => {
  const day = 86_400_000;
  const now = Date.UTC(2026, 9, 8);
  test("skips a variant used in the last 7 days", () => {
    expect(pickVariant(["a", "b", "c"], [{ variant: "a", sentAt: now - 2 * day }], now)).toBe("b");
  });
  test("a use older than 7 days does not count", () => {
    expect(pickVariant(["a", "b"], [{ variant: "a", sentAt: now - 8 * day }], now)).toBe("a");
  });
  test("all used: the least recently used wins", () => {
    const used = [{ variant: "a", sentAt: now - 1 * day }, { variant: "b", sentAt: now - 5 * day }];
    expect(pickVariant(["a", "b"], used, now)).toBe("b");
  });
});

describe("campaign template keys", () => {
  const row = (key: string, lang: string, over: Record<string, unknown> = {}) =>
    ({ key, lang, variant: "default", title: "Hello", body: "Plain words for everyone.", ...over });

  test("accept campaign:<slug>, one default variant", () => {
    expect(validatePushTemplate(row("campaign:win-back", "en")).ok).toBe(true);
    expect(validatePushTemplate(row("campaign:win-back", "en", { variant: "empty" })).ok).toBe(false);
  });
  test("refuse a placeholder: a campaign is the same words for everybody", () => {
    const r = validatePushTemplate(row("campaign:win-back", "en", { body: "You ate {eaten} today." }));
    expect(r.ok).toBe(false);
  });
  test("reserve the system names, with or without the prefix", () => {
    for (const k of ["campaign:evening", "campaign:nudge", "campaign:trial-end", "campaign:streak", "campaign:onboarding", "campaign:campaign", "campaign:Bad"]) {
      expect(isCampaignTemplateKey(k)).toBe(false);
      expect(validatePushTemplate(row(k, "en")).ok).toBe(false);
    }
    expect(isCampaignTemplateKey("campaign:win-back-2")).toBe(true);
  });
  test("hold up to four variants, b to d, and refuse anything else", () => {
    for (const v of ["default", "b", "c", "d"]) expect(validatePushTemplate(row("campaign:win-back", "en", { variant: v })).ok).toBe(true);
    expect(validatePushTemplate(row("campaign:win-back", "en", { variant: "e" })).ok).toBe(false);
    expect(validatePushTemplate(row("campaign:win-back", "en", { variant: "empty" })).ok).toBe(false);
  });
  test("a campaign in use needs only the variants it runs: the gaps follow the count", () => {
    const mk = (variants: string[]) => LANGS.flatMap((lang) => variants.map((variant) => ({
      ...row("campaign:win-back", lang, { variant }), status: "reviewed", reviewed_by: "a", reviewed_at: "x", updated_at: "x",
    }))) as never;
    expect(pushKeyGaps(mk(["default"]), "campaign:win-back")).toEqual([]);
    expect(pushKeyGaps(mk(["default"]), "campaign:win-back", 2)).toHaveLength(LANGS.length); // b missing in every language
    expect(pushKeyGaps(mk(["default"]), "campaign:win-back", 2)[0]).toBe("en/b");
    expect(pushKeyGaps(mk(["default", "b"]), "campaign:win-back", 2)).toEqual([]);
    expect(pushKeyGaps(mk(["default", "b"]), "campaign:win-back", 3)).toHaveLength(LANGS.length);
  });
  test("a campaign needs only the languages its segment can reach", () => {
    const few = (["en", "ru"] as Lang[]).flatMap((lang) => CAMPAIGN_VARIANTS.slice(0, 2).map((variant) => ({
      ...row("campaign:win-back", lang, { variant }), status: "reviewed", reviewed_by: "a", reviewed_at: "x", updated_at: "x",
    }))) as never;
    // Against the whole matrix it is incomplete; against the segment's languages it is complete.
    expect(pushKeyGaps(few, "campaign:win-back", 2)).toHaveLength((LANGS.length - 2) * 2);
    expect(pushKeyGaps(few, "campaign:win-back", 2, ["en", "ru"])).toEqual([]);
    expect(pushKeyGaps(few, "campaign:win-back", 2, ["en", "de"])).toEqual(["de/default", "de/b"]);
  });
  test("complete only when all eight languages are reviewed", () => {
    const reviewed = LANGS.map((lang) => ({ ...row("campaign:win-back", lang), status: "reviewed", reviewed_by: "a", reviewed_at: "x", updated_at: "x" }));
    expect(pushKeyGaps(reviewed as never, "campaign:win-back")).toEqual([]);
    const missing = reviewed.filter((r) => r.lang !== "ru");
    expect(pushKeyGaps(missing as never, "campaign:win-back")).toEqual(["ru/default"]);
  });
});

// ieat-app#3394: the seeds are what a fresh install or a new instance sends, so they carry the
// push voice prod carries — no em-dash asides, no exclamation, and none of the translated lines
// Kirill cut («Запиши сегодняшнюю еду» was the shipped Russian nudge).
describe("seed copy speaks the push voice", () => {
  const seeds = LANGS.flatMap((lang) => pushRowsFromCopy(lang, notificationCopyFor(lang)));

  test("no seed carries an em dash or an exclamation mark", () => {
    const loud = seeds.filter((t) => /[—!！]/.test(t.title + t.body)).map((t) => `${t.lang} ${t.key}/${t.variant}`);
    expect(loud).toEqual([]);
  });

  // calodex is public and a self-hosted install sends these seeds as they are: the trial-end line
  // names the way out in every language. Prod may hold a personal line; the seed never overwrites it.
  test("every trial-end seed names the Settings path to cancel", () => {
    const noPath = seeds.filter((t) => t.key === "trial-end" && !t.body.includes("›")).map((t) => t.lang);
    expect(noPath).toEqual([]);
  });

  // The nudge goes at the evening hour (engine/notify.ts), so its title names no meal of the day.
  test("the Russian nudge is the line prod sends, not the cut one", () => {
    const nudge = seeds.find((t) => t.lang === "ru" && t.key === "nudge" && t.variant === "default");
    expect(nudge).toMatchObject({ title: "Один вопрос", body: "Что сегодня было из еды? Покажи, я посчитаю." });
  });
});
