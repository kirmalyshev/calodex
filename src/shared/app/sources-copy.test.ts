// The "How we calculate · Sources" page's words: every ready language has them, every field
// translated, with `{cite}` kept for the link's aria label.

import { describe, expect, it } from "bun:test";
import { LANGS_READY, genderedRussian } from "../lang.ts";
import { SOURCES_COPY, type SourcesCopy } from "./sources-copy.ts";

/** Every string in a table, keyed `field` or `topics.<topic>.<field>`. */
const flatten = (copy: SourcesCopy): Record<string, string> => {
  const { topics, ...rest } = copy;
  const out: Record<string, string> = { ...rest };
  for (const [k, v] of Object.entries(topics)) { out[`topics.${k}.title`] = v.title; out[`topics.${k}.body`] = v.body; }
  return out;
};

/** Genuine coincidences with English, as `lang.field`. None today. */
const SAME_AS_ENGLISH = new Set<string>([]);

describe("SOURCES_COPY", () => {
  it("has a table for every ready language, every field translated, with {cite} kept", () => {
    const en = flatten(SOURCES_COPY.en);
    for (const lang of LANGS_READY) {
      const copy = SOURCES_COPY[lang];
      expect(copy, lang).toBeDefined();
      expect(copy!.opens, lang).toContain("{cite}");
      if (lang === "en") continue;
      const fields = flatten(copy!);
      expect(Object.keys(fields).sort(), lang).toEqual(Object.keys(en).sort());
      for (const [field, text] of Object.entries(fields)) {
        if (SAME_AS_ENGLISH.has(`${lang}.${field}`)) continue;
        expect(text, `${lang}.${field}`).not.toBe(en[field]);
      }
    }
  });

  it("does not tell a Russian reader their gender", () => {
    // copy.i18n.test.ts sweeps it too through index.ts; this names the table when it fails.
    expect(genderedRussian(SOURCES_COPY.ru)).toEqual([]);
  });

  it("describes calories as stopping at high even past half the day", () => {
    // #4530: the methodology page must not promise the red calorie verdict the engine no longer
    // produces. The English source is pinned verbatim; the per-language completeness test above
    // keeps every shipped translation beside it.
    expect(SOURCES_COPY.en.topics.verdicts.body).toBe(
      "A meal above a third of your day's calories reads high; even above half, calories never read very high. " +
      "Those splits are our own rule. Saturated fat and salt notes appear only for a limit you told us about, " +
      "measured against these daily limits.",
    );
  });
});

// The page states three of our own rules as numbers: a fifth off, 15 % on, and the third / half
// shares named by a meal note. They are written as words in 44 languages, so the code they describe is pinned.
import { BAD_SHARE, MAX_DEFICIT_SHARE, MAX_SURPLUS_SHARE, WARN_SHARE } from "../targets.ts";

describe("the numbers SOURCES_COPY states", () => {
  it("match the caps and meal-note shares in targets.ts", () => {
    expect(MAX_DEFICIT_SHARE).toBe(0.2);
    expect(MAX_SURPLUS_SHARE).toBe(0.15);
    expect(WARN_SHARE).toBe(1 / 3);
    expect(BAD_SHARE).toBe(1 / 2);
  });
});
