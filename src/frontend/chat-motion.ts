// Chat's motion and its two small drawings: what moved slides from where it was, her words fly out of
// the field, the ticks, and where a bubble's menu stands. Every number is `shared/ui/chat.ts`'s.

import { CHAT } from "../shared/ui/chat.ts";
import type { Tick } from "../shared/ticks.ts";

const M = CHAT.motion;
const EASE = `cubic-bezier(${M.send.curve.join(",")})`;
const still = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;
const SLIDE = { duration: M.send.ms, easing: EASE };

/** Where every keyed row stands now, to move it from there after the thread is redrawn. */
export const rowTops = (list: Element | null): Map<string, number> => new Map(
  [...list?.querySelectorAll<HTMLElement>(":scope > li[data-key]") ?? []].map((li) => [li.dataset.key!, li.getBoundingClientRect().top]),
);

/** A row that was on screen slides from where it stood. */
export function slide(li: HTMLElement, from: number): void {
  const d = from - li.getBoundingClientRect().top;
  if (d !== 0 && !still()) li.animate([{ transform: `translateY(${d}px)` }, { transform: "none" }], SLIDE);
}

/** When what is now in flight lands: what arrives before then waits for it. */
let landsAt = 0;

/** A row that was not there a moment ago: her words out of the field, anything else from just below. */
export function arrive(li: HTMLElement, from?: DOMRect): void {
  if (still()) { li.animate([{ opacity: 0 }, { opacity: 1 }], M.reducedMs); return; }
  const bubble = li.querySelector<HTMLElement>(":scope > .say > .bub") ?? li;
  if (from === undefined) {
    // One that waits only fades: an offset held below the last row would stretch the scroll height.
    const delay = Math.max(0, landsAt - performance.now());
    bubble.animate([{ opacity: 0, transform: delay > 0 ? "none" : "translateY(16px)" }, { opacity: 1, transform: "none" }],
      { ...SLIDE, delay, fill: "backwards" });
    return;
  }
  landsAt = performance.now() + M.send.ms;
  const to = bubble.getBoundingClientRect();
  const sx = Math.min(from.width / to.width, M.send.startScaleMax);
  const sy = Math.min(from.height / to.height, 1);
  bubble.animate([
    { opacity: M.send.startOpacity, transformOrigin: "100% 100%", transform: `translate(${from.right - to.right}px,${from.bottom - to.bottom}px) scale(${sx},${sy})` },
    { opacity: 1, transformOrigin: "100% 100%", transform: "none" },
  ], SLIDE);
}

/** The tray's photos fly into the bubble's cells, one after another; each cell shows as its own lands. */
export function fly(tiles: readonly { img: HTMLImageElement; from: DOMRect }[], cells: readonly Element[]): void {
  if (still()) return;
  tiles.forEach(({ img, from }, i) => {
    const cell = cells[i];
    if (cell === undefined) return;
    const to = cell.getBoundingClientRect();
    const timing = { duration: M.thumbMs, delay: i * M.thumbStaggerMs };
    const ghost = img.cloneNode() as HTMLImageElement;
    ghost.alt = "";
    ghost.className = "flying";
    Object.assign(ghost.style, { left: `${to.left}px`, top: `${to.top}px`, width: `${to.width}px`, height: `${to.height}px` });
    document.body.append(ghost);
    cell.animate([{ opacity: 0 }, { opacity: 0 }], timing.delay + timing.duration);
    landsAt = Math.max(landsAt, performance.now() + timing.delay + timing.duration);
    void ghost.animate([
      { transform: `translate(${from.left - to.left}px,${from.top - to.top}px) scale(${from.width / to.width},${from.height / to.height})` },
      { transform: "none" },
    ], { ...timing, easing: EASE, fill: "backwards" }).finished.finally(() => ghost.remove());
  });
}

/** The thread's end by its layout: a row still on its way stretches `scrollHeight` past it. */
export function toEnd(list: HTMLElement): void {
  const last = list.lastElementChild as HTMLElement | null;
  if (last === null) return;
  const top = last.offsetTop - (last.offsetParent === list ? 0 : list.offsetTop);
  const under = parseFloat(getComputedStyle(last).marginBottom) + parseFloat(getComputedStyle(list).paddingBottom);
  list.scrollTop = top + last.offsetHeight + under - list.clientHeight;
}

