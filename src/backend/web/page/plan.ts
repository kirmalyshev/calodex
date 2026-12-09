import {
  activityWords, fill, kcalNumbers, LANG_LABEL, LANGS_READY, PLAN_TIMELINE, planCopyFor,
  planHowBars, planJourney, planPaceLine, projectionMonth, spellUnit, weightDeltaDisplay, weightDisplay,
  sourcesCopyFor, wholeNumbers, youCopyFor,
  type FoodTargets, type GoalProjection, type Lang, type OnboardingContent, type Profile,
  type TargetBasis,
} from "@eait/shared";
import { dash, IMG_URL_DIR, wtop } from "./board.ts";
import { pageCopyFor } from "../copy.ts";
import { escape, shell } from "./shell.ts";

/** The plan reveal (#402, restyled for ieat-app#2050): the loader, the goal, the cards, Continue — every figure the engine's. */
export interface PlanView {
  /** The arm's order as served, for the dash (ieat-app#2788); absent is the default. */
  order?: readonly string[] | undefined;
  profile: Profile;
  targets: FoodTargets;
  basis: TargetBasis;
  /** `projectGoal`'s answer — null draws no journey (maintain, the flat band, no arrival). */
  projection: GoalProjection | null;
  /** `onboardingContent` — the kcal label and the macro names. */
  content: OnboardingContent;
  /** Where Continue goes — `/start/signup`. */
  next: string;
  /** Where the back arrow goes — the walk's last question, to change it. */
  back: string;
  /**
   * The language picker is drawn ONLY where there is no web application to hold the account's
   * language (#423): without one this page is the only place to change it, and dropping the
   * control would strand it.
   */
  hasWebApp: boolean;
  lang: Lang;
}

const T = PLAN_TIMELINE;
const sec = (n: number): string => `${+n.toFixed(2)}s`;

export function plan(v: PlanView): string {
  const PAGE_COPY = pageCopyFor(v.lang);
  const COPY = planCopyFor(v.lang);
  const P = v.content.plan;
  const maintain = v.profile.goal === "maintain";
  const arrives = !maintain && v.projection !== null && !v.projection.beyondHorizon;
  const left = arrives ? journeyCard(v, COPY) : "";
  const goal = goalWords(v, COPY);
  const headline = maintain
    ? fill(P.goal.maintain, { kg: weightDisplay(v.profile.weight_kg!, v.profile.units, v.lang) })
    : goal ? fill(v.profile.goal === "gain" ? P.goal.gain : P.goal.lose, goal)
    : v.content.summary.lines[0] ?? "";

  // Everything on the page plays AFTER the loader (17): one offset, added to every delay.
  return shell(PAGE_COPY.titlePlan, `${wtop()}
${loader(v, COPY, goal)}
<div class="wmain one pw"><div class="wcol">
<div class="pln rv ldg" style="--ld:${sec(LOADER_S)}">
${dash("summary", v.lang, { href: v.back, label: pageCopyFor(v.lang).back }, v.order)}
<div class="ok rise" style="--d:.05s"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></div>
<h1 class="hd rise" style="--d:.15s">${escape(headline)}</h1>
<div class="pgrid${left ? "" : " solo"}">
${left ? `<div class="pcol">${left}
${everyDayCard(v, COPY)}</div>` : ""}
<div class="pcol">
${left ? "" : everyDayCard(v, COPY)}
${infoCard(v, COPY, goal)}
${firstCard(v, COPY)}
${howGotThereCard(v, COPY)}
</div>
</div>
${v.hasWebApp ? "" : languagePicker(v.lang)}
<div class="pfoot"><a class="cta p rise" href="${escape(v.next)}" style="--d:.9s">${escape(PAGE_COPY.continueLabel)}</a></div>
</div>
</div></div>
`, v.lang, "ob");
}

/** How long the loader (17) holds the page: the ring's fill, the captions rolling under it. */
const LOADER_S = 5.5;

/** The goal's distance and month — null when the plan does not arrive (maintain, past the horizon). */
function goalWords(v: PlanView, COPY: ReturnType<typeof planCopyFor>): { kg: string; month: string } | null {
  const p = v.profile;
  if (p.goal === "maintain" || v.projection === null || v.projection.beyondHorizon) return null;
  if (p.weight_kg == null || p.target_weight_kg == null) return null;
  return {
    kg: weightDeltaDisplay(p.weight_kg, p.target_weight_kg, p.units, v.lang),
    month: projectionMonth(new Date(), v.projection.weeks, v.lang),
  };
}

