import { describe, expect, it, setSystemTime } from "bun:test";
import { lintCopy } from "../claims.ts";
import { LANGS_READY } from "../lang.ts";
import { ASSISTANTS_COPY, assistantsCopyFor, assistantUsedLine, type AssistantsCopy } from "./assistants-copy.ts";

const KEYS = Object.keys(ASSISTANTS_COPY.en) as (keyof AssistantsCopy)[];
const NOW = new Date("2026-12-22T14:00:00Z");

describe("ASSISTANTS_COPY (#1180)", () => {
  it("has every key, non-empty, in every language, and passes the claims gate", () => {
    for (const lang of LANGS_READY) {
      const c = assistantsCopyFor(lang);
      for (const k of KEYS) expect(c[k]?.trim(), `${lang}.${k}`).toBeTruthy();
      expect(lintCopy(Object.fromEntries(KEYS.map((k) => [`${lang}.${k}`, c[k]]))), lang).toEqual([]);
    }
  });

  it("keeps {date} in `used` and only there, and fills the brand", () => {
    for (const lang of LANGS_READY) {
      const c = assistantsCopyFor(lang);
      expect(c.used, lang).toContain("{date}");
      for (const k of KEYS) if (k !== "used") expect(c[k], `${lang}.${k}`).not.toContain("{");
    }
  });

  it("says the board's lines", () => {
    // dayMonthAt joins the year only when the instant's year is not the real current one, so the
    // clock stands still at NOW for the literal to stay exact in every year the test runs in.
    setSystemTime(NOW);
    try {
      expect(assistantUsedLine("en", "Europe/Berlin", "2026-12-22T09:00:00Z", false, NOW)).toBe("Used today");
      expect(assistantUsedLine("en", "Europe/Berlin", "2026-12-18T09:00:00Z", false, NOW)).toBe("Used 18 Dec");
      expect(assistantUsedLine("en", "Europe/Berlin", "2026-12-18T09:00:00Z", true, NOW)).toBe("Paused · used 18 Dec");
    } finally {
      setSystemTime();
    }
  });

  it("counts the day by the person's zone", () => {
    // 23:00 UTC on the 21st is already the 22nd in Berlin. The clock is pinned as above.
    setSystemTime(NOW);
    try {
      expect(assistantUsedLine("en", "Europe/Berlin", "2026-12-21T23:00:00Z", false, NOW)).toBe("Used today");
      expect(assistantUsedLine("en", "UTC", "2026-12-21T23:00:00Z", false, NOW)).toBe("Used 21 Dec");
    } finally {
      setSystemTime();
    }
  });
});
