// The QR code for HEALTH_LINK, drawn by us: a QR (version 2, level M) of a fixed address, so its
// modules are a constant. Another address needs another matrix.

export const HEALTH_LINK = "https://calodex.app/health";

const MODULES = [
  "1111111010111100001111111",
  "1000001011000110101000001",
  "1011101010010101101011101",
  "1011101001100100101011101",
  "1011101010101000101011101",
  "1000001001001000101000001",
  "1111111010101010101111111",
  "0000000001001111100000000",
  "1001111111100000110010111",
  "0010100110111111100111110",
  "0011111001110101011101001",
  "0100010010100010101001111",
  "0110101010001000001100001",
  "1011110100101011100010010",
  "1100101101101101010011111",
  "1011110000001010001101101",
  "1011111001001101111110110",
  "0000000011100000100010110",
  "1111111010011100101010001",
  "1000001010100101100010000",
  "1011101010000011111110000",
  "1011101010110010111000011",
  "1011101001011010010011111",
  "1000001001110010000110111",
  "1111111011101000100001001",
];

const QUIET = 4;

/** Black on white in both schemes: a scanner needs the contrast and the quiet zone. */
export function healthQrSvg(label: string): string {
  const side = MODULES.length + QUIET * 2;
  const d = MODULES.flatMap((row, y) =>
    [...row.matchAll(/1+/g)].map((run) => `M${run.index + QUIET} ${y + QUIET}h${run[0].length}v1h-${run[0].length}z`),
  ).join("");
  const name = label.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  return `<svg class="wkqr" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" role="img" aria-label="${name}" shape-rendering="crispEdges"><rect width="${side}" height="${side}" fill="#fff"/><path fill="#000" d="${d}"/></svg>`;
}
