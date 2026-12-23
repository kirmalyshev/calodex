// What the empty Workouts card offers to reach the iPhone app (calodex_app#5101).
import { describe, expect, test } from "bun:test";
import { healthDoor } from "../health-door.ts";
import { HEALTH_LINK, healthQrSvg } from "../health-qr.ts";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";
const LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
const CHROMEBOOK = "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";
const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36";
const IPAD = "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

/** The dark modules of the SVG, without its quiet zone. */
function drawn(svg: string): boolean[][] {
  const m = Array.from({ length: 25 }, () => Array<boolean>(25).fill(false));
  for (const [, x, y, n] of svg.matchAll(/M(\d+) (\d+)h(\d+)v1/g)) {
    for (let i = 0; i < Number(n); i++) m[Number(y) - 4]![Number(x) - 4 + i] = true;
  }
  return m;
}

/** A reader for one QR shape, version 2 level M in byte mode: 28 data and 16 check codewords. */
function decode(m: boolean[][]): string {
  const at = (r: number, c: number) => (m[r]![c] ? 1 : 0);
  let format = 0;
  for (const c of [0, 1, 2, 3, 4, 5, 7, 8]) format = (format << 1) | at(8, c);
  for (const r of [7, 5, 4, 3, 2, 1, 0]) format = (format << 1) | at(r, 8);
  format ^= 0b101010000010010;
  expect(format >> 13).toBe(0); // level M
  const mask = [
    (r: number, c: number) => (r + c) % 2, (r: number) => r % 2, (_: number, c: number) => c % 3,
    (r: number, c: number) => (r + c) % 3, (r: number, c: number) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2,
    (r: number, c: number) => ((r * c) % 2) + ((r * c) % 3), (r: number, c: number) => (((r * c) % 2) + ((r * c) % 3)) % 2,
    (r: number, c: number) => (((r + c) % 2) + ((r * c) % 3)) % 2,
  ][(format >> 10) & 7]!;
  const fixed = (r: number, c: number) =>
    (r < 9 && (c < 9 || c > 16)) || (r > 16 && c < 9) || r === 6 || c === 6 || (r >= 16 && r <= 20 && c >= 16 && c <= 20);
  const bits: number[] = [];
  let up = true;
  for (let right = 24; right > 0; right -= 2) {
    if (right === 6) right--;
    for (let i = 0; i < 25; i++) {
      const r = up ? 24 - i : i;
      for (const c of [right, right - 1]) if (!fixed(r, c)) bits.push(at(r, c) ^ (mask(r, c) === 0 ? 1 : 0));
    }
    up = !up;
  }
  const words = Array.from({ length: 44 }, (_, i) => bits.slice(i * 8, i * 8 + 8).reduce((a, b) => (a << 1) | b, 0));
  // Reed-Solomon over GF(256): every syndrome of an undamaged symbol is zero.
  const times2 = (v: number) => (v << 1) ^ (v & 0x80 ? 0x11d : 0);
  let root = 1;
  for (let s = 0; s < 16; s++, root = times2(root)) {
    const mul = (a: number) => { let out = 0; for (let b = root, x = a; b; b >>= 1, x = times2(x)) if (b & 1) out ^= x; return out; };
    expect(words.reduce((acc, w) => mul(acc) ^ w, 0)).toBe(0);
  }
  const data = bits.slice(0, 28 * 8).join("");
  expect(data.slice(0, 4)).toBe("0100"); // byte mode
  const length = parseInt(data.slice(4, 12), 2);
  return String.fromCharCode(...Array.from({ length }, (_, i) => parseInt(data.slice(12 + i * 8, 20 + i * 8), 2)));
}

describe("healthDoor", () => {
  test("a button on an iPhone, a code on a computer", () => {
    expect(healthDoor(IPHONE, 5)).toBe("button");
    for (const ua of [MAC, WINDOWS, LINUX]) expect(healthDoor(ua, 0)).toBe("qr");
  });
  test("a Chromebook is a computer, with a touch screen too", () => {
    expect(healthDoor(CHROMEBOOK, 0)).toBe("qr");
    expect(healthDoor(CHROMEBOOK, 10)).toBe("qr");
  });
  test("Android, iPad (also as a Mac) and the rest get neither", () => {
    expect(healthDoor(ANDROID, 5)).toBeNull();
    expect(healthDoor(IPAD, 5)).toBeNull();
    expect(healthDoor(MAC, 5)).toBeNull();
    expect(healthDoor(LINUX, 5)).toBeNull(); // an Android tablet asking for the desktop site
    expect(healthDoor("", 0)).toBeNull();
  });
});

describe("the code", () => {
  test("holds the bare address, no account and no token: read back from the drawing", () => {
    expect(HEALTH_LINK).toBe("https://calodex.app/health");
    expect(decode(drawn(healthQrSvg("x")))).toBe(HEALTH_LINK);
  });
  test("is drawn inline with a name, three finders and a quiet zone, and fetches nothing", () => {
    const svg = healthQrSvg('Connect "Health"');
    expect(svg).toContain('role="img" aria-label="Connect &quot;Health&quot;"');
    expect(svg).toContain('viewBox="0 0 33 33"');
    expect(svg).not.toMatch(/href|url\(|<image/);
    for (const finder of ["M4 4h7v1h-7z", "M22 4h7v1h-7z", "M4 22h7v1h-7z"]) expect(svg).toContain(finder);
  });
});
