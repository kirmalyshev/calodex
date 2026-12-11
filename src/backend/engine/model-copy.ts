/**
 * The compressed copy of a meal photo the model reads (#4309). The store keeps what the client
 * sent, in original quality; only the analyzer gets this one, sized by the admin's
 * `photo.max_edge_px` and `photo.compression`.
 */

import type { EngineDeps } from "./deps.ts";
import { adminValueOf } from "./values.ts";

/** The server never decodes more pixels than this: 48 MP covers a phone's largest frame, and 20 MB of PNG can claim far more. */
const MAX_PHOTO_PIXELS = 50_000_000;
const open = (bytes: Uint8Array) => new Bun.Image(bytes, { maxPixels: MAX_PHOTO_PIXELS });

/** Read from the header alone, so an oversized upload is refused before it is decoded or charged. */
export async function overPixelCeiling(bytes: Uint8Array): Promise<boolean> {
  try {
    await open(bytes).metadata();
    return false;
  } catch (e) {
    return /maxPixels/.test((e as Error)?.message ?? "");
  }
}

export interface ModelCopy {
  images: Uint8Array[];
  /** The values at least one image was re-encoded at; absent when all went as sent. */
  applied?: { compression: number; maxEdge: number };
}

export async function modelCopy(deps: EngineDeps, originals: Uint8Array[]): Promise<ModelCopy> {
  const maxEdge = await adminValueOf(deps, "photo.max_edge_px");
  const compression = await adminValueOf(deps, "photo.compression");
  const images: Uint8Array[] = [];
  let resized = false;
  // One at a time: a 12 MP decode is tens of megabytes of pixels.
  for (const original of originals) {
    // A stored photo over the ceiling (from before it existed) reaches the model neither resized nor as sent.
    if (await overPixelCeiling(original)) continue;
    try {
      const image = open(original);
      const { width, height } = await image.metadata();
      if (Math.max(width, height) > maxEdge) {
        images.push(await image.resize(maxEdge, maxEdge, { fit: "inside" }).jpeg({ quality: Math.round(compression * 100) }).bytes());
        resized = true;
        continue;
      }
    } catch (e) {
      // The bytes already passed `imageMime`; the provider is the judge of what we cannot decode.
      console.error(`[eait] model copy not made, sending the photo as it is: ${(e as Error)?.message ?? e}`);
    }
    images.push(original);
  }
  return { images, ...(resized ? { applied: { compression, maxEdge } } : {}) };
}
