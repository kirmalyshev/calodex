// Chat's own styles — the boards' transcript (`web/chat*.html`, `states-*.html`; pro.css's
// `.thread`/`.me`/`.them`/`.ts`/`.mb` measurements verbatim). What the boards share — the
// composer row, `.ib`, `.bar`, the type helpers, `.card` — is `shell.css.ts`'s; the kit's `.say`,
// `.gname`, `.macs`, `.vs`, `.opt`, `.card.flat`, `.hero`, `.stamp` arrive from
// `kitCss()`; the verbs (`rise`, `grow`) are `motionCss`'s.

import { CHAT, chatCssVars, type ChatLayoutName } from "../../shared/ui/chat.ts";

// The chat's values, under the design's own names: the phone's, then the two wider layouts.
const vars = (layout: ChatLayoutName): string =>
  Object.entries(chatCssVars("light", layout)).map(([k, v]) => `${k}: ${v};`).join(" ");

// The thread, header and field strip share ONE ground; the chat reaches both edges of the window and
// only the list scrolls. Everything here is scoped to \`.thread\`: Home draws a kept line of its own
// with the same \`.me\` classes, and keeps its look.
const threadCss = `
#app:has(.chat:not(.ph)), .wmain:has(.chat:not(.ph)) { background: var(--chat-ground); }
/* the header shares the thread's ground on a phone's width; from the middle one up it stays white */
@media (max-width: ${CHAT.layouts.mid.from - 1}px) {
  #app:has(.chat:not(.ph)) .wtop { background: var(--chat-ground); }
  /* the resting tabs one step darker there: plain muted is under 4.5:1 on that ground */
  #app:has(.chat:not(.ph)) .wnav a:not(.on) { color: var(--me-muted); }
}
.wmain.one:has(.chat:not(.ph)) { max-width: none; padding: 0; overflow: hidden; }
.wmain:has(.chat:not(.ph)) > .wcol { gap: 0; overflow: hidden; min-height: 0; }

.thread { list-style: none; margin: 0; padding: 0 var(--list-inset) 8px; flex: 1; min-height: 0;
  overflow-x: hidden; overflow-y: auto; display: flex; flex-direction: column; }
.thread > li:first-child { margin-top: auto; }
.thread > li { flex: none; margin-top: var(--turn-gap); }
.thread > li.grouped { margin-top: var(--group-gap); }
.thread > li.day { align-self: center; margin-top: 12px; padding: 3px 10px; border-radius: 12px;
  background: var(--day-fill); font-size: var(--day-size); font-weight: 600; }

.thread > li.me, .thread .say > .bub { position: relative; border-radius: var(--bubble-radius);
  padding: var(--bubble-pad-block) var(--bubble-pad-inline); font-size: var(--bubble-size);
  line-height: var(--bubble-line); font-weight: 500; overflow-wrap: anywhere; box-shadow: none;
  filter: drop-shadow(0 1px 1px rgba(0, 0, 0, .22)); }
.thread > li.me { display: block; align-self: flex-end; background: var(--bubble-own);
  max-width: min(var(--bubble-max-width), var(--bubble-max-share)); }
.thread > li.them:not(.opts, .sug) { align-self: flex-start; display: flex; min-width: 0;
  max-width: min(var(--bubble-max-width), var(--bubble-max-share)); }
.thread .say { display: block; min-width: 0; }
.thread .say > .bub { background: var(--bubble-coach); }
.thread p { margin: 0; white-space: pre-wrap; }
.thread .say-p, .thread .say-hi, .thread .saytitle, .thread .said { display: inline; font-size: inherit; font-weight: inherit; }

/* a group: the inner corners close up, and the last one carries the tail */
.thread > li.me.grouped { border-top-right-radius: var(--group-corner); }
.thread > li.them.grouped .bub { border-top-left-radius: var(--group-corner); }
.thread > li.me.joined { border-bottom-right-radius: var(--group-corner); }
.thread > li.them.joined .bub { border-bottom-left-radius: var(--group-corner); }
.thread > li.me.tail { border-bottom-right-radius: 0; }
.thread > li.them.tail .bub { border-bottom-left-radius: 0; }
/* painted as the shadow of an in-bounds box: one hanging outside would widen the bubble */
.thread > li.me.tail::after, .thread > li.them.tail .bub::after { content: ""; position: absolute; bottom: 0;
  width: var(--tail-width); height: var(--tail-height); }
.thread > li.me.tail::after { right: 0; box-shadow: var(--tail-width) 0 0 var(--bubble-own);
  clip-path: path("M8 0C8 8 11 12 16 13L8 13Z"); }
.thread > li.them.tail .bub::after { left: 0; box-shadow: calc(0px - var(--tail-width)) 0 0 var(--bubble-coach);
  clip-path: path("M0 0C0 8 -3 12 -8 13L0 13Z"); }

/* the time and the ticks, on the last line of the words when they fit */
.thread .ts { float: right; display: flex; align-items: center; gap: 3px; margin: 11px 0 -2px 8px; top: 0;
  font-size: var(--meta-size); line-height: var(--meta-line); color: var(--muted); font-weight: 400; white-space: nowrap; }
.thread > li.me, .thread .say > .bub { display: flow-root; }
.thread > li.me > .ts, .thread .bub > .ts { float: right; margin-left: 8px; }
.thread .tick { fill: none; stroke: var(--tick); stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; }
.thread > li.me .dl { margin-top: 6px; }
/* A card over an answer keeps its gap to the words. */
.thread .bub > .mb { margin-bottom: 8px; }
.thread > li.me.pending .said { display: block; }
.thread > li.me.pending .dl { float: left; margin: 9px 0 -2px; font-size: var(--meta-size); font-weight: 500; }

/* a meal is her own bubble: the photos, her words or the dish, the figures, the verdicts */
.thread > li.me:is(.mealb, .pic) { width: var(--meal-width); max-width: 100%; }
.thread > li.me:is(.failed, .refused) { width: min(100%, var(--meal-width)); }
.thread > li.me:is(.mealb, .pic) .said { display: block; }
.thread > li.me.pic { padding: var(--photo-inset) var(--photo-inset) var(--bubble-pad-block); }
.thread > li.me.pic > :not(.hero, .album) { margin-inline: calc(var(--bubble-pad-inline) - var(--photo-inset)); }
.thread > li.me .hero, .thread > li.me .album { display: block; height: var(--photo-height); width: auto; aspect-ratio: auto;
  margin: 0; border-radius: var(--photo-radius); overflow: hidden; background: var(--hair); }
.thread > li.me .hero img { width: 100%; height: 100%; object-fit: cover; display: block; }
.thread > li.me .album { display: grid; gap: ${CHAT.meal.albumGap}px; grid-template: minmax(0, 1fr) / 1fr 1fr; }
.thread > li.me .album.n3 { grid-template: repeat(2, minmax(0, 1fr)) / 2fr 1fr; }
.thread > li.me .album.n3 > img:first-child { grid-row: span 2; }
.thread > li.me .album:is(.n4, .many) { grid-template: none / 1fr 1fr; grid-auto-rows: minmax(0, 1fr); }
.thread > li.me .album img { width: 100%; height: 100%; min-height: 0; object-fit: cover; }
.thread > li.me .cap { display: block; margin-top: 4px; font-size: var(--bubble-size); }
.thread > li.me .card { background: none; box-shadow: none; padding: 0; margin: 0; width: auto; overflow: visible; }
.thread > li.me.pic > .card { margin-top: 6px; margin-inline: calc(var(--bubble-pad-inline) - var(--photo-inset)); }
.thread .card .hr { display: none; }
.thread > li.me .card > .row.between { display: block; }
.thread > li.me .card > .row.between > b { display: block; font-size: var(--name-size); font-weight: 700; }
.thread > li.me .card > .row.between > b:empty { display: none; }
.thread > li.me .card .num { display: flex; align-items: baseline; gap: 4px; margin-top: 4px; }
.thread > li.me .card .num b { font-size: var(--kcal-size); line-height: 1.15; }
.thread > li.me .card .num .m { font-size: var(--verdict-size); }
.thread > li.me .card .macs { gap: 14px; font-size: var(--macro-size); }
.thread > li.me .card .mac .ico { width: 14px; height: 14px; }
.thread > li.me .card .mac .i-protein { background-color: var(--icon-protein); }
.thread > li.me .card .mac .i-carbs { background-color: var(--icon-carbs); }
.thread > li.me .card .mac .i-fat { background-color: var(--icon-fat); }
.thread > li.me .card .vs { display: flex; flex-direction: column; gap: 2px; margin-top: 6px; }
.thread > li.me .card .v { font-size: var(--verdict-size); font-weight: 600; }
.thread > li.me .card .v.good { color: var(--verdict-ok); }
.thread > li.me .card .v.good::before { background: var(--verdict-ok); }
.thread > li.me .card .v:is(.warn, .bad) { color: var(--verdict-high); }
.thread > li.me .card .v:is(.warn, .bad)::before { background: var(--verdict-high); }
.thread > li.me.mealb > .ts { margin-top: -9px; }
.thread > li.me.mealb > .prop + .ts, .thread > li.me.pic:not(.mealb) > .ts { margin-top: 2px; }
.thread .cx-card .dots { padding: 10px 0 2px; }

/* a proposal: her words, the figures, the question, No and Log it */
.thread .prop { display: flex; flex-direction: column; }
.thread .prop > .card { order: 1; }
.thread .prop > .pl-lead { order: 2; margin: 6px 0 0; font-size: var(--quote-size); line-height: var(--quote-line); font-weight: 500; color: var(--ink); }
.thread .prop > :is(.pl-actions, .pl-expired) { order: 3; }
.thread .prop .pl-actions { display: flex; gap: 8px; margin: 6px 0 4px; }
.thread .prop .pl-actions .cta { flex: 1; width: auto; margin: 0; min-height: var(--action-height); font-size: var(--action-size); }
.thread > li.me .said + .prop .card > .row.between > .pl-name { display: none; }
.thread .prop .i-kcal { display: none; }
.thread .prop .pl-macs { margin-top: 0; }

/* her failed send: the red "!" beside the bubble */
.thread .bangw { left: calc(0px - var(--bang-size) - var(--bang-gap) - 11px); }

/* the starter and suggestion cards stand on the ground, not in a bubble */
.thread > li:is(.opts, .sug) { align-self: flex-start; width: 100%; max-width: 560px; margin-left: 0; }

/* the quoted line inside a bubble: it widens the bubble up to the bubble's own limit, then ends in an ellipsis.
   An auto width keeps its words in that sizing; the two percentages fill the bubble and stop at its edge. */
.thread .quote { display: block; width: auto; min-width: 100%; max-width: 100%; margin: 0 0 4px; padding: 2px 8px; border: 0; cursor: pointer;
  border-left: var(--quote-bar) solid var(--accent); border-radius: var(--quote-radius); background: var(--quote-own);
  font: inherit; font-size: var(--quote-size); line-height: var(--quote-line); color: inherit; text-align: left; overflow: hidden; }
.thread .bub .quote { background: var(--quote-coach); }
.thread .quote b, .thread .quote span { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.thread .quote b { color: var(--quote-name); }
.thread > li.found { animation: found 1.2s var(--ease); }
@keyframes found { 30% { filter: brightness(.9) drop-shadow(0 1px 1px rgba(0, 0, 0, .22)); } }

/* a swipe pulls the bubble, the page still scrolls under a finger */
.thread > li[tabindex] { touch-action: pan-y; }
/* the arrow beside a bubble under a mouse: its box touches the bubble, so reaching it does not lose it */
.thread .quick { position: absolute; top: 50%; translate: 0 -50%; width: 52px; height: 44px; border: 0; padding: 0; background: none;
  cursor: pointer; color: var(--accent); }
.thread .quick::before { content: ""; position: absolute; inset: 8px 12px; border-radius: 50%; background: var(--surface);
  box-shadow: 0 1px 3px rgba(23, 25, 28, .24); }
.thread .quick .ico { position: relative; width: 16px; height: 16px; }
.thread > li.me > .quick { right: 100%; }
.thread .bub > .quick { left: 100%; }

/* the arrow a swipe uncovers */
.thread .pulled { position: absolute; top: 50%; right: 0; z-index: -1; width: 28px; height: 28px; border-radius: 50%;
  background: var(--surface); color: var(--accent); display: flex; align-items: center; justify-content: center; }
.thread .pulled .ico { width: 16px; height: 16px; }

/* what the next words answer: the line, the meal, or the line being edited */
.chat .pin { display: flex; align-items: center; gap: 8px; padding: 8px var(--list-inset) 0; }
.chat .pin[hidden] { display: none; }
.chat .pin .rule { flex: none; width: var(--quote-bar); height: var(--pin-thumb); border-radius: 2px; background: var(--accent); }
.chat .pin img { flex: none; width: var(--pin-thumb); height: var(--pin-thumb); object-fit: cover; border-radius: 5px; background: var(--hair); }
.chat .pin div { flex: 1; min-width: 0; font-size: 13px; line-height: 17px; }
.chat .pin b, .chat .pin div span { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.chat .pin b { color: var(--quote-name); }
.chat .pin div span { color: var(--muted); }
.chat .pin .ib { flex: none; width: var(--tap-size); height: var(--tap-size); background: none; box-shadow: none; }

/* the field strip */
.chat .comp { margin: 0; padding: 4px 8px 8px; }
.chat .notice { padding-inline: 8px; }
@media (min-width: ${CHAT.layouts.mid.from}px) { .chat .comp { padding: 8px var(--list-inset) 12px; } }
.chat .compose .ib:first-child { width: var(--send-size); height: var(--field-height); flex-basis: var(--send-size); }
.chat .compose .cfield { padding-right: calc(var(--send-size) + 8px); }
.chat .compose .cfield textarea.box { min-height: var(--field-height); padding: 6px 11px; line-height: var(--field-line, ${CHAT.field.lineHeight}px);
  font-size: var(--field-size); border: 1px solid var(--hair); box-shadow: none; border-radius: var(--field-radius); }
.chat .compose .cfield textarea.box { max-height: calc(var(--field-lines) * var(--field-line, ${CHAT.field.lineHeight}px) + 14px); }
/* A milestone's chip: the look it took from the composer's old file chips. */
.chip { display: flex; align-items: center; gap: 6px; height: 40px; padding: 0 4px 0 10px; border-radius: 16px;
  background: var(--surface); box-shadow: 0 0 0 1px var(--hair); font-size: 13px; min-width: 0; }
/* What will go with the words, over the field; what will not, in red and by name. */
.chat .tray { display: flex; flex-wrap: wrap; gap: 8px; padding: 6px 8px 8px; }
.chat .tray[hidden] { display: none; }
.chat .thumb { position: relative; width: var(--thumb-size); height: var(--thumb-size); border-radius: 10px; flex: none; }
.chat .thumb img { width: 100%; height: 100%; object-fit: cover; border-radius: inherit; display: block; }
.chat .thumb.bad { display: flex; align-items: center; justify-content: center; border: 1.5px solid var(--bad); color: var(--bad); font-size: 12px; font-weight: 700; }
.chat .thumb .x { position: absolute; top: -6px; right: -6px; width: 22px; height: 22px; padding: 0; border: 0; border-radius: 50%;
  display: flex; align-items: center; justify-content: center; background: var(--ink); color: var(--surface); cursor: pointer; }
.chat .thumb .x::after { content: ""; position: absolute; inset: -11px; }
.chat .thumb .x .ico { width: 12px; height: 12px; }
.chat .why { margin: 0; padding: 0 8px 6px; font-size: var(--quote-size); font-weight: 600; color: var(--bad); overflow-wrap: anywhere; }
.chat .droplayer { position: absolute; inset: 8px; z-index: 5; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px;
  border: 2px dashed var(--accent); border-radius: 16px; background: color-mix(in srgb, var(--surface) 92%, transparent); pointer-events: none;
  animation: drop-in var(--drop-duration) ease-out; }
.chat .droplayer[hidden] { display: none; }
.chat .droplayer .ico { width: 32px; height: 32px; color: var(--accent); }
.flying { position: fixed; z-index: 20; object-fit: cover; border-radius: 9px; transform-origin: 0 0; pointer-events: none; }
@keyframes drop-in { from { opacity: 0; } }
.chat .compose .cfield textarea.box:placeholder-shown { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.chat .compose .cfield .ib.p, .chat .compose .cfield .ib.vmic { width: var(--tap-size); height: var(--tap-size); right: -4px; bottom: -4px; }
/* ✕ stands where the paperclip stood: its 44px target centred on the 36px column */
.chat .compose .ib.vmic-x { margin: 0 0 -4px -4px; }
.chat .compose .cfield .ib.p { --disc: var(--accent); background: radial-gradient(circle, var(--disc) 18px, transparent 18.5px); }
.chat .compose .cfield .ib.p .ico { background: var(--accent-ink); }
.chat .compose .cfield:not(.on) .ib.p:not(.vhidden) { opacity: var(--send-idle); }
.chat .compose .cfield.listening textarea.box { padding-left: 44px; }
.chat .compose .cfield.beside textarea.box { padding-right: 44px; }
.chat .compose .cfield.beside .ib.vmic { right: calc(var(--send-size) + 8px); }

/* the round arrow back to the newest line, with the count of answers that came meanwhile */
.jump { position: absolute; right: var(--list-inset); bottom: 8px; z-index: 2; width: var(--tap-size); height: var(--tap-size);
  border: 0; padding: 0; cursor: pointer; color: var(--ink); display: flex; align-items: center; justify-content: center;
  background: radial-gradient(circle, var(--surface) 18px, transparent 18.5px);
  filter: drop-shadow(0 1px 2px rgba(23, 25, 28, .24)); }
.jump[hidden] { display: none; }
.jump .ico { width: 20px; height: 20px; }
.jump .n { position: absolute; top: -2px; right: 0; min-width: 18px; padding: 0 4px; border-radius: 9px;
  background: var(--accent); color: var(--accent-ink); font-size: 11px; font-weight: 700; line-height: 18px; text-align: center; }

/* a bubble's menu: a sheet from the bottom on a phone, a small list at the pointer from the middle width */
.chat .failmenu { position: fixed; inset: auto 8px 8px 8px; margin: 0; padding: 0; min-width: 0; width: auto;
  background: var(--surface); border-radius: var(--r-card); overflow: hidden; gap: 0; }
.chat .failmenu .cta { width: 100%; min-height: 56px; margin: 0; border: 0; border-top: 1px solid var(--hair); border-radius: 0;
  background: var(--surface); box-shadow: none; font-size: 17px; font-weight: 500; }
.chat .failmenu .cta:first-child { border-top: 0; }
.chat .failmenu::backdrop { background: rgba(0, 0, 0, .35); }
@media (min-width: ${CHAT.layouts.mid.from}px) {
  .chat .failmenu { inset: auto; width: var(--pointer-menu); padding: 4px 0; border: 1px solid var(--line); }
  .chat .failmenu::backdrop { background: none; }
  .chat .failmenu .cta { min-height: 36px; justify-content: flex-start; padding: 0 14px; font-size: 14px; border-top: 0; }
  .chat .failmenu .cta:hover { background: var(--day-fill); }
  .chat .failmenu .cta.cancel { display: none; }
}
`;

