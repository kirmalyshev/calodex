// The browser half of the reminders row: once subscribed it must promise the phone and this
// browser, not one phone operating system. English is pinned verbatim because the wording was
// approved as public copy.
import { describe, expect, it } from "bun:test";
import { LANGS_READY } from "../lang.ts";
import { REMINDERS_WEB_COPY } from "./reminders-web-copy.ts";

describe("REMINDERS_WEB_COPY", () => {
  it("names the phone and this browser in English", () => {
    expect(REMINDERS_WEB_COPY.en.note).toBe("Reminders arrive on your phone and in this browser.");
  });

  it("names no phone operating system in any language", () => {
    for (const lang of LANGS_READY) {
      expect(REMINDERS_WEB_COPY[lang].note, lang).not.toMatch(/\biOS\b|\biPhone\b|\bAndroid\b/);
    }
  });
});
