// The plan loader's caption ticker (calodex_app#3896): one row at a time, and the window shows that row
// WHOLE. A window taller than its row, under a fade mask, drew the next row half-faded and cut
// mid-glyph at the bottom edge, which reads as a broken screen rather than a roll.

import { describe, expect, it } from "bun:test";
import { W3_CSS } from "./w3-css.ts";

const rule = (selector: string) => {
  const at = W3_CSS.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThan(-1);
  return W3_CSS.slice(at, W3_CSS.indexOf("}", at));
};
const px = (block: string, prop: string) => Number(new RegExp(`(?:^|[;{\\s])${prop}:\\s*(\\d+)px`).exec(block)?.[1]);

describe("the loader's caption ticker", () => {
  it("is a window exactly one row high, with nothing faded or cut", () => {
    const win = rule(".ob .ld .cap");
    const row = rule(".ob .ld .cap p");
    expect(px(win, "height")).toBe(px(row, "height"));
    expect(win).not.toContain("mask");
  });

  it("rolls one row per step", () => {
    expect(W3_CSS).toContain(`@keyframes k-roll { to { transform: translateY(calc(-${px(rule(".ob .ld .cap p"), "height")}px * (var(--rows) - 1))); } }`);
  });
});


describe("the daily-kcal row (calodex_app#4739)", () => {
  it("centres the figure across the whole beige row by balancing the flame's width", () => {
    expect(rule(".ob .pln .kcb::after")).toBeDefined();
    expect(rule(".ob .pln .kcb::after")).toContain("width: 48px");
    expect(rule(".ob .pln .kcb > div")).toContain("flex: 1");
    expect(rule(".ob .pln .kcb > div")).toContain("text-align: center");
  });
});
