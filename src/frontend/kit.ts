// The browser half of the W1 component kit (#88).
//
// The markup itself is `shared/ui/kit.ts`'s — one string builder per component, the same strings
// `/start` interpolates server-side, so neither surface can draw a second ring or a second meal
// row. This module is the bridge: `kitEl` parses a builder's output into an element (generated
// markup, not `innerHTML` on a value that arrived from anywhere; every dynamic
// part went through `esc` at build), and the `*El` wrappers are what screens call when a component
// takes an event listener — `addEventListener`, never an `on*` attribute the CSP refuses.

import type { MealRecord, PaywallPlan, WebPaywall, YearlyPlan } from "@eait/shared";
import {
  bmiBar as bmiBarMarkup, cta as ctaMarkup, estimateChartSvg, gramMacs as gramMacsMarkup,
  mac as macMarkup, macs as macsMarkup, mcard as mcardMarkup, mealRow as mealRowMarkup,
  optionRow as optionRowMarkup, photoHero as photoHeroMarkup, planCard as planCardMarkup,
  gabieAvatar as gabieAvatarMarkup, gabieName as gabieNameMarkup,
  payPlans as payPlansMarkup,
  ring as ringMarkup, scorePart as scorePartMarkup, scoreRow as scoreRowMarkup,
  ingredient as ingredientMarkup, twoWayChartSvg, verdictDot as verdictDotMarkup,
  verdictList as verdictListMarkup, weekBarsSvg, weekStrip as weekStripMarkup, weightChartSvg,
  type ChipName, type HeroCallout, type MealRowSpec, type PayPlanRow, type RingOpts,
  type VerdictTone, type WeekDayRow,
} from "../shared/ui/kit.ts";
import { fill } from "../shared/lang.ts";
import { brandSvg } from "../shared/ui/icons.ts";
import { payCopyFor } from "../shared/app/pay-copy.ts";
import { lang, names } from "./shell.ts";

/**
 * Blob bytes → a data URL. `URL.createObjectURL` is never the answer on this page: `img-src`
 * refuses `blob:` outright and `connect-src 'self'` refuses the fetch that would copy it, so the
 * FileReader's read is the only leg an `<img>` can keep — and there is nothing to revoke after.
 */
export const blobSrc = (blob: Blob): Promise<string> =>
  new Promise((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(r.result as string);
    r.onerror = () => no(r.error);
    r.readAsDataURL(blob);
  });

/**
 * Kit markup → one element. The builders all return a single root. `DOMParser` over
 * `createElementNS` because the components ARE markup — a parse keeps the string the one copy.
 */
export function kitEl(markup: string): Element {
  const node = new DOMParser().parseFromString(markup, "text/html").body.firstElementChild;
  if (node === null) throw new Error("kit: a builder returned no element");
  return node;
}

// ── The builders, as elements ────────────────────────────────────────────────────────────────

/** The BMI bar with its tick placed: the position is `data-pos`, set as `style.left` here. */
export const bmiBarEl = (segments: number, on: number, tickPercent: number): Element => {
  const bar = kitEl(bmiBarMarkup(segments, on, tickPercent));
  const tick = bar.querySelector<HTMLElement>("b")!;
  tick.style.left = `${tick.dataset.pos}%`;
  return bar;
};

export const ringEl = (o: RingOpts): Element => kitEl(ringMarkup(o));

export const macEl = (name: ChipName, text: string): Element => kitEl(macMarkup(name, text));

export const macsEl = (chips: readonly { name: ChipName; text: string }[], cls = ""): Element =>
  kitEl(macsMarkup(chips, cls));

export const gramMacsEl = (grams: { protein: number; carbs: number; fat: number }): Element =>
  kitEl(gramMacsMarkup(grams, lang));

/** The card's word is ONE line, shrunk to fit — the iPhone `numberOfLines={1} fit` rule
 *  (calodex#1254) AND the boards' own script: a `scale()` transform (paint-only, so the line
 *  box keeps its height and the rings stand at one height), floored at 0.6, the CSS ellipsis
 *  the floor's backstop. The observer refires on card resize; `document.fonts.ready` covers the
 *  word measured in a fallback face. */
const fitMcardLabel = (card: Element): void => {
  const small = card.querySelector("small");
  if (!(card instanceof HTMLElement) || !(small instanceof HTMLElement)) return;
  const fit = () => {
    const ps = getComputedStyle(card);
    const available = card.clientWidth - parseFloat(ps.paddingLeft) - parseFloat(ps.paddingRight);
    if (available <= 0 || !small.scrollWidth) return;
    const scale = Math.max(0.6, Math.min(1, available / small.scrollWidth));
    small.style.transform = scale < 1 ? `scale(${scale})` : "";
  };
  new ResizeObserver(fit).observe(card);
  void document.fonts.ready.then(fit);
};

