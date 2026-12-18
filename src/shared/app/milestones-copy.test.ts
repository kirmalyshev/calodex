import { describe, expect, it } from "bun:test";
import { LANGS_READY } from "../lang.ts";
import { lintCopy } from "../claims.ts";
import { BADGES } from "../milestones.ts";
import { badgeWordsFor, goalBadgeWords, GOAL_BADGE_COPY } from "./milestones-copy.ts";

describe("two and three day badge copy (calodex_app#4595)", () => {
  it("has a name and a one-line criterion in every shipped language", () => {
    expect(Object.keys(GOAL_BADGE_COPY).sort()).toEqual([...LANGS_READY].sort());
    for (const lang of LANGS_READY) {
      for (const id of ["42-double-take", "43-hat-trick"] as const) {
        const words = goalBadgeWords(lang, id);
        expect(words.name.trim().length).toBeGreaterThan(0);
        expect(words.rule.trim().length).toBeGreaterThan(0);
        expect(words.rule.includes("\n")).toBe(false);
        for (const digit of words.rule.match(/\p{Nd}/gu) ?? [])
          expect(digit >= "0" && digit <= "9", `${lang} ${id}: ${digit}`).toBe(true);
      }
    }
  });

  it("keeps the existing badge words and resolves the new English ones from the same catalogue", () => {
    const newBadge = BADGES.find((b) => b.id === "42-double-take")!;
    expect(goalBadgeWords("en", "42-double-take")).toEqual({ name: newBadge.name, rule: newBadge.rule });
    expect(badgeWordsFor("fr", newBadge).name).toBe("Deux de suite");
    expect(badgeWordsFor("fr", BADGES[0]!)).toEqual({ name: BADGES[0]!.name, rule: BADGES[0]!.rule });
  });

  it("passes the claims gate in every shipped language", () => {
    for (const lang of LANGS_READY) {
      const two = goalBadgeWords(lang, "42-double-take");
      const three = goalBadgeWords(lang, "43-hat-trick");
      expect(lintCopy({ [`${lang}.two.name`]: two.name, [`${lang}.two.rule`]: two.rule,
        [`${lang}.three.name`]: three.name, [`${lang}.three.rule`]: three.rule })).toEqual([]);
    }
  });
});
