// Chat's own styles — the boards' transcript (`web/chat*.html`, `states-*.html`; pro.css's
// `.thread`/`.me`/`.them`/`.ts`/`.mb` measurements verbatim). What the boards share — the
// composer row, `.ib`, `.bar`, the type helpers, `.card` — is `shell.css.ts`'s; the kit's `.say`,
// `.gname`, `.macs`, `.vs`, `.opt`, `.card.flat`, `.hero`, `.stamp` arrive from
// `kitCss()`; the verbs (`rise`, `grow`) are `motionCss`'s.

import { MOTION } from "../../shared/design.ts";

export const chatCss = `
/* The column: the thread scrolls under a bottom-anchored stack — \`li:first-child\`'s margin is
   the reliable bottom-anchor (a scrolling flex container's justify-content:flex-end strands the
   top). The boards stagger the lines' rise by .1s; the generated classes carry the delay. */
.chat { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.thread-holder { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.thread { list-style: none; margin: 0; padding: 0; flex: 1; min-height: 0; overflow-y: auto;
  display: flex; flex-direction: column; gap: 12px; }
.thread > li:first-child { margin-top: auto; }
${Array.from({ length: 14 }, (_, i) => `.thread .dly-${i} { --d: ${i * MOTION.stagger}ms; }`).join("\n")}

/* #1520 — Telegram's bubbles on the kit's tokens. Both sides are bubbles: hers on the accent tint at
   the right, Calodex's on --chat-bubble at the left, radius 17. A run of one side's lines is a group:
   2 px apart (8 when the side changes), inner corners 6, the tail and the app icon on the run's
   LAST line only — drawn from the siblings, so a row never needs to know its neighbours. The time
   sits inside, bottom-right, sharing the last line when it fits. Starter and suggestion cards are
   not bubbles and do not break his run's mark. */
#app:has(.chat:not(.ph)), .wmain:has(.chat:not(.ph)) { background: var(--chat-ground); }
.thread { gap: 2px; padding: 8px 12px 4px; }
.thread > li.me + li.them, .thread > li.them + li.me { margin-top: 8px; }
.thread > li.me { display: block; }
.me { align-self: flex-end; max-width: min(78%, 480px); background: var(--accent-tint); color: var(--ink);
  border-radius: 17px; padding: 6px 12px 7px; font-weight: 500; position: relative; --muted: var(--me-muted);
  box-shadow: 0 1px 1px rgba(23, 25, 28, .10); }
.me .said { display: inline; margin: 0; }
.me.mealb, .me.failed, .me.refused, .me.pending { width: min(80%, 360px); }
.me.mealb .card { width: auto; background: none; box-shadow: none; padding: 6px 0 0; margin: 0; }
.me .hero { display: block; width: auto; aspect-ratio: 4 / 3; margin: -3px -9px 6px; border-radius: 14px 14px 6px 6px;
  overflow: hidden; background: var(--hair); }
.me .hero img { width: 100%; height: 100%; object-fit: cover; display: block; }
.me .cap { margin: 0; font-size: 15px; }
.them { align-self: flex-start; max-width: min(86%, 560px); }
.them p { margin: 0; }
.say { display: flex; gap: 6px; align-items: flex-end; }
.say > .bub { flex: 1; min-width: 0; background: var(--chat-bubble); border-radius: 17px; padding: 6px 12px 7px;
  position: relative; box-shadow: 0 1px 1px rgba(23, 25, 28, .07); }
.say .eait { width: 28px; height: 28px; flex: 0 0 28px; }
.say .saygap { width: 28px; flex: 0 0 28px; }
.say .say-p, .say .saytitle { display: inline; }
.say .say-hi { font-size: 19px; }
.say .saytitle { font-weight: 400; font-size: inherit; }
.ts { font-size: 11px; color: var(--muted); font-weight: 500; float: right; line-height: 20px;
  margin: 0 -2px 0 10px; position: relative; top: 5px; }
.me .ts { color: var(--accent); }
.me.mealb .ts, .me.failed .ts, .me.refused .ts, .me.pending .ts, .them .mb + .say-p + .ts { float: none; top: 0; margin: 4px 0 0; text-align: right; }

/* the run: inner corners, the app icon only on the last of his bubbles, the tails */
.thread > li.me:has(+ li.me) { border-bottom-right-radius: 6px; }
.thread > li.me + li.me { border-top-right-radius: 6px; }
.thread > li.them:has(+ li.them:not(.opts, .sug)) .bub { border-bottom-left-radius: 6px; }
.thread > li.them + li.them .bub { border-top-left-radius: 6px; }
.thread > li.me:not(:has(+ li.me)) { border-bottom-right-radius: 0; }
.thread > li.me:not(:has(+ li.me))::after { content: ""; position: absolute; right: -7px; bottom: 0; width: 8px; height: 14px;
  background: inherit; mask: radial-gradient(8px 14px at 100% 0, transparent 98%, #000 100%); }
.thread > li.them:not(:has(+ li.them:not(.opts, .sug))) .bub { border-bottom-left-radius: 0; }
.thread > li.them:not(:has(+ li.them:not(.opts, .sug))) .bub::after { content: ""; position: absolute; left: -7px; bottom: 0;
  width: 8px; height: 14px; background: inherit; mask: radial-gradient(8px 14px at 0 0, transparent 98%, #000 100%); }

/* what happened to her send, on her bubble: pending is a clock, refused the reason inside, failed
   the red ! beside it (a 44 px button, 22 px face) whose popover is Resend / Delete */
.me .dl { display: flex; gap: 5px; align-items: center; font-size: 12px; font-weight: 600; color: var(--bad); margin-top: 6px; }
.me.pending .dl { color: var(--muted); }
.me .dl .ico { width: 14px; height: 14px; }
.me .act { display: flex; align-items: flex-end; gap: 8px; margin-top: 8px; }
.me .act > .ts { margin: 0 0 0 auto; }
.me .act .cta { margin: 0; }
/* A photo waiting for the subscription: ink title, muted note, a small text Remove (#5529). */
.me.waits > b { display: block; margin-top: 6px; font-size: 13px; font-weight: 600; }
.me.waits > p { margin: 0; font-size: 13px; color: var(--muted); }
.me.waits .act { align-items: center; margin-top: 0; padding: 0; }
.me.waits .act button { font: inherit; font-size: 13px; font-weight: 600; color: var(--muted); background: none;
  border: 0; padding: 0; min-height: 44px; cursor: pointer; }
.me.mealb .card > .row.between > b:empty { display: none; }
.me .cta.s { background: var(--surface); }
.bangw { position: absolute; left: -44px; top: 50%; transform: translateY(-50%); }
.bang { width: 44px; height: 44px; border: 0; background: none; padding: 11px; cursor: pointer; font: 700 14px/22px inherit;
  color: var(--chat-ground); }
.bang::before { content: "!"; display: block; width: 22px; height: 22px; border-radius: 50%; background: var(--bad);
  color: var(--chat-ground); font-weight: 700; font-size: 14px; text-align: center; line-height: 22px; }
.bang { font-size: 0; }
.failmenu { border: 0; border-radius: 14px; padding: 8px; background: var(--surface); box-shadow: var(--shadow, 0 8px 24px rgba(0,0,0,.2));
  display: none; gap: 8px; flex-direction: column; min-width: 220px; }
.failmenu:popover-open { display: flex; }
.failmenu .cta.bad { color: var(--bad); }

/* focus mode: her meal, with the × that leaves it. The × has a column of its own, centred on the
   card, and the figure stands under the name, so neither is ever under the other (chat-focus). The
   bubble is wider by that column; the .thread > li.me rule sets the display this overrides. */
.thread > li.me.focus-meal { display: grid; grid-template-columns: minmax(0, 1fr) 44px; column-gap: 4px;
  width: calc(min(80%, 360px) + 48px); max-width: 100%; }
.focus-meal > * { grid-column: 1; }
.focus-meal .card .row.between { flex-direction: column; align-items: flex-start; }
.focus-meal .fx { grid-column: 2; grid-row: 1; align-self: center; width: 44px; height: 44px; background: none; box-shadow: none; }

/* The composer sits ON the ground (the boards' pinned row): .comp's own --bg cover is the
   page's, not the chat's. */
.chat .comp { background: var(--chat-ground); }
/* the composer, option A (ieat-app#1633): a bare paperclip left of ONE field at radius 17 with the
   round send INSIDE its right end — grey while empty, the accent once there are words or files — and
   the attached files as chips above (name, type · size, × with a 44 tap area). */
.chat .compose { gap: 8px; }
.chat .compose .ib:first-child { background: none; box-shadow: none; }
.chat .compose .ib:first-child .ico { background: var(--muted); }
.compose .cfield { flex: 1; min-width: 0; position: relative; display: flex; }
.compose .cfield textarea.box { flex: 1; min-height: 44px; border-radius: 17px; padding: 11px 52px 11px 16px; }
/* the board's 34 round disc inside a 44 tap box (the a11y gate measures the box) */
.compose .cfield .ib.p { --disc: var(--hair); position: absolute; right: 0; bottom: 0; width: 44px; height: 44px; flex: none; border-radius: 50%;
  background: radial-gradient(circle, var(--disc) 17px, transparent 17.5px); }
.compose .cfield .ib.p .ico { width: 18px; height: 18px; background: var(--muted); }
.compose .cfield.on .ib.p { --disc: var(--accent); }
.compose .cfield.on .ib.p .ico { background: var(--accent-ink); }
.compose .cfield textarea.box:focus-visible { outline-offset: -2px; }
/* The mic (#570, calodex_app#4105; boards web-chat-voice-*): Send's slot while the field is empty, a
   plain muted glyph left of Send once there are words, the accent ✓ while listening. */
.compose .cfield .ib.vmic { box-shadow: none; position: absolute; right: 0; bottom: 0; width: 44px; height: 44px; flex: none; border-radius: 50%;
  background: radial-gradient(circle, transparent 15px, var(--hair) 15.5px, var(--hair) 16.5px, transparent 17px); }
.compose .cfield .ib.vmic .ico { width: 18px; height: 18px; background: var(--ink); }
.compose .cfield .ib.vmic.p { background: radial-gradient(circle, var(--accent) 17px, transparent 17.5px); }
.compose .cfield .ib.vmic.p .ico { width: 18px; height: 18px; background: var(--accent-ink); }
.compose .cfield.listening textarea.box { padding-left: 44px; color: var(--ink); }
.compose .cfield.beside textarea.box { padding-right: 96px; }
.compose .cfield.beside .ib.vmic { right: 44px; background: none; }
.compose .cfield.beside .ib.vmic .ico { width: 20px; height: 20px; background: var(--muted); }
.compose .cfield .vmic-wave { position: absolute; left: 14px; top: 12px; }
/* The listening row, both composers: the waveform the boards draw, and ✕ as an outlined round. */
.vmic-wave { display: inline-flex; align-items: center; gap: 1.5px; height: 20px; flex: none; }
.vmic-wave i { width: 2.5px; border-radius: 2px; background: var(--muted); }
.vmic-wave i:nth-child(1) { height: 8px; } .vmic-wave i:nth-child(2) { height: 14px; } .vmic-wave i:nth-child(3) { height: 20px; }
.vmic-wave i:nth-child(4) { height: 11px; } .vmic-wave i:nth-child(5) { height: 16px; } .vmic-wave i:nth-child(6) { height: 8px; }
.compose .ib.vmic-x { border-radius: 50%; background: var(--surface); box-shadow: 0 0 0 1px var(--hair); }
.compose .ib.vmic-x .ico { background: var(--ink); }
.compose .ib[hidden], .vmic-wave[hidden], .vmic-note[hidden] { display: none; }
/* The control pairs crossfade in the pair's own slot (STATES rows 484-486). visibility is the
   hidden state, so a fading control neither clicks nor reads while it leaves; the global
   reduced-motion rule turns the fade instant. */
.compose .cfield .ib.p, .compose .cfield .ib.vmic, .chat .compose .ib:first-child, .chat .compose .ib.vmic-x {
  transition: opacity .15s var(--ease), visibility .15s; }
.compose .ib.vhidden { opacity: 0; visibility: hidden; pointer-events: none; }
.chat .compose { position: relative; }
/* the crossfade's pair holds the paperclip's own slot: bottom-anchored with it as the field grows
   (the phone's composer alignment, q4334a, calodex_app#4350) */
.chat .compose .ib.vmic-x { position: absolute; left: 0; bottom: 0; }
/* Showing ✕ transitions only its opacity: visibility must answer at once, or a Shift+Tab in the
   crossfade's first frame skips it, lands on the leaving paperclip, and the field's blur ends listening. */
.chat .compose .ib.vmic-x:not(.vhidden) { transition: opacity .15s var(--ease); }
.vmic-note { font-size: 13px; color: var(--muted); padding: 6px 4px 0; }
.chat .vmic-note { padding: 6px 52px 0; }
/* Placeholders wrap inside the field-sizing textarea on both Home and Chat (calodex_app#4350):
   nowrap on textarea::placeholder clips mid-word in Chrome without drawing an ellipsis. */
.chips { display: flex; gap: 8px; padding: 0 0 8px; overflow: hidden; }
.chips[hidden] { display: none; }
.chip { display: flex; align-items: center; gap: 6px; height: 40px; padding: 0 4px 0 10px; border-radius: 16px;
  background: var(--surface); box-shadow: 0 0 0 1px var(--hair); font-size: 13px; min-width: 0; }
.chip > span { display: flex; flex-direction: column; min-width: 0; line-height: 1.2; }
.chip b { font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.chip em { font-style: normal; font-size: 11px; color: var(--muted); white-space: nowrap; }
.chip .ico { width: 16px; height: 16px; color: var(--muted); flex: none; }
.chip button { border: 0; background: none; color: var(--muted); cursor: pointer; min-width: 44px; height: 44px; margin: -2px 0;
  display: flex; align-items: center; justify-content: center; padding: 0; }
.chip button .ico { width: 14px; height: 14px; }

/* "+ Log" (the boards' cp-log) and its chooser: the phone's tiles centred over a frosted veil that
   covers the column under the bar; the button turns ink and reads Close, above it. */
.cp-log { display: flex; align-items: center; gap: 6px; min-height: 44px; padding: 0 14px 0 10px; border: 0; border-radius: 10px;
  background: var(--accent); color: var(--accent-ink); font: 600 15px var(--display); cursor: pointer; }
.cp-log .ico { width: 18px; height: 18px; background: currentColor; }
.cp-log.cp-close { position: relative; z-index: 31; background: var(--ink); color: var(--bg); }
.cp-veil { position: fixed; inset: 0; z-index: 30; display: flex; align-items: center; justify-content: center;
  background: color-mix(in srgb, var(--bg) 66%, transparent); -webkit-backdrop-filter: blur(3px); backdrop-filter: blur(3px); }
.cp-wgrid { display: flex; flex-direction: column; align-items: center; gap: 16px; }
.cp-wrow { display: flex; flex-wrap: wrap; justify-content: center; gap: 16px; }
.cp-tile { width: 200px; height: 120px; border: 0; border-radius: 12px; background: var(--surface); color: var(--ink); cursor: pointer;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; font: inherit;
  box-shadow: 0 10px 30px -12px rgba(23, 25, 28, .35), 0 1px 2px rgba(23, 25, 28, .08); }
.cp-tile .ico { width: 28px; height: 28px; }
.cp-tile b { font-size: 17px; font-weight: 600; }
.cp-hint { margin: 0; font-size: 13px; color: var(--muted); font-weight: 500; }
/* At phone width the boards' bar is brand + a compact + on row 1, the tabs on row 2. */
@media (max-width: 760px) {
  .wtop:has(.cp-log) .wnav { order: 3; flex: 0 0 100%; }
  .wtop:has(.cp-log) .sp { order: 1; }
  .wtop:has(.cp-log) .wr { order: 2; flex: 0 0 auto; }
  .cp-log:not(.cp-close) { width: 44px; padding: 0; justify-content: center; font-size: 0; gap: 0; }
  .cp-log:not(.cp-close) .ico { width: 22px; height: 22px; }
}
@media (max-width: 760px) {
  /* The phone's chooser (ieat-app#3513): one row of equal tiles whatever the count — four today. */
  .cp-wrow { flex-wrap: nowrap; gap: 10px; width: min(390px, 100vw); box-sizing: border-box; padding: 0 12px; }
  .cp-tile { flex: 1 1 0; min-width: 0; height: 96px; }
  .cp-tile b { font-size: 15px; }
}

/* The proposal ("chat-proposal"): aligned with the say column, the question over the card. */
.prop .pl-lead { font-weight: 600; margin: 0 0 6px 2px; }
.prop .pl-expired { margin: 10px 0 0 2px; font-weight: 500; }
.prop .card { margin-bottom: 0; }
.prop .pl-macs { margin-top: 10px; }
.prop .pl-actions { gap: 8px; margin-top: 10px; }
.prop .cta { min-height: 46px; font-size: 15px; }
.prop .pl-name { font-weight: 600; }
.prop .num.row { gap: 5px; }
.prop .num.row .ico { width: 18px; height: 18px; }

/* The diary's proposal (web/today-logging, #260): the card IS the offer — the question is its
   .lab inside it, a hairline row per ingredient under the name, the sat-fat chip joins the macro
   row as plain muted text, the turn's time rides the verdicts row, and the answers sit inside. */
.prop.day .card > .lab { display: block; }
.prop.day .pl-head { margin: 8px 0 10px; }
.prop.day .pl-title { font-size: 19px; }
.prop.day .pl-ing { padding: 8px 0; border-top: 1px solid var(--hair); font-weight: 500; }
.prop.day .pl-ing .m { font-weight: 400; }
.prop.day .pl-igk { font-weight: 600; }
.prop.day .mac.m { font-weight: 500; }
.prop.day .pl-when { margin-left: auto; }
.prop.day .pl-expired { margin-left: 0; }
.prop.day .pl-actions { gap: 10px; margin-top: 14px; }
.prop.day .pl-actions .cta.s { flex: 0 0 120px; }
.prop.day .pl-actions .cta.p { flex: 1; }

/* The starter and suggestion rows — the boards' .card.flat of .opt rows, indented to the
   say column, each with its icon and the chevron where .opt's check disc would sit. */
.opts, .sug { align-self: flex-start; width: calc(100% - 38px); max-width: 560px; margin-left: 38px; }
.opts .card.flat, .sug .card.flat { padding: 2px 16px; margin-bottom: 0; }
.opts .opt, .sug .opt { font-size: 15px; padding: 13px 0; gap: 12px; }
.opts .opt .ico, .sug .opt .ico { width: 20px; height: 20px; }
.opts .opt .chv, .sug .opt .chv { width: 18px; height: 18px; margin-left: auto; color: var(--faint); }
.opts .opt .ck, .sug .opt .ck { display: none; }

/* The coach bar's own spacing: name row at 13/600, the eaten figure at 17/700. */
.mb .mb-name { gap: 6px; }
.mb .mb-num b { color: var(--ink); font-weight: 700; font-size: 17px; }
.est { color: var(--warn); font-weight: 600; }

/* The kept line's resend — the boards' small secondary, inline under the words. The board draws
   40 px; the app's tap floor is 44 (the a11y gate measures the box), so the floor wins the pixel. */
.cta.s.sm { width: auto; display: inline-flex; min-height: 44px; padding: 0 16px; font-size: 14px;
  margin-top: 10px; gap: 6px; }
.cta.s.sm .ico { width: 16px; height: 16px; }

/* The focus sheet's card thumbnail (web/meal-edit.html): the meal's own photo at 52px. */
.f-thumb { width: 52px; height: 52px; flex: 0 0 52px; border-radius: var(--r-thumb); object-fit: cover;
  background: var(--hair); margin-right: 4px; }
.frow { display: flex; gap: 10px; align-items: flex-start; }
.fcol { flex: 1; min-width: 0; }

/* The load failure ("states-chat-failed"): the coach's line centred in the column's room. */
.chatfail { flex: 1; display: flex; align-items: center; justify-content: center; }

/* "chat-latest" (#1520): up in older lines when a row arrives — the round ↓ with the unseen count,
   right, above the composer; a tap or reaching the bottom takes it away. */
/* Sticky to whichever scrolls — the list (wide) or the page column (narrow) — and laid over the
   thread's foot rather than below it (the negative top margin takes back its own height). */
.jump { position: sticky; bottom: 12px; align-self: flex-end; margin: -56px 12px 12px auto; flex: 0 0 auto; z-index: 2;
  width: 44px; height: 44px; border-radius: 50%; border: 0;
  background: var(--surface); color: var(--ink); box-shadow: 0 1px 3px rgba(23, 25, 28, .18); display: flex;
  align-items: center; justify-content: center; cursor: pointer; }
.jump .ico { width: 22px; height: 22px; }
/* Narrow: the page column scrolls and the composer is pinned over its foot, so the ↓ clears it. */
@media (max-width: 760px) { .jump { bottom: 84px; } }
.jump .n { position: absolute; top: -6px; right: -4px; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 10px;
  background: var(--accent); color: var(--accent-ink); font-size: 12px; font-weight: 700; line-height: 20px; text-align: center; }

/* The food search sheet (#909): over the chat, the field and Cancel on top, rows below. */
/* The column is 640 wide; the shadow is the page-wide backdrop, so no composer control shows beside it. */
.fs { position: fixed; inset: 0; z-index: 100; background: var(--bg); display: flex; flex-direction: column;
  max-width: 640px; margin: 0 auto; padding: 16px 16px 0; overflow: hidden; box-shadow: 0 0 0 100vmax var(--bg); }
/* The board's web dialog (parity_w1 web-pw1-search): from 761 px the sheet is a 560 px dialog over a
   dimmed page — the shadow is the veil — with the keyboard's row highlighted by ↑/↓. */
@media (min-width: 761px) {
  .fs { inset: auto; top: 8vh; left: 50%; transform: translateX(-50%); width: 560px; max-width: 560px; max-height: 640px;
    margin: 0; padding: 18px 16px 0; border-radius: 16px; box-shadow: 0 0 0 100vmax rgba(23, 25, 28, .38), 0 24px 60px rgba(23, 25, 28, .24); }
}
.fs-row.fs-hot { background: var(--hair); border-radius: 8px; }
.fs-head { display: flex; align-items: center; gap: 12px; }
.fs-field { flex: 1; min-width: 0; height: 40px; padding: 0 12px; border-radius: 12px; border: 0; background: var(--surface);
  box-shadow: 0 0 0 1px var(--line); color: var(--ink); font-size: 16px; }
.fs-close { border: 0; background: none; color: var(--accent); font-weight: 600; font-size: 16px; cursor: pointer; }
.fs-line { margin: 10px 2px 0; font-size: 13px; color: var(--muted); }
.fs-body { flex: 1; overflow-y: auto; margin-top: 10px; }
.fs-row { display: flex; align-items: center; gap: 12px; padding: 11px 2px; border: 0; border-top: 1px solid var(--hair);
  background: none; width: 100%; text-align: left; color: var(--ink); font: inherit; }
.fs-tell { cursor: pointer; }
.fs-disc { flex: none; width: 40px; height: 40px; border-radius: 50%; background: var(--accent-tint); display: flex; align-items: center; justify-content: center; }
.fs-disc .ico { width: 22px; height: 22px; background: var(--accent); }
.fs-txt { flex: 1; min-width: 0; }
.fs-txt b { font-weight: 600; font-size: 15px; }
.fs-sub { font-size: 13px; color: var(--muted); }
.fs-disc-n { background: var(--hair); }
.fs-disc-n .ico { background: var(--ink); }
.nf { z-index: 6; }
.nf-title { flex: 1; font-size: 17px; font-weight: 600; }
.nf-card { margin-top: 10px; border-radius: 12px; background: var(--surface); }
.nf-name { display: block; width: 100%; box-sizing: border-box; height: 48px; margin-top: 10px; padding: 0 16px; border: 0; border-radius: 12px;
  background: var(--surface); color: var(--ink); font: 600 16px/1 inherit; }
.nf-row { display: flex; align-items: center; min-height: 48px; padding: 0 16px; font-size: 16px; }
.nf-row + .nf-row { border-top: 1px solid var(--hair); }
.nf-label { flex: 1; }
.nf-num { width: 90px; border: 0; background: none; text-align: right; color: var(--ink); font-size: 16px; }
.nf-unit { width: 44px; text-align: right; font-size: 14px; color: var(--muted); }
.nf-opt { margin: 16px 4px 6px; font-size: 12px; text-transform: uppercase; color: var(--muted); }
.nf-note { margin: 10px 4px 0; font-size: 13px; color: var(--bad); }
.nf-cta { height: 52px; margin-top: 8px; border: 0; border-radius: 12px; background: var(--accent); color: var(--accent-ink, #fff); font-size: 16px; font-weight: 600; cursor: pointer; }
.fs-fail { font-size: 12px; color: var(--bad); margin-top: 3px; }
.fs-add { flex: 0 0 32px; width: 32px; height: 32px; border-radius: 50%; border: 0; background: none; cursor: pointer;
  box-shadow: inset 0 0 0 1.5px var(--accent); color: var(--accent); display: flex; align-items: center; justify-content: center; }
.fs-add.fs-done { background: var(--accent); color: var(--surface); }
.fs-add .ico { width: 18px; height: 18px; }
.fs-none, .fs-failed { margin: 14px 2px 10px; font-size: 13px; color: var(--muted); }
.fs-failed { color: var(--bad); }
.fs-retry { border: 0; background: none; color: var(--accent); cursor: pointer; font: inherit; font-weight: 600; }
.fs-source { margin: 0; padding: 8px 2px 12px; font-size: 12px; color: var(--muted); line-height: 1.4; }

/* The busy row ("web-chat-busy", #70): three dots that pulse in turn while the answer is out. */
.thread .dots { display: flex; gap: 6px; padding: 6px 2px; }
.thread .dots i { width: 8px; height: 8px; border-radius: 50%; background: var(--faint);
  animation: k-pulse 1.2s ease-in-out infinite; }
.thread .dots i:nth-child(2) { animation-delay: .2s; }
.thread .dots i:nth-child(3) { animation-delay: .4s; }
@media (prefers-reduced-motion: reduce) { .thread .dots i { animation: none; opacity: .6; } }
`;