export const mcardEl = (o: Parameters<typeof mcardMarkup>[0]): Element => {
  const card = kitEl(mcardMarkup(o));
  fitMcardLabel(card);
  return card;
};

export const planCardEl = (o: Parameters<typeof planCardMarkup>[0]): Element => {
  const card = kitEl(planCardMarkup(o));
  fitMcardLabel(card);
  return card;
};

export const verdictDotEl = (tone: VerdictTone, words: string): Element =>
  kitEl(verdictDotMarkup(tone, words));

export const verdictListEl = (items: readonly { tone: VerdictTone; words: string }[]): Element | null =>
  items.length ? kitEl(verdictListMarkup(items)) : null;

export const scoreRowEl = (o: Parameters<typeof scoreRowMarkup>[0]): Element =>
  kitEl(scoreRowMarkup(o));

export const scorePartEl = (o: Parameters<typeof scorePartMarkup>[0]): Element =>
  kitEl(scorePartMarkup(o));

export const ingredientEl = (o: Parameters<typeof ingredientMarkup>[0]): Element =>
  kitEl(ingredientMarkup(o));

export const photoHeroEl = (o: {
  src?: string; alt?: string; pad?: 14 | 18; stamp?: string; scan?: boolean;
  callouts?: readonly HeroCallout[];
}): Element => kitEl(photoHeroMarkup(o));

/** The aspect a hero frame takes once the photo's size is known (#3297): the photo's own ratio,
 *  never below the surface's designed `floor` — a landscape photo shows wide and whole, a
 *  portrait keeps the designed frame — while the screen's `max-height` caps anything taller.
 *  The app's `photoFitHeight` is the same rule in points. */
export const heroAspect = (naturalWidth: number, naturalHeight: number, floor = 0): number =>
  naturalWidth > 0 && naturalHeight > 0 ? Math.max(floor, naturalWidth / naturalHeight) : floor;

/** Fit a hero frame to its photo: set `aspect-ratio` from the loaded image's natural size. */
export const fitHero = (hero: HTMLElement, img: HTMLImageElement, floor = 0): void => {
  const fit = () => {
    const a = heroAspect(img.naturalWidth, img.naturalHeight, floor);
    if (a > 0) hero.style.aspectRatio = `${a}`;
  };
  if (img.complete && img.naturalWidth > 0) fit();
  else img.addEventListener("load", fit, { once: true });
};

export const estimateChartEl = (
  direction: Parameters<typeof estimateChartSvg>[0],
  labels: Parameters<typeof estimateChartSvg>[1],
): Element => kitEl(estimateChartSvg(direction, labels));

export const twoWayChartEl = (labels: Parameters<typeof twoWayChartSvg>[0]): Element =>
  kitEl(twoWayChartSvg(labels));

export const weightChartEl = (
  points: Parameters<typeof weightChartSvg>[0],
  labels: Parameters<typeof weightChartSvg>[1],
  target?: Parameters<typeof weightChartSvg>[2],
): Element => kitEl(weightChartSvg(points, labels, target));

export const weekBarsEl = (
  days: Parameters<typeof weekBarsSvg>[0],
  planKcal: number,
  o: Parameters<typeof weekBarsSvg>[2],
): Element => kitEl(weekBarsSvg(days, planKcal, o));

export const ctaEl = (o: Parameters<typeof ctaMarkup>[0]): Element => kitEl(ctaMarkup(o));

export const optionRowEl = (o: Parameters<typeof optionRowMarkup>[0]): Element =>
  kitEl(optionRowMarkup(o));

export const gabieAvatarEl = (): Element => kitEl(gabieAvatarMarkup());

let marks = 0;

/** The app icon as an element: the one way this app draws the mark (the top bar's wordmark, the
    coach's slot). Each element gets a fresh id scope, because the mark's gradients and clip are
    found by id and `url(#id)` takes the FIRST in the document: copies sharing ids would all paint
    from one, and none at all once that one is hidden (calodex_app#4908). Parsed as SVG, not through
    `kitEl`: the art is a string of ours with nothing to escape, and the element keeps its SVG
    namespace. */
export const eaitMarkEl = (opts: { size?: number; class?: string } = {}): Element =>
  new DOMParser().parseFromString(brandSvg("eait", { ...opts, scope: `m${++marks}` }), "image/svg+xml").documentElement;

