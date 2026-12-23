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

const pngs = new Map<number, Promise<Uint8Array>>();
function markPng(size: number): Promise<Uint8Array> {
  let p = pngs.get(size);
  if (!p) {
    p = import("@resvg/resvg-js").then(({ Resvg }) =>
      new Uint8Array(new Resvg(MARK, { fitTo: { mode: "width", value: size } }).render().asPng()));
    pngs.set(size, p);
  }
  return p;
}

async function markIco(): Promise<Uint8Array> {
  const SIZE = 64;
  const png = await markPng(SIZE);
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
    case "/apple-touch-icon.png": return { body: await markPng(180), mime: "image/png" };
    case "/favicon.ico": return { body: await markIco(), mime: "image/x-icon" };
    default: return null;
  }
}
