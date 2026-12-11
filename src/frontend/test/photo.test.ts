// `photo.ts`'s pure half — the frame a picked file is drawn into before upload.
//
// IN `test/` FOR THE REASON `client.test.ts` GIVES: the canvas half of `photo.ts` is browser code,
// but `fitWithin` has no DOM in it, and this is the tsconfig with bun's types. What is pinned here
// is the one number both clients must agree on — the web edge equals the app's `UPLOAD_EDGE`
// (`src/mobile/lib/capture.ts`), because both feed the same billed analysis.

import { describe, expect, it } from "bun:test";
import { PHOTO_KEEP_MAX_BYTES, PHOTO_MAX_EDGE_DEFAULT } from "../../shared/contract.ts";
import { appliedAt, fitWithin, shrinkPhoto, shrinkPhotos } from "../photo.ts";

// The edge is the server's `Limits.photoMaxEdge` now; its default is what every client used before (ieat-app#3421).
const UPLOAD_EDGE = PHOTO_MAX_EDGE_DEFAULT;

describe("fitWithin", () => {
  it("leaves an already-small image untouched", () => {
    expect(fitWithin(576, 768, UPLOAD_EDGE)).toEqual({ width: 576, height: 768 });
    expect(fitWithin(400, 300, UPLOAD_EDGE)).toEqual({ width: 400, height: 300 });
  });

  it("caps the long edge and keeps the aspect", () => {
    expect(fitWithin(960, 1280, UPLOAD_EDGE)).toEqual({ width: 576, height: 768 });
    expect(fitWithin(4032, 3024, UPLOAD_EDGE)).toEqual({ width: 768, height: 576 });
    expect(fitWithin(3024, 4032, UPLOAD_EDGE)).toEqual({ width: 576, height: 768 });
  });

  it("follows the edge it is given", () => {
    expect(fitWithin(4032, 3024, 2048)).toEqual({ width: 2048, height: 1536 });
    expect(fitWithin(4032, 3024, 512)).toEqual({ width: 512, height: 384 });
  });

  it("reports an applied value only when every file was re-encoded", () => {
    const a = new File([], "a"), b = new File([], "b");
    expect(appliedAt([a, b], [new File([], "a2"), new File([], "b2")], 1024)).toBe(1024);
    expect(appliedAt([a, b], [new File([], "a2"), b], 1024)).toBeUndefined();
  });

  it("sends a file untouched when the server named no edge", async () => {
    const f = new File([new Uint8Array([1])], "a.jpg", { type: "image/jpeg" });
    expect(await shrinkPhoto(f, 0.8, undefined as unknown as number)).toBe(f);
  });

  it("re-encodes a photo already inside the ceiling, so its EXIF never leaves the browser (#4309)", async () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const before = [g.createImageBitmap, g.document];
    g.createImageBitmap = async () => ({ width: 100, height: 50, close() {} });
    g.document = { createElement: () => ({
      getContext: () => ({ fillRect() {}, drawImage() {} }),
      toBlob: (done: (b: Blob) => void) => done(new Blob(["clean"])),
    }) };
    try {
      const f = new File(["with-gps"], "a.jpg", { type: "image/jpeg" });
      expect(await (await shrinkPhoto(f, 0.9, 4032)).text()).toBe("clean");
    } finally {
      [g.createImageBitmap, g.document] = before;
    }
  });

  it("steps the quality down until a frame fits its share of the upload cap (#4309)", async () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const before = [g.createImageBitmap, g.document];
    g.createImageBitmap = async () => ({ width: 100, height: 50, close() {} });
    g.document = { createElement: () => ({
      getContext: () => ({ fillRect() {}, drawImage() {} }),
      toBlob: (done: (b: Blob) => void, _type: string, q: number) => done(new Blob([new Uint8Array(q > 0.75 ? PHOTO_KEEP_MAX_BYTES + 1 : 10)])),
    }) };
    try {
      expect((await shrinkPhoto(new File(["x"], "a.jpg", { type: "image/jpeg" }), 0.9, 4032)).size).toBe(10);
    } finally {
      [g.createImageBitmap, g.document] = before;
    }
  });

  it("splits the server's upload cap between the frames of one send (#4309)", async () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const before = [g.createImageBitmap, g.document];
    g.createImageBitmap = async () => ({ width: 100, height: 50, close() {} });
    g.document = { createElement: () => ({
      getContext: () => ({ fillRect() {}, drawImage() {} }),
      toBlob: (done: (b: Blob) => void, _type: string, q: number) => done(new Blob([new Uint8Array(q > 0.75 ? 600 : 100)])),
    }) };
    try {
      const f = () => new File(["x"], "a.jpg", { type: "image/jpeg" });
      expect((await shrinkPhotos([f(), f()], 0.9, 4032, 1000)).map((s) => s.size)).toEqual([100, 100]);
    } finally {
      [g.createImageBitmap, g.document] = before;
    }
  });

  it("never enlarges", () => {
    const { width, height } = fitWithin(100, 50, UPLOAD_EDGE);
    expect(Math.max(width, height)).toBe(100);
  });
});
