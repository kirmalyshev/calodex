// Creator 2/3 (ieat-app#3876): the share card rendered once, server-side, from the stored meal.
//
// The card is a dish sheet, not a diary artifact: name, kcal, the three macros, the mark and the
// sharer's link. It NEVER carries verdicts, a health score or a goal — those describe the eater,
// and the eater's numbers are medical data. The renderer is one SVG template plus resvg; fonts are
// the repository's bundled Montserrat files, never fetched.

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { MealCardRenderBusyError, renderMealCardOffThread } from "./meal-card-render.ts";
import { UNIT_KCAL,
  countText, fill, kcalNumbers, light, macro, mealCardCopyFor, mealCopyFor, mealNames, shareCardSupported, spellUnit, wholeNumbers,
  type Lang, type MealCardBasis, type MealCardFormat, type MealRecord,
} from "@eait/shared";
import { mealPortionAmount, mealPortionCount, mealPortionGrams } from "../../shared/meal-portions.ts";
import type { EngineDeps } from "./deps.ts";
import { referralView } from "./referral.ts";

export interface MealCardInput {
  name: string;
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
export const CARD_PHOTO_MAX_PIXELS = 16_000_000;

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

const rasterWithinCardLimits = (mime: string, bytes: Uint8Array): boolean => {
  const dimensions = rasterDimensions(mime, bytes);
  return dimensions !== null
    && dimensions.width > 0 && dimensions.height > 0
    && dimensions.width <= CARD_PHOTO_MAX_EDGE && dimensions.height <= CARD_PHOTO_MAX_EDGE
    && dimensions.width * dimensions.height <= CARD_PHOTO_MAX_PIXELS;
};

const esc = (s: string): string => s
  .replaceAll("&", "&amp;")
  .replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;")
  .replaceAll("'", "&#39;");

/** One line, bounded — SVG text does not wrap, and an unbounded dish name would cover the basis. */
const clipped = (s: string, max: number): string => {
  const chars = [...s.trim().replaceAll(/\s+/g, " ")];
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

const tile = (x: number, y: number, value: string, label: string, tone: { ink: string; tint: string }): string => `
  <g transform="translate(${x} ${y})">
    <rect width="296" height="224" rx="48" fill="${tone.tint}"/>
    <text x="40" y="118" font-size="88" font-weight="700" fill="${tone.ink}">${esc(value)}</text>
    <text x="40" y="174" font-size="48" fill="${light.muted}">${esc(label)}</text>
  </g>`;

/**
 * The render specification, exported because the no-verdict rule is testable here exactly: if a
 * string is absent from this document it cannot appear in the raster. Values are the board's phone
 * card scaled ×4 from its 270 px reference width (creator.rs), with the photo crop owned by SVG.
 */
export function mealCardSvg(input: MealCardInput, format: MealCardFormat): string {
  const story = format === "story";
  const height = story ? 1920 : 1350;
  const photoH = Math.round(height * (story ? 0.56 : 0.46));
  const mc = mealCopyFor(input.lang);
  const whole = wholeNumbers(input.lang);
  const kcal = kcalNumbers(input.lang);
  const g = spellUnit(input.lang, "g");
  const tones = macro.light;
  const name = clipped(input.name || "—", 34);
  const basis = clipped(input.basis, 42);
  const link = clipped(input.link.replace(/^https?:\/\//, ""), 42);
  const kcalText = kcal(input.kcal);
  const basisText = `${UNIT_KCAL[input.lang]} · ${basis}`;
  // The board puts the basis on the kcal baseline. English fits at the board's 44 px; longer
  // translations step down rather than running past the right margin, with a floor so the line
  // stays legible. The estimate is conservative — digits and wide scripts count wide.
  const kcalWidth = estimatedWidth(kcalText, 176);
  const basisAvailable = WIDTH - 128 - kcalWidth - 24;
  const basisFull = estimatedWidth(basisText, 44);
  const basisSize = basisFull <= basisAvailable ? 44 : Math.max(30, Math.floor(44 * basisAvailable / basisFull));
  const nameSize = estimatedWidth(name, 60) <= WIDTH - 128 ? 60 : Math.max(42, Math.floor(60 * (WIDTH - 128) / estimatedWidth(name, 60)));
  // resvg rasterises JPEG and PNG; WebP is accepted by the upload route but unsupported here,
  // and embedding it produces a silent blank rather than an error. The board's no-photo panel is
  // the honest fallback until the renderer can decode it.
  const raster = input.photo
    && (input.photo.mime === "image/jpeg" || input.photo.mime === "image/png")
    && rasterWithinCardLimits(input.photo.mime, input.photo.bytes)
    ? input.photo : undefined;
  const photo = raster
    ? `<image href="data:${raster.mime};base64,${Buffer.from(raster.bytes).toString("base64")}" x="0" y="0" width="${WIDTH}" height="${photoH}" preserveAspectRatio="xMidYMid slice"/>`
    : `<rect width="${WIDTH}" height="${photoH}" fill="${light.accentTint}"/>`;
  const contentY = photoH + 64;
  const footerY = height - 64;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}">
  <rect width="${WIDTH}" height="${height}" fill="${light.surface}"/>
  ${photo}
  <g font-family="Montserrat" fill="${light.ink}">
    <text x="64" y="${contentY + 52}" font-size="${nameSize}" font-weight="600">${esc(name)}</text>
    <text x="64" y="${contentY + 208}" font-size="176" font-weight="700" letter-spacing="-3">${esc(kcalText)}<tspan dx="24" font-size="${basisSize}" font-weight="400" letter-spacing="0" fill="${light.muted}">${esc(UNIT_KCAL[input.lang])} · ${esc(basis)}</tspan></text>
    ${tile(64, contentY + 288, `${whole(input.protein_g)} ${g}`, mc.macroProtein, tones.protein)}
    ${tile(392, contentY + 288, `${whole(input.carbs_g)} ${g}`, mc.macroCarbs, tones.carbs)}
    ${tile(720, contentY + 288, `${whole(input.fat_g)} ${g}`, mc.macroFat, tones.fat)}
    <text x="64" y="${footerY}" font-size="44" font-weight="700" fill="${light.accent}" letter-spacing="1">calodex</text>
    <text x="1016" y="${footerY}" font-size="44" fill="${light.muted}" text-anchor="end">${esc(link)}</text>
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
  basis: MealCardBasis = "portion",
): Promise<MealCardImage | { kind: "card-language-unsupported" | "card-render-busy" | "bad-basis" } | null> {
  const meal: MealRecord | null = await deps.store.getMeal(userId, mealId);
  if (!meal) return null;
  const profile = await deps.store.getProfile(userId);
  const lang = profile?.lang ?? "en";
  // The renderer shapes no complex script; the Indic locales and Arabic share as text (#3884).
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
  let bytes: Uint8Array;
  try {
    bytes = await renderMealCardPng({
    name: mealNames(meal.items) || meal.items.map((i) => i.name).join(", ") || "—",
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
