// The share-card font coverage corpus (#1024).
//
// The renderer must cover two kinds of text: copy the product itself writes, and meal names the
// user writes. The first is knowable exactly: every localized table and Lingui catalog in shared.
// The second is unbounded, so the corpus also carries a standard common-input character set per
// script: JIS X 0208 level-1 kanji plus kana for Japanese, GB2312 level-1 hanzi for Simplified
// Chinese, Big5 level-1 hanzi for Traditional Chinese, the KS X 1001 Hangul syllables, the whole
// Thai block, and the Latin/Greek/Cyrillic ranges the supported locales use. The build then subsets
// to those exact glyphs. A rarer glyph in an otherwise supported script can still render as tofu;
// that is the deliberate coverage/budget trade-off, and this module makes it testable rather than
// accidental.

import * as shared from "@eait/shared";
import {
  LANGS, catalogText, shareCardSupported, type Lang,
} from "@eait/shared";

export type CardFontPack = "base" | "jp" | "sc" | "tc" | "kr" | "thai";

const SCRIPT_LANGS: Record<CardFontPack, readonly Lang[]> = {
  base: LANGS.filter((lang) => shareCardSupported(lang) && !["ja", "ko", "zh-Hans", "zh-Hant", "th"].includes(lang)),
  jp: ["ja"],
  sc: ["zh-Hans"],
  tc: ["zh-Hant"],
  kr: ["ko"],
  thai: ["th"],
};

/**
 * The dynamic meal names the card regression suite renders for the non-Montserrat scripts. They
 * are part of the corpus because they are the contract's proof inputs: a subsetting change cannot
 * be invisible to the no-tofu test by dropping the exact glyphs the proof renders.
 */
export const CARD_REFERENCE_NAMES: Partial<Record<Lang, string>> = {
  ja: "親子丼と味噌汁",
  ko: "김치볶음밥",
  "zh-Hans": "宫保鸡丁配米饭",
  "zh-Hant": "宮保雞丁配米飯",
  th: "ข้าวผัดไข่",
};

/**
 * A small food-domain vocabulary for the scripts Montserrat cannot draw. It is not user-facing
 * copy and therefore not a `Localized` table: it is the product-domain part of the exact glyph
 * subset. The standard input sets below carry the neighbouring ingredients and dish names without
 * pretending a finite list can enumerate user input.
 */
const CARD_FOOD_VOCABULARY: Partial<Record<Lang, readonly string[]>> = {
  ja: [
    "寿司", "ラーメン", "天ぷら", "焼き鳥", "牛丼", "カレー", "ご飯", "納豆", "刺身",
    "うどん", "そば", "おにぎり", "豆腐", "野菜", "魚", "肉", "卵",
  ],
  ko: [
    "비빔밥", "불고기", "삼겹살", "라면", "떡볶이", "김밥", "된장찌개", "닭갈비",
    "밥", "국수", "만두", "생선", "두부", "계란",
  ],
  "zh-Hans": [
    "炒饭", "面条", "饺子", "包子", "牛肉", "鸡肉", "猪肉", "豆腐", "青菜", "鸡蛋", "汤", "火锅", "烤鸭", "蔬菜",
  ],
  "zh-Hant": [
    "炒飯", "麵條", "餃子", "包子", "牛肉", "雞肉", "豬肉", "豆腐", "青菜", "雞蛋", "湯", "火鍋", "烤鴨", "蔬菜",
  ],
  th: [
    "ผัดไทย", "ต้มยำกุ้ง", "แกงเขียวหวาน", "ส้มตำ", "ข้าวมันไก่", "หมูย่าง", "ไก่ทอด",
    "ก๋วยเตี๋ยว", "ข้าวต้ม", "ปลาเผา", "ไข่เจียว", "ผัก", "ผลไม้",
  ],
};

