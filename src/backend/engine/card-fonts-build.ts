// Build-time share-card font materialisation (#3876).
//
// Fontsource ships Noto as unicode-range woff2 subsets — the glyph-set half of the subsetting —
// and the `-wght-normal` files used here are already the weight axis alone, no width axis and no
// italics. resvg's musl build needs plain TTF files, so this script decodes exactly those subsets
// with wawoff2 into `src/shared/assets/fonts/card` and writes the unicode-range manifest beside
// them. Runtime then reads paths from the image; it neither decodes fonts nor writes /tmp.
//
// The output is generated, not committed. `bun run check` materialises it locally, and the backend
// Dockerfile materialises it in a build stage and copies the result into the runtime image.

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import wawoff2 from "wawoff2";

const require = createRequire(import.meta.url);

type PackKey = "base" | "jp" | "sc" | "tc" | "kr" | "thai";
const PACKS: Record<PackKey, { pkg: string; prefix: string }> = {
  base: { pkg: "@fontsource-variable/noto-sans", prefix: "noto-sans" },
  jp: { pkg: "@fontsource-variable/noto-sans-jp", prefix: "noto-sans-jp" },
  sc: { pkg: "@fontsource-variable/noto-sans-sc", prefix: "noto-sans-sc" },
  tc: { pkg: "@fontsource-variable/noto-sans-tc", prefix: "noto-sans-tc" },
  kr: { pkg: "@fontsource-variable/noto-sans-kr", prefix: "noto-sans-kr" },
  thai: { pkg: "@fontsource-variable/noto-sans-thai", prefix: "noto-sans-thai" },
};

interface ManifestSubset { ranges: string; sha256: string }
interface Manifest {
  version: 1;
  packs: Record<PackKey, { prefix: string; subsets: Record<string, ManifestSubset> }>;
}

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");
const outRoot = process.argv[2] ?? join(repoRoot, "src", "shared", "assets", "fonts", "card");
const manifestPath = join(outRoot, "manifest.json");

const existing = (): Manifest | null => {
  try { return JSON.parse(readFileSync(manifestPath, "utf8")) as Manifest; } catch { return null; }
};

export async function buildCardFonts(out = outRoot): Promise<{ files: number; bytes: number; decoded: number }> {
  const previous = out === outRoot ? existing() : null;
  let files = 0;
  let bytes = 0;
  let decoded = 0;
  const manifest: Manifest = { version: 1, packs: {} as Manifest["packs"] };
  for (const [key, spec] of Object.entries(PACKS) as [PackKey, typeof PACKS[PackKey]][]) {
    const unicode = require(`${spec.pkg}/unicode.json`) as Record<string, string>;
    const packOut = join(out, key);
    mkdirSync(packOut, { recursive: true });
    copyFileSync(require.resolve(`${spec.pkg}/LICENSE`), join(packOut, "LICENSE"));
    const subsets: Record<string, ManifestSubset> = {};
    for (const [raw, ranges] of Object.entries(unicode)) {
      const id = raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
      const source = require.resolve(`${spec.pkg}/files/${spec.prefix}-${id}-wght-normal.woff2`);
      const woff2 = new Uint8Array(readFileSync(source));
      const sha256 = createHash("sha256").update(woff2).digest("hex");
      const target = join(packOut, `${id}.ttf`);
      const unchanged = previous?.packs[key]?.subsets[id]?.sha256 === sha256 && existsSync(target);
      if (!unchanged) {
        const ttf = Buffer.from(await wawoff2.decompress(woff2));
        const staging = `${target}.${process.pid}.tmp`;
        writeFileSync(staging, ttf);
        renameSync(staging, target);
        decoded++;
      }
      subsets[id] = { ranges, sha256 };
      files++;
      bytes += readFileSync(target).byteLength;
    }
    manifest.packs[key] = { prefix: spec.prefix, subsets };
  }
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return { files, bytes, decoded };
}

if (import.meta.main) {
  const result = await buildCardFonts();
  console.log(`card fonts: ${result.files} TTF subsets, ${result.bytes} bytes (${result.decoded} decoded, rest reused)`);
}
