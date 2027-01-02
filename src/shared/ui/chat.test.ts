import { describe, expect, test } from "bun:test";
import { dark, light, macro, type ThemeName } from "../palette.ts";
import { CHAT, chatColors, chatCssVars } from "./chat.ts";

const lum = (hex: string) => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const x = parseInt(hex.slice(i, i + 2), 16) / 255;
    return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);

describe("chat values", () => {
  test("every pair the design names is readable, light and dark", () => {
    for (const [theme, p] of [["light", light], ["dark", dark]] as [ThemeName, typeof light | typeof dark][]) {
      const c = chatColors(theme);
      const pairs: [string, string, string, number][] = [
        ["own text", p.ink, c.own, 4.5], ["own time", c.ownMuted, c.own, 4.5], ["own ticks", c.tick, c.own, 3],
        ["coach text", p.ink, c.coach, 4.5], ["coach time", p.muted, c.coach, 4.5],
        ["verdict ok", c.verdictOk, c.own, 4.5], ["verdict high", c.verdictHigh, c.own, 4.5],
        ["quote name", c.quoteName, c.quoteOwn, 4.5], ["quote line", p.ink, c.quoteOwn, 4.5],
        ["coach quote name", c.quoteName, c.quoteCoach, 4.5], ["day", p.ink, c.dayFill, 4.5],
        ["protein", c.iconProtein, c.own, 3], ["carbs", c.iconCarbs, c.own, 3], ["fat", c.iconFat, c.own, 3],
        ["failed mark", p.bad, c.ground, 3], ["send arrow", p.accentInk, p.accent, 3], ["clip", p.ink, c.ground, 3],
        ["placeholder", p.muted, c.surface, 4.5], ["delete", p.bad, c.surface, 4.5],
      ];
      expect(pairs.filter(([, fg, bg, min]) => ratio(fg, bg) < min).map(([who]) => `${theme}: ${who}`)).toEqual([]);
    }
  });

  test("colours come from the palette", () => {
    expect(chatColors("light").coach).toBe(light.chatBubble);
    expect(chatColors("dark").ground).toBe(dark.chatGround);
    expect(chatColors("dark").iconProtein).toBe(macro.dark.protein.ink);
  });

  test("the custom properties carry the same numbers the object does", () => {
    const phone = chatCssVars("light");
    expect(phone["--bubble-radius"]).toBe(`${CHAT.bubble.radius}px`);
    expect(phone["--meta-size"]).toBe("12px");
    expect(CHAT.meal.albumGap).toBe(2);
    expect(phone["--bubble-max-share"]).toBe("80%");
    expect(phone["--send-curve"]).toBe("cubic-bezier(0.25,0.1,0.25,1)");
    expect(phone["--bubble-own"]).toBe(chatColors("light").own);
    expect(chatCssVars("light", "wide")).toMatchObject({ "--list-inset": "24px", "--bubble-max-width": "480px", "--meal-width": "360px", "--field-lines": "10" });
    expect(chatCssVars("light", "mid")).toMatchObject({ "--bubble-max-width": "100%", "--bubble-max-share": "70%" });
  });
});
