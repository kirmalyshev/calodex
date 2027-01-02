// The chat's values, one copy for the phone and the web: sizes, widths, type, motion and the colours
// that are the chat's own. Ported from the approved chat design's stylesheet; its custom properties
// are what `chatCssVars` emits, under the same names.
//
// Green, ink and surfaces are `palette.ts`'s. A colour here is a MIX of those, computed to a plain
// hex because a phone has no `color-mix`.
//
// Numbers are px on the web and dp on the phone. Durations are ms.

import { dark, light, macro, type ThemeName } from "../palette.ts";

export interface ChatLayout {
  /** The window width, px, from which this layout holds. */
  from: number;
  listInset: number;
  /** A words bubble's widest, px; null is the whole width, bounded by `maxShare` alone. */
  maxWidth: number | null;
  /** …and its widest as a share of the thread, 0..1. */
  maxShare: number;
  mealWidth: number;
  photoHeight: number;
  /** Lines the input grows to before it scrolls inside. */
  fieldLines: number;
}

export const CHAT = {
  bubble: {
    radius: 12, groupCorner: 6, padBlock: 6, padInline: 10, maxWidth: 288, maxShare: 0.8,
    tailWidth: 8, tailHeight: 13,
    /** A drop shadow of black at this opacity; it follows the tail. */
    shadow: { y: 1, blur: 1, opacity: 0.22 },
  },
  /** `albumGap`: between the photos of a meal that has several, which share `photoHeight`. */
  meal: { width: 288, photoHeight: 200, photoInset: 3, photoRadius: 9, albumGap: 2 },
  gap: { group: 4, turn: 12, listInset: 16 },
  type: {
    bubble: { size: 17, line: 22 },
    meta: { size: 12, line: 13 },
    name: 17, kcal: 24, macro: 14, verdict: 13,
    quote: { size: 14, line: 18 },
    day: 13, field: 16,
  },
  quote: { bar: 3, radius: 6 },
  pin: { thumb: 34 },
  field: { height: 36, radius: 18, lines: 6, lineHeight: 22 },
  send: { size: 36, idleOpacity: 0.55 },
  jump: { size: 36 },
  /** The red "!" beside a message that did not go. */
  bang: { size: 22, gap: 12 },
  action: { height: 44, size: 16 },
  /** The smallest target a finger gets. */
  tap: 44,
  thumb: { size: 64 },
  /** The menu that opens at the pointer on a wide window. */
  pointerMenu: { width: 200 },
  motion: {
    /** The sent words fly from the field to their place. */
    send: { ms: 250, curve: [0.25, 0.1, 0.25, 1], startScaleMax: 1.4, startOpacity: 0.9 },
    tickMs: 160,
    cardMs: 220,
    cardStaggerMs: 90,
    swipeReturnMs: 220,
    pinMs: 260,
    shakeMs: 320,
    /** How far a bubble is pulled before the reply takes. */
    swipeDistance: 56,
    dotsMs: 1000,
    /** With reduced motion every flight is this fade instead. */
    reducedMs: 150,
    thumbMs: 220,
    thumbStaggerMs: 90,
    dropMs: 180,
    fieldMs: 160,
  },
  /** Below `mid.from` the values above hold. */
  layouts: {
    mid: { from: 500, listInset: 24, maxWidth: null, maxShare: 0.7, mealWidth: 360, photoHeight: 250, fieldLines: 10 },
    wide: { from: 900, listInset: 24, maxWidth: 480, maxShare: 1, mealWidth: 360, photoHeight: 250, fieldLines: 10 },
  } satisfies Record<string, ChatLayout>,
} as const;

export type ChatLayoutName = "phone" | keyof typeof CHAT.layouts;

/** `a` at `share` over `b`, channel by channel in sRGB: CSS's `color-mix(in srgb, …)`. */
function mix(a: string, share: number, b: string): string {
  return `#${[1, 3, 5].map((i) => {
    const v = parseInt(a.slice(i, i + 2), 16) * share + parseInt(b.slice(i, i + 2), 16) * (1 - share);
    return Math.round(v).toString(16).padStart(2, "0");
  }).join("")}`.toUpperCase();
}

/** The chat's colours in one theme. Ink, muted, accent and `bad` are the palette's, not repeated here. */
export function chatColors(theme: ThemeName) {
  const p = theme === "dark" ? dark : light;
  const m = macro[theme];
  const own = mix(p.accent, 0.05, p.accentTint);
  const coach = p.chatBubble;
  return {
    ground: p.chatGround,
    /** What the field, the jump button and a menu stand on. */
    surface: coach,
    own,
    coach,
    /** The time inside an own bubble. */
    ownMuted: p.meMuted,
    tick: p.muted,
    verdictOk: p.accent,
    verdictHigh: mix(p.warn, 0.85, p.ink),
    quoteOwn: mix(p.accent, 0.05, own),
    quoteCoach: mix(p.accent, 0.08, coach),
    quoteName: p.accent,
    dayFill: mix(p.ink, 0.08, p.chatGround),
    iconProtein: m.protein.ink,
    iconCarbs: mix(m.carbs.ink, 0.75, p.ink),
    iconFat: m.fat.ink,
  };
}