// Legacy CJK encodings are used here as compact, standardised COMMON-CHARACTER inventories, not as
// text encodings a user ever sees. TextDecoder is fatal while these are generated: an unassigned
// byte pair is skipped rather than becoming U+FFFD in the corpus.
const decodeByteGrid = (encoding: string, firstBytes: readonly number[], secondBytes: readonly number[]): string => {
  const decoder = new TextDecoder(encoding as ConstructorParameters<typeof TextDecoder>[0], { fatal: true });
  const out: string[] = [];
  for (const first of firstBytes) for (const second of secondBytes) {
    try {
      const decoded = decoder.decode(new Uint8Array([first, second]));
      if (!decoded.includes("\ufffd")) out.push(decoded);
    } catch { /* an unassigned pair in the standard's grid */ }
  }
  return out.join("");
};

const inclusive = (start: number, end: number): number[] =>
  [...Array(end - start + 1)].map((_, i) => start + i);

const codepoints = (start: number, end: number): string =>
  inclusive(start, end).map((cp) => String.fromCodePoint(cp)).join("");

const CJK_PUNCTUATION_AND_FULLWIDTH = `${codepoints(0x3000, 0x303f)}${codepoints(0xff00, 0xffef)}`;
const LEGACY_GRID_CELLS = inclusive(0xa1, 0xfe);
const BIG5_TRAIL_BYTES = [...inclusive(0x40, 0x7e), ...inclusive(0xa1, 0xfe)];

// Food characters that are common on menus but sit outside the legacy standards' first level.
// They are characters, not copy: a standard set plus these is the user-input coverage contract.
const JP_MENU_KANJI = "餃炒丼鰹鮪鮨鮫鯖鮒鮎鯉鯛鱈鱒蛤蛸烏賊豚鶏茄葱蒜姜辣椒韭芹椎茸菠薐餅餡饅醤漬炙";
const SC_MENU_HANZI = "粽馄饨鲷鲭鲅鲟鱿鲈鳕蚝豉蘸焖煲";
const TC_MENU_HANZI = "鱈鯛鯖鮭鰻鱒魷蠔豉蘸燜煲";

const standardInputCoverage = (pack: CardFontPack): string => {
  if (pack === "jp") {
    // JIS X 0208 rows 16–47 are its level-1 kanji (2,965); rows 1–15 are symbols and rows 48+
    // level-2 kanji. Kana and punctuation are explicit Unicode blocks so no menu spacing mark is
    // dependent on product copy happening to use it first.
    const jisLevel1 = decodeByteGrid(
      "euc-jp",
      inclusive(16, 47).map((row) => row + 0xa0),
      LEGACY_GRID_CELLS,
    );
    return `${CJK_PUNCTUATION_AND_FULLWIDTH}${codepoints(0x3040, 0x30ff)}${jisLevel1}${JP_MENU_KANJI}`;
  }
  if (pack === "sc") {
    // GB2312 rows 16–55 are the 3,755 level-1 (frequency-ordered) hanzi. Level-2 rows are rarer;
    // the menu string adds the food characters the first level omits.
    const gbLevel1 = decodeByteGrid(
      "gb2312",
      inclusive(16, 55).map((row) => row + 0xa0),
      LEGACY_GRID_CELLS,
    );
    return `${CJK_PUNCTUATION_AND_FULLWIDTH}${gbLevel1}${SC_MENU_HANZI}`;
  }
  if (pack === "tc") {
    // Big5's first level is the contiguous bigram range A440–C67E: the traditional script's
    // standard 5,401 common hanzi. Decode the valid pairs in that range and skip unassigned ones.
    const firstBytes = inclusive(0xa4, 0xc6);
    const pairs: string[] = [];
    const decoder = new TextDecoder("big5", { fatal: true });
    for (const first of firstBytes) for (const second of BIG5_TRAIL_BYTES) {
      if ((first << 8 | second) < 0xa440 || (first << 8 | second) > 0xc67e) continue;
      try { pairs.push(decoder.decode(new Uint8Array([first, second]))); } catch { /* unassigned */ }
    }
    return `${CJK_PUNCTUATION_AND_FULLWIDTH}${pairs.join("")}${TC_MENU_HANZI}`;
  }
  if (pack === "kr") {
    // KS X 1001's double-byte grid carries exactly the 2,350 common precomposed Hangul syllables
    // alongside hanja and symbols. Korean input is syllabic rather than hanja-first on the card,
    // so the syllables are the user-input set; the shared food words above cover the rest.
    const decoded = decodeByteGrid("euc-kr", LEGACY_GRID_CELLS, LEGACY_GRID_CELLS);
    const hangul = [...decoded].filter((ch) => {
      const cp = ch.codePointAt(0)!;
      return cp >= 0xac00 && cp <= 0xd7a3;
    }).join("");
    return `${CJK_PUNCTUATION_AND_FULLWIDTH}${hangul}`;
  }
  if (pack === "thai") return codepoints(0x0e00, 0x0e7f);
  // Latin plate names are mostly Montserrat's, but the fallback scanner must not lose the edges
  // Montserrat does not draw: extended Latin and combining marks, Greek, Cyrillic, punctuation,
  // currency and letterlike symbols.
  return [
    [0x20, 0x024f], [0x0300, 0x036f], [0x0370, 0x03ff], [0x0400, 0x052f],
    [0x1e00, 0x1eff], [0x2000, 0x206f], [0x20a0, 0x20bf], [0x2100, 0x214f],
  ].map(([start, end]) => codepoints(start!, end!)).join("");
};