/**
 * The loader (17): the ring fills 0 → 100 % over `LOADER_S` while the computed numbers roll under
 * it, then it lifts off the plan. Its reader is the plan itself — every figure is the engine's,
 * the same ones the cards below draw, and the goal reads "Your goal · −8kg by March 2027".
 * Under Reduce Motion it is not drawn at all: the plan is the resting state.
 */
function loader(v: PlanView, COPY: ReturnType<typeof planCopyFor>, goal: { kg: string; month: string } | null): string {
  const s = v.content.summary;
  const n = wholeNumbers(v.lang);
  const gram = spellUnit(v.lang, "g");
  const rows = [
    [v.content.building.rows.calories, `${kcalNumbers(v.lang)(v.targets.kcal)}${spellUnit(v.lang, "kcal")}`],
    [s.macros.protein, `${n(v.targets.protein_g)}${gram}`],
    [s.macros.carbs, `${n(v.targets.carbs_g)}${gram}`],
    [s.macros.fat, `${n(v.targets.fat_g)}${gram}`],
    ...(goal ? [[v.content.plan.loader.goal, fill(v.profile.goal === "gain" ? v.content.plan.loader.gain : v.content.plan.loader.lose, goal)]] : []),
  ];
  const caps = rows.map(([k, val]) => `<p>${escape(k!)} · <b>${escape(val!)}</b></p>`).join("");
  return `<div class="ld" aria-hidden="true" style="--t:${sec(LOADER_S)};--rows:${rows.length}">
<div class="ring"><svg viewBox="0 0 150 150"><circle class="t" cx="75" cy="75" r="65"/><circle class="f" cx="75" cy="75" r="65"/></svg>
<div class="pct"><span class="count" style="--to:100"></span><small>%</small></div></div>
<h2>${escape(v.content.building.lines[0] ?? COPY.building)}</h2>
<div class="cap"><div style="animation-timing-function:steps(${rows.length - 1},end)">${caps}</div></div>
</div>`;
}

/** Every day (18): the kcal box and the three macros, every figure the engine's. */
function everyDayCard(v: PlanView, COPY: ReturnType<typeof planCopyFor>): string {
  const summary = v.content.summary;
  const n = wholeNumbers(v.lang);
  const gram = spellUnit(v.lang, "g");
  const tile = (icon: string, figure: string, label: string) =>
    `<div><i class="ico i-${icon}"></i><b class="num">${escape(figure)}</b><span>${escape(label)}</span></div>`;
  const note = v.content.plan.changeAnytime ? `<p class="cs">${escape(v.content.plan.changeAnytime)}</p>` : "";
  return `<div class="card ed rise" style="--d:.5s"><p class="ct">${escape(v.content.plan.everyDay)}</p>${note}
<div class="kcb"><span class="tile"><i class="ico i-kcal"></i></span><div><b class="count num" style="--to:${Math.round(v.targets.kcal)};--d:.6s;animation-duration:1.2s"></b><span>${escape(spellUnit(v.lang, "kcal"))}</span></div></div>
<div class="mt">${tile("protein", `${n(v.targets.protein_g)}${gram}`, summary.macros.protein)}${tile("carbs", `${n(v.targets.carbs_g)}${gram}`, summary.macros.carbs)}${tile("fat", `${n(v.targets.fat_g)}${gram}`, summary.macros.fat)}</div>
</div>`;
}

/** Your info (18b): the answers the plan was computed from, said back. */
function infoCard(v: PlanView, COPY: ReturnType<typeof planCopyFor>, goal: { kg: string; month: string } | null): string {
  const p = v.profile;
  const n = wholeNumbers(v.lang);
  // The level in words ("No workouts"), never the option's bare count ("Activity: 0").
  const activity = p.activity ? activityWords(v.content, p.activity, v.lang) : null;
  const row = (glyph: string, label: string, value: string | null) => value === null ? "" :
    `<div class="pir"><span class="pg" aria-hidden="true">${glyph}</span><div><span>${escape(label)}:</span> ${escape(value)}</div></div>`;
  const satfat = v.targets.satfat_g;
  return `<div class="card rise" style="--d:.7s"><p class="ct">${escape(v.content.plan.infoTitle)}</p><p class="cs2">${escape(v.content.plan.basedOn)}</p><div class="pib">
${row("👤", v.content.plan.info.startWeight, p.weight_kg != null ? weightDisplay(p.weight_kg, p.units, v.lang) : null)}
${row("🚩", v.content.plan.info.goalWeight, p.goal !== "maintain" && p.target_weight_kg != null ? weightDisplay(p.target_weight_kg, p.units, v.lang) : null)}
${row("🚶", v.content.plan.info.activity, activity)}
${row("🎯", v.content.plan.info.target, goal ? fill(p.goal === "gain" ? v.content.plan.info.targetGain : v.content.plan.info.targetLose, goal) : null)}
${row("🧈", v.content.plan.satFat.asked, satfat !== undefined && satfat !== null ? fill(v.content.plan.satFat.perDay, { g: `${n(satfat)}${spellUnit(v.lang, "g")}` }) : null)}
</div></div>`;
}

