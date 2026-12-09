// The country-name table is generated at build time (Node has full ICU) and checked in, because
// Hermes has no Intl.DisplayNames. These fail when a language or a country is missing.
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { COUNTRY_NAMES } from "./country-names.generated.ts";
import { countryLabel, countryMatches, countryOptions, countrySearchFold, countrySearchNames, COUNTRY_CODES } from "./onboarding.ts";
import { LANGS } from "./types.ts";

const REGIONS = COUNTRY_CODES.filter((c) => c !== "other");

describe("COUNTRY_CODES", () => {
  test("is the complete ISO 3166-1 alpha-2 list, plus only the sentinel", () => {
    // The canonical ISO list has 249 officially assigned alpha-2 codes. `XK` is deliberately
    // absent: it is a user-assigned code in wide use for Kosovo, not an ISO 3166-1 assignment.
    // The hash pins the whole set, so a dropped or invented code fails by changing it.
    const regions = COUNTRY_CODES.filter((c) => c !== "other").toSorted();
    expect(regions).toContain("rs");
    expect(regions).not.toContain("xk");
    expect(regions).toHaveLength(249);
    expect(createHash("sha256").update(regions.join(" ")).digest("hex"))
      .toBe("bcd3824f891409465c916fffe2c763f03fa4a7bd48e14fc6dd3aba57bd3a1620");
  });
});

describe("COUNTRY_NAMES", () => {
  test("has every language and every ISO country, non-empty", () => {
    for (const lang of LANGS) {
      for (const c of REGIONS) expect(COUNTRY_NAMES[lang]?.[c], `${lang}/${c}`).toBeTruthy();
    }
  });

  test("every non-English language differs from English somewhere (full ICU, not a silent fallback)", () => {
    for (const lang of LANGS.filter((l) => l !== "en")) {
      expect(REGIONS.some((c) => COUNTRY_NAMES[lang][c] !== COUNTRY_NAMES.en[c]), lang).toBe(true);
    }
  });

  test("no entry is the bare country code", () => {
    for (const lang of LANGS) {
      for (const c of REGIONS) expect(COUNTRY_NAMES[lang][c]!.toLowerCase(), `${lang}/${c}`).not.toBe(c);
    }
  });

  test("keeps the established names the host ICU would rename", () => {
    expect(COUNTRY_NAMES.en.cn).toBe("China");
    expect(COUNTRY_NAMES.de.cn).toBe("China");
    expect(COUNTRY_NAMES.ru.cn).toBe("Китай");
    expect(COUNTRY_NAMES["zh-Hans"].cn).toBe("中国");
    expect(COUNTRY_NAMES.fi.cn).toBe("Kiina");
    expect(COUNTRY_NAMES.ru.us).toBe("Соединенные Штаты");
    expect(COUNTRY_NAMES.hi.us).toBe("संयुक्त राज्य");
    expect(COUNTRY_NAMES.hi.id).toBe("इंडोनेशिया");
    expect(COUNTRY_NAMES.hi.mx).toBe("मैक्सिको");
  });

  // Not an equality test: the snapshot is whatever ICU the generating host had, and spellings differ
  // by ICU version (ru "Соединённые" vs "Соединенные"), so no checked-in table equals every runtime.
  test("the generator runs and covers every language and country", async () => {
    const out = `${tmpdir()}/country-names-${process.pid}.ts`;
    const proc = Bun.spawn(["bun", new URL("../scripts/country-names.ts", import.meta.url).pathname, out]);
    expect(await proc.exited).toBe(0);
    const { COUNTRY_NAMES: fresh } = await import(out);
    for (const lang of LANGS) for (const c of REGIONS) expect(fresh[lang][c], `${lang}/${c}`).toBeTruthy();
  });
});

describe("countryLabel without Intl.DisplayNames (Hermes)", () => {
  test("is the local name, not English", () => {
    const intl = Intl as { DisplayNames?: unknown };
    const real = intl.DisplayNames;
    intl.DisplayNames = undefined; // Hermes
    try {
      expect(countryLabel("de", "de")).toBe("Deutschland");
      expect(countryLabel("de", "ru")).toBe("Германия");
    } finally {
      intl.DisplayNames = real;
    }
  });
});

describe("countrySearchNames", () => {
  test("carries the local and the English name, once when equal", () => {
    expect(countrySearchNames("de", "de")).toEqual(["Deutschland", "Germany"]);
    expect(countrySearchNames("us", "en")).toHaveLength(1);
  });
});

describe("countryMatches", () => {
  test("finds a country by its local name and by its English name, folded", () => {
    expect(countryMatches("de", "de", "deutsch")).toBe(true);
    expect(countryMatches("de", "de", "german")).toBe(true);
    expect(countryMatches("ch", "de", "SCHWEIZ")).toBe(true);
    expect(countryMatches("at", "ru", "австр")).toBe(true);
    expect(countryMatches("at", "ru", "austri")).toBe(true);
    expect(countryMatches("at", "ru", "france")).toBe(false);
    expect(countryMatches("at", "de", "osterreich")).toBe(true);
    expect(countryMatches("es", "es", "espana")).toBe(true);
    expect(countryMatches("ci", "en", "cote d'ivoire")).toBe(true);
    expect(countryMatches("ba", "en", "bosnia and")).toBe(true);
    expect(countryMatches("lc", "en", "saint lucia")).toBe(true);
    expect(countryMatches("lc", "en", "st lucia")).toBe(true);
    expect(countryMatches("lc", "en", "st. lucia")).toBe(true);
    expect(countryMatches("gw", "en", "guinea bissau")).toBe(true);
    expect(countryMatches("cd", "en", "congo kinshasa")).toBe(true);
    expect(countryMatches("at", "en", "st")).toBe(true);
    expect(countryMatches("ee", "en", "st")).toBe(true);
    expect(countryMatches("pk", "en", "st")).toBe(true);
    expect(countryMatches("lc", "en", "st")).toBe(false);
    expect(countrySearchFold("st")).toBe("st");
    expect(countrySearchFold("st.")).toBe("st.");
    expect(countrySearchFold("एंडोरा")).toBe("एंडोरा");
    expect(countryMatches("ad", "ar", "اندورا")).toBe(true);
    expect(countryMatches("ax", "ar", "جزر الاند")).toBe(true);
    expect(countryMatches("ad", "hi", "एंडोरा")).toBe(true);
    expect(countryMatches("ad", "hi", "एडर")).toBe(false);
    expect(countryMatches("vn", "uk", "В'єтнам")).toBe(true);
    expect(countryMatches("vn", "uk", "Вʼєтнам")).toBe(true);
    expect(countryMatches("vn", "uk", "В’єтнам")).toBe(true);
    expect(countryMatches("other", "en", "o")).toBe(false);
  });
});

describe("countryOptions sorts by the local name", () => {
  test("Österreich files under Ö, after Deutschland, in German; other last", () => {
    const de = countryOptions("de");
    expect(de.indexOf("at")).toBeGreaterThan(de.indexOf("de"));
    expect(de.at(-1)).toBe("other");
    const ru = countryOptions("ru");
    expect(ru.indexOf("at")).toBeLessThan(ru.indexOf("de")); // Австрия before Германия
  });
});
