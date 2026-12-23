// Progress's own styles — the two-column board, the weight card's segmented range, the goal bar,
// the week and streak cards and the BMI bar (web/progress.html; W8 #95).
//
// Everything is scoped under `.prog` so the shell's primitives and the kit's `.pgraph`/`card`
// styles keep meaning what they mean elsewhere — `.lab` is the shell's uppercase board label,
// and the cards inside the columns take their spacing from `.wcol`'s gap rather than `.card`'s
// own margin.

export const progressCss = `
/* The board's shape: two even columns 24px apart inside a 1000px wmain, one column under 761px. */
.wmain:has(.prog) { max-width: 1000px; }
.prog { display: grid; grid-template-columns: 1fr 1fr; gap: 24px; }
.prog .card { margin-bottom: 0; padding: 16px; }
@media (max-width: 760px) { .prog { grid-template-columns: 1fr; } }

/* The cards' shared words, scoped — the labels are the shell's own uppercase .lab (#174: the
   board's ARE uppercase), and the figures/notes the cards set. */
.prog .row { display: flex; align-items: center; gap: 8px; }
.prog .between { justify-content: space-between; }
.prog .m { color: var(--muted); }
.prog .t12 { font-size: 12px; }
.prog .d { font-weight: 700; letter-spacing: -.02em; line-height: 1.1; }
.prog .d28 { font-size: 28px; }
.prog .est { font-size: 12px; color: var(--muted); }

/* The big figure line: the number in the display weight, the unit (and "· date") quiet beside it. */
.prog .ags { margin-top: 10px; }
.prog .d22 { font-size: 22px; }
.prog .aglg { gap: 14px; margin-top: 8px; }
.prog .aglg .row { gap: 5px; }
.prog .aglg i { width: 8px; height: 8px; border-radius: 2px; display: inline-block; }
.prog .ecols { gap: 8px; margin-top: 10px; align-items: flex-start; }
.prog .ecol { flex: 1; }
.prog .eask { margin: 12px 0 0; }
.prog .wnum { margin-top: 6px; }
.prog .wnum .uw { color: var(--muted); font-weight: 600; }
.prog .wchart { margin-top: 8px; }
.prog svg.pgraph { display: block; }

/* The range chips — the board's .seg: a quiet pill row on the paper ground. .card button's
   house rule hands every button a 44px pill; the chips are small controls, so the rule is
   answered back, scoped. */
/* Radius takes the board's 10px; the ground stays --bg — on the board's --hair the muted chip
   text measures 4.02:1, under the axe gate's 4.5 (#174). */
.prog .seg { display: flex; gap: 2px; background: var(--bg); border-radius: 10px; padding: 3px; }
.prog .seg button { flex: 1; border: 0; background: none; border-radius: 8px; font: inherit;
  font-size: 13px; font-weight: 600; color: var(--muted); padding: 7px 10px; min-height: 0; margin: 0;
  white-space: nowrap; cursor: pointer; }
.prog .seg button.on { background: var(--surface); color: var(--ink);
  box-shadow: 0 1px 2px color-mix(in srgb, var(--ink) 8%, transparent); }

/* The card's quiet accent action — "Log weight" and the empty states' invitations all open the
   inline weigh-in. The button form answers back .card button's 44px pill, scoped. */
.prog .plink { display: inline-block; margin-top: 10px; color: var(--accent); font-size: 13px;
  font-weight: 600; text-decoration: none; }
.prog .card button.plink { border: 0; background: none; padding: 0; min-height: 0;
  border-radius: 0; font: inherit; font-size: 13px; font-weight: 600; cursor: pointer;
  color: var(--accent); }
.prog .plink:hover { text-decoration: underline; }
.prog .wempty { margin: 10px 0 0; font-size: 12px; color: var(--muted); overflow-wrap: anywhere; }

/* The goal bar — the board's .bar drawn as a native progress (the share is a VALUE, never a
   style: the nonce policy allows attributes, it refuses inline style). */
.prog progress.gbar { display: block; width: 100%; height: 8px; margin: 12px 0 8px;
  appearance: none; border: 0; border-radius: 4px; overflow: hidden; background: var(--hair); }
.prog progress.gbar::-webkit-progress-bar { background: transparent; }
.prog progress.gbar::-webkit-progress-value { background: var(--accent); border-radius: 4px; }
.prog progress.gbar::-moz-progress-bar { background: var(--accent); border-radius: 4px; }
.prog .gline { font-weight: 600; }

/* The streak dots — a logged day is the accent disc with the shared check; an unlogged one is
   the hairline ring. The weekday letter sits under each, weekdayLetters's own. */
.prog .stk { margin-top: 12px; }
.prog .sd { display: flex; flex-direction: column; align-items: center; gap: 5px; }
.prog .sd .sdl { font-size: 12px; color: var(--muted); }
.prog .sdot { width: 30px; height: 30px; border-radius: 50%; display: inline-flex;
  align-items: center; justify-content: center; font-style: normal; }
.prog .sdot:not(.on) { box-shadow: inset 0 0 0 1px var(--line); }
.prog .sdot.on { background: var(--accent); }
.prog .sdot.on .ico { width: 16px; height: 16px; color: var(--accent-ink); }

/* The BMI card — the "?" button, the four-segment bar (the segment rects are one svg, so the
   tick's position is a NUMBER in an attribute, not a style the CSP would refuse) and the
   numbered labels, the current band picked out in ink. */
.prog .bmihelp { min-height: 0; padding: 0; margin: 0; border: 0; background: none;
  color: var(--muted); cursor: pointer; width: 28px; height: 28px; border-radius: 50%;
  display: inline-flex; align-items: center; justify-content: center; }
.prog .bmihelp .ico { width: 18px; height: 18px; }
/* The board's .bmi — four 8 px segments, outer corners rounded, the active band on --line, and
   an 18 px tick riding 5 px above the bar; the labels sit centred under their own segment. */
.prog .bmi { position: relative; display: flex; gap: 3px; margin-top: 14px; }
.prog .bmi i { flex: 1; height: 8px; background: var(--hair); }
.prog .bmi i:first-child { border-radius: 4px 0 0 4px; }
.prog .bmi i:last-child { border-radius: 0 4px 4px 0; }
.prog .bmi i.on { background: var(--line); }
.prog .bmi b { position: absolute; top: -5px; width: 3px; height: 18px; margin-left: -1.5px;
  border-radius: 2px; background: var(--ink); }
.prog .bmil { display: grid; grid-template-columns: repeat(4, 1fr); margin-top: 8px; }
.prog .bmil span { font-size: 12px; color: var(--muted); text-align: center;
  font-variant-numeric: tabular-nums; }
.prog .bmil span.on { color: var(--ink); font-weight: 600; }
.prog .bmis { margin-top: 10px; }
/* The explainer opens as the inset note the board draws — hairline-tinted card, not loose text. */
.prog .bmix { margin-top: 8px; background: var(--hair); border-radius: 12px; padding: 10px 12px; }

/* The five cards rise in the board's stagger — the delays are custom properties on classes,
   because the nonce policy has no room for a style= attribute. */
.prog .rc-0 { --d: 0s; }
.prog .rc-1 { --d: .06s; }
.prog .rc-2 { --d: .12s; }
.prog .rc-3 { --d: .18s; }
.prog .rc-4 { --d: .24s; }

/* Weight changes (#891): one quiet row per window, hairline between, no colour on the figures. */
.prog .wch { padding: 9px 0; font-size: 15px; }
.prog .wch + .wch { border-top: 1px solid var(--hair); }
.prog .wih-link { display: flex; align-items: center; min-height: 44px; color: var(--accent); font-weight: 600; font-size: 14px; text-decoration: none; }

/* All weigh-ins (#891): the date and its source left, the kg right; the user's own rows correct on a tap and delete. */
.wih .mtop { display: flex; align-items: center; gap: 8px; }
.wih .wihl { padding: 0; margin-top: 18px; overflow: hidden; }
.wih .wihr { gap: 10px; padding: 12px 16px; align-items: center; }
.wih .wihr + .wihr { border-top: 1px solid var(--hair); }
.wih .wihw { flex: 1; font-size: 15px; }
.wih .wihk { font-weight: 600; font-size: 15px; background: none; border: 0; color: inherit; cursor: pointer; }
.wih .wihi { width: 120px; font-size: 15px; text-align: right; }
.wih .wihd { background: none; border: 0; color: var(--bad); font-weight: 600; cursor: pointer; min-height: 44px; }
.wih .wihe { padding: 60px 24px; text-align: center; }
`;
