import { describe, expect, it } from "bun:test";
import { LANGS_READY } from "../lang.ts";
import { lintCopy } from "../claims.ts";
import { BADGES } from "../milestones.ts";
import { BADGE_COPY, badgeWordsFor } from "./badge-copy.ts";

describe("badge names and rules in every app language (calodex_app#2176)", () => {
  it("has every badge in every shipped language, one line each, digits 0-9", () => {
    expect(Object.keys(BADGE_COPY).sort()).toEqual([...LANGS_READY].sort());
    for (const lang of LANGS_READY) {
      expect(Object.keys(BADGE_COPY[lang]!), lang).toEqual(BADGES.map((b) => b.id));
      for (const badge of BADGES) {
        const words = badgeWordsFor(lang, badge);
        for (const text of [words.name, words.rule]) {
          expect(text.trim().length, `${lang} ${badge.id}`).toBeGreaterThan(0);
          expect(text, `${lang} ${badge.id}`).toBe(text.trim());
          expect(text.includes("\n"), `${lang} ${badge.id}`).toBe(false);
          for (const digit of text.match(/\p{Nd}/gu) ?? [])
            expect(digit >= "0" && digit <= "9", `${lang} ${badge.id}: ${digit}`).toBe(true);
        }
      }
    }
  });

  it("keeps English equal to BADGES", () => {
    for (const badge of BADGES) expect(badgeWordsFor("en", badge)).toEqual({ name: badge.name, rule: badge.rule });
  });

  it("translates every rule and keeps the number the badge is computed from", () => {
    for (const lang of LANGS_READY) {
      if (lang === "en") continue;
      for (const badge of BADGES) {
        const { rule } = badgeWordsFor(lang, badge);
        expect(rule, `${lang} ${badge.id}`).not.toBe(badge.rule);
        const numbers: string[] = rule.match(/\d+/g) ?? [];
        for (const n of badge.rule.match(/\d+/g) ?? []) expect(numbers, `${lang} ${badge.id}`).toContain(n);
      }
    }
  });

  it("gives no two badges of a language the same name", () => {
    for (const lang of LANGS_READY)
      expect(new Set(BADGES.map((b) => badgeWordsFor(lang, b).name)).size, lang).toBe(BADGES.length);
  });

  it("passes the claims gate in every shipped language", () => {
    for (const lang of LANGS_READY)
      expect(lintCopy(Object.fromEntries(BADGES.flatMap((b) => {
        const { name, rule } = badgeWordsFor(lang, b);
        return [[`${lang}.${b.id}.name`, name], [`${lang}.${b.id}.rule`, rule]];
      })))).toEqual([]);
  });
});
