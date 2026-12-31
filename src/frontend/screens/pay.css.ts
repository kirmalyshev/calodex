// The pay screen's own styles (#263, ieat-app#3465) — the phone's Cal AI sheet, full-screen over
// the app: the nav leaves the tree and the pane is a phone-width column centred at any width (at
// 1440 the same sheet centred, never a split). The sells-nothing fallback still draws the kit's
// plan rows (`payPlansEl`).

import { PAYWALL_PLAN_TYPE } from "../../shared/ui/paywall-typography.ts";

export const payCss = `
body:has(.pay) .wtop { display: none; }
.pay { position: fixed; inset: 0; z-index: 60; background: var(--surface); overflow-y: auto; }
.pay .sheet { min-height: 100%; max-width: 430px; margin: 0 auto; display: flex;
  flex-direction: column; position: relative; }
.pay .x { position: absolute; left: 12px; top: 12px; z-index: 2; }
/* No ground of its own: the kit's .hero beige would show through the mask as an edge (#5879). */
.pay .hero { flex: 1; min-height: 96px; position: relative; background: none; }
.pay .hero img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover;
  display: block; mask-image: linear-gradient(to bottom, #000 35%, transparent);
  -webkit-mask-image: linear-gradient(to bottom, #000 35%, transparent); }
/* The photo fades into the page and the title sits on the fade — no hard edge (Kirill, 24 Nov). */
.pay .cta { border-radius: 999px; }
/* The foot (the phone's s.foot): a hairline over it and the CTA block inside. On B/C the hero is
   gone — the pane takes the whole sheet and loses the border (the phone's B draws none). */
.pay .pane { display: flex; flex-direction: column; padding: 12px 20px
  calc(12px + env(safe-area-inset-bottom, 0px)); }
.pay .sheet:has(.hero) .pane { margin-top: -32px; padding-top: 0; position: relative; }
.pay .sheet:not(:has(.hero)) .pane { flex: 1; padding-top: 76px; }
.pay .pcol { display: flex; flex-direction: column; gap: 16px; flex: 1; }
.pay .pcol h1 { margin: 0 0 6px; }
.pay .pcol h1, .pay .pcol .same.title > .off { text-align: center; font-weight: 600; }
.pay .pcol .same.title > .off, .pay .pcol h1.plans-title { font-size: ${PAYWALL_PLAN_TYPE.titleSize}px; }
.pay .pcol > p { margin: 0; }
/* #5356: both plans' words in one grid cell, the picked one seen: a pick moves nothing. */
.pay .pcol .same { display: grid; }
.pay .pcol .same > * { grid-area: 1 / 1; margin: 0; }
.pay .pcol .same.title { margin-bottom: 6px; }
.pay .pcol .same.title > * { align-self: end; }
.pay .pcol .same > .off { visibility: hidden; }
.pay .pcol > .t12, .pay .pcol > .t13, .pay .pcol .same > .t12 { text-align: center; }
.pay .paylinks { display: flex; justify-content: center; align-items: center; min-height: 32px; }
.pay .paylinks a { color: inherit; text-decoration: underline; }
.pay .paylinks { flex-wrap: wrap; gap: 0 .4em; }
.pay .paylinks .g { white-space: nowrap; }
.pay .foot { display: flex; flex-direction: column; align-items: center; }
.pay .redeem { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 8px; width: 100%; }
.pay .redeem[hidden] { display: none; }
.pay .redeem input { flex: 1 1 140px; min-width: 0; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--line); background: var(--surface); color: var(--ink); font: inherit; }
.pay .redeem p { flex-basis: 100%; text-align: center; margin: 0; }
/* A's plan rows (Cal AI 04, ieat-app#3442): Yearly over Monthly — the trial band on top, the check,
   the name with the billed price and the saving under it, the per-month price on the right. */
.pay .pwp2 { display: flex; flex-direction: column; gap: 10px; }
.pay .plan2 { display: flex; flex-direction: column; background: var(--surface); border-radius: 18px;
  box-shadow: 0 0 0 2px var(--line); cursor: pointer; position: relative; overflow: hidden; }
.pay .plan2 input[type=radio] { position: absolute; opacity: 0; width: 1px; height: 1px; pointer-events: none; }
.pay .plan2:has(>input:checked) { box-shadow: 0 0 0 2px var(--ink); }
.pay .plan2:focus-within { box-shadow: 0 0 0 2px var(--ink); }
.pay .plan2 .band { background: var(--hair); color: var(--ink); font-size: 12px; font-weight: 700;
  letter-spacing: .06em; text-transform: uppercase; text-align: center; padding: 4px 0; }
.pay .plan2:has(>input:checked) .band { background: var(--ink); color: var(--surface); }
.pay .plan2 .nr { display: flex; align-items: center; gap: 12px; padding: 14px; }
.pay .plan2 .ck { width: 22px; height: 22px; flex: 0 0 22px; border-radius: 50%;
  box-shadow: inset 0 0 0 1.5px var(--line); position: relative; }
.pay .plan2:has(>input:checked) .ck { background: var(--accent); box-shadow: none; }
.pay .plan2:has(>input:checked) .ck::after { content: ""; position: absolute; left: 7px; top: 3px;
  width: 6px; height: 11px; border: solid #fff; border-width: 0 2px 2px 0; transform: rotate(45deg); }
.pay .plan2 .nmc { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.pay .plan2 .nm { font-size: 16px; font-weight: ${PAYWALL_PLAN_TYPE.nameWeight}; }
.pay .plan2 .billed { font-size: 15px; font-weight: 500; color: var(--ink); overflow-wrap: anywhere; }
.pay .plan2 .save { font-size: 13px; font-weight: 400; color: var(--muted); }
.pay .plan2 .pm { font-size: 17px; font-weight: 600; color: var(--ink); white-space: nowrap; flex-shrink: 0; text-align: right; }
/* pay-cal-a-newyear (ieat-app#3606): the regular yearly price struck and muted, the promotion's in ink 500. */
.pay .plan2 .billed s { color: var(--muted); font-weight: 400; }
.pay .plan2 .billed b { font-weight: 500; font-size: 15px; color: var(--ink); }
/* B's timeline (Cal AI 06): a dot per step with its icon, the rail between them — the second rail
   is the line's colour, like the phone's stepRailOff. */
/* margin: auto 0 centres the timeline in the column's free height (ieat-app#3505) — the phone's
   s.tryMid: no photo on B, so nothing floats between the title and the CTA block. */
.pay .tl { list-style: none; margin: auto 0; padding: 0; }
.pay .tl li { position: relative; display: grid; grid-template-columns: 36px 1fr; column-gap: 14px;
  padding-bottom: 20px; }
.pay .tl li:last-child { padding-bottom: 0; }
.pay .tl li .td { grid-row: span 2; width: 36px; height: 36px; border-radius: 50%;
  background: var(--accent); display: flex; align-items: center; justify-content: center; }
.pay .tl li .td .ico { width: 18px; height: 18px; background: var(--accent-ink); }
.pay .tl li:not(:last-child)::after { content: ""; position: absolute; left: 16px; top: 36px;
  bottom: 2px; width: 4px; background: var(--accent); }
.pay .tl li:nth-child(2)::after { background: var(--line); }
.pay .tl li b { font-size: 16px; font-weight: 600; }
.pay .tl li .num { font-size: 14px; font-weight: 600; }
.pay .nopay { display: flex; align-items: center; justify-content: center; gap: 8px;
  font-weight: 600; }
.pay .nopay .ico { width: 16px; height: 16px; background: var(--ink); }
`;
