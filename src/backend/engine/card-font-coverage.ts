// The share-card font coverage corpus (#1024).
//
// The renderer must cover two kinds of text: copy the product itself writes, and meal names the
// user writes. The first is knowable exactly: every localized table and Lingui catalog in shared.
// The second is unbounded, so the build keeps EVERY glyph in each Fontsource unicode-range chunk
// the corpus touches rather than subsetting to single characters. That keeps the chunks' wider
// script coverage — neighbouring kanji, Hangul syllables and Thai marks — inside the 8 MB budget.
// A name outside those chunks remains the accepted unsupported-script edge named by
// `shareCardSupported`; this module is what keeps that edge deliberate and tested rather than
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
 * copy and therefore not a `Localized` table: it exists only so a unicode-range chunk carrying
 * ordinary meal vocabulary survives subsetting. Keeping the whole chunk then covers neighbouring
 * ingredients and dish names without pretending a finite list can enumerate user input.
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
  // Only presence matters, so dedupe before every unicode-range chunk asks whether it intersects.
  return [...new Set(chunks.join(""))].join("");
};