/** A file that will not go rises with the others, shakes once and leaves (the board's timings). */
export async function turnAway(node: HTMLElement): Promise<void> {
  const out = { duration: M.thumbMs, fill: "forwards" as const };
  await new Promise((r) => setTimeout(r, 400));
  if (!still()) node.animate([0, -7, 6, -4, 0].map((x) => ({ transform: `translateX(${x}px)` })), M.shakeMs);
  await new Promise((r) => setTimeout(r, 600));
  await node.animate([{ opacity: 1 }, { opacity: 0, transform: still() ? "none" : "scale(.6)" }], out).finished.catch(() => {});
}

/** A thumbnail comes into the tray. */
export function pop(node: Element): void {
  if (!still()) node.animate([{ transform: "scale(.6)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: M.thumbMs, easing: EASE });
}

/** A meal's figures rise into its bubble, one line after another. */
export function stagger(card: Element): void {
  if (still()) return;
  [...card.children].forEach((row, i) => row.animate(
    [{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }],
    { duration: M.cardMs, delay: i * M.cardStaggerMs, easing: EASE, fill: "backwards" },
  ));
}

export function popTick(node: Element): void {
  if (!still()) node.animate([{ transform: "scale(.4)", opacity: 0 }, { transform: "none", opacity: 1 }], M.tickMs);
}

const SVG = "http://www.w3.org/2000/svg";
const DRAWN: Record<Exclude<Tick, "failed">, { box: string; width: number; height: number; d: string }> = {
  sending: { box: "0 0 12 12", width: 11, height: 11, d: "M6 1.2a4.8 4.8 0 1 0 .01 0zM6 3.3V6l2 1.2" },
  sent: { box: "0 0 18 12", width: 16, height: 11, d: "M4 6.5l3.5 4L15 2" },
  delivered: { box: "0 0 18 12", width: 16, height: 11, d: "M1 6.5l3.5 4L12 2M8.5 9l1.5 1.5L17 2" },
};

/** The clock or the ticks. `label` names it for a reader who cannot see it; without one it is decoration. */
export function tickEl(state: Exclude<Tick, "failed">, label?: string): SVGSVGElement {
  const drawn = DRAWN[state];
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "tick");
  svg.setAttribute("viewBox", drawn.box);
  svg.setAttribute("width", String(drawn.width));
  svg.setAttribute("height", String(drawn.height));
  svg.dataset.tick = state;
  if (label === undefined) svg.setAttribute("aria-hidden", "true");
  else { svg.setAttribute("role", "img"); svg.setAttribute("aria-label", label); }
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("d", drawn.d);
  svg.append(path);
  return svg;
}

/** From the middle width up a menu opens at the pointer; below it the CSS makes it a bottom sheet. */
export const atPointer = (): boolean => matchMedia(`(min-width: ${CHAT.layouts.mid.from}px)`).matches;

/** An open popover, moved to the pointer and kept inside the window. */
export function placeMenu(menu: HTMLElement, x: number, y: number): void {
  if (!atPointer()) { menu.style.left = ""; menu.style.top = ""; return; }
  const room = 8;
  menu.style.left = `${Math.max(room, Math.min(x, innerWidth - menu.offsetWidth - room))}px`;
  menu.style.top = `${Math.max(room, Math.min(y, innerHeight - menu.offsetHeight - room))}px`;
}

/**
 * Close a bubble's menu on a press outside it or on Escape. The menu is a `manual` popover: an `auto`
 * one is closed by the release of the very press that opened it.
 */
export function dismissable(menu: HTMLElement): void {
  let open: AbortController | null = null;
  menu.setAttribute("popover", "manual");
  const items = (): HTMLButtonElement[] => [...menu.querySelectorAll("button")].filter((b) => b.getClientRects().length > 0);
  // `beforetoggle` runs with the press itself, `toggle` some time later: a quick Escape would miss the
  // listeners, or a menu already closed would still take it.
  menu.addEventListener("beforetoggle", (e) => {
    open?.abort();
    open = null;
    if ((e as ToggleEvent).newState !== "open") return;
    open = new AbortController();
    const { signal } = open;
    // Keyboard: the menu takes focus, the arrows move in it, and closing gives focus back.
    const back = document.activeElement as HTMLElement | null;
    signal.addEventListener("abort", () => {
      if (menu.contains(document.activeElement) || document.activeElement === document.body) back?.focus();
    });
    menu.addEventListener("keydown", (key) => {
      if (key.key !== "ArrowDown" && key.key !== "ArrowUp") return;
      key.preventDefault();
      const all = items();
      const at = all.indexOf(document.activeElement as HTMLButtonElement);
      all[(at + (key.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
    }, { signal });
    document.addEventListener("pointerdown", (press) => {
      // By place, not by target: a press on the sheet's backdrop reports the menu itself.
      const box = menu.getBoundingClientRect();
      const inside = press.clientX >= box.left && press.clientX <= box.right && press.clientY >= box.top && press.clientY <= box.bottom;
      // The "!" toggles it by itself.
      if (!inside && !(press.target as Element).closest(".bang")) menu.hidePopover();
    }, { signal, capture: true });
    document.addEventListener("keydown", (key) => { if (key.key === "Escape") { key.preventDefault(); menu.hidePopover(); } }, { signal });
    addEventListener("hashchange", () => menu.hidePopover(), { signal });
  });
  // The first item can take the focus only once the menu is drawn.
  menu.addEventListener("toggle", (e) => { if ((e as ToggleEvent).newState === "open") items()[0]?.focus(); });
}

const HOLD_MS = 450;

/** A right click, or a finger held still, where the browser would have opened its own menu. */
export function onMenu(node: HTMLElement, open: (x: number, y: number) => void): void {
  let held: ReturnType<typeof setTimeout> | undefined;
  const drop = (): void => { clearTimeout(held); held = undefined; };
  let opened = 0;
  let from = { x: 0, y: 0 };
  const once = (x: number, y: number): void => {
    // Android raises `contextmenu` for the same held finger the timer counts.
    if (performance.now() - opened < HOLD_MS) return;
    opened = performance.now();
    open(x, y);
  };
  node.addEventListener("contextmenu", (e) => { e.preventDefault(); drop(); once(e.clientX, e.clientY); });
  node.addEventListener("pointerdown", (e) => {
    opened = 0; // a new press is a new ask: only the second event of one press is dropped
    if (e.pointerType !== "touch" || (e.target as Element).closest("button, a")) return;
    const { clientX, clientY } = e;
    from = { x: clientX, y: clientY };
    held = setTimeout(() => once(clientX, clientY), HOLD_MS);
  });
  for (const over of ["pointerup", "pointercancel", "pointerleave"]) node.addEventListener(over, drop);
  // From where the finger came down: a slow drag moves little at each step and is still a drag.
  node.addEventListener("pointermove", (e) => { if (Math.abs(e.clientX - from.x) + Math.abs(e.clientY - from.y) > 6) drop(); });
}

/** A finger pulls a bubble left; let go past the mark and it is taken. */
export function onSwipe(node: HTMLElement, take: () => void): void {
  let from: { x: number; y: number; id: number } | null = null;
  let dx = 0;
  // The arrow stays where the bubble stood and comes into view as the bubble leaves it.
  const arrow = document.createElement("span");
  arrow.className = "pulled";
  arrow.setAttribute("aria-hidden", "true");
  const icon = document.createElement("i");
  icon.className = "ico i-reply";
  arrow.append(icon);
  node.addEventListener("pointerdown", (e) => {
    dx = 0;
    from = e.pointerType !== "touch" || (e.target as Element).closest("button, a") ? null : { x: e.clientX, y: e.clientY, id: e.pointerId };
  });
  node.addEventListener("pointermove", (e) => {
    if (from === null || e.pointerId !== from.id) return;
    const x = e.clientX - from.x;
    // Sideways before anything else, or it is the list being scrolled.
    if (dx === 0 && (x > -8 || Math.abs(x) < Math.abs(e.clientY - from.y))) return;
    dx = Math.max(Math.min(x, -1), -M.swipeDistance - 16);
    node.style.transform = `translateX(${dx}px)`;
    if (!arrow.isConnected) node.append(arrow);
    arrow.style.translate = `${-dx}px -50%`;
    arrow.style.opacity = String(Math.min(1, -dx / M.swipeDistance));
  });
  const end = (e: PointerEvent): void => {
    if (from === null || e.pointerId !== from.id) return;
    from = null;
    if (dx === 0) return;
    node.style.transform = "";
    arrow.remove();
    if (!still()) node.animate([{ transform: `translateX(${dx}px)` }, { transform: "none" }], { duration: M.swipeReturnMs, easing: EASE });
    if (e.type === "pointerup" && dx <= -M.swipeDistance) take();
  };
  node.addEventListener("pointerup", end);
  node.addEventListener("pointercancel", end);
}
