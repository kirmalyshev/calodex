// The admin page, as one self-contained string.
//
// No build step, no bundler, no CDN. A backend admin that needs its own toolchain is a backend
// admin that stops working the first time nobody has run `npm install` in eight months — and the
// content-security-policy this is served under blocks external anything on purpose.
//
// TWO RULES IN THE SCRIPT BELOW, both of which have teeth:
//
//  - Server data reaches the DOM through `.value` and `.textContent`, NEVER `innerHTML`. The thing
//    being edited here is copy that a previous admin typed; rendering it as markup would make this
//    page a stored-XSS sink pointed at the one browser session holding the admin token.
//  - The token lives in `sessionStorage`, not `localStorage`. It should not outlive the tab.
//
// String concatenation rather than template literals inside the script, because this whole file is
// a template literal and nesting them is how a page ends up half-evaluated on the server.

/**
 * The page, under a nonce.
 *
 * A FUNCTION SINCE #391b, and the reason is the credential it now holds. This page used to take a
 * string somebody typed; it now obtains a BEARER for an account, on an origin that also serves the
 * web application and the API. A script injected here is therefore worth every credential at once,
 * so the policy on the response is `default-src 'none'` with a per-request nonce and NO
 * `'unsafe-inline'` — and a nonce cannot come from a constant.
 */
import { ADMIN_PUSH_MAX_RECIPIENTS, currentBrand, LANG_LABEL, PUSH_ROUTES } from "@eait/shared";
import { fontFaces } from "@eait/shared/design";
import { lightVars } from "@eait/shared/palette";
import { brandSvg } from "@eait/shared/ui/icons";
import { ADMIN_PUSH_LOG_MAX } from "../engine/push-open.ts";

export const adminPage = (nonce: string): string => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${currentBrand().name} — onboarding admin</title>
<!-- The mark, served from this origin: api/routes.ts answers /icon.svg, /apple-touch-icon.png and
     /favicon.ico before resolveUserId, so none of these is a 401 the way an unlinked
     /favicon.ico request once was. -->
<link rel="icon" href="/favicon.ico" sizes="64x64">
<link rel="icon" href="/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<style nonce="${nonce}">
/* THE TOKENS COME FROM shared/palette.ts, and the typeface from shared/design.ts, exactly as the
   web application takes them (frontend/server/index.ts): Register P, one copy. The hand-rolled dark
   set this page carried was a second palette to keep in step with the first, and it was the one
   that did not match anything the product ships. Light only, like the other web surfaces. The
   typeface files are served by /start (public, whitelisted by name), so font-src 'self' is all the
   CSP adds. */
:root { ${lightVars}
  --sans: "Montserrat", -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, Roboto, Helvetica, Arial, sans-serif;
  --r-card: 12px; --r-ctl: 10px; --r-btn: 8px;
  --shadow: 0 1px 2px rgba(23,25,28,.06), 0 8px 24px -16px rgba(23,25,28,.18);
}
${fontFaces("/start/assets/fonts")}
* { box-sizing: border-box; }
html, body { margin: 0; background: var(--bg); color: var(--ink); }
body { font: 400 13px/1.4 var(--sans); -webkit-font-smoothing: antialiased; }
h1 { font-size: 22px; font-weight: 700; letter-spacing: -0.02em; margin: 0; }
h2 { font-size: 15px; font-weight: 700; letter-spacing: -0.01em; margin: 28px 0 8px; }
h3 { font-size: 13px; font-weight: 700; margin: 20px 0 8px; }
a { color: inherit; }
code { font-size: 12px; }
.hidden { display: none !important; }
.muted { color: var(--muted); font-size: 13px; }
p.muted { max-width: 78ch; margin: 0 0 10px; }
.status { color: var(--muted); font-size: 13px; }

/* ── the shell: a left nav on a desk, a switcher on a phone ── */
.adm { display: flex; min-height: 100vh; }
.anav {
  width: 216px; flex: 0 0 216px; background: var(--surface); border-right: 1px solid var(--hair);
  padding: 18px 12px; display: flex; flex-direction: column; gap: 2px;
  position: sticky; top: 0; height: 100vh; overflow-y: auto;
}
.brand { display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 15px; letter-spacing: -0.02em; }
.appicon { display: block; flex: 0 0 auto; }
.brand small { font-weight: 600; font-size: 11px; color: var(--muted); letter-spacing: .06em; text-transform: uppercase; }
.anav .brand { padding: 0 10px 14px; }
.anav h6 { margin: 14px 10px 4px; font-size: 11px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); }
.anav a {
  display: flex; align-items: center; justify-content: space-between; height: 32px; padding: 0 10px;
  border-radius: 8px; color: var(--ink); font-weight: 500; text-decoration: none;
}
.anav a:hover { background: var(--bg); }
.anav a.on { background: var(--accent-tint); color: var(--accent); font-weight: 600; }
.anav a b { font-size: 11px; font-weight: 600; color: var(--warn); background: var(--warn-tint); border-radius: 9px; padding: 1px 7px; }
.anav .who { margin-top: auto; padding: 10px; font-size: 12px; color: var(--muted); border-top: 1px solid var(--hair); }
.atop {
  display: none; align-items: center; gap: 10px; height: 52px; padding: 0 14px; background: var(--surface);
  border-bottom: 1px solid var(--hair); position: sticky; top: 0; z-index: 2;
}
.atop select { width: auto; margin-left: auto; font-weight: 600; max-width: 60%; }
.amain { flex: 1; min-width: 0; }
.ahead { display: flex; align-items: center; gap: 12px; padding: 20px 28px 14px; }
.abody { padding: 0 28px 28px; }
.view > .vbody > :first-child { margin-top: 0; }
@media (max-width: 760px) {
  .adm { flex-direction: column; }
  .anav { display: none; }
  .atop { display: flex; }
  .ahead { padding: 14px 14px 10px; }
  .ahead h1 { font-size: 20px; }
  .abody { padding: 0 14px 20px; }
}

/* ── the gate and the denied card: one card, centred ── */
.center { min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 16px; }
.gatecard { width: 100%; max-width: 420px; padding: 28px; margin: 0; display: flex; flex-direction: column; gap: 12px; }
.gatecard .brand { font-size: 17px; }
.gatecard h2 { margin: 0; font-size: 17px; }
.gatecard p { margin: 0; color: var(--muted); }
.gatecard .actions { margin-top: 4px; }
.gate-error { color: var(--bad); font-size: 13px; }

/* ── the primitives ── */
/* Cards, and a card that is only a frame for a table. */
.card {
  background: var(--surface); border-radius: var(--r-card); box-shadow: 0 0 0 1px var(--hair);
  padding: 16px; margin-bottom: 12px; min-width: 0;
}
.card.flush { padding: 0; overflow: hidden; }
.card header { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; flex-wrap: wrap; }
.card header .id { font-weight: 700; letter-spacing: -0.01em; }
.card header .grow { flex: 1; }

/* Buttons: default, primary, danger. A link that acts like one wears .btn. */
button, a.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 32px; padding: 0 12px;
  border: 0; border-radius: var(--r-btn); background: var(--surface); color: var(--ink);
  box-shadow: 0 0 0 1px var(--line); font: 600 13px var(--sans); white-space: nowrap; cursor: pointer; text-decoration: none;
}
button:hover, a.btn:hover { box-shadow: 0 0 0 1px var(--muted); }
button.primary, a.btn.primary { background: var(--accent); color: var(--accent-ink); box-shadow: none; }
button.primary:hover, a.btn.primary:hover { filter: brightness(1.08); }
button.danger { color: var(--bad); box-shadow: 0 0 0 1px var(--bad); }
button.small { height: 26px; padding: 0 9px; font-size: 12px; }
a.btn.big { height: 40px; padding: 0 20px; }
button:disabled { opacity: .45; cursor: default; }
button:focus-visible, a:focus-visible, select:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

/* Status chip. Neutral by default; g is on plan, w needs a look, b is wrong. */
.chip {
  display: inline-flex; align-items: center; gap: 6px; height: 22px; padding: 0 8px; border-radius: 11px;
  font-size: 12px; font-weight: 600; background: var(--bg); color: var(--muted); box-shadow: 0 0 0 1px var(--hair); white-space: nowrap;
}
.chip::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.chip.n::before { display: none; }
.chip:empty { display: none; }
.chip.g { background: var(--accent-tint); color: var(--accent); box-shadow: none; }
.chip.w { background: var(--warn-tint); color: var(--warn); box-shadow: none; }
.chip.b { background: var(--bad-tint); color: var(--bad); box-shadow: none; }

/* Inputs. */
label { display: block; font-size: 12px; font-weight: 600; color: var(--muted); margin: 10px 0 4px; }
input:not([type=checkbox]), textarea, select {
  width: 100%; min-width: 0; height: 32px; padding: 0 10px; border: 0; border-radius: var(--r-btn);
  background: var(--surface); color: var(--ink); box-shadow: inset 0 0 0 1px var(--line); font: 400 13px var(--sans);
}
textarea { height: auto; min-height: 64px; padding: 8px 10px; line-height: 1.45; resize: vertical; }
input::placeholder, textarea::placeholder { color: var(--faint); }
input:focus, textarea:focus, select:focus { outline: 2px solid var(--accent); outline-offset: -1px; }
input[type=checkbox] { width: auto; accent-color: var(--accent); }
.checks { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 13px; }
.checks label { display: flex; gap: 4px; align-items: center; margin: 0; font-weight: 500; color: var(--ink); }
.row { display: flex; gap: 10px; margin-bottom: 8px; }
.row > * { flex: 1; min-width: 0; }
.row > button { flex: 0 0 auto; }
.row.flexwrap { flex-wrap: wrap; align-items: flex-start; align-content: flex-start; }
.row.flexwrap > * { flex: 1 1 140px; }
.row.flexwrap > button { flex: 0 0 auto; }