/** The values as the design's custom properties, for a surface that draws with CSS. */
export function chatCssVars(theme: ThemeName, layout: ChatLayoutName = "phone"): Record<string, string> {
  const c = chatColors(theme);
  const { bubble, meal, gap, type, quote, field, motion } = CHAT;
  const at: Omit<ChatLayout, "from"> = layout === "phone"
    ? { listInset: gap.listInset, maxWidth: bubble.maxWidth, maxShare: bubble.maxShare, mealWidth: meal.width, photoHeight: meal.photoHeight, fieldLines: field.lines }
    : CHAT.layouts[layout];
  const px = (n: number) => `${n}px`;
  const ms = (n: number) => `${n}ms`;
  return {
    "--bubble-radius": px(bubble.radius), "--group-corner": px(bubble.groupCorner),
    "--bubble-pad-block": px(bubble.padBlock), "--bubble-pad-inline": px(bubble.padInline),
    "--bubble-max-width": at.maxWidth === null ? "100%" : px(at.maxWidth),
    "--bubble-max-share": `${Math.round(at.maxShare * 100)}%`,
    "--tail-width": px(bubble.tailWidth), "--tail-height": px(bubble.tailHeight),
    "--meal-width": px(at.mealWidth), "--photo-height": px(at.photoHeight),
    "--photo-inset": px(meal.photoInset), "--photo-radius": px(meal.photoRadius),
    "--group-gap": px(gap.group), "--turn-gap": px(gap.turn), "--list-inset": px(at.listInset),
    "--bubble-size": px(type.bubble.size), "--bubble-line": px(type.bubble.line),
    "--meta-size": px(type.meta.size), "--meta-line": px(type.meta.line),
    "--name-size": px(type.name), "--kcal-size": px(type.kcal), "--macro-size": px(type.macro),
    "--verdict-size": px(type.verdict), "--quote-size": px(type.quote.size), "--quote-line": px(type.quote.line),
    "--day-size": px(type.day), "--field-size": px(type.field),
    "--quote-bar": px(quote.bar), "--quote-radius": px(quote.radius), "--pin-thumb": px(CHAT.pin.thumb),
    "--field-height": px(field.height), "--field-radius": px(field.radius), "--field-lines": String(at.fieldLines),
    "--send-size": px(CHAT.send.size), "--send-idle": String(CHAT.send.idleOpacity),
    "--jump-size": px(CHAT.jump.size), "--bang-size": px(CHAT.bang.size), "--bang-gap": px(CHAT.bang.gap),
    "--action-height": px(CHAT.action.height), "--action-size": px(CHAT.action.size), "--tap-size": px(CHAT.tap),
    "--thumb-size": px(CHAT.thumb.size), "--pointer-menu": px(CHAT.pointerMenu.width),
    "--send-duration": ms(motion.send.ms), "--send-curve": `cubic-bezier(${motion.send.curve.join(",")})`,
    "--send-start-scale-max": String(motion.send.startScaleMax), "--send-start-opacity": String(motion.send.startOpacity),
    "--tick-duration": ms(motion.tickMs), "--card-duration": ms(motion.cardMs), "--card-stagger": ms(motion.cardStaggerMs),
    "--swipe-return-duration": ms(motion.swipeReturnMs), "--pin-duration": ms(motion.pinMs),
    "--shake-duration": ms(motion.shakeMs), "--swipe-distance": px(motion.swipeDistance),
    "--dots-duration": ms(motion.dotsMs), "--reduced-duration": ms(motion.reducedMs),
    "--thumb-duration": ms(motion.thumbMs), "--thumb-stagger": ms(motion.thumbStaggerMs),
    "--drop-duration": ms(motion.dropMs), "--field-duration": ms(motion.fieldMs),
    "--bubble-own": c.own, "--bubble-coach": c.coach, "--tick": c.tick,
    "--verdict-ok": c.verdictOk, "--verdict-high": c.verdictHigh,
    "--quote-own": c.quoteOwn, "--quote-coach": c.quoteCoach, "--quote-name": c.quoteName,
    "--day-fill": c.dayFill,
    "--icon-protein": c.iconProtein, "--icon-carbs": c.iconCarbs, "--icon-fat": c.iconFat,
  };
}
