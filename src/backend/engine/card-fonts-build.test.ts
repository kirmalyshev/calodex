// Build-time share-card fonts (#1024): the image carries static, true glyph subsets, not every
// variable-weight unicode-range file Fontsource publishes.

import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { CARD_FONT_OUTPUT_DIR } from "./card-fonts-build.ts";

const filesIn = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesIn(join(dir, entry.name)) : [join(dir, entry.name)]);

const treeBytes = (dir: string): number => filesIn(dir).reduce((sum, file) => sum + statSync(file).size, 0);

const sfntTables = (file: string): string[] => {
  const bytes = readFileSync(file);
  const count = bytes.readUInt16BE(4);
  return [...Array(count)].map((_, i) => bytes.toString("ascii", 12 + i * 16, 16 + i * 16));
};

describe("the generated share-card fonts (#1024)", () => {
  it("ships under 10 MB as static exact glyph subsets, not 34 MB of variable-weight TTFs", () => {
    const files = filesIn(CARD_FONT_OUTPUT_DIR);
    const ttfs = files.filter((file) => file.endsWith(".ttf"));
    expect(treeBytes(CARD_FONT_OUTPUT_DIR)).toBeLessThan(10_000_000);
    expect(ttfs.length).toBeLessThan(468);
    for (const file of ttfs) expect(sfntTables(file), file).not.toContain("fvar");

    // The manifest is the runtime's whole view of the tree; an unlisted TTF would still be image
    // weight, and a listed missing one would be a fallback that silently never loads.
    const manifest = JSON.parse(readFileSync(join(CARD_FONT_OUTPUT_DIR, "manifest.json"), "utf8")) as {
      packs: Record<string, { subsets: Record<string, unknown> }>;
    };
    for (const [pack, info] of Object.entries(manifest.packs)) {
      const actual = readdirSync(join(CARD_FONT_OUTPUT_DIR, pack)).filter((file) => file.endsWith(".ttf")).sort();
      expect(actual, pack).toEqual(Object.keys(info.subsets).map((id) => `${id}.ttf`).sort());
    }
  });
});
