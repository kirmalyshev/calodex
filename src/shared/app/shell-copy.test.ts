// The shell's words: the nav labels every client draws (#87). Completeness in all eight languages
// is `localizedGaps`' job in `copy.i18n.test.ts` — this file holds the table's own contract: the
// keys exist, and the labels are the boards' words.

import { describe, expect, it } from "bun:test";
import { BRANDS, branded } from "../brand.ts";
import { LANGS_READY } from "../lang.ts";
import { LANGS, type Lang } from "../types.ts";
import { SHELL_COPY, shellCopyFor } from "./shell-copy.ts";

describe("SHELL_COPY", () => {
  it("has every nav label in every language", () => {
    for (const lang of LANGS_READY) {
      const copy = SHELL_COPY[lang];
      expect(copy, lang).toBeDefined();
      for (const key of ["navHome", "navProgress", "navChat", "navProfile", "logMeal"] as const) {
        expect(copy![key].length, `${lang}.${key}`).toBeGreaterThan(0);
      }
    }
  });

  it("draws the boards' labels in English", () => {
    const en = shellCopyFor("en" as Lang);
    expect(en.navHome).toBe("Home");
    expect(en.navProgress).toBe("Progress");
    expect(en.navChat).toBe("Chat");
    expect(en.navProfile).toBe("Profile");
  });

  it("uses natural Bulgarian voice phrasing without the Russianism 'ввод'", () => {
    const bg = SHELL_COPY.bg!;
    for (const [key, value] of Object.entries(bg)) {
      expect(value, `bg.${key}`).not.toMatch(/ввод/i);
    }
    expect(bg.composerMicUnavailable).toContain("Гласовото въвеждане");
  });

  it("phrases Hungarian composerMicDenied without a fixed article before {domain}", () => {
    const raw = SHELL_COPY.hu!.composerMicDenied;
    expect(raw).toContain("{domain}");
    expect(raw).not.toMatch(/\b[Aa]z?\s+\{domain\}/);
    const calodex = branded(raw, BRANDS.calodex);
    const eait = branded(raw, BRANDS.eait);
    expect(calodex).toContain(BRANDS.calodex.domain);
    expect(calodex).not.toMatch(/\b[Aa]z\s+calodex\.app/);
    expect(eait).toContain(BRANDS.eait.domain);
    expect(eait).not.toMatch(/\b[Aa]\s+eait\.fit/);
  });

  it("uses standard Ukrainian 'Голосове введення' for voice input", () => {
    expect(SHELL_COPY.uk!.composerMicUnavailable).toContain("Голосове введення");
    expect(SHELL_COPY.uk!.composerMicUnavailable).not.toMatch(/ввід/i);
  });

  it("uses informal French 'tu' register across all voice lines", () => {
    const fr = SHELL_COPY.fr!;
    const voiceKeys = [
      "composerMic",
      "composerMicStop",
      "composerMicCancel",
      "composerListening",
      "composerMicBlocked",
      "composerMicDenied",
      "composerMicNothing",
      "composerMicUnavailable",
    ] as const;
    for (const key of voiceKeys) {
      expect(fr[key], `fr.${key}`).not.toMatch(/(?:^|[^\p{L}])(vous|votre|vos|activez|cliquez|écrivez|réessayez)(?=$|[^\p{L}])/iu);
    }
    expect(fr.composerMicDenied).toContain("{domain}");
    expect(fr.composerMicDenied).toContain("Active-le");
    expect(fr.composerMicDenied).toContain("ton navigateur");
    expect(fr.composerMicDenied).toContain("clique");
    expect(fr.composerMicNothing).toContain("Clique");
    expect(fr.composerMicNothing).toContain("réessaie");
    expect(fr.composerMicUnavailable).toContain("Écris ton message");
    expect(fr.composerMicUnavailable).toContain("clique");
  });
});
