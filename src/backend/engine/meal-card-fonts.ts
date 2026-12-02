// Font fallback for the share card (#3876). Montserrat is the card's face; the Noto variable
// fonts below exist only for the scripts Montserrat does not cover. They are the wght axis alone —
// no width axis, no italics — and the unicode-range metadata is used to load only the subset files
// the card's own words need. Nothing is fetched: the woff2 bytes ship in the backend's dependencies
// and are handed to resvg as buffers, because resvg's fontFiles filter does not read woff2.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Lang } from "@eait/shared";

const require = createRequire(import.meta.url);

type Range = readonly [number, number];
type PackKey = "base" | "jp" | "sc" | "tc" | "kr" | "thai";

interface PackSpec {
  pkg: string;
  prefix: string;
}
interface PackInfo extends PackSpec {
  subsets: { id: string; ranges: Range[] }[];
  buffers: Map<string, Uint8Array>;
}

const PACKS: Record<PackKey, PackSpec> = {
  base: { pkg: "@fontsource-variable/noto-sans", prefix: "noto-sans" },
  jp: { pkg: "@fontsource-variable/noto-sans-jp", prefix: "noto-sans-jp" },
  sc: { pkg: "@fontsource-variable/noto-sans-sc", prefix: "noto-sans-sc" },
  tc: { pkg: "@fontsource-variable/noto-sans-tc", prefix: "noto-sans-tc" },
  kr: { pkg: "@fontsource-variable/noto-sans-kr", prefix: "noto-sans-kr" },
  thai: { pkg: "@fontsource-variable/noto-sans-thai", prefix: "noto-sans-thai" },
};

const infos = new Map<PackKey, PackInfo>();

const parseRanges = (encoded: string): Range[] => {
  const out: Range[] = [];
  for (const part of encoded.split(",")) {
    const m = /^\s*U\+([0-9a-f]+)(?:-([0-9a-f]+))?\s*$/i.exec(part);
    if (!m) continue;
    const start = parseInt(m[1]!, 16);
    out.push([start, m[2] ? parseInt(m[2], 16) : start]);
  }
  return out;
};

const packInfo = (key: PackKey): PackInfo => {
  const cached = infos.get(key);
  if (cached) return cached;
  const spec = PACKS[key];
  const unicode = require(`${spec.pkg}/unicode.json`) as Record<string, string>;
  const info: PackInfo = {
    ...spec,
    subsets: Object.entries(unicode).map(([raw, encoded]) => ({
      id: raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw,
      ranges: parseRanges(encoded),
    })),
    buffers: new Map(),
  };
  infos.set(key, info);
  return info;
};

const fontPath = (info: PackInfo, subset: string): string =>
  require.resolve(`${info.pkg}/files/${info.prefix}-${subset}-wght-normal.woff2`);

const fontBuffer = (info: PackInfo, subset: string): Uint8Array => {
  const cached = info.buffers.get(subset);
  if (cached) return cached;
  const bytes = new Uint8Array(readFileSync(fontPath(info, subset)));
  info.buffers.set(subset, bytes);
  return bytes;
};

const inRanges = (ranges: Range[], cp: number): boolean =>
  ranges.some(([start, end]) => cp >= start && cp <= end);

const subsetsForText = (info: PackInfo, text: string): string[] => {
  const needed = new Set<string>();
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    for (const subset of info.subsets) {
      if (inRanges(subset.ranges, cp)) needed.add(subset.id);
    }
  }
  return [...needed];
};

const has = (text: string, start: number, end: number): boolean => {
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp >= start && cp <= end) return true;
  }
  return false;
};

const hasAny = (text: string, ranges: Range[]): boolean => ranges.some(([s, e]) => has(text, s, e));

/** The regional CJK face: script evidence first, then the profile's language for shared Han glyphs. */
const cjkPack = (text: string, lang: Lang): PackKey => {
  if (hasAny(text, [[0x3040, 0x30ff]])) return "jp";
  if (hasAny(text, [[0xac00, 0xd7af], [0x1100, 0x11ff], [0x3130, 0x318f]])) return "kr";
  if (lang === "ja") return "jp";
  if (lang === "ko") return "kr";
  if (lang === "zh-Hant") return "tc";
  return "sc";
};

// Only scripts the renderer can actually draw get a fallback: the Indic blocks are deliberately
// absent — those locales are refused the card entirely (`shareCardSupported`, ieat-app#3884).
const SCRIPT_PACKS: [PackKey, Range[]][] = [
  ["thai", [[0x0e00, 0x0e7f]]],
];

const CJK_RANGES: Range[] = [
  [0x2e80, 0x2eff], [0x3000, 0x30ff], [0x3130, 0x318f], [0x3400, 0x4dbf],
  [0x4e00, 0x9fff], [0xac00, 0xd7af], [0xf900, 0xfaff], [0xff00, 0xffef],
  [0x1100, 0x11ff], [0x20000, 0x2a6df], [0x2a700, 0x2ebef], [0x2f800, 0x2fa1f],
];

/** The packs this exact card text needs. `base` rides along for Greek and Latin-edge fallback. */
export const fallbackPacksForText = (text: string, lang: Lang): PackKey[] => {
  const packs = new Set<PackKey>(["base"]);
  if (hasAny(text, CJK_RANGES)) packs.add(cjkPack(text, lang));
  for (const [key, ranges] of SCRIPT_PACKS) if (hasAny(text, ranges)) packs.add(key);
  return [...packs];
};

/** Compressed font bytes for the subsets covering this card's exact text, cached compressed in memory. */
export const fallbackFontBuffers = (text: string, lang: Lang): Uint8Array[] => {
  const out: Uint8Array[] = [];
  for (const key of fallbackPacksForText(text, lang)) {
    const info = packInfo(key);
    for (const subset of subsetsForText(info, text)) out.push(fontBuffer(info, subset));
  }
  return out;
};

const MONTSERRAT_RANGES: Range[] = [
  [0x0000, 0x00ff], [0x0100, 0x017f], [0x0180, 0x024f], [0x1e00, 0x1eff],
  [0x0400, 0x052f], [0x2000, 0x206f], [0x20a0, 0x20bf], [0x2100, 0x214f],
];

/**
 * Characters neither Montserrat nor the selected fallback metadata covers, deduplicated. The test
 * uses this as the no-tofu gate; the renderer itself still gets every byte it needs as a buffer.
 */
export const missingFallbackCoverage = (text: string, lang: Lang): string[] => {
  const missing = new Set<string>();
  const infosForText = fallbackPacksForText(text, lang).map(packInfo);
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x20 || cp === 0x7f) continue;
    if (inRanges(MONTSERRAT_RANGES, cp)) continue;
    if (infosForText.some((info) => info.subsets.some((s) => inRanges(s.ranges, cp)))) continue;
    missing.add(ch);
  }
  return [...missing];
};