/** The first step (18b): the one habit the plan opens on, carrying the day's real target. */
function firstCard(v: PlanView, COPY: ReturnType<typeof planCopyFor>): string {
  return `<div class="card rise" style="--d:.8s"><p class="ct">${escape(v.content.plan.first.title)}</p><div class="st">
<div class="sr"><span class="ti"><img src="${IMG_URL_DIR}/salmon-sq.webp" alt="" aria-hidden="true"></span>${escape(fill(v.content.plan.first.step, { kcal: kcalNumbers(v.lang)(v.targets.kcal) }))}</div>
</div></div>`;
}

/**
 * The plan page is `/start`'s settings: it is the one page somebody comes back to, and the only
 * one with anything else to change on it. It writes through `PATCH /v1/profile` like every other
 * surface — `POST /start/language` is a form handler that calls `patchProfile`, not a second
 * endpoint and not a second source of truth. There is no JavaScript on these pages, so a submit
 * button is the control; a `<select>` that saved on change would need one.
 *
 * ONLY `LANGS_READY` IS OFFERED. A language the app cannot render end to end is one whose every
 * screen would be English, and choosing it looks like a bug rather than like a missing translation.
 *
 * The OPTION LABELS are `LANG_LABEL` — each language's name in itself, never translated, because a
 * list of languages written in the one you are trying to leave is the one list you cannot read.
 */
function languagePicker(lang: Lang): string {
  const PAGE_COPY = pageCopyFor(lang);
  const options = LANGS_READY.map((code) =>
    `<option value="${escape(code)}"${code === lang ? " selected" : ""}>${escape(LANG_LABEL[code])}</option>`,
  ).join("");
  return `<h2>${escape(PAGE_COPY.languageLabel)}</h2>
<form method="post" action="/start/language">
  <select name="lang" aria-label="${escape(PAGE_COPY.languageLabel)}">${options}</select>
  <button type="submit" class="cta s">${escape(PAGE_COPY.languageSave)}</button>
</form>`;
}


/** The title and the curve with its date axis (`planJourney`); lose falls, gain rises. */
function journeyCard(v: PlanView, COPY: ReturnType<typeof planCopyFor>): string {
  const p = v.profile;
  const projection = v.projection!;
  const from = weightDisplay(p.weight_kg!, p.units, v.lang);
  const to = weightDisplay(p.target_weight_kg!, p.units, v.lang);
  const j = planJourney(p.goal === "gain" ? "gain" : "lose", new Date(), projection.weeks, v.lang, to.length);
  const aria = `${from} → ${to}`;
  const ticks = j.ticks.map((t) => {
    const label = t.kind === "today" ? COPY.today : t.label;
    const anchor = t.kind === "today" ? "" : t.kind === "end" ? ` text-anchor="end"` : ` text-anchor="middle"`;
    const x = t.kind === "end" ? j.end.x : t.x;
    const line = t.kind === "month"
      ? `<line class="fade" style="--d:${sec(t.delay)}" x1="${t.x}" x2="${t.x}" y1="${j.tickY[0]}" y2="${j.tickY[1]}" stroke="var(--line)"/>`
      : "";
    return `${line}<text class="fade ax${t.kind === "end" ? " end" : ""}" style="--d:${sec(t.delay)}" x="${x}" y="${j.axisY}"${anchor}>${escape(label)}</text>`;
  }).join("");
  return `<div class="card jc rise" style="--d:.3s">
<p class="ct">${escape(v.content.plan.weightTitle)}</p>
<div class="jg"><svg class="pgraph" viewBox="${j.viewBox}" width="100%" role="img" aria-label="${escape(aria)}">
<defs><linearGradient id="pj" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--accent);stop-opacity:.18"/><stop offset="1" style="stop-color:var(--accent);stop-opacity:0"/></linearGradient></defs>
<path d="${j.areaPath}" fill="url(#pj)" class="fade" style="--d:${sec(T.fill.delay)};animation-duration:${sec(T.fill.duration)}"/>
<path d="${j.linePath}" pathLength="1" class="ln draw1" style="--d:${sec(T.curve.delay)}"/>
<circle cx="${j.start.x}" cy="${j.start.y}" r="6" fill="var(--ink)" stroke="var(--surface)" stroke-width="2.5"/>
<text x="${j.start.x}" y="${j.start.labelY}" class="ink15">${escape(from)}</text>
<circle cx="${j.end.x}" cy="${j.end.y}" r="7" fill="var(--accent)" stroke="var(--surface)" stroke-width="3" class="pop" style="--d:${sec(T.targetDot)}"/>
<g class="rise" style="--d:${sec(T.targetPill)}"><rect x="${j.pill.x}" y="${j.pill.y}" width="${j.pill.width}" height="${j.pill.height}" rx="14" fill="var(--accent)"/><text x="${j.pill.textX}" y="${j.pill.textY}" text-anchor="middle" class="pill">${escape(to)}</text></g>
${ticks}
</svg></div>
</div>`;
}