/* Tables live in a card and scroll INSIDE it: the page never scrolls sideways. */
.scrollx { overflow-x: auto; max-width: 100%; }
table { width: 100%; border-collapse: collapse; font-size: 13px; }
th { text-align: left; font-size: 11px; font-weight: 600; letter-spacing: .04em; text-transform: uppercase; color: var(--muted); padding: 8px 12px; border-bottom: 1px solid var(--hair); white-space: nowrap; background: var(--surface); }
td { padding: 9px 12px; border-bottom: 1px solid var(--hair); white-space: nowrap; }
tr:last-child td { border-bottom: 0; }
th.r, td.r { text-align: right; font-variant-numeric: tabular-nums; }
td.drop { color: var(--bad); }
td.empty { white-space: normal; text-align: center; color: var(--muted); padding: 28px 12px; }
#users tbody tr, #diary tbody tr, #rec-list tbody tr { cursor: pointer; }
#users tbody tr:hover td, #diary tbody tr:hover td, #rec-list tbody tr:hover td { background: var(--bg); }
/* ── Campaigns: the list on the left, the open campaign on the right ── */
.hacts { margin-left: auto; display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
.hacts .wide { display: inline; }
.camps { display: flex; align-items: flex-start; gap: 16px; margin-bottom: 12px; }
.camps-l { flex: 0 0 440px; min-width: 0; }
.camps-r { flex: 1 1 auto; min-width: 0; margin-bottom: 0; }
.alist { margin-bottom: 0; }
.alist button.citem {
  display: flex; width: 100%; height: auto; justify-content: flex-start; gap: 10px; padding: 11px 14px; border-radius: 0;
  box-shadow: none; background: transparent; border-bottom: 1px solid var(--hair); text-align: left; white-space: normal; font-weight: 400;
}
.alist button.citem:last-child { border-bottom: 0; }
.alist button.citem:hover { background: var(--bg); box-shadow: none; }
.alist button.citem.on, .alist button.citem.on:hover { background: var(--accent-tint); }
.alist button.citem:focus-visible { outline-offset: -2px; }
.citem .t { flex: 1; min-width: 0; }
.citem .t b { display: block; font-weight: 600; overflow-wrap: anywhere; }
.citem .t > span { font-size: 12px; color: var(--muted); }
.abar { height: 6px; border-radius: 3px; background: var(--hair); overflow: hidden; width: 64px; flex: 0 0 64px; }
.abar i { display: block; height: 100%; background: var(--accent); }
.ph { display: flex; align-items: center; gap: 10px; padding: 14px 16px; border-bottom: 1px solid var(--hair); }
.ph b { font-size: 15px; min-width: 0; overflow-wrap: anywhere; }
.ph .grow { flex: 1; }
.ph .hint { font-size: 12px; color: var(--muted); }
.pb { padding: 14px 16px; display: flex; flex-direction: column; gap: 14px; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.cmeta { display: flex; flex-wrap: wrap; gap: 4px 18px; color: var(--muted); }
.cmeta b { color: var(--ink); }
.pb p, .pb .card { margin: 0; }
.cfine { font-size: 12px; color: var(--muted); }
.aerr.ok { background: var(--accent-tint); color: var(--accent); }
.mwrap { position: relative; }
.amenu {
  position: absolute; right: 0; top: 38px; z-index: 2; min-width: 200px; padding: 4px; display: flex; flex-direction: column;
  background: var(--surface); border-radius: 10px; box-shadow: 0 0 0 1px var(--hair), 0 12px 32px -12px rgba(23,25,28,.3);
}
.amenu button { width: 100%; justify-content: flex-start; height: 32px; padding: 0 10px; border-radius: 6px; box-shadow: none; background: transparent; font-weight: 500; }
.amenu button:hover { background: var(--bg); box-shadow: none; }
.amenu button.d { color: var(--bad); }
.amenu hr { border: 0; border-top: 1px solid var(--hair); margin: 4px 0; width: 100%; }
button.dd { background: var(--bad); color: #fff; box-shadow: none; }
button.dd:hover { filter: brightness(1.08); box-shadow: none; }
.cnew { max-width: 900px; }
.cgrid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; }
.cform label { margin: 0 0 4px; }
.cform .grp { font-size: 12px; font-weight: 600; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); }
.cform .flags { display: flex; flex-wrap: wrap; gap: 12px 16px; }
.cform .field { display: flex; flex-direction: column; min-width: 0; }
.cform .cfoot { display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
.checks .cchip {
  position: relative; display: inline-flex; align-items: center; height: 22px; padding: 0 8px; border-radius: 11px; margin: 0; cursor: pointer;
  font-size: 12px; font-weight: 600; background: var(--bg); color: var(--muted); box-shadow: 0 0 0 1px var(--hair);
}
.cchip input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
.checks .cchip:has(input:checked) { background: var(--accent-tint); color: var(--accent); box-shadow: none; }
.checks .cchip:has(input:focus-visible) { outline: 2px solid var(--accent); outline-offset: 2px; }
.cform .promo { display: flex; align-items: center; gap: 8px; }
@media (max-width: 760px) {
  .camps { flex-direction: column; align-items: stretch; gap: 10px; }
  .camps-l { flex: none; }
  .alist { max-height: 300px; overflow-y: auto; }
  .cgrid { grid-template-columns: 1fr; }
}
@media (max-width: 600px) { .hacts .wide { display: none; } .hacts button { height: 26px; padding: 0 9px; font-size: 12px; } }
/* Push templates: the grid, filtered to what needs a look, with the editor beside it. */
#push-grid { scroll-padding-left: 120px; }
#push-grid table td, #push-grid table th { padding: 8px 6px; text-align: center; white-space: nowrap; }
#push-grid table td:first-child, #push-grid table th:first-child { text-align: left; padding-left: 14px; }
#push-grid td:first-child, #push-grid th:first-child { position: sticky; left: 0; background: var(--surface); white-space: normal; min-width: 150px; max-width: 190px; }
#push-grid td:first-child .chip { margin: 3px 4px 0 0; height: 20px; font-size: 11px; }
.cell { height: 22px; padding: 0 8px; border-radius: 11px; font-size: 11px; font-weight: 600; box-shadow: none; background: transparent; color: var(--muted); }
.cell:hover { box-shadow: 0 0 0 1px var(--muted); }
.cell.reviewed { padding: 0 6px; font-size: 13px; }
.cell.draft { background: var(--warn-tint); color: var(--warn); }
.cell.missing { background: var(--bad-tint); color: var(--bad); }
.cell.sel { outline: 2px solid var(--accent); outline-offset: 2px; }
.bh { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-bottom: 1px solid var(--hair); }
.bh .grow { flex: 1; }
#push-edit .pb { gap: 4px; }
#push-edit .pb label { margin: 8px 0 0; }
#push-edit .btns { margin-top: 10px; }
.pane-note { font-size: 12px; color: var(--muted); }

/* The three states every view can be in besides its content: loading, empty, error. */
.sk { background: var(--surface); border-radius: var(--r-card); box-shadow: 0 0 0 1px var(--hair); overflow: hidden; }
.sk-row { display: flex; gap: 14px; padding: 13px 14px; border-bottom: 1px solid var(--hair); }
.sk-row:last-child { border-bottom: 0; }
.sk-row i { display: block; height: 10px; border-radius: 5px; background: var(--hair); width: 90px; }
.sk-row i:nth-child(2) { width: 40px; }
.sk-row i:nth-child(3) { width: 56px; }
.sk-row i:nth-child(4) { width: 64px; }
.astate { display: flex; flex-direction: column; align-items: center; gap: 8px; padding: 40px 20px; text-align: center; color: var(--muted); }
.astate b { color: var(--ink); font-size: 14px; }
.aerr { display: flex; align-items: center; gap: 10px; padding: 10px 14px; background: var(--bad-tint); color: var(--bad); font-weight: 500; border-radius: var(--r-ctl); }
.aerr .sp { flex: 1; }
.aerr button { color: var(--ink); }
.aerr-note { margin: 8px 14px 0; }
.errors { background: var(--bad-tint); color: var(--bad); border-radius: var(--r-ctl); padding: 12px 14px; margin-bottom: 14px; }
.errors ul { margin: 6px 0 0; padding-left: 18px; }
.errors li { font-size: 13px; }

/* Parts of the views that are still the old panels, in the new vocabulary. */
.options { border-top: 1px solid var(--hair); margin-top: 14px; padding-top: 10px; }
.opt { display: flex; gap: 10px; align-items: center; margin-bottom: 6px; }
.opt code { color: var(--care); min-width: 84px; }
.opt input { flex: 1; }
.line { display: flex; flex-wrap: wrap; gap: 4px 10px; padding: 6px 0; border-bottom: 1px solid var(--hair); font-size: 13px; }
.line:last-child { border-bottom: 0; }
.line .who { flex: 0 0 52px; color: var(--muted); }
.line .when { margin-left: auto; color: var(--faint); white-space: nowrap; }
.line .how { color: var(--faint); white-space: nowrap; }
.line.them .who { color: var(--care); }
img.shot { max-width: min(260px, 100%); border-radius: 8px; margin: 8px 8px 0 0; vertical-align: top; }
#composer .row { flex-wrap: wrap; align-items: center; }
#composer .row > * { flex: 1 1 160px; }
#composer .row > button { flex: 0 0 auto; }
@media (max-width: 600px) {
  #composer .row > *, #composer .row > button { flex: 1 1 100%; }
}
pre { overflow-x: auto; max-width: 100%; }

/* ── Accounts: the list, and the pane that opens beside it (a second screen on a phone) ── */
.split { display: flex; gap: 16px; align-items: flex-start; }
.split > .acol { flex: 1; min-width: 0; }
.sbar { display: flex; gap: 8px; padding: 10px 14px; border-bottom: 1px solid var(--hair); }
.sbar input { flex: 1; }
.sbar select { width: auto; flex: none; }
.foot { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-top: 1px solid var(--hair); font-size: 12px; color: var(--muted); }
.foot.flat { padding: 10px 0 0; border-top: 0; }
.foot .grow { flex: 1; }
.card.flush > .astate { border: 0; }
#users input[type=checkbox] { width: 16px; height: 16px; margin: 0; }
#users tbody tr.on td, #rec-list tbody tr.on td { background: var(--accent-tint); }
.apane {
  flex: 0 0 420px; width: 420px; background: var(--surface); border-radius: var(--r-card); box-shadow: 0 0 0 1px var(--hair);
  overflow: hidden; position: sticky; top: 12px; min-width: 0;
}
.apane > .ph .t { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.amono { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; }
.aseg { display: inline-flex; align-self: flex-start; max-width: 100%; overflow-x: auto; padding: 2px; border-radius: 9px; background: var(--bg); box-shadow: inset 0 0 0 1px var(--hair); }
.aseg button { flex: none; }
.aseg button { height: 28px; padding: 0 10px; border-radius: 7px; background: transparent; box-shadow: none; font-size: 12px; color: var(--muted); }
.aseg button:hover { box-shadow: none; color: var(--ink); }
.aseg button.on { background: var(--surface); color: var(--ink); box-shadow: 0 1px 2px rgba(23,25,28,.08); }
.aseg .rng { display: inline-flex; align-items: center; gap: 4px; padding: 0 2px; margin: 0; }
.aseg .rng-l { font-size: 11px; color: var(--muted); }
.aseg .rng input { height: 28px; width: 132px; padding: 0 6px; border: 0; border-radius: 7px; background: var(--surface); box-shadow: 0 0 0 1px var(--hair); font-size: 12px; color: var(--ink); }
.aseg .rng-note { align-self: center; padding: 0 6px; font-size: 11px; color: var(--muted); white-space: nowrap; }
.tab { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
.kvs { display: flex; flex-direction: column; gap: 6px; }
.kv { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.kv > span:last-child { text-align: right; min-width: 0; overflow-wrap: anywhere; }
.sect { display: flex; flex-direction: column; gap: 6px; border-top: 1px solid var(--hair); padding-top: 10px; margin-top: 10px; }
.sect.kv { flex-direction: row; }
.sect p { margin: 0; }
.sect .row { margin: 0; }
.muted.warn { color: var(--warn); margin: 0; font-size: 12px; }
button.quiet { box-shadow: none; color: var(--muted); }
.ahead .back { margin-left: auto; }
.asw { width: 34px; height: 20px; padding: 0; border-radius: 10px; background: var(--line); box-shadow: none; position: relative; flex: 0 0 34px; }
.asw:hover { box-shadow: none; }
.asw::after { content: ""; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(0,0,0,.2); }
.asw.on { background: var(--accent); }
.asw.on::after { left: 16px; }
/* ── Numbers, Pushes, Funnel, Food database: KPI cards over a box, the boards' admin-numbers family ── */
.nv { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.nv > .card, .nv > p.muted { margin: 0; }
.nv > p.muted { font-size: 12px; }
.ahead .aseg { margin-left: auto; }
.ahead { flex-wrap: wrap; }
#head-window { flex-wrap: wrap; min-width: 0; align-items: center; }
.akpi { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; min-width: 0; }
.akpi.k3 { grid-template-columns: repeat(3, 1fr); }
.akpi > div { background: var(--surface); border-radius: var(--r-card); box-shadow: 0 0 0 1px var(--hair); padding: 12px 14px; min-width: 0; }
.akpi .k { font-size: 12px; color: var(--muted); font-weight: 500; }
.akpi .v2 { font-size: 22px; font-weight: 700; letter-spacing: -.02em; font-variant-numeric: tabular-nums; margin-top: 2px; }
.akpi .v2 small { font-size: 13px; font-weight: 400; letter-spacing: 0; color: var(--muted); }
.akpi .dl { font-size: 12px; font-weight: 600; color: var(--muted); }
.akpi .dl.up { color: var(--accent); }
.akpi .dl.dn { color: var(--bad); }
.akpi .dl.warn { color: var(--warn); }
.akpi i { display: block; height: 12px; width: 60%; border-radius: 6px; background: var(--hair); }
.akpi i + i { width: 40%; margin-top: 10px; }
tr.tot td { font-weight: 600; background: var(--bg); }
.abar.wide { width: 160px; flex-basis: 160px; }
.fp { padding: 6px 14px 10px; }
.vs { padding: 4px 14px 10px; }
.vs .vs-grid { display: grid; grid-template-columns: minmax(0, 1fr) 110px minmax(0, 1fr); gap: 8px; align-items: center; }
.vs .vs-head { padding: 10px 0; }
.vs select { width: 100%; }
.vs .chip::before { display: none; }
#versions-dims { max-width: none; display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 6px; }
.vs .vs-mid { text-align: center; justify-self: center; }
.vs .vs-step { padding: 10px 0; border-top: 1px solid var(--hair); }
.vs .vs-name { font-weight: 600; margin-bottom: 6px; }
.vs .vs-side { display: flex; align-items: center; gap: 8px; font-variant-numeric: tabular-nums; }
.vs .vs-side .abar { flex: 1; min-width: 0; width: auto; }
.vs .vs-side b { min-width: 30px; text-align: right; }
.vs .vs-side span { min-width: 34px; text-align: right; }
@media (max-width: 600px) { #versions-dims { grid-template-columns: 1fr 1fr; } .vs .vs-grid { grid-template-columns: minmax(0, 1fr) 58px minmax(0, 1fr); } }
.fp .fp-st { display: grid; grid-template-columns: 28px minmax(120px, 1.1fr) minmax(120px, 1.4fr) 64px 64px 64px; gap: 10px; align-items: center; padding: 9px 0; }
.fp .fp-st.fp-hd { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); border-bottom: 1px solid var(--hair); padding: 10px 0 6px; }
.fp .fp-n { width: 22px; height: 22px; border-radius: 50%; background: var(--hair); font-size: 12px; display: grid; place-items: center; }
.fp .fp-nm { font-weight: 600; }
.fp .fp-nm small { display: block; font-weight: 400; font-size: 12px; color: var(--muted); }
.fp .fp-r { text-align: right; font-variant-numeric: tabular-nums; }
.fp .fp-cnt { font-weight: 600; }
.fp .fp-bar { height: 12px; background: var(--hair); border-radius: 6px; overflow: hidden; }
.fp .fp-bar i { display: block; height: 100%; background: var(--accent); }
.fp .fp-gap { margin-left: 38px; height: 22px; display: flex; align-items: center; padding-left: 12px; border-left: 2px solid var(--bad); font-size: 12px; color: var(--bad); }
.fp .fp-gap.fp-big { background: var(--bad-tint); font-weight: 600; border-radius: 0 6px 6px 0; }
.fp .fp-gap.fp-jump { cursor: pointer; }
.fp .fp-gap.fp-jump:hover { text-decoration: underline; }
.fp .fp-gap em { font-style: normal; color: var(--muted); margin-left: 6px; }
.fp .fp-st.fp-fin .fp-nm { color: var(--accent); }
.fp .fp-st.fp-fin .fp-n { background: var(--accent); color: #fff; }
.fp .fp-pc { display: none; }
.fp .fp-pay { margin: 2px 0 4px 38px; padding-top: 8px; border-top: 1px dashed var(--hair); font-size: 12px; }
/* The per-account funnel + one account's flow (#812). */
.fa { padding: 4px 0 8px; }
.fa-box { padding: 6px 14px; }
.fa-h { padding: 10px 14px 8px; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); border-bottom: 1px solid var(--hair); }
.fa-filter { padding: 8px 14px 0; }
.fa-filter .chip { cursor: pointer; }
.fa-row { display: flex; flex-wrap: wrap; gap: 4px 14px; align-items: baseline; padding: 10px 14px; border-bottom: 1px solid var(--hair); cursor: pointer; }
.fa-row:hover { background: var(--bg); }
.fa-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
.fa-row .id { font: 12px ui-monospace, SFMono-Regular, Menlo, monospace; }
.fa-row .meta, .fa-sum .meta { flex: 1 1 120px; min-width: 0; }
.fa-row .s, .fa-sum .s { font-size: 13px; }
.fa-flags { display: inline-flex; gap: 4px; flex-wrap: wrap; }
.fa-chev { color: var(--muted); }
.fa-sum { display: flex; flex-wrap: wrap; gap: 4px 14px; align-items: baseline; padding: 10px 14px; }
.fa-th { display: none; }
/* Above a phone's width the account rows sit on the Accounts table's grid, one column each —
   the stacked flex line stays for narrow, where wrapping is what reads. */
@media (min-width: 721px) {
  .fa-th, .fa-row { display: grid; grid-template-columns: 92px 100px 64px 150px minmax(80px,1fr) auto 14px; column-gap: 12px; align-items: baseline; }
  .fa-th { display: grid; padding: 8px 14px 4px; border-bottom: 1px solid var(--hair); color: var(--muted); font-size: 10px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; }
  .fa-row .meta { display: none; }
}
@media (max-width: 720px) { .fa-row .cl, .fa-row .cc { display: none; } }
.fa-open { border-bottom: 1px solid var(--hair); padding: 4px 14px 12px; background: var(--bg); }
.fa-foot { display: flex; align-items: center; gap: 12px; padding: 8px 14px 2px; }
.fl { padding: 4px 14px 10px; }
.fl-s { padding: 8px 0; }
.fl-s + .fl-s { border-top: 1px dashed var(--hair); }
.fl-h { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: var(--muted); padding-bottom: 4px; }
.fl-ev { display: grid; grid-template-columns: min(180px, 35%) 1fr 44px; gap: 10px; align-items: baseline; padding: 4px 0; font-size: 13px; }
.fl-p { font-weight: 600; min-width: 0; }
.fl-p small { display: block; font-weight: 400; font-size: 11px; color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
.fl-a { display: inline-flex; flex-wrap: wrap; gap: 4px; align-items: baseline; min-width: 0; }
.fl-a em { font-style: normal; color: var(--muted); }
.fl-t { text-align: right; color: var(--muted); font-variant-numeric: tabular-nums; }
.fl-copy { grid-column: 1 / -1; font-size: 12px; color: var(--muted); }
.fl-copy summary { cursor: pointer; }
.fl-copy pre { margin: 4px 0 0; padding: 8px 10px; border-radius: 6px; background: var(--hair); color: var(--ink); white-space: pre-wrap; font: inherit; }
.srow { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; align-items: center; gap: 10px; padding: 11px 14px; border-bottom: 1px solid var(--hair); }
.srow:last-child { border-bottom: 0; }
.srow .t { min-width: 0; overflow-wrap: anywhere; }
.srow .t b { display: block; font-weight: 600; }
.srow .t > span { font-size: 12px; color: var(--muted); }
.srow input[type=number] { width: 96px; }
.srow > .chip { justify-self: start; }
@media (max-width: 600px) { .srow { grid-template-columns: minmax(0, 1fr) auto; } .srow .t { grid-column: 1 / -1; } }
.nv.food { max-width: 720px; }
.pb.flips { gap: 6px; }
@media (max-width: 760px) { #head-window { order: 3; width: 100%; margin-left: 0; } #range-zone, #range-note { white-space: normal; } .abar.wide { width: 72px; flex-basis: 72px; } #view-numbers .ph b, #view-pushes .ph b, #view-funnel .ph b { white-space: nowrap; } #pushes-zone { display: none; } #view-promo-codes .row.flexwrap > * { flex: 1 1 100%; } }
@media (max-width: 600px) {
  .fp .fp-st.fp-hd { display: none; }
  .fp .fp-st { grid-template-columns: 28px 1fr auto; grid-template-areas: "n nm cnt" ". bar bar" ". pc pc"; row-gap: 6px; }
  .fp .fp-st .fp-n { grid-area: n; } .fp .fp-st .fp-nm { grid-area: nm; } .fp .fp-st .fp-cnt { grid-area: cnt; font-size: 16px; font-weight: 700; }
  .fp .fp-st .fp-bar { grid-area: bar; } .fp .fp-st .fp-pc { grid-area: pc; display: block; font-size: 12px; color: var(--muted); }
  .fp .fp-st .fp-c1, .fp .fp-st .fp-c2 { display: none; }
}
@media (max-width: 760px) { #metrics th, #metrics td, #pushes th, #pushes td { padding: 8px 10px; } }
@media (max-width: 760px) { .akpi:not(.k3) { grid-template-columns: 1fr 1fr; gap: 8px; } .akpi { gap: 8px; } }
.btns { display: flex; justify-content: flex-end; gap: 8px; margin-top: 10px; }
#composer .result { background: var(--accent-tint); color: var(--accent); border-radius: var(--r-ctl); padding: 10px 14px; margin: 10px 0 0; font-weight: 500; }
#composer ul { margin: 8px 0 0; padding-left: 18px; font-size: 12px; }
#composer p.muted { margin: 8px 0 0; font-size: 12px; }
.ascrim { position: fixed; inset: 0; background: rgba(23,25,28,.36); z-index: 5; display: flex; align-items: center; justify-content: center; padding: 16px; }
.adlg { background: var(--surface); border-radius: 14px; padding: 20px; width: 420px; max-width: 100%; display: flex; flex-direction: column; gap: 12px; box-shadow: 0 24px 60px -20px rgba(23,25,28,.4); }
.adlg h2 { margin: 0; font-size: 17px; }
.adlg p { margin: 0; }
@media (max-width: 760px) {
  .split { flex-direction: column; align-items: stretch; }
  .apane { flex: 0 0 auto; width: auto; position: static; }
  .split.open > .acol { display: none; }
  #pane-close { display: none; }
}

/* The save bar belongs to the onboarding copy and sits at the foot of that view alone. */
.bar {
  position: sticky; bottom: 12px; display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: flex-end;
  background: var(--surface); border-radius: var(--r-card); padding: 12px 14px; box-shadow: 0 0 0 1px var(--hair), var(--shadow);
}
.bar .status { margin-right: auto; }
.bar .status.warn { color: var(--warn); }
.ahead select { width: auto; margin-left: auto; }
#copy-new { margin-left: auto; }

/* Experiments: the draft's two inputs and its action row — classes, never style=, which the
   page's own CSP has no unsafe-inline for. */
#view-experiments .exp-head { display: flex; justify-content: space-between; align-items: center; }
#view-experiments .exp-row { display: flex; gap: 8px; align-items: center; margin-top: 8px; }
#view-experiments .exp-row.first { margin-top: 0; }
#view-experiments .exp-rules { flex: 1; min-width: 0; }
#view-experiments .exp-weights { width: 130px; }
#view-experiments .exp-order { margin-top: 12px; }
#view-experiments .exp-order ol { margin: 4px 0; padding-left: 22px; }
#view-experiments .exp-order li { margin: 2px 0; }
#view-experiments .order-error.bad { color: var(--bad); }

/* Onboarding copy: a sub-nav across its four sections, one section at a time. */
.obsplit { display: flex; gap: 16px; align-items: flex-start; }
.obsplit > .acol { flex: 1; min-width: 0; }
.subnav { flex: 0 0 220px; width: 220px; background: var(--surface); border-radius: var(--r-card); box-shadow: 0 0 0 1px var(--hair); overflow: hidden; position: sticky; top: 12px; }
.subnav button { display: flex; flex-direction: column; align-items: flex-start; justify-content: center; gap: 1px; width: 100%; height: auto; min-height: 40px; padding: 8px 14px; border-radius: 0; box-shadow: none; border-bottom: 1px solid var(--hair); text-align: left; }
.subnav button:last-child { border-bottom: 0; }
.subnav button:hover { background: var(--bg); box-shadow: none; }
.subnav button.on { background: var(--accent-tint); color: var(--accent); }
.subnav small { font-weight: 400; font-size: 12px; color: var(--muted); }
#body-onboarding textarea { min-height: 48px; }
details.how { margin-bottom: 14px; }
details.how summary { cursor: pointer; font-weight: 600; color: var(--muted); }
details.how p { margin-top: 8px; }
@media (max-width: 760px) {
  .obsplit { flex-direction: column; align-items: stretch; }
  .subnav { flex: 0 0 auto; width: auto; position: static; display: flex; overflow-x: auto; }
  .subnav button { width: auto; flex: 0 0 auto; border-bottom: 0; border-right: 1px solid var(--hair); white-space: nowrap; }
  .subnav small { display: none; }
}

/* System prompts: a card each, and one history pane beside them. */
.pcol { display: flex; gap: 16px; align-items: flex-start; }
.pcol > .acol { flex: 1; min-width: 0; }
.pcard header { margin-bottom: 10px; flex-wrap: nowrap; align-items: baseline; }
.pcard header .id { font: 700 13px ui-monospace, SFMono-Regular, Menlo, monospace; }
.pcard header .muted { font-size: 12px; font-weight: 500; flex: 1; min-width: 0; }
.pcard textarea { min-height: 150px; font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }
.pact { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 10px; }
.pact .status { margin-right: auto; min-width: 0; }
.status.bad { color: var(--bad); }
#prompt-history { flex: 0 0 360px; width: 360px; }
#prompt-history details { border-bottom: 1px solid var(--hair); }
#prompt-history summary { padding: 10px 16px; cursor: pointer; display: flex; flex-direction: column; }
#prompt-history summary small { font-size: 12px; color: var(--muted); }
#prompt-history pre { margin: 0; padding: 0 16px 12px; white-space: pre-wrap; overflow-wrap: anywhere; font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }
#rec-detail pre { margin: 0; padding: 0 0 12px; white-space: pre-wrap; overflow-wrap: anywhere; font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }
@media (max-width: 760px) {
  .pcol { flex-direction: column; align-items: stretch; }
  #prompt-history { flex: 0 0 auto; width: auto; }
  .pcard header { flex-wrap: wrap; }
}
</style>
</head>
<body>

<div class="center" id="gate">
  <div class="card gatecard">
    <div class="brand">${brandSvg("eait", { size: 20, class: "appicon", scope: "gate" })}${currentBrand().name} admin</div>
    <p>Sign in with a staff account.</p>
    <p id="gate-error" class="hidden gate-error"></p>
    <div class="actions"><a class="btn primary big" id="signin" href="/start">Sign in</a></div>
  </div>
</div>

<div class="center hidden" id="denied">
  <div class="card gatecard">
    <div class="brand">${brandSvg("eait", { size: 20, class: "appicon", scope: "denied" })}${currentBrand().name} admin</div>
    <h2>That account cannot administer this instance.</h2>
    <p>It is signed in, but it is not staff. Ask a staff member to make this account staff, or sign in with another.</p>
    <div class="actions"><button id="other-account">Sign in with another account</button></div>
  </div>
</div>

<div class="adm hidden" id="app">
  <nav class="anav" aria-label="Admin">
    <span class="brand">${brandSvg("eait", { size: 20, class: "appicon", scope: "nav" })}${currentBrand().name} <small>admin</small></span>
    <h6>Operate</h6>
    <a href="#numbers" data-nav="numbers">Numbers</a>
    <a href="#pushes" data-nav="pushes">Pushes</a>
    <a href="#funnel" data-nav="funnel">Funnel</a>
    <a href="#versions" data-nav="versions">Versions</a>
    <a href="#experiments" data-nav="experiments">Experiments</a>
    <a href="#campaigns" data-nav="campaigns">Campaigns</a>
    <a href="#promo-codes" data-nav="promo-codes">Promo codes</a>
    <a href="#referrals" data-nav="referrals">Referrals</a>
    <a href="#accounts" data-nav="accounts">Accounts</a>
    <a href="#recognitions" data-nav="recognitions">Recognition</a>
    <h6>Content</h6>
    <a href="#onboarding" data-nav="onboarding">Onboarding copy</a>
    <a href="#templates" data-nav="templates">Push templates<b id="templates-badge" class="hidden"></b></a>
    <a href="#prompts" data-nav="prompts">System prompts</a>
    <h6>System</h6>
    <a href="#food" data-nav="food">Food database</a>
    <div class="who">Signed in · staff</div>
  </nav>
  <div class="atop">
    <span class="brand">${currentBrand().name} admin</span>
    <select id="switcher" aria-label="View">
      <optgroup label="Operate">
        <option value="numbers">Numbers</option>
        <option value="pushes">Pushes</option>
        <option value="funnel">Funnel</option>
        <option value="versions">Versions</option>
        <option value="campaigns">Campaigns</option>
        <option value="promo-codes">Promo codes</option>
        <option value="referrals">Referrals</option>
        <option value="accounts">Accounts</option>
        <option value="recognitions">Recognition</option>
      </optgroup>
      <optgroup label="Content">
        <option value="onboarding">Onboarding copy</option>
        <option value="templates">Push templates</option>
        <option value="prompts">System prompts</option>
      </optgroup>
      <optgroup label="System">
        <option value="food">Food database</option>
      </optgroup>
    </select>
  </div>

  <div class="amain">
    <div class="ahead"><h1 id="view-title">Numbers</h1><span class="aseg hidden" id="head-window"></span><button class="small quiet back hidden" id="view-back">‹ All accounts</button><select id="lang" class="hidden" aria-label="Language"></select><button class="hidden" id="copy-new">New campaign copy</button></div>
    <div class="abody">

<!-- ONE VIEW AT A TIME. Each section is a state box (loading or error) and a body that is shown
     once the view's own data has arrived. A view loads the first time it is opened, and a failure
     stays inside it: the gate and the denied card come from the session check and nothing else. -->

<section class="view hidden" id="view-numbers">
  <div id="state-numbers"></div>
  <div class="vbody hidden" id="body-numbers"><div class="nv">
    <div class="akpi" id="numbers-kpi"></div>
    <div class="card flush">
      <div class="ph"><b id="numbers-title"></b><span class="grow"></span><button class="small quiet" id="numbers-more"></button></div>
      <div class="scrollx"><table id="metrics">
        <thead>
          <tr><th>Day</th><th class="r">Signups</th><th class="r">Activated</th><th class="r">Analyses</th><th class="r">Spend</th></tr>
        </thead>
        <tbody></tbody>
      </table></div>
    </div>
    <p class="muted"><strong>Analyses, not money.</strong> Spend is what the provider billed; an unpriced call shows its count.</p>
  </div></div>
</section>

<section class="view hidden" id="view-pushes">
  <div id="state-pushes"></div>
  <div class="vbody hidden" id="body-pushes"><div class="nv">
    <div class="akpi" id="pushes-kpi"></div>
    <div class="card flush">
      <div class="ph"><b>By day and template</b><span class="grow"></span><span class="hint" id="pushes-zone"></span><button class="small quiet" id="pushes-more"></button></div>
      <div class="scrollx"><table id="pushes">
        <thead>
          <tr><th>Day</th><th>Kind</th><th>Template</th><th class="r">Sent</th><th class="r">Accepted</th><th class="r">Dead</th><th class="r">Delivered</th><th class="r">Opened</th><th class="r">Converted</th></tr>
        </thead>
        <tbody></tbody>
      </table></div>
    </div>
    <div class="card flush">
      <div class="ph"><b>Recent pushes</b><span class="grow"></span><span class="hint">newest 50 · one row per device</span></div>
      <div class="scrollx"><table id="pushes-recent">
        <thead>
          <tr><th>When</th><th>Account</th><th>Template</th><th>Text sent</th><th>State</th></tr>
        </thead>
        <tbody></tbody>
      </table></div>
    </div>
  </div></div>
</section>

<section class="view hidden" id="view-versions">
  <div id="state-versions"></div>
  <div class="vbody hidden" id="body-versions"><div class="nv">
    <label class="muted"><input type="checkbox" id="versions-testers"> Include testers (TestFlight, dev, sandbox)</label>
    <p class="muted" id="versions-scope"></p>
    <p class="muted" id="versions-dims"></p>
    <div class="card vs" id="versions-path">
      <div class="vs-grid vs-head">
        <div><div class="muted">Version A</div><select id="version-a" aria-label="Version A"></select><div class="muted" id="version-a-sum"></div></div>
        <div class="muted vs-mid">B − A<br>of prev. step</div>
        <div><div class="muted">Version B</div><select id="version-b" aria-label="Version B"></select><div class="muted" id="version-b-sum"></div></div>
      </div>
      <div id="versions-steps"></div>
    </div>
  </div></div>
</section>

<section class="view hidden" id="view-funnel">
  <div id="state-funnel"></div>
  <div class="vbody hidden" id="body-funnel"><div class="nv">
      <div class="akpi" id="funnel-kpi"></div>
    <p class="muted" id="funnel-scope"></p>
    <label class="muted"><input type="checkbox" id="funnel-testers"> Include testers (TestFlight, dev, sandbox)</label>
    <p class="muted" id="funnel-dims"></p>
    <div class="card" id="funnel-path"></div>
    <p class="muted">Between ordinary steps: people who reached the step above and never reached the next. Red marks the three biggest drops.</p>
    <div class="card fa" id="funnel-users"></div>
    <p class="muted" id="funnel-users-cap">Each row is one account that started onboarding in this window. Click a row for the screens it saw, in order — the last column is the server&#39;s own payment record, not a client event.</p>
  </div></div>
</section>

<!-- Refer a friend (#899): shared, opened, joined, paid. Counts only — no account named. -->
<section class="view hidden" id="view-referrals">
  <div id="state-referrals"></div>
  <div class="vbody hidden" id="body-referrals"><div class="nv">
    <div class="akpi" id="referrals-kpi"></div>
    <div class="card flush">
      <div class="ph"><b>By day</b><span class="grow"></span><span class="hint" id="referrals-zone"></span><button class="small quiet" id="referrals-more"></button></div>
      <div class="scrollx"><table id="referrals-days">
        <thead><tr><th>Day</th><th class="r">Shared</th><th class="r">Opened</th><th class="r">Joined</th><th class="r">Paid</th></tr></thead>
        <tbody></tbody>
        <tfoot></tfoot>
      </table></div>
    </div>
    <div class="card flush">
      <div class="ph"><b>Shared via</b></div>
      <div class="scrollx"><table id="referrals-via">
        <thead><tr><th>Where</th><th class="r">Shares</th><th class="r"></th></tr></thead>
        <tbody></tbody>
      </table></div>
    </div>
    <div class="card flush">
      <div class="ph"><b>Refused at the step</b></div>
      <div class="scrollx"><table id="referrals-refused">
        <thead><tr><th>Why</th><th class="r">Count</th></tr></thead>
        <tbody></tbody>
      </table></div>
    </div>
    <div class="card flush">
      <div class="scrollx"><table id="referrals-sharers"><tbody></tbody></table></div>
    </div>
    <p class="muted"><strong>Counts only.</strong> A share is the share sheet finishing, on the app or the web (a cancel counts nothing; Copy link counts). An open is a request to /r/&lt;code&gt;, served by the backend; no IP or device stored, link previews not counted. Joined is an invite that applied; paid is the friend's first payment, which gives the referrer a week on monthly and two on yearly.</p>
  </div></div>
</section>

<section class="view hidden" id="view-experiments">
  <div id="state-experiments"></div>
  <div class="vbody hidden" id="body-experiments">
    <div class="acol">
      <details class="how">
        <summary>How experiments work</summary>
        <p class="muted">
          One experiment per language, running at once. New gives the draft its control — a clone of
          the copy that serves now — and the same editor edits each arm's words. Targeting is
          optional: countries as comma codes, an hours window in the reader's local time (app only —
          the web's first render has no timezone), and the surfaces it may enroll. A running
          experiment is frozen; Stop returns everyone to control and keeps the assignment rows.
        </p>
      </details>
      <div id="exp-errors" class="errors hidden"><strong>Refused.</strong><ul></ul></div>
      <div class="card">
        <div class="exp-row first">
          <strong>New experiment</strong>
          <select id="exp-lang"></select>
          <button class="primary" id="exp-new">Create draft</button>
        </div>
      </div>
      <p class="muted" id="experiments-scope"></p>
      <div id="exp-list"></div>
    </div>
  </div>
</section>

<section class="view hidden" id="view-campaigns">
  <div id="state-campaigns"></div>
  <div class="vbody hidden" id="body-campaigns">
    <div class="aerr hidden" id="campaigns-state">All campaigns are stopped. Resume all campaigns starts them where they stopped.</div>
    <div id="campaign-errors" class="errors hidden"><strong>Not done.</strong><ul></ul></div>
    <div id="camp-list-mode">
      <div id="campaigns-empty" class="card flush hidden">
        <div class="astate"><b>No campaigns yet.</b><span>A campaign starts as a draft; nothing sends until you schedule it.</span>
          <button class="primary" id="campaign-new">New campaign</button></div>
      </div>
      <div class="camps" id="camps">
        <div class="camps-l"><div class="card flush alist" id="camp-list"></div></div>
        <div class="card flush camps-r" id="camp-detail"></div>
      </div>
      <p class="muted" id="campaigns-scope"></p>
      <datalist id="campaign-keys"></datalist>
    </div>
    <div id="camp-new-mode" class="hidden">
      <div class="card flush cnew">
        <div class="ph"><b>New campaign</b><span class="hint">starts as a draft; Schedule sends it</span></div>
        <div class="pb cform" id="campaign-form"></div>
      </div>
    </div>
  </div>
</section>

<!-- Server-side campaign promo codes (calodex_app#3895). Web checkout only: Apple offer codes
     belong to App Store Connect and are read on the promo stats view, not edited here. -->
<section class="view hidden" id="view-promo-codes">
  <div id="state-promo-codes"></div>
  <div class="vbody hidden" id="body-promo-codes"><div class="nv">
    <div class="card flush">
      <div class="ph"><b>New promo code</b><span class="grow"></span><span class="hint">web checkout only</span></div>
      <div class="pb">
        <div id="promo-errors" class="errors hidden"><strong>Not done.</strong><ul></ul></div>
        <div class="row flexwrap">
          <div><label for="promo-code">Code</label><input id="promo-code" type="text" autocomplete="off" spellcheck="false" placeholder="LAUNCH-2026"></div>
          <div><label for="promo-kind">Kind</label><select id="promo-kind">
            <option value="free">FREE — grant days now</option>
            <option value="discount">DISCOUNT — RevenueCat discount</option>
            <option value="trial">TRIAL — trial checkout link</option>
          </select></div>
          <div id="promo-days-wrap"><label for="promo-days">Days</label><input id="promo-days" type="text" inputmode="numeric" placeholder="30"></div>
          <div id="promo-discount-wrap" class="hidden"><label for="promo-discount-code">RevenueCat discount code</label><input id="promo-discount-code" type="text" autocomplete="off" spellcheck="false" placeholder="RCSAVE25"></div>
          <div id="promo-percent-wrap" class="hidden"><label for="promo-percent">Percent off</label><input id="promo-percent" type="text" inputmode="numeric" placeholder="25"></div>
          <div id="promo-checkout-wrap" class="hidden"><label for="promo-checkout-url">Trial checkout URL</label><input id="promo-checkout-url" type="text" autocomplete="off" spellcheck="false" placeholder="https://pay.rev.cat/…"></div>
        </div>
        <div class="row flexwrap">
          <div><label for="promo-expires">Expires at (optional)</label><input id="promo-expires" type="datetime-local"></div>
          <div id="promo-cap-wrap"><label for="promo-cap">Redemption cap (optional)</label><input id="promo-cap" type="text" inputmode="numeric" placeholder="100"></div>
        </div>
        <p class="muted">FREE and TRIAL redeem once per account and count toward the cap. DISCOUNT writes no redemption rows, so it carries no cap here; its checkout terms live in RevenueCat.</p>
        <div class="btns"><span class="status" id="promo-note"></span><button class="small quiet" id="promo-clear">Clear</button><button class="primary" id="promo-create">Create code</button></div>
      </div>
    </div>
    <div class="card flush">
      <div class="ph"><b>Codes</b><span class="grow"></span><span class="hint">newest terms, current status</span></div>
      <div class="scrollx"><table id="promo-list">
        <thead><tr><th>Code</th><th>Kind</th><th>Terms</th><th class="r">Redeemed</th><th class="r">Cap</th><th class="r">Expires</th><th class="r">Status</th><th class="r"></th></tr></thead>
        <tbody></tbody>
      </table></div>
    </div>
  </div></div>
</section>

<section class="view hidden" id="view-accounts">
  <div id="state-accounts"></div>
  <div class="vbody hidden" id="body-accounts">
    <div class="split" id="split">
      <div class="acol">
        <div class="card flush">
          <div class="sbar">
            <input type="text" id="users-q" placeholder="email address, or the start of a user id"
                   autocomplete="off" spellcheck="false" aria-label="Search accounts">
            <select id="users-channel" aria-label="Channel">
              <option value="">All</option>
              <option value="appstore">App Store</option>
              <option value="testflight">TestFlight</option>
              <option value="dev">Dev</option>
              <option value="unknown">Unknown</option>
            </select>
            <button id="users-search">Search</button>
          </div>
          <div class="scrollx" id="users-wrap"><table id="users">
            <thead>
              <tr><th>Push</th><th>Account</th><th>Signed up</th><th>Via</th><th>Paid</th><th class="r">Granted</th><th class="r">Today</th><th class="r">Last seen</th></tr>
            </thead>
            <tbody></tbody>
          </table></div>
          <div class="astate hidden" id="users-empty"><b id="users-empty-title"></b><span id="users-empty-note"></span></div>
          <div class="foot hidden" id="users-foot">
            <span id="users-status"></span>
            <span class="grow"></span>
            <button class="small hidden" id="users-more">Load more</button>
          </div>
        </div>
      </div>

      <aside class="apane hidden" id="pane" aria-label="Account">
        <div class="ph">
          <span class="t"><b id="pane-name"></b><br><span class="amono muted" id="pane-id"></span></span>
          <button class="small quiet" id="pane-close">Close</button>
        </div>
        <div class="pb">
          <span class="aseg" id="tabs">
            <button class="on" data-tab="profile">Profile</button>
            <button data-tab="onboarding">Onboarding</button>
            <button data-tab="thread">Thread</button>
            <button data-tab="diary">Diary</button>
            <button data-tab="pushes">Pushes</button>
            <button data-tab="push">Send a push</button>
          </span>

          <div id="tab-profile" class="tab">
            <div id="pane-state"></div>
            <div class="hidden" id="pane-body">
              <div class="kvs">
                <div class="kv"><span class="muted">Signed up</span><span id="p-signup"></span></div>
                <div class="kv"><span class="muted">Plan</span><span id="p-plan"></span></div>
                <div class="kv"><span class="muted">Language</span><span id="p-lang"></span></div>
                <div class="kv"><span class="muted">Subscription</span><span class="chip n" id="p-sub"></span></div>
                <div class="kv"><span class="muted">Channel</span><span id="p-channel"></span></div>
                <div class="kv"><span class="muted">Streak</span><span id="p-streak"></span></div>
              </div>
              <div class="kv sect">
                <span><b>Staff</b><br><span class="muted">Can open /admin and receive test pushes</span></span>
                <button class="asw" id="staff-switch" role="switch" aria-checked="false" aria-label="Staff"></button>
              </div>
              <p class="aerr hidden" id="staff-error"></p>
              <div class="sect">
                <b>Analyses before the paywall</b>
                <p class="muted" id="cap-status"></p>
                <div class="row">
                  <input type="text" id="cap-n" inputmode="numeric" placeholder="none" aria-label="Analyses before the paywall">
                  <button class="primary" id="cap-save">Save</button>
                </div>
              </div>
              <div class="sect">
                <b>Pushes a day</b>
                <p class="muted" id="pushmax-status">The most this account is sent in one local day, across every sender. Empty: no limit.</p>
                <div class="row">
                  <input type="text" id="pushmax-n" inputmode="numeric" placeholder="no limit" aria-label="Pushes a day">
                  <button class="primary" id="pushmax-save">Save</button>
                </div>
              </div>
            </div>
          </div>

          <div id="tab-thread" class="tab hidden">
            <p class="muted warn">Medical free text: read only what the question needs. There is no way to write here, deliberately.</p>
            <div id="thread-state"></div>
            <div class="hidden" id="thread-body">
              <div id="chat"></div>
              <div class="foot flat">
                <span id="chat-status"></span>
                <span class="grow"></span>
                <button class="small hidden" id="chat-older">Older</button>
              </div>
            </div>
          </div>

          <div id="tab-diary" class="tab hidden">
            <div id="diary-state"></div>
            <div class="hidden" id="diary-body">
              <div class="row">
                <input type="text" id="diary-from" placeholder="from (YYYY-MM-DD)" autocomplete="off" spellcheck="false" aria-label="From">
                <input type="text" id="diary-to" placeholder="to (YYYY-MM-DD)" autocomplete="off" spellcheck="false" aria-label="To">
                <button id="diary-load">Load</button>
              </div>
              <div class="card flush"><div class="scrollx"><table id="diary">
                <thead>
                  <tr><th>When</th><th>What</th><th class="r">kcal</th><th class="r">Photos</th></tr>
                </thead>
                <tbody></tbody>
              </table></div></div>
              <p class="muted" id="diary-status"></p>
              <div id="photos"></div>
            </div>
          </div>

          <div id="tab-onboarding" class="tab hidden">
            <div id="onboarding-state"></div>
            <div class="hidden" id="onboarding-body">
              <div class="card" id="onboarding-summary"></div>
              <div class="card fl" id="onboarding-flow"></div>
            </div>
          </div>

          <div id="tab-pushes" class="tab hidden">
            <div id="pushlog-state"></div>
            <div class="hidden" id="pushlog-body">
              <div class="card flush"><div class="scrollx"><table id="pushlog">
                <thead>
                  <tr><th>When</th><th>Kind</th><th>Template</th><th>Lang</th><th>Var</th><th>Text</th><th>State</th><th>Error</th></tr>
                </thead>
                <tbody></tbody>
              </table></div></div>
              <p class="muted" id="pushlog-status"></p>
            </div>
          </div>

          <div id="tab-push" class="tab hidden">
            <div id="composer">
              <label for="composer-template">Template</label>
              <select id="composer-template"></select>
              <label for="composer-route">Opens</label>
              <select id="composer-route"></select>
              <label for="composer-image">Image</label>
              <input type="text" id="composer-image" placeholder="optional image URL on this server's own host" autocomplete="off" spellcheck="false">
              <div class="btns">
                <button id="composer-test">Send test push</button>
                <button class="primary" id="composer-send">Send</button>
              </div>
              <p class="result hidden" id="composer-status"></p>
              <ul id="composer-results"></ul>
              <p class="muted" id="composer-count"></p>
              <p class="muted">A test goes to this account only and needs it to be staff. Send goes to the ticked accounts and skips those with tips and offers off.</p>
            </div>
          </div>
        </div>
      </aside>
    </div>
  </div>
</section>

<div class="ascrim hidden" id="confirm">
  <div class="adlg" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
    <h2 id="confirm-title"></h2>
    <p class="muted" id="confirm-text"></p>
    <input class="hidden" id="confirm-input" autocomplete="off">
    <div class="btns">
      <button id="confirm-cancel">Cancel</button>
      <button class="primary" id="confirm-ok"></button>
    </div>
  </div>
</div>

<section class="view hidden" id="view-onboarding">
  <div id="state-onboarding"></div>
  <div class="vbody hidden" id="body-onboarding">
    <div class="obsplit">
      <nav class="subnav" id="ob-nav" aria-label="Onboarding sections"></nav>
      <div class="acol">
        <details class="how">
          <summary>How saving works</summary>
          <p class="muted">
            Every word Calodex says to POSE a question, plus the option labels, the front door, the plan, the sign-up, Apple Health, the Live Activity and the first meal.
            The <em>questions</em> are fixed in code — they feed the calorie target — and so is their default
            order (an experiment arm may reorder them, in Experiments), and so are Calodex's replies and the support cards, which carry citations. Saving bumps the content
            version, which is what the funnel is grouped by.
          </p>
          <p class="muted">
            One language at a time. A save replaces the language in the picker and nothing beside it, and
            takes the next version number — one counter across all eight, so no two revisions ever share
            one and the funnel can still say which words it counted. The eight shipped revisions are
            one editorial revision and share a number; they stop sharing it the first time anybody saves.
            A language nobody has saved serves the copy the app ships with, in that language — never
            English, because half an onboarding in English is worse than none of it.
          </p>
        </details>

        <div id="errors" class="errors hidden"><strong>Not saved.</strong><ul></ul></div>

        <div id="ob-welcome" data-sec="welcome">
          <p class="muted">
            The first thing anyone sees. The lines under the title are what we do NOT ask for — do not name a
            competitor there, do not write "free", and do not promise away the card, the trial or the
            cancelling: the app sells a subscription behind a free trial, so those are no longer true.
            Nor is "no email" — signing in asks Apple and Google for the address. What is still true is that
            the whole app works without an account at all.
          </p>
          <div id="welcome"></div>
        </div>

        <div id="ob-screens" data-sec="screens">
          <div id="screens"></div>
        </div>

        <div id="ob-building" data-sec="building">
          <p class="muted">
            Labels only. Every figure beside them is computed from the person's own answers and cannot be
            edited here.
          </p>
          <div id="building"></div>
        </div>

        <div id="ob-summary" data-sec="summary">
          <p class="muted">
            <code>{weeks}</code> and <code>{month}</code> are substituted into the projection line. It is
            hidden entirely for anyone the arithmetic cannot honestly project.
          </p>
          <div id="summary"></div>
        </div>

        <div id="ob-ui" data-sec="ui">
          <p class="muted">
            The words around the questions — the one Continue under every screen, the failed-save line,
            the pickers' spoken labels and the wheel's unit word. Every one is required: an empty Continue
            is a door with no handle.
          </p>
          <div id="ui"></div>
        </div>

        <div id="ob-beats" data-sec="beats">
          <p class="muted">
            The explainers between the questions. <code>{rest}</code>, <code>{burn}</code> and
            <code>{delta}</code> are computed numbers — never type them.
            "Why we ask" and the resting echo may be left empty: an empty line renders nothing.
          </p>
          <div id="beats"></div>
        </div>

        <div id="ob-target" data-sec="target">
          <p class="muted">The target ruler: its markers and the suggestion lines.</p>
          <div id="target"></div>
        </div>

        <div id="ob-pace" data-sec="pace">
          <p class="muted">The pace screen.</p>
          <div id="pace"></div>
        </div>

        <div id="ob-plan" data-sec="plan">
          <p class="muted">The plan screen.</p>
          <div id="plan"></div>
        </div>

        <div id="ob-signup" data-sec="signup">
          <p class="muted">The save-your-plan sign-up.</p>
          <div id="signup"></div>
        </div>

        <div id="ob-health" data-sec="health">
          <p class="muted">The Apple Health offer.</p>
          <div id="health"></div>
        </div>

        <div id="ob-liveActivity" data-sec="liveActivity">
          <p class="muted">The Live Activity steps.</p>
          <div id="liveActivity"></div>
        </div>

        <div id="ob-firstMeal" data-sec="firstMeal">
          <p class="muted">The first meal.</p>
          <div id="firstMeal"></div>
        </div>

        <div id="ob-refusals" data-sec="refusals">
          <p class="muted">The refusal lines.</p>
          <div id="refusals"></div>
        </div>

        <div class="bar" id="bar">
          <span class="status" id="status"></span>
          <button id="reload">Reload</button>
          <button id="reset">Restore defaults</button>
          <button class="primary" id="save">Save</button>
        </div>
      </div>
    </div>
  </div>
</section>

<section class="view hidden" id="view-templates">
  <div id="state-templates"></div>
  <div class="vbody hidden" id="body-templates">
    <p class="muted">
      The words of every push, per language, and the only place they live. The <code>trial-end</code>
      line is <em>local</em>: the phone sends it, so the server never reads it, but it is reviewed here
      like the rest. A message is sent only when <strong>all eight
      languages</strong> have a <em>reviewed</em> row for each of its variants; one draft or gap in
      any language stops that message for everybody. Marking a row reviewed runs the claims gate
      (no health claims, no health values); a refusal is shown below in the gate's own words. The
      braces are filled by the server and a plural block needs exactly the categories its language has.
    </p>
    <div id="push-errors" class="errors hidden"><strong>Not saved.</strong><ul></ul></div>
    <div class="split">
      <div class="acol">
        <div class="card flush">
          <div class="bh">
            <span class="aseg" id="push-filter">
              <button id="push-f-need" class="on"></button>
              <button id="push-f-all"></button>
            </span>
            <span class="grow"></span>
            <span class="muted">✓ reviewed</span>
          </div>
          <div id="push-grid" class="scrollx"></div>
        </div>
      </div>
      <div class="apane hidden" id="push-edit"></div>
    </div>
    <h2>Campaign copy</h2>
    <p class="muted">
      A campaign sends its own words, one title and one body per language, with no placeholders: everybody
      gets the same sentence. A key is campaign:, then lowercase words joined by hyphens. It can be
      scheduled only when all eight languages are reviewed, and a save is refused by the same claims and
      gender checks as every other push text.
    </p>
    <div class="card flush"><div class="scrollx"><table id="campaign-copy">
      <thead><tr><th>Key</th><th>Missing or draft</th></tr></thead>
      <tbody></tbody>
    </table></div></div>
  </div>
</section>

<section class="view hidden" id="view-prompts">
  <div id="state-prompts"></div>
  <div class="vbody hidden" id="body-prompts">
    <p class="muted">
      <strong>These go straight to a model.</strong> Nothing here is typechecked and nothing is
      reviewed — what you save is what the next analysis is asked. The five are what the server sends:
      the photo analyzer, the text router and the two prompts behind it, and
      the coach. They are stored as rows, so a save takes effect on the next request with no deploy.
    </p>
    <p class="muted">
      A prompt marked <em>shipped</em> is the text this build was written with, and a deploy keeps it
      current. The moment you save one it becomes <em>yours</em>, and no later deploy will touch it —
      including to carry across a change made in the code. <strong>Restore shipped</strong> puts the
      build's text back, and is itself a save. Nothing is overwritten: every version is kept, and
      <strong>History</strong> shows what was being sent and from when.
    </p>
    <div id="prompt-errors" class="errors hidden"><strong>Not saved.</strong><ul></ul></div>
    <div class="pcol">
      <div class="acol"><div id="prompts"></div></div>
      <div class="apane hidden" id="prompt-history"></div>
    </div>
  </div>
</section>

<section class="view hidden" id="view-food">
  <div id="state-food"></div>
  <div class="vbody hidden" id="body-food"><div class="nv food">
    <div class="card flush" id="switches"></div>
    <div class="card flush" id="values"></div>
    <div class="card flush">
      <div class="ph"><b>Recent flips</b><span class="grow"></span><span class="status" id="switch-status"></span><span class="status" id="value-status"></span></div>
      <div class="pb flips" id="switch-recent"></div>
      <div class="pb flips" id="value-recent"></div>
    </div>
    <p class="muted">A flip applies to the next read — an analysis, a profile fetch. Nothing already logged changes.</p>
  </div></div>
</section>

<!-- The recognizer review (ieat-app#3422): the list on the left, the row's photo, raw answer and
     the meal it made on the right. Date comes from the shared range control; model is a free-text
     match; the compression boxes bound the meal's photo_compression (ieat-app#3421). -->
<section class="view hidden" id="view-recognitions">
  <div id="state-recognitions"></div>
  <div class="vbody hidden" id="body-recognitions">
    <div class="split" id="rec-split">
      <div class="acol">
        <div class="card flush">
          <div class="sbar">
            <input type="text" id="rec-model" placeholder="model — e.g. qwen/qwen3-vl" autocomplete="off" spellcheck="false" aria-label="Filter by model">
            <input type="number" id="rec-cmin" placeholder="compress ≥" step="0.05" min="0" max="1" aria-label="Photo compression at least">
            <input type="number" id="rec-cmax" placeholder="compress ≤" step="0.05" min="0" max="1" aria-label="Photo compression at most">
            <button id="rec-apply">Apply</button>
          </div>
          <div class="scrollx"><table id="rec-list">
            <thead>
              <tr><th>When</th><th>Account</th><th>Model</th><th>Prompt</th><th class="r">kcal</th><th>Meal</th></tr>
            </thead>
            <tbody></tbody>
          </table></div>
          <div class="astate hidden" id="rec-empty"><b>No recognitions in this window.</b><span>Widen the range or clear the model filter.</span></div>
        </div>
      </div>
      <aside class="apane hidden" id="rec-pane" aria-label="Recognition">
        <div class="ph">
          <span class="t"><b>Recognition</b></span>
          <button class="small quiet" id="rec-close">Close</button>
        </div>
        <div class="pb" id="rec-detail"></div>
      </aside>
    </div>
  </div>
</section>

    </div>
  </div>
</div>

<script nonce="${nonce}">
(function () {
  "use strict";

  // NOT IN sessionStorage ANY MORE (#391b). What this holds is a bearer for a real account rather
  // than a shared string, and one in storage survives the tab and is readable by any script that
  // ever runs on this origin — an origin that now also serves the web application. A variable in
  // this closure is gone when the tab is; the cost is one round trip after a reload, which is the
  // correct price. /start/session/token is where it comes from, and the HttpOnly session cookie
  // set by /start is what authorises that call.
  //
  // (No backticks anywhere inside this page: the whole document is one template literal, and a
  // backtick ends it. The failure is a TypeScript parse error a hundred lines away.)
  var token = "";
  // The language every copy call is about. It rides the query string rather than the body so that
  // GET, PUT and reset all say it the same way, and so a bookmark opens the page it was left on.
  var lang = "en";
  var langs = [];
  var labels = {};
  var content = null;
  var meta = null;

  var $ = function (id) { return document.getElementById(id); };

  function api(method, path, body) {
    return fetch(path, {
      method: method,
      headers: body
        ? { authorization: "Bearer " + token, "content-type": "application/json" }
        : { authorization: "Bearer " + token },
      body: body ? JSON.stringify(body) : undefined
    }).catch(function (e) { e.network = true; throw e; }).then(function (res) {
      return res.text().then(function (text) {
        // A 500 from a proxy is HTML, and a view's error must say 500 rather than "Unexpected token".
        var parsed = {};
        try { parsed = text ? JSON.parse(text) : {}; } catch (_) { if (res.ok) throw new Error("unreadable answer"); }
        if (!res.ok) { var err = new Error(parsed.error || res.status); err.body = parsed; err.status = res.status; throw err; }
        return parsed;
      });
    });
  }

  /** A copy path with the language on it. Every read and write of copy goes through this. */
  // ASKED, not lang: while a switch is in flight the two differ, and every request of that load
  // must carry the language being loaded rather than the one still on screen.
  var asked = lang;
  function atLang(path) { return path + (path.indexOf("?") === -1 ? "?" : "&") + "lang=" + encodeURIComponent(asked); }

  function status(msg) { var el = $("status"); el.textContent = msg; el.classList.remove("warn"); }

  // ── Building the editor ────────────────────────────────────────────────────────────────────

  function field(parent, labelText, value, onInput, multiline) {
    var l = document.createElement("label");
    l.textContent = labelText;
    var input = document.createElement(multiline ? "textarea" : "input");
    if (!multiline) input.type = "text";
    input.value = value == null ? "" : value;
    input.addEventListener("input", function () { onInput(input.value); });
    parent.appendChild(l);
    parent.appendChild(input);
    return input;
  }

  function screenCard(screen) {
    var info = meta.screens.filter(function (s) { return s.id === screen.id; })[0] || { options: [], optional: false };
    var card = document.createElement("div");
    card.className = "card";

    var head = document.createElement("header");
    var id = document.createElement("span");
    id.className = "id";
    id.textContent = screen.id;
    head.appendChild(id);

    if (info.optional) {
      var toggle = document.createElement("label");
      toggle.style.cssText = "margin:0;display:flex;align-items:center;gap:6px;color:var(--muted)";
      var box = document.createElement("input");
      box.type = "checkbox";
      box.style.width = "auto";
      box.checked = screen.enabled !== false;
      box.addEventListener("change", function () { screen.enabled = box.checked; });
      toggle.appendChild(box);
      toggle.appendChild(document.createTextNode("shown"));
      head.appendChild(toggle);
    } else {
      var pill = document.createElement("span");
      pill.className = "chip n";
      pill.textContent = "required — feeds the target";
      head.appendChild(pill);
    }

    var grow = document.createElement("span");
    grow.className = "grow";
    head.appendChild(grow);
    card.appendChild(head);

    // What Calodex SAYS to ask each field. One box per bubble: the flow is a conversation, so a
    // question can be one sentence or three, and each entry is one thing he sends.
    screen.asks = screen.asks || {};
    info.fields.forEach(function (fieldName) {
      var ask = screen.asks[fieldName] = screen.asks[fieldName] || { lines: [""] };
      if (!Array.isArray(ask.lines) || !ask.lines.length) ask.lines = [""];
      var block = document.createElement("div");
      block.className = "options";
      var name = document.createElement("div");
      name.className = "muted";
      name.textContent = "Asks " + fieldName;
      block.appendChild(name);
      ask.lines.forEach(function (line, i) {
        field(block, "Bubble " + (i + 1), line, function (v) { ask.lines[i] = v; }, true);
      });
      if (ask.lines.length < 4) {
        var add = document.createElement("button");
        add.className = "small";
        add.textContent = "+ bubble";
        add.addEventListener("click", function () { ask.lines.push(""); render(); });
        block.appendChild(add);
      }
      if (ask.lines.length > 1) {
        var drop = document.createElement("button");
        drop.className = "small";
        drop.textContent = "− bubble";
        drop.addEventListener("click", function () { ask.lines.pop(); render(); });
        block.appendChild(drop);
      }
      field(block, "Placeholder (optional — typed answers only)", ask.placeholder, function (v) {
        if (v) ask.placeholder = v; else delete ask.placeholder;
      });
      card.appendChild(block);
    });

    if (info.options.length) {
      var opts = document.createElement("div");
      opts.className = "options";
      var head2 = document.createElement("div");
      head2.className = "muted";
      head2.textContent = info.id === "medical"
        ? "Medical choices — edit labels here; new ids begin med_. Choices display alphabetically."
        : "Options — the values are fixed; the words are yours.";
      opts.appendChild(head2);

      screen.options = screen.options || {};
      var optionKeys = info.id === "medical" ? Object.keys(screen.options).sort(function (a, b) {
        if (a === "none") return 1;
        if (b === "none") return -1;
        return (screen.options[a].label || "").localeCompare(screen.options[b].label || "");
      }) : info.options;
      optionKeys.forEach(function (key) {
        screen.options = screen.options || {};
        screen.options[key] = screen.options[key] || { label: "" };
        var o = screen.options[key];
        var line = document.createElement("div");
        line.className = "opt";
        var code = document.createElement("code");
        code.textContent = key;
        var label = document.createElement("input");
        label.type = "text";
        label.placeholder = "label";
        label.value = o.label || "";
        label.addEventListener("input", function () { o.label = label.value; });
        var hint = document.createElement("input");
        hint.type = "text";
        hint.placeholder = "hint (optional)";
        hint.value = o.hint || "";
        hint.addEventListener("input", function () {
          if (hint.value) o.hint = hint.value; else delete o.hint;
        });
        line.appendChild(code);
        line.appendChild(label);
        line.appendChild(hint);
        if (info.id === "medical" && key.slice(0, 4) === "med_") {
          var remove = document.createElement("button");
          remove.type = "button";
          remove.className = "small";
          remove.textContent = "Remove";
          remove.addEventListener("click", function () { delete screen.options[key]; render(); });
          line.appendChild(remove);
        }
        opts.appendChild(line);
      });
      if (info.id === "medical") {
        var idInput = document.createElement("input");
        idInput.placeholder = "med_condition_id";
        var labelInput = document.createElement("input");
        labelInput.placeholder = "Localized label";
        var addMedical = document.createElement("button");
        addMedical.type = "button";
        addMedical.className = "small";
        addMedical.textContent = "+ medical choice";
        addMedical.addEventListener("click", function () {
          var id = idInput.value.trim();
          var label = labelInput.value.trim();
          if (!/^med_[a-z][a-z0-9_]{1,30}$/.test(id) || !label || screen.options[id]) {
            status("Enter a new med_ id and its label."); return;
          }
          screen.options[id] = { label: label };
          render();
        });
        opts.appendChild(idInput);
        opts.appendChild(labelInput);
        opts.appendChild(addMedical);
      }
      card.appendChild(opts);
    }

    return card;
  }

  function sectionHead(card, text) {
    var head = document.createElement("header");
    var id = document.createElement("span");
    id.className = "id";
    id.textContent = text;
    head.appendChild(id);
    card.appendChild(head);
  }

  function welcomeCard() {
    var w = content.welcome;
    var card = document.createElement("div");
    card.className = "card";
    sectionHead(card, "Welcome screen");
    // Rendered from the array each time, so removing a bubble is emptying its box rather than
    // hunting for a delete control. The validator refuses an empty list, which is the guard.
    w.lines.forEach(function (line, i) {
      field(card, "Bubble " + (i + 1), line, function (v) { w.lines[i] = v; }, true);
    });
    if (w.lines.length < 4) {
      var add = document.createElement("button");
      add.textContent = "Add a bubble";
      add.addEventListener("click", function () { w.lines.push(""); render(); });
      card.appendChild(add);
    }
    field(card, "Quick reply that starts the flow", w.cta, function (v) { w.cta = v; });
    // An arm draws the live copy's plate, so it offers no control for one.
    if (!variantEdit) plateFields(card, w);
    return card;
  }

  // Uploaded welcome plates (calodex_app#4321): one default and one per country, each a photo
  // and the figures the chips state. The server picks by the reader's country.
  function plateFields(card, w) {
    plateRow(card, "Plate, every country", w.plate, function (p) { if (p) w.plate = p; else delete w.plate; });
    Object.keys(w.plates || {}).forEach(function (code) {
      plateRow(card, "Plate for " + code.toUpperCase(), w.plates[code], function (p) {
        if (p) w.plates[code] = p; else delete w.plates[code];
        if (!Object.keys(w.plates).length) delete w.plates;
      });
    });
    field(card, "Add a country (two letters, then Enter)", "", function () {}).addEventListener("change", function (e) {
      var code = e.target.value.trim().toLowerCase();
      if (!/^[a-z]{2}$/.test(code)) return;
      w.plates = w.plates || {};
      w.plates[code] = w.plates[code] || { photo: "", kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 };
      render();
    });
  }

  function plateRow(card, title, plate, set) {
    var file = document.createElement("input");
    file.type = "file";
    file.accept = "image/jpeg,image/png,image/webp";
    file.setAttribute("aria-label", title + " photo");
    file.addEventListener("change", function () {
      if (!file.files[0]) return;
      fetch("/admin/api/template-assets", { method: "POST", headers: { authorization: "Bearer " + token }, body: file.files[0] })
        .then(function (res) { return res.json().then(function (body) { if (!res.ok) throw new Error((body.errors || []).join(" ")); return body; }); })
        .then(function (body) {
          var next = plate || { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 };
          next.photo = body.sha256;
          set(next);
          render();
        })
        .catch(function (e) { status("Upload failed: " + e.message); });
    });
    var label = document.createElement("label");
    label.textContent = title + ": " + (plate && plate.photo ? "uploaded " + plate.photo.slice(0, 8) : "none (the bundled plate)");
    card.appendChild(label);
    card.appendChild(file);
    if (!plate) return;
    [["kcal", "kcal"], ["proteinG", "Protein, g"], ["carbsG", "Carbs, g"], ["fatG", "Fat, g"]].forEach(function (f) {
      field(card, title + " " + f[1], plate[f[0]], function (v) { plate[f[0]] = v === "" ? NaN : Number(v); });
    });
    var drop = document.createElement("button");
    drop.textContent = "Remove " + title.toLowerCase();
    drop.addEventListener("click", function () { set(null); render(); });
    card.appendChild(drop);
  }

  function buildingCard() {
    var b = content.building;
    var card = document.createElement("div");
    card.className = "card";
    sectionHead(card, "Working out the number");
    b.lines.forEach(function (line, i) {
      field(card, "Bubble " + (i + 1), line, function (v) { b.lines[i] = v; }, true);
    });
    field(card, "Resting burn", b.restLabel, function (v) { b.restLabel = v; });
    field(card, "With activity", b.activityLabel, function (v) { b.activityLabel = v; });
    field(card, "Pace adjustment", b.paceLabel, function (v) { b.paceLabel = v; });
    field(card, "Safety floor", b.floorLabel, function (v) { b.floorLabel = v; });
    field(card, "Floor card title — {floor} is the number", b.floorTitle, function (v) { b.floorTitle = v; });
    field(card, "Floor card body", b.floorBody, function (v) { b.floorBody = v; }, true);
    return card;
  }

  function summaryCard() {
    var s = content.summary;
    var card = document.createElement("div");
    card.className = "card";
    sectionHead(card, "Plan screen");
    s.lines.forEach(function (line, i) {
      field(card, "Bubble " + (i + 1), line, function (v) { s.lines[i] = v; }, true);
    });
    field(card, "Under the number", s.kcalLabel, function (v) { s.kcalLabel = v; });
    field(card, "Protein row", s.proteinLabel, function (v) { s.proteinLabel = v; });
    field(card, "Button label", s.cta, function (v) { s.cta = v; });
    field(card, "Projection — {weeks} {month} {target}", s.projection, function (v) { s.projection = v; });
    field(card, "Projection past two years", s.projectionFar, function (v) { s.projectionFar = v; });
    field(card, "Capped pace note — {share} is the percentage", s.capNote, function (v) { s.capNote = v; }, true);
    field(card, "Disclaimer", s.disclaimer, function (v) { s.disclaimer = v; }, true);
    return card;
  }

  function uiCard() {
    var u = content.ui;
    var card = document.createElement("div");
    card.className = "card";
    sectionHead(card, "Around the questions");
    field(card, "Continue button — the one under every screen", u.continueLabel, function (v) { u.continueLabel = v; });
    field(card, "Failed answer save", u.saveKept, function (v) { u.saveKept = v; });
    field(card, "Web composer idle placeholder", u.idlePlaceholder, function (v) { u.idlePlaceholder = v; });
    field(card, "VoiceOver hint — a tap that also advances", u.optionContinues, function (v) { u.optionContinues = v; });
    field(card, "Stepper button", u.stepper.continue, function (v) { u.stepper.continue = v; });
    field(card, "Stepper: spoken −", u.stepper.less, function (v) { u.stepper.less = v; });
    field(card, "Stepper: spoken +", u.stepper.more, function (v) { u.stepper.more = v; });
    field(card, 'Wheel unit word — "32 years"', u.units.years, function (v) { u.units.years = v; });
    Object.keys(u.units.yearsCount).forEach(function (k) {
      field(card, "Counted years: " + k + " — {n} is the number", u.units.yearsCount[k], function (v) { u.units.yearsCount[k] = v; });
    });
    return card;
  }

  function beatsCard() {
    var t = content.beats;
    var card = document.createElement("div");
    card.className = "card";
    sectionHead(card, "The beats");
    field(card, "Why we ask — under the age question (may be empty)", t.ageWhy, function (v) { t.ageWhy = v; });
    field(card, "Resting echo — {rest} is computed (may be empty)", t.echo.rest, function (v) { t.echo.rest = v; });
    field(card, "Baseline title", t.baseline.title, function (v) { t.baseline.title = v; });
    field(card, 'Baseline: "BMI" glyph', t.baseline.bmi, function (v) { t.baseline.bmi = v; });
    field(card, "Baseline: one-line explanation", t.baseline.what, function (v) { t.baseline.what = v; });
    field(card, "Prelim title", t.prelim.title, function (v) { t.prelim.title = v; });
    field(card, "Prelim: burn row label", t.prelim.burn, function (v) { t.prelim.burn = v; });
    field(card, "Prelim: gap — {delta} is computed", t.prelim.gap, function (v) { t.prelim.gap = v; });
    field(card, "Prelim: eat row label", t.prelim.eat, function (v) { t.prelim.eat = v; });
    field(card, "Prelim: unit line under the card", t.prelim.perDay, function (v) { t.prelim.perDay = v; });
    field(card, "Prelim: maintainer title — {burn} is computed", t.prelim.keepTitle, function (v) { t.prelim.keepTitle = v; });
    return card;
  }

  function targetCard() {
    var t = content.target;
    var card = document.createElement("div");
    card.className = "card";
    sectionHead(card, "The target");
    field(card, 'Lowest mark — {weight} is computed', t.markers.lowest, function (v) { t.markers.lowest = v; });
    field(card, 'Now mark — {weight} is computed', t.markers.now, function (v) { t.markers.now = v; });
    field(card, 'Now-at-lowest mark — {weight} is computed', t.markers.nowLowest, function (v) { t.markers.nowLowest = v; });
    field(card, 'Down delta — {weight} is computed', t.markers.deltaDown, function (v) { t.markers.deltaDown = v; });
    field(card, 'Up delta — {weight} is computed', t.markers.deltaUp, function (v) { t.markers.deltaUp = v; });
    field(card, 'Lose suggestion — {weight} and {pct} are computed', t.suggestion.down, function (v) { t.suggestion.down = v; }, true);
    field(card, 'Gain suggestion — {weight} and {pct} are computed', t.suggestion.up, function (v) { t.suggestion.up = v; }, true);
    return card;
  }

  function paceCard() {
    var t = content.pace;
    var card = document.createElement("div");
    card.className = "card";
    sectionHead(card, "The pace");
    field(card, 'Legacy rate line — {rate} is computed; already-shipped clients only', t.rate, function (v) { t.rate = v; });
    field(card, 'Legacy rate suffix ("a week"); already-shipped clients only', t.rateSuffix, function (v) { t.rateSuffix = v; });
    field(card, 'Result — {target} {month} are computed', t.result, function (v) { t.result = v; });
    field(card, 'Question when the goal is lose weight (unset: the built-in one; blank: the generic Pace line)', (t.heading || {}).lose || "", function (v) { t.heading = t.heading || { lose: "", gain: "" }; t.heading.lose = v; });
    field(card, 'Question when the goal is gain weight (unset: the built-in one; blank: the generic Pace line)', (t.heading || {}).gain || "", function (v) { t.heading = t.heading || { lose: "", gain: "" }; t.heading.gain = v; });
    field(card, 'Answer echo — {from} {to} are computed (may be empty)', t.echo, function (v) { t.echo = v; });
    return card;
  }

  function planCard() {
    var t = content.plan;
    var card = document.createElement("div");
    card.className = "card";
    sectionHead(card, "The plan");
    field(card, 'Your weight title', t.weightTitle, function (v) { t.weightTitle = v; });
    field(card, 'Every day title', t.everyDay, function (v) { t.everyDay = v; });
    field(card, 'Your info title', t.infoTitle, function (v) { t.infoTitle = v; });
    field(card, 'Based on your answers', t.basedOn, function (v) { t.basedOn = v; });
    field(card, 'Change-anytime line (may be empty)', t.changeAnytime, function (v) { t.changeAnytime = v; });
    field(card, 'Lose headline — {kg} {month}', t.goal.lose, function (v) { t.goal.lose = v; });
    field(card, 'Gain headline — {kg} {month}', t.goal.gain, function (v) { t.goal.gain = v; });
    field(card, 'Maintain headline — {kg}', t.goal.maintain, function (v) { t.goal.maintain = v; });
    field(card, 'Maintain range — {range}', t.goal.maintainRange, function (v) { t.goal.maintainRange = v; });
    field(card, 'Row: starting weight', t.info.startWeight, function (v) { t.info.startWeight = v; });
    field(card, 'Row: goal weight', t.info.goalWeight, function (v) { t.info.goalWeight = v; });
    field(card, 'Row: activity', t.info.activity, function (v) { t.info.activity = v; });
    field(card, 'Row: target', t.info.target, function (v) { t.info.target = v; });
    field(card, 'Row: lose value — {kg} {month}', t.info.targetLose, function (v) { t.info.targetLose = v; });
    field(card, 'Row: gain value — {kg} {month}', t.info.targetGain, function (v) { t.info.targetGain = v; });
    field(card, 'Sat-fat column label', t.satFat.label, function (v) { t.satFat.label = v; });
    field(card, 'Sat-fat row label', t.satFat.asked, function (v) { t.satFat.asked = v; });
    field(card, 'Sat-fat value — {g}', t.satFat.perDay, function (v) { t.satFat.perDay = v; });
    field(card, 'First-step title', t.first.title, function (v) { t.first.title = v; });
    field(card, 'First-step line — {kcal}', t.first.step, function (v) { t.first.step = v; }, true);
    field(card, 'Loader: goal label', t.loader.goal, function (v) { t.loader.goal = v; });
    field(card, 'Loader: lose value — {kg} {month}', t.loader.lose, function (v) { t.loader.lose = v; });
    field(card, 'Loader: gain value — {kg} {month}', t.loader.gain, function (v) { t.loader.gain = v; });
    field(card, 'Chart aria — {from} {to} {month}', t.chart.estimateAria, function (v) { t.chart.estimateAria = v; }, true);
    return card;
  }

  // Area (d): the account step, Apple Health, the Live Activity, the first meal.
  function blockCard(key, title, rows) {
    var t = content[key];
    var card = document.createElement("div");
    card.className = "card";
    sectionHead(card, title);
    rows.forEach(function (r) { field(card, r[1], t[r[0]], function (v) { t[r[0]] = v; }, r[2]); });
    return card;
  }
  function signupCard() {
    return blockCard("signup", "Sign-up", [["heading", "Save-your-plan heading"], ["line", "Save-your-plan line", true]]);
  }
  function healthCard() {
    return blockCard("health", "Apple Health offer", [["title", "Title"], ["body", "Body", true]]);
  }
  function liveActivityCard() {
    var t = content.liveActivity;
    var card = document.createElement("div");
    card.className = "card";
    sectionHead(card, "Live Activity");
    [0, 1, 2].forEach(function (i) {
      field(card, "Step " + (i + 1) + " title", t.titles[i], function (v) { t.titles[i] = v; });
    });
    field(card, "Button", t.go, function (v) { t.go = v; });
    return card;
  }
  function firstMealCard() {
    return blockCard("firstMeal", "The first meal", [
      ["ask", "Ask", true], ["react", "Reaction to a closed offer", true], ["photo", "Photo button"], ["tell", "Tell-me button"],
      ["keepGoing", "Verdict: keep going"], ["correct", "Verdict: correct the meal"], ["afterAsk", "Ask after the free meal", true],
    ]);
  }

  function refusalsCard() {
    var t = content.refusals;
    var card = document.createElement("div");
    card.className = "card";
    sectionHead(card, "Refusals");
    [["invalid", [["age", "Not an age"], ["height_cm", "Not a height"], ["weight_kg", "Not a weight"], ["target_weight_kg", "Not a target"]]],
     ["ambiguousAge", [["line", "Ambiguous age — {year}", true], ["confirm", "Ambiguous age: confirm — {age}"]]],
     ["direction", [["gain", "Gain target below weight — {weight} {target}", true], ["lose", "Lose target above weight — {weight} {target}", true],
       ["switchToLose", "Switch to losing"], ["switchToGain", "Switch to gaining"], ["above", "Placeholder above — {weight}"], ["below", "Placeholder below — {weight}"]]],
     ["switched", [["gain", "After switching to gain", true]]]].forEach(function (g) {
      g[1].forEach(function (r) {
        field(card, g[0] + ": " + r[1], t[g[0]][r[0]], function (v) { t[g[0]][r[0]] = v; }, r[2]);
      });
    });
    return card;
  }

  // The sections take turns beside a sub-nav; the save bar below them is for all of them.
  var obSec = "welcome";
  var OB_SECS = [["welcome", "Welcome screen"], ["screens", "Screens"], ["building", "Working out the number"], ["summary", "Plan screen"], ["ui", "Around the questions"], ["beats", "The beats"], ["target", "The target"], ["pace", "The pace"], ["plan", "The plan"], ["signup", "Sign-up"], ["health", "Apple Health"], ["liveActivity", "Live Activity"], ["firstMeal", "First meal"], ["refusals", "Refusals"]];

  function renderObNav() {
    var nav = $("ob-nav");
    nav.textContent = "";
    OB_SECS.forEach(function (sec) {
      var b = document.createElement("button");
      b.textContent = sec[1];
      if (sec[0] === "screens") {
        var n = document.createElement("small");
        n.textContent = content.screens.length + " questions";
        b.appendChild(n);
      }
      b.classList.toggle("on", sec[0] === obSec);
      if (sec[0] === obSec) b.setAttribute("aria-current", "true");
      b.addEventListener("click", function () { obSec = sec[0]; renderObNav(); });
      nav.appendChild(b);
    });
    Array.prototype.forEach.call(document.querySelectorAll("#body-onboarding [data-sec]"), function (el) {
      el.classList.toggle("hidden", el.getAttribute("data-sec") !== obSec);
    });
  }

  // What is on screen against what was last loaded or saved: the number of fields that differ.
  var saved = null;
  function diffCount(a, b) {
    if (a !== null && b !== null && typeof a === "object" && typeof b === "object") {
      var keys = {}, n = 0;
      Object.keys(a).concat(Object.keys(b)).forEach(function (k) { keys[k] = 1; });
      Object.keys(keys).forEach(function (k) { n += diffCount(a[k], b[k]); });
      return n;
    }
    return a === b ? 0 : 1;
  }
  function unsaved() {
    var n = saved ? diffCount(saved, content) : 0;
    var el = $("status");
    el.classList.toggle("warn", n > 0);
    el.textContent = n > 0 ? n + " unsaved change" + (n === 1 ? "" : "s") : "version " + content.version;
  }
  $("body-onboarding").addEventListener("input", unsaved);
  $("body-onboarding").addEventListener("change", unsaved);

  // fresh: the content was just loaded, saved or restored, so it is the new baseline. The cards
  // fill in missing parts of the document as they draw, so the baseline is taken after the draw.
  function render(fresh) {
    var host = $("screens");
    host.textContent = "";
    content.screens.forEach(function (s) { host.appendChild(screenCard(s)); });
    var one = function (id, build) {
      var host = $(id);
      host.textContent = "";
      host.appendChild(build());
    };
    one("welcome", welcomeCard);
    one("building", buildingCard);
    one("summary", summaryCard);
    one("ui", uiCard);
    one("beats", beatsCard);
    one("target", targetCard);
    one("pace", paceCard);
    one("plan", planCard);
    one("signup", signupCard);
    one("health", healthCard);
    one("liveActivity", liveActivityCard);
    one("firstMeal", firstMealCard);
    one("refusals", refusalsCard);
    renderObNav();
    if (fresh) saved = JSON.parse(JSON.stringify(content));
    unsaved();
  }

  function showErrors(list) {
    var box = $("errors");
    var ul = box.querySelector("ul");
    ul.textContent = "";
    if (!list || !list.length) { box.classList.add("hidden"); return; }
    list.forEach(function (e) {
      var li = document.createElement("li");
      li.textContent = e;
      ul.appendChild(li);
    });
    box.classList.remove("hidden");
    box.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  // ── Funnel ─────────────────────────────────────────────────────────────────────────────────

  function pct(part, whole) {
    return whole ? Math.round((part / whole) * 100) + "%" : "—";
  }

  // Milliseconds as seconds, "—" for a leg nothing in the window carried.
  function secs(ms) { return ms == null ? "—" : (ms / 1000).toFixed(1) + " s"; }

  // What the provider priced — a floor while any analysis that day went unpriced (#484).
  function spend(d) {
    var usd = d.costUsd === null ? "—" : "$" + d.costUsd.toFixed(4);
    return d.unpriced ? usd + " · " + d.unpriced + " unpriced" : usd;
  }

  // A cell, right-aligned from column "from" on: numbers read down a column, words read across.
  function td(tr, text, i, from) {
    var c = document.createElement("td");
    c.textContent = String(text);
    if (i >= from) c.classList.add("r");
    tr.appendChild(c);
    return c;
  }

  // The empty state of a table: one row that says so, in the table's own width.
  function emptyRow(body, cols, text) {
    if (body.childElementCount) return;
    var tr = document.createElement("tr");
    var c = document.createElement("td");
    c.colSpan = cols;
    c.className = "empty";
    c.textContent = text;
    tr.appendChild(c);
    body.appendChild(tr);
  }

  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  // "2026-10-10" as "Sat 10 Oct". The date is a calendar day, not an instant, so it is read in UTC.
  function dayLabel(s) {
    var p = String(s).split("-");
    var d = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
    return isNaN(d.getTime()) ? String(s) : WEEKDAYS[d.getUTCDay()] + " " + d.getUTCDate() + " " + MONTHS[d.getUTCMonth()];
  }

  // An instant as "8 Oct 10:02", in the browser's own zone.
  function atLabel(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    var two = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getDate() + " " + MONTHS[d.getMonth()] + " " + two(d.getHours()) + ":" + two(d.getMinutes());
  }

  function sum(list, f) {
    var n = 0;
    list.forEach(function (x) { n += f(x); });
    return n;
  }

  function pct1(part, whole) {
    return whole ? (Math.round((part / whole) * 1000) / 10).toFixed(1) + "%" : "—";
  }

  // One KPI card: label, value (with an optional small suffix), and a line under it. tone is
  // "up", "dn" or "warn", or empty for the muted default.
  function kpi(host, label, value, suffix, sub, tone) {
    var card = document.createElement("div");
    card.appendChild(el("div", "k", label));
    var v = el("div", "v2", value);
    if (suffix) { v.appendChild(document.createTextNode(" ")); v.appendChild(el("small", null, suffix)); }
    card.appendChild(v);
    // sub is one line, or a list of them; tone colours the first.
    [].concat(sub || []).forEach(function (line, i) { card.appendChild(el("div", tone && !i ? "dl " + tone : "dl", line)); });
    host.appendChild(card);
  }

  // The Show-all control of a box: hidden when there is nothing more to show.
  function moreButton(btn, total, shown, all, noun) {
    btn.classList.toggle("hidden", total <= shown);
    btn.textContent = all ? "Show last " + shown + " " + noun : "Show all " + total + " " + noun;
  }

  // ── The window every time-based view reads over (ieat-app#2776) ────────────────────────────
  //
  // From/To are instants typed in the browser's own zone and sent as ISO; either may be left open —
  // an empty box is "everything on that side" — and both empty is All time. It is ONE range for
  // every panel that has one, and it lives in the hash so a link reproduces exactly what the
  // admin was looking at. Content and system views never show it.
  var RANGED = { numbers: 1, pushes: 1, funnel: 1, versions: 1, experiments: 1, campaigns: 1, referrals: 1, accounts: 1, recognitions: 1 };
  var range = { from: null, to: null };
  var rangeSet = false;   // the admin or a link named a window — until then the hash stays clean
  var rangePreset = null; // the preset button that set the window ("range-7d"…), null once a box is typed

  // The boxes are calendar dates in the browser's zone, ONE rule: From is that day's first instant,
  // To that day's last (the server's "to" is inclusive), both sent to the server as UTC instants.
  // "YYYY-MM-DD" as <input type="date"> wants it.
  function localInput(d) {
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
  }
  // new Date("2026-11-03") would be UTC midnight; a date box means the admin's own midnight.
  function dayStart(v) {
    var m = /^(\\d{4})-(\\d{2})-(\\d{2})$/.exec(v || "");
    if (!m) return null;
    var d = new Date(+m[1], +m[2] - 1, +m[3]);
    return isNaN(d.getTime()) ? null : d;
  }
  function dayEnd(v) {
    var d = dayStart(v);
    return d ? new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 0, 0, 0, -1) : null;
  }
  var ZONE = (function () { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (e) { return ""; } })();

  function rangeQS() {
    // An ask with both ends open is all: nothing means "no choice yet", when the API
    // would fall back to its days default and never see All time at all.
    if (!range.from && !range.to) return rangeSet ? "all=1" : "";
    var q = "";
    if (range.from) q = "from=" + encodeURIComponent(range.from.toISOString());
    if (range.to) q += (q ? "&" : "") + "to=" + encodeURIComponent(range.to.toISOString());
    return q;
  }
  function rangeQuery() { var q = rangeQS(); return q ? "?" + q : ""; }

  // What the open view is being asked for, in words: "3 Nov 14:00 → 9 Nov 14:00".
  function rangeLabel() {
    if (!range.from && !range.to) return "All time";
    return (range.from ? atLabel(range.from.toISOString()) : "the start") + " → " + (range.to ? atLabel(range.to.toISOString()) : "now");
  }
  // The server's own echo of the same ask — what it actually filtered by.
  function echoLabel(e) {
    if (!e) return rangeLabel();
    if (e.days) return e.days + " days";
    if (!e.from && !e.to) return "All time";
    return (e.from ? atLabel(e.from) : "the start") + " → " + (e.to ? atLabel(e.to) : "now");
  }

  function writeRangeToHash() {
    if (!rangeSet || !(viewId in RANGED)) return;
    history.replaceState(null, "", "#" + viewId + "?" + rangeQS());
  }

  var rangeNoteEl = null;
  var lastEcho = null;    // the last range echo a loader got back — the note quotes it
  function rangeNote() {
    if (rangeNoteEl) rangeNoteEl.textContent = lastEcho ? echoLabel(lastEcho) : (rangeSet ? rangeLabel() : "");
  }

  function applyRange(from, to) {
    range.from = from;
    range.to = to;
    rangeSet = true;
    lastEcho = null;
    writeRangeToHash();
    rangeNote();
  }

  function drawWindow(id) {
    var seg = $("head-window");
    seg.classList.toggle("hidden", !(id in RANGED));
    seg.textContent = "";
    if (!(id in RANGED)) return;
    var mk = function (label, input) {
      var w = el("label", "rng");
      w.appendChild(el("span", "rng-l", label));
      w.appendChild(input);
      return w;
    };
    var from = document.createElement("input");
    from.type = "date";
    from.id = "range-from";
    from.setAttribute("aria-label", "From");
    var to = document.createElement("input");
    to.type = "date";
    to.id = "range-to";
    to.setAttribute("aria-label", "To");
    if (range.from) from.value = localInput(range.from);
    if (range.to) to.value = localInput(range.to);
    var mark = function () {
      Array.prototype.forEach.call(seg.querySelectorAll("button"), function (b) { b.classList.toggle("on", b.id === rangePreset); });
    };
    var change = function () {
      rangePreset = (!from.value && !to.value) ? "range-all" : null;
      mark();
      applyRange(dayStart(from.value), dayEnd(to.value));
      run(id);
    };
    from.addEventListener("change", change);
    to.addEventListener("change", change);
    seg.appendChild(mk("From", from));
    seg.appendChild(mk("To", to));
    // Rolling windows ending now — "Last 24 hours" is now − 24h, not today.
    [["range-24h", "Last 24 hours", 1], ["range-7d", "7 days", 7], ["range-30d", "30 days", 30]].forEach(function (p) {
      var b = el("button", "", p[1]);
      b.id = p[0];
      b.addEventListener("click", function () {
        var now = new Date(), f = new Date(now.getTime() - p[2] * 86400000);
        from.value = localInput(f);
        to.value = localInput(now);
        rangePreset = p[0];
        mark();
        applyRange(f, now);
        run(id);
      });
      seg.appendChild(b);
    });
    var all = el("button", "", "All time");
    all.id = "range-all";
    all.addEventListener("click", function () {
      from.value = "";
      to.value = "";
      rangePreset = "range-all";
      mark();
      applyRange(null, null);
      run(id);
    });
    seg.appendChild(all);
    if (rangeSet && !range.from && !range.to) rangePreset = "range-all";
    mark();
    rangeNoteEl = el("span", "rng-note", "");
    rangeNoteEl.id = "range-note";
    seg.appendChild(rangeNoteEl);
    var zone = el("span", "rng-note", "Dates in " + (ZONE || "your browser's time zone") + ", sent as UTC");
    zone.id = "range-zone";
    seg.appendChild(zone);
    lastEcho = null;
    rangeNote();
  }

  var numData = null;       // the last /admin/api/metrics answer, oldest day first
  var numPrior = null;      // the window of the same length that ended where this one began
  var numAll = false;       // the table shows every day, not the last seven

  function renderNumbers() {
    var m = numData;
    var days = m.days.slice().reverse();   // newest first on screen; the server's order is a window's
    var today = days[0] || { analyses: 0 };
    var N = days.length;
    var kp = $("numbers-kpi");
    kp.textContent = "";
    kpi(kp, days.length ? "Analyses " + dayLabel(days[0].date) : "Analyses", String(today.analyses), "", "");
    var signups = sum(days, function (d) { return d.signups; });
    var prior = numPrior ? sum(numPrior.days, function (d) { return d.signups; }) : 0;
    if (numPrior && prior > 0) {
      var change = Math.round(((signups - prior) / prior) * 100);
      kpi(kp, "Signups · " + N + " days", String(signups), "", (change >= 0 ? "+" : "") + change + "% on the " + (numPrior.days.length === 7 ? "week" : numPrior.days.length + " days") + " before", change >= 0 ? "up" : "dn");
    } else {
      kpi(kp, "Signups · " + N + " days", String(signups), "", "");
    }
    // These three cover the selected window itself, which is what this read is.
    var a = numData;
    kpi(kp, "Came back next day", pct(a.d1.returned, a.d1.eligible), "", [
      a.d1.returned + " of " + a.d1.eligible,
      "on day 7 " + a.d7.returned + " of " + a.d7.eligible + " (" + pct(a.d7.returned, a.d7.eligible) + ")"
    ]);
    kpi(kp, "Photo turn, p50", secs(a.latency.total.p50), "", [
      "p95 " + secs(a.latency.total.p95) + " · n=" + a.latency.n,
      secs(a.latency.queue.p50) + " to the call · " + secs(a.latency.firstItem.p50) + " to first item"
    ]);

    var shown = numAll ? days : days.slice(0, 7);
    // The days the window actually touched, which is what every number here aggregates: a "Last
    // 24 hours" ask reads its two days, and an All time one reads the span it covered — the
    // store's cap is visible in the earliest day, not hidden behind the word "all" (#2779).
    $("numbers-title").textContent = m.days.length
      ? dayLabel(m.days[0].date) + (m.days[0].date.slice(0, 4) !== m.days[m.days.length - 1].date.slice(0, 4) ? " " + m.days[0].date.slice(0, 4) : "")
        + " → " + dayLabel(m.days[m.days.length - 1].date) + " · " + m.days.length + " days"
      : echoLabel(m.range);
    moreButton($("numbers-more"), days.length, 7, numAll, "days");
    var body = $("metrics").querySelector("tbody");
    body.textContent = "";
    shown.forEach(function (d) {
      var tr = document.createElement("tr");
      [dayLabel(d.date), String(d.signups), String(d.activations), String(d.analyses), spend(d)].forEach(function (t, i) {
        td(tr, t, i, 1);
      });
      body.appendChild(tr);
    });
    emptyRow(body, 5, "No days to show yet.");
    if (shown.length) {
      // The total is the WHOLE window, not the rows on screen: "Show all" changes the rows, never
      // the sums, and the KPI above reads the same window (ieat-app#4333).
      var priced = days.filter(function (d) { return d.costUsd !== null; });
      var tot = document.createElement("tr");
      tot.className = "tot";
      ["Total · " + N + " days",
        String(sum(days, function (d) { return d.signups; })),
        String(sum(days, function (d) { return d.activations; })),
        String(sum(days, function (d) { return d.analyses; })),
        spend({ costUsd: priced.length ? sum(priced, function (d) { return d.costUsd; }) : null, unpriced: sum(days, function (d) { return d.unpriced; }) })
      ].forEach(function (t, i) { td(tot, t, i, 1); });
      body.appendChild(tot);
    }
  }

  function loadMetrics() {
    return api("GET", "/admin/api/metrics" + rangeQuery()).then(function (m) {
      numData = m;
      lastEcho = m.range;
      rangeNote();
      // The comparison card asks for the window that came BEFORE: the same span, ending where
      // this one starts. The echo carries the resolved bounds even for a days ask; an open
      // start has no before.
      var e = m.range || {};
      // A days answer is zone-calendar rows, not instants: the window before it is the first
      // half of one twice as long. A clamped ask that comes back no longer reads as no prior.
      if (e.days && !e.from) {
        return api("GET", "/admin/api/metrics?days=" + e.days * 2).then(function (p) {
          var rows = p.days || [];
          numPrior = rows.length > e.days ? { days: rows.slice(0, e.days) } : null;
          renderNumbers();
        });
      }
      if (!e.from) { numPrior = null; renderNumbers(); return; }
      // The window counted whole instance-zone days — m.days, oldest first — so the window of the
      // same length before it ends the day BEFORE the first of them. A "to" of the echo's "from"
      // lands inside that first day and counts it in both windows (#2779).
      var n0 = m.days.length;
      if (n0 === 0) { numPrior = null; renderNumbers(); return; }
      var prev = "?from=" + encodeURIComponent(dayInstant(m.timezone, dayMinus(m.days[0].date, n0)).toISOString())
        + "&to=" + encodeURIComponent(dayInstant(m.timezone, dayMinus(m.days[0].date, 1)).toISOString());
      return api("GET", "/admin/api/metrics" + prev).then(function (p) {
        numPrior = p;
        renderNumbers();
      });
    });
  }

  $("numbers-more").addEventListener("click", function () { numAll = !numAll; renderNumbers(); });

  var pushData = null;      // the last /admin/api/push/stats answer
  var pushAll = false;      // every day of the window, not the last seven

  // A calendar day in the zone the instance counts push days in — today when 'at' is not given.
  function dayInZone(tz, at) {
    try { return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(at || new Date()); }
    catch (e) { return (at || new Date()).toISOString().slice(0, 10); }
  }
  // "date" minus n calendar days — the arithmetic stays in YYYY-MM-DD, so no zone touches it.
  function dayMinus(date, n) {
    var d = new Date(date + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() - n);
    return d.toISOString().slice(0, 10);
  }
  // An instant that lands on "date" in zone "tz": noon UTC, corrected by what the zone says it
  // maps to — converging in at most two steps, since zones span UTC-12 to UTC+14.
  function dayInstant(tz, date) {
    var t = new Date(date + "T12:00:00Z");
    for (var i = 0; i < 3; i++) {
      var d = dayInZone(tz, t);
      if (d === date) return t;
      t = new Date(t.getTime() + (d < date ? 86400000 : -86400000));
    }
    return t;
  }

  function renderPushes() {
    var v = pushData;
    var endDay = Date.parse(dayInZone(v.timezone, v.range && v.range.to ? new Date(v.range.to) : null) + "T00:00:00Z");
    var cutOf = function (n) { return new Date(endDay - (n - 1) * 86400000).toISOString().slice(0, 10); };
    var rows = v.rows.slice().sort(function (a, b) { return a.day < b.day ? 1 : a.day > b.day ? -1 : 0; });
    var sent = sum(rows, function (r) { return r.sent; });
    var delivered = sum(rows, function (r) { return r.delivered; });
    var opened = sum(rows, function (r) { return r.opened; });
    var dead = sum(rows, function (r) { return r.dead; });
    var kp = $("pushes-kpi");
    kp.textContent = "";
    kpi(kp, "Sent · " + echoLabel(v.range), String(sent), "", "");
    kpi(kp, "Delivered", String(delivered), "", pct(delivered, sent));
    kpi(kp, "Opened", String(opened), "", pct1(opened, delivered) + " of delivered");
    kpi(kp, "Dead tokens", String(dead), "", dead ? "dropped when found dead" : "", dead ? "warn" : "");
    $("pushes-zone").textContent = v.timezone;
    var daysInWindow = rows.length ? Math.max(1, Math.round((endDay - Date.parse(rows[rows.length - 1].day + "T00:00:00Z")) / 86400000) + 1) : 0;
    moreButton($("pushes-more"), daysInWindow, 7, pushAll, "days");
    var last7 = cutOf(7);
    var body = $("pushes").querySelector("tbody");
    body.textContent = "";
    (pushAll ? rows : rows.filter(function (r) { return r.day >= last7; })).forEach(function (r) {
      var tr = document.createElement("tr");
      [dayLabel(r.day), r.kind, r.templateKey, r.sent, r.accepted, r.dead, r.delivered, r.opened, r.converted].forEach(function (t, i) {
        td(tr, t, i, 3);
      });
      body.appendChild(tr);
    });
    emptyRow(body, 9, "Nothing has been sent in this window.");
  }

  // Who got each push and what it said (#844). The text is what was stored at send time; a row
  // from before that was stored shows a dash rather than today's template.
  function renderRecentPushes(v) {
    var body = document.createElement("tbody");
    v.sends.forEach(function (s) {
      var tr = document.createElement("tr");
      td(tr, s.createdAt.slice(0, 16).replace("T", " "), 0, 99);
      var c = document.createElement("td");
      c.appendChild(actorEl(s.userId, s.email || s.userId.slice(0, 8)));
      tr.appendChild(c);
      td(tr, s.templateKey + (s.variant ? " · " + s.variant : ""), 0, 99);
      var t = document.createElement("td");
      if (s.title === null && s.body === null) t.textContent = "—";
      else { var b = document.createElement("b"); b.textContent = s.title || ""; t.appendChild(b); t.appendChild(document.createElement("br")); t.appendChild(document.createTextNode(s.body || "")); }
      tr.appendChild(t);
      td(tr, s.state, 0, 99);
      body.appendChild(tr);
    });
    emptyRow(body, 5, "Nothing has been sent yet.");
    $("pushes-recent").querySelector("tbody").replaceWith(body);
  }

  // The recent list is a second read: if it fails the counts still stand, but the table says
  // so instead of leaving the last list up as if it were current.
  function recentPushesFailed(e) {
    console.warn("push/recent", e);
    var body = document.createElement("tbody");
    emptyRow(body, 5, "Could not load recent pushes: " + ((e && e.message) || "error"));
    $("pushes-recent").querySelector("tbody").replaceWith(body);
  }

  function loadPushes() {
    api("GET", "/admin/api/push/recent?limit=50").then(renderRecentPushes).catch(recentPushesFailed);
    return api("GET", "/admin/api/push/stats" + rangeQuery()).then(function (v) {
      pushData = v;
      lastEcho = v.range;
      rangeNote();
      renderPushes();
    });
  }

  $("pushes-more").addEventListener("click", function () { pushAll = !pushAll; renderPushes(); });

  // ── Campaigns (ieat-app#1761) ──────────────────────────────────────────────────────────────
  var campaignOptions = null;
  var campData = null;      // the last /admin/api/campaigns answer
  var campSel = null;       // id of the open campaign
  var campNote = null;      // { id, text }: the dry run or test send line of one campaign
  var campMode = "list";    // "list" or "new"
  var campTestUser = "";

  function campaignErrors(e) {
    var box = $("campaign-errors");
    var list = box.querySelector("ul");
    list.textContent = "";
    var msgs = e && e.body && e.body.errors ? e.body.errors : e && e.body && e.body.reason ? [e.body.reason] : e ? [e.message] : [];
    msgs.forEach(function (m) { var li = document.createElement("li"); li.textContent = m; list.appendChild(li); });
    box.classList.toggle("hidden", msgs.length === 0);
  }

  var SEG_LABEL = { langs: "lang", entitlement: "subscription", streakBand: "streak", sinceLog: "last log" };
  var SEG_FLAG = { onboarded: ["onboarded", "not onboarded"], tipsConsent: ["tips and offers on", "tips and offers off"], staffOnly: ["staff only", "not staff only"] };
  function segmentChips(c) {
    var out = [];
    Object.keys(c.segment).forEach(function (k) {
      var v = c.segment[k];
      if (SEG_FLAG[k]) out.push(SEG_FLAG[k][v ? 0 : 1]);
      else out.push((SEG_LABEL[k] || k) + ": " + (Array.isArray(v) ? v.join(", ") : String(v)));
    });
    if (!out.length) out.push("everyone");
    if (c.promotional) out.push("promotional");
    return out;
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function checks(name, values) {
    var wrap = el("div", "checks");
    wrap.dataset.name = name;
    values.forEach(function (v) {
      var l = el("label", "cchip");
      var box = document.createElement("input");
      box.type = "checkbox";
      box.value = v;
      l.appendChild(box);
      l.appendChild(document.createTextNode(v));
      wrap.appendChild(l);
    });
    return wrap;
  }

  function campaignField(labelText, control) {
    var wrap = el("div", "field");
    wrap.appendChild(el("label", null, labelText));
    wrap.appendChild(control);
    return wrap;
  }

  // any / yes / no, one of three, read from dataset.value ("" is any).
  function triState(name) {
    var seg = el("span", "aseg");
    seg.dataset.name = name;
    seg.dataset.value = "";
    [["", "any"], ["true", "yes"], ["false", "no"]].forEach(function (o) {
      var b = el("button", o[0] === "" ? "on" : "", o[1]);
      b.addEventListener("click", function () {
        seg.dataset.value = o[0];
        Array.prototype.forEach.call(seg.children, function (x) { x.classList.toggle("on", x === b); });
      });
      seg.appendChild(b);
    });
    return seg;
  }

  function buildCampaignForm(o) {
    var host = $("campaign-form");
    host.textContent = "";
    var name = document.createElement("input"); name.placeholder = "Name";
    var tpl = document.createElement("input"); tpl.placeholder = "campaign:spring-win-back"; tpl.setAttribute("list", "campaign-keys");
    var time = document.createElement("input"); time.type = "time"; time.value = "18:30";
    var pctIn = document.createElement("input"); pctIn.type = "number"; pctIn.min = "0"; pctIn.max = "100"; pctIn.value = "10";
    var variants = document.createElement("input"); variants.type = "number"; variants.min = "1"; variants.max = "4"; variants.value = "1";
    var holdout = document.createElement("input"); holdout.type = "number"; holdout.min = "0"; holdout.max = "10"; holdout.value = "0";
    var promo = el("button", "asw");
    promo.setAttribute("role", "switch"); promo.setAttribute("aria-label", "Promotional"); promo.setAttribute("aria-checked", "true"); promo.classList.add("on");
    promo.addEventListener("click", function () { var on = promo.getAttribute("aria-checked") !== "true"; promo.setAttribute("aria-checked", String(on)); promo.classList.toggle("on", on); });
    var langs = checks("langs", o.langs);
    var ent = checks("entitlement", o.entitlement);
    var streak = checks("streakBand", o.streakBands);
    var since = checks("sinceLog", o.sinceLog);
    var onboarded = triState("onboarded");
    var tips = triState("tipsConsent");
    var staff = triState("staffOnly");
    var grid = el("div", "cgrid");
    [campaignField("Name", name), campaignField("Copy key (written below)", tpl), campaignField("Local send time", time), campaignField("Rollout %", pctIn), campaignField("Variants (1-4)", variants), campaignField("Holdout % (0-10)", holdout)].forEach(function (f) { grid.appendChild(f); });
    host.appendChild(grid);
    host.appendChild(el("span", "grp", "Who gets it · none ticked = all"));
    host.appendChild(campaignField("Languages", langs));
    host.appendChild(campaignField("Subscription", ent));
    host.appendChild(campaignField("Streak", streak));
    host.appendChild(campaignField("Days since the last log", since));
    var flags = el("div", "flags");
    [campaignField("Onboarded", onboarded), campaignField("Tips and offers consent", tips), campaignField("Staff allowlist only", staff)].forEach(function (f) { flags.appendChild(f); });
    host.appendChild(flags);
    var pr = el("div", "promo");
    pr.appendChild(promo);
    pr.appendChild(el("span", null, "Promotional — only accounts with tips and offers on"));
    host.appendChild(pr);
    var foot = el("div", "cfoot");
    var cancel = el("button", null, "Cancel");
    cancel.addEventListener("click", function () { campaignErrors(null); campMode = "list"; renderCampaigns(); });
    var create = el("button", "primary", "Create draft");
    create.addEventListener("click", function () {
      var seg = {};
      [langs, ent, streak, since].forEach(function (g) {
        var on = Array.prototype.filter.call(g.querySelectorAll("input"), function (i) { return i.checked; }).map(function (i) { return i.value; });
        if (on.length) seg[g.dataset.name] = on;
      });
      [onboarded, tips, staff].forEach(function (sel) { if (sel.dataset.value !== "") seg[sel.dataset.name] = sel.dataset.value === "true"; });
      campaignErrors(null);
      api("POST", "/admin/api/campaigns", {
        name: name.value, templateKey: tpl.value, segment: seg, localSendTime: time.value,
        rolloutPct: Number(pctIn.value), promotional: promo.getAttribute("aria-checked") === "true",
        variants: Number(variants.value), holdoutPct: Number(holdout.value)
      }).then(function (r) {
        campMode = "list";
        if (r && r.row && r.row.id) campSel = r.row.id;
        return loadCampaigns();
      }).catch(campaignErrors);
    });
    foot.appendChild(cancel);
    foot.appendChild(create);
    host.appendChild(foot);
  }

  function campMenusClose() {
    Array.prototype.forEach.call(document.querySelectorAll("#camp-detail .amenu"), function (m) { m.classList.add("hidden"); });
  }
  document.addEventListener("click", function (e) { if (!e.target.closest || !e.target.closest(".mwrap")) campMenusClose(); });
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    campMenusClose();
  });

  // One action on one campaign: clear the line, run it, read the list again. A refusal is shown
  // in the errors box and the list is read again anyway, so the screen never lies about the state.
  function campRun(run) {
    campaignErrors(null);
    campNote = null;
    return run().then(function () { return loadCampaigns(); }, function (e) { campaignErrors(e); return loadCampaigns(); }).catch(campaignErrors);
  }

  function campStatus(c, to) {
    return function () { return api("POST", "/admin/api/campaigns/" + c.id + "/status", { status: to }); };
  }

  var CHIP_TONE = { running: "g", scheduled: "", paused: "w", killed: "b", done: "n", draft: "n", blocked: "b" };
  function statusChip(status) { return el("span", ("chip " + (CHIP_TONE[status] || "n")).trim(), status); }
  function campaignChip(c) { return statusChip(c.blocked ? "blocked" : c.status); }

  function renderList(v) {
    var host = $("camp-list");
    host.textContent = "";
    v.campaigns.forEach(function (c) {
      var b = el("button", c.id === campSel ? "citem on" : "citem");
      if (c.id === campSel) b.setAttribute("aria-current", "true");
      var t = el("span", "t");
      t.appendChild(el("b", null, c.name));
      t.appendChild(el("span", null, c.report.sent + " sent · rollout " + c.rolloutPct + "%"));
      var bar = el("div", "abar");
      var fill = document.createElement("i");
      fill.style.width = Math.max(0, Math.min(100, c.rolloutPct)) + "%";
      bar.appendChild(fill);
      b.appendChild(t);
      b.appendChild(bar);
      b.appendChild(campaignChip(c));
      b.addEventListener("click", function () {
        campSel = c.id;
        campNote = null;
        campaignErrors(null);
        renderCampaigns();
      });
      host.appendChild(b);
    });
  }

  function armsTable(c) {
    var frame = el("div", "card flush");
    var wrap = el("div", "scrollx");
    var t = document.createElement("table");
    var head = document.createElement("tr");
    ["Arm", "Accounts", "Opened", "Converted", "Conversion"].forEach(function (x, i) { var th = el("th", i ? "r" : "", x); head.appendChild(th); });
    var thead = document.createElement("thead"); thead.appendChild(head); t.appendChild(thead);
    var tbody = document.createElement("tbody");
    c.report.groups.forEach(function (g) {
      var tr = document.createElement("tr");
      [g.group === "holdout" ? "holdout (not sent)" : g.group, g.users, g.group === "holdout" ? "—" : g.opened + " (" + pct(g.opened, g.users) + ")", g.converted, pct(g.converted, g.users)].forEach(function (x, i) { td(tr, x, i, 1); });
      tbody.appendChild(tr);
    });
    t.appendChild(tbody);
    wrap.appendChild(t);
    frame.appendChild(wrap);
    return frame;
  }

  function renderDetail(v) {
    var host = $("camp-detail");
    host.textContent = "";
    var c = v.campaigns.filter(function (x) { return x.id === campSel; })[0];
    if (!c) return;
    var ph = el("div", "ph");
    ph.appendChild(el("b", null, c.name));
    ph.appendChild(campaignChip(c));
    ph.appendChild(el("span", "grow"));
    var next = c.status === "draft" ? ["Schedule", "scheduled"] : c.status === "paused" ? ["Resume", "scheduled"] : c.status === "scheduled" || c.status === "running" ? ["Pause", "paused"] : null;
    if (next) {
      var main = el("button", "primary", next[0]);
      main.addEventListener("click", function () { campRun(campStatus(c, next[1])); });
      ph.appendChild(main);
    }
    if (c.status !== "done" && c.status !== "killed") {
      var mw = el("div", "mwrap");
      var more = el("button", null, "⋯");
      more.setAttribute("aria-label", "More actions");
      more.setAttribute("aria-haspopup", "true");
      var menu = el("div", "amenu hidden");
      var item = function (label, cls, fn) {
        var b = el("button", cls, label);
        b.addEventListener("click", function () { menu.classList.add("hidden"); fn(); });
        menu.appendChild(b);
      };
      item("Raise rollout", "", function () {
        campRun(function () {
          var to = Number(prompt("New rollout % (now " + c.rolloutPct + ")", String(Math.min(100, c.rolloutPct + 10))));
          if (!(to >= 0 && to <= 100)) return Promise.resolve();
          return api("PATCH", "/admin/api/campaigns/" + c.id, { rolloutPct: Math.round(to) });
        });
      });
      item("Dry run", "", function () {
        campRun(function () {
          return api("POST", "/admin/api/campaigns/" + c.id + "/dry-run").then(function (r) {
            campNote = { id: c.id, text: "Dry run: would reach " + r.wouldSend + " account(s), hold out " + r.heldOut + ". Nothing was sent." };
          });
        });
      });
      item("Test send", "", function () {
        askConfirm("Test send " + c.name, "Sends this campaign's text to one staff account's devices. Nobody else gets it.", "Test send", function (who) {
          campTestUser = who.trim();
          campRun(function () {
            return api("POST", "/admin/api/campaigns/" + c.id + "/test", { userId: campTestUser })
              .then(function (r) { campNote = { id: c.id, text: "Test send: " + r.sent + " device(s)." }; });
          });
        }, { input: campTestUser, placeholder: "Staff account id" });
      });
      menu.appendChild(document.createElement("hr"));
      item("Done", "", function () {
        askConfirm("Mark " + c.name + " done?", "It stops sending for good.", "Done", function () { campRun(campStatus(c, "done")); });
      });
      item("Kill", "d", function () {
        askConfirm("Kill " + c.name + "?", "It stops now and cannot be resumed. Pause stops it and keeps Resume.", "Kill", function () { campRun(campStatus(c, "killed")); }, { danger: true });
      });
      more.addEventListener("click", function () {
        var open = menu.classList.contains("hidden");
        campMenusClose();
        menu.classList.toggle("hidden", !open);
      });
      mw.appendChild(more);
      mw.appendChild(menu);
      ph.appendChild(mw);
    }
    host.appendChild(ph);

    var pb = el("div", "pb");
    if (campNote && campNote.id === c.id) pb.appendChild(el("div", "aerr ok", campNote.text));
    var chips = el("div", "chips");
    segmentChips(c).forEach(function (t) { chips.appendChild(el("span", "chip n", t)); });
    pb.appendChild(chips);
    var meta = el("div", "cmeta");
    var send = el("span", null, "Send at ");
    send.appendChild(el("b", null, c.localSendTime + " local"));
    var roll = el("span", null, "Rollout ");
    roll.appendChild(el("b", null, c.rolloutPct + "%"));
    meta.appendChild(send);
    meta.appendChild(roll);
    meta.appendChild(el("span", null, c.variants + (c.variants === 1 ? " arm" : " arms") + (c.holdoutPct ? " · " + c.holdoutPct + "% held out" : "")));
    pb.appendChild(meta);
    if (c.report.groups.length) {
      pb.appendChild(armsTable(c));
      var e = c.effect;
      var p;
      if (!e) p = el("p", "cfine", "No treated-minus-holdout figure yet: it needs sent accounts and a holdout.");
      else {
        var pp = function (x) { return (x * 100).toFixed(1) + " pts"; };
        p = el("p", null, "Treated minus holdout conversion: " + pp(e.comparison.diff) + " (95% CI " + pp(e.comparison.lo) + " to " + pp(e.comparison.hi) + ") — " +
          (e.comparison.significant ? "the interval excludes zero." : "not distinguishable from zero."));
      }
      pb.appendChild(p);
    }
    var copy = v.copy.filter(function (k) { return k.key === c.templateKey; })[0];
    pb.appendChild(el("span", "cfine", "Copy: " + c.templateKey + " · " +
      (!copy ? "nothing written yet" : copy.gaps.length ? "missing or draft: " + copy.gaps.join(", ") : "complete in " + copy.langs.length + " languages")));
    host.appendChild(pb);
  }

  // The header's right side belongs to the open view, so it is built once and shown for #campaigns.
  var headActs = el("div", "hacts hidden");
  var stopAll = el("button");
  var newCamp = el("button", "primary", "New");
  newCamp.appendChild(el("span", "wide", " campaign"));
  headActs.appendChild(stopAll);
  headActs.appendChild(newCamp);
  document.querySelector(".ahead").appendChild(headActs);
  function openNewCampaign() {
    campaignErrors(null);
    buildCampaignForm(campaignOptions);
    campMode = "new";
    renderCampaigns();
    window.scrollTo(0, 0);
  }
  newCamp.addEventListener("click", openNewCampaign);
  $("campaign-new").addEventListener("click", openNewCampaign);
  stopAll.addEventListener("click", function () {
    var killed = campData.killed;
    var go = function () {
      campaignErrors(null);
      api("POST", "/admin/api/campaigns/kill", { killed: !killed }).then(function () { return loadCampaigns(); }).catch(campaignErrors);
    };
    if (killed) go();
    else askConfirm("Stop every campaign now?", "Runs stop between two sends. Resume all campaigns starts them where they stopped.", "Stop all campaigns", go, { danger: true });
  });
  function syncHead() {
    var none = !campData || campData.campaigns.length === 0;
    // The hash may carry the window (#campaigns?from=…), so the view is the part before "?".
    headActs.classList.toggle("hidden", location.hash.split("?")[0] !== "#campaigns" || !campData || campMode !== "list");
    newCamp.classList.toggle("hidden", none);
  }
  window.addEventListener("hashchange", syncHead);

  function renderCampaigns() {
    var v = campData;
    var none = v.campaigns.length === 0;
    $("camp-list-mode").classList.toggle("hidden", campMode !== "list");
    $("camp-new-mode").classList.toggle("hidden", campMode !== "new");
    $("campaigns-state").classList.toggle("hidden", !v.killed);
    $("campaigns-empty").classList.toggle("hidden", !none);
    $("camps").classList.toggle("hidden", none);
    stopAll.textContent = v.killed ? "Resume all campaigns" : "Stop all campaigns";
    if (!v.campaigns.some(function (c) { return c.id === campSel; })) campSel = none ? null : v.campaigns[0].id;
    if (!none) { renderList(v); renderDetail(v); }
    $("campaigns-scope").textContent = "Reports count sends inside " + echoLabel(v.range) + ".";
    syncHead();
  }

  function loadCampaigns() {
    return api("GET", "/admin/api/campaigns" + rangeQuery()).then(function (v) {
      if (!campaignOptions) campaignOptions = v.options;
      campData = v;
      lastEcho = v.range;
      rangeNote();
      copyKeys(v.copy);
      renderCampaigns();
    });
  }

  // ── Campaign promo codes (calodex_app#3895) ────────────────────────────────────────────────
  //
  // The row shape and every refusal are the server's; this only collects the fields the selected
  // kind owns. Server data is written with textContent throughout, as everywhere on this page.
  var promoRows = [];

  function promoErrors(list) {
    var box = $("promo-errors");
    var ul = box.querySelector("ul");
    ul.textContent = "";
    if (!list || !list.length) { box.classList.add("hidden"); return; }
    list.forEach(function (e) {
      var li = document.createElement("li");
      li.textContent = e;
      ul.appendChild(li);
    });
    box.classList.remove("hidden");
  }

  function promoTerms(r) {
    if (r.kind === "free") return r.days + " days free";
    if (r.kind === "discount") return r.percent + "% off · " + r.discountCode;
    return r.days + "-day trial · checkout link";
  }

  function renderPromoCodes() {
    var body = $("promo-list").querySelector("tbody");
    body.textContent = "";
    promoRows.forEach(function (r) {
      var tr = document.createElement("tr");
      var code = td(tr, r.code, 0, 99);
      code.classList.add("amono");
      td(tr, r.kind.toUpperCase(), 0, 99);
      var terms = td(tr, promoTerms(r), 0, 99);
      terms.title = r.checkoutUrl || r.discountCode || "";
      td(tr, r.redeemed, 3, 3);
      td(tr, r.maxRedemptions == null ? "—" : r.maxRedemptions, 4, 4);
      td(tr, r.expiresAt ? r.expiresAt.slice(0, 16).replace("T", " ") : "never", 3, 3);
      var st = document.createElement("td");
      st.className = "r";
      var chip = document.createElement("span");
      chip.className = "chip " + (r.status === "live" ? "g" : r.status === "exhausted" ? "w" : "b");
      chip.textContent = r.status;
      st.appendChild(chip);
      tr.appendChild(st);
      var action = document.createElement("td");
      action.className = "r";
      if (r.status === "live") {
        var stop = document.createElement("button");
        stop.className = "small danger";
        stop.textContent = "Disable";
        stop.addEventListener("click", function () {
          if (!window.confirm("Disable " + r.code + "? It stops redeeming immediately.")) return;
          promoErrors([]);
          api("POST", "/admin/api/promo-codes/" + encodeURIComponent(r.code) + "/disable", {}).then(function () {
            $("promo-note").textContent = r.code + " disabled.";
            return loadPromoCodes();
          }).catch(function (e) {
            promoErrors((e.body && e.body.errors) || [e.message]);
          });
        });
        action.appendChild(stop);
      }
      tr.appendChild(action);
      body.appendChild(tr);
    });
    emptyRow(body, 8, "No promo codes yet.");
  }

  function loadPromoCodes() {
    return api("GET", "/admin/api/promo-codes").then(function (v) {
      promoRows = v.promos || [];
      renderPromoCodes();
    });
  }

  function syncPromoKind() {
    var kind = $("promo-kind").value;
    $("promo-days-wrap").classList.toggle("hidden", kind === "discount");
    $("promo-discount-wrap").classList.toggle("hidden", kind !== "discount");
    $("promo-percent-wrap").classList.toggle("hidden", kind !== "discount");
    $("promo-checkout-wrap").classList.toggle("hidden", kind !== "trial");
    $("promo-cap-wrap").classList.toggle("hidden", kind === "discount");
  }

  function promoNumber(id) {
    var raw = $(id).value.trim();
    return raw === "" ? null : Number(raw);
  }

  function promoPayload() {
    var kind = $("promo-kind").value;
    var body = { code: $("promo-code").value, kind: kind };
    if (kind !== "discount") body.days = promoNumber("promo-days");
    if (kind === "discount") {
      body.discountCode = $("promo-discount-code").value;
      body.percent = promoNumber("promo-percent");
    }
    if (kind === "trial") body.checkoutUrl = $("promo-checkout-url").value;
    if (kind !== "discount") body.maxRedemptions = promoNumber("promo-cap");
    var expires = $("promo-expires").value;
    if (expires) {
      var at = new Date(expires);
      if (!isNaN(at.getTime())) body.expiresAt = at.toISOString();
    }
    return body;
  }

  function clearPromoForm() {
    ["promo-code", "promo-days", "promo-discount-code", "promo-percent", "promo-checkout-url", "promo-expires", "promo-cap"].forEach(function (id) { $(id).value = ""; });
    $("promo-kind").value = "free";
    syncPromoKind();
  }

  $("promo-kind").addEventListener("change", syncPromoKind);
  $("promo-clear").addEventListener("click", function () { clearPromoForm(); promoErrors([]); $("promo-note").textContent = ""; });
  $("promo-create").addEventListener("click", function () {
    promoErrors([]);
    $("promo-note").textContent = "";
    api("POST", "/admin/api/promo-codes", promoPayload()).then(function (out) {
      $("promo-note").textContent = out.promo.code + " created.";
      clearPromoForm();
      return loadPromoCodes();
    }).catch(function (e) {
      promoErrors((e.body && e.body.errors) || [e.message]);
    });
  });
  syncPromoKind();

  var STEP_NAMES = {
    welcome: "Saw the welcome screen", goal: "Chose a goal", sex: "Said their sex", twice: "Confirmed their sex",
    age: "Gave their age", height: "Gave their height", weight: "Gave their weight", baseline: "Gave their usual weight",
    activity: "Described their activity", target: "Set a target weight", possible: "Read \u201cthis is possible\u201d",
    pace: "Picked a pace", struggles: "Named their struggles", streak: "Chose a streak", diet: "Gave their diet",
    medical: "Answered the medical question", ontrack: "Saw the on-track note", how: "Saw how it works",
    summary: "Saw their plan", signup: "Saw the sign-up screen", paywall: "Saw the plans sheet",
    paywall_try: "Saw the trial offer", paywall_offer: "Saw the exit offer", country: "Chose a country",
    health: "Saw the health connect screen"
  };

  // The journal names the screen, not what reaching it meant (#814): "Goal · viewed" — a
  // STEP_NAMES phrase beside "view" read as the answer ("Chose a goal · view"). A place the
  // map predates falls back to its id, capitalized for the line and raw underneath it.
  var PLACE_SHORT = {
    welcome: "Welcome", goal: "Goal", sex: "Sex", twice: "Sex check", age: "Age",
    height: "Height", weight: "Weight", baseline: "Usual weight", activity: "Activity",
    target: "Target weight", possible: "Possible", pace: "Pace", prelim: "Early plan",
    counted: "Counted before", barrier: "Barriers", situation: "Situations", struggles: "Struggles",
    diet: "Diet", medical: "Medical", ontrack: "On track", how: "How it works",
    summary: "Plan", signup: "Sign up", paywall: "Paywall", paywall_try: "Trial offer", paywall_offer: "Exit offer",
    country: "Country", health: "Health", streak: "Streak"
  };
  var ACTION_WORDS = { view: "viewed", answer: "answered", back: "went back", reject: "declined", complete: "answered the questions", leave: "left" };

  // TestFlight, dev and sandbox accounts are left out of the funnel unless this is ticked (ieat-app#2899).
  var FUNNEL_DIMS = [["surface", "surface"], ["app_version", "version"], ["lang", "language"],
    ["country", "country"], ["acq_source", "source"], ["arm", "arm"]];
  function funnelQuery(view, version) {
    var q = rangeQS();
    if ($(view + "-testers").checked) q += (q ? "&" : "") + "testers=1";
    FUNNEL_DIMS.forEach(function (d) {
      var sel = $(view + "-dim-" + d[0]);
      if (sel && sel.value) q += (q ? "&" : "") + (d[0] === "arm" ? sel.value : d[0] + "=" + sel.value);
    });
    if (version) q += (q ? "&" : "") + "app_version=" + encodeURIComponent(version);
    return q ? "?" + q : "";
  }
  function funnelDims(view, dims) {
    var host = $(view + "-dims");
    FUNNEL_DIMS.forEach(function (d) {
      // The Versions page picks its two versions itself.
      if (view === "versions" && d[0] === "app_version") return;
      var sel = $(view + "-dim-" + d[0]);
      if (!sel) {
        sel = document.createElement("select");
        sel.id = view + "-dim-" + d[0];
        sel.setAttribute("aria-label", "Filter by " + d[1]);
        sel.addEventListener("change", function () { run(view); });
        host.appendChild(sel);
        host.appendChild(document.createTextNode(" "));
      }
      var keep = sel.value;
      sel.textContent = "";
      sel.appendChild(new Option("every " + d[1], ""));
      ((dims && dims[d[0]]) || []).forEach(function (v) {
        var value = d[0] === "arm"
          ? "experiment=" + encodeURIComponent(v.experiment_id) + "&arm=" + encodeURIComponent(v.arm)
          : encodeURIComponent(v);
        sel.appendChild(new Option(d[0] === "arm" ? v.experiment_id.slice(0, 8) + " · arm " + v.arm : v, value));
      });
      if (keep && !Array.prototype.some.call(sel.options, function (o) { return o.value === keep; })) {
        sel.appendChild(new Option(decodeURIComponent(keep), keep));
      }
      sel.value = keep;
    });
  }
  $("funnel-testers").addEventListener("change", function () { run("funnel"); });

  /** One funnel answer as the path's steps: what the Funnel and the Versions pages draw. */
  function funnelSteps(f) {
    var atPaywall = 0;
    f.rows.forEach(function (r) { if (r.place === "paywall") atPaywall = r.people; });
    // Paid-after-plans is counted per run and viewers per session string, so a reused string could tip it over.
    var viaPlans = Math.min(f.paid.viaPaywall, atPaywall);
    // A step counts the people who got to it or past it (ieat-app#3339), so no row can hold more than the one before.
    // The paywall's two interstitials are optional branches: reached counts every run that
    // passed them to a later screen, which is exactly what "shown" must not mean. Their step
    // counts the people whose own view row exists; the ordinary steps keep the lost-outbox rule.
    var steps = f.rows.map(function (r) {
      var optional = r.place === "paywall_try" || r.place === "paywall_offer";
      return { name: STEP_NAMES[r.place] || r.place, id: r.place, n: optional ? r.people : (r.reached === undefined ? r.people : r.reached) };
    });
    // The questions are answered BEFORE the paywall, so the step sits there (ieat-app#3326).
    var atPay = steps.findIndex(function (s) { return s.id === "paywall"; });
    // A run whose complete event was lost is still past the questions, and one that never saw the summary is not
    // above it: the step sits between its neighbours so a lost event cannot make a join.
    var after = atPay < 0 ? 0 : steps[atPay].n;
    var before = atPay < 1 ? f.sessions : steps[atPay - 1].n;
    steps.splice(atPay < 0 ? steps.length : atPay, 0, { name: "Answered the questions", id: "complete", n: Math.min(before, Math.max(f.completed, after)), fin: true });
    // The funnel's last step (#812): of the starters, the runs whose account's own entitlement
    // record's earliest grant lands at or after the run's start — the server's record, never a
    // client event; a record older than that is a payment this run did not cause.
    // Right after the plans: only the people who SAW them count here, so the step can never exceed the one before.
    var atPlans = steps.findIndex(function (s) { return s.id === "paywall"; });
    // Every flow place stays (sign-up included: that is where people leave). The paid row is an outcome off the plans:
    // it is measured against the people who SAW them and draws no gap to the screens after it, which people who did not
    // pay reach too.
    steps.splice(atPlans < 0 ? steps.length : atPlans + 1, 0, { name: "Converted to paid", id: "paid", n: viaPlans, fin: true });
    // What a step is measured against and what leaves it: the paid row and the gap into it use the plan VIEWERS.
    var prevN = function (i) {
      if (!i) return null;
      var p = steps[i - 1];
      if (steps[i].id === "paid") return atPaywall;
      return p.id === "paid" ? steps[i - 2].n : p.n;
    };
return { steps: steps, prevN: prevN, atPaywall: atPaywall, viaPlans: viaPlans };
  }

  // ── Versions (ieat-app#4518) ───────────────────────────────────────────────────────────────
  // Two app versions, each the funnel endpoint asked with that app_version under the same filters.
  var versionsLoad = 0;
  ["version-a", "version-b", "versions-testers"].forEach(function (id) {
    $(id).addEventListener("change", function () { run("versions"); });
  });

  function loadVersions() {
    var mine = ++versionsLoad;
    // A superseded load never settles: neither its answer nor its failure touches the newer one.
    var stale = function () { return new Promise(function () {}); };
    var builds = {};
    return api("GET", "/admin/api/funnel" + funnelQuery("versions")).then(function (all) {
      if (mine !== versionsLoad) return stale();
      lastEcho = all.range;
      rangeNote();
      funnelDims("versions", all.dimensions);
      builds = all.builds || {};
      $("versions-scope").textContent = echoLabel(all.range) + " \u00b7 runs that started in the window \u00b7 staff" +
        ($("versions-testers").checked ? "" : " and known testers") + " excluded \u00b7 the range and filters apply to both versions";
      var list = ((all.dimensions && all.dimensions.app_version) || []).slice()
        .sort(function (a, b) { return a.localeCompare(b, undefined, { numeric: true }); });
      var picks = [["version-a", list[list.length - 2] || list[0]], ["version-b", list[list.length - 1]]].map(function (p) {
        var sel = $(p[0]), keep = sel.value;
        sel.textContent = "";
        list.forEach(function (v) {
          var b = builds[v] || [];
          sel.appendChild(new Option(b.length ? v + " (" + b.join(", ") + ")" : v, v));
        });
        sel.value = list.indexOf(keep) === -1 ? p[1] || "" : keep;
        return sel.value;
      });
      if (!list.length) return drawVersions([]);
      return Promise.all(picks.map(function (v) { return api("GET", "/admin/api/funnel" + funnelQuery("versions", v)); }))
        .then(function (two) { return mine === versionsLoad ? drawVersions(two) : stale(); });
    }).catch(function (e) {
      if (mine !== versionsLoad) return stale();
      throw e;
    });
  }

  function drawVersions(two) {
    var host = $("versions-steps");
    host.textContent = "";
    ["version-a-sum", "version-b-sum"].forEach(function (id, i) {
      var f = two[i];
      $(id).textContent = f ? f.sessions + " started \u00b7 " + pct1(f.paid.converted, f.sessions) + " paid" : "";
    });
    if (!two.length) {
      host.appendChild(el("p", "muted", "No app version has onboarding runs in this window."));
      return;
    }
    var cols = two.map(funnelSteps);
    cols[0].steps.forEach(function (s, i) {
      var step = el("div", "vs-step");
      step.appendChild(el("div", "vs-name", (i + 1) + ". " + s.name));
      var grid = el("div", "vs-grid");
      var shares = [];
      cols.forEach(function (c, k) {
        var n = c.steps[i].n, prev = c.prevN(i), first = c.steps[0].n;
        shares.push(prev ? (n / prev) * 100 : null);
        var side = el("div", "vs-side");
        var bar = el("div", "abar");
        var fill = document.createElement("i");
        fill.style.width = (first ? Math.min(100, (n / first) * 100) : 0).toFixed(1) + "%";
        bar.appendChild(fill);
        side.appendChild(bar);
        side.appendChild(el("b", "", String(n)));
        side.appendChild(el("span", "muted", prev ? Math.round(shares[k]) + "%" : "\u2014"));
        grid.appendChild(side);
      });
      var d = shares[0] === null || shares[1] === null ? null : Math.round(shares[1] - shares[0]);
      var mid = el("div", "vs-mid");
      if (d !== null) mid.appendChild(el("span", "chip " + (d > 0 ? "g" : d < 0 ? "b" : "n"), (d > 0 ? "+" : "") + d + " pp"));
      grid.insertBefore(mid, grid.lastChild);
      step.appendChild(grid);
      host.appendChild(step);
    });
  }

  function loadFunnel() {
    return api("GET", "/admin/api/funnel" + funnelQuery("funnel")).then(function (f) {
      lastEcho = f.range;
      rangeNote();
      funnelDims("funnel", f.dimensions);
      var kp = $("funnel-kpi");
      kp.textContent = "";
      // The target metric is payment (ieat-app#3326): paid / started leads, the funnel to it
      // follows, and answering the questions is a secondary tile.
      var path = funnelSteps(f);
      var atPaywall = path.atPaywall, viaPlans = path.viaPlans, steps = path.steps, prevN = path.prevN;
      kpi(kp, "Paid / started", pct1(f.paid.converted, f.sessions), "", f.paid.converted + " paid of " + f.sessions + " started");
      // Paywall views are only recorded since the date in paywallSince (ieat-app#3339): a window that opens before it
      // counts runs whose paywall was never logged, so the tile says so rather than read as a low rate.
      var since = f.paywallSince ? f.paywallSince.slice(0, 10) : null;
      var before = f.range.from === null || f.range.from < f.paywallSince;
      var seenNote = since ? (before ? "paywall views recorded since " + since : "") : "no paywall view recorded yet";
      kpi(kp, "Reached paywall", pct1(atPaywall, f.sessions), "", [atPaywall + " of " + f.sessions].concat(seenNote ? [seenNote] : []));
      // Of the people who saw the plans, how many paid (never above 100%): a purchase that never met the
      // paywall (web) is in "Paid / started" and named in the path's footnote, not in this ratio.
      kpi(kp, "Paywall \u2192 paid", pct1(viaPlans, atPaywall), "", viaPlans + " of " + atPaywall + " who saw the plans");
      kpi(kp, "Completion", pct1(f.completed, f.sessions), "", f.completed + " finished the questions");
      $("funnel-scope").textContent = echoLabel(f.range) + " \u00b7 every account that started onboarding, staff" +
        ($("funnel-testers").checked ? "" : " and known testers") + " excluded \u00b7 runs that started in the window \u00b7 app content v" +
        f.contentVersion + " \u00b7 ordinary steps count people who reached them \u00b7 trial/exit offers count people actually shown";
      var host = $("funnel-path");
      host.textContent = "";
      host.className = "card fp";
      if (!f.rows.length) {
        host.appendChild(el("p", "muted", "No onboarding runs in this window."));
        $("funnel-users").classList.add("hidden");
        $("funnel-users-cap").classList.add("hidden");
        return;
      }
      var leaving = function (i) {
        var s = steps[i], next = steps[i + 1];
        if (!next) return null;
        if (next.id === "paid") return { d: atPaywall - next.n, of: atPaywall, from: s.id };
        // Under the paid row the next gap is still the plan sheet: who saw it and went no further.
        if (s.id === "paid") return { d: steps[i - 1].n - next.n, of: steps[i - 1].n, from: steps[i - 1].id };
        return { d: s.n - next.n, of: s.n, from: s.id };
      };
      var first = steps[0].n;
      // The gap into "paid" ranks like any other (ieat-app#3326): payment is the target metric, so
      // the biggest loss on the page is red wherever it is. It only has no drill-down list below.
      var drops = [];
      steps.forEach(function (s, i) {
        var lv = leaving(i);
        if (lv && lv.d > 0) drops.push(lv.d);
      });
      var worst = drops.slice().sort(function (a, b) { return b - a; }).slice(0, 3);
      var hd = el("div", "fp-st fp-hd");
      ["", "Step", "", "People", "% of first", "% of prev"].forEach(function (t, i) { hd.appendChild(el("span", i > 2 ? "fp-r" : "", t)); });
      host.appendChild(hd);
      steps.forEach(function (s, i) {
        var prev = prevN(i);
        var pf = first ? Math.round((s.n / first) * 100) + "%" : "\u2014";
        var pp = prev ? Math.round((s.n / prev) * 100) + "%" : "\u2014";
        var row = el("div", "fp-st" + (s.fin ? " fp-fin" : ""));
        row.appendChild(el("span", "fp-n", String(i + 1)));
        var nm = el("span", "fp-nm", s.name);
        nm.appendChild(el("small", "", s.id));
        row.appendChild(nm);
        var bar = el("span", "fp-bar");
        var fill = document.createElement("i");
        fill.style.width = (first ? Math.min(100, (s.n / first) * 100) : 0).toFixed(1) + "%";
        bar.appendChild(fill);
        row.appendChild(bar);
        row.appendChild(el("span", "fp-cnt fp-r", String(s.n)));
        row.appendChild(el("span", "fp-c1 fp-r", pf));
        row.appendChild(el("span", "fp-c2 fp-r", pp));
        row.appendChild(el("span", "fp-pc", pf + " of first" + (prev ? " \u00b7 " + pp + " of previous" : "")));
        host.appendChild(row);
        var next = steps[i + 1];
        var lv2 = leaving(i);
        if (lv2) {
          var d = lv2.d;
          // The funnel is a cohort, so a later step can hold MORE people only when it is a step some
          // runs reach and others skip. That is not a drop, and "-5 left" reads as one.
          var g = el("div", "fp-gap" + (worst.indexOf(d) !== -1 && d > 0 ? " fp-big" : ""),
            d >= 0 ? "\u25bc " + d + " left" : "+" + (-d) + " joined here");
          if (d >= 0) g.appendChild(el("em", "", "(" + pct1(d, lv2.of) + " of " + lv2.of + ")"));
          else g.appendChild(el("em", "", "(a step only some runs reach)"));
          // A drop drills into the list below (#814): who has this screen as their last.
          // The "complete"/"paid" rows name outcomes, not screens — nothing to filter on.
          // The list below holds runs that never completed; from the plans on, nearly everyone has, so those gaps are not drill-downs.
          var pastPlans = ["paywall", "signup", "country", "health", "streak"].indexOf(lv2.from) !== -1;
          if ((!s.fin || s.id === "paid") && d >= 0 && next.id !== "paid" && !pastPlans) {
            g.classList.add("fp-jump");
            g.setAttribute("role", "button");
            g.setAttribute("tabindex", "0");
            var jump = function () {
              funnelPage.leftAt = lv2.from;
              loadFunnelUsers();
              $("funnel-users").scrollIntoView({ block: "start" });
            };
            g.addEventListener("click", jump);
            g.addEventListener("keydown", function (ev) {
              if (ev.target !== g) return;
              if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); jump(); }
            });
          }
          host.appendChild(g);
        }
      });
      // What the converted bought, and how long the payment took (#812): the record's own
      // split — a trial period is named one because the store keeps the flag.
      if (f.paid.converted > 0) {
        var bits = [];
        // "trial" is an overlay on the plan columns (a trialing monthly counts in both), so it
        // reads "of which" — the plan numbers alone sum to the converted count.
        if (f.paid.trial) bits.push("of which " + f.paid.trial + " on a trial");
        if (f.paid.monthly) bits.push(f.paid.monthly + " monthly");
        if (f.paid.yearly) bits.push(f.paid.yearly + " yearly");
        if (f.paid.lifetime) bits.push(f.paid.lifetime + " lifetime");
        if (f.paid.other) bits.push(f.paid.other + " other");
        var unseen = f.paid.converted - viaPlans;
        if (unseen > 0) bits.push(unseen + " paid without being shown the plans (web), not in the path above");
        host.appendChild(el("p", "muted fp-pay", "Paid: " + bits.join(" · ")
          + (f.paid.medianMs !== null ? " · median " + dur(f.paid.medianMs) + " from onboarding start to the first recorded grant" : "")));
      }
      loadFunnelUsers();
    });
  }

  /** A duration for the admin: 40m under an hour, 20h under two days, 9d past that. */
  function dur(ms) {
    var m = Math.round(ms / 60000);
    if (m < 60) return Math.max(1, m) + "m";
    var h = Math.round(m / 60);
    if (h < 48) return h + "h";
    return Math.round(h / 24) + "d";
  }

  // ── The funnel, by account (calodex#812) ───────────────────────────────────────────────────
  //
  // Same window, same staff-excluded population as the path above it. Each row is one account's
  // onboarding; a click opens the stored journal — every event, grouped by run — fetched through
  // the same endpoint the Accounts pane's Onboarding tab reads.

  var funnelPage = { cursor: null, list: null, foot: null, more: null, status: null, leftAt: null };

  // The paid column's label off the server's own record — "trial" when the current period is
  // one, and the lapsed record named rather than read as a live one: "trial ended",
  // "cancelled" (the record can't tell cancel from expiry — the plan chip alone would claim
  // somebody still paying). A lapsed record keeps its plan and time-to-grant beside the
  // state (#814): "cancelled · yearly · 2d" — the conversion happened, which is the
  // funnel's question; the bare state would read as if the payment never did.
  function paidLabel(p) {
    if (!p) return "";
    var plan = { trial: "trial", monthly: "monthly", yearly: "yearly", lifetime: "lifetime", other: "paid" }[p.kind] || p.kind;
    var text = p.live ? plan : (p.kind === "trial" ? "trial ended" : "cancelled · " + plan);
    return p.msFromStart != null ? text + " · " + dur(p.msFromStart) : text;
  }

  function loadFunnelUsers() {
    var host = $("funnel-users");
    host.classList.remove("hidden");
    $("funnel-users-cap").classList.remove("hidden");
    host.textContent = "";
    host.appendChild(el("div", "fa-h", "By account"));
    // The step table's drill-down (#814): a removable chip names the screen the list is
    // filtered to — the people whose run's last screen it is and who never finished.
    if (funnelPage.leftAt) {
      var chip = el("span", "chip n", "Left at: " + (STEP_NAMES[funnelPage.leftAt] || funnelPage.leftAt) + " ×");
      chip.setAttribute("role", "button");
      chip.setAttribute("tabindex", "0");
      var clear = function () { funnelPage.leftAt = null; loadFunnelUsers(); };
      chip.addEventListener("click", clear);
      chip.addEventListener("keydown", function (e) {
        if (e.target !== chip) return;
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); clear(); }
      });
      var frow = el("div", "fa-filter");
      frow.appendChild(chip);
      host.appendChild(frow);
    }
    var th = el("div", "fa-th");
    ["Account", "Lang", "Country", "Started", "Last screen", "Outcome", ""].forEach(function (t) {
      th.appendChild(el("span", "", t));
    });
    host.appendChild(th);
    funnelPage.cursor = null;
    funnelPage.state = el("div", "fa-box");
    funnelPage.body = el("div", "hidden");
    funnelPage.list = el("div", "fa-list");
    funnelPage.body.appendChild(funnelPage.list);
    funnelPage.foot = el("div", "fa-foot");
    funnelPage.more = el("button", "small", "Load more");
    funnelPage.more.addEventListener("click", fetchFunnelUsers);
    funnelPage.status = el("span", "muted", "");
    funnelPage.foot.appendChild(funnelPage.more);
    funnelPage.foot.appendChild(funnelPage.status);
    funnelPage.body.appendChild(funnelPage.foot);
    host.appendChild(funnelPage.state);
    host.appendChild(funnelPage.body);
    paintBox(funnelPage.state, funnelPage.body, "loading");
    fetchFunnelUsers();
  }

  function fetchFunnelUsers() {
    var q = funnelQuery("funnel");
    var path = "/admin/api/funnel/users" + (q ? q + "&" : "?") + "limit=50"
      + (funnelPage.cursor ? "&cursor=" + encodeURIComponent(funnelPage.cursor) : "")
      + (funnelPage.leftAt ? "&leftAt=" + encodeURIComponent(funnelPage.leftAt) : "");
    funnelPage.more.disabled = true;
    var failed = function (e) {
      funnelPage.more.disabled = false;
      // Rows already on screen stay; a first-page miss paints the card's own error state.
      if (!funnelPage.list.children.length) {
        paintBox(funnelPage.state, funnelPage.body, "error", e, "these accounts", loadFunnelUsers, "page");
        return;
      }
      funnelPage.status.textContent = "";
      funnelPage.status.appendChild(errBar(e, "the next page", fetchFunnelUsers));
    };
    api("GET", path).then(function (page) {
      if (!page || !Array.isArray(page.accounts)) throw new Error("bad funnel/users answer");
      funnelPage.more.disabled = false;
      funnelPage.cursor = page.nextCursor;
      funnelPage.more.classList.toggle("hidden", !page.nextCursor);
      funnelPage.status.textContent = "";
      var accounts = page.accounts;
      if (!accounts.length && !funnelPage.list.children.length) {
        funnelPage.status.textContent = "No onboarding runs in this window.";
      }
      accounts.forEach(function (a) { funnelPage.list.appendChild(funnelRow(a)); });
      paintBox(funnelPage.state, funnelPage.body, "ready");
    }).catch(failed);
  }

  // How the app was distributed and whether the grant was sandbox (ieat-app#2899): nothing when unknown.
  var CHANNEL_NAMES = { appstore: "App Store", testflight: "TestFlight", dev: "Dev" };
  function channelChips(into, channel, sandbox) {
    if (CHANNEL_NAMES[channel]) into.appendChild(el("span", "chip n", CHANNEL_NAMES[channel]));
    if (sandbox) into.appendChild(el("span", "chip w", "sandbox"));
  }

  /** What the run came to — one outcome word, red when the account simply stopped turning up. */
  function outcomeChip(a, flags) {
    if (a.completed) { flags.appendChild(el("span", "chip g", "answered the questions")); return; }
    flags.appendChild(el("span", "chip b",
      a.lastPlace ? "left at " + (STEP_NAMES[a.lastPlace] || a.lastPlace) : "left early"));
  }

  /** The LAST SCREEN cell (ieat-app#3136): the paywall's own answer rides beside its place, so a
   * decline reads "Paywall · declined" rather than "Saw the sign-up screen". */
  function lastPlaceLabel(a) {
    if (!a.lastPlace) return null;
    // The exit offer is the sharper paywall outcome (ieat-app#3832): a run that continued to the
    // country screen still reads as what the offer came to, rather than as a later incidental screen.
    if (a.exitOfferResult) return "Exit offer · " + a.exitOfferResult;
    // A decline followed by a purchase reads as paid (ieat-app#3326): the entitlement outranks the last answer.
    if (a.lastPlace === "paywall" && a.paywallResult) return "Paywall · " + (a.paid && a.paid.msFromStart != null ? "paid" : a.paywallResult);
    return STEP_NAMES[a.lastPlace] || a.lastPlace;
  }

  function funnelRow(a) {
    var wrap = el("div", "fa-i");
    var row = el("div", "fa-row");
    row.setAttribute("role", "button");
    row.setAttribute("tabindex", "0");
    row.setAttribute("aria-expanded", "false");
    var link = el("a", "id", a.userId.slice(0, 8));
    link.setAttribute("href", "#accounts");
    link.setAttribute("title", a.userId);
    link.addEventListener("click", function (e) { e.preventDefault(); e.stopPropagation(); openActor(a.userId); });
    row.appendChild(link);
    var meta = [langLabel[a.lang] || a.lang, a.country].filter(Boolean).join(" · ");
    row.appendChild(el("span", "muted meta", meta || "—"));
    row.appendChild(el("span", "cl", langLabel[a.lang] || a.lang || "—"));
    row.appendChild(el("span", "cc", a.country || "—"));
    var started = a.startedAt ? atLabel(a.startedAt) : "—";
    if (a.sessions > 1) started += " · " + a.sessions + " runs";
    row.appendChild(el("span", "muted s", started));
    row.appendChild(el("span", "s", lastPlaceLabel(a) || "—"));
    var flags = el("span", "fa-flags");
    outcomeChip(a, flags);
    if (a.exitOfferResult === "bought") flags.appendChild(el("span", "chip g", "bought exit offer"));
    else if (a.exitOfferSeen) flags.appendChild(el("span", "chip n", "saw exit offer"));
    if (a.paywall) flags.appendChild(el("span", "chip n", "reached the plan unpaid"));
    flags.appendChild(el("span", "chip " + (a.paid ? (a.paid.live ? (a.paid.kind === "trial" ? "w" : "g") : "n") : ""), paidLabel(a.paid)));
    channelChips(flags, a.channel, a.sandbox);
    row.appendChild(flags);
    row.appendChild(el("span", "fa-chev", "\u25be"));
    var toggle = function () { toggleFlow(wrap, a.userId); };
    row.addEventListener("click", toggle);
    row.addEventListener("keydown", function (e) {
      if (e.target !== row) return;
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); }
    });
    wrap.appendChild(row);
    return wrap;
  }

  function toggleFlow(wrap, userId) {
    var open = wrap.querySelector(".fa-open");
    var row = wrap.querySelector(".fa-row");
    if (open) { open.remove(); row.setAttribute("aria-expanded", "false"); return; }
    row.setAttribute("aria-expanded", "true");
    var box = el("div", "fa-open");
    wrap.appendChild(box);
    var load = function () {
      box.textContent = "";
      box.appendChild(skeleton());
      api("GET", "/admin/api/users/" + encodeURIComponent(userId) + "/onboarding").then(function (view) {
        if (!view || !Array.isArray(view.events)) throw new Error("bad onboarding answer");
        renderFlow(box, view);
      }).catch(function (e) {
        box.textContent = "";
        box.appendChild(errBar(e, "this journal", load));
      });
    };
    load();
  }

  /**
   * One account's stored journal (#812, words in #814): every event oldest first, grouped by
   * run (session_id). A line names the SCREEN and says the action as a word — "Goal · viewed",
   * "Goal · answered lose" — so a plain view never reads as the answer. A repeat view that
   * follows a "back" action is "↩ back"; any other repeat in the same run is "seen again" —
   * the run's own events, never the funnel's step order, so a reordered experiment arm does
   * not read as going back. Both marks in words, not colour alone, because the verbs are the
   * only record there is.
   */
  function renderFlow(host, view) {
    host.textContent = "";
    var sessions = [];
    var byId = {};
    var events = Array.isArray(view.events) ? view.events : [];
    events.forEach(function (e) {
      var s = byId[e.sessionId];
      if (!s) { s = { id: e.sessionId, events: [] }; byId[e.sessionId] = s; sessions.push(s); }
      s.events.push(e);
    });
    if (!sessions.length) { host.appendChild(el("p", "muted", "No onboarding events.")); return; }
    // ieat-app#3194: each run as it was served — arm, language, surface, templates, copy. A run the
    // server has no record of says "not recorded" rather than a guess.
    var runs = {};
    (Array.isArray(view.runs) ? view.runs : []).forEach(function (r) { runs[r.sessionId] = r; });
    sessions.forEach(function (s, i) {
      var box = el("div", "fl-s");
      var ver = s.events[0].contentVersion;
      var run = runs[s.id] || null;
      var head = ["Run " + (i + 1), atLabel(s.events[0].at)];
      if (Number.isInteger(ver)) head.push("content v" + ver);
      if (run) {
        head.push(run.experiment ? "exp " + String(run.experiment.id).slice(0, 8) + " · " + run.experiment.arm
          + (run.experiment.fellBack ? " · fell back (saw v" + ver + ")" : "") : "no experiment");
        head.push(run.lang || "language not recorded");
        head.push(run.served ? run.served.surface : "surface not recorded");
      }
      box.appendChild(el("div", "fl-h", head.join(" · ")));
      if (run && !run.copy) box.appendChild(el("div", "muted fl-note", run.served ? "copy for v" + ver + " not kept" : "copy not recorded"));
      var copied = {};
      var seen = {};
      var prevBack = false;
      var finished = s.events.some(function (e) { return e.action === "complete"; });
      s.events.forEach(function (e, j) {
        var line = el("div", "fl-ev");
        var nm = el("span", "fl-p", PLACE_SHORT[e.place]
          || e.place.charAt(0).toUpperCase() + e.place.slice(1));
        nm.appendChild(el("small", "", e.place + " · " + atLabel(e.at)));
        line.appendChild(nm);
        var acts = el("span", "fl-a");
        // One mark for a step back (#814): a recorded "back" action reads "went back", and
        // the repeat view right after it is the "↩ back" tag — the run's own events say it,
        // so a reordered experiment arm never reads as going back. A repeat view that did
        // not follow a back is "seen again". Never more than one mark on an event.
        var act = el("span", "", ACTION_WORDS[e.action] || e.action);
        if (e.action === "answer" && e.value) {
          act.appendChild(document.createTextNode(" "));
          act.appendChild(el("em", "", e.value));
        }
        acts.appendChild(act);
        if (e.action === "view" && seen[e.place]) {
          acts.appendChild(prevBack
            ? el("span", "chip w", "↩ back")
            : el("span", "chip n", "seen again"));
        }
        prevBack = e.action === "back";
        if (e.action === "view") seen[e.place] = true;
        if (!finished && j === s.events.length - 1) acts.appendChild(el("span", "chip b", "left here"));
        var tpl = run && run.served && run.served.screens ? run.served.screens[e.place] : null;
        if (tpl) acts.appendChild(el("span", "chip n", "template " + tpl.template + "@v" + tpl.version));
        line.appendChild(acts);
        line.appendChild(el("span", "fl-t", e.ms !== null ? Math.round(e.ms / 1000) + "s" : ""));
        // The words as served, once per place, as TEXT: the strings are stored, never markup.
        var words = run && run.copy ? run.copy[e.place] : null;
        if (typeof words === "string" && !copied[e.place]) {
          copied[e.place] = true;
          var card = el("details", "fl-copy");
          card.appendChild(el("summary", "", "copy as served"));
          card.appendChild(el("pre", "", words));
          line.appendChild(card);
        }
        box.appendChild(line);
      });
      host.appendChild(box);
    });
  }

  // ── Referrals (#899) ───────────────────────────────────────────────────────────────────────
  //
  // Every number is the server's count over the window; nothing here names an account.
  var refData = null;
  var refAll = false;
  // The labels the clients send as via, as the board names them; anything else shows as sent.
  var VIA_LABEL = { messages: "Messages", whatsapp: "WhatsApp", telegram: "Telegram", copy: "Copy link", "web-share": "Browser share sheet" };
  var REFUSAL_LABEL = { unknown: "No such link", own: "Their own link", already: "Already joined with one", paid: "Had already paid" };

  function renderReferrals() {
    var v = refData;
    var shared = sum(v.days, function (d) { return d.shared; });
    var opened = sum(v.days, function (d) { return d.opened; });
    var joined = sum(v.days, function (d) { return d.joined; });
    var paid = sum(v.days, function (d) { return d.paid; });
    var kp = $("referrals-kpi");
    kp.textContent = "";
    kpi(kp, "Shared · " + echoLabel(v.range), String(shared), "", "share sheet finished");
    kpi(kp, "Link opened", String(opened), "", shared ? (Math.round((opened / shared) * 10) / 10) + " per share" : "");
    kpi(kp, "Joined", String(joined), "", (opened ? pct(joined, opened) + " of opens · " : "") + "a week each");
    var weeks = Math.floor(v.daysGranted / 7);
    kpi(kp, "Paid", String(paid), "", v.paidMonthly + " monthly · " + v.paidYearly + " yearly · " + weeks + (weeks === 1 ? " week" : " weeks") + " to referrers");
    $("referrals-zone").textContent = v.timezone;

    // Every day of the window, the empty ones too — newest first, the last seven unless asked.
    // An open start has no first day to count back to, so it lists only the days with something.
    var byDay = {};
    v.days.forEach(function (d) { byDay[d.day] = d; });
    var rows = [];
    var e = v.range || {};
    var endDay = dayInZone(v.timezone, e.to ? new Date(e.to) : null);
    var dayAt = function (i) { return new Date(Date.parse(endDay + "T00:00:00Z") - i * 86400000).toISOString().slice(0, 10); };
    if (e.days) {
      // A days answer is that many zone-calendar rows ending at the window's end day.
      for (var i = 0; i < e.days; i++) {
        var d = dayAt(i);
        rows.push(byDay[d] || { day: d, shared: 0, opened: 0, joined: 0, paid: 0 });
      }
    } else if (e.from) {
      var d0 = dayInZone(v.timezone, new Date(e.from));
      for (var i = 0; i < 400; i++) {
        var day = dayAt(i);
        if (day < d0) break;
        rows.push(byDay[day] || { day: day, shared: 0, opened: 0, joined: 0, paid: 0 });
      }
    } else {
      rows = v.days.slice().sort(function (a, b) { return a.day < b.day ? 1 : a.day > b.day ? -1 : 0; });
    }
    moreButton($("referrals-more"), rows.length, 7, refAll, "days");
    var body = $("referrals-days").querySelector("tbody");
    body.textContent = "";
    (refAll ? rows : rows.slice(0, 7)).forEach(function (r) {
      var tr = document.createElement("tr");
      [dayLabel(r.day), r.shared, r.opened, r.joined, r.paid].forEach(function (t, i) { td(tr, t, i, 1); });
      body.appendChild(tr);
    });
    var foot = $("referrals-days").querySelector("tfoot");
    foot.textContent = "";
    var tot = document.createElement("tr");
    [rows.length + " days", shared, opened, joined, paid].forEach(function (t, i) { td(tot, t, i, 1); });
    foot.appendChild(tot);

    var via = $("referrals-via").querySelector("tbody");
    via.textContent = "";
    v.via.forEach(function (r) {
      var tr = document.createElement("tr");
      [VIA_LABEL[r.via] || r.via, r.shares, pct(r.shares, shared)].forEach(function (t, i) { td(tr, t, i, 1); });
      via.appendChild(tr);
    });
    emptyRow(via, 3, "Nothing was shared in this window.");

    var refused = $("referrals-refused").querySelector("tbody");
    refused.textContent = "";
    ["unknown", "own", "already", "paid"].forEach(function (k) {
      var tr = document.createElement("tr");
      [REFUSAL_LABEL[k], v.refusals[k]].forEach(function (t, i) { td(tr, t, i, 1); });
      refused.appendChild(tr);
    });

    var sharers = $("referrals-sharers").querySelector("tbody");
    sharers.textContent = "";
    [["Accounts that shared", v.sharers], ["… with a friend who joined", v.sharersJoined]].forEach(function (p) {
      var tr = document.createElement("tr");
      p.forEach(function (t, i) { td(tr, t, i, 1); });
      sharers.appendChild(tr);
    });
  }

  function loadReferrals() {
    return api("GET", "/admin/api/referrals" + rangeQuery()).then(function (v) {
      refData = v;
      lastEcho = v.range;
      rangeNote();
      renderReferrals();
    });
  }

  $("referrals-more").addEventListener("click", function () { refAll = !refAll; renderReferrals(); });

  // ── Push templates ─────────────────────────────────────────────────────────────────────────
  //
  // A key x language x variant grid, one editor under it. Everything is the server's: it lists the
  // rows, says which keys are sendable, and the gate refuses on save, so this only draws.

  var push = null;
  var pushSel = null;

  function pushRow(key, lang, variant) {
    return push.rows.filter(function (r) {
      return r.key === key && r.lang === lang && r.variant === variant;
    })[0];
  }

  function pushErrors(list) {
    var box = $("push-errors");
    var ul = box.querySelector("ul");
    ul.textContent = "";
    if (!list || !list.length) { box.classList.add("hidden"); return; }
    list.forEach(function (e) {
      var li = document.createElement("li");
      li.textContent = e;
      ul.appendChild(li);
    });
    box.classList.remove("hidden");
  }

  // The grid shows what needs a look. A row (key x variant) needs one when the server lists a gap
  // for that variant: a language still a draft or not written at all. "All" is one press away.
  var pushAll = false;
  var pushMsg = "";
  var pushNote = null;

  function gapVariant(g) { return g.slice(g.indexOf("/") + 1); }
  function needsReview(k, variant) {
    return k.gaps.some(function (g) { return gapVariant(g) === variant; });
  }
  function pushCounts() {
    var need = 0, all = 0;
    push.keys.forEach(function (k) {
      k.variants.forEach(function (variant) { all++; if (needsReview(k, variant)) need++; });
    });
    return { need: need, all: all };
  }

  function pushCell(k, l, variant) {
    var td = document.createElement("td");
    var row = pushRow(k.key, l, variant);
    var status = row ? row.status : "missing";
    var b = document.createElement("button");
    b.className = "cell " + status;
    if (pushSel && pushSel.key === k.key && pushSel.lang === l && pushSel.variant === variant) b.className += " sel";
    b.textContent = status === "reviewed" ? "✓" : status;
    b.setAttribute("aria-label", k.key + " / " + variant + " / " + l + ": " + status);
    b.addEventListener("click", function () {
      pushSel = { key: k.key, lang: l, variant: variant };
      copyOpen = false;
      pushMsg = "";
      pushErrors(null);
      renderPush();
    });
    td.appendChild(b);
    return td;
  }

  function renderPush() {
    var counts = pushCounts();
    $("push-f-need").textContent = "Needs review · " + counts.need;
    $("push-f-all").textContent = "All · " + counts.all;
    $("push-f-need").classList.toggle("on", !pushAll);
    $("push-f-all").classList.toggle("on", pushAll);
    var grid = $("push-grid");
    grid.textContent = "";
    var table = document.createElement("table");
    var thead = document.createElement("thead");
    var head = document.createElement("tr");
    var corner = document.createElement("th");
    corner.textContent = "message";
    head.appendChild(corner);
    push.langs.forEach(function (l) {
      var th = document.createElement("th");
      th.textContent = l;
      head.appendChild(th);
    });
    thead.appendChild(head);
    table.appendChild(thead);
    var tbody = document.createElement("tbody");
    push.keys.forEach(function (k) {
      var first = true;
      k.variants.forEach(function (variant) {
        if (!pushAll && !needsReview(k, variant)) return;
        var tr = document.createElement("tr");
        var name = document.createElement("td");
        var label = document.createElement("b");
        label.textContent = k.key + " / " + variant;
        name.appendChild(label);
        if (first) {
          first = false;
          name.appendChild(document.createElement("br"));
          if (k.key === "trial-end") {
            var loc = document.createElement("span");
            loc.className = "chip n";
            loc.textContent = "local";
            name.appendChild(loc);
          }
          var pill = document.createElement("span");
          pill.className = k.gaps.length ? "chip w" : "chip g";
          pill.textContent = k.gaps.length ? "blocked: " + k.gaps.length + " missing" : "sendable";
          name.appendChild(pill);
        }
        tr.appendChild(name);
        push.langs.forEach(function (l) { tr.appendChild(pushCell(k, l, variant)); });
        tbody.appendChild(tr);
      });
    });
    emptyRow(tbody, push.langs.length + 1, "Nothing needs review. Every message is reviewed in every language.");
    table.appendChild(tbody);
    grid.appendChild(table);
    renderPushEdit();
  }

  $("push-f-need").addEventListener("click", function () { pushAll = false; if (push) renderPush(); });
  $("push-f-all").addEventListener("click", function () { pushAll = true; if (push) renderPush(); });

  // The campaign copy: one title and one body per language, for the keys campaigns name. Read from
  // the campaigns endpoint, which is where the server says which keys are in use and how complete.
  var copyData = null;
  var copyOpen = false;

  function copyKeys(list) {
    var keys = $("campaign-keys");
    keys.textContent = "";
    list.forEach(function (c) {
      var opt = document.createElement("option");
      opt.value = c.key;
      keys.appendChild(opt);
    });
  }

  function loadCopy() {
    var body = $("campaign-copy").querySelector("tbody");
    return api("GET", "/admin/api/campaigns").then(function (v) {
      copyData = v;
      copyKeys(v.copy);
      body.textContent = "";
      v.copy.forEach(function (c) {
        var tr = document.createElement("tr");
        [c.key, c.gaps.length ? c.gaps.join(", ") : "complete"].forEach(function (t, i) { td(tr, t, i, 99); });
        body.appendChild(tr);
      });
      emptyRow(body, 2, "No campaign has written any copy yet.");
      if (copyOpen) renderPushEdit();
    }, function () {
      copyData = null;
      body.textContent = "";
      emptyRow(body, 2, "Couldn't load the campaign copy.");
    });
  }

  function renderCopyForm(pane) {
    var head = document.createElement("div");
    head.className = "ph";
    var name = document.createElement("b");
    name.textContent = "New campaign copy";
    head.appendChild(name);
    pane.appendChild(head);
    var host = document.createElement("div");
    host.className = "pb";
    host.id = "campaign-copy-form";
    pane.appendChild(host);
    var rows = [];
    ((copyData && copyData.copy) || []).forEach(function (c) { rows = rows.concat(c.rows); });
    var variants = (copyData && copyData.options && copyData.options.variants) || ["default"];
    var key = document.createElement("input"); key.placeholder = "campaign:spring-win-back"; key.setAttribute("list", "campaign-keys");
    var lang = document.createElement("select");
    push.langs.forEach(function (l) { var opt = document.createElement("option"); opt.value = l; opt.textContent = l; lang.appendChild(opt); });
    var variant = document.createElement("select");
    variants.forEach(function (v) { var opt = document.createElement("option"); opt.value = v; opt.textContent = v; variant.appendChild(opt); });
    var title = document.createElement("input"); title.placeholder = "Title";
    var body = document.createElement("textarea"); body.placeholder = "Body";
    var row = document.createElement("div"); row.className = "row flexwrap";
    [campaignField("Key", key), campaignField("Language", lang), campaignField("Variant", variant), campaignField("Title", title)].forEach(function (f) { row.appendChild(f); });
    host.appendChild(row);
    host.appendChild(campaignField("Body", body));
    // Picking a key and language shows what is saved there.
    var fill = function () {
      var hit = rows.filter(function (r) { return r.key === key.value.trim() && r.lang === lang.value && r.variant === variant.value; })[0];
      title.value = hit ? hit.title : "";
      body.value = hit ? hit.body : "";
    };
    key.addEventListener("change", fill);
    lang.addEventListener("change", fill);
    variant.addEventListener("change", fill);
    var save = function (status) {
      return function () {
        pushErrors(null);
        pushSay("saving…");
        api("PUT", "/admin/api/push-templates", {
          template: { key: key.value.trim(), lang: lang.value, variant: variant.value, title: title.value, body: body.value },
          status: status
        }).then(function () {
          pushSay(status === "reviewed" ? "saved and reviewed" : "saved as draft");
          return loadPush().then(loadCopy);
        }).catch(function (e) {
          pushErrors((e.body && e.body.errors) || [e.message]);
          pushSay("not saved");
        });
      };
    };
    var btns = document.createElement("div");
    btns.className = "btns";
    var draft = document.createElement("button"); draft.textContent = "Save as draft"; draft.addEventListener("click", save("draft"));
    var rev = document.createElement("button"); rev.className = "primary"; rev.textContent = "Save as reviewed"; rev.addEventListener("click", save("reviewed"));
    btns.appendChild(draft);
    btns.appendChild(rev);
    host.appendChild(btns);
    var msg = document.createElement("span");
    msg.className = "pane-note";
    msg.textContent = pushMsg;
    pushNote = msg;
    host.appendChild(msg);
  }

  $("copy-new").addEventListener("click", function () {
    copyOpen = true;
    pushSel = null;
    pushMsg = "";
    pushErrors(null);
    if (push) renderPush();
    $("push-edit").scrollIntoView({ block: "nearest" });
  });

  function pushSave(draft, status) {
    pushSay("saving…");
    api("PUT", "/admin/api/push-templates", { template: draft, status: status }).then(function () {
      pushErrors(null);
      pushSay(status === "reviewed" ? "saved and reviewed" : "saved as draft");
      return loadPush();
    }).catch(function (e) {
      pushErrors((e.body && e.body.errors) || [e.message]);
      pushSay("not saved");
    });
  }

  function pushSay(text) {
    pushMsg = text;
    if (pushNote) pushNote.textContent = text;
  }

  function renderPushEdit() {
    var pane = $("push-edit");
    pane.textContent = "";
    pane.classList.toggle("hidden", !pushSel && !copyOpen);
    if (!pushSel) { if (copyOpen) renderCopyForm(pane); return; }
    var row = pushRow(pushSel.key, pushSel.lang, pushSel.variant);
    var draft = {
      key: pushSel.key, lang: pushSel.lang, variant: pushSel.variant,
      title: row ? row.title : "", body: row ? row.body : ""
    };
    var head = document.createElement("div");
    head.className = "ph";
    var name = document.createElement("b");
    name.textContent = draft.key + " / " + draft.variant + " / " + draft.lang;
    var who = document.createElement("span");
    who.className = "muted";
    who.textContent = row && row.reviewed_at ? "reviewed " + row.reviewed_at.slice(0, 10) : "not reviewed";
    head.appendChild(name);
    head.appendChild(who);
    pane.appendChild(head);
    var card = document.createElement("div");
    card.className = "pb";
    var at = draft.key + "." + (draft.variant === "empty" ? "emptyBody" : "body");
    // Only a system key's default variant has a title: the others are sent under it. Campaign
    // arms never reach this pane — their copy is the campaign form's, which always shows one.
    if (draft.variant === "default") {
      field(card, "Title" + holes2(draft.key + ".title"), draft.title, function (v) { draft.title = v; });
    }
    field(card, "Body" + holes2(at), draft.body, function (v) { draft.body = v; }, true);
    var p = document.createElement("div");
    p.className = "btns";
    var d = document.createElement("button");
    d.textContent = "Save as draft";
    d.addEventListener("click", function () { pushSave(draft, "draft"); });
    var r = document.createElement("button");
    r.className = "primary";
    r.textContent = "Save as reviewed";
    r.addEventListener("click", function () { pushSave(draft, "reviewed"); });
    p.appendChild(d);
    p.appendChild(r);
    card.appendChild(p);
    var msg = document.createElement("span");
    msg.className = "pane-note";
    msg.textContent = pushMsg;
    pushNote = msg;
    card.appendChild(msg);
    // What the reviewer is translating from, for every language but English itself.
    var en = draft.lang === "en" ? null : pushRow(draft.key, "en", draft.variant);
    if (en && en.body) {
      var ref = document.createElement("span");
      ref.className = "pane-note";
      ref.textContent = "English: \u201c" + en.body + "\u201d";
      card.appendChild(ref);
    }
    pane.appendChild(card);
  }

  function holes2(at) {
    var declared = (push.meta.placeholders || {})[at] || [];
    return declared.length ? "  ·  fills in: {" + declared.join("}  {") + "}" : "  ·  no braces here";
  }

  function loadPush() {
    return api("GET", "/admin/api/push-templates").then(function (res) {
      push = res;
      badge();
      renderPush();
    });
  }

  // ── System prompts ─────────────────────────────────────────────────────────────────────────
  //
  // The one editable surface here whose audience is a MODEL. Every other panel on this page is
  // read by a person, who notices a broken sentence; a broken prompt is every analysis after it,
  // and the only thing that shows is worse answers. So this one states provenance on every card,
  // never hides that a save outranks the deploy, and keeps History one click away.

  var prompts = [];

  function promptErrors(list) {
    var box = $("prompt-errors");
    var ul = box.querySelector("ul");
    ul.textContent = "";
    if (!list || !list.length) { box.classList.add("hidden"); return; }
    list.forEach(function (e) {
      var li = document.createElement("li");
      li.textContent = e;
      ul.appendChild(li);
    });
    box.classList.remove("hidden");
    box.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function promptStamp(p) {
    if (p.source === "admin") {
      return "yours — version " + p.version
        + (p.updated_at ? ", saved " + new Date(p.updated_at).toLocaleString() : "")
        + ". A deploy will not change it."
        // The one thing an owner of a prompt cannot otherwise see: the build moved on without them.
        + (p.text !== p.shipped && p.shipped !== undefined
            ? " The build has since shipped different text — Restore shipped takes it."
            : "");
    }
    if (p.version === 0) return "the build's text — the store could not be read, so this is what is being sent.";
    return "shipped — version " + p.version + ". A deploy keeps this current.";
  }

  function promptCard(p) {
    var card = document.createElement("div");
    card.className = "card pcard";

    var head = document.createElement("header");
    var name = document.createElement("span");
    name.className = "id";
    name.textContent = p.key;
    var stamp = document.createElement("span");
    stamp.className = "muted";
    stamp.textContent = promptStamp(p);
    var history = document.createElement("button");
    history.className = "small quiet";
    history.textContent = "History";
    head.appendChild(name);
    head.appendChild(stamp);
    head.appendChild(history);
    card.appendChild(head);

    var box = document.createElement("textarea");
    box.rows = 10;
    box.spellcheck = false;
    box.value = p.text;
    card.appendChild(box);

    var actions = document.createElement("div");
    actions.className = "pact";
    var status = document.createElement("span");
    status.className = "status";
    var restore = document.createElement("button");
    restore.textContent = "Restore shipped";
    var save = document.createElement("button");
    save.className = "primary";
    save.textContent = "Save " + p.key;
    actions.appendChild(status);
    actions.appendChild(restore);
    actions.appendChild(save);
    card.appendChild(actions);

    function say(text, bad) {
      status.textContent = text;
      status.classList.toggle("bad", !!bad);
    }

    function put(text, verb) {
      say("saving…");
      api("PUT", "/admin/api/prompts", { key: p.key, text: text }).then(function () {
        promptErrors(null);
        closeHistory();
        return loadPrompts();
      }).then(function () {
        say(verb);
      }).catch(function (e) {
        // A 409 is not a rejected prompt — the words were fine and somebody else simply got there
        // first. It belongs beside the button that has to be pressed again, not in the error box
        // at the top of a page the person has scrolled away from.
        var msgs = (e.body && e.body.errors) || [e.message];
        if (e.status === 409) { say(msgs[0], true); return; }
        promptErrors(msgs);
        say("not saved", true);
      });
    }

    save.addEventListener("click", function () {
      if (box.value === p.text) { say("no change"); return; }
      if (!confirm("Save " + p.key + "? Every analysis after this is asked the new text, and no later deploy will change it back.")) return;
      put(box.value, "saved");
    });

    restore.addEventListener("click", function () {
      if (!confirm("Put the build's own " + p.key + " prompt back? It is saved as a new version; nothing is lost.")) return;
      put(p.shipped, "restored");
    });

    history.addEventListener("click", function () {
      var pane = $("prompt-history");
      if (historyOf === p.key && !pane.classList.contains("hidden")) { closeHistory(); return; }
      say("loading…");
      api("GET", "/admin/api/prompts/" + encodeURIComponent(p.key) + "/revisions").then(function (res) {
        historyOf = p.key;
        pane.textContent = "";
        var ph = document.createElement("div");
        ph.className = "ph";
        var title = document.createElement("b");
        title.textContent = p.key + " · history";
        var sp = document.createElement("span");
        sp.className = "muted";
        sp.textContent = res.revisions.length + " version(s)";
        ph.appendChild(title);
        ph.appendChild(sp);
        pane.appendChild(ph);
        res.revisions.forEach(function (r) {
          var item = document.createElement("details");
          var sum = document.createElement("summary");
          var v = document.createElement("b");
          v.textContent = "version " + r.version;
          var sub = document.createElement("small");
          sub.textContent = (r.source === "admin" ? "yours" : r.source) + " · " + new Date(r.updated_at).toLocaleString();
          sum.appendChild(v);
          sum.appendChild(sub);
          var pre = document.createElement("pre");
          pre.textContent = r.text;
          item.appendChild(sum);
          item.appendChild(pre);
          pane.appendChild(item);
        });
        pane.classList.remove("hidden");
        pane.scrollIntoView({ block: "nearest" });
        say("");
      }).catch(function (e) { say("failed: " + e.message, true); });
    });

    return card;
  }

  // One history pane for the view, whichever prompt opened it.
  var historyOf = null;
  function closeHistory() {
    historyOf = null;
    var pane = $("prompt-history");
    pane.classList.add("hidden");
    pane.textContent = "";
  }

  function renderPrompts() {
    var host = $("prompts");
    host.textContent = "";
    prompts.forEach(function (p) { host.appendChild(promptCard(p)); });
  }

  function loadPrompts() {
    return api("GET", "/admin/api/prompts").then(function (res) {
      prompts = res.prompts;
      renderPrompts();
    });
  }

  // ── Food database switches (#563) ──────────────────────────────────────────────────────────

  var SWITCH_LABELS = { "grounding.photo": "Photo", "grounding.text": "Text", "prompt.photo-lean": "Lean photo prompt",
    "paywall.exit-offer.ios": "Exit offer (iOS)", "paywall.exit-offer.web": "Exit offer (web)", "voice.input": "Voice input",
    "paywall.promo.newyear": "New Year promotion", "mcp.server": "MCP server" };
  var SWITCH_WHAT = { "grounding.photo": "ground photo analyses in the food catalog", "grounding.text": "ground typed meals in the food catalog", "prompt.photo-lean": "answer photos with the lean prompt and schema (default off)",
    "paywall.exit-offer.ios": "show the cheaper yearly after a paywall decline on the phone (default off)",
    "paywall.exit-offer.web": "show the cheaper yearly after a paywall decline in the browser (default off)",
    "voice.input": "show the microphone in the chat composer (default off)",
    "paywall.promo.newyear": "kill switch: the promotion shows only while this is on AND now is inside the configured dates (default off)",
    "mcp.server": "let people connect their account to an AI assistant (default off)" };

  // The actor behind a flip: the address when the account holds one, the id when it does not —
  // and a link either way, opened the way an Accounts row click opens the account.
  function openActor(id) {
    location.hash = "accounts";
    api("GET", "/admin/api/users?limit=1&q=" + encodeURIComponent(id)).then(function (page) {
      var u = page.users && page.users[0];
      if (u) selectUser(u);
      else { $("users-status").textContent = "That account is gone."; }
    }, function (e) { $("users-status").textContent = "failed: " + e.message; });
  }

  function actorEl(by, email) {
    var a = el("a", null, email || by);
    a.setAttribute("href", "#accounts");
    if (email) a.setAttribute("title", by);
    a.addEventListener("click", function (e) { e.preventDefault(); openActor(by); });
    return a;
  }

  function switchWhen(by, email, at) {
    if (!at) return el("span", null, "default");
    var s = el("span", null, "changed by ");
    s.appendChild(actorEl(by, email));
    s.appendChild(document.createTextNode(" at " + atLabel(at)));
    return s;
  }

  function renderSwitches(res) {
    var host = $("switches");
    host.textContent = "";
    res.switches.forEach(function (sw) {
      var row = el("div", "srow");
      row.setAttribute("data-switch", sw.key);
      var t = el("span", "t");
      t.appendChild(el("b", null, SWITCH_LABELS[sw.key] || sw.key));
      var tail = el("span", null, (SWITCH_WHAT[sw.key] || sw.key) + " · ");
      tail.appendChild(switchWhen(sw.setBy, sw.setByEmail, sw.setAt));
      t.appendChild(tail);
      var toggle = el("button", sw.enabled ? "asw on" : "asw");
      toggle.setAttribute("role", "switch");
      toggle.setAttribute("aria-checked", sw.enabled ? "true" : "false");
      toggle.setAttribute("aria-label", SWITCH_LABELS[sw.key] || sw.key);
      toggle.addEventListener("click", function () {
        toggle.disabled = true;
        $("switch-status").textContent = "saving…";
        api("PUT", "/admin/api/switches/" + encodeURIComponent(sw.key), { enabled: !sw.enabled }).then(loadSwitches, function (e) {
          toggle.disabled = false;
          $("switch-status").textContent = "failed: " + e.message;
        });
      });
      row.appendChild(t);
      row.appendChild(el("span", sw.enabled ? "chip g" : "chip n", sw.enabled ? "on" : "off"));
      row.appendChild(toggle);
      host.appendChild(row);
    });
    var recent = $("switch-recent");
    recent.textContent = "";
    res.recent.forEach(function (f) {
      var line = el("span", null, (SWITCH_LABELS[f.key] || f.key) + " " + (f.enabled ? "on" : "off") + " — ");
      line.appendChild(actorEl(f.setBy, f.setByEmail));
      line.appendChild(document.createTextNode(" at " + atLabel(f.setAt)));
      recent.appendChild(line);
    });
    if (!res.recent.length) recent.appendChild(el("span", "muted", "No flips yet."));
    $("switch-status").textContent = "";
  }

  function loadSwitches() {
    return api("GET", "/admin/api/switches").then(renderSwitches);
  }

  // ── The admin values (ieat-app#3421) ───────────────────────────────────────────────────────
  //
  // Numeric knobs beside the switches — photo.compression is the JPEG quality every client
  // encodes a sent photo at, read off the profile on the next fetch. One input per key; the
  // server enforces the range, so a refused save is worded, never clamped silently.

  var VALUE_LABELS = { "photo.compression": "Photo compression", "photo.max_edge_px": "Photo max edge (px)" };
  var VALUE_WHAT = { "photo.compression": "JPEG quality of the copy the model reads (0.1–1, default 0.8)", "photo.max_edge_px": "Longest edge of the copy the model reads (512–2048 px, default 768)" };

  function renderValues(res) {
    var host = $("values");
    host.textContent = "";
    res.values.forEach(function (v) {
      var row = el("div", "srow");
      row.setAttribute("data-value", v.key);
      var t = el("span", "t");
      t.appendChild(el("b", null, VALUE_LABELS[v.key] || v.key));
      var tail = el("span", null, (VALUE_WHAT[v.key] || v.key) + " · ");
      tail.appendChild(switchWhen(v.setBy, v.setByEmail, v.setAt));
      t.appendChild(tail);
      var input = el("input", null);
      input.setAttribute("type", "number");
      var edge = v.key === "photo.max_edge_px";
      input.setAttribute("step", edge ? "1" : "0.05");
      input.setAttribute("min", edge ? "512" : "0.1");
      input.setAttribute("max", edge ? "2048" : "1");
      input.value = String(v.value);
      var save = el("button", "primary small", "Save");
      save.addEventListener("click", function () {
        save.disabled = true;
        $("value-status").textContent = "saving…";
        api("PUT", "/admin/api/values/" + encodeURIComponent(v.key), { value: Number(input.value) }).then(loadValues, function (e) {
          save.disabled = false;
          $("value-status").textContent = "failed: " + e.message;
        });
      });
      row.appendChild(t);
      row.appendChild(input);
      row.appendChild(save);
      host.appendChild(row);
    });
    var recent = $("value-recent");
    if (recent) {
      recent.textContent = "";
      res.recent.forEach(function (f) {
        var line = el("span", null, (VALUE_LABELS[f.key] || f.key) + " = " + f.value + " — ");
        line.appendChild(actorEl(f.setBy, f.setByEmail));
        line.appendChild(document.createTextNode(" at " + atLabel(f.setAt)));
        recent.appendChild(line);
      });
      if (!res.recent.length) recent.appendChild(el("span", "muted", "No sets yet."));
    }
    $("value-status").textContent = "";
  }

  function loadValues() {
    return api("GET", "/admin/api/values").then(renderValues);
  }

  // ── Accounts (#374, #571) ──────────────────────────────────────────────────────────────────
  //
  // A READ, and the widest one in the product: every account, with the address on it. The server
  // checks the role on every request under /admin, so nothing here is a permission — it is a table.
  // A row opens the detail pane: profile (with the staff switch and the per-account sample),
  // thread, diary, onboarding, and the push composer. Every value reaches the DOM through textContent: an
  // address somebody typed at a provider is still somebody's text.

  var usersCursor = null;
  var sel = null;            // the account whose pane is open
  var loadedTab = {};        // tab -> user id it was last loaded for
  var tab = "profile";
  var picked = new Map();    // ticked rows: user id -> pushOffers
  var langLabel = ${JSON.stringify(LANG_LABEL)};
  var months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var provNames = { apple: "Apple", google: "Google" };

  function shortId(id) { return id.slice(0, 8); }
  function dmon(iso) { var d = iso.slice(0, 10).split("-"); return Number(d[2]) + " " + months[Number(d[1]) - 1]; }
  function via(u) { return (u.providers || []).map(function (p) { return provNames[p] || p; }).join(", ") || "—"; }

  function ago(iso) {
    if (!iso) return "never";
    var days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
    if (days <= 0) return "today";
    if (days === 1) return "yesterday";
    return days + "d ago";
  }

  // The Paid chip and the Subscription line say the same thing, so one function says it.
  function paidOf(u) {
    if (u.entitled) {
      var trial = !!(u.entitlement && u.entitlement.trial);
      var ends = u.entitlement && u.entitlement.expiresAt && !u.entitlement.lifetimeProductId
        ? " · ends " + dmon(u.entitlement.expiresAt) : "";
      return { cls: trial ? "w" : "g", text: trial ? "trial" : "paid", long: (trial ? "trial" : "paid") + ends };
    }
    var t = u.onboardedAt ? "free" : "not onboarded";
    return { cls: "n", text: t, long: t };
  }

  function hasId(tr, id) { return tr.getAttribute("data-id") === id; }

  function markRows() {
    Array.prototype.forEach.call($("users").querySelectorAll("tbody tr"), function (tr) {
      tr.classList.toggle("on", !!sel && hasId(tr, sel.userId));
    });
  }

  // On a phone the list and the pane take turns, and the header says which one it is.
  var phone = window.matchMedia("(max-width: 760px)");
  function setHead() {
    var inPane = !!sel && phone.matches && !$("view-accounts").classList.contains("hidden");
    $("split").classList.toggle("open", !!sel);
    if (!$("view-accounts").classList.contains("hidden")) $("view-title").textContent = inPane ? "Account" : "Accounts";
    $("view-back").classList.toggle("hidden", !inPane);
  }
  phone.addEventListener("change", setHead);

  function closePane() {
    sel = null;
    releasePhotos();
    $("pane").classList.add("hidden");
    markRows();
    setHead();
  }
  $("pane-close").addEventListener("click", closePane);
  $("view-back").addEventListener("click", closePane);

  function selectUser(u) {
    sel = u;
    loadedTab = {};
    chatUser = null;
    diaryUser = null;
    releasePhotos();
    $("chat").textContent = "";
    $("onboarding-summary").textContent = "";
    $("onboarding-flow").textContent = "";
    $("diary").querySelector("tbody").textContent = "";
    $("diary-from").value = "";
    $("diary-to").value = "";
    $("pushlog").querySelector("tbody").textContent = "";
    $("pushlog-status").textContent = "";
    $("composer-status").classList.add("hidden");
    $("composer-results").textContent = "";
    $("pane-name").textContent = u.email || shortId(u.userId);
    $("pane-id").textContent = u.userId;
    $("pane").classList.remove("hidden");
    markRows();
    showPicked();
    setHead();
    showTab("profile");
  }

  // ── The tabs ───────────────────────────────────────────────────────────────────────────────

  var TABS = {
    profile: function () { return loadProfile(); },
    onboarding: function () { return loadUserOnboarding(); },
    thread: function () { return loadChat(false); },
    diary: function () { return loadDiary(true); },
    pushes: function () { return loadPushLog(); },
    push: function () {}
  };

  function showTab(t) {
    tab = t;
    Array.prototype.forEach.call(document.querySelectorAll("#tabs [data-tab]"), function (b) {
      b.classList.toggle("on", b.getAttribute("data-tab") === t);
    });
    Object.keys(TABS).forEach(function (k) { $("tab-" + k).classList.toggle("hidden", k !== t); });
    if (sel && loadedTab[t] !== sel.userId) { loadedTab[t] = sel.userId; TABS[t](); }
  }
  Array.prototype.forEach.call(document.querySelectorAll("#tabs [data-tab]"), function (b) {
    b.addEventListener("click", function () { showTab(b.getAttribute("data-tab")); });
  });

  // ── Profile ────────────────────────────────────────────────────────────────────────────────

  function capPath(id) { return "/admin/api/users/" + encodeURIComponent(id) + "/cap"; }

  function showCap(c, prefix) {
    $("cap-n").value = c.freeAnalyses === null ? "" : String(c.freeAnalyses);
    $("cap-status").textContent = (prefix || "") + c.spent + " spent of " + c.effective
      + (c.freeAnalyses === null ? " (none granted)" : "");
  }

  function paintStaff(on) {
    $("staff-switch").classList.toggle("on", on);
    $("staff-switch").setAttribute("aria-checked", on ? "true" : "false");
  }

  function fillProfile(s, cap) {
    $("p-signup").textContent = dmon(s.createdAt) + " · " + via(s);
    var t = s.targets;
    $("p-plan").textContent = !t ? "not onboarded"
      : Math.round(t.kcal) + " kcal a day · " + (t.goal === "maintain" ? "maintain"
        : t.goal + " " + Math.abs(t.paceKgPerWeek) + " kg/week");
    $("p-lang").textContent = (langLabel[s.lang] || s.lang) + (s.timezone ? " · " + s.timezone : "");
    var paid = paidOf(s);
    var chip = $("p-sub");
    chip.className = "chip " + paid.cls;
    chip.textContent = paid.long;
    $("p-streak").textContent = s.streakDays + (s.streakDays === 1 ? " day" : " days");
    var ch = $("p-channel");
    ch.textContent = "";
    channelChips(ch, s.channel, !!(s.entitlement && s.entitlement.sandbox));
    if (s.channelFirst && s.channelFirst !== s.channel) ch.appendChild(el("span", "muted", " first " + (CHANNEL_NAMES[s.channelFirst] || s.channelFirst)));
    if (!ch.childNodes.length) ch.textContent = "unknown";
    paintStaff(s.staff);
    $("staff-error").classList.add("hidden");
    showCap(cap);
    $("pushmax-n").value = sel.pushDailyMax === null || sel.pushDailyMax === undefined ? "" : String(sel.pushDailyMax);
  }

  function loadProfile() {
    var u = sel;
    paintBox($("pane-state"), $("pane-body"), "loading");
    var base = "/admin/api/users/" + encodeURIComponent(u.userId);
    return Promise.all([api("GET", base), api("GET", capPath(u.userId))]).then(function (r) {
      if (sel !== u) return;
      u.staff = r[0].staff;
      fillProfile(r[0], r[1]);
      paintBox($("pane-state"), $("pane-body"), "ready");
    }, function (e) {
      if (sel !== u) return;
      loadedTab.profile = null;
      paintBox($("pane-state"), $("pane-body"), "error", e, "this account", loadProfile, "account");
    });
  }

  /**
   * The account's onboarding journal (calodex#812) — the same read the funnel list's expansion
   * makes, drawn by the same renderer: every stored event, grouped by run.
   */
  function loadUserOnboarding() {
    var u = sel;
    paintBox($("onboarding-state"), $("onboarding-body"), "loading");
    var failed = function (e) {
      if (sel !== u) return;
      loadedTab.onboarding = null;
      paintBox($("onboarding-state"), $("onboarding-body"), "error", e, "this account", loadUserOnboarding, "account");
    };
    return api("GET", "/admin/api/users/" + encodeURIComponent(u.userId) + "/onboarding").then(function (view) {
      if (sel !== u) return;
      if (!view || !Array.isArray(view.events)) throw new Error("bad onboarding answer");
      var sum = $("onboarding-summary");
      sum.textContent = "";
      if (view.events.length) {
        var row = el("div", "fa-sum");
        var meta = [langLabel[view.lang] || view.lang, view.country].filter(Boolean).join(" · ");
        if (view.sessions > 1) meta += (meta ? " · " : "") + view.sessions + " runs";
        row.appendChild(el("span", "muted meta", meta || "—"));
        row.appendChild(el("span", "muted s", view.startedAt ? atLabel(view.startedAt) : "—"));
        row.appendChild(el("span", "s", lastPlaceLabel(view) || "—"));
        var flags = el("span", "fa-flags");
        outcomeChip(view, flags);
        if (view.paywall) flags.appendChild(el("span", "chip n", "reached the plan unpaid"));
        flags.appendChild(el("span", "chip " + (view.paid ? (view.paid.live ? (view.paid.kind === "trial" ? "w" : "g") : "n") : ""), paidLabel(view.paid)));
        row.appendChild(flags);
        sum.appendChild(row);
      }
      renderFlow($("onboarding-flow"), view);
      paintBox($("onboarding-state"), $("onboarding-body"), "ready");
    }).catch(failed);
  }

  // A privilege change is asked about first, both ways: staff can open this page and change every
  // setting on it, and taking it away from the wrong account locks somebody out.
  var onConfirm = null;
  // opts.danger paints the button red; opts.input (a string, the first value) adds one text field
  // and hands what was typed to ok.
  function askConfirm(title, text, okLabel, ok, opts) {
    opts = opts || {};
    $("confirm-title").textContent = title;
    $("confirm-text").textContent = text;
    $("confirm-ok").textContent = okLabel;
    $("confirm-ok").className = opts.danger ? "dd" : "primary";
    var field = $("confirm-input");
    field.classList.toggle("hidden", typeof opts.input !== "string");
    field.value = opts.input || "";
    field.placeholder = opts.placeholder || "";
    onConfirm = ok;
    $("confirm").classList.remove("hidden");
    (typeof opts.input === "string" ? field : $("confirm-cancel")).focus();
  }
  function closeConfirm() { onConfirm = null; $("confirm").classList.add("hidden"); }
  $("confirm-cancel").addEventListener("click", closeConfirm);
  $("confirm-ok").addEventListener("click", function () { var go = onConfirm; var typed = $("confirm-input").value; closeConfirm(); if (go) go(typed); });
  $("confirm-input").addEventListener("keydown", function (e) { if (e.key === "Enter") $("confirm-ok").click(); });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && !$("confirm").classList.contains("hidden")) closeConfirm();
  });

  $("staff-switch").addEventListener("click", function () {
    var u = sel;
    var next = !u.staff;
    var who = u.email || shortId(u.userId);
    askConfirm(
      (next ? "Make " : "Remove staff from ") + who + (next ? " staff?" : "?"),
      next ? "Staff can open /admin, change every setting here and receive test pushes."
        : "They lose access to /admin and stop receiving test pushes.",
      next ? "Make staff" : "Remove staff",
      function () {
        api("PUT", "/admin/api/users/" + encodeURIComponent(u.userId) + "/staff", { staff: next }).then(function (r) {
          u.staff = r.staff;
          if (sel === u) { paintStaff(u.staff); $("staff-error").classList.add("hidden"); }
        }).catch(function (err) {
          if (sel !== u) return;
          $("staff-error").textContent = "Staff change failed: " + err.message;
          $("staff-error").classList.remove("hidden");
        });
      }
    );
  });

  function capFailed(e) {
    $("cap-status").textContent = (e.body && e.body.errors && e.body.errors[0]) || "failed: " + e.message;
  }
  $("cap-save").addEventListener("click", function () {
    var u = sel;
    var raw = $("cap-n").value.trim();
    api("PUT", capPath(u.userId), { freeAnalyses: raw === "" ? null : Number(raw) })
      .then(function (c) { if (sel === u) showCap(c, "saved — "); }).catch(function (e) { if (sel === u) capFailed(e); });
  });

  $("pushmax-save").addEventListener("click", function () {
    var u = sel;
    var raw = $("pushmax-n").value.trim();
    api("PUT", "/admin/api/users/" + encodeURIComponent(u.userId) + "/push-cap", { pushDailyMax: raw === "" ? null : Number(raw) })
      .then(function (r) { u.pushDailyMax = r.pushDailyMax; if (sel === u) $("pushmax-status").textContent = "saved — " + (r.pushDailyMax === null ? "no limit" : r.pushDailyMax + " a day"); })
      .catch(function (e) { if (sel === u) $("pushmax-status").textContent = "failed: " + e.message; });
  });

  // ── The push composer ──────────────────────────────────────────────────────────────────────

  function showPicked() {
    $("composer-count").textContent = picked.size + " account(s) ticked (at most ${ADMIN_PUSH_MAX_RECIPIENTS})";
  }
  ${JSON.stringify(PUSH_ROUTES)}.forEach(function (r) {
    var o = document.createElement("option"); o.value = r; o.textContent = r; $("composer-route").appendChild(o);
  });
  function say(text) { var p = $("composer-status"); p.textContent = text; p.classList.remove("hidden"); }

  $("composer-test").addEventListener("click", function () {
    var u = sel;
    var image = $("composer-image").value.trim();
    var base = "/admin/api/users/" + encodeURIComponent(u.userId);
    var body = { route: $("composer-route").value };
    if (image) body.imageUrl = image;
    say("Sending…");
    api("POST", base + "/push-test", body).then(function (r) {
      // The send log is where the push's state is kept; the newest row is this one.
      return api("GET", base + "/push-log").then(function (log) {
        var row = log.sends[0];
        return row ? " · send_log " + shortId(row.id) + " " + row.state : "";
      }, function () { return ""; }).then(function (tail) {
        say("Test push: sent to " + r.sent + (r.sent === 1 ? " device" : " devices") + tail);
      });
    }).catch(function (e) { say("Test push refused: " + ((e.body && e.body.reason) || e.message)); });
  });

  // The sendable campaign copy, for the composer. Fetched with the Accounts view, once; the
  // composer is a secondary control there, so a failure leaves its list empty and nothing else.
  function loadComposerTemplates() {
    return api("GET", "/admin/api/campaigns").then(function (c) {
      c.copy.filter(function (t) { return t.sendable; }).forEach(function (t) {
        var o = document.createElement("option"); o.value = t.key; o.textContent = t.key; $("composer-template").appendChild(o);
      });
    }).catch(function () {});
  }

  $("composer-send").addEventListener("click", function () {
    var ids = Array.from(picked.keys());
    var noOffers = Array.from(picked.values()).filter(function (v) { return !v; }).length;
    var key = $("composer-template").value;
    if (!ids.length || !key) { say("Tick accounts in the list and pick a template."); return; }
    if (!window.confirm("Send " + key + " to " + ids.length + " account(s), opening " + $("composer-route").value
      + "?\\n" + noOffers + " of them have offers off and will be skipped (no offers consent).")) return;
    api("POST", "/admin/api/push/send", {
      userIds: ids, templateKey: key, route: $("composer-route").value,
      confirmCount: ids.length,
      imageUrl: $("composer-image").value.trim() || undefined
    }).then(function (r) {
      var sent = r.results.filter(function (x) { return x.sent !== undefined; }).length;
      say(sent + " sent, " + (r.results.length - sent) + " skipped");
      var list = $("composer-results"); list.textContent = "";
      r.results.forEach(function (x) {
        var li = document.createElement("li");
        li.textContent = shortId(x.userId) + ": " + (x.skipped ? x.skipped : "sent to " + x.sent + " device(s)");
        list.appendChild(li);
      });
    }).catch(function (e) { say("failed: " + ((e.body && e.body.errors) ? e.body.errors.join("; ") : e.message)); });
  });

  // ── The list ───────────────────────────────────────────────────────────────────────────────

  function userRow(u) {
    var tr = document.createElement("tr");
    tr.setAttribute("data-id", u.userId);
    if (sel && sel.userId === u.userId) tr.className = "on";
    var tick = document.createElement("td");
    var box = document.createElement("input");
    box.type = "checkbox";
    box.setAttribute("aria-label", "Include " + (u.email || shortId(u.userId)) + " in the push");
    box.checked = picked.has(u.userId);
    box.addEventListener("click", function (e) {
      e.stopPropagation();
      if (box.checked) picked.set(u.userId, u.pushOffers); else picked.delete(u.userId);
      showPicked();
    });
    tick.appendChild(box);
    tr.appendChild(tick);
    var paid = paidOf(u);
    var chip = document.createElement("span");
    chip.className = "chip " + paid.cls;
    chip.textContent = paid.text;
    var who = el("span", "", (u.email || shortId(u.userId)) + " ");
    channelChips(who, u.channel, !!(u.entitlement && u.entitlement.sandbox));
    var cells = [
      who,
      dmon(u.createdAt),
      via(u),
      chip,
      // The number that is actually enforced: "effective" is what checkCaps refuses with, and the
      // panel must not compute a second answer.
      u.spent + " / " + u.effective,
      String(u.analysesToday),
      ago(u.lastSeen)
    ];
    cells.forEach(function (c, i) {
      var td = document.createElement("td");
      if (typeof c === "string") td.textContent = c; else td.appendChild(c);
      if (i >= 4) td.className = "r";
      if (i === 0) td.title = u.userId;
      tr.appendChild(td);
    });
    tr.addEventListener("click", function () { selectUser(u); });
    return tr;
  }

  function loadUsers(append) {
    var q = $("users-q").value.trim();
    var path = "/admin/api/users?limit=50";
    if (q) path += "&q=" + encodeURIComponent(q);
    if ($("users-channel").value) path += "&channel=" + encodeURIComponent($("users-channel").value);
    if (rangeQS()) path += "&" + rangeQS();
    if (append && usersCursor) path += "&cursor=" + encodeURIComponent(usersCursor);
    return api("GET", path).then(function (page) {
      lastEcho = page.range;
      rangeNote();
      var body = $("users").querySelector("tbody");
      if (!append) body.textContent = "";
      page.users.forEach(function (u) { body.appendChild(userRow(u)); });
      usersCursor = page.nextCursor;
      var n = body.childElementCount;
      $("users-more").classList.toggle("hidden", !page.nextCursor);
      $("users-wrap").classList.toggle("hidden", n === 0);
      $("users-empty").classList.toggle("hidden", n !== 0);
      $("users-foot").classList.toggle("hidden", n === 0);
      $("users-empty-title").textContent = q ? "Nothing matches that." : "No accounts in this window.";
      $("users-empty-note").textContent = q ? "It takes a whole address, or the start of an id." : "";
      $("users-status").textContent = n + " shown";
    });
  }

  // The first load is the view's, and its failure is the view's error state. A search or a page
  // after that fails beside the box that asked.
  function usersAgain(append) {
    if (!append) usersCursor = null;
    loadUsers(append).catch(function (e) {
      $("users-foot").classList.remove("hidden");
      $("users-status").textContent = "failed: " + e.message;
    });
  }
  $("users-search").addEventListener("click", function () { usersAgain(false); });
  $("users-q").addEventListener("keydown", function (e) {
    if (e.key === "Enter") usersAgain(false);
  });
  $("users-more").addEventListener("click", function () { usersAgain(true); });
  $("users-channel").addEventListener("change", function () { usersAgain(false); });

  // ── One account's thread (#376) ────────────────────────────────────────────────────────────
  //
  // The same entries "GET /v1/messages" returns, so what is read here is what the person saw. Every
  // sentence goes through textContent like everything else on this page: the thread holds words the
  // model wrote and words somebody typed, and neither is markup.
  //
  // NO WRITE, and no control that could become one. The admin does not send a message as the coach.

  var chatUser = null;
  var chatBefore = null;

  function chatLine(e) {
    var row = document.createElement("div");
    row.className = "line " + (e.role === "user" ? "them" : "us");
    var who = document.createElement("span");
    who.className = "who";
    // "speaker" is the whole of who answered: null is the app's own voice — every line from
    // before the coach existed stays unlabelled rather than becoming his.
    who.textContent = e.role === "user" ? "them"
      : (e.kind === "meal" ? "card" : (e.speaker || "app"));
    row.appendChild(who);
    var body = document.createElement("span");
    if (e.kind === "meal") {
      body.textContent = e.meal
        ? (e.event || "logged") + ": " + (e.meal.items || []).map(function (i) { return i.name; }).join(", ")
          + " — " + Math.round(e.meal.kcal) + "kcal"
        : (e.event || "logged") + ": (the meal is gone)";
    } else if (e.kind === "photo") {
      body.textContent = e.text || "(a photograph)";
    } else {
      body.textContent = e.text || "";
    }
    row.appendChild(body);
    var when = document.createElement("span");
    when.className = "when";
    when.textContent = e.ts.slice(0, 16).replace("T", " ");
    row.appendChild(when);
    // How the line was produced (#486): the router's intent on words it read, the model on words a
    // model wrote. Blank on a scripted line, and on every line from before either was kept.
    [e.intent, e.model].forEach(function (t) {
      if (!t) return;
      var how = document.createElement("span");
      how.className = "how";
      how.textContent = t;
      row.appendChild(how);
    });
    // What the turn cost (#525), on the line that opened it — and "analysis gone" when the row it
    // names does not exist any more, which is never a cost of zero.
    if (e.analysisId) {
      var cost = document.createElement("span");
      cost.className = "how";
      cost.textContent = e.cost ? spend({ costUsd: e.cost.usd, unpriced: e.cost.unpricedCalls }) : "analysis gone";
      row.appendChild(cost);
    }
    return row;
  }

  function loadChat(older) {
    var userId = sel && sel.userId;
    if (!userId) return Promise.resolve();
    if (!older) { chatUser = userId; chatBefore = null; paintBox($("thread-state"), $("thread-body"), "loading"); }
    var path = "/admin/api/users/" + chatUser + "/chat?limit=50";
    if (older && chatBefore) path += "&before=" + chatBefore;
    return api("GET", path).then(function (view) {
      if (!sel || sel.userId !== userId) return;
      var host = $("chat");
      if (!older) host.textContent = "";
      var frag = document.createDocumentFragment();
      view.entries.forEach(function (e) { frag.appendChild(chatLine(e)); });
      // An older page goes on TOP, because the thread reads oldest-first downwards.
      if (older) host.insertBefore(frag, host.firstChild); else host.appendChild(frag);
      chatBefore = view.before;
      $("chat-older").classList.toggle("hidden", !view.before);
      $("chat-status").textContent = host.childElementCount === 0
        ? "Nothing said yet."
        : host.childElementCount + " lines";
      paintBox($("thread-state"), $("thread-body"), "ready");
    }).catch(function (e) {
      if (!sel || sel.userId !== userId) return;
      if (older) { $("chat-status").textContent = "failed: " + e.message; return; }
      loadedTab.thread = null;
      paintBox($("thread-state"), $("thread-body"), "error", e, "the thread", function () { loadedTab.thread = userId; loadChat(false); }, "account");
    });
  }

  $("chat-older").addEventListener("click", function () { loadChat(true); });
  // ── One account's diary, and the pictures behind a meal (#375) ─────────────────────────────
  //
  // READ-ONLY, and rendered rather than recomputed: the verdicts drawn here are the ones the row
  // carries, which are the ones the person saw. Computing our own would show a verdict that never
  // existed, on the one screen whose whole purpose is seeing what they saw.
  //
  // THE PHOTOGRAPHS ARE FETCHED, NEVER LINKED. An <img src> cannot carry the bearer, and the
  // alternative — a signed URL — is a second credential for the most sensitive bytes this product
  // holds, travelling in a query string. So the bytes come back through the same api() call
  // everything else uses and become a blob: URL that exists only in this tab.

  var diaryUser = null;
  var photoUrls = [];

  function releasePhotos() {
    photoUrls.forEach(function (u) { URL.revokeObjectURL(u); });
    photoUrls = [];
    $("photos").textContent = "";
  }

  function photoBytes(mealId, n) {
    return fetch("/admin/api/users/" + diaryUser + "/meals/" + mealId + "/photos/" + n, {
      headers: { authorization: "Bearer " + token }
    }).then(function (res) { return res.ok ? res.blob() : null; });
  }

  function showPhotos(meal) {
    releasePhotos();
    var count = meal.photos || 0;
    if (!count) { $("photos").textContent = ""; return; }
    var box = document.createElement("div");
    box.className = "card";
    var note = document.createElement("p");
    note.className = "muted";
    note.textContent = "What they photographed — " + count + (count === 1 ? " picture" : " pictures") + ".";
    box.appendChild(note);
    $("photos").appendChild(box);
    for (var n = 0; n < count; n++) {
      (function (position) {
        photoBytes(meal.id, position).then(function (blob) {
          if (!blob) return;
          var url = URL.createObjectURL(blob);
          photoUrls.push(url);
          var img = document.createElement("img");
          img.className = "shot";
          img.alt = "Photograph " + (position + 1) + " of a meal logged on " + meal.date;
          img.src = url;
          box.appendChild(img);
        });
      })(n);
    }
  }

  function mealRow(m) {
    var tr = document.createElement("tr");
    var names = (m.items || []).map(function (i) { return i.name; }).join(", ");
    var verdicts = Object.keys(m.verdicts || {}).map(function (k) {
      return k + ": " + m.verdicts[k];
    }).join(", ");
    // What the model said about the meal rides under its name, so the table keeps the board's four
    // columns and nothing that answers "the analysis was wrong" is dropped.
    var detail = [m.model, m.confidence, verdicts].filter(Boolean).join(" · ");
    var cells = [
      dmon(m.ts) + " " + m.ts.slice(11, 16),
      (names || (m.isFood ? "Meal" : "Not food")) + (m.corrected ? " (corrected)" : ""),
      m.isFood ? String(Math.round(m.kcal)) : "—",
      String(m.photos || 0)
    ];
    cells.forEach(function (text, i) {
      var td = document.createElement("td");
      td.textContent = text;
      if (i >= 2) td.className = "r";
      if (i === 1 && detail) {
        var sub = document.createElement("div");
        sub.className = "muted";
        sub.textContent = detail;
        td.appendChild(sub);
      }
      tr.appendChild(td);
    });
    tr.addEventListener("click", function () { showPhotos(m); });
    return tr;
  }

  function loadDiary(first) {
    var userId = sel && sel.userId;
    if (!userId) return Promise.resolve();
    diaryUser = userId;
    releasePhotos();
    var path = "/admin/api/users/" + diaryUser + "/meals";
    var from = $("diary-from").value.trim();
    var to = $("diary-to").value.trim();
    var query = [];
    if (from) query.push("from=" + encodeURIComponent(from));
    if (to) query.push("to=" + encodeURIComponent(to));
    if (query.length) path += "?" + query.join("&");
    if (first) paintBox($("diary-state"), $("diary-body"), "loading");
    return api("GET", path).then(function (view) {
      if (!sel || sel.userId !== userId) return;
      var body = $("diary").querySelector("tbody");
      body.textContent = "";
      view.meals.forEach(function (m) { body.appendChild(mealRow(m)); });
      $("diary-from").value = view.from;
      $("diary-to").value = view.to;
      // The plan the verdicts were judged by. Recomputed from the profile as it is NOW, which is
      // said out loud rather than left for somebody to assume it was stored per meal.
      var plan = view.targets
        ? " · plan today: " + Math.round(view.targets.kcal) + "kcal, "
          + Math.round(view.targets.protein_g) + "g protein"
        : " · not onboarded";
      $("diary-status").textContent = view.meals.length === 0
        ? "Nothing logged in that window." + plan
        : view.meals.length + " meals" + plan;
      paintBox($("diary-state"), $("diary-body"), "ready");
    }).catch(function (e) {
      if (!sel || sel.userId !== userId) return;
      if (!first) { $("diary-status").textContent = "failed: " + e.message; return; }
      loadedTab.diary = null;
      paintBox($("diary-state"), $("diary-body"), "error", e, "the diary", function () { loadedTab.diary = userId; loadDiary(true); }, "account");
    });
  }

  $("diary-load").addEventListener("click", function () { loadDiary(false); });

  // ── Push history (ieat-app#3168) ───────────────────────────────────────────────────────────
  // Every send_log row this account has, newest first — the dry runs and holdouts too, since the
  // question here is "what did we decide about them", not only "what reached the phone".

  function pushLogRow(s) {
    var tr = document.createElement("tr");
    td(tr, s.createdAt.slice(0, 16).replace("T", " "), 0, 99);
    var kind = td(tr, s.kind, 0, 99);
    if (s.ref) kind.appendChild(el("div", "muted", s.ref));
    td(tr, s.templateKey, 0, 99);
    td(tr, s.lang, 0, 99);
    td(tr, s.variant || "—", 0, 99);
    var t = document.createElement("td");
    if (s.title === null && s.body === null) t.textContent = "—";
    else { var b = document.createElement("b"); b.textContent = s.title || ""; t.appendChild(b); t.appendChild(document.createElement("br")); t.appendChild(document.createTextNode(s.body || "")); }
    tr.appendChild(t);
    var st = td(tr, s.state, 0, 99);
    if (s.deliveredAt) st.appendChild(el("div", "muted", "on device " + s.deliveredAt.slice(5, 16).replace("T", " ")));
    td(tr, s.receiptError || "—", 0, 99);
    return tr;
  }

  function loadPushLog() {
    var userId = sel && sel.userId;
    if (!userId) return Promise.resolve();
    paintBox($("pushlog-state"), $("pushlog-body"), "loading");
    return api("GET", "/admin/api/users/" + encodeURIComponent(userId) + "/push-log?limit=${ADMIN_PUSH_LOG_MAX}").then(function (view) {
      if (!sel || sel.userId !== userId) return;
      var body = $("pushlog").querySelector("tbody");
      body.textContent = "";
      view.sends.forEach(function (s) { body.appendChild(pushLogRow(s)); });
      $("pushlog-status").textContent = view.sends.length === 0
        ? "Nothing has been sent to this account."
        : view.sends.length + " sends" + (view.sends.length >= ${ADMIN_PUSH_LOG_MAX} ? " · newest ${ADMIN_PUSH_LOG_MAX}" : "");
      paintBox($("pushlog-state"), $("pushlog-body"), "ready");
    }).catch(function (e) {
      if (!sel || sel.userId !== userId) return;
      loadedTab.pushes = null;
      paintBox($("pushlog-state"), $("pushlog-body"), "error", e, "the push history", function () { loadedTab.pushes = userId; loadPushLog(); }, "account");
    });
  }

  // ── Wiring ─────────────────────────────────────────────────────────────────────────────────

  // The onboarding copy, and nothing else: every other view loads its own data.
  function loadOnboarding(which) {
    asked = which || lang;
    // A variant's words live on the experiment row, not in the store's copy — the load for them
    // is already done (editVariant set it) and a fetch here would write live copy over the arm.
    if (variantEdit) { renderLangs(); render(true); return Promise.resolve(); }
    return api("GET", atLang("/admin/api/content")).then(function (res) {
      content = res.content;
      meta = res.meta;
      // The server decides which language it served — an unknown code is answered with English
      // rather than an error, and the picker has to show what actually came back.
      // DEFENSIVE, because this page outlives the server it was built against — the same drift
      // usableContent exists for, one floor down. A server that predates the picker sends none of
      // these three, and calling forEach on an undefined list does not degrade the picker: it
      // throws inside the load, and the view shows an error for a select box.
      //
      // NO BACKTICKS ANYWHERE IN THIS FILE: it is one template literal, and one in a comment ends
      // it. The server then fails to start, which is how this comment learned its own rule.
      lang = res.lang || asked || "en";
      asked = lang;
      langs = res.langs || [];
      labels = res.labels || {};
      renderLangs();
      render(true);
    });
  }

  function renderLangs() {
    var select = $("lang");
    // Nothing to offer is not an error: an older server sends no language list, and one language
    // is not a choice. Either way the picker is hidden rather than drawn empty.
    select.hidden = langs.length < 2;
    if (langs.length === 0) return;
    if (select.options.length !== langs.length) {
      select.textContent = "";
      langs.forEach(function (code) {
        var option = document.createElement("option");
        option.value = code;
        // The endonym, which is the one label somebody looking for their own language can read.
        option.textContent = labels[code] || code;
        select.appendChild(option);
      });
    }
    select.value = lang;
  }

  $("lang").addEventListener("change", function () {
    // THE GLOBAL IS NOT TOUCHED UNTIL THE LOAD RESOLVES, and the controls are dead while it runs.
    //
    // A full reload rather than a swap of the content object, because the notification copy is per
    // language too and two half-loaded editors on one page is how an admin saves German into
    // Italian. But assigning "lang" first left exactly that window open the other way round:
    // "content" still held the previous language for six round trips, and Save reads both globals,
    // so a press in that window PUT the German document at ?lang=it. It passes every gate below —
    // the payload is a valid OnboardingContent — so it lands, versions, and serves German to every
    // Italian phone. Worse, a rejected load left "lang" moved and "content" stale for good.
    var next = $("lang").value;
    var was = lang;
    disable(true);
    status("loading " + (labels[next] || next) + "…");
    loadOnboarding(next).then(function () {
      status(labels[lang] || lang);
    }).catch(function (e) {
      // Put BOTH back where the data still is, or the page lies about what Save would write.
      asked = was;
      $("lang").value = was;
      status("failed: " + e.message);
    }).then(function () { disable(false); });
  });

  /** Everything that reads "lang" and "content" together, off while the two can disagree. */
  function disable(off) {
    var ids = ["lang", "save", "reset", "reload", "save-notify", "reset-notify"];
    for (var i = 0; i < ids.length; i++) {
      var el = $(ids[i]);
      if (el) el.disabled = off;
    }
  }


  // ── Experiments (ieat-app#2669) ────────────────────────────────────────────────────────────
  //
  // The draft is edited HERE; its variants' words are edited in the onboarding editor, which
  // variantEdit points at instead of the live copy. A running experiment is frozen — every write
  // a stale page makes answers 422 and the card re-renders.
  var experiments = [];
  // The arm order editor (ieat-app#2788): the span and the removable beats come from the server,
  // and an unsaved order lives here per "experiment:arm" until Save. The RULES are not copied in —
  // the server refuses a bad order and names the row, and this page only shows where.
  var orderRules = null;
  var orderDraft = {};

  function orderPanel(e, i, arm) {
    var key = e.id + ":" + i;
    var list = orderDraft[key] || (orderDraft[key] = (arm.variant.order || orderRules.span).slice());
    var html = '<div class="exp-order" data-order-key="' + esc(key) + '"><p><strong>Order \u00b7 variant ' + (i + 1) + '</strong>'
      + (arm.variant.order ? '' : ' <span class="muted">default</span>') + '</p><ol>';
    list.forEach(function (p, j) {
      html += '<li data-place="' + esc(p) + '">' + esc(p)
        + ' <button class="small" data-up="' + j + '" aria-label="Move ' + esc(p) + ' up">Up</button>'
        + ' <button class="small" data-down="' + j + '" aria-label="Move ' + esc(p) + ' down">Down</button>'
        + (orderRules.removable.indexOf(p) !== -1 ? ' <button class="small" data-drop="' + j + '">Remove</button>' : '')
        + ' <span class="order-error"></span></li>';
    });
    html += '</ol><div class="exp-row">';
    orderRules.removable.forEach(function (p) {
      if (list.indexOf(p) === -1) html += '<button class="small" data-add="' + esc(p) + '">Add ' + esc(p) + ' back</button>';
    });
    return html + '<button class="small" data-order-save="' + i + '">Save order</button>'
      + '<button class="small" data-order-reset="' + i + '">Default order</button></div></div>';
  }

  function wireOrder(card, e) {
    card.querySelectorAll("[data-order-key]").forEach(function (panel) {
      var key = panel.getAttribute("data-order-key");
      var i = Number(key.slice(key.lastIndexOf(":") + 1));
      var list = orderDraft[key];
      var move = function (j, by) {
        var k = j + by;
        if (k < 0 || k >= list.length) return;
        var t = list[j]; list[j] = list[k]; list[k] = t;
        renderExperiments();
      };
      panel.querySelectorAll("[data-up]").forEach(function (b) {
        b.addEventListener("click", function () { move(Number(b.getAttribute("data-up")), -1); });
      });
      panel.querySelectorAll("[data-down]").forEach(function (b) {
        b.addEventListener("click", function () { move(Number(b.getAttribute("data-down")), 1); });
      });
      panel.querySelectorAll("[data-drop]").forEach(function (b) {
        b.addEventListener("click", function () { list.splice(Number(b.getAttribute("data-drop")), 1); renderExperiments(); });
      });
      panel.querySelectorAll("[data-add]").forEach(function (b) {
        b.addEventListener("click", function () {
          // Back where the default order has it: before the first later place still in the list.
          var p = b.getAttribute("data-add");
          var later = orderRules.span.slice(orderRules.span.indexOf(p) + 1);
          var at = list.findIndex(function (q) { return later.indexOf(q) !== -1; });
          list.splice(at === -1 ? list.length : at, 0, p);
          renderExperiments();
        });
      });
      var path = "/admin/api/experiments/" + encodeURIComponent(e.id) + "/variants/" + i;
      var done = function () { delete orderDraft[key]; return loadExperiments(); };
      panel.querySelector("[data-order-save]").addEventListener("click", function () {
        api("PUT", path, { order: list }).then(done, function (err) { orderRefused(panel, err); });
      });
      panel.querySelector("[data-order-reset]").addEventListener("click", function () {
        api("PUT", path, { order: null }).then(done, function (err) { orderRefused(panel, err); });
      });
    });
  }

  // A refusal is shown on the row it names, and listed in the view's box; nothing reloads, so the
  // order the admin was arranging is still on screen to fix.
  function orderRefused(panel, err) {
    var body = err && err.body ? err.body : {};
    var errors = body.errors || [String(err && err.message || err)];
    // No row named: the refusal is about the experiment itself (it moved, it started), so the order
    // being arranged is stale — drop this experiment's drafts and reload what the server has.
    if (!body.refusals || body.refusals.length === 0) {
      var prefix = panel.getAttribute("data-order-key").replace(/:[0-9]+$/, ":");
      Object.keys(orderDraft).forEach(function (k) { if (k.indexOf(prefix) === 0) delete orderDraft[k]; });
      expErrors(err);
      return;
    }
    body.refusals.forEach(function (r, n) {
      var row = panel.querySelector('li[data-place="' + String(r.place).replace(/"/g, "") + '"] .order-error');
      if (row) { row.textContent = errors[n] || r.rule; row.classList.add("bad"); }
    });
    showExpErrors(errors);
  }

  function placesTable(i, arm) {
    var html = '<details><summary>Places \u00b7 ' + (arm.variant.control ? "control" : "variant " + (i + 1))
      + ' <span class="muted">in this arm\u2019s order</span></summary><table><thead><tr><th>place</th>'
      + '<th class="r">people</th><th class="r">answers</th><th class="r">backs</th><th class="r">median</th></tr></thead><tbody>';
    (arm.places || []).forEach(function (r) {
      html += '<tr><td>' + esc(r.place) + '</td><td class="r">' + r.people + '</td><td class="r">' + r.answers
        + '</td><td class="r">' + r.backs + '</td><td class="r">' + (r.medianMs === null ? "\u2014" : r.medianMs + " ms") + '</td></tr>';
    });
    return html + '</tbody></table></details>';
  }
  var variantEdit = null;

  function esc(v) {
    return String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }

  function loadExperiments() {
    // The picker reads the same language list the onboarding editor does; an admin who opened
    // this view first has not fetched it yet, so one content load — which carries langs and
    // labels — primes it. A server that predates the list still gets "en".
    var prime = langs.length ? Promise.resolve()
      : api("GET", "/admin/api/content").then(function (res) {
          langs = res.langs || []; labels = res.labels || {}; meta = res.meta;
        }, function () {});
    return prime.then(function () {
      return api("GET", "/admin/api/experiments" + rangeQuery());
    }).then(function (res) {
      experiments = res.experiments || [];
      orderRules = res.order || null;
      lastEcho = res.range;
      rangeNote();
      $("experiments-scope").textContent = echoLabel(res.range) + " \u00b7 per-arm numbers count assignments and events inside the window";
      var select = $("exp-lang");
      if (select.options.length === 0) {
        (langs.length ? langs : ["en"]).forEach(function (code) {
          var o = document.createElement("option");
          o.value = code; o.textContent = (labels[code] || code);
          select.appendChild(o);
        });
      }
      renderExperiments();
    });
  }

  function ruleText(rules) {
    var bits = [];
    if (rules.countries && rules.countries.length) bits.push("countries: " + rules.countries.join(", "));
    if (rules.hours) bits.push("local hours " + rules.hours[0] + "–" + rules.hours[1]);
    if (rules.surfaces && rules.surfaces.length) bits.push("surfaces: " + rules.surfaces.join("+"));
    return bits.length ? bits.join(" · ") : "everyone";
  }

  function expPct(x) { return x === null || x === undefined ? "—" : Math.round(x * 100) + "%"; }

  function renderExperiments() {
    var host = $("exp-list");
    host.textContent = "";
    experiments.forEach(function (view) {
      var e = view.experiment;
      var card = document.createElement("div");
      card.className = "card";
      var head = '<div class="exp-head">'
        + '<strong>' + esc(e.lang) + ' · ' + esc(e.status) + '</strong>'
        + '<span class="muted">' + esc(e.id.slice(0, 8)) + '</span></div>'
        + '<p class="muted">' + esc(ruleText(e.rules)) + '</p>';
      var arms = '<div class="scrollx"><table><thead><tr><th>arm</th><th class="r">weight</th><th class="r">version</th>'
        + '<th class="r">assigned</th><th class="r">sessions</th><th class="r">completed</th>'
        + '<th class="r">rate</th><th class="r">95% CI</th><th class="r">fell back</th>'
        + '<th class="r">paid</th><th class="r">paid rate</th><th class="r">app / web runs</th><th></th></tr></thead><tbody>';
      view.arms.forEach(function (arm, i) {
        var st = arm.stats;
        var ci = st.ci ? expPct(st.ci.lo) + "–" + expPct(st.ci.hi) : "—";
        arms += '<tr><td>' + (arm.variant.control ? "control" : "variant " + (i + 1)) + '</td>'
          + '<td class="r">' + arm.variant.weight + '</td>'
          + '<td class="r">' + arm.variant.content.version + '</td>'
          + '<td class="r">' + st.assigned + '</td>'
          + '<td class="r">' + st.sessions + '</td>'
          + '<td class="r">' + st.completed + '</td>'
          + '<td class="r">' + expPct(st.rate) + '</td>'
          + '<td class="r">' + ci + '</td>'
          + '<td class="r">' + st.fell_back + '</td>'
          + '<td class="r">' + (st.paid || 0) + '</td>'
          + '<td class="r">' + expPct(st.paid_rate) + '</td>'
          + '<td class="r">' + (st.by_surface ? st.by_surface.app.sessions + " / " + st.by_surface.web.sessions : "—") + '</td>'
          + (e.status === "draft" && !arm.variant.control
              ? '<td><button class="small" data-edit="' + i + '">Edit copy</button></td>'
              : '<td></td>')
          + '</tr>';
      });
      arms += '</tbody></table></div>';
      var measured = view.arms.filter(function (a) { return a.stats.ci !== null; });
      if (measured.length >= 2) {
        var overlap = measured.every(function (a) {
          return measured.every(function (b) { return a.stats.ci.lo <= b.stats.ci.hi && b.stats.ci.lo <= a.stats.ci.hi; });
        });
        var n = measured.reduce(function (t, a) { return t + a.stats.sessions; }, 0);
        arms += '<p class="muted">n=' + n + (overlap ? ", intervals overlap: no conclusion" : ", intervals separated") + '</p>';
      }
      view.arms.forEach(function (arm, i) {
        if (arm.variant.control) return;
        if (e.status === "draft" && orderRules) arms += orderPanel(e, i, arm);
        else if (arm.variant.order) arms += '<p class="muted">order \u00b7 variant ' + (i + 1) + ': ' + esc(arm.variant.order.join(" \u2192 ")) + '</p>';
      });
      view.arms.forEach(function (arm, i) { arms += placesTable(i, arm); });
      var actions = '';
      if (e.status === "draft") {
        actions = '<div class="exp-row">'
          + '<input id="exp-rules-' + esc(e.id) + '" class="exp-rules" placeholder="rules JSON: countries, hours [from,to), surfaces" '
          + 'value="' + esc(JSON.stringify(e.rules)) + '">'
          + '<input id="exp-weights-' + esc(e.id) + '" class="exp-weights" placeholder="weights, e.g. 1,1" '
          + 'value="' + esc(view.arms.map(function (a) { return a.variant.weight; }).join(",")) + '">'
          + '<button class="small" data-save="' + esc(e.id) + '">Save targeting</button>'
          + '<button class="small" data-clone="' + esc(e.id) + '">Clone arm</button>'
          + '<button class="primary" data-start="' + esc(e.id) + '">Start</button></div>';
      } else if (e.status === "running") {
        actions = '<div class="exp-row">'
          + '<button class="warn" data-stop="' + esc(e.id) + '">Stop</button></div>';
      }
      card.innerHTML = head + arms + actions;
      wireOrder(card, e);
      card.querySelectorAll("[data-edit]").forEach(function (b) {
        b.addEventListener("click", function () { editVariant(e.id, Number(b.getAttribute("data-edit"))); });
      });
      var save = card.querySelector("[data-save]");
      if (save) save.addEventListener("click", function () { saveTargeting(e.id); });
      var cloneB = card.querySelector("[data-clone]");
      if (cloneB) cloneB.addEventListener("click", function () {
        api("POST", "/admin/api/experiments/" + encodeURIComponent(e.id) + "/variants", {}).then(loadExperiments, expErrors);
      });
      var start = card.querySelector("[data-start]");
      if (start) start.addEventListener("click", function () {
        api("POST", "/admin/api/experiments/" + encodeURIComponent(e.id) + "/start", {}).then(loadExperiments, expErrors);
      });
      var stop = card.querySelector("[data-stop]");
      if (stop) stop.addEventListener("click", function () {
        api("POST", "/admin/api/experiments/" + encodeURIComponent(e.id) + "/stop", {}).then(loadExperiments, expErrors);
      });
      host.appendChild(card);
    });
  }

  function expErrors(e) {
    // Its own box inside THIS view — the editor's #errors lives inside #view-onboarding, hidden
    // while this view is up. And a refresh either way: a refusal can mean the row moved.
    showExpErrors(e && e.body && e.body.errors ? e.body.errors : [String(e && e.message || e)]);
    loadExperiments();
  }

  function showExpErrors(list) {
    var box = $("exp-errors");
    box.classList.remove("hidden");
    box.querySelector("ul").textContent = "";
    list.forEach(function (m) {
      var li = document.createElement("li"); li.textContent = m; box.querySelector("ul").appendChild(li);
    });
  }

  function saveTargeting(id) {
    var rules;
    try { rules = JSON.parse($("exp-rules-" + id).value || "{}"); }
    catch (x) { expErrors({ body: { errors: ["rules must be JSON"] } }); return; }
    var weights = ($("exp-weights-" + id).value || "").split(",").map(function (w) {
      return w.trim() === "" ? NaN : Number(w.trim());
    });
    api("PUT", "/admin/api/experiments/" + encodeURIComponent(id), { rules: rules, weights: weights })
      .then(loadExperiments, expErrors);
  }

  $("exp-new").addEventListener("click", function () {
    api("POST", "/admin/api/experiments", { lang: $("exp-lang").value }).then(loadExperiments, expErrors);
  });

  // The variant's words edit in the SAME editor the live copy uses: variantEdit points the load
  // at the arm and the save at the variant endpoint, and the nav stays on the onboarding view so
  // the whole save path is the one that already exists.
  function editVariant(id, index) {
    var view = experiments.find(function (v) { return v.experiment.id === id; });
    if (!view) return;
    variantEdit = { id: id, index: index };
    content = view.arms[index].variant.content;
    // asked is what atLang() puts in the URL — without it the next live save would carry these
    // words at the PICKER's language, not the arm's.
    asked = view.experiment.lang;
    lang = view.experiment.lang;
    // replaceState, not location.hash: a hash assignment fires route(), which reads a nav into
    // onboarding as "show me the LIVE editor" — and a variantEdit that survived it would write an
    // arm's words to live copy on Save.
    history.replaceState(null, "", "#onboarding");
    show("onboarding");
    status("editing variant " + (index + 1) + " of " + id.slice(0, 8) + " — Save writes the arm, not the live copy");
    $("reset").classList.add("hidden");
    render(true);
  }

  // ── The shell ──────────────────────────────────────────────────────────────────────────────
  //
  // One view at a time, chosen by the hash. A view fetches its own data the first time it is
  // opened and says so in its own box: loading, or an error with a way to try again. Nothing on
  // this side of the session check can produce the gate or the denied card, so a 500 from one
  // endpoint is a message in one view and every other view still works.

  var VIEWS = {
    numbers: { title: "Numbers", load: loadMetrics, kpis: true },
    experiments: { title: "Experiments", load: loadExperiments },
    pushes: { title: "Pushes", load: loadPushes },
    funnel: { title: "Funnel", load: loadFunnel },
    versions: { title: "Versions", load: loadVersions },
    campaigns: { title: "Campaigns", load: loadCampaigns },
    "promo-codes": { title: "Promo codes", load: loadPromoCodes },
    referrals: { title: "Referrals", load: loadReferrals },
    accounts: { title: "Accounts", load: function () { loadComposerTemplates(); usersCursor = null; return loadUsers(false); } },
    onboarding: { title: "Onboarding copy", load: function () { return loadOnboarding(); } },
    // The shell already read the templates to count what needs review, so the first open draws
    // from that answer instead of asking twice.
    templates: { title: "Push templates", load: function () { return (push ? Promise.resolve(renderPush()) : loadPush()).then(loadCopy); } },
    prompts: { title: "System prompts", load: loadPrompts },
    food: { title: "Food database", load: function () { return Promise.all([loadSwitches(), loadValues()]); } },
    recognitions: { title: "Recognition", load: loadRecognitions }
  };

  // view id -> "loading" | "ready". Absent: never opened, failed, or stale and due a read.
  var state = {};
  var viewId = "numbers";

  // kpis: the view opens on KPI cards (Numbers), so its skeleton draws them above the rows.
  function skeleton(kpis) {
    var wrap = document.createElement("div");
    wrap.className = "nv";
    if (kpis) {
      var cards = document.createElement("div");
      cards.className = "akpi";
      for (var k = 0; k < 4; k++) {
        var card = document.createElement("div");
        card.appendChild(document.createElement("i"));
        card.appendChild(document.createElement("i"));
        cards.appendChild(card);
      }
      wrap.appendChild(cards);
    }
    var box = document.createElement("div");
    box.className = "sk";
    for (var r = 0; r < 7; r++) {
      var row = document.createElement("div");
      row.className = "sk-row";
      for (var c = 0; c < 4; c++) row.appendChild(document.createElement("i"));
      box.appendChild(row);
    }
    wrap.appendChild(box);
    return wrap;
  }

  // One state box and the body it stands in for: loading, error with a way to try again, or the
  // body itself. The views and the account pane both draw theirs through this.
  /** The "Couldn't load … Try again" bar — the same one paintBox draws, for a pane of its own. */
  function errBar(err, what, retry) {
    var bar = document.createElement("div");
    bar.className = "aerr";
    var msg = document.createElement("span");
    msg.textContent = "Couldn't load " + what + ". "
      + (err && err.status ? "The server answered " + err.status + "."
        : err && err.message && !err.network ? "The page failed: " + err.message + "."
        : "The request did not get an answer.");
    var sp = document.createElement("span");
    sp.className = "sp";
    var again = document.createElement("button");
    again.textContent = "Try again";
    again.addEventListener("click", retry);
    bar.appendChild(msg);
    bar.appendChild(sp);
    bar.appendChild(again);
    return bar;
  }

  function paintBox(box, body, kind, err, what, retry, scope, kpis) {
    box.textContent = "";
    body.classList.toggle("hidden", kind !== "ready");
    if (kind === "loading") box.appendChild(skeleton(kpis));
    if (kind !== "error") return;
    box.appendChild(errBar(err, what, retry));
    var note = document.createElement("p");
    note.className = "muted aerr-note";
    note.textContent = scope ? "Only this part failed. The rest of the " + scope + " is unaffected." : "Only this view failed. The others load on their own.";
    box.appendChild(note);
  }

  function paint(id, kind, err) {
    paintBox($("state-" + id), $("body-" + id), kind, err, VIEWS[id].title.toLowerCase(), function () { run(id); }, false, VIEWS[id].kpis);
  }

  // ── What the model said (ieat-app#3422) ──────────────────────────────────────────────────
  //
  // The list is the recognitions in the window; a row opens the review — the photo next to the
  // model's own answer, the items the parse kept, and the meal as it stands now, including any
  // edit the user made after. The photo goes through the scoped per-meal route on the account the
  // row names, and the object URLs are revoked when the pane or the account is released.

  var recSel = null;
  var recUrls = [];

  function releaseRecPhotos() {
    recUrls.forEach(function (u) { URL.revokeObjectURL(u); });
    recUrls = [];
  }

  // The pane's own close: on a phone the list and the pane take turns, so this is also the
  // mobile "back to the list". The accounts pane's #view-back/#pane-close pair belongs to it.
  function closeRecognition() {
    recSel = null;
    releaseRecPhotos();
    $("rec-pane").classList.add("hidden");
    $("rec-split").classList.remove("open");
    Array.prototype.forEach.call($("rec-list").querySelectorAll("tbody tr"), function (tr) {
      tr.classList.remove("on");
    });
  }
  $("rec-close").addEventListener("click", closeRecognition);

  function recPhotoBytes(userId, mealId, n) {
    return fetch("/admin/api/users/" + userId + "/meals/" + mealId + "/photos/" + n, {
      headers: { authorization: "Bearer " + token }
    }).then(function (res) { return res.ok ? res.blob() : null; });
  }

  function loadRecognitions() {
    var path = "/admin/api/recognitions" + rangeQuery();
    var model = $("rec-model").value.trim();
    if (model) path += (path.indexOf("?") === -1 ? "?" : "&") + "model=" + encodeURIComponent(model);
    var cmin = $("rec-cmin").value.trim(), cmax = $("rec-cmax").value.trim();
    var sep = function () { return path.indexOf("?") === -1 ? "?" : "&"; };
    if (cmin !== "") path += sep() + "cmin=" + encodeURIComponent(cmin);
    if (cmax !== "") path += sep() + "cmax=" + encodeURIComponent(cmax);
    return api("GET", path).then(function (view) {
      var rows = view.recognitions || [];
      var body = $("rec-list").querySelector("tbody");
      body.textContent = "";
      rows.forEach(function (r) {
        var tr = document.createElement("tr");
        var cells = [
          dmon(r.createdAt) + " " + r.createdAt.slice(11, 16),
          r.userId ? r.userId.slice(0, 8) : "—",
          r.model || "—",
          r.promptKey + (r.promptVersion == null ? "" : " v" + r.promptVersion),
          r.kcal == null ? "—" : String(Math.round(r.kcal)),
          r.meal ? (r.meal.corrected ? "edited" : "logged") : "refused"
        ];
        cells.forEach(function (text, i) {
          var td = document.createElement("td");
          td.textContent = text;
          if (i === 4) td.className = "r";
          tr.appendChild(td);
        });
        if (recSel === r.id) tr.className = "on";
        tr.addEventListener("click", function () {
          recSel = r.id;
          Array.prototype.forEach.call(body.querySelectorAll("tr"), function (x) { x.classList.remove("on"); });
          tr.className = "on";
          showRecognition(r.id);
        });
        body.appendChild(tr);
      });
      $("rec-empty").classList.toggle("hidden", rows.length > 0);
    });
  }

  function recKv(parent, label, value) {
    var d = document.createElement("div");
    d.className = "kv";
    var b = document.createElement("span");
    b.textContent = label;
    var s = document.createElement("span");
    s.textContent = value == null ? "—" : String(value);
    d.appendChild(b); d.appendChild(s);
    parent.appendChild(d);
  }

  function showRecognition(id) {
    releaseRecPhotos();
    var pane = $("rec-pane");
    var box = $("rec-detail");
    box.textContent = "";
    pane.classList.remove("hidden");
    var split = $("rec-split");
    if (split) split.classList.add("open");
    api("GET", "/admin/api/recognitions/" + id).then(function (r) {
      if (recSel !== r.id) return;
      box.textContent = "";
      var card = document.createElement("div");
      card.className = "card";
      var h = document.createElement("h4");
      h.textContent = r.promptKey + (r.promptVersion == null ? "" : " v" + r.promptVersion)
        + " · " + (r.model || "no model recorded");
      card.appendChild(h);
      var meta = document.createElement("div");
      recKv(meta, "Account", r.userId);
      recKv(meta, "Analysis", r.analysisId);
      recKv(meta, "Meal", r.mealId);
      recKv(meta, "Read at", r.createdAt);
      card.appendChild(meta);
      box.appendChild(card);

      var rawCard = document.createElement("div");
      rawCard.className = "card";
      var rh = document.createElement("h4");
      rh.textContent = "The model's own answer";
      rawCard.appendChild(rh);
      var pre = document.createElement("pre");
      pre.className = "raw";
      var pretty = r.raw || "";
      try { pretty = JSON.stringify(JSON.parse(pretty), null, 2); } catch (_) {}
      pre.textContent = pretty || "The port could not hand the text over.";
      rawCard.appendChild(pre);
      box.appendChild(rawCard);

      var parsed = document.createElement("div");
      parsed.className = "card";
      var ph = document.createElement("h4");
      ph.textContent = "What the parse kept — " + (r.kcal == null ? "—" : Math.round(r.kcal)) + " kcal";
      parsed.appendChild(ph);
      (r.items || []).forEach(function (i) {
        var p = document.createElement("p");
        p.className = "muted";
        p.textContent = i.name + " — " + i.grams + " g, " + (i.kcal == null ? "—" : Math.round(i.kcal) + " kcal");
        parsed.appendChild(p);
      });
      box.appendChild(parsed);

      if (r.meal) {
        var meal = document.createElement("div");
        meal.className = "card";
        var mh = document.createElement("h4");
        mh.textContent = "What stands now — " + Math.round(r.meal.kcal) + " kcal"
          + (r.meal.corrected ? " (edited by the user)" : "");
        meal.appendChild(mh);
        var md = document.createElement("p");
        md.className = "muted";
        md.textContent = "Logged on " + r.meal.date + (r.mealId ? "" : " — the meal has since been deleted");
        meal.appendChild(md);
        (r.meal.items || []).forEach(function (i) {
          var p = document.createElement("p");
          p.className = "muted";
          p.textContent = i.name + " — " + i.grams + " g, " + (i.kcal == null ? "—" : Math.round(i.kcal) + " kcal");
          meal.appendChild(p);
        });
        box.appendChild(meal);
      } else {
        var none = document.createElement("div");
        none.className = "card";
        var np = document.createElement("p");
        np.className = "muted";
        np.textContent = "This read logged no meal — refused, or removed after.";
        none.appendChild(np);
        box.appendChild(none);
      }

      var count = r.meal ? r.meal.photos || 0 : 0;
      if (count && r.mealId && r.userId) {
        var shots = document.createElement("div");
        shots.className = "card";
        var sh = document.createElement("h4");
        sh.textContent = "What they photographed";
        shots.appendChild(sh);
        box.appendChild(shots);
        for (var n = 0; n < count; n++) {
          (function (position) {
            recPhotoBytes(r.userId, r.mealId, position).then(function (blob) {
              if (!blob) return;
              var url = URL.createObjectURL(blob);
              recUrls.push(url);
              var img = document.createElement("img");
              img.className = "shot";
              img.alt = "Photograph " + (position + 1) + " of the meal this answer produced";
              img.src = url;
              shots.appendChild(img);
            });
          })(n);
        }
      }
    }, function () {
      if (recSel !== id) return;
      box.textContent = "";
      var bad = document.createElement("div");
      bad.className = "card";
      var bp = document.createElement("p");
      bp.className = "muted";
      bp.textContent = "This read would not load.";
      var again = document.createElement("button");
      again.className = "small";
      again.textContent = "Retry";
      again.addEventListener("click", function () { showRecognition(id); });
      bad.appendChild(bp); bad.appendChild(again);
      box.appendChild(bad);
    });
  }

  // view id -> the rangeQS() it last loaded with: a ranged view opened under another window reads again.
  var loadedRange = {};

  $("rec-apply").addEventListener("click", function () { delete state.recognitions; run("recognitions"); });
  ["rec-model", "rec-cmin", "rec-cmax"].forEach(function (id) {
    $(id).addEventListener("keydown", function (e) {
      if (e.key === "Enter") { delete state.recognitions; run("recognitions"); }
    });
  });

  function run(id) {
    loadedRange[id] = rangeQS();
    state[id] = "loading";
    paint(id, "loading");
    VIEWS[id].load().then(function () {
      state[id] = "ready";
      paint(id, "ready");
    }, function (e) {
      delete state[id];
      paint(id, "error", e);
    });
  }

  function badge() {
    var n = 0;
    if (push && push.keys) n = pushCounts().need;
    var el = $("templates-badge");
    el.textContent = String(n);
    el.classList.toggle("hidden", n === 0);
  }

  function show(id) {
    if (id !== "recognitions") closeRecognition();
    viewId = id;
    Object.keys(VIEWS).forEach(function (v) { $("view-" + v).classList.toggle("hidden", v !== id); });
    $("view-title").textContent = VIEWS[id].title;
    $("lang").classList.toggle("hidden", id !== "onboarding");
    $("copy-new").classList.toggle("hidden", id !== "templates");
    document.title = "${currentBrand().name} admin — " + VIEWS[id].title;
    Array.prototype.forEach.call(document.querySelectorAll("[data-nav]"), function (a) {
      var on = a.getAttribute("data-nav") === id;
      a.classList.toggle("on", on);
      if (on) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    $("switcher").value = id;
    drawWindow(id);
    // The window carries across sections: the nav's plain #pushes gets it back, so a reload or a
    // copied link keeps it, and a view last read under another window reads again.
    writeRangeToHash();
    setHead();
    window.scrollTo(0, 0);
    if (id in RANGED && loadedRange[id] !== rangeQS()) delete state[id];
    if (!state[id]) run(id);
  }

  function route() {
    var h = location.hash.slice(1);
    var q = h.indexOf("?");
    var id = q < 0 ? h : h.slice(0, q);
    // A link may carry the window as ?from&to on the hash (#2776). It wins over whatever the
    // header held, and the view it names must read fresh: a stale "ready" would answer the old ask.
    if (q >= 0 && VIEWS[id] && id in RANGED) {
      var p = new URLSearchParams(h.slice(q + 1));
      var f = p.get("from"), t = p.get("to");
      var fd = f ? new Date(f) : null, td = t ? new Date(t) : null;
      var before = rangeQS();
      range.from = fd && !isNaN(fd.getTime()) ? fd : null;
      range.to = td && !isNaN(td.getTime()) ? td : null;
      rangeSet = true;
      if (rangeQS() !== before) rangePreset = null;   // a link names a window, not a button
      // No delete state[id]: show() already re-reads when the window it last loaded under differs,
      // and an unconditional one makes every Back/Forward re-fetch — on Accounts that throws the
      // load-more pages away (#2779).
    }
    // A nav into the onboarding view asks for the LIVE copy — the arm editor only opens from its
    // own "Edit copy" button. variantEdit surviving a nav would point the next Save at the arm.
    if (id === "onboarding" && variantEdit) {
      variantEdit = null;
      $("reset").classList.remove("hidden");
      delete state.onboarding;
    }
    show(VIEWS[id] ? id : "numbers");
  }

  window.addEventListener("hashchange", function () { if (token) route(); });
  $("switcher").addEventListener("change", function () { location.hash = $("switcher").value; });

  // Trade the /start session cookie for a bearer, then ask the one question that decides whether
  // this account is let in: the push templates, which the shell needs anyway for its badge. The
  // role check is the server's — 404 is what an account without the role gets, the same answer an
  // instance with no admin gives — and it is the ONLY way to reach the denied card.
  function enter() {
    // A POST, because SameSite=Lax withholds the cookie from a cross-site POST and that is what
    // guards it; the token comes back in the body, never in a URL.
    // redirect: "manual", and it is the difference between two very different messages. With no
    // session the route answers 303 to /start; fetch FOLLOWS that by default, gets 200 HTML back,
    // and res.ok is true — so an opaque redirect is a signed-out browser.
    return fetch("/start/session/token", { method: "POST", redirect: "manual" }).then(function (res) {
      if (res.type === "opaqueredirect" || res.status === 0 || res.status === 303) throw new Error("signed-out");
      if (!res.ok) throw new Error("signed-out");
      return res.json();
    }).then(function (body) {
      token = body.token;
      return api("GET", "/admin/api/push-templates").then(function (res) { push = res; }, function (e) {
        if (e.status === 404) throw new Error("denied");
        if (e.status === 401) throw new Error("signed-out");
        // Anything else is that view's to report when it is opened; the shell still comes up.
      });
    }).then(function () {
      badge();
      $("gate").classList.add("hidden");
      $("denied").classList.add("hidden");
      $("app").classList.remove("hidden");
      route();
    }).catch(function (e) {
      token = "";
      if (e.message === "denied") {
        $("gate").classList.add("hidden");
        $("denied").classList.remove("hidden");
        return;
      }
      var msg = $("gate-error");
      msg.textContent = e.message === "signed-out" ? "" : "Could not reach the server. Reload to try again.";
      msg.classList.toggle("hidden", !msg.textContent);
    });
  }

  $("other-account").addEventListener("click", function () {
    fetch("/start/session/signout", { method: "POST", redirect: "manual" }).catch(function () {}).then(function () {
      location.assign("/start");
    });
  });

  // Try on load: somebody arriving here from /start is already signed in, and asking them to press
  // a button to discover that is a button with no question behind it.
  enter();

  $("save").addEventListener("click", function () {
    status("saving…");
    if (variantEdit) {
      api("PUT", "/admin/api/experiments/" + encodeURIComponent(variantEdit.id) + "/variants/" + variantEdit.index,
          { content: content }).then(function () {
        variantEdit = null;
        $("reset").classList.remove("hidden");
        delete state.onboarding;
        status("variant saved");
        location.hash = "experiments";
        loadExperiments();
      }, function (e) {
        var errs = e && e.body && e.body.errors ? e.body.errors : [String(e && e.message || e)];
        var ul = $("errors").querySelector("ul");
        ul.textContent = "";
        errs.forEach(function (m) { var li = document.createElement("li"); li.textContent = m; ul.appendChild(li); });
        $("errors").classList.remove("hidden");
      });
      return;
    }
    api("PUT", atLang("/admin/api/content"), { content: content }).then(function (res) {
      content = res.content;
      showErrors(null);
      render(true);
      status("saved — version " + content.version);
      // The funnel is grouped by content version, and this just made a new one: read it again
      // the next time that view is opened.
      delete state.funnel;
    }).catch(function (e) {
      showErrors((e.body && e.body.errors) || [e.message]);
      status("not saved");
    });
  });

  $("reset").addEventListener("click", function () {
    askConfirm(
      "Restore the " + (labels[lang] || lang) + " defaults?",
      "Every word on every onboarding screen goes back to the build's text. Saved changes are lost.",
      "Restore defaults",
      function () {
        api("POST", atLang("/admin/api/content/reset"), {}).then(function (res) {
          content = res.content;
          showErrors(null);
          render(true);
          status("restored — version " + content.version);
        }).catch(function (e) { status("failed: " + e.message); });
      },
      { danger: true }
    );
  });

  $("reload").addEventListener("click", function () {
    loadOnboarding().then(function () { status("reloaded — version " + content.version); })
      .catch(function (e) { status("failed: " + e.message); });
  });

})();
</script>
</body>
</html>
`;
