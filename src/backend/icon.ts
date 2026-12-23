// The mark a browser's tab bar and a phone's Add to Home Screen draw (calodex#1255). Served
// anonymously — the request carries no session — and generated from the SAME `brandSvg("eait")`
// the page heads interpolate, so redrawing the mark redraws the icon and no second file can
// drift from it.
//
// resvg is the share card's rasterizer (`engine/meal-card-worker.ts`); here it runs once, lazily,
// on the first ask — the mark has no text and no user input, so no font table and no worker.
// The ICO is a six-byte header, a sixteen-byte directory entry, and a PNG inside: legal since
// Vista, and what every browser that asks for the file by that name reads.
import { brandSvg } from "@eait/shared/ui/icons";

const MARK = brandSvg("eait");

// The mark's rounded rect leaves its corners transparent, and iOS paints transparent corners
// BLACK. The touch icon is the mark with the rect's `rx` removed: the drawing runs to every edge,
// so every pixel is opaque — the same square calodex.app's file is. The svg and the ico keep the
// round corners.
const SQUARE_MARK = MARK.replace(' rx="224"', "");

const pngs = new Map<string, Promise<Uint8Array>>();
function cached(key: string, draw: () => Promise<Uint8Array>): Promise<Uint8Array> {
  let p = pngs.get(key);
  if (!p) { p = draw(); pngs.set(key, p); }
  return p;
}

async function resvgMark(size: number, svg = MARK) {
  const { Resvg } = await import("@resvg/resvg-js");
  return new Resvg(svg, { fitTo: { mode: "width", value: size } }).render();
}

function touchPng(): Promise<Uint8Array> {
  return cached("touch", async () => new Uint8Array((await resvgMark(180, SQUARE_MARK)).asPng()));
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
