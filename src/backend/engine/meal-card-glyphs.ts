// Typed scripts on the share card (calodex#1075): emoji, Arabic and the Indic scripts.
//
// resvg 2.6.2 takes one fallback face per text run and zips glyphs by index while doing it, which
// drops or mangles a shaped cluster beside Latin. So a line holding such a script is shaped here
// with HarfBuzz and drawn as outlines; every other line stays an SVG <text>.

import { readFileSync } from "node:fs";
import * as hb from "harfbuzzjs";
import { graphemes, type Lang } from "@eait/shared";
import { isTypedScript, fontFilesForText } from "./meal-card-fonts.ts";

const fonts = new Map<string, { font: hb.Font; upem: number }>();
const load = (file: string) => {
  let hit = fonts.get(file);
  if (!hit) {
    const face = new hb.Face(new hb.Blob(readFileSync(file)), 0);
    hit = { font: new hb.Font(face), upem: face.upem };
    fonts.set(file, hit);
  }
  return hit;
};

const shape = (file: string, text: string) => {
  const buffer = new hb.Buffer();
  buffer.addText(text);
  buffer.guessSegmentProperties();
  hb.shape(load(file).font, buffer);
  return buffer.getGlyphInfosAndPositions();
};

/** Cut a line into same-face runs, in drawing order. `primary` is the card's own face. */
const runs = (line: string, primary: string, lang: Lang): { file: string; text: string }[] => {
  const candidates = [primary, ...fontFilesForText(line, lang)];
  const out: { file: string; text: string }[] = [];
  for (const g of graphemes(line)) {
    // Joiners and variation selectors have no glyph of their own to look for.
    const visible = g.replaceAll(/[‌‍︎️]/g, "");
    const file = candidates.find((f) => shape(f, visible).every((glyph) => glyph.codepoint !== 0)) ?? primary;
    const last = out.at(-1);
    // A space stays a run of its own, or reversing the runs would carry it to the wrong side.
    if (last?.file === file && g !== " " && last.text !== " ") last.text += g;
    else out.push({ file, text: g });
  }
  // ponytail: a right-to-left line reverses its runs; real bidi (UAX #9) if mixed lines need it.
  return /^[^\p{L}]*\p{Script=Arabic}/u.test(line) ? out.reverse() : out;
};

/** Whether the line needs this path at all. */
export const needsShaping = (line: string): boolean => [...line].some((ch) => isTypedScript(ch));

/** How many glyphs of the line no face draws: the no-tofu gate. */
export const tofuCount = (line: string, primary: string, lang: Lang): number =>
  runs(line, primary, lang).flatMap((run) => shape(run.file, run.text)).filter((glyph) => glyph.codepoint === 0).length;

/** The line as outlines with its baseline at (x, y), shrunk if it would pass `maxWidth`. */
export const shapedLine = (
  line: string, primary: string, lang: Lang, x: number, y: number, fontSize: number, maxWidth: number, fill: string,
): string => {
  let pen = 0;
  const glyphs: string[] = [];
  for (const run of runs(line, primary, lang)) {
    const { font, upem } = load(run.file);
    const scale = fontSize / upem;
    for (const glyph of shape(run.file, run.text)) {
      const d = font.glyphToPath(glyph.codepoint);
      if (d) {
        glyphs.push(`<path transform="translate(${pen + (glyph.xOffset ?? 0) * scale} ${-(glyph.yOffset ?? 0) * scale}) scale(${scale} ${-scale})" d="${d}"/>`);
      }
      pen += (glyph.xAdvance ?? 0) * scale;
    }
  }
  return `<g transform="translate(${x} ${y}) scale(${Math.min(1, maxWidth / (pen || 1))})" fill="${fill}">${glyphs.join("")}</g>`;
};
