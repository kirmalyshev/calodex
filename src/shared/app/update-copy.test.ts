import { describe, expect, it } from "bun:test";
import { LANGS_READY } from "../lang.ts";
import { UPDATE_COPY, updateStepDisplay } from "./update-copy.ts";

describe("updateStepDisplay", () => {
  it("keeps a spaced step counter unbreakable without changing the words", () => {
    expect(updateStepDisplay("Reading your note · 1 of 3")).toBe("Reading your note · 1\u00a0of\u00a03");
    expect(updateStepDisplay("Notiz wird gelesen · 1 von 3")).toBe("Notiz wird gelesen · 1\u00a0von\u00a03");
    expect(updateStepDisplay("Читаем заметку · 1 из 3")).toBe("Читаем заметку · 1\u00a0из\u00a03");
  });

  it("leaves lines without a numeric counter untouched", () => {
    expect(updateStepDisplay("Waiting for connection. It sends itself.")).toBe("Waiting for connection. It sends itself.");
  });

  it("covers every step counter in every shipped language", () => {
    for (const lang of LANGS_READY) {
      for (const lines of Object.values(UPDATE_COPY[lang]!.steps)) {
        for (const line of lines) {
          const shown = updateStepDisplay(line);
          const counter = shown.split(" · ").at(-1)!;
          expect(counter).not.toMatch(/ /);
        }
      }
    }
  });
});