/** The coach's mark in the thread (#2813): the app icon at 28. */
export const eaitIconEl = (): Element => eaitMarkEl({ size: 28, class: "eait" });

export const gabieNameEl = (name: string): Element => kitEl(gabieNameMarkup(name));

// ── The ones that carry data ─────────────────────────────────────────────────────────────────

/**
 * The seven-day strip. `when` on each row is the server's; `onPick` gets the tapped date off
 * `data-date` — one delegated listener rather than one per cell.
 */
export function weekStripEl(
  days: readonly WeekDayRow[],
  onPick?: (date: string) => void,
  now?: string,
): Element {
  const el_ = kitEl(weekStripMarkup(days, lang, now));
  if (onPick !== undefined) {
    el_.addEventListener("click", (e) => {
      const cell = (e.target as Element | null)?.closest?.("[data-date]");
      const date = cell?.getAttribute("data-date");
      if (date) onPick(date);
    });
  }
  return el_;
}

/**
 * The row's verdict words — the server-sent inline line, never composed here (the bundle holds no
 * i18n catalog). One entry, the joined words at the day's worst tone — the row form the boards
 * draw ("13:05 · calories high · saturated fat high"); the pills a card shows are `verdictLabels`.
 */
export function verdictRow(meal: MealRecord): { tone: VerdictTone; words: string }[] {
  const words = meal.verdictInline;
  if (words === undefined || words === "") return [];
  const bad = (meal.verdictLabels ?? []).some((v) => v.tone === "bad");
  return [{ tone: bad ? "bad" : "warn", words }];
}

/**
 * A MealRecord as the diary's `.meal` row: first-two-items name (shell.ts's `names`, the same
 * words a chat line uses), formatted time, the row's verdict words only when not on plan (the
 * shared builder's filter), macro chips and kcal — the same row on every day (F: the past-day
 * boards carry the grams too).
 * `photo.src` is resolved by the screen — a blob object URL off the bearer fetch.
 */
export function mealRowEl(
  meal: MealRecord,
  o: { time: string; photo?: { src: string; alt?: string } | null; note?: string; href?: string },
): Element {
  const spec: MealRowSpec = {
    id: meal.id,
    name: names(meal.items),
    time: o.time,
    kcal: meal.kcal,
    grams: { protein: meal.protein_g, carbs: meal.carbs_g, fat: meal.fat_g },
    verdicts: verdictRow(meal),
    photo: o.photo ?? null,
    ...(o.note !== undefined ? { note: o.note } : {}),
    ...(o.href !== undefined ? { href: o.href } : {}),
  };
  return kitEl(mealRowMarkup(spec, lang));
}

/**
 * The plans, parsed (#263): `payPlans`'s markup off the profile's `WebPaywall` — every price and
 * every checkout link already formatted and filled by the server — plus `picked()`, the checked
 * row's plan. The first-meal offer and `#/pay`'s host-sells-nothing fallback draw it;
 * `/start`'s offer interpolates the same markup server-side, where the checked radio submits
 * as `?plan=`. (`#/pay`'s own sheet draws its side-by-side pair itself — web/pay-plans.)
 * Returns null where the host sells nothing.
 */
export function payPlansEl(w: WebPaywall, label: string): {
  group: HTMLElement;
  picked: () => { value: "yearly" | "monthly"; plan: PaywallPlan | YearlyPlan } | null;
} | null {
  const pay = payCopyFor(lang);
  const rows: PayPlanRow[] = [];
  if (w.yearly !== null) rows.push({
    value: "yearly", name: pay.planYearly,
    badge: w.yearly.trialDays > 0 ? fill(pay.trialBadge, { days: String(w.yearly.trialDays) }) : null,
    line: fill(pay.pricePerYear, { price: w.yearly.price }),
    price: fill(pay.pricePerMonth, { price: w.yearly.pricePerMonth }),
    checked: true,
  });
  if (w.monthly !== null) rows.push({
    value: "monthly", name: pay.planMonthly,
    badge: w.monthly.trialDays > 0 ? fill(pay.trialBadge, { days: String(w.monthly.trialDays) }) : null,
    price: fill(pay.pricePerMonth, { price: w.monthly.price }),
  });
  if (rows.length === 0) return null;
  const group = kitEl(payPlansMarkup(rows, label)) as HTMLElement;
  return {
    group,
    picked: () => {
      const sel = group.querySelector<HTMLInputElement>("input[name=plan]:checked")?.value;
      if (sel === "monthly" && w.monthly !== null) return { value: "monthly", plan: w.monthly };
      if (sel === "yearly" && w.yearly !== null) return { value: "yearly", plan: w.yearly };
      return null;
    },
  };
}
