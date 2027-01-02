// Voice composer layout and lifecycle (calodex_app#4336): the sheets are the contract here —
// a transparent sticky composer, a second note gap, or a mask painted in the wrong colour is a
// visual defect no unit of logic reaches. These pins name the board rule, not one screenshot.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

const chatCss = readFileSync(new URL("../screens/chat.css.ts", import.meta.url).pathname, "utf8");
const shellCss = readFileSync(new URL("../shell.css.ts", import.meta.url).pathname, "utf8");
const shellTs = readFileSync(new URL("../shell.ts", import.meta.url).pathname, "utf8");
const voiceTs = readFileSync(new URL("../voice.ts", import.meta.url).pathname, "utf8");

describe("the voice composer's sheet", () => {
  it("the wave's floor is 8px, live and static, under the same 20px ceiling", () => {
    expect(voiceTs).toContain("Math.round(8 + 12 * level * SHAPE[i]!)");
    expect(chatCss).toContain(".vmic-wave i:nth-child(1) { height: 8px; }");
    expect(voiceTs.includes("4 + 16 * level")).toBe(false);
  });

  it("Chat's sticky composer is opaque chat ground", () => {
    expect(chatCss).toMatch(/\.chat \.comp \{ background: var\(--chat-ground\)/);
  });

  it("an empty composer note takes no vertical space", () => {
    expect(shellCss).toContain(".comp-note:not(.vmic-note):not(:has(> :not([hidden])))");
  });

  it("Chat's wide note indent is scoped away from Home", () => {
    expect(chatCss).toMatch(/\.chat \.vmic-note \{[^}]*padding: 6px 52px 0/);
    expect(chatCss).toMatch(/\.vmic-note \{[^}]*padding: 6px 4px 0/);
  });

  it("both multiline composers wrap a long placeholder instead of clipping it mid-word", () => {
    expect(chatCss).not.toMatch(/textarea\.box::placeholder[^}]*white-space:\s*nowrap/);
    expect(shellCss).not.toMatch(/textarea\.box::placeholder[^}]*white-space:\s*nowrap/);
  });

  it("the composer row keeps the board's 8px gap everywhere", () => {
    expect(shellCss).toMatch(/\.compose \{ display: flex; gap: 8px/);
  });

  it("the paperclip mask is painted ink, as the chat design draws it", () => {
    expect(chatCss).toMatch(/\.chat \.compose \.ib:first-child \.ico \{[^}]*background: var\(--ink\)/);
  });

  it("the idle mic ring is 34px and the listening check glyph 18px", () => {
    expect(chatCss).toContain("transparent 15px, var(--hair) 15.5px, var(--hair) 16.5px, transparent 17px");
    expect(chatCss).toMatch(/\.compose \.cfield \.ib\.vmic\.p \.ico \{ width: 18px; height: 18px/);
  });

  it("the voice control pairs crossfade for 150ms rather than display-swapping", () => {
    expect(chatCss).toContain("transition: opacity .15s var(--ease), visibility .15s");
    expect(chatCss).toContain(".compose .ib.vhidden");
  });

  it("the shared composer anchors side and in-field buttons to the bottom line (calodex_app#4350)", () => {
    expect(shellCss).toMatch(/\.compose \{ display: flex; gap: 8px; align-items: flex-end; \}/);
    expect(chatCss).toMatch(/\.compose \.cfield \.ib\.p \{[^}]*bottom: 0;/);
    expect(chatCss).toMatch(/\.compose \.cfield \.ib\.vmic \{[^}]*bottom: 0;/);
    expect(chatCss).toMatch(/\.chat \.compose \.ib\.vmic-x \{[^}]*bottom: 0;/);
    expect(chatCss).not.toMatch(/\.chat \.compose \.ib\.vmic-x \{[^}]*top: 0;/);
  });

  it("composerRow builds .cfield for every composer and voice.ts never re-parents (calodex_app#4350)", () => {
    expect(shellTs).not.toContain("sendInside");
    expect(voiceTs).not.toContain('!field.classList.contains("cfield")');
  });
});

