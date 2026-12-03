// Font fallback for the share card (#3876). Montserrat is the card's face; these Noto TTF subsets
// exist only for the scripts Montserrat does not cover. They are materialised at BUILD time by
// card-fonts-build.ts — exact glyph subsets of the unicode-range chunks, wght axis only — and copied into the image.
// Runtime reads the manifest and hands resvg plain TTF paths; it never decodes a font and never
// writes a cache into the small tmpfs production mounts at /tmp.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Lang } from "@eait/shared";

type Range = readonly [number, number];
export type PackKey = "base" | "jp" | "sc" | "tc" | "kr" | "thai";

interface PackInfo {
  prefix: string;
  subsets: { id: string; ranges: Range[] }[];
}
interface Manifest {
  packs: Record<PackKey, { prefix: string; subsets: Record<string, { ranges: string }> }>;
}

const FONT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "shared", "assets", "fonts", "card");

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

const manifest = JSON.parse(readFileSync(join(FONT_DIR, "manifest.json"), "utf8")) as Manifest;
const infos = new Map<PackKey, PackInfo>();

const packInfo = (key: PackKey): PackInfo => {
  const cached = infos.get(key);
  if (cached) return cached;
  const pack = manifest.packs[key];
  const info: PackInfo = {
    prefix: pack.prefix,
    subsets: Object.entries(pack.subsets).map(([id, subset]) => ({ id, ranges: parseRanges(subset.ranges) })),
  };
  infos.set(key, info);
  return info;
};

const fontTtfPath = (key: PackKey, subset: string): string => join(FONT_DIR, key, `${subset}.ttf`);

const inRanges = (ranges: Range[], cp: number): boolean =>
  ranges.some(([start, end]) => cp >= start && cp <= end);

export type FallbackFontScanProbe = (codePoint: number) => void;

const subsetsForText = (info: PackInfo, text: string, onCodePointScan?: FallbackFontScanProbe): string[] => {
  const needed = new Set<string>();
  const byCodePoint = new Map<number, string[]>();
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    onCodePointScan?.(cp);
    let matches = byCodePoint.get(cp);
    if (!matches) {
      matches = [];
      for (const subset of info.subsets) {
        if (!needed.has(subset.id) && inRanges(subset.ranges, cp)) matches.push(subset.id);
      }
      byCodePoint.set(cp, matches);
    }
    for (const id of matches) needed.add(id);
  }
  return [...needed];
};

const has = (text: string, start: number, end: number, onCodePointScan?: FallbackFontScanProbe): boolean => {
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    onCodePointScan?.(cp);
    if (cp >= start && cp <= end) return true;
  }
  return false;
};

const hasAny = (text: string, ranges: Range[], onCodePointScan?: FallbackFontScanProbe): boolean =>
  ranges.some(([s, e]) => has(text, s, e, onCodePointScan));

