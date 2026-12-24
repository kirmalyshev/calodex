// "Your plan" — the panel behind the plan card's figures, the phone's `/you/plan` in the browser.
// Words and figures are `planScreen`'s and `explainTargets`'; this file only draws them.

import type { PlanProjection, ProfileResponse } from "@eait/shared/contract";
import { planCopyFor } from "../../shared/app/plan-copy.ts";
import { sourcesCopyFor } from "../../shared/app/sources-copy.ts";
import { youCopyFor } from "../../shared/app/you-copy.ts";
import { kcalNumbers, spellUnit, UNIT_KCAL } from "../../shared/lang.ts";
import { balancedLines, heldArc, planScreen, type PlanScreen, type PlanScreenInput } from "../../shared/plan-screen.ts";
import { planHowBars, planPaceLine } from "../../shared/plan-reveal.ts";
import { ico } from "../../shared/ui/kit.ts";
import { kitEl } from "../kit.ts";
import { el } from "../shell.ts";

/** The last weights answer for this account, so the next opening draws its curve at once. */
let held: { userId: string; projection: PlanProjection | null } | null = null;
export const holdPlanArc = (userId: string, projection: PlanProjection | null): void => { held = { userId, projection }; };
export const heldPlanArc = (me: ProfileResponse): PlanProjection | null =>
  held?.userId === me.profile.user_id ? heldArc(held.projection, me.profile) : null;

export function renderPlan(body: HTMLElement, input: PlanScreenInput, src: HTMLElement, onChange: () => void): void {
  const view = planScreen(input);
  const { lang } = input;
  const you = youCopyFor(lang);

  const nodes: Node[] = [];
  // The goal line and the curve keep their places while the weights are on their way.
  if (view.waiting) nodes.push(el("b", "d d22 yp-title", "\u00a0\n\u00a0"));
  if (view.title !== null) {
    const head = el("div", "");
    head.append(el("b", "d d22 yp-title", balancedLines(view.title)));
    if (view.range !== null) head.append(el("span", "t13 m yp-range", view.range));
    nodes.push(head);
  }
  if (view.curve !== null) nodes.push(card(view.curve.heading, null, chart(view.curve, planCopyFor(lang).today)));
  if (view.waiting) nodes.push(card(input.content.plan.weightTitle, null, el("div", "yp-wait")));
  nodes.push(card(view.daily.heading, view.daily.sub, ...daily(view, input)));
  nodes.push(card(you.phone.basisTitle, null, ...how(input, src)));
  nodes.push(card(view.infoHeading, view.infoSub, ...view.info.map((r) => {
    const row = el("div", "yp-row");
    row.append(el("span", "m", r.label), " ", el("span", "", r.text));
    return row;
  })));
  nodes.push(el("span", "pest", view.floor));
  const change = el("button", "cta s", you.phone.changeAnswer) as HTMLButtonElement;
  change.type = "button";
  change.addEventListener("click", onChange);
  nodes.push(change);
  body.replaceChildren(...nodes);
}

function card(title: string, sub: string | null, ...children: Node[]): HTMLElement {
  const box = el("div", "card flat yp-card");
  box.append(el("b", "d d17", title));
  if (sub !== null) box.append(el("span", "t13 m", sub));
  box.append(...children);
  return box;
}

function daily(view: PlanScreen, { lang }: PlanScreenInput): Node[] {
  const kcal = el("div", "yp-kcal");
  const figure = el("span", "yp-figure");
  figure.append(el("b", "num", kcalNumbers(lang)(view.daily.kcal)), el("span", "t13 m", UNIT_KCAL[lang]));
  const flame = el("span", "yp-flame");
  flame.append(kitEl(`<i class="ico i-kcal" aria-hidden="true"></i>`));
  kcal.append(flame, figure);
  const macros = el("div", "yp-macros");
  for (const m of view.daily.macros) {
    const tile = el("div", "yp-macro");
    tile.append(kitEl(`<i class="ico i-${m.kind}" aria-hidden="true"></i>`), el("b", "num", m.text), el("span", "t12 m", m.label));
    macros.append(tile);
  }
  return [kcal, macros];
}

const SVG = "http://www.w3.org/2000/svg";
function mark(tag: string, attrs: Record<string, string | number>, text?: string): SVGElement {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  if (text !== undefined) node.textContent = text;
  return node;
}