const IS_LANG = new Set<string>(LANGS);
const isLocalizedTable = (node: object): node is Record<string, unknown> => {
  const keys = Object.keys(node);
  return keys.length > 0 && keys.every((key) => IS_LANG.has(key)) && Object.hasOwn(node, "en");
};

const collectStrings = (node: unknown, out: string[]): void => {
  if (typeof node === "string") { out.push(node); return; }
  if (typeof node !== "object" || node === null) return;
  if (Array.isArray(node)) { for (const value of node) collectStrings(value, out); return; }
  for (const value of Object.values(node)) collectStrings(value, out);
};

const localizedTableText = (): Map<Lang, string[]> => {
  const perLang = new Map<Lang, string[]>();
  const seen = new WeakSet<object>();
  const walk = (node: unknown): void => {
    if (typeof node !== "object" || node === null || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) { for (const value of node) walk(value); return; }
    if (isLocalizedTable(node)) {
      for (const [lang, value] of Object.entries(node)) {
        const strings = perLang.get(lang as Lang) ?? [];
        collectStrings(value, strings);
        perLang.set(lang as Lang, strings);
      }
      return;
    }
    for (const value of Object.values(node)) walk(value);
  };
  walk(shared);
  return perLang;
};

let cached: Map<Lang, string[]> | null = null;
const sharedText = (): Map<Lang, string[]> => {
  if (cached) return cached;
  cached = localizedTableText();
  for (const lang of LANGS) {
    const strings = cached.get(lang) ?? [];
    strings.push(...Object.values(catalogText(lang)));
    cached.set(lang, strings);
  }
  return cached;
};

/** Every glyph-triggering character the card may need for one Noto pack. */
export const cardFontCoverageText = (pack: CardFontPack): string => {
  const chunks: string[] = [];
  const tables = sharedText();
  for (const lang of SCRIPT_LANGS[pack]) {
    chunks.push(...tables.get(lang) ?? []);
    const reference = CARD_REFERENCE_NAMES[lang];
    if (reference) chunks.push(reference);
    chunks.push(...CARD_FOOD_VOCABULARY[lang] ?? []);
  }
  // The invariant marks are Latin, digits and separators. Montserrat draws most of them, but the
  // fallback scanner sees the whole SVG text rather than knowing which face won each glyph.
  if (pack === "base") chunks.push("calodex eait.fit/r/ 0123456789·.:-—…’'");
  chunks.push(standardInputCoverage(pack));
  // Only presence matters, so dedupe before every unicode-range chunk asks whether it intersects
  // and before the exact-glyph subset is handed to harfbuzz.
  return [...new Set(chunks.join(""))].join("");
};
