// Creator 2/3 (ieat-app#3876): the share card rendered once, server-side, from the stored meal.
//
// The card is a dish sheet, not a diary artifact: name, kcal, the three macros, the mark and the
// sharer's link. It NEVER carries verdicts, a health score or a goal — those describe the eater,
// and the eater's numbers are medical data. The renderer is one SVG template plus resvg; fonts are
// the repository's bundled Montserrat files, never fetched.

import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import { UNIT_KCAL,
  kcalNumbers, light, macro, mealCardCopyFor, mealCopyFor, mealNames, shareCardSupported, spellUnit, wholeNumbers,
  type Lang, type MealCardFormat, type MealRecord,
} from "@eait/shared";
import type { EngineDeps } from "./deps.ts";
import { referralView } from "./referral.ts";
import { fallbackFontFiles } from "./meal-card-fonts.ts";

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
const FONT_DIR = join(import.meta.dir, "..", "..", "shared", "assets", "fonts");
export const FONT_FILES = ["montserrat-400.ttf", "montserrat-500.ttf", "montserrat-600.ttf", "montserrat-700.ttf"]
  .map((f) => join(FONT_DIR, f));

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
  const raster = input.photo && (input.photo.mime === "image/jpeg" || input.photo.mime === "image/png") ? input.photo : undefined;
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
 * decoded from the bundled woff2 — resvg falls back to them per glyph, and its musl build reads
 * only plain font files. The fallback scan runs over the SVG itself, so any glyph in the copy or
 * the dish name is covered; markup characters are all Latin.
 */
export async function renderMealCardPng(input: MealCardInput, format: MealCardFormat, extraFonts?: string[]): Promise<Uint8Array> {
  const svg = mealCardSvg(input, format);
  // Scan the TEXT, never the raster: the embedded photo is millions of base64 characters and the
  // subset matcher walks every one of them synchronously — a CJK share of a photo meal blocked the
  // event loop for over a minute. Embedded data URLs carry no renderable text.
  const scan = svg.replace(/href="data:[^"]*"/g, 'href=""');
  const fontFiles = extraFonts ?? [...FONT_FILES, ...(await fallbackFontFiles(scan, input.lang))];
  const rendered = new Resvg(svg, {
    fitTo: { mode: "original" },
    font: {
      loadSystemFonts: false,
      fontFiles,
      defaultFontFamily: "Montserrat",
      defaultFontSize: 44,
    },
    imageRendering: 0,
    textRendering: 1,
    logLevel: "off",
  }).render();
  return new Uint8Array(rendered.asPng());
}

/**
 * The caller's own meal as a card, or null when the id is not theirs. Scoping is the store's —
 * `id = ? AND user_id = ?` — and the photo read is scoped the same way.
 */
export async function mealCard(
  deps: EngineDeps, userId: string, mealId: string, format: MealCardFormat,
): Promise<MealCardImage | { kind: "card-language-unsupported" } | null> {
  const meal: MealRecord | null = await deps.store.getMeal(userId, mealId);
  if (!meal) return null;
  const [profile, referral, photo] = await Promise.all([
    deps.store.getProfile(userId),
    referralView(deps, userId),
    (meal.photos ?? 0) > 0 ? deps.store.getPhoto(userId, mealId, 0) : Promise.resolve(null),
  ]);
  const lang = profile?.lang ?? "en";
  // The renderer shapes no complex script; the Indic locales and Arabic share as text (#3884).
  if (!shareCardSupported(lang)) return { kind: "card-language-unsupported" };
  const bytes = await renderMealCardPng({
    name: mealNames(meal.items) || meal.items.map((i) => i.name).join(", ") || "—",
    kcal: meal.kcal,
    protein_g: meal.protein_g,
    carbs_g: meal.carbs_g,
    fat_g: meal.fat_g,
    lang,
    basis: mealCardCopyFor(lang).basisMeal,
    link: referral.link,
    ...(photo ? { photo: { mime: photo.mime, bytes: photo.bytes } } : {}),
  }, format);
  return { bytes, mime: "image/png", width: WIDTH, height: format === "story" ? 1920 : 1350 };
}
