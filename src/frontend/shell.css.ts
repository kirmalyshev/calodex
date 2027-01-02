// The shell's own styles — the frame, and the primitives every surface shares.
//
// THE SPLIT (#87): `server/index.ts` keeps ONE `<style>` block, composed of this file's string
// plus each surface's `screens/<surface>.css.ts`, so the redesign's W-packages own their surface's
// styles the way they own its screen — and never queue on one stylesheet. The generated parts
// (palette tokens, the Montserrat faces, the motion vocabulary, the icon set) stay interpolations
// in `server/index.ts`: they come from `shared`, never retyped here.

export const shellCss = `
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink);
  font: 15px/1.45 var(--display); }
/* FOCUS IS VISIBLE (#53): a 2px ring in the text ink, offset 2px so it stands clear of the
   control's own border. --text on these grounds is far past the 3:1 a focus indicator needs —
   and on the accent surfaces, the offset puts the ring on the light around them. */
:is(a, button, input, select, textarea):focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
/* NUMBERS IN THE ONE FACE, tabular so a column of them holds still. The third face is gone: the
   boards set figures in the main face and so does this page. The unit still sits OUTSIDE the span —
   its space is the face's own. */
.num { font-variant-numeric: tabular-nums; }

/* THE FRAME (Register P's web shell, web/today.html): a slim white bar on the hairline — the
   wordmark, then the one row the app navigates by — over a quiet column on the paper ground.
   wmain is the centred content; one is the single-column form every surface takes until W4
   draws Home's two. The right side of the bar is each screen's own (W4's date, W7's nothing). */
/* Fixed, as the boards' .web is: a screen's column scrolls INSIDE wcol (the thread scrolls itself
   when it can), never the document — the composer and the bar stay put at every content length. */
#app { height: 100dvh; display: flex; flex-direction: column; overflow: hidden; }
.wtop { display: flex; align-items: center; gap: 28px; padding: 0 40px; height: 64px;
  background: var(--surface); border-bottom: 1px solid var(--hair); }
/* The wordmark: eait in the register's weight after the app icon, 24px. */
.wtop .brand { display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 17px;
  letter-spacing: -.02em; margin-right: 12px; }
.wtop .wm { width: 24px; height: 24px; display: flex; }
.wtop .wm svg { width: 100%; height: 100%; display: block; }
/* The tabs are TEXT, never pills: muted at rest, ink and underlined on the screen they name. The
   link fills the bar's height — the underline lands on its bottom edge, and the box is the tap
   target (#53). */
.wnav { align-self: stretch; display: flex; gap: 22px; font-size: 14px; font-weight: 500; }
.wnav a { display: flex; align-items: center; justify-content: center;
  min-width: 44px; color: var(--muted); text-decoration: none; white-space: nowrap; }
.wnav a.on { color: var(--ink); font-weight: 600; }
/* The label in its own span, stretched to the link's height: the underline it carries spans the
   WORD, not the link's 44px box — the boards underline the label, and a box-wide rule overhangs it. */
.wnav a .lbl { position: relative; align-self: stretch; display: flex; align-items: center; }
.wnav a.on .lbl::after { content: ""; position: absolute; left: 0; right: 0; bottom: -2px; height: 2px;
  /* The boards' mark: the accent covers the header's bottom hairline and runs 1px below it
     (pro.css's a.on::after), so the active tab reads as a cut in the line, not a line above it. */
  background: var(--accent); }
/* Each screen's own right side of the bar — W4's date with its arrows on Home, nothing on Chat.
   The shell provides the slot; a screen fills frame.bar or leaves it empty. */
.wtop .wr { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 500; }
.wtop .wr:empty { display: none; }
/* The streak chip is Home's own lead at full width; elsewhere it belongs to the wrapped ≤760
   row (the boards' narrow chrome), so a .wnar class holds it out of the wide bar. */
@media (min-width: 761px) { .wtop .wr .wnar { display: none; } }
.wtop .sp { flex: 1; }
/* The date row a screen's bar side draws (the boards' wtop right: "‹ Thursday 24 September ›") —
   the chevrons are 32px icon buttons, the label 14/500 between them. One row for Home and You
   (#175): the shell owns it because the day a column shows is the frame's, not a surface's. */
.drow { display: flex; align-items: center; gap: 8px; margin-left: 14px; }
.drow .dlabel { font-weight: 500; white-space: nowrap; }
.darrow { width: 32px; height: 32px; flex: 0 0 32px; border: 0; border-radius: 50%;
  background: var(--surface); box-shadow: 0 0 0 1px var(--hair); display: inline-flex;
  align-items: center; justify-content: center; cursor: pointer; color: var(--ink);
  font: inherit; padding: 0; }
.darrow:disabled { opacity: .4; cursor: default; }
.darrow:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.darrow .ico { width: 18px; height: 18px; }
/* THE COLUMN: pro.css's wmain verbatim — a grid, because W4's Home draws a second 360px column;
   one is the single-column form every surface takes until then. wcol's 16px gap is the board's
   spacing between a screen's ROOT blocks; inside a screen, the blocks' own margins still space
   them, as they did. */
.wmain { flex: 1; display: grid; grid-template-columns: 1fr 360px; gap: 24px;
  padding: 28px 40px; max-width: 1160px; width: 100%; margin: 0 auto; overflow: hidden; }
.wmain.one { grid-template-columns: 1fr; max-width: 820px; }
/* The meal's board puts its 400px|1fr columns INSIDE the main — the screen's own .mdetail grid —
   so the route's main is one column at the full width, not the .one variant's 820px. Selected by
   CONTENT, never a .meal class: the kit's .meal is a list ROW, and a class here would hand
   the main its padding (#172). */
.wmain:has(.mdetail) { grid-template-columns: 1fr; }
/* The chat fills the main: a one-screen row stays auto-sized otherwise (the phone-width
   align-content: start), and --chat-ground ended mid-page while the composer floated below
   it. A 1fr row lets .chat reach the floor — the thread scrolls inside, the ground is whole. */
.wmain:has(.chat:not(.ph)) { grid-template-rows: 1fr; }
.wcol { display: flex; flex-direction: column; gap: 16px; min-width: 0; min-height: 0; overflow-y: auto; }
@media (max-width: 760px) {
  /* The bar is TWO rows at phone width: the screen's .wr side (the streak chip and the day
     switcher, ~270px) cannot share one row with the wordmark and four tabs, and a row that
     overflows clips it off the right edge (#299). Row 1 is the board's row — brand, nav, the
     spacer; .wr takes row 2 whole and right-aligns, as the boards put it right. A screen with
     an empty .wr keeps the one-row bar. */
  .wtop { flex-wrap: wrap; height: auto; min-height: 56px; padding: 8px 16px; gap: 6px 16px; }
  .wtop .brand { margin-right: 0; }
  /* The nav never wraps and never hides a tab: too narrow a row scrolls it sideways instead. */
  .wnav { gap: 14px; min-width: 0; overflow-x: auto; scrollbar-width: none; }
  .wnav::-webkit-scrollbar { display: none; }
  /* The link's own height is the row's tap target now that nothing else stretches it. */
  .wnav a { min-height: 44px; }
  /* A scrollable nav clips what pokes out, so the active mark moves onto the row's own bottom
     edge instead of 2px past it, where it met the bar's hairline. */
  .wnav a.on .lbl::after { bottom: 0; }
  .wtop .wr { flex: 0 0 100%; justify-content: flex-end; }
  /* The wrapped row is the boards' space-between row — the streak at the left edge, the calendar
     at the right — on every screen, not just Home. A one-item .wr (the calb alone) stays right. */
  .wtop .wr:has(> :nth-child(2)) { justify-content: space-between; }
  .wmain { padding: 20px 16px 32px; grid-template-columns: 1fr; }
  /* One column, the phone's order (F, #335): the side column's strip, day card, CTA and
     composer come first, then the diary column's list. */
  .wmain > section.wcol { order: -1; }
  /* The one column scrolls as a whole: two wcols sharing the shell's fixed height capped the
     day card at its closed size, so an opened macro tip clipped behind the pinned composer
     instead of pushing the rows, the composer and Recent down. */
  .wmain { overflow-y: auto; align-content: start; }
  .wcol { overflow-y: visible; min-height: auto; }
}

h1, h2 { margin: 0 0 .5rem; font-weight: 700; letter-spacing: -.02em; }
h2 { font-size: 17px; }
.muted { color: var(--muted); }
.lab { font-size: 12px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); }
.big { margin: .25rem 0 0; display: flex; align-items: baseline; gap: 8px; }
/* The big figure's \`.hero\` — scoped to \`.big\`: the kit's \`.hero\` is the photo block, and this
   display type otherwise landed on the chat photo's stamp as cramped letter-spacing. */
.big .hero { font-size: 44px; font-weight: 700; letter-spacing: -1.5px; line-height: 1.05; }
.big.warn .hero { color: var(--warn); }
/* THE GUESS, AND NOTHING ELSE IS EVER THIS COLOUR. Immediately before the figure it governs, and
   outside the figure's own span. */
.about { color: var(--warn); font-weight: 700; }
/* THE FLOOR, AND NOTHING ELSE. Once per screen, as text, and never a tick on a scale. */
.floor { font-size: 12px; font-weight: 700; letter-spacing: .09em; text-transform: uppercase; color: var(--care); }

/* The register's card, token by token (pro.css): a white surface on the paper, r-card, the shared
   shadow — the hairline is not drawn; a surface that still needs one is .card.flat there. The
   margin-bottom stays: the column's gap spaces a screen's ROOT children, and a screen's own cards
   still space each other the way they did. */
.card { padding: 16px; background: var(--surface); border-radius: var(--r-card); margin-bottom: 14px;
  box-shadow: var(--shadow); }

.primary { display: inline-block; margin-top: .75rem; padding: 0 18px; height: 44px; line-height: 44px;
  border-radius: 999px; background: var(--accent); color: var(--accent-ink); text-decoration: none;
  font-size: 13px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }

.error, .notice { color: var(--bad); }
.notice { margin: 1rem 0 0; }

/* pro.css's type helpers and the hairline — the boards' own class names, so a screen transcribes
   a board without re-measuring a type step. */
.d { font-weight: 700; letter-spacing: -.02em; line-height: 1.1; }
.d34 { font-size: 34px; } .d28 { font-size: 28px; } .d22 { font-size: 22px; }
.d17 { font-size: 17px; letter-spacing: -.01em; }
.t13 { font-size: 13px; } .t12 { font-size: 12px; }
.m { color: var(--muted); } .f { color: var(--faint); }
.hr { height: 1px; background: var(--hair); }

/* THE ONE COMPOSER (pro.css ".compose"), on Chat and on Today alike: the camera button, the field,
   the send button — all at the control radius, never discs or a pill (DIRECTION §5). ".ib" is the
   boards' 36 px icon button; the composer wears it at 44 — the tap floor. The ".box" is the
   boards' field as a real input — at 16 px, not the board's 15:
   the floor that keeps iOS from zooming on focus (the a11y gate measures the box). */
.comp { margin-top: 14px; position: sticky; bottom: 0; background: var(--bg); padding: 6px 0 4px; }
.compose { display: flex; gap: 8px; align-items: flex-end; }
.ib { width: 36px; height: 36px; flex: 0 0 36px; border-radius: 50%; display: flex; align-items: center;
  justify-content: center; background: var(--surface); box-shadow: 0 0 0 1px var(--hair);
  border: 0; padding: 0; cursor: pointer; color: var(--ink); }
.ib .ico { width: 18px; height: 18px; }
.ib:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.compose .ib { width: 44px; height: 44px; flex-basis: 44px; border-radius: var(--r-ctl); }
.compose .ib .ico { width: 20px; height: 20px; }
.compose .ib.p { background: var(--accent); box-shadow: none; color: var(--accent-ink); }
/* The glyph is the masked .ico — painted by the kit's \`.ib .ico\` in ink — so the send arrow takes
   the button's ink explicitly; the camera button's own glyph keeps it. */
.compose .ib.p .ico { background: var(--accent-ink); }
.compose .box { flex: 1; min-width: 0; min-height: 48px; border-radius: var(--r-ctl); background: var(--surface);
  box-shadow: 0 0 0 1px var(--hair); border: 0; padding: 0 16px; font: inherit; font-size: 16px;
  color: var(--ink); }
/* The wrapping field (composerRow's multiline): vertically padded like the input, sized by its
   text where the engine knows field-sizing, capped at five lines and scrolling past them. */
.compose textarea.box { padding: 13px 16px; line-height: 22px; resize: none;
  field-sizing: content; border-radius: var(--r-ctl); max-height: 136px; }
.compose .box::placeholder { color: var(--faint); }
.compose .box:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.comp-note { display: flex; align-items: center; gap: 6px; padding-top: 6px; }
.comp-note:not(.vmic-note):not(:has(> :not([hidden]))) { display: none; }
.comp-note .count { font-size: 12px; color: var(--muted); white-space: nowrap; }
/* The composer's cancel is the same small text button a thread line's actions wear. */
.act { background: none; border: 0; color: var(--muted); cursor: pointer;
  font: 700 12.5px var(--display); padding: 4px 10px; min-width: 44px; min-height: 44px; }

/* The coach answer's macro bar (pro.css's .mb/.bar): the number row, the track with the target
   tick at its right end, the fill growing once on arrival — the grow verb is motionCss's. */
.bar { height: 6px; background: var(--hair); border-radius: var(--r-bar); overflow: hidden; }
.bar i { display: block; height: 100%; background: var(--accent); }
.bar i.grow { transform-origin: left center; }
.mb .row { font-size: 13px; font-weight: 600; }
.mb .row span:last-child { color: var(--muted); font-weight: 500; }
.mb .bar { margin-top: 5px; position: relative; overflow: visible; }
.mb .bar::after { content: ""; position: absolute; right: 0; top: -3px; width: 2px; height: 12px;
  background: var(--ink); }

.card button:not(.opt) { padding: 0 16px; min-height: 44px; border-radius: 999px; cursor: pointer; font: inherit;
  font-weight: 700; color: var(--ink); background: var(--surface); border: 1px solid var(--hair);
  margin: .5rem .5rem 0 0; }
.card button.primary { background: var(--accent); color: var(--accent-ink); }
input:disabled, button:disabled { opacity: .5; cursor: default; }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0);
  white-space: nowrap; }

/* The figure blocks the surfaces share: the stat tiles, the verdict pills, the label/value row. */
.stats { display: flex; gap: 10px; margin-top: 12px; }
.stat-cell { flex: 1; background: var(--surface); border-radius: var(--r-card); padding: 10px 12px;
  box-shadow: var(--shadow); }
.stat-num { font-size: 18px; font-weight: 700; margin-top: 2px; }
.pills { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
.pill { display: inline-flex; align-items: center; min-height: 30px; padding: 0 12px; border-radius: 999px;
  font-size: 12.5px; font-weight: 700; }
.pill.good { background: color-mix(in srgb, var(--good) 14%, transparent); color: var(--good); }
.pill.warn { background: color-mix(in srgb, var(--warn) 16%, transparent); color: var(--warn); }
.pill.bad { background: color-mix(in srgb, var(--bad) 14%, transparent); color: var(--bad); }
.rowline { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 0; }
.rowline + .rowline { border-top: 1px solid var(--hair); }
.rowline .when { font-weight: 700; }

/* ── The boards' panels (web/you-*.html) — a centred 480px card over the 36 % ink scrim. They
   STACK (the editor's Weight row opens the weigh-in over it), so z-order is DOM order. ── */
.scrim { position: fixed; inset: 0; background: color-mix(in srgb, var(--ink) 36%, transparent);
  display: flex; align-items: center; justify-content: center; z-index: 50; padding: 16px; }
.panel { width: 480px; max-width: 100%; max-height: calc(100vh - 48px); overflow-y: auto; margin: 0;
  padding: 18px 22px 22px; display: flex; flex-direction: column; gap: 12px; }
.panel .pbody { display: flex; flex-direction: column; gap: 12px; }
.panel .phead .d17 { font-weight: 700; }
/* The × (or the back chevron) is .ib's 36px circle, not the pill the ".card button:not(.opt)" rule
   draws; the ::after is the 44px a finger needs. */
.panel .phead button.ib { min-height: 0; margin: 0; padding: 0; border: 0; border-radius: 50%; position: relative; }
.panel .phead button.ib::after { content: ""; position: absolute; inset: -4px; }

/* A panel row — label left, the held value or a chevron right, a hairline over each (the boards'
   "padding:11px 0; border-top: hairline" rows). The button in the selector is load-bearing:
   the ".card button:not(.opt)" rule draws every card button a pill, and panel rows are the
   exception it does not know — matching its specificity and coming later is what wins. A tap
   expands the row
   it names; the Weight row is a door, so it is the one that keeps a chevron. */
.panel button.prow { display: flex; align-items: center; justify-content: space-between; gap: 10px;
  width: 100%; margin: 0; padding: 11px 0; min-height: 0; border: 0; border-top: 1px solid var(--hair);
  border-radius: 0; background: none; box-shadow: none; font: inherit; font-size: 15px;
  font-weight: 400; color: var(--ink); text-align: left; cursor: pointer; }
.panel .prow .pv { font-weight: 600; }
.panel .prow .ico { width: 16px; height: 16px; flex: 0 0 16px; color: var(--muted); }
.panel .prow.open > span:first-child { font-weight: 600; }
.panel button.prow:focus-visible, .panel button.pickrow:focus-visible {
  outline: 2px solid var(--accent); outline-offset: -2px; }
/* The picker panels' rows stay flush and hairline-free (border 0 outranks the kit's .opt
   hairline); an expanded editor row's options are the board's indented rows below. A single-pick
   row draws the boards' accent ✓ where the held one sits; a multi-pick row carries .opt for the
   kit's check disc (.opt .ck) instead. Every option is the board's .opt weight 500, held 600. */
.panel button.pickrow { display: flex; align-items: center; gap: 14px; width: 100%; margin: 0;
  padding: 10px 0; min-height: 0; border: 0; border-radius: 0; background: none; box-shadow: none;
  font: inherit; font-size: 15px; font-weight: 500; color: var(--ink); text-align: left;
  cursor: pointer; }
.panel button.pickrow.sel { font-weight: 600; }
.panel .pickrow .pck { margin-left: auto; font-weight: 700; color: var(--accent); }
.panel .pickrow .ot { flex: 1; min-width: 0; }
/* The board's expanded block: options 14px in, a hairline BETWEEN them (the first is clear), and
   a small bottom pad before the next profile row. */
.panel .peditopts { padding-bottom: 6px; }
.panel .peditopts button.pickrow { padding: 10px 0 10px 14px; border-top: 1px solid var(--hair); }
.panel .peditopts button.pickrow:first-child { border-top: 0; }
/* A long option list (Country) scrolls inside the open row, so the rows below stay in reach. */
.panel .peditopts.scroll { max-height: 280px; overflow-y: auto; }
.panel button.pickrow[hidden] { display: none; }
/* The one typed field a row opens (Target) — the register's input box beside its unit. */
.pfieldrow { display: flex; align-items: center; gap: 10px; padding: 4px 0 8px; }
.pfield { font: inherit; font-size: 16px; padding: 8px 12px; border: 1px solid var(--line);
  border-radius: var(--r-ctl); background: var(--surface); color: var(--ink); width: 120px;
  min-height: 40px; }
.pfield.psearch { width: 100%; }
/* The refused save's boxed line (you-profile-failed / you-weight-failed): one hairline ring, an
   ink title, a muted body — the design's .notice, which this stylesheet's red .notice is not. */
.pnote { box-shadow: 0 0 0 1px var(--hair); border-radius: var(--r-card); padding: 12px 14px;
  display: flex; flex-direction: column; gap: 2px; }
/* display:flex above beats the browser's [hidden] rule — an empty pnote must render nothing. */
.pnote[hidden] { display: none; }
.pnote b { font-size: 14px; }

/* A READ-ONLY panel row — the boards' hairline-topped "label · figure" line (Basis's figures,
   Account's provider row, Subscription's what-happens rows). The tappable variants are
   button.prow and button.opt. */
.panel .srow { display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 11px 0; border-top: 1px solid var(--hair); font-size: 15px; }
.panel .srow .pv { font-weight: 600; }
/* The plan line is the one the figures resolve into — the board sets it a notch heavier.
   "planrow", not "plan": the kit's .plan is the paywall's option card. */
.panel .srow.planrow .pv { font-weight: 700; }
/* The account board's action rows are .opt-shaped — the kit's row chrome, at the board's
   13px/15px (the flat card's own rhythm), no pill. */
.panel .opt { padding: 13px 0; font-size: 15px; }
/* The anonymous account's one way in is the board's accented action (phone/you-anon). */
.panel .opt.acc { color: var(--accent); font-weight: 600; }
/* The Basis floor marker — the boards' .est, muted. The class is panel-scoped because chat's
   own unscoped .est is the warn amber, a different register entirely. */
.panel .pest { display: flex; align-items: center; gap: 8px; align-self: flex-start; padding: 0 4px; font-size: 13px; font-weight: 600; color: var(--care); }
.panel .pest::before { content: ""; width: 16px; height: 2px; border-radius: 1px; background: var(--care); }
/* "How we got there" B2a one-scale breakdown (calodex_app#4213) — Register P tokens only. */
.panel .ph-visual { display: flex; flex-direction: column; }
.panel .ph-burn-head { display: flex; justify-content: flex-end; margin-bottom: 10px; }
.panel .ph-ink { color: var(--ink); }
.panel .ph-acc { color: var(--accent); }
.panel .ph-seg-lbls { display: flex; gap: 3px; font-size: 11.5px; font-weight: 500; color: var(--muted); margin-bottom: 5px; }
.panel .ph-seg-lbls > span { display: flex; align-items: baseline; gap: 4px; min-width: 0; white-space: nowrap; flex-basis: 0%; }
.panel .ph-seg-lbls .ph-seg-r { justify-content: flex-end; }
.panel .ph-burn-track { display: flex; gap: 3px; height: 11px; }
.panel .ph-rest-bar { display: block; background: var(--line); border-radius: 5.5px 2px 2px 5.5px; flex-basis: 0%; }
.panel .ph-act-bar { display: block; background: color-mix(in srgb, var(--accent) 32%, transparent); border-radius: 2px 5.5px 5.5px 2px; flex-basis: 0%; }
.panel .ph-main-bar { display: flex; gap: 3px; height: 56px; margin-top: 6px; }
.panel .ph-eat-bar { background: var(--accent); color: var(--accent-ink); border-radius: var(--r-card) 4px 4px var(--r-card); padding: 0 16px; display: flex; align-items: center; min-width: fit-content; flex-basis: 0%; }
.panel .ph-eat-bar.ph-eat-full { border-radius: var(--r-card); }
.panel .ph-eat-bar.ph-eat-gain { justify-content: space-between; gap: 8px; }
.panel .ph-eat-v { display: flex; align-items: baseline; gap: 6px; white-space: nowrap; }
.panel .ph-eat-v b { font-size: 28px; font-weight: 700; letter-spacing: -.03em; line-height: 1; }
.panel .ph-eat-v span { font-size: 14px; font-weight: 600; opacity: .88; }
.panel .ph-surplus { font-size: 15px; font-weight: 700; opacity: .88; white-space: nowrap; }
.panel .ph-gap-bar { background: var(--bg) repeating-linear-gradient(-45deg, color-mix(in srgb, var(--care) 16%, transparent) 0 4px, transparent 4px 9px); border: 1.5px dashed color-mix(in srgb, var(--care) 58%, transparent); border-radius: 4px var(--r-card) var(--r-card) 4px; color: var(--care); display: flex; align-items: center; justify-content: center; min-width: fit-content; padding: 0 6px; flex-basis: 0%; }
.panel .ph-gap-bar b { font-size: 15px; font-weight: 700; line-height: 1.1; white-space: nowrap; }
.panel .ph-pace-cap { display: flex; justify-content: flex-end; margin-top: 7px; font-size: 12px; font-weight: 600; color: var(--care); }
.panel .ph-pace-cap.ph-pace-gain { color: var(--accent); }
.panel .ph-hr { height: 1px; background: var(--hair); margin: 2px 0 -4px; }
.panel .ph-src-quiet { display: flex; align-items: center; justify-content: space-between; min-height: 44px; font-size: 12px; font-weight: 500; color: var(--muted); text-decoration: none; }
.panel .ph-src-quiet:hover { color: var(--ink); }
.panel .ph-src-quiet .ico { width: 14px; height: 14px; color: var(--faint); flex: none; }
/* "Your plan": the goal line, the curve, the daily targets and the info rows. A figure never
   leaves its tile's padding: it shrinks with the tile. */
.panel .yp-title { display: block; white-space: pre-line; }
.panel .yp-range { display: block; margin-top: 4px; }
.panel .yp-card { display: flex; flex-direction: column; gap: 6px; }
.panel .yp-wait { aspect-ratio: 320 / 172; }
.panel .yp-chart { display: block; width: 100%; height: auto; overflow: visible; }
.panel .yp-area { fill: color-mix(in srgb, var(--accent) 10%, transparent); }
.panel .yp-line { fill: none; stroke: var(--accent); stroke-width: 3; stroke-linecap: round; }
.panel .yp-start { fill: var(--ink); stroke: var(--surface); stroke-width: 2.5; }
.panel .yp-end { fill: var(--accent); stroke: var(--surface); stroke-width: 3; }
.panel .yp-pill { fill: var(--accent); }
.panel .yp-pill-text { fill: var(--accent-ink); font-size: 15px; font-weight: 700; }
.panel .yp-label { fill: var(--ink); font-size: 15px; font-weight: 700; }
.panel .yp-tick { stroke: var(--line); stroke-width: 1; }
.panel .yp-axis { fill: var(--muted); font-size: 12px; font-weight: 600; }
.panel .yp-axis-end { fill: var(--ink); font-weight: 700; }
.panel .yp-kcal { display: flex; align-items: center; gap: 14px; padding: 14px 16px; border-radius: var(--r-ctl); background: var(--bg); }
.panel .yp-flame { width: 48px; height: 48px; border-radius: 24px; display: flex; align-items: center; justify-content: center; flex: none; background: var(--macro-carbs-t); }
.panel .yp-flame .ico { width: 26px; height: 26px; color: var(--macro-carbs); }
.panel .yp-figure { display: flex; flex-direction: column; min-width: 0; }
.panel .yp-figure b { font-size: 34px; font-weight: 700; line-height: 1.05; }
.panel .yp-macros { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-top: 4px; }
.panel .yp-macro { display: flex; flex-direction: column; gap: 4px; padding: 12px; border-radius: var(--r-ctl); background: var(--bg); container-type: inline-size; overflow-wrap: anywhere; }
.panel .yp-macro .ico { width: 20px; height: 20px; }
.panel .yp-macro b { font-size: min(20px, 24cqi); white-space: nowrap; }
.panel .yp-row { font-size: 15px; }
/* The Subscription panel's inner flat card (the trial) and its progress bar — the board's
   14/16 padding and 8px track. */
.panel .card.flat { margin: 0; padding: 14px 16px; }
.panel .card.flat .bar { height: 8px; border-radius: 4px; }
.panel .card.flat .bar i { border-radius: 4px; }
.panel p.mnote { margin: 0; }
/* A destructive cta's ink — "Delete everything" (ghost) and the confirm's Delete (secondary). */
.panel button.cta.bad { color: var(--bad); }
/* The narrow confirm (web/you-delete.html): 400px, no head — the question IS the body's first
   line, and the two ctas share the foot row. */
.panel.dlg { width: 400px; padding: 22px; gap: 10px; }
.panel.dlg p { margin: 0; }
.panel.dlg .dlgbtns { gap: 10px; margin-top: 8px; }
.panel.dlg .dlgbtns .cta { flex: 1; margin: 0; }
.panel.dlg .dlgbtns button.cta.bad { background: var(--bad); color: var(--accent-ink); }
/* The weigh-in's big field — the board's 48px figure that is an input, the unit beside it. */
.wfigrow { gap: 8px; align-items: baseline; }
.wbig { font: inherit; font-size: 48px; font-weight: 700; letter-spacing: -.02em; line-height: 1.1;
  border: 0; background: none; padding: 0; color: var(--ink); width: 100%; min-width: 0;
  appearance: textfield; }
.wbig::-webkit-outer-spin-button, .wbig::-webkit-inner-spin-button { -webkit-appearance: none; margin: 0; }
.wbig:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.wunit { font-weight: 600; }
/* The live plan preview under it — the flat card, "Your plan" beside "{from} → {to}kcal a day". */
.wplan { padding: 14px 16px; }
.wplan .wplanlab { font-weight: 600; }
.wplan .wmacs { margin-top: 4px; }

/* The saved toast (web/you-saved.html) — the dark pill pinned under the bar. */
.toast { position: fixed; left: 50%; top: 84px; transform: translateX(-50%); z-index: 70;
  background: var(--ink); color: var(--bg); border-radius: 12px; padding: 12px 18px;
  font-weight: 600; font-size: 14px; max-width: calc(100vw - 32px); }
`;
