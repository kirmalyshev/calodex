// The "How we calculate · Sources" page's words: every ready language has them, translated, with
// `{cite}` kept for the link's aria label.

import { describe, expect, it } from "bun:test";
import { LANGS_READY, genderedRussian } from "../lang.ts";
import { SOURCES_COPY } from "./sources-copy.ts";

describe("SOURCES_COPY", () => {
  it("has a table for every ready language, translated, with {cite} kept", () => {
    const en = SOURCES_COPY.en;
    for (const lang of LANGS_READY) {
      const copy = SOURCES_COPY[lang];
      expect(copy, lang).toBeDefined();
      expect(copy!.opens, lang).toContain("{cite}");
      if (lang === "en") continue;
      expect(copy!.entry, lang).not.toBe(en.entry);
      expect(copy!.title, lang).not.toBe(en.title);
    }
  });

  it("does not tell a Russian reader their gender", () => {
    // Not exported from index.ts, so copy.i18n.test.ts's sweep does not reach it.
    expect(genderedRussian(SOURCES_COPY.ru)).toEqual([]);
  });
});
