import { describe, expect, test } from "bun:test";
import { BOOT_SHINE as S, bootShineCss, bootShineSvg } from "./boot-shine.ts";
import { brandSvg } from "./icons.ts";

/** The apple's outline projected onto the band's travel axis, in viewBox units. */
function appleSpan(): [number, number] {
  const n = S.apple.match(/-?\d+(\.\d+)?/g)!.map(Number);
  const a = (S.angle * Math.PI) / 180;
  const us: number[] = [];
  let from = [n[0]!, n[1]!];
  for (let i = 2; i + 5 < n.length; i += 6) {
    const p = [from, [n[i]!, n[i + 1]!], [n[i + 2]!, n[i + 3]!], [n[i + 4]!, n[i + 5]!]];
    for (let j = 0; j <= 100; j++) {
      const t = j / 100;
      const k = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
      const at = (d: number) => k.reduce((s, w, m) => s + w * p[m]![d]!, 0);
      const { from: f, scale, to } = S.fruit;
      const x = to[0] + (at(0) - f[0]) * scale;
      const y = to[1] + (at(1) - f[1]) * scale;
      us.push(S.center[0] + (x - S.center[0]) * Math.cos(a) + (y - S.center[1]) * Math.sin(a));
    }
    from = p[3]!;
  }
  return [Math.min(...us), Math.max(...us)];
}

describe("the boot shine", () => {
  test("the band starts and ends off the apple, so the first frame is the still tile", () => {
    const [min, max] = appleSpan();
    expect(S.band.from + S.band.width).toBeLessThanOrEqual(min);
    expect(S.band.to).toBeGreaterThanOrEqual(max);
    // …and starts right at its edge: a short opening still sees it.
    expect(min - (S.band.from + S.band.width)).toBeLessThan(20);
  });

  test("light is clipped to the apple's skin: the stem and both leaves are cut out", () => {
    const svg = bootShineSvg("x");
    const mask = svg.slice(svg.indexOf("<mask"), svg.indexOf("</mask>"));
    expect(mask).toContain(`d="${S.apple}" fill="#fff"`);
    expect(mask).toContain(`d="${S.stem.d}" fill="none" stroke="#000"`);
    for (const leaf of S.leaves) expect(mask).toContain(`d="${leaf}" fill="#000"`);
    expect(svg.slice(svg.indexOf("</mask>"))).toContain('<g mask="url(#x-apple)">');
  });

  test("its shapes are the mark's own", () => {
    const mark = brandSvg("eait");
    for (const d of [S.apple, S.stem.d, ...S.leaves]) expect(mark).toContain(d);
  });

  test("moves by transform and opacity only, and not at all under Reduce Motion", () => {
    const css = bootShineCss();
    const frames = css.match(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})+\}/g)!.join("");
    const props = [...frames.matchAll(/[{;]\s*([a-z-]+)\s*:/g)].map((m) => m[1]);
    expect(new Set(props)).toEqual(new Set(["transform", "opacity", "animation-timing-function"]));
    expect(css).toMatch(/@media \(prefers-reduced-motion:reduce\)\{\.boot-shine\{display:none\}\}/);
  });
});
