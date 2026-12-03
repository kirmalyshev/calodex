// Worker half of the share-card renderer (#3876). SVG assembly, fallback-font resolution and
// resvg's rasterisation are synchronous CPU work; here they run off the API event loop. The parent
// owns only the meal data and receives PNG bytes back.

import { Resvg } from "@resvg/resvg-js";
import { decode as decodeWebp } from "@jsquash/webp";
import { encode as encodeJpeg } from "@jsquash/jpeg";
import type { MealCardFormat } from "@eait/shared";
import { FONT_FILES, mealCardSvg, rasterWithinCardLimits, type MealCardInput } from "./meal-card.ts";
import { fallbackFontFiles } from "./meal-card-fonts.ts";

export interface MealCardWorkerRequest {
  id: number;
  input: MealCardInput;
  format: MealCardFormat;
  extraFonts?: string[];
}

export type MealCardWorkerResponse =
  | { id: number; png: Uint8Array }
  | { id: number; error: string };

declare var self: Worker;

const arrayBufferOf = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

const webpAsJpeg = async (photo: { mime: string; bytes: Uint8Array }): Promise<{ mime: string; bytes: Uint8Array } | undefined> => {
  if (!rasterWithinCardLimits(photo.mime, photo.bytes)) return undefined;
  try {
    const decoded = await decodeWebp(arrayBufferOf(photo.bytes));
    const jpeg = await encodeJpeg(decoded, { quality: 92 });
    return { mime: "image/jpeg", bytes: new Uint8Array(jpeg) };
  } catch {
    return undefined;
  }
};

const photoForResvg = async (photo: MealCardInput["photo"]): Promise<MealCardInput["photo"]> => {
  if (!photo) return undefined;
  if (photo.mime !== "image/webp") return photo;
  return webpAsJpeg(photo);
};

const answer = (message: MealCardWorkerResponse, transfer?: ArrayBuffer[]): void => {
  (postMessage as unknown as (message: MealCardWorkerResponse, transfer?: ArrayBuffer[]) => void)(message, transfer);
};

self.onmessage = async (event: MessageEvent) => {
  const { id, input, format, extraFonts } = event.data as MealCardWorkerRequest;
  try {
    const photo = await photoForResvg(input.photo);
    const svg = mealCardSvg(photo ? { ...input, photo } : { ...input, photo: undefined }, format);
    // Scan the TEXT, never the raster: the embedded photo is millions of base64 characters and the
    // subset matcher walks every one of them synchronously. Embedded data URLs carry no renderable text.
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
    const png = new Uint8Array(rendered.asPng());
    answer({ id, png }, [png.buffer]);
  } catch (error) {
    answer({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
