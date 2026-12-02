// wawoff2 ships no types: the wasm build of the reference woff2 converter. Only the decode half
// is used here — the bundled Noto subsets are woff2, and resvg's musl build reads plain TTF only.
declare module "wawoff2" {
  export function decompress(input: Uint8Array): Promise<Uint8Array>;
  export function compress(input: Uint8Array): Promise<Uint8Array>;
  const wawoff2: { decompress: typeof decompress; compress: typeof compress };
  export default wawoff2;
}