function chart(curve: NonNullable<PlanScreen["curve"]>, todayLabel: string): SVGElement {
  const j = curve.journey;
  const svg = mark("svg", { viewBox: j.viewBox, class: "yp-chart", role: "img", "aria-label": curve.aria });
  svg.append(
    mark("path", { d: j.areaPath, class: "yp-area" }),
    mark("path", { d: j.linePath, class: "yp-line" }),
    mark("circle", { cx: j.start.x, cy: j.start.y, r: 6, class: "yp-start" }),
    mark("text", { x: j.start.x, y: j.start.labelY, class: "yp-label" }, curve.startLabel),
    mark("circle", { cx: j.end.x, cy: j.end.y, r: 7, class: "yp-end" }),
    mark("rect", { x: j.pill.x, y: j.pill.y, width: j.pill.width, height: j.pill.height, rx: 14, class: "yp-pill" }),
    mark("text", { x: j.pill.textX, y: j.pill.textY, "text-anchor": "middle", class: "yp-pill-text" }, curve.targetLabel),
  );
  for (const tick of j.ticks) {
    if (tick.kind === "month") svg.append(mark("line", { x1: tick.x, x2: tick.x, y1: j.tickY[0], y2: j.tickY[1], class: "yp-tick" }));
    svg.append(mark("text", {
      x: tick.x, y: j.axisY, class: `yp-axis${tick.kind === "end" ? " yp-axis-end" : ""}`,
      "text-anchor": tick.kind === "today" ? "start" : tick.kind === "end" ? "end" : "middle",
    }, tick.kind === "today" ? todayLabel : tick.label));
  }
  return svg;
}

/**
 * The one-scale bars: a thin burn bar (Rest + Activity) over the target bar and the hatched gap,
 * the weekly pace under it, then Sources. A null basis draws no breakdown rather than an invented one.
 */
function how({ basis, profile, lang }: PlanScreenInput, src: HTMLElement): Node[] {
  const bars = planHowBars(basis, basis.planKcal);
  const nodes: Node[] = [];
  if (bars !== null) {
    const planCopy = planCopyFor(lang);
    const kcalUnit = spellUnit(lang, "kcal");
    const kn = kcalNumbers(lang);
    const burnHead = el("div", "ph-burn-head");
    const burnTxt = el("span", "t12 m");
    const burnVal = el("b", "ph-ink");
    burnVal.append(el("span", "num", kn(bars.burnKcal)), ` ${kcalUnit}`);
    burnTxt.append(`${planCopy.youBurn} `, burnVal);
    burnHead.append(burnTxt);

    const segLbls = el("div", "ph-seg-lbls");
    const restLbl = el("span", "");
    restLbl.style.flex = String(bars.restKcal);
    restLbl.append(`${planCopy.rest} `, el("b", "num ph-ink", kn(bars.restKcal)));
    const actLbl = el("span", "ph-seg-r");
    actLbl.style.flex = String(bars.activityKcal);
    actLbl.append(`${planCopy.activity} `, el("b", "num ph-acc", `+${kn(bars.activityKcal)}`));
    segLbls.append(restLbl, actLbl);

    const burnTrack = el("div", "ph-burn-track");
    burnTrack.setAttribute("aria-hidden", "true");
    const restBar = el("i", "ph-rest-bar");
    restBar.style.flex = String(bars.restKcal);
    const actBar = el("i", "ph-act-bar");
    actBar.style.flex = String(bars.activityKcal);
    burnTrack.append(restBar, actBar);

    if (bars.burnShare < 1) {
      const w = `${+(bars.burnShare * 100).toFixed(2)}%`;
      segLbls.style.width = w;
      burnTrack.style.width = w;
    }

    const mainBar = el("div", "ph-main-bar");
    const eatBar = el("div", `ph-eat-bar${bars.kind === "lose" ? "" : " ph-eat-full"}${bars.kind === "gain" ? " ph-eat-gain" : ""}`);
    eatBar.style.flex = bars.kind === "lose" ? String(bars.targetKcal) : "1";
    const eatV = el("span", "ph-eat-v");
    eatV.append(el("b", "num", kn(bars.targetKcal)), el("span", "", kcalUnit));
    eatBar.append(eatV);
    mainBar.append(eatBar);
    if (bars.kind === "gain") {
      eatBar.append(el("b", "num ph-surplus", `+${kn(bars.surplusKcal)}`));
    } else if (bars.kind === "lose") {
      const gapBar = el("div", "ph-gap-bar");
      gapBar.style.flex = String(bars.gapKcal);
      gapBar.append(el("b", "num", `−${kn(bars.gapKcal)}`));
      mainBar.append(gapBar);
    }

    const visual = el("div", "ph-visual");
    visual.append(burnHead, segLbls, burnTrack, mainBar);
    const paceLine = planPaceLine(bars.deltaKcal, profile.units, lang);
    if (paceLine !== null) visual.append(el("div", `ph-pace-cap${bars.kind === "gain" ? " ph-pace-gain" : ""}`, paceLine));
    nodes.push(visual);
  }
  src.className = "ph-src-quiet";
  src.replaceChildren(el("span", "", sourcesCopyFor(lang).entry), kitEl(ico("chevron-right")));
  nodes.push(el("div", "ph-hr"), src);
  return nodes;
}
