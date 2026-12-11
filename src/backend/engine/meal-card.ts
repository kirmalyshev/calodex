// Creator 2/3 (ieat-app#3876): the share card rendered once, server-side, from the stored meal.
//
// The card is a food-led image, not a diary artifact: optional name, kcal, the counted plate,
// the three macros, the mark and the sharer's link. It NEVER carries verdicts, a health score or a goal — those describe the eater,
// and the eater's numbers are medical data. The renderer is one SVG template plus resvg; fonts are
// the repository's bundled Montserrat files, never fetched.

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MealCardRenderBusyError, renderMealCardOffThread } from "./meal-card-render.ts";
import { LANG_TAG, UNIT_KCAL,
  countText, fill, graphemes, kcalNumbers, mealCardCopyFor, mealCopyFor, mealNames, shareCardSupported, spellUnit, wholeNumbers,
  type Lang, type MealCardBasis, type MealCardFormat, type MealCardOptions, type MealRecord,
  mealPortionAmount, mealPortionCount, mealPortionFactor, mealPortionGrams, itemCardKcal,
} from "@eait/shared";
import type { EngineDeps } from "./deps.ts";
import { needsShaping, shapedLine } from "./meal-card-glyphs.ts";
import { referralView } from "./referral.ts";

export interface MealCardItemInput {
  name: string;
  grams: number;
  kcal?: number | undefined;
  /** Typed-meal grams are a storage unit, never a weighed portion, so they are not drawn. */
  typed?: boolean | undefined;
  /** A one-item meal's ingredient row repeats the hidden dish name unless this is set (#3989). */
  hideName?: boolean | undefined;
}

export interface MealCardInput {
  name: string;
  /** Whether the dish name is drawn. The share sheet default is false (#3989). */
  showName?: boolean | undefined;
  /** The viewfinder corners; drawn unless false (q168). */
  showFrame?: boolean | undefined;
  /** Every calorie figure, badge and ingredient rows; drawn unless false (q168). */
  showKcal?: boolean | undefined;
  /** A custom headline that replaces the dish name; already cleaned (q168). */
  text?: string | undefined;
  /** Counted plate rows, already localised. At most the first three render. */
  items?: readonly MealCardItemInput[] | undefined;
  kcal: number;
  protein_g: number;
  carbs_g: number;
  fat_g: number;
  lang: Lang;
  /** What the figures mean — the meal as logged until portions land with creator 3/3. */
  basis: string;
  link: string;
  photo?: { mime: string; bytes: Uint8Array } | undefined;
}
export interface MealCardImage {
  bytes: Uint8Array;
  mime: "image/png";
  width: 1080;
  height: 1920 | 1350;
}

const WIDTH = 1080;
const FONT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "shared", "assets", "fonts");
export const FONT_FILES = ["montserrat-400.ttf", "montserrat-500.ttf", "montserrat-600.ttf", "montserrat-700.ttf"]
  .map((f) => join(FONT_DIR, f));

/** A stored photo is user-controlled input. resvg decodes whatever dimensions its header claims, so
 * the dimensions are read before embedding: beyond either bound the card falls back to no-photo. */
export const CARD_PHOTO_MAX_EDGE = 4096;
export const CARD_PHOTO_MAX_PIXELS = 4032 * 4032;

interface RasterDimensions { width: number; height: number }

const pngDimensions = (bytes: Uint8Array): RasterDimensions | null => {
  if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
};

const jpegDimensions = (bytes: Uint8Array): RasterDimensions | null => {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) { at++; continue; }
    const marker = bytes[at + 1]!;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { at += 2; continue; }
    if (marker === 0xda) return null;
    const length = view.getUint16(at + 2);
    if (length < 2 || at + 2 + length > bytes.length) return null;
    // Start-of-frame frames, excluding the arithmetic/differential variants nobody's camera emits.
    if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
      return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
    }
    at += 2 + length;
  }
  return null;
};

