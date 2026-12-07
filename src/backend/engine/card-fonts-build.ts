// Build-time share-card font materialisation (#3876).
//
// Fontsource ships Noto as unicode-range woff2 subsets — the glyph-set half of the subsetting —
// and the `-wght-normal` files used here are already the weight axis alone, no width axis and no
// italics. resvg's musl build needs plain TTF files, so this script keeps only the unicode-range
// chunks the share-card corpus can reach, exact-subsets and instances each one at one weight, and
// writes the unicode-range manifest beside them. Runtime then reads paths from the image; it neither decodes
// fonts nor writes /tmp.
//
// The output is generated, not committed. `bun run check` materialises it locally, and the backend
// Dockerfile materialises it in a build stage and copies the result into the runtime image.

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import subsetFont from "subset-font";
import { TYPED_SCRIPT_BLOCKS, cardFontCoverageText, type CardFontPack, type TypedScript } from "./card-font-coverage.ts";

const require = createRequire(import.meta.url);
const subsetFontVersion = (require("subset-font/package.json") as { version: string }).version;

type PackKey = CardFontPack;
interface Pack { pkg: string; prefix: string; wght: number; file?: string }
const PACKS: Record<PackKey, Pack> = {
  // resvg/fontdb reads a variable font as its DEFAULT instance rather than resolving the card's
  // SVG weights through the axis. Those defaults differ by family: Latin/Thai 400, CJK 100. Pinning
  // the same instance is what makes the static files pixel-identical rather than merely similar.
  base: { pkg: "@fontsource-variable/noto-sans", prefix: "noto-sans", wght: 400 },
  jp: { pkg: "@fontsource-variable/noto-sans-jp", prefix: "noto-sans-jp", wght: 100 },
  sc: { pkg: "@fontsource-variable/noto-sans-sc", prefix: "noto-sans-sc", wght: 100 },
  tc: { pkg: "@fontsource-variable/noto-sans-tc", prefix: "noto-sans-tc", wght: 100 },
  kr: { pkg: "@fontsource-variable/noto-sans-kr", prefix: "noto-sans-kr", wght: 100 },
  thai: { pkg: "@fontsource-variable/noto-sans-thai", prefix: "noto-sans-thai", wght: 400 },
  // The typed-script packs are ONE file each: fontdb picks a single face per family name, so a
  // family cut into chunks would draw only the chunk it picked. Noto Emoji's fontsource build is cut
  // into eleven, hence the whole static TTF from another package.
  emoji: { pkg: "@expo-google-fonts/noto-emoji", prefix: "noto-emoji", wght: 400, file: "400Regular/NotoEmoji_400Regular.ttf" },
  ...(Object.fromEntries(["arabic", "devanagari", "bengali", "gurmukhi", "gujarati", "oriya", "tamil", "telugu", "kannada", "malayalam"]
    .map((s) => [s, { pkg: `@fontsource-variable/noto-sans-${s}`, prefix: `noto-sans-${s}`, wght: 400, file: `files/noto-sans-${s}-${s}-wght-normal.woff2` }])) as Record<Exclude<TypedScript, "emoji">, Pack>),
};

interface ManifestSubset { ranges: string; sha256: string }
interface Manifest {
  version: 1;
  packs: Record<PackKey, { prefix: string; subsets: Record<string, ManifestSubset> }>;
}

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..");
export const CARD_FONT_OUTPUT_DIR = join(repoRoot, "src", "shared", "assets", "fonts", "card");
const outRoot = process.argv[2] ?? CARD_FONT_OUTPUT_DIR;
const manifestPath = join(outRoot, "manifest.json");


const parseRanges = (encoded: string): [number, number][] => {
  const out: [number, number][] = [];
  for (const part of encoded.split(",")) {
    const m = /^\s*U\+([0-9a-f]+)(?:-([0-9a-f]+))?\s*$/i.exec(part);
    if (!m) continue;
    const start = parseInt(m[1]!, 16);
    out.push([start, m[2] ? parseInt(m[2], 16) : start]);
  }
  return out;
};

const intersects = (ranges: string, text: string): boolean => {
  const parsed = parseRanges(ranges);
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (parsed.some(([start, end]) => cp >= start && cp <= end)) return true;
  }
  return false;
};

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
    const unicode: Record<string, string> = spec.file
      ? { all: TYPED_SCRIPT_BLOCKS[key as TypedScript].map(([start, end]) => `U+${start.toString(16)}-${end.toString(16)}`).join(",") }
      : require(`${spec.pkg}/unicode.json`) as Record<string, string>;
    const packOut = join(out, key);
    mkdirSync(packOut, { recursive: true });
    copyFileSync(require.resolve(`${spec.pkg}/${key === "emoji" ? "LICENSE_FONT" : "LICENSE"}`), join(packOut, "LICENSE"));
    const subsets: Record<string, ManifestSubset> = {};
    const coverage = cardFontCoverageText(key);
    const expected = new Set<string>();
    for (const [raw, ranges] of Object.entries(unicode)) {
      if (!intersects(ranges, coverage)) continue;
      const id = raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
      expected.add(`${id}.ttf`);
      const source = spec.file
        ? join(dirname(require.resolve(`${spec.pkg}/package.json`)), spec.file)
        : require.resolve(`${spec.pkg}/files/${spec.prefix}-${id}-wght-normal.woff2`);
      const woff2 = readFileSync(source);
      const sha256 = createHash("sha256").update(`subset-font@${subsetFontVersion}:static-wght${spec.wght}-exact-v2\0`).update(woff2).update("\0coverage\0").update(coverage).digest("hex");
      const target = join(packOut, `${id}.ttf`);
      const unchanged = previous?.packs[key]?.subsets[id]?.sha256 === sha256 && existsSync(target);
      if (!unchanged) {
        // Exact-glyph subsetting is the size half of the coverage contract: the corpus carries the
        // standard common-input sets, and no rare level-2/compatibility ideograph survives inside a
        // chunk merely because a neighbour did. Pinning wght makes each file a static instance of
        // the same default resvg used before.
        const ttf = Buffer.from(await subsetFont(woff2, coverage, {
          keepAllGlyphs: false,
          ...(source.endsWith(".woff2") ? { variationAxes: { wght: spec.wght } } : {}),
          targetFormat: "sfnt",
        }));
        const staging = `${target}.${process.pid}.tmp`;
        writeFileSync(staging, ttf);
        renameSync(staging, target);
        decoded++;
      }
      subsets[id] = { ranges, sha256 };
      files++;
      bytes += readFileSync(target).byteLength;
    }
    // A chunk no copy reaches is not merely absent from the manifest: the file itself must leave
    // the generated tree, or an old full-font build would keep shipping underneath a smaller one.
    for (const entry of readdirSync(packOut)) {
      if (entry.endsWith(".ttf") && !expected.has(entry)) unlinkSync(join(packOut, entry));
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
