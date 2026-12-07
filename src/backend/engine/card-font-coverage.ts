// The share-card font coverage corpus (#1024).
//
// The renderer must cover two kinds of text: copy the product itself writes, and meal names the
// user writes. The first is knowable exactly: every localized table and Lingui catalog in shared.
// The second is unbounded, so the corpus also carries a standard common-input character set per
// script: JIS X 0208 symbols and level-1 kanji plus kana for Japanese, GB2312 symbols and
// level-1 hanzi for Simplified Chinese, Big5 symbols and level-1 hanzi for Traditional Chinese,
// the KS X 1001 Hangul syllables/jamo and non-hanja symbols, the whole
// Thai block, the Latin/Greek/Cyrillic ranges the supported locales use, and a cross-script
// food-menu inventory. The build then subsets to those exact glyphs. A rarer glyph in an
// otherwise supported script can still render as tofu;
// that is the deliberate coverage/budget trade-off, and this module makes it testable rather than
// accidental.

import * as shared from "@eait/shared";
import {
  LANGS, catalogText, shareCardSupported, type Lang,
} from "@eait/shared";

/** Scripts nobody's product copy is drawn in, but anybody can type onto a card (calodex#1075). Each
 * pack is its whole block. */
export const TYPED_SCRIPT_BLOCKS = {
  emoji: [[0x203c, 0x2049], [0x20e3, 0x20e3], [0x2139, 0x2bff], [0x1f000, 0x1faff], [0xfe0f, 0xfe0f], [0xe0020, 0xe007f]],
  arabic: [[0x0600, 0x06ff], [0x0750, 0x077f], [0x08a0, 0x08ff], [0xfb50, 0xfdcf], [0xfdf0, 0xfdff], [0xfe70, 0xfeff]],
  devanagari: [[0x0900, 0x097f], [0xa8e0, 0xa8ff]],
  bengali: [[0x0980, 0x09ff]],
  gurmukhi: [[0x0a00, 0x0a7f]],
  gujarati: [[0x0a80, 0x0aff]],
  oriya: [[0x0b00, 0x0b7f]],
  tamil: [[0x0b80, 0x0bff]],
  telugu: [[0x0c00, 0x0c7f]],
  kannada: [[0x0c80, 0x0cff]],
  malayalam: [[0x0d00, 0x0d7f]],
} as const satisfies Record<string, readonly (readonly [number, number])[]>;
export type TypedScript = keyof typeof TYPED_SCRIPT_BLOCKS;

export type CardFontPack = "base" | "jp" | "sc" | "tc" | "kr" | "thai" | TypedScript;