const u24le = (bytes: Uint8Array, at: number): number => bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16);
const webpDimensions = (bytes: Uint8Array): RasterDimensions | null => {
  const ascii = (at: number, length: number) => String.fromCharCode(...bytes.slice(at, at + length));
  if (bytes.length < 30 || ascii(0, 4) !== "RIFF" || ascii(8, 4) !== "WEBP") return null;
  const chunk = ascii(12, 4);
  if (chunk === "VP8X") return { width: 1 + u24le(bytes, 24), height: 1 + u24le(bytes, 27) };
  if (chunk === "VP8 " && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff };
  }
  if (chunk === "VP8L" && bytes[20] === 0x2f) {
    const bits = bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  return null;
};

/** Width/height claimed by the raster header, without decoding one pixel. Null means unparseable. */
export const rasterDimensions = (mime: string, bytes: Uint8Array): RasterDimensions | null =>
  mime === "image/png" ? pngDimensions(bytes)
  : mime === "image/jpeg" ? jpegDimensions(bytes)
  : mime === "image/webp" ? webpDimensions(bytes)
  : null;

export const rasterWithinCardLimits = (mime: string, bytes: Uint8Array): boolean => {
  const dimensions = rasterDimensions(mime, bytes);
  return dimensions !== null
    && dimensions.width > 0 && dimensions.height > 0
    && dimensions.width <= CARD_PHOTO_MAX_EDGE && dimensions.height <= CARD_PHOTO_MAX_EDGE
    && dimensions.width * dimensions.height <= CARD_PHOTO_MAX_PIXELS;
};

/** Every string enters the SVG here, so this is where what XML cannot carry is dropped: one such
 * character in a dish name or a typed headline fails the whole render. */
const esc = (s: string): string => s
  .replaceAll(/[\x00-\x08\x0B\x0C\x0E-\x1F\uD800-\uDFFF\uFFFE\uFFFF]/gu, "")
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");

/** One line, bounded — SVG text does not wrap, and an unbounded dish name would cover the basis. */
const clipped = (s: string, max: number): string => {
  const chars = graphemes(s.trim().replaceAll(/\s+/g, " "));
  return chars.length <= max ? chars.join("") : `${chars.slice(0, Math.max(1, max - 1)).join("").trimEnd()}…`;
};


/** A conservative width estimate in px. resvg does text layout internally and exposes no metrics;
 * this is only for shrinking copy before it would cross the card's right edge. */
const estimatedWidth = (s: string, fontSize: number): number => {
  let units = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    units += cp >= 0x2e80 ? 1
      : cp >= 0x0300 && cp <= 0x036f ? 0.12
      : /[0-9]/.test(ch) ? 0.62
      : ch === " " ? 0.32
      : /[.,·:;'"’`]/.test(ch) ? 0.3
      : /[A-ZÄÖÜΑ-ΩА-Я]/.test(ch) ? 0.68
      : 0.56;
  }
  return units * fontSize;
};

const splitUnbroken = (word: string, fontSize: number, maxWidth: number): string[] => {
  if (estimatedWidth(word, fontSize) <= maxWidth) return [word];
  const out: string[] = [];
  let line = "";
  for (const ch of graphemes(word)) {
    if (line && estimatedWidth(`${line}${ch}`, fontSize) > maxWidth) {
      out.push(line);
      line = ch;
    } else {
      line += ch;
    }
  }
  if (line) out.push(line);
  return out;
};

const wrapLines = (s: string, fontSize: number, maxWidth: number, maxLines: number): string[] => {
  const words = s.trim().replaceAll(/\s+/g, " ").split(" ").filter(Boolean)
    .flatMap((word) => splitUnbroken(word, fontSize, maxWidth));
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (estimatedWidth(next, fontSize) <= maxWidth || !line) line = next;
    else {
      lines.push(line);
      line = word;
      if (lines.length === maxLines) break;
    }
  }
  if (lines.length < maxLines && line) lines.push(line);
  const used = lines.join(" ").replaceAll(" …", "").length;
  if (used < s.trim().length && lines.length > 0) {
    lines[lines.length - 1] = clipped(lines[lines.length - 1]!, Math.max(8, lines[lines.length - 1]!.length + 1));
    if (!lines[lines.length - 1]!.endsWith("…")) lines[lines.length - 1] = `${lines[lines.length - 1]}…`;
  }
  return lines.slice(0, maxLines);
};


