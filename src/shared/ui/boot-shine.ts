// The shine on the loading screen (calodex_app#5236): light flows over the apple's skin while the
// app opens. Its shapes and timings live here once; the phone draws them with react-native-svg and
// the web with CSS. Coordinates are the app icon's own 1024 viewBox.

export const BOOT_SHINE = {
  viewBox: 1024,
  /** The tile's side on screen, in points: the native launch picture's. */
  size: 180,
  apple: "M512 318C452 268 300 262 236 380C168 506 214 704 318 800C380 857 446 858 512 832C578 858 644 857 706 800C810 704 856 506 788 380C724 262 572 268 512 318Z",
  stem: { d: "M512 330C512 292 520 254 545 212", width: 30 },
  leaves: [
    "M538 262C590 186 680 176 734 208C690 270 610 292 538 262Z",
    "M500 270C458 214 392 204 352 226C386 276 448 292 500 270Z",
  ],
  /** Where the icon draws the fruit: `translate(to) scale(scale) translate(-from)`. */
  fruit: { from: [512, 560], scale: 0.82, to: [512, 540] },
  /** The band is upright in its own axis, turned `angle` degrees about `center`. */
  angle: 24,
  center: [512, 540],
  /** `x` runs `from` → `to`; both ends are off the apple, so a loop starts on the still tile. */
  band: { from: -16, to: 760, width: 260, y: -100, height: 1250 },
  /** The apple's own highlight, swelling once as the band passes. */
  spot: { cx: 396, cy: 450, rx: 120, ry: 150, opacity: 0.9 },
  /** Each gradient as `[offset, opacity]`: across the band, and out from the highlight's middle. */
  bandStops: [[0, 0], [0.5, 0.7], [1, 0]],
  spotStops: [[0, 1], [0.35, 0.7], [1, 0]],
  /** The light itself, and the mask's two values: artwork, the same in both themes. */
  light: "#fff",
  mask: { show: "#fff", hide: "#000" },
  cycleMs: 1200,
  /** The share of a cycle the band travels; it rests for the remainder. */
  sweep: 0.6,
  /** The share of a cycle at which the highlight peaks. */
  spotPeak: 0.25,
  ease: [0.2, 0.5, 0.4, 1],
} as const;

const S = BOOT_SHINE;

export const FRUIT_TRANSFORM = `translate(${S.fruit.to.join(" ")}) scale(${S.fruit.scale}) translate(${-S.fruit.from[0]} ${-S.fruit.from[1]})`;

/** The overlay the web lays over the mark. `scope` keeps its ids apart from another copy's. */
export function bootShineSvg(scope: string): string {
  const stops = (all: readonly (readonly [number, number])[]) =>
    all.map(([at, opacity]) => `<stop offset="${at}" stop-color="${S.light}" stop-opacity="${opacity}"/>`).join("");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" class="boot-shine" viewBox="0 0 ${S.viewBox} ${S.viewBox}" width="${S.size}" height="${S.size}" aria-hidden="true" focusable="false">` +
    `<defs><mask id="${scope}-apple" maskUnits="userSpaceOnUse" x="0" y="0" width="${S.viewBox}" height="${S.viewBox}"><g transform="${FRUIT_TRANSFORM}">` +
    `<path d="${S.apple}" fill="${S.mask.show}"/><path d="${S.stem.d}" fill="none" stroke="${S.mask.hide}" stroke-width="${S.stem.width}" stroke-linecap="round"/>` +
    S.leaves.map((d) => `<path d="${d}" fill="${S.mask.hide}"/>`).join("") +
    `</g></mask><linearGradient id="${scope}-band" x1="0" y1="0" x2="1" y2="0">${stops(S.bandStops)}</linearGradient>` +
    `<radialGradient id="${scope}-spot">${stops(S.spotStops)}</radialGradient></defs>` +
    `<g mask="url(#${scope}-apple)"><g transform="rotate(${S.angle} ${S.center.join(" ")})">` +
    `<rect class="boot-band" x="0" y="${S.band.y}" width="${S.band.width}" height="${S.band.height}" fill="url(#${scope}-band)"/></g>` +
    `<ellipse class="boot-spot" cx="${S.spot.cx}" cy="${S.spot.cy}" rx="${S.spot.rx}" ry="${S.spot.ry}" fill="url(#${scope}-spot)"/></g></svg>`
  );
}

/** The web's loading screen: the tile centred on the page, the shine over it. */
export function bootShineCss(): string {
  const pct = (share: number) => `${Math.round(share * 100)}%`;
  return (
    `#boot{position:fixed;inset:0;display:none;place-items:center;background:var(--bg)}` +
    `html.js #boot{display:grid}#boot>div{display:grid}#boot>div>svg{grid-area:1/1}` +
    `.boot-band{transform:translateX(${S.band.from}px);animation:k-boot-band ${S.cycleMs}ms linear infinite}` +
    `.boot-spot{opacity:0;animation:k-boot-spot ${S.cycleMs}ms linear infinite}` +
    `@keyframes k-boot-band{0%{transform:translateX(${S.band.from}px);animation-timing-function:cubic-bezier(${S.ease.join(",")})}${pct(S.sweep)},100%{transform:translateX(${S.band.to}px)}}` +
    `@keyframes k-boot-spot{0%{opacity:0}${pct(S.spotPeak)}{opacity:${S.spot.opacity}}${pct(S.sweep)},100%{opacity:0}}` +
    `@media (prefers-reduced-motion:reduce){.boot-shine{display:none}}`
  );
}
