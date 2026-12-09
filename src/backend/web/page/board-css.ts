// The onboarding boards' stylesheet — `product/design/pro/pro.css` ported for the pages W2 owns.
//
// SCOPE: every selector hangs under `main.ob` (the pages `question`/`frontDoor`/`stopped` ask
// `shell` for). The surfaces W3 and later still draw from the stylesheet above this one — `.card`,
// `.row`, `.lab` — so nothing here lands unscoped and nothing old is rewritten in place. The token
// values themselves are never retyped: `lightVars` (palette.ts) is the block, emitted here inside
// `.ob` rather than at `:root`, so the older screens keep reading the root block they know.

import { lightVars } from "@eait/shared/palette";
import { iconCss } from "@eait/shared/ui/icons";

export const BOARD_CSS = `
.ob {
  --wtop: 64px;
  ${lightVars}
  --r-card: 12px; --r-ctl: 10px; --r-cta: 28px;
  --shadow: 0 1px 2px rgb(23 25 28 / .04), 0 8px 24px rgb(23 25 28 / .06);
  display: flex; flex-direction: column; min-height: calc(100svh - var(--cbn)); max-width: none; margin: 0;
  padding: 0; width: 100%; background: var(--bg);
  font-family: var(--sans);
}
.ob * { box-sizing: border-box; }
.ob h1, .ob p, .ob figure { margin: 0; font-size: 15px; font-weight: 400; }
.ob b { font-weight: 700; }
.ob a { color: inherit; text-decoration: none; }
.ob .num, .ob .bign { font-feature-settings: "tnum" 1; }
.ob .m { color: var(--muted); } .ob .f { color: var(--faint); }
.ob .t12 { font-size: 12px; } .ob .t13 { font-size: 13px; }
.ob .d  { font-weight: 700; letter-spacing: -.02em; }
.ob .d17 { font-size: 17px; } .ob .d22 { font-size: 22px; } .ob .d28 { font-size: 28px; }
.ob .d34 { font-size: 34px; } .ob .d52 { font-size: 52px; letter-spacing: -.03em; }
.ob .row { display: flex; align-items: center; gap: 10px; }
.ob .row.between { justify-content: space-between; }
.ob .lab { font-size: 12px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); }
.ob .muted-sub { color: var(--muted); font-size: 15px; line-height: 1.45; }

/* ── the frame ── */
/* The top bar is the app shell's (main.css .wtop): a white bar on the hairline, the app icon
   as the brand mark (DIRECTION §6). */
.ob .wtop { position: relative; display: flex; align-items: center; gap: 28px; height: var(--wtop); padding: 0 40px;
            background: var(--surface); border-bottom: 1px solid var(--hair); }
.ob .brand { display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 17px; letter-spacing: -.02em; }
.ob .appicon { display: block; flex: 0 0 auto; }
.ob .sp { flex: 1; }
/* The boards' own centring: the ~700px column sits centred on every step, not pinned left. */
.ob .wmain { flex: 1; display: flex; width: 100%; margin: 0 auto; }
.ob .wmain.one { justify-content: center; }
/* The question column — the boards' own max-width on wmain one, named (#141). */
.ob .wmain.q { max-width: 720px; }
.ob .wcol.mid { justify-content: center; }
.ob .mt6 { margin-top: 6px; }
.ob .cen { text-align: center; }
.ob .semi { font-weight: 600; }
.ob .wcol { display: flex; flex-direction: column; gap: 18px; width: 100%; min-height: 0; padding: 8px 40px 40px; }
.ob .wcol form { display: flex; flex-direction: column; gap: 18px; flex: 1; min-height: 0; }
.ob .wcol .cta { max-width: 360px; align-self: center; }

/* ── the top row: back arrow + one continuous bar, filling from the place before to this one ── */
.ob .wbar { display: flex; align-items: center; gap: 16px; min-height: 32px; }
.ob .wback { display: inline-grid; place-items: center; width: 32px; height: 32px; margin-left: -6px;
             color: var(--ink); text-decoration: none; border-radius: 50%; flex: none; }
.ob .wback:hover { background: var(--hair); }
.ob .wback .ico { width: 22px; height: 22px; }
.ob .dash { flex: 1; height: 8px; border-radius: 4px; background: var(--accent-tint); overflow: hidden; }
.ob .dash i { display: block; height: 100%; width: var(--to); border-radius: 4px; background: var(--accent);
              animation: k-fill .45s var(--ease) .1s both; }
@keyframes k-fill { from { width: var(--from); } }

/* ── the ask ── */
.ob .say { display: block; }
/* The post-payment screens (country) head with the app icon beside the 34px ask:
   iOS QuestionHead appIcon, 28px. */
.ob .say.sayi { display: flex; align-items: center; gap: 12px; }
.ob .say.sayi .appicon { width: 28px; height: 28px; flex: 0 0 28px; }
.ob .stopcard .say { display: flex; gap: 12px; align-items: flex-start; }
.ob .qsub { margin-top: 14px; font-size: 16px; line-height: 1.4; color: var(--ink); }
/* 8 under the question, as board 08 draws it: the column's 18 less 10. */
.ob .qecho { margin: -10px 0 0; font-size: 15px; color: var(--muted); }
.ob .burnline { align-self: center; text-align: center; margin: 14px 0 0; font-size: 15px; color: var(--muted); }
/* The ask is the iOS question's own 28px, left, under the bar — the wrap falls where the
   phone's falls, not a width the web invented. */
.ob h1.q { font-size: 32px; font-weight: 700; letter-spacing: -.032em; line-height: 1.13; text-wrap: balance; }
/* Continue sits at the foot of the screen, and stays there over a list that scrolls under it. */
.ob .qform > .cta.p:last-child, .ob .igroup > .cta.p:last-child {
  margin-top: auto; position: sticky; bottom: calc(24px + var(--cbn)); z-index: 1; max-width: none; align-self: stretch; }
.ob .notice { color: var(--warn); background: var(--warn-tint); padding: 10px 14px; border-radius: var(--r-ctl);
              font-size: 14px; line-height: 1.45; }

/* ── the primary button / secondary link ── */
.ob .cta { display: flex; align-items: center; justify-content: center; gap: 8px; height: 56px; padding: 0 32px;
           border-radius: var(--r-cta); font-weight: 600; font-size: 16px; border: 0; cursor: pointer;
           font-family: var(--sans); width: 100%; }
.ob .cta.p { background: var(--accent); color: var(--accent-ink); }
.ob .cta.s { background: none; color: var(--ink); height: 44px; }
.ob .cta.p[disabled] { opacity: .45; cursor: default; }

/* ── the unit toggle ── */
.ob .seg { display: flex; line-height: 1.45; background: var(--hair); border-radius: 10px;
           padding: 3px; gap: 2px; width: 150px; align-self: center; }
/* .wcol form stacks and stretches every form for the one-form screens — the toggle is a row
   the size of its two options, so the column rule is taken back where it would apply. */
.ob .wcol .seg { flex-direction: row; flex: none; gap: 2px; }
.ob .seg button { flex: 1; border: 0; margin: 0; padding: 6px 0; border-radius: 8px; font-size: 13px; font-weight: 600;
                  text-align: center; color: var(--muted); background: none; cursor: pointer; font-family: var(--sans); }
.ob .seg button.on { background: var(--surface); color: var(--ink); box-shadow: 0 1px 2px rgba(0,0,0,.08); }

/* ── option rows: the board's full-width list — 68 tall, 20 round, 16 apart (the barrier list,
   under its sub-line, sits 10 apart as optsUnderSub), picked in the accent ── */
.ob .opts { display: flex; flex-direction: column; gap: 16px; }
.ob .opts.tight { gap: 10px; }
.ob .opts.diet { gap: 8px; }
.ob .opts.medical { gap: 8px; }
.ob .opts.medical .opt { min-height: 54px; font-size: 16px; }
.ob .medown { width: 100%; height: 54px; box-sizing: border-box; border-radius: 20px;
  border: 1.5px solid var(--line); background: var(--surface); padding: 0 22px;
  font: 16px var(--sans); color: var(--ink); }
@media (min-width: 721px) {
  .ob .opts.c2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .ob .opts.c4 { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .ob .opts.c4 .opt { flex-direction: column; align-items: flex-start; gap: 8px; padding: 18px; }
  .ob .opts.c4 .opt .n { width: auto; height: auto; flex: none; background: none; font-size: 17px; font-weight: 700; }
  .ob .opts.c4 .opt .ol { flex: none; font-size: 13px; font-weight: 400; color: var(--muted); }
}
.ob .opt { background: var(--surface); border-radius: 20px;
           box-shadow: 0 0 0 1px var(--hair), 0 2px 6px -4px rgba(23,25,28,.12);
           min-height: 68px; padding: 12px 22px; display: flex; align-items: center; gap: 12px; cursor: pointer;
           font-size: 17px; font-weight: 600; color: var(--ink); border: 0; text-align: left;
           font-family: var(--sans); width: 100%; }
.ob .opt input { position: absolute; opacity: 0; pointer-events: none; width: 1px; height: 1px; }
.ob .opt:has(input:checked) { background: var(--accent-tint); box-shadow: 0 0 0 1.5px var(--accent); color: var(--accent); }
.ob .opt:has(input:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
.ob .opt .ol { flex: 1; min-width: 0; }
.ob .opt > .ico { width: 24px; height: 24px; }
.ob .opt small { display: block; font-size: 13px; color: var(--muted); font-weight: 500; margin-top: 2px; }
/* activity's count — the board's 46 badge */
.ob .opt .n { width: 46px; height: 46px; flex: 0 0 46px; border-radius: 13px; display: grid; place-items: center;
              background: var(--bg); font-weight: 700; font-size: 16px; color: var(--ink); }
.ob .opt:has(input:checked) .n { background: #fff; color: var(--accent); }
/* the multi-select box — the iOS the cz-box: a 26px rounded square, ticked on the pick */
.ob .opt .box { margin-left: auto; width: 26px; height: 26px; flex: 0 0 26px; border-radius: 8px;
                box-shadow: inset 0 0 0 2px var(--line); position: relative; }
.ob .opt:has(input:checked) .box { background: var(--accent); box-shadow: none; }
.ob .opt:has(input:checked) .box::after { content: ""; position: absolute; left: 9px; top: 4px; width: 7px; height: 13px;
  border: solid #fff; border-width: 0 2.5px 2.5px 0; transform: rotate(45deg); }
.ob .ico { display: inline-flex; width: 22px; height: 22px; flex: 0 0 auto; }

/* ── the big number + pickers ── */
.ob .bign { font-size: 56px; font-weight: 700; letter-spacing: -.03em; line-height: 1; display: flex;
            align-items: baseline; gap: 6px; justify-content: center; }
.ob .goal-weight-label { display: block; text-align: center; font-size: 15px; color: var(--muted, #6b6b6b); margin-bottom: 2px; }
.ob .live small { display: block; font-size: 13px; font-weight: 600; letter-spacing: 0; line-height: 1.2; color: var(--muted); }
.ob .bign small { font-size: 22px; font-weight: 600; letter-spacing: -.01em; }
.ob .vpick { display: flex; gap: 56px; align-items: center; justify-content: center; }

/* the age wheel (05): a scrollable column, snap-centred — the script drives it, the rows are
   real. The board's band is a filled, rounded strip running edge to edge (the negative margin
   buys the column's own padding back), and the rows shrink and fade by distance — .on is the
   centred value, .o1/.o2 the steps beside it, everything past that the base. */
.ob .ctl[data-ctl="wheel"] { margin-block: auto; }
.ob .wheelbox { position: relative; margin: 0 -40px; }
.ob .wheelbox::after { content: ""; position: absolute; left: 14px; right: 14px; top: 50%; height: 44px;
  transform: translateY(-50%); border-radius: 12px; background: rgb(23 25 28 / .055);
  pointer-events: none; }
.ob .wheel { height: 308px; width: 220px; margin: 0 auto; overflow-y: auto; scroll-snap-type: y mandatory;
  padding: 132px 0; box-sizing: border-box;
  -webkit-mask: linear-gradient(transparent, #000 22%, #000 78%, transparent);
  mask: linear-gradient(transparent, #000 22%, #000 78%, transparent);
             scrollbar-width: none; -webkit-mask-image: linear-gradient(180deg, transparent, #000 38px, #000 calc(100% - 38px), transparent);
             mask-image: linear-gradient(180deg, transparent, #000 38px, #000 calc(100% - 38px), transparent); }
.ob .wheel::-webkit-scrollbar { display: none; }
.ob .wheel .wr { height: 44px; display: flex; align-items: center; justify-content: center;
                 scroll-snap-align: center; font-size: 12px; font-weight: 600; color: var(--faint); opacity: .3;
                 font-variant-numeric: tabular-nums; }
.ob .wheel .wr.o1 { font-size: 19px; opacity: .75; }
.ob .wheel .wr.o2 { font-size: 16px; opacity: .55; }
.ob .wheel .wr.on { font-size: 18px; font-weight: 400; color: var(--ink); opacity: 1; }

/* the vertical ruler (height) */
.ob .vruler { width: 88px; height: 380px; position: relative;
              -webkit-mask-image: linear-gradient(180deg, transparent, #000 60px, #000 calc(100% - 60px), transparent);
              mask-image: linear-gradient(180deg, transparent, #000 60px, #000 calc(100% - 60px), transparent);
              touch-action: none; cursor: ns-resize; }
.ob .vruler .now { position: absolute; left: 0; right: 0; top: 50%; height: 2px; background: var(--accent);
                   transform: translateY(-1px); }
.ob .vruler .now::before { content: ""; position: absolute; left: -2px; top: -5px; width: 12px; height: 12px;
                           border-radius: 50%; background: var(--accent); }
.ob .vruler .lbl { position: absolute; right: 48px; top: 50%; transform: translateY(-50%); font-size: 13px;
                   font-weight: 500; color: var(--muted); }

/* the horizontal ruler (weight, target) */
.ob .ruler { height: 72px; position: relative; width: 100%; max-width: 630px; margin: 22px auto 0;
             -webkit-mask-image: linear-gradient(90deg, transparent, #000 60px, #000 calc(100% - 60px), transparent);
             mask-image: linear-gradient(90deg, transparent, #000 60px, #000 calc(100% - 60px), transparent);
             touch-action: pan-y; cursor: ew-resize; }
.ob .ruler .now { position: absolute; left: 50%; top: 0; width: 2px; height: 100%; background: var(--accent);
                  transform: translateX(-1px); }
.ob .ruler .now::before { content: ""; position: absolute; left: -5px; top: -2px; width: 12px; height: 12px;
                          border-radius: 50%; background: var(--accent); }
.ob .ruler .lbl { position: absolute; bottom: 26px; transform: translateX(-50%); font-size: 12px;
                  font-weight: 500; color: var(--muted); white-space: nowrap; }
/* #1201 — .lo/.mg/.hi position by computed box (left is the box's own edge): the
 * transforms and mark-side paddings the alignment used to live in are the
 * script's mbox now, so the classes carry only the look. */
/* The refused zone is NEUTRAL, not red — red is "very high" only (ieat-app#1610): the floor and
   merged labels stay the ruler's muted ink, the zone itself the board's faint hatch. */
.ob .ruler .lbl.lo { transform: none; }
/* the floor label's second row, 16px under the band's own. */
.ob .ruler .lbl.lo.r2 { bottom: 12px; }
/* the merged floor/now label. */
.ob .ruler .lbl.mg { transform: none; }
.ob .ruler .lbl.hi { transform: none; color: var(--ink); font-weight: 600; }
.ob .ruler .tint { position: absolute; left: 0; bottom: 0; height: 18px;
                   background: repeating-linear-gradient(135deg,
                     color-mix(in srgb, var(--faint) 55%, transparent) 0 2px,
                     transparent 2px 8px); pointer-events: none; }

/* the live delta pill under the target ruler — clear of the tick band, not flush on it (#473) */
.ob .live { position: relative; margin: 12px 0 0; background: var(--accent-tint);
            border-radius: var(--r-card); padding: 14px 0; font-size: 28px; font-weight: 700;
            letter-spacing: -.02em; line-height: 1.45; color: var(--ink); text-align: center; }

/* ── pace (10, the CZ board): "From … to …", the computed rate with the cap's pill under it, an
   accent slider with a white pill thumb, the three names under it, and the landing as a card.
   The stops are 96 wide and the track is inset half a stop, so the thumb sits on each name. ── */
.ob .pacesel { margin: auto 0; }
.ob .pecho { font-size: 16px; color: var(--muted); margin-bottom: 8px; }
.ob .pacevarbox { margin-bottom: 30px; }
.ob .pacevar .bign { font-size: 52px; }
.ob .slider { position: relative; height: 8px; background: var(--accent-tint); border-radius: 4px;
              margin: 0; touch-action: pan-y; }
.ob .slider i { position: absolute; left: 0; top: 0; height: 100%; background: var(--accent); border-radius: 4px; }
.ob .slider b { position: absolute; top: 50%; width: 52px; height: 30px; border-radius: 15px;
                background: #fff; box-shadow: 0 1px 6px rgba(23,25,28,.25); transform: translate(-50%, -50%);
                cursor: ew-resize; }
.ob .stops { display: flex; justify-content: space-between; text-align: center; margin-top: 14px;
             font-size: 15px; color: var(--muted); width: 100%; }
.ob .stops > div { width: 96px; cursor: pointer; }
.ob .stops > div.on { color: var(--ink); font-weight: 600; }
.ob .est { color: var(--muted); font-size: 12px; font-weight: 600; display: block; }
.ob .paceres { text-align: center; }
.ob .paceresbox { margin-top: 30px; }
.ob .when { display: inline-block; padding: 14px 26px; border-radius: 18px; background: var(--surface);
            font-size: 16px; font-weight: 700; }
.ob .cap { text-align: center; margin-top: 10px; }
.ob .cap summary { list-style: none; cursor: pointer; display: inline-block; }
.ob .cap summary::-webkit-details-marker { display: none; }
.ob .cap .note { display: inline-block; padding: 5px 14px; border-radius: 14px; background: var(--accent-tint);
                 color: var(--accent); font-size: 14px; font-weight: 600; }
.ob .cap p { max-width: 420px; margin: 8px auto 0; font-size: 13px; color: var(--muted); line-height: 1.45; }

/* the pace screen's swappable halves — one variant per computed pace */
.ob .pacevar, .ob .paceres { display: none; }
.ob .pacevar.on, .ob .paceres.on { display: block; }
.ob .pacesel { display: none; text-align: center; }
.ob.js .pacesel { display: block; }
.ob .pacerows .opt { flex-wrap: wrap; }
.ob .pacerows .opt small { display: block; width: 100%; }
.ob.js .pacerows { display: none; }

/* ── cards & chips (how / ontrack) ── */
/* The interstitials' own frame: the boards pad the top 24 (the wcol's 8 plus this) and centre the
   say + figure + button as ONE group, so the ask travels with the cards (#291). how runs the
   boards' 1080 — the three cards need it; ontrack keeps the question column's 720. */
.ob .wmain.mom { margin: 0 auto; width: 100%; }
.ob .wmain.pastbar .wcol { padding-top: 24px; }
.ob .wmain.wide { max-width: 1080px; }
.ob .igroup { flex: 1; display: flex; flex-direction: column; gap: 24px; min-height: 0; }
.ob .card { background: var(--surface); border-radius: var(--r-card); box-shadow: none; border: 0; padding: 16px; }
.ob .cards { display: grid; gap: 16px; align-items: start; }
.ob .cards.c3 { grid-template-columns: repeat(3, 1fr); }
.ob .cards .card { padding: 14px 14px 12px; display: flex; flex-direction: column; gap: 10px; }
/* The step's head — the badge sits in the card's header row beside its name, never over the
   figure (#291: an absolute badge once covered the verdict it was numbering). */
.ob .chead .n { width: 24px; height: 24px; flex: 0 0 24px; border-radius: 50%;
                background: var(--ink); color: #fff; font-size: 13px; font-weight: 700;
                display: flex; align-items: center; justify-content: center; }
.ob .pict { height: 230px; border-radius: var(--r-ctl); background: #DDD8CE;
            position: relative; overflow: hidden; }
/* The step cards' drawn contents sit in the boards' hairline box (#141). */
.ob .mbox { border-radius: var(--r-ctl); box-shadow: 0 0 0 1px var(--hair); padding: 10px 12px; }
.ob .mbox.chart { padding-bottom: 6px; }
.ob .mimg { width: 44px; height: 44px; flex: 0 0 44px; border-radius: 8px; object-fit: cover; }
.ob .grow { flex: 1; min-width: 0; }
.ob .mname { font-size: 14px; font-weight: 600; }
.ob .mkcal { font-size: 18px; }
.ob .mbox .est { font-size: 12px; font-weight: 600; }
.ob .pgraph { display: block; overflow: visible; }
.ob .pgraph .ink { fill: var(--ink); font-weight: 600; font-size: 11px; }
/* the on-track card (12-cards): the board's own padding, and the tag anchored to the chart so
   it rides just above the axis' right end at any width (the board's bottom:84 card-relative
   is this calc at the board's size) */
.ob .card.rel { position: relative; padding: 24px 28px; }
.ob .chartw { position: relative; }
.ob .tagx.pos { position: absolute; right: 2px; bottom: calc(17.65% + 5px); }
.ob .mom .muted-sub.cen { font-weight: 500; margin: -8px 4px 0; }
.ob .hero { width: 100%; height: 100%; object-fit: cover; display: block; }
.ob .vf { position: absolute; inset: 14% 22%; }
.ob .vf i { position: absolute; width: 22px; height: 22px; border: 3px solid #fff; border-radius: 5px; }
.ob .vf i:nth-child(1) { top: 0; left: 0; border-right: 0; border-bottom: 0; }
.ob .vf i:nth-child(2) { top: 0; right: 0; border-left: 0; border-bottom: 0; }
.ob .vf i:nth-child(3) { bottom: 0; left: 0; border-right: 0; border-top: 0; }
.ob .vf i:nth-child(4) { bottom: 0; right: 0; border-left: 0; border-top: 0; }
.ob .macs { display: flex; gap: 14px; flex-wrap: wrap; font-size: 14px; margin-top: 4px; }
.ob .mac { display: inline-flex; align-items: center; gap: 5px; font-weight: 600;
           font-variant-numeric: tabular-nums; white-space: nowrap; }
/* The verdict — a dot and a line, never a pill; the tone colours the words too (the board's .v). */
.ob .vs { display: flex; gap: 14px; flex-wrap: wrap; margin-top: 8px; }
.ob .v { display: flex; align-items: center; gap: 7px; font-size: 13px; font-weight: 500; color: var(--muted); }
.ob .v::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--accent); flex: 0 0 8px; }
.ob .v.good { color: var(--accent); }
.ob .v.warn { color: var(--warn); } .ob .v.warn::before { background: var(--warn); }
.ob .v.bad { color: var(--bad); } .ob .v.bad::before { background: var(--bad); }
.ob .tagx { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; font-weight: 600;
            color: var(--ink); background: var(--surface); padding: 3px 9px 3px 4px;
            border-radius: 999px; box-shadow: 0 1px 3px rgb(23 25 28 / .16); white-space: nowrap; }
.ob .tagx .appicon { flex: 0 0 auto; }
.ob .pgraph text { fill: var(--muted); font-size: 12px; font-family: var(--sans); }
.ob .pgraph .ln { stroke: var(--accent); stroke-width: 3; fill: none; stroke-linecap: round; }

/* ── the no-script number fields (the boards' rulers need the script; the field is the same answer) ── */
.ob .numalt { display: flex; gap: 10px; align-items: center; justify-content: center; }
.ob .numalt input[type="number"], .ob .numalt input[type="text"] {
  font-family: var(--sans); font-size: 20px; font-weight: 600; color: var(--ink); width: 110px;
  padding: 10px 14px; border-radius: var(--r-ctl); border: 1px solid var(--hair); background: var(--surface);
  text-align: center; }
.ob .numalt .uname { font-size: 13px; color: var(--muted); font-weight: 600; }
.ob .altline { text-align: center; color: var(--muted); font-size: 13px; }

/* the controls the script drives — hidden until it runs, so a blocked script never draws a dead one */
.ob .ctl { display: none; }
.ob.js .ctl { display: block; }
.ob.js .numalt, .ob.js .altline { display: none; }
.ob.js .pacerows { display: none; }
.ob.js .pacesel { display: block; }
.ob .pacesel { display: none; }

/* ── the welcome (00) ── */
/* On a wide viewport the welcome is the phone sheet's own composition, centred
   (kirmalyshev-org/calodex_app#3898): the phone, the copy, the doors under it at the phone's width,
   the phone's height taken from what the viewport has left so nothing is cut off. */
.ob .wcenter { flex: 1; display: flex; align-items: center; justify-content: center; padding: 24px 0; }
.ob .wdemo { display: flex; flex-direction: column; align-items: center; gap: 24px; width: 300px; }
/* 01 (ieat-app#2050): the photo, the viewfinder, the shutter and scan once, then the four chips */
/* The phone is drawn at 290px and zoomed to what the viewport leaves under the header, the cookie banner and
   the doors (222px), so a short viewport gets a smaller phone, never a squatter one: tan(atan2(a, b)) is a/b as a
   plain number. A browser without it draws the phone at full size and the page scrolls. */
.ob .whero { position: relative; width: 290px; aspect-ratio: 9 / 19.5; flex: none;
  zoom: clamp(.45, tan(atan2(100svh - var(--wtop) - var(--cbn, 0px) - 222px, 629px)), 1); border: 10px solid #111; border-radius: 49px; overflow: hidden;
  background: #111; box-shadow: 0 18px 40px -18px rgba(23,25,28,.45); }
.ob .whero .ph { position: absolute; inset: 0; background: url("/start/assets/img/hero.webp") center 48%/cover; animation: k-wzoom 1.1s cubic-bezier(.25,.8,.25,1) both; }
@keyframes k-wzoom { from { transform: scale(1.1); } }
.ob .whero .vf { position: absolute; left: 8%; right: 8%; top: 17%; height: 63%; animation: k-win .35s var(--ease) .15s both; }
@keyframes k-win { from { opacity: 0; transform: scale(1.06); } }
.ob .whero .vf i { position: absolute; width: 34px; height: 34px; border: 4px solid #fff; border-radius: 3px; }
.ob .whero .vf i:nth-child(1) { left: 0; top: 0; border-right: 0; border-bottom: 0; border-top-left-radius: 14px; }
.ob .whero .vf i:nth-child(2) { right: 0; top: 0; border-left: 0; border-bottom: 0; border-top-right-radius: 14px; }
.ob .whero .vf i:nth-child(3) { left: 0; bottom: 0; border-right: 0; border-top: 0; border-bottom-left-radius: 14px; }
.ob .whero .vf i:nth-child(4) { right: 0; bottom: 0; border-left: 0; border-top: 0; border-bottom-right-radius: 14px; }
.ob .whero .sh { position: absolute; left: 50%; top: 84%; width: 64px; height: 64px; margin-left: -32px; border-radius: 50%; background: #fff;
  box-shadow: 0 0 0 5px rgba(255,255,255,.4); opacity: 0; animation: k-wsh 1.1s var(--ease) .45s both; }
@keyframes k-wsh { 0% { opacity: 0; transform: scale(.8); } 25% { opacity: 1; transform: none; } 50% { transform: scale(.82); } 70% { transform: none; opacity: 1; } 100% { opacity: 0; } }
.ob .whero .fl { position: absolute; inset: 0; background: #fff; opacity: 0; animation: k-wfl .45s linear 1.05s both; }
@keyframes k-wfl { 0% { opacity: 0; } 20% { opacity: .85; } 100% { opacity: 0; } }
.ob .whero .sw { position: absolute; left: 0; right: 0; height: 160px; top: -160px; opacity: 0;
  background: linear-gradient(rgba(255,255,255,0), rgba(255,255,255,.55) 50%, rgba(255,255,255,0)); animation: k-wsw .9s linear 1.3s both; }
@keyframes k-wsw { 0% { opacity: 1; top: -160px; } 100% { opacity: 1; top: 100%; } }
.ob .wchip { position: absolute; display: flex; align-items: center; gap: 10px; padding: 8px 14px 8px 8px; border-radius: 16px;
  background: rgba(255,255,255,.88); -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px);
  box-shadow: 0 4px 14px -6px rgba(23,25,28,.3); animation: k-wchip .4s cubic-bezier(.22,1,.36,1) both; animation-delay: var(--d); }
@keyframes k-wchip { from { opacity: 0; transform: scale(.6); } }
.ob .wchip .tile { width: 36px; height: 36px; flex: 0 0 36px; border-radius: 10px; display: grid; place-items: center; color: #17191C; background: #EEEDE9; }
.ob .wchip .tile .ico { width: 20px; height: 20px; }
.ob .wchip .tile.p { color: #D9483F; background: #FBE6E4; }
.ob .wchip .tile.c { color: #D48A1C; background: #FBEFD9; }
.ob .wchip .tile.f { color: #3B7BD4; background: #E3EDFA; }
.ob .wchip span { display: block; font-size: 12px; color: var(--muted); line-height: 1.2; }
.ob .wchip b { display: block; font-size: 19px; font-weight: 700; letter-spacing: -.02em; line-height: 1.15; color: var(--ink); }
.ob .wchip b small { font-size: 12px; font-weight: 600; color: var(--muted); margin-left: 2px; }
.ob .whead { align-self: stretch; display: flex; flex-direction: column; gap: 26px; text-align: center; }
/* the language chip (ieat-app#2050): in the page's top bar where the demo phone frame is shown
   (kirmalyshev-org/calodex_app#3898); on the frameless phone layout it is absolutely positioned
   back over the photo below. Its list is a card under it either way. */
.ob .wherobox { flex: none; }
.ob .wlang { position: relative; z-index: 3; }
.ob .wlang summary { list-style: none; cursor: pointer; display: flex; align-items: center; gap: 6px; padding: 7px 12px;
  border-radius: 18px; background: rgba(255,255,255,.82); -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px);
  font-size: 14px; font-weight: 600; box-shadow: 0 1px 4px rgba(0,0,0,.08); }
.ob .wlang summary::-webkit-details-marker { display: none; }
.ob .wlangs { position: absolute; right: 0; top: calc(100% + 8px); min-width: 220px; padding: 6px; border-radius: 16px;
  background: var(--surface); box-shadow: 0 0 0 1px var(--hair), 0 12px 32px -8px rgba(23,25,28,.25);
  display: flex; flex-direction: column; animation: k-pop .25s var(--ease) both;
  max-height: calc(100vh - 150px); max-height: calc(100dvh - 150px); overflow-y: auto; overscroll-behavior: contain; }
.ob .wlangs button { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border: 0; border-radius: 10px;
  background: none; font: inherit; font-size: 16px; color: var(--ink); text-align: left; cursor: pointer; }
.ob .wlangs button:hover { background: var(--bg); }
.ob .wlangs button[aria-current] { background: var(--accent-tint); color: var(--accent); font-weight: 600; }
.ob .wsub { margin-top: 8px; font-size: 17px; color: var(--muted); }
.ob .whead h1 { font-size: 48px; font-weight: 700; letter-spacing: -.02em; line-height: 1.05; text-wrap: balance; margin: 0; }
/* The two doors stack under the phone, the secondary an outlined button on a wide viewport
   (#747) and a text link on the phone. */
.ob .wctas { display: flex; flex-direction: column; gap: 12px; }
.ob .wctas .cta { width: auto; padding: 0 28px; }
.ob .wctas .cta.s { padding: 0 22px; height: 56px; background: var(--surface); color: var(--ink);
                    box-shadow: 0 0 0 1px var(--line); }
@media (max-width: 940px) {
  /* The phone's door is one green pill and a text link under it — Kirill's outlined
     button (#747) is the desktop ruling only. */
  .ob .wctas .cta.p::after { content: " →"; }
  .ob .wctas .cta.s { background: none; box-shadow: none; height: auto; padding: 10px 4px;
                      color: var(--muted); font-weight: 500; text-decoration: underline; text-underline-offset: 3px; }
  .ob .wcenter { padding: 0; align-items: flex-start; }
  .ob .wdemo { flex-direction: column; gap: 24px; padding: 0 0 32px !important; width: 100%; }
  .ob .wherobox { width: 100%; }
  .ob .wlang { position: absolute; right: 16px; top: calc(var(--wtop) + 16px); }
  .ob .whero { width: 100%; height: min(560px, calc(66.4svh - var(--cbn, 0px))); aspect-ratio: auto; zoom: 1; border: 0; border-radius: 0; box-shadow: none;
    -webkit-mask: linear-gradient(#000 78%, transparent); mask: linear-gradient(#000 78%, transparent); }
  .ob .whead { padding: 0 24px; align-items: stretch; text-align: center; max-width: none; }
  .ob .whead h1 { font-size: 30px; }
  .ob .wctas { flex-direction: column; }
}
@media (prefers-reduced-motion: reduce) { .ob .whero .sh, .ob .whero .fl, .ob .whero .sw { display: none; } }

/* ── the stop (under-16) ── */
.ob .stopcard { max-width: 460px; margin: 0 auto; }

@media (max-width: 720px) {
  .ob { --wtop: 56px; }
  .ob .wtop { padding: 0 20px; }
  .ob .wcol { padding: 4px 20px 28px; }
  .ob .wheelbox { margin: 0 -20px; }
  .ob .wdemo { padding: 0 20px; }
  .ob .cards.c3 { grid-template-columns: 1fr; }
  /* 06 keeps the number beside its ruler on a phone; 07/09 run the ruler edge to edge. */
  .ob .vpick { gap: 28px; }
  .ob .vruler { height: 300px; }
  .ob .ruler { width: auto; margin-inline: -20px; }
}
/* The three beats between the questions: twice, baseline, possible. */
/* 09b possible: the emoji and the headline near the top, the number in the accent, Continue at the foot. */
.ob .pss { flex: 1; display: flex; flex-direction: column; width: 100%; max-width: 520px; margin: 0 auto; }
.ob .ps { padding-top: 88px; text-align: center; }
.ob .ps .e { font-size: 84px; line-height: 1; animation: k-pop .45s var(--ease) .2s both; }
.ob .ps h1 { margin: 28px 0 0; font-size: 34px; font-weight: 700; letter-spacing: -.035em; line-height: 1.15; text-wrap: balance; }
.ob .ps h1 em { font-style: normal; color: var(--accent); }
.ob .pss .cta { margin-top: auto; max-width: none; align-self: stretch; }
@keyframes k-pop { from { opacity: 0; transform: scale(.4); } 70% { transform: scale(1.08); } }
@media (prefers-reduced-motion: reduce) { .ob .ps .e { animation: none; } }
.ob .twice { display: flex; gap: 28px; justify-content: center; margin-top: 28px; }
.ob .twice figure { width: 150px; text-align: center; }
.ob .twice .em { display: block; font-size: 40px; line-height: 1; margin-bottom: 10px; }
.ob .twice .col { height: 230px; border-radius: 22px; background: var(--surface); box-shadow: 0 0 0 1px var(--hair); overflow: hidden; display: flex; align-items: flex-end; }
.ob .twice .bar { width: 100%; border-radius: 22px; display: flex; align-items: center; justify-content: center; }
.ob .twice .a .bar { height: 70px; background: #E3E1DC; }
.ob .twice .b .bar { height: 180px; background: var(--accent); color: #fff; font-size: 40px; font-weight: 700; }
.ob .twice figcaption { margin-top: 14px; font-size: 17px; font-weight: 600; }
.ob .src { margin-top: 16px; font-size: 12px; color: var(--muted); }
/* the baseline card — the iOS 08b board: the figure beside the word, four NEUTRAL segments (the
   band's own one darker), the ink knob sliding in, the four range labels, the band's word. No
   judging colour (polish.md §9), so nothing here is tinted. */
.ob .bmi-c { margin-top: 10px; padding: 22px 20px; }
.ob .bmi-h { display: flex; justify-content: space-between; align-items: baseline; font-size: 17px; font-weight: 600; }
.ob .bmi-h b { font-size: 40px; font-weight: 700; letter-spacing: -.04em; font-variant-numeric: tabular-nums; }
.ob .bmi-b { position: relative; display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; margin-top: 20px; }
.ob .bmi-b i { height: 12px; border-radius: 6px; background: #E4E2DC; }
.ob .bmi-b i.cur { background: #B4B1A8; }
.ob .bmi-k { position: absolute; top: 50%; width: 2px; height: 24px; margin: -12px 0 0 -1px; border-radius: 1px;
             background: var(--ink); box-shadow: 0 0 0 2px var(--surface); animation: bmi-k 1.2s var(--ease) .5s both; }
@keyframes bmi-k { from { left: 0; } }
.ob .bmi-l { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; margin-top: 10px; font-size: 12px;
             color: var(--faint); text-align: center; font-variant-numeric: tabular-nums; }
.ob .bmi-l .cur { color: var(--ink); font-weight: 600; }
.ob .bmi-w { margin-top: 12px; text-align: center; font-size: 14px; font-weight: 600; letter-spacing: .12em; color: var(--faint); }
.ob .bverdict { margin-top: 14px; padding: 14px 18px; border-radius: 16px; background: #FDF1DE; }
.ob .bverdict b { display: block; font-size: 16px; }
.ob .bverdict span { font-size: 14px; color: var(--muted); }
.ob .plc { padding: 18px 22px; }
.ob .plr { display: flex; justify-content: space-between; align-items: baseline; padding: 14px 0; }
.ob .plr span { font-size: 16px; color: var(--muted); }
.ob .plr b { font-size: 26px; color: var(--ink); }
.ob .plr.eat b { color: var(--accent); }
.ob .plg { margin: 0; padding: 6px 0; border-top: 1px dashed var(--line); text-align: right; font-size: 13px; color: var(--muted); }
.ob .plg.care { color: var(--care); }
.ob .plg.up { color: var(--accent); }
.ob .plu { margin: 0; text-align: right; font-size: 13px; color: var(--muted); }
.ob .brow { display: flex; align-items: center; gap: 14px; padding: 14px 18px; margin-top: 14px; }
.ob .brow .bt { width: 44px; height: 44px; border-radius: 12px; background: var(--accent-tint); display: grid; place-items: center; font-size: 22px; }
.ob .brow span:not(.bt) { display: block; font-size: 13px; color: var(--muted); }
.ob .brow b { font-size: 17px; }
/* 16 how — the board's three compact rows */
.ob .hsteps { display: flex; flex-direction: column; gap: 16px; }
.ob .hstep { display: flex; align-items: center; gap: 16px; padding: 16px; border-radius: 20px; background: var(--surface);
             box-shadow: 0 0 0 1px var(--hair), 0 2px 6px -4px rgba(23,25,28,.12); }
.ob .hstep .tl { width: 68px; height: 68px; flex: 0 0 68px; border-radius: 16px; background: var(--accent-tint);
                 display: grid; place-items: center; overflow: hidden; }
.ob .hstep .tl img { width: 100%; height: 100%; object-fit: cover; }
.ob .hstep > div > span { display: block; font-size: 15px; color: var(--muted); }
.ob .hstep b { display: block; margin-top: 2px; font-size: 21px; font-weight: 700; letter-spacing: -.02em; }
.ob .hstep .macs { display: flex; gap: 10px; margin-top: 4px; font-size: 13px; font-weight: 600; }
.ob .hstep .macs .ico { width: 16px; height: 16px; vertical-align: -.25em; }
/* the plan's one-line goal */
.ob .goal { text-align: center; margin-top: 10px; min-height: 1.2em; }
/* the value beats (#4021), the boards' own rules: 10c snap, 11d made for you, 11e the example meal.
   The board sets each block 20-22px under its heading; .igroup's 24px gap is pulled back to that. */
.ob .vb-tpl { margin-top: -2px; display: flex; flex-direction: column; gap: 12px; }
.ob .vb-tpl img { display: block; width: 100%; aspect-ratio: 4 / 3; object-fit: cover; border-radius: 12px; background: var(--surface); }
.ob .vb-tpl p { margin: 0; font-size: 15px; line-height: 21px; color: var(--ink); }
.ob .vb-tpl p.vb-sub { font-weight: 700; }
.ob .vb-tpl ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.ob .vb-tpl li { display: flex; align-items: center; gap: 8px; min-height: 44px; font-size: 15px; line-height: 21px; color: var(--ink); }
.ob .vb-tpl li svg { width: 22px; height: 22px; flex: none; fill: none; stroke: var(--accent); stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
.ob .vb-mfy { margin-top: -2px; display: flex; flex-direction: column; gap: 12px; }
.ob .vb-mfy .vb-c, .ob .vb-ex { border-radius: 18px; background: var(--surface); box-shadow: 0 0 0 1px var(--hair), 0 2px 6px -4px rgba(23,25,28,.12); }
.ob .vb-mfy .vb-c { padding: 16px 18px; }
.ob .vb-mfy .vb-was { font-size: 15px; font-weight: 600; color: var(--ink); }
.ob .vb-mfy .vb-was i { display: block; font-style: normal; font-size: 11px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); margin-bottom: 2px; }
.ob .vb-mfy .vb-now { display: flex; gap: 10px; align-items: flex-start; margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--hair); font-size: 16px; line-height: 22px; color: var(--ink); }
.ob .vb-mfy .vb-now svg { width: 22px; height: 22px; flex: none; margin-top: 1px; fill: none; stroke: var(--accent); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.ob .vb-mfy .vb-now b { color: var(--accent); }
.ob .vb-exw { margin-top: -4px; }
.ob .vb-ex { overflow: hidden; }
.ob .vb-ex img { display: block; width: 100%; height: 170px; object-fit: cover; }
.ob .vb-ex .vb-b { padding: 14px 18px 16px; }
.ob .vb-ex .vb-t { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
.ob .vb-ex .vb-t span { font-size: 17px; font-weight: 700; color: var(--ink); }
.ob .vb-ex .vb-t b { font-size: 24px; color: var(--ink); font-variant-numeric: tabular-nums; white-space: nowrap; }
.ob .vb-ex .vb-t b small { font-size: 13px; font-weight: 500; color: var(--muted); }
.ob .vb-ex .vb-m { display: flex; gap: 8px; margin-top: 10px; }
.ob .vb-ex .vb-m i { flex: 1; font-style: normal; font-size: 13px; color: var(--muted); padding: 6px 8px; border-radius: 10px; background: var(--bg); }
.ob .vb-ex .vb-m i b { display: block; font-size: 15px; color: var(--ink); }
.ob .vb-ex .vb-xi { display: flex; justify-content: space-between; gap: 12px; font-size: 14px; color: var(--ink); padding: 7px 0; border-top: 1px solid var(--hair); }
.ob .vb-ex .vb-xi small { color: var(--muted); }
.ob .vb-ex .vb-xv { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.ob .vb-ex .vb-xv span { font-size: 13px; font-weight: 600; color: var(--warn); background: var(--warn-tint); padding: 5px 10px; border-radius: 999px; }
.ob .vb-exn { margin: 10px 0 0; font-size: 13px; color: var(--muted); text-align: center; }
@media (prefers-reduced-motion: reduce) { .ob .bm-k { animation: none; } }
${iconCss()}
`;