const SCRIPT_LANGS: Partial<Record<CardFontPack, readonly Lang[]>> = {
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

// Food words and ingredients that are common on menus but often sit outside the legacy standards'
// first level. They are coverage inventory, not user-facing copy: the exact characters are what
// matters, and the regional packs keep only the ones their Noto face carries. Keeping this as one
// cross-script inventory also covers the hanzi a Korean or non-CJK user can meet in a dish name.
const CJK_MENU_WORDS = [
  // Japanese ingredients, fish and preparations, including the non-Jōyō kanji menus use heavily.
  "寿司", "刺身", "天婦羅", "親子丼", "牛丼", "鮭の塩焼き", "鰻重", "蕎麦", "餃子", "炒飯",
  "牡蠣フライ", "蒟蒻", "牛蒡", "檸檬", "筍", "鰤大根", "鱚天", "鰆", "饂飩", "鮟鱇鍋",
  "鰹", "鮪", "鮨", "鮫", "鯖", "鮒", "鮎", "鯉", "鯛", "鱈", "鱒", "鮑", "蛤", "蛸", "烏賊",
  "豚", "鶏", "茄", "葱", "蒜", "姜", "辣椒", "韭", "芹", "椎茸", "菠薐", "餅", "餡", "饅頭", "醤", "漬", "炙", "苺",
  // Simplified Chinese ingredients, dishes and cooking words.
  "粽子", "馄饨", "炒饭", "面条", "饺子", "包子", "牛肉", "鸡肉", "猪肉", "豆腐", "青菜", "鸡蛋", "火锅", "烤鸭", "蔬菜",
  "蓝莓", "枸杞", "藜麦", "炖牛肉", "涮羊肉", "焗饭", "鲫鱼", "糍粑", "肉夹馍", "螺蛳粉",
  "鲑鱼", "鳗鱼饭", "饸饹", "蚵仔煎", "藠头", "鲷", "鲭", "鲅", "鲟", "鱿", "鲈", "鳕", "蚝", "豉", "蘸", "焖", "煲",
  "麻婆豆腐", "青椒肉丝", "回锅肉", "小笼包", "点心", "饮茶",
  // Traditional Chinese ingredients, dishes and cooking words.
  "餛飩", "螃蟹", "滷肉飯", "鍋貼", "碗粿", "粄條", "藜麥", "藍莓", "枸杞", "燉牛肉",
  "涮羊肉", "焗飯", "鯽魚", "糍粑", "肉夾饃", "螺螄粉", "鮭魚", "鰻魚飯", "饸餎", "蚵仔煎", "藠頭",
  "鱈", "鯛", "鯖", "鮭", "鰻", "鱒", "魷", "蠔", "豉", "蘸", "燜", "煲", "麻婆豆腐", "青椒肉絲", "回鍋肉", "小籠包", "點心", "飲茶",
  // Han words a Korean ingredient or menu gloss commonly carries beside Hangul.
  "麻婆豆腐", "炒飯", "泡菜", "牛肉", "麵類", "餃子", "寿司",
] as const;
const CJK_MENU_TEXT = CJK_MENU_WORDS.join("");
// Korean's KS X 1001 syllables cover modern native text densely, but foreign dish names use a few
// syllables outside it. Keep the attested food-loan outliers rather than every possible syllable.
const KR_MENU_SYLLABLES = "똠";

const standardInputCoverage = (pack: CardFontPack): string => {
  if (pack === "jp") {
    // JIS X 0208 rows 1–15 are its standard symbols/scripts and rows 16–47 its level-1 kanji;
    // rows 48+ are level-2 kanji. Kana and punctuation are explicit Unicode blocks as well.
    const jisStandard = decodeByteGrid(
      "euc-jp",
      inclusive(1, 47).map((row) => row + 0xa0),
      LEGACY_GRID_CELLS,
    );
    return `${CJK_PUNCTUATION_AND_FULLWIDTH}${codepoints(0x3040, 0x30ff)}${jisStandard}${CJK_MENU_TEXT}`;
  }
  if (pack === "sc") {
    // GB2312 rows 1–15 are its standard symbols/scripts and rows 16–55 the frequency-ordered
    // level-1 hanzi (about 3.75k). Level-2 rows are rarer; the menu string adds food characters.
    const gbStandard = decodeByteGrid(
      "gb2312",
      inclusive(1, 55).map((row) => row + 0xa0),
      LEGACY_GRID_CELLS,
    );
    return `${CJK_PUNCTUATION_AND_FULLWIDTH}${gbStandard}${CJK_MENU_TEXT}`;
  }
  if (pack === "tc") {
    // Big5 A140–A3BF carries its standard symbols/scripts and A440–C67E its first level:
    // the traditional script's 5,401 common hanzi. Decode valid pairs and skip unassigned ones.
    const firstBytes = inclusive(0xa1, 0xc6);
    const pairs: string[] = [];
    const decoder = new TextDecoder("big5", { fatal: true });
    for (const first of firstBytes) for (const second of BIG5_TRAIL_BYTES) {
      if ((first << 8 | second) < 0xa140 || (first << 8 | second) > 0xc67e) continue;
      try { pairs.push(decoder.decode(new Uint8Array([first, second]))); } catch { /* unassigned */ }
    }
    return `${CJK_PUNCTUATION_AND_FULLWIDTH}${pairs.join("")}${CJK_MENU_TEXT}`;
  }
  if (pack === "kr") {
    // KS X 1001's double-byte grid carries the 2,350 common precomposed Hangul syllables,
    // compatibility jamo and the standard symbol rows alongside hanja. Korean input is syllabic
    // rather than hanja-first on the card, so keep everything non-han here; the shared food words
    // above cover the hanzi menu glosses without paying for the standard's whole hanja inventory.
    const decoded = decodeByteGrid("euc-kr", LEGACY_GRID_CELLS, LEGACY_GRID_CELLS);
    const nonHan = [...decoded].filter((ch) => {
      const cp = ch.codePointAt(0)!;
      return !(cp >= 0x4e00 && cp <= 0x9fff) && !(cp >= 0xf900 && cp <= 0xfaff);
    }).join("");
    return `${CJK_PUNCTUATION_AND_FULLWIDTH}${nonHan}${CJK_MENU_TEXT}${KR_MENU_SYLLABLES}`;
  }
  if (pack === "thai") return codepoints(0x0e00, 0x0e7f);
  if (pack !== "base") {
    // The joiners and the dotted circle are what shaping these scripts reaches for; the digits are
    // the base of a keycap emoji.
    return `${pack === "emoji" ? "#*0123456789" : ""}\u200c\u200d\u25cc${TYPED_SCRIPT_BLOCKS[pack].map(([start, end]) => codepoints(start, end)).join("")}`;
  }
  // Latin plate names are mostly Montserrat's, but the fallback scanner must not lose the edges
  // Montserrat does not draw: extended Latin and combining marks, Greek, Cyrillic, punctuation,
  // currency and letterlike symbols.
  return [
    [0x20, 0x02ff], [0x0300, 0x036f], [0x0370, 0x03ff], [0x0400, 0x052f],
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
  for (const lang of SCRIPT_LANGS[pack] ?? []) {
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
