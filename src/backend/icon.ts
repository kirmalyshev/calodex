// The mark a browser's tab bar and a phone's Add to Home Screen draw (calodex#1255). Served
// anonymously — the request carries no session — and generated from the SAME `brandSvg("eait")`
// the page heads interpolate, so redrawing the mark redraws the icon and no second file can
// drift from it.
//
// resvg is the share card's rasterizer (`engine/meal-card-worker.ts`); here it runs once, lazily,
// on the first ask — the mark has no text and no user input, so no font table and no worker.
// The ICO is a six-byte header, a sixteen-byte directory entry, and a PNG inside: legal since
// Vista, and what every browser that asks for the file by that name reads.
import { deflateSync } from "node:zlib";
import { brandSvg } from "@eait/shared/ui/icons";

const MARK = brandSvg("eait");

// The mark's rounded rect leaves its corners transparent, and iOS paints transparent corners
// BLACK. The touch icon is composited over the drawing's own top stop and encoded RGB — opaque
// and full-bleed, exactly like calodex.app's own file. The svg and the ico keep the round corners.
const TOUCH_GROUND = "rgb(42, 133, 82)"; // #2A8552, the first stop of eait-a1-bg

const pngs = new Map<string, Promise<Uint8Array>>();
function cached(key: string, draw: () => Promise<Uint8Array>): Promise<Uint8Array> {
  let p = pngs.get(key);
  if (!p) { p = draw(); pngs.set(key, p); }
  return p;
}

async function resvgMark(size: number, background?: string) {
  const { Resvg } = await import("@resvg/resvg-js");
  return new Resvg(MARK, {
    fitTo: { mode: "width", value: size },
    ...(background === undefined ? {} : { background }),
  }).render();
}

// A minimal PNG encoder, the same shape as the repo's scripts/png.ts — zlib stream (node:zlib,
// not Bun.deflateSync, which emits RAW deflate and no Adler-32), filter 0 rows, one IDAT.
function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, Bun.hash.crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function encodeRgbPng(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width); v.setUint32(4, height);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit, truecolour — no alpha anywhere
  const raw = new Uint8Array((width * 3 + 1) * height); // one filter byte per row
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = (y * width + x) * 4, d = y * (width * 3 + 1) + 1 + x * 3;
      raw[d] = rgba[s]!; raw[d + 1] = rgba[s + 1]!; raw[d + 2] = rgba[s + 2]!;
    }
  }
  const sig = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  return Uint8Array.from([
    ...sig, ...pngChunk("IHDR", ihdr), ...pngChunk("IDAT", deflateSync(raw)), ...pngChunk("IEND", new Uint8Array(0)),
  ]);
}

function touchPng(): Promise<Uint8Array> {
  return cached("touch", async () => {
    const rendered = await resvgMark(180, TOUCH_GROUND);
    return encodeRgbPng(rendered.width, rendered.height, rendered.pixels);
  });
}

async function markIco(): Promise<Uint8Array> {
  const SIZE = 64;
  const png = new Uint8Array((await resvgMark(SIZE)).asPng());
  const out = new Uint8Array(22 + png.length);
  const view = new DataView(out.buffer);
  view.setUint16(2, 1, true);            // 1 = icon
  view.setUint16(4, 1, true);            // one image in the file
  out[6] = SIZE; out[7] = SIZE;          // width, height — a byte each, 0 would mean 256
  view.setUint16(10, 1, true);           // colour planes
  view.setUint16(12, 32, true);          // resvg's PNG is RGBA
  view.setUint32(14, png.length, true);
  view.setUint32(18, 22, true);
  out.set(png, 22);
  return out;
}

/** The bytes and content-type for one of the three icon paths, or null when the path is not one. */
export async function iconAsset(pathname: string): Promise<{ body: string | Uint8Array; mime: string } | null> {
  switch (pathname) {
    case "/icon.svg": return { body: MARK, mime: "image/svg+xml; charset=utf-8" };
    case "/apple-touch-icon.png": return { body: await touchPng(), mime: "image/png" };
    case "/favicon.ico": return { body: await cached("ico", markIco), mime: "image/x-icon" };
    default: return null;
  }
}
