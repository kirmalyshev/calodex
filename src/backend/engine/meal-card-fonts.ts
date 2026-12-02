// Font fallback for the share card (#3876). Montserrat is the card's face; the Noto variable
// fonts below exist only for the scripts Montserrat does not cover. They are the wght axis alone —
// no width axis, no italics — and the unicode-range metadata is used to load only the subset files
// the card's own words need. Nothing is fetched: the woff2 bytes ship in the backend's dependencies.
// resvg's musl build reads neither woff2 nor fontBuffers (proven in the alpine proof: blank renders
// for both, valid output for plain TTF files), so each needed subset is decompressed once with
// wawoff2 into a tmpdir cache and handed to resvg as a plain TTF path.

import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import wawoff2 from "wawoff2";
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
  ttfPaths: Map<string, string>;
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
    ttfPaths: new Map(),
  };
  infos.set(key, info);
  return info;
};

const fontPath = (info: PackInfo, subset: string): string =>
  require.resolve(`${info.pkg}/files/${info.prefix}-${subset}-wght-normal.woff2`);

const FONT_CACHE_DIR = join(tmpdir(), "calodex-card-fonts");

/**
 * The subset as a plain TTF on disk, decoded once per host. The cache key is the woff2's own hash,
 * so a package upgrade writes a new file and a stale one is simply never read; uniquely named
 * staging files plus rename make a racing worker or replica's write a no-op rather than a torn file.
 */
const fontTtfPath = async (info: PackInfo, subset: string): Promise<string> => {
  const known = info.ttfPaths.get(subset);
  if (known && existsSync(known)) return known;
  const cached = info.buffers.get(subset);
  const woff2 = cached ?? new Uint8Array(readFileSync(fontPath(info, subset)));
  if (!cached) info.buffers.set(subset, woff2);
  const key = createHash("sha256").update(woff2).digest("hex").slice(0, 16);
  const out = join(FONT_CACHE_DIR, `${info.prefix}-${subset}-${key}.ttf`);
  if (!existsSync(out)) {
    mkdirSync(FONT_CACHE_DIR, { recursive: true });
    const ttf = Buffer.from(await wawoff2.decompress(woff2));
    const staging = `${out}.${process.pid}-${randomUUID()}`;
    writeFileSync(staging, ttf);
    renameSync(staging, out);
  }
  info.ttfPaths.set(subset, out);
  return out;
};

const inRanges = (ranges: Range[], cp: number): boolean =>
  ranges.some(([start, end]) => cp >= start && cp <= end);

const subsetsForText = (info: PackInfo, text: string): string[] => {
  const needed = new Set<string>();
  const byCodePoint = new Map<number, string[]>();
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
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

/** Plain-TTF paths for the subsets covering this card's exact text, decoded once per host. */
export const fallbackFontFiles = async (text: string, lang: Lang): Promise<string[]> => {
  const out: string[] = [];
  for (const key of fallbackPacksForText(text, lang)) {
    const info = packInfo(key);
    for (const subset of subsetsForText(info, text)) out.push(await fontTtfPath(info, subset));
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