/** The regional CJK face: script evidence first, then the profile's language for shared Han glyphs. */
const cjkPack = (text: string, lang: Lang, onCodePointScan?: FallbackFontScanProbe): PackKey => {
  if (hasAny(text, [[0x3040, 0x30ff]], onCodePointScan)) return "jp";
  if (hasAny(text, [[0xac00, 0xd7af], [0x1100, 0x11ff], [0x3130, 0x318f]], onCodePointScan)) return "kr";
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

// Han ideographs are shared across the regional Noto faces even though kana and Hangul are not.
const HAN_RANGES: Range[] = [
  [0x2e80, 0x2eff], [0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xf900, 0xfaff],
  [0x20000, 0x2a6df], [0x2a700, 0x2ebef], [0x2f800, 0x2fa1f],
];
const CJK_PACKS: PackKey[] = ["jp", "sc", "tc", "kr"];

/** The packs this exact card text needs. `base` rides along for Greek and Latin-edge fallback. */
export const fallbackPacksForText = (text: string, lang: Lang, onCodePointScan?: FallbackFontScanProbe): PackKey[] => {
  const packs = new Set<PackKey>(["base"]);
  if (hasAny(text, CJK_RANGES, onCodePointScan)) {
    const primary = cjkPack(text, lang, onCodePointScan);
    packs.add(primary);
    // A Han-only string carries no script evidence of its own (親子丼 can arrive from an English
    // profile), so let the other regional subsets act as fallback after the preferred one. The
    // primary stays first: a glyph it keeps renders in exactly the face the pre-subset renderer used.
    if (hasAny(text, HAN_RANGES, onCodePointScan)) for (const key of CJK_PACKS) packs.add(key);
  }
  for (const [key, ranges] of SCRIPT_PACKS) if (hasAny(text, ranges, onCodePointScan)) packs.add(key);
  return [...packs];
};

// Dish names are user input, so the memo is bounded: the newest 64 resolutions stay warm and an
// older one is recomputed rather than the worker growing one entry per shared meal.
const FALLBACK_RESOLUTION_CACHE_MAX = 64;
const fallbackResolutionCache = new Map<string, string[]>();

/** Plain-TTF paths for the subsets covering this card's exact text, generated at build time. */
export const fallbackFontFiles = async (
  text: string, lang: Lang, onCodePointScan?: FallbackFontScanProbe,
): Promise<string[]> => {
  const cacheKey = `${lang}\n${text}`;
  const cached = fallbackResolutionCache.get(cacheKey);
  if (cached) {
    fallbackResolutionCache.delete(cacheKey);
    fallbackResolutionCache.set(cacheKey, cached);
    return [...cached];
  }
  const out: string[] = [];
  for (const key of fallbackPacksForText(text, lang, onCodePointScan)) {
    const info = packInfo(key);
    for (const subset of subsetsForText(info, text, onCodePointScan)) out.push(fontTtfPath(key, subset));
  }
  const oldest = fallbackResolutionCache.keys().next().value;
  if (fallbackResolutionCache.size >= FALLBACK_RESOLUTION_CACHE_MAX && oldest !== undefined) fallbackResolutionCache.delete(oldest);
  fallbackResolutionCache.set(cacheKey, [...out]);
  return out;
};

const MONTSERRAT_RANGES: Range[] = [
  [0x0000, 0x00ff], [0x0100, 0x017f], [0x0180, 0x024f], [0x1e00, 0x1eff],
  [0x0400, 0x052f], [0x2000, 0x206f], [0x20a0, 0x20bf], [0x2100, 0x214f],
];

const cmapCoverageCache = new Map<string, Set<number>>();

const tableOffset = (bytes: Buffer, wanted: string): number | null => {
  const count = bytes.readUInt16BE(4);
  for (let i = 0; i < count; i++) {
    const record = 12 + i * 16;
    if (bytes.toString("ascii", record, record + 4) === wanted) return bytes.readUInt32BE(record + 8);
  }
  return null;
};

const addCmapFormat4 = (bytes: Buffer, at: number, coverage: Set<number>): void => {
  const length = bytes.readUInt16BE(at + 2);
  const end = at + length;
  const segmentCount = bytes.readUInt16BE(at + 6) / 2;
  const endCodes = at + 14;
  const startCodes = endCodes + segmentCount * 2 + 2;
  const deltas = startCodes + segmentCount * 2;
  const rangeOffsets = deltas + segmentCount * 2;
  for (let segment = 0; segment < segmentCount; segment++) {
    const start = bytes.readUInt16BE(startCodes + segment * 2);
    const last = bytes.readUInt16BE(endCodes + segment * 2);
    if (start === 0xffff && last === 0xffff) continue;
    const delta = bytes.readInt16BE(deltas + segment * 2);
    const rangeOffsetAt = rangeOffsets + segment * 2;
    const rangeOffset = bytes.readUInt16BE(rangeOffsetAt);
    for (let cp = start; cp <= last; cp++) {
      let glyph = 0;
      if (rangeOffset === 0) {
        glyph = (cp + delta) & 0xffff;
      } else {
        const glyphAt = rangeOffsetAt + rangeOffset + (cp - start) * 2;
        if (glyphAt + 2 > end) continue;
        glyph = bytes.readUInt16BE(glyphAt);
        if (glyph !== 0) glyph = (glyph + delta) & 0xffff;
      }
      if (glyph !== 0) coverage.add(cp);
    }
  }
};

const addCmapFormat12 = (bytes: Buffer, at: number, coverage: Set<number>): void => {
  const groupCount = bytes.readUInt32BE(at + 12);
  for (let group = 0; group < groupCount; group++) {
    const record = at + 16 + group * 12;
    const start = bytes.readUInt32BE(record);
    const last = bytes.readUInt32BE(record + 4);
    const firstGlyph = bytes.readUInt32BE(record + 8);
    for (let cp = start; cp <= last; cp++) {
      if (firstGlyph + cp - start !== 0) coverage.add(cp);
    }
  }
};

/** The actual cmap of one generated TTF. Range metadata cannot speak for an exact glyph subset. */
const cmapCoverage = (file: string): Set<number> => {
  const cached = cmapCoverageCache.get(file);
  if (cached) return cached;
  const bytes = readFileSync(file);
  const coverage = new Set<number>();
  const cmap = tableOffset(bytes, "cmap");
  if (cmap !== null) {
    const count = bytes.readUInt16BE(cmap + 2);
    for (let i = 0; i < count; i++) {
      const at = cmap + bytes.readUInt32BE(cmap + 4 + i * 8 + 4);
      const format = bytes.readUInt16BE(at);
      if (format === 4) addCmapFormat4(bytes, at, coverage);
      if (format === 12) addCmapFormat12(bytes, at, coverage);
    }
  }
  cmapCoverageCache.set(file, coverage);
  return coverage;
};

/**
 * Characters neither Montserrat nor the selected fallback subsets' actual cmaps cover,
 * deduplicated. The test uses this as the no-tofu gate; the renderer itself still gets every byte
 * it needs as a buffer.
 */
export const missingFallbackCoverage = (text: string, lang: Lang, packKeys?: PackKey[]): string[] => {
  const missing = new Set<string>();
  const infosForText = (packKeys ?? fallbackPacksForText(text, lang)).map((key) => ({ key, info: packInfo(key) }));
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (cp < 0x20 || cp === 0x7f) continue;
    if (inRanges(MONTSERRAT_RANGES, cp)) continue;
    const candidates = infosForText.flatMap(({ key, info }) =>
      info.subsets.filter((subset) => inRanges(subset.ranges, cp)).map((subset) => fontTtfPath(key, subset.id)));
    if (candidates.some((file) => cmapCoverage(file).has(cp))) continue;
    missing.add(ch);
  }
  return [...missing];
};