const clippedWidth = (s: string, maxWidth: number, fontSize: number): string => {
  const chars = graphemes(s.trim().replaceAll(/\s+/g, " "));
  if (estimatedWidth(chars.join(""), fontSize) <= maxWidth) return chars.join("");
  let out = "";
  for (const ch of chars) {
    if (estimatedWidth(`${out}${ch}…`, fontSize) > maxWidth) break;
    out += ch;
  }
  return `${out.trimEnd()}…`;
};

const pill = (cx: number, cy: number, value: string, unit: string, label: string, maxX: number): string => {
  const prefix = `${value} ${unit} `;
  const full = `${prefix}${label}`;
  const maxWidth = maxX - 64;
  let fontSize = 44;
  const widthFor = (text: string, size: number): number => Math.ceil(estimatedWidth(text, size) + size * 2);
  while (fontSize > 28 && widthFor(full, fontSize) > maxWidth) fontSize -= 2;
  const labelWidth = Math.max(24, maxWidth - fontSize * 2 - estimatedWidth(prefix, fontSize));
  const shownLabel = clippedWidth(label, labelWidth, fontSize);
  const w = Math.min(maxWidth, widthFor(`${prefix}${shownLabel}`, fontSize));
  const h = 86;
  const x = Math.min(Math.max(cx - w / 2, 64), maxX - w);
  const y = cy - h / 2;
  const textX = x + w / 2;
  return `<g>
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="43" fill="rgba(255,255,255,.96)" stroke="#1b7a45" stroke-width="6"/>
    <text x="${textX}" y="${cy + 16}" text-anchor="middle" font-size="${fontSize}" font-weight="700" fill="#1b7a45" letter-spacing="1"><tspan font-weight="800" fill="#173f2b">${esc(value)} ${esc(unit)}</tspan> ${esc(shownLabel)}</text>
  </g>`;
};

const ingredientNameLines = (item: MealCardItemInput): string[] => item.hideName === true ? [] : wrapLines(item.name, 34, 334, 2);
const ingredientCardHeight = (item: MealCardItemInput): number => item.hideName === true ? 76 : 112 + (ingredientNameLines(item).length - 1) * 38;

const ingredientCard = (x: number, y: number, item: MealCardItemInput, lang: Lang, showKcal: boolean): string => {
  const names = ingredientNameLines(item);
  const grams = item.typed === true ? undefined : `${wholeNumbers(lang)(item.grams)}${spellUnit(lang, "g")}`;
  const kcal = !showKcal || item.kcal === undefined ? undefined : `${wholeNumbers(lang)(item.kcal)}${UNIT_KCAL[lang]}`;
  const line = kcal !== undefined && grams !== undefined ? `${kcal} · ${grams}` : kcal ?? grams ?? "";
  const fitted = clippedWidth(line, 334, 26);
  const height = ingredientCardHeight(item);
  const nameText = names.map((name, i) =>
    needsShaping(name)
      ? shapedLine(name, FONT_FILES[3]!, lang, 28, 48 + i * 38, 34, 334, "#173f2b")
      : `<text x="28" y="${48 + i * 38}" font-size="34" font-weight="700" fill="#173f2b">${esc(name)}</text>`
  ).join("\n    ");
  return `<g transform="translate(${x} ${y})">
    <rect width="390" height="${height}" rx="24" fill="#FFFFFF"/>
    ${nameText}
    <text x="28" y="${item.hideName === true ? 49 : 86 + (names.length - 1) * 38}" font-size="26" font-weight="600" fill="#55605a">${esc(fitted)}</text>
  </g>`;
};