/**
 * How we got there (B2a, calodex_app#4213): thin burn bar (Rest + Activity) directly over the hero
 * target bar and recessed hatched not-eaten gap on one shared scale, pace caption right-aligned
 * under the gap, and one quiet muted `How we calculate · Sources` link at the card bottom.
 */
function howGotThereCard(v: PlanView, COPY: ReturnType<typeof planCopyFor>): string {
  const YOU = youCopyFor(v.lang).phone;
  const bars = planHowBars(v.basis, v.basis.planKcal);
  const sourcesLink = v.hasWebApp
    ? `<div class="ph-hr"></div><a class="ph-src-quiet" href="/#/sources" target="_blank" rel="noopener"><span>${escape(sourcesCopyFor(v.lang).entry)}</span><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg></a>`
    : "";
  if (bars === null) {
    if (!v.hasWebApp) return "";
    return `<div class="card phc rise" style="--d:.85s"><div class="ph-head"><span class="ct">${escape(YOU.basisTitle)}</span></div>${sourcesLink}</div>`;
  }
  const kn = kcalNumbers(v.lang);
  const kcalUnit = spellUnit(v.lang, "kcal");
  const paceLine = planPaceLine(bars.deltaKcal, v.profile.units, v.lang);
  const burnWidth = bars.burnShare < 1 ? ` style="width:${+(bars.burnShare * 100).toFixed(2)}%"` : "";
  const mainBar = bars.kind === "lose"
    ? `<div class="ph-eat-bar" style="flex:${bars.targetKcal}"><span class="ph-eat-v"><b class="num">${escape(kn(bars.targetKcal))}</b><span>${escape(kcalUnit)}</span></span></div><div class="ph-gap-bar" style="flex:${bars.gapKcal}"><b class="num">−${escape(kn(bars.gapKcal))}</b></div>`
    : bars.kind === "gain"
    ? `<div class="ph-eat-bar ph-eat-full ph-eat-gain" style="flex:1"><span class="ph-eat-v"><b class="num">${escape(kn(bars.targetKcal))}</b><span>${escape(kcalUnit)}</span></span><b class="num ph-surplus">+${escape(kn(bars.surplusKcal))}</b></div>`
    : `<div class="ph-eat-bar ph-eat-full" style="flex:1"><span class="ph-eat-v"><b class="num">${escape(kn(bars.targetKcal))}</b><span>${escape(kcalUnit)}</span></span></div>`;
  const paceHtml = paceLine !== null
    ? `<div class="ph-pace-cap${bars.kind === "gain" ? " ph-pace-gain" : ""}">${escape(paceLine)}</div>`
    : "";
  const footCls = v.hasWebApp ? "" : " phc-nofoot";
  return `<div class="card phc${footCls} rise" style="--d:.85s">
<div class="ph-head"><span class="ct">${escape(YOU.basisTitle)}</span><span class="t12 m">${escape(COPY.youBurn)} <b class="ph-ink"><span class="num">${escape(kn(bars.burnKcal))}</span> ${escape(kcalUnit)}</b></span></div>
<div class="ph-seg-lbls"${burnWidth}><span style="flex:${bars.restKcal}">${escape(COPY.rest)} <b class="num ph-ink">${escape(kn(bars.restKcal))}</b></span><span class="ph-seg-r" style="flex:${bars.activityKcal}">${escape(COPY.activity)} <b class="num ph-acc">+${escape(kn(bars.activityKcal))}</b></span></div>
<div class="ph-burn-track"${burnWidth} aria-hidden="true"><i class="ph-rest-bar" style="flex:${bars.restKcal}"></i><i class="ph-act-bar" style="flex:${bars.activityKcal}"></i></div>
<div class="ph-main-bar">${mainBar}</div>
${paceHtml}${sourcesLink}
</div>`;
}