export const chatCss = `
.chat { ${vars("phone")} }
@media (min-width: ${CHAT.layouts.mid.from}px) { .chat { ${vars("mid")} } }
@media (min-width: ${CHAT.layouts.wide.from}px) { .chat { ${vars("wide")} } }

.chat { position: relative; display: flex; flex-direction: column; height: 100%; min-height: 0; }
.thread-holder { position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column; }

/* #1520 — Telegram's bubbles on the kit's tokens: hers on the accent tint at the right, Calodex's at
   the left. The thread's own values and the shape of a run are threadCss above, off the classes
   the screen's group sets. The time sits inside, bottom-right, sharing the last line when it fits.
   These rules are also Home's kept lines. */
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
.me.mealb .ts, .me.failed .ts, .me.refused .ts, .me.pending .ts { float: none; top: 0; margin: 4px 0 0; text-align: right; }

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

/* The composer sits ON the ground (the boards' pinned row): .comp's own --bg cover is the
   page's, not the chat's. */
.chat .comp { background: var(--chat-ground); }
/* the composer, option A (ieat-app#1633): a bare paperclip left of ONE field at radius 17 with the
   round send INSIDE its right end — grey while empty, the accent once there are words or files — and
   the attached photos as thumbnails above (× with a 44 tap area). */
.chat .compose { gap: 8px; }
.chat .compose .ib:first-child { background: none; box-shadow: none; }
.chat .compose .ib:first-child .ico { background: var(--ink); }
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

/* The load failure ("states-chat-failed"): the coach's line centred in the column's room. */
.chatfail { flex: 1; display: flex; align-items: center; justify-content: center; }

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

/* The busy row: three dots that hop in turn while the answer is out. */
.thread .dots { display: flex; gap: 4px; padding: 8px 2px; }
.thread .dots i { width: 7px; height: 7px; border-radius: 50%; background: var(--muted);
  animation: chat-dot ${CHAT.motion.dotsMs}ms infinite; }
.thread .dots i:nth-child(2) { animation-delay: .16s; }
.thread .dots i:nth-child(3) { animation-delay: .32s; }
@keyframes chat-dot { 0%, 60%, 100% { opacity: .3; transform: none; } 30% { opacity: 1; transform: translateY(-3px); } }
@media (prefers-reduced-motion: reduce) { .thread .dots i { animation: none; opacity: .6; } }
${threadCss}`;