const brackets = (x: number, y: number, w: number, h: number): string => {
  const l = 96;
  return `<path d="M${x} ${y + l}V${y}H${x + l} M${x + w - l} ${y}H${x + w}V${y + l} M${x + w} ${y + h - l}V${y + h}H${x + w - l} M${x + l} ${y + h}H${x}V${y + h - l}" fill="none" stroke="#FFFFFF" stroke-width="12" stroke-linecap="round" stroke-linejoin="round" opacity=".95"/>`;
};

/**
 * The render specification, exported because the no-verdict rule is testable here exactly: if a
 * string is absent from this document it cannot appear in the raster. v2 (#3989) is one food-led
 * image in the App Store frames' merged 01+02 language: original photo full-bleed, viewfinder
 * corners, the white kcal badge, macro callouts on the food, and counted ingredient cards. The
 * dish name is an opt-in overlay, clamped to two lines.
 */
export function mealCardSvg(input: MealCardInput, format: MealCardFormat): string {
  const story = format === "story";
  const height = story ? 1920 : 1350;
  const mc = mealCopyFor(input.lang);
  const whole = wholeNumbers(input.lang);
  const kcal = kcalNumbers(input.lang);
  const showName = input.showName === true;
  const name = (input.name || "—").trim().replaceAll(/\s+/g, " ");
  const basis = clipped(input.basis, 42);
  const link = clipped(input.link.replace(/^https?:\/\//, ""), 42);
  const kcalText = kcal(input.kcal);
  const head = input.text ? input.text : showName ? name : "";
  const headlineSize = head.length <= 30 ? 96 : head.length <= 48 ? 72 : 56;
  const lines = head ? wrapLines(head, headlineSize, WIDTH - 128, 2) : [];
  const lineHeight = Math.round(headlineSize * 1.02);
  const titleTop = 158;
  const titleBottom = lines.length ? titleTop + lines.length * lineHeight : 122;
  const kcalY = head
    ? titleBottom + (story ? 146 : 36)
    : story ? 380 : 300;
  const kcalWidth = Math.max(330, Math.ceil(estimatedWidth(kcalText, 112) + 250));
  const sameText = (a: string, b: string): boolean => a.trim().replaceAll(/\s+/g, " ").toLocaleLowerCase(LANG_TAG[input.lang]) === b.trim().replaceAll(/\s+/g, " ").toLocaleLowerCase(LANG_TAG[input.lang]);
  const items = (input.items ?? []).filter((item) => item.kcal !== undefined).slice(0, 3)
    .map((item) => !showName && (input.items ?? []).length === 1 && sameText(item.name, name) ? { ...item, hideName: true } : item)
    .filter((item) => !(input.showKcal === false && item.hideName === true && item.typed === true));
  const itemX = 620;
  const itemY = story ? 810 : 560;
  const pillMaxX = items.length ? itemX - 20 : WIDTH - 64;
  const upper = (value: string) => value.toLocaleUpperCase(LANG_TAG[input.lang]);
  const gramUnit = upper(spellUnit(input.lang, "g"));
  const macroPos = story ? [[26, 48], [31, 65], [59, 82]] : [[25, 52], [30, 70], [59, 82]];
  const raster = input.photo
    && (input.photo.mime === "image/jpeg" || input.photo.mime === "image/png")
    && rasterWithinCardLimits(input.photo.mime, input.photo.bytes)
    ? input.photo : undefined;
  const photo = raster
    ? `<image href="data:${raster.mime};base64,${Buffer.from(raster.bytes).toString("base64")}" x="0" y="0" width="${WIDTH}" height="${height}" preserveAspectRatio="xMidYMid slice"/>`
    : `<rect width="${WIDTH}" height="${height}" fill="#5f665e"/>`;
  const title = lines.map((line, i) =>
    needsShaping(line)
      ? shapedLine(line, FONT_FILES[3]!, input.lang, 64, titleTop + lineHeight * (i + 1) - 18, headlineSize, WIDTH - 128, "#FFFFFF")
      : `<text x="64" y="${titleTop + lineHeight * (i + 1) - 18}" font-size="${headlineSize}" font-weight="800" letter-spacing="-3" fill="#FFFFFF">${esc(line)}</text>`
  ).join("\n    ");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}">
  <defs><linearGradient id="shade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#32281e" stop-opacity=".72"/><stop offset=".18" stop-color="#32281e" stop-opacity=".34"/><stop offset=".36" stop-color="#32281e" stop-opacity="0"/><stop offset=".68" stop-color="#0a0e0b" stop-opacity="0"/><stop offset="1" stop-color="#0a0e0b" stop-opacity=".58"/></linearGradient></defs>
  ${photo}
  <rect width="${WIDTH}" height="${height}" fill="url(#shade)"/>
  <g font-family="Montserrat">
    <g transform="translate(64 54)"><svg width="68" height="68" viewBox="0 0 1024 1024"><rect width="1024" height="1024" rx="224" fill="#16A06A"/><g transform="matrix(1.4 0 0 1.4 -241.2 -196.4)"><circle cx="410" cy="506" r="92" fill="#A8E6C8"/><circle cx="614" cy="500" r="96" fill="#D9483F"/><circle cx="512" cy="456" r="104" fill="#D48A1C"/><path d="M292 536H732A220 204 0 0 1 292 536Z" fill="#FFFFFF"/><rect x="432" y="728" width="160" height="34" rx="17" fill="#FFFFFF"/><path d="M560 420L740 262M600 438L772 300" stroke="#16A06A" stroke-width="50" stroke-linecap="round"/><path d="M560 420L740 262M600 438L772 300" stroke="#FFFFFF" stroke-width="22" stroke-linecap="round"/></g></svg><text x="86" y="48" font-size="48" font-weight="800" letter-spacing="-1" fill="#FFFFFF">Calodex</text></g>
    ${title}
    ${input.showKcal === false ? "" : `<g transform="translate(110 ${kcalY})"><rect width="${kcalWidth}" height="138" rx="69" fill="rgba(255,255,255,.97)"/><g transform="translate(30 36) scale(.66)"><path d="M50 24c4 12-4 18-9 24-4 5-7 10-7 17a16 16 0 0 0 32 0c0-7-3-12-7-16 1 6-2 9-6 9 0-12 4-24-3-34z" fill="none" stroke="#173f2b" stroke-width="6" stroke-linejoin="round"/></g><text x="102" y="96" font-size="112" font-weight="800" letter-spacing="-5" fill="#173f2b">${esc(kcalText)}</text><text x="${kcalWidth - 44}" y="92" text-anchor="end" font-size="44" font-weight="700" fill="#55605a">${esc(UNIT_KCAL[input.lang])}</text></g>`}
    ${(() => {
      let y = itemY;
      return items.map((item) => {
        const card = ingredientCard(itemX, y, item, input.lang, input.showKcal !== false);
        y += ingredientCardHeight(item) + 22;
        return card;
      }).join("\n    ");
    })()}
    ${pill(WIDTH * macroPos[0]![0]! / 100, height * macroPos[0]![1]! / 100, whole(input.protein_g), gramUnit, upper(mc.macroProtein), pillMaxX)}
    ${pill(WIDTH * macroPos[1]![0]! / 100, height * macroPos[1]![1]! / 100, whole(input.carbs_g), gramUnit, upper(mc.macroCarbs), pillMaxX)}
    ${pill(WIDTH * macroPos[2]![0]! / 100, height * macroPos[2]![1]! / 100, whole(input.fat_g), gramUnit, upper(mc.macroFat), pillMaxX)}
    ${input.showFrame === false ? "" : brackets(110, story ? 460 : 350, 860, story ? 1120 : 830)}
    <text x="64" y="${height - 52}" font-size="28" font-weight="600" fill="rgba(255,255,255,.92)">${esc(basis)}</text>
    <text x="1016" y="${height - 52}" text-anchor="end" font-size="28" font-weight="600" fill="rgba(255,255,255,.92)">${esc(link)}</text>
  </g>
</svg>`;
}

/**
 * Rasterise at exactly the route's dimensions. No system font is required: Montserrat is bundled,
 * and the Noto subsets the card's exact text needs (CJK, Thai, Greek edge) ride as plain TTF paths
 * generated at build time — resvg falls back to them per glyph, and its musl build reads
 * only plain font files. The worker scans the SVG itself, so any glyph in the copy or the dish
 * name is covered; markup characters are all Latin.
 */
export function renderMealCardPng(
  input: MealCardInput, format: MealCardFormat, extraFonts?: string[],
  limits = { timeoutMs: 10_000, queueMax: 8 },
): Promise<Uint8Array> {
  return renderMealCardOffThread(input, format, extraFonts, limits);
}

/**
 * The caller's own meal as a card, or null when the id is not theirs. Scoping is the store's —
 * `id = ? AND user_id = ?` — and the photo read is scoped the same way.
 */
export async function mealCard(
  deps: EngineDeps, userId: string, mealId: string, format: MealCardFormat,
  basis: MealCardBasis = "portion", showName = false, opts: MealCardOptions = {},
): Promise<MealCardImage | { kind: "card-language-unsupported" | "card-render-busy" | "bad-basis" } | null> {
  const meal: MealRecord | null = await deps.store.getMeal(userId, mealId);
  if (!meal) return null;
  const profile = await deps.store.getProfile(userId);
  const lang = profile?.lang ?? "en";
  // The Indic and Arabic locales share as text (#3884): their card copy has not been laid out.
  // Judge that before the referral and photo reads: an unsupported language needs neither.
  if (!shareCardSupported(lang)) return { kind: "card-language-unsupported" };
  if (basis === "per100g" && mealPortionGrams(meal) === null) return { kind: "bad-basis" };
  const [referral, photo] = await Promise.all([
    referralView(deps, userId),
    (meal.photos ?? 0) > 0 ? deps.store.getPhoto(userId, mealId, 0) : Promise.resolve(null),
  ]);
  const mc = mealCopyFor(lang);
  const count = mealPortionCount(meal);
  const countString = countText(lang)(mc.portionsCount, count);
  const basisText = count <= 1 ? mealCardCopyFor(lang).basisMeal
    : basis === "whole" ? fill(mc.portionsBasisWhole, { count: countString })
    : basis === "per100g" ? mc.portionsBasisPer100
    : fill(mc.portionsBasisOne, { n: wholeNumbers(lang)(count) });
  const factor = mealPortionFactor(meal, basis);
  let bytes: Uint8Array;
  try {
    bytes = await renderMealCardPng({
    name: mealNames(meal.items) || meal.items.map((i) => i.name).join(", ") || "—",
    showName,
    ...(opts.frame === false ? { showFrame: false } : {}),
    ...(opts.kcal === false ? { showKcal: false } : {}),
    ...(opts.text ? { text: opts.text } : {}),
    items: meal.items.map((item) => {
      const itemKcal = itemCardKcal(item);
      return {
        name: item.name,
        grams: item.grams * factor,
        ...(itemKcal !== undefined ? { kcal: itemKcal * factor } : {}),
        ...(item.typed === true ? { typed: true } : {}),
      };
    }),
    kcal: mealPortionAmount(meal, meal.kcal, basis),
    protein_g: mealPortionAmount(meal, meal.protein_g, basis),
    carbs_g: mealPortionAmount(meal, meal.carbs_g, basis),
    fat_g: mealPortionAmount(meal, meal.fat_g, basis),
    lang,
    basis: basisText,
    link: referral.link,
    ...(photo ? { photo: { mime: photo.mime, bytes: photo.bytes } } : {}),
    }, format, undefined, { timeoutMs: deps.config.mealCardRenderTimeoutMs, queueMax: deps.config.mealCardRenderQueueMax });
  } catch (error) {
    if (error instanceof MealCardRenderBusyError) return { kind: "card-render-busy" };
    throw error;
  }
  return { bytes, mime: "image/png", width: WIDTH, height: format === "story" ? 1920 : 1350 };
}
