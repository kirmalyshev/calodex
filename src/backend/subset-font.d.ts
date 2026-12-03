// subset-font ships no types. The narrow surface used here: bytes in, subset/static-instance bytes out.

declare module "subset-font" {
  interface SubsetFontOptions {
    targetFormat?: string;
    keepAllGlyphs?: boolean;
    variationAxes?: Record<string, number>;
  }
  export default function subsetFont(
    originalFont: Uint8Array,
    text: string | null,
    options?: SubsetFontOptions,
  ): Promise<Uint8Array>;
}
