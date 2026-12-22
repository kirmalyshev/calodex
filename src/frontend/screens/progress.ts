// Progress — the weight chart with its weigh-in, the goal bar, this week's bars, the streak and
// the BMI card (`#/progress`, W8 #95). The board is `product/design/pro/web/progress.html`: two
// columns at desktop width, the weight card leading the left one, stacked under 761 px.
//
// EVERY FIGURE IS THE SERVER'S. `/v1/weights` answers the merged weigh-in log filtered to the
// selected range, the overall latest weigh-in, the goal projection and the BMI (S7/S10, post-#117);
// `/v1/diary/days` answers the week's bars, the plan they are read against and the streak. Nothing
// here computes a target, a BMI or a streak, and the range the user picked is never moved for them
// (design-pro's ruling on the issue). "Log weight" opens the weigh-in inline in the weight card —
// the one place weight lives now that You's card is gone (ieat-app#1518); web has no you-weight
// screen to route to, so the inline editor is the same door it took there (eait#97's ruling).

import { weightCard } from "../../shared/progress.ts";
import { BMI_SEGMENTS, bmiTick } from "../../shared/scores.ts";
import { goalBar, WEIGHT_RANGES, weightChart, type WeightRange } from "../../shared/ui/charts.ts";
import { heightText, kgToLb, type UnitSystem } from "../../shared/ui/units.ts";
import { dateMinus, localDate, weekStart } from "../../shared/dates.ts";
import { countText, dayMonthOn, decimalNumbers, kcalNumbers, numbers, UNIT_KCAL, weekdayLetters } from "../../shared/lang.ts";
import { bmiCopy, bmiRangeLabel } from "../../shared/app/bmi-copy.ts";
import { progressCopyFor } from "../../shared/app/progress-copy.ts";
import { weighHistoryCopyFor } from "../../shared/app/weigh-history-copy.ts";
import { homeCopyFor } from "../../shared/app/home-copy.ts";
import { averageCopyFor } from "../../shared/app/average-copy.ts";
import { youCopyFor } from "../../shared/app/you-copy.ts";
import { tagx } from "../../shared/ui/kit.ts";
import type {
  AverageResponse, DaysResponse, PlanProjection, ProfileResponse, WeightChanges, WeightsResponse,
} from "@eait/shared";
import { api, getMilestones, Unauthenticated } from "../api.ts";
import { earnedCount, streakCard } from "./milestones.ts";
import { fillCopy as fill } from "../copy.ts";
import { averageBarsSvg, energyBarsSvg } from "../../shared/ui/kit.ts";
import { bmiBarEl, kitEl, weekBarsEl, weightChartEl } from "../kit.ts";
import {
  clear, dayPickerButton, el, forgetProfile, lang, refusalWords, render, type Frame,
} from "../shell.ts";
import { openWeighIn } from "../weigh.ts";

export async function progressScreen(frame: Frame): Promise<HTMLElement> {
  const me = frame.me;
  const copy = progressCopyFor(lang);
  const you = youCopyFor(lang);
  const bmi = bmiCopy(lang);
  const units: UnitSystem = me?.profile.units ?? "metric";
  const n = numbers(lang);
  const letters = weekdayLetters(lang);

  /** A kg figure the way this account reads it — converted at display, never written back. */
  const wnum = (kg: number): string => n(units === "imperial" ? kgToLb(kg) : kg);
  const zone = me?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const fmtDate = (d: string): string => dayMonthOn(lang, d, localDate(zone));
  const monday = weekStart(localDate(zone));
  const sunday = dateMinus(monday, -6);

  const wrap = el("section", "");
  // One h1 per page, and the boards draw no centred title on web — clipped, for the landmark.
  wrap.append(el("h1", "visually-hidden", copy.title));
  const cols = el("div", "prog");
  const leftCol = el("div", "wcol");
  const rightCol = el("div", "wcol");
  cols.append(leftCol, rightCol);
  wrap.append(cols);

  // ── The weight card ── the segmented range stays where the user left it; only the body redraws.
  let range: WeightRange = "90D";
  const wCard = el("div", "card rise rc-0");
  const wHead = el("div", "row between");
  wHead.append(el("span", "lab", copy.weightLabel));
  const seg = el("div", "seg");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", copy.weightLabel);
  const segBtns = new Map<WeightRange, HTMLButtonElement>();
  // A failed range refetch keeps the card that is already drawn and names the refusal under it,
  // the way a chat line's notice does — never a silent stale figure. A dead session re-renders
  // into the sign-in screen, as `render()`'s own boundary does.
  const wNotice = el("p", "notice");
  wNotice.setAttribute("role", "alert");
  wNotice.hidden = true;
  for (const r of WEIGHT_RANGES) {
    const b = el("button", r === range ? "on" : "", copy.ranges[r]) as HTMLButtonElement;
    b.type = "button";
    b.setAttribute("aria-pressed", String(r === range));
    b.addEventListener("click", () => {
      if (r === range) return;
      range = r;
      void drawWeights().catch(async (err: unknown) => {
        console.error(err);
        if (err instanceof Unauthenticated) { await render(); return; }
        wNotice.textContent = refusalWords(err);
        wNotice.hidden = false;
      });
    });
    seg.append(b);
    segBtns.set(r, b);
  }
  wHead.append(seg);
  const wBody = el("div", "");
  wCard.append(wHead, wBody, wNotice);

  // The weigh-in is a PANEL now (web/you-weight.html, eait#474): every state keeps a door — the
  // trend's plain "Log weight", the empties' invitations — and all of them open the same one,
  // which PATCHes `weight_kg` itself and hands the saved profile back for the redraw.
  const logEntry = (text: string): HTMLElement => {
    const b = el("button", "plink", text) as HTMLButtonElement;
    b.type = "button";
    b.addEventListener("click", () => {
      if (me === null) return;
      openWeighIn(me, () => {
        // A saved weigh-in moves the chart, the projection and the BMI alike — `render()` answers
        // all of it with fresh reads rather than the panel pretending at them.
        forgetProfile();
        void render();
      });
    });
    return b;
  };

  /**
   * The big figure: `{n}` in the display weight, and the card's own tail keys for the quieter
   * half — `weightNowTail` (just the unit) or `weightLatestTail` (unit · date). Split keys, so
   * no template is ever cut at a placeholder here.
   */
  const weightFigure = (kg: number, tail: string): HTMLElement => {
    const row = el("div", "wnum");
    row.append(el("b", "d d28 num", wnum(kg)), el("span", "uw", ` ${tail}`));
    return row;
  };
  const dashFigure = (): HTMLElement => {
    const row = el("div", "wnum");
    row.append(el("b", "d d28 num", "—"));
    return row;
  };

  const emptyFrame = (): Element =>
    weightChartEl([], { aria: copy.weightChartName, first: "", last: "", from: "", to: "" });

  const fillWeight = (w: WeightsResponse): void => {
    clear(wBody);
    const state = weightCard(w.weights, w.latest);
    const points = w.weights.map((e) => ({ t: Date.parse(`${e.date}T00:00:00Z`), kg: e.kg }));

    if (state.kind === "empty") {
      wBody.append(dashFigure(), emptyFrame(), logEntry(copy.weightEmpty));
      return;
    }
    if (state.kind === "none-in-range") {
      wBody.append(
        weightFigure(state.latest.kg, fill(copy.weightLatestTail[units], { date: fmtDate(state.latest.date) })),
        emptyFrame(),
        el("p", "wempty", copy.weightNone[range]),
        logEntry(copy.weightEmpty),
      );
      return;
    }
    // `one` and `trend` both show the newest weigh-in — the range ends today, so its last point is
    // the log's latest, and a single point draws alone with its value and date, no invented second.
    wBody.append(weightFigure(w.latest!.kg, copy.weightNowTail[units]));
    const shown = state.kind === "one" ? [state.point] : state.points;
    const first = shown[0]!, last = shown.at(-1)!;
    // The end labels name the TREND's endpoints, not the raw readings they once did — a label at
    // the line's end quotes the value the line ends at (#1114). The figure above stays `latest`.
    const trend = weightChart(points);
    wBody.append(weightChartEl(points, {
      aria: copy.weightChartName,
      first: trend.firstValue === null ? "" : wnum(trend.firstValue),
      last: state.kind === "trend" && trend.lastValue !== null ? wnum(trend.lastValue) : "",
      from: fmtDate(first.date),
      to: state.kind === "trend" ? fmtDate(last.date) : "",
    }));
    // The door the You card's header held: a plain "Log weight" on the trend, the one-dot
    // card's invitation on `one`.
    wBody.append(logEntry(state.kind === "one" ? copy.weightOneMore : you.logWeight));
  };

  let wSeq = 0;
  const drawWeights = async (): Promise<WeightsResponse> => {
    const mine = ++wSeq;
    const w = await api<WeightsResponse>(`/weights?range=${range}`);
    if (mine !== wSeq) return w;
    wNotice.hidden = true;
    for (const [r, b] of segBtns) {
      b.classList.toggle("on", r === range);
      b.setAttribute("aria-pressed", String(r === range));
    }
    fillWeight(w);
    return w;
  };

  // ── The goal bar — the server's projection, or no card where no honest one exists. ──
  const goalCardEl = (p: PlanProjection): HTMLElement => {
    const bar = goalBar(p.startKg, p.currentKg, p.targetKg);
    const card = el("div", "card rise rc-1");
    const head = el("div", "row between");
    head.append(
      el("b", "num gline", fill(copy.goalLine[units], { from: wnum(p.startKg), to: wnum(p.targetKg) })),
      el("span", "est", p.beyondHorizon ? copy.goalEstimateFar : fill(copy.goalEstimate, { month: p.month })),
    );
    const barEl = el("progress", "gbar") as HTMLProgressElement;
    barEl.max = 1;
    barEl.value = bar.share;
    barEl.setAttribute("aria-label", fill(copy.goalLine[units], {
      from: wnum(p.startKg), to: wnum(p.targetKg),
    }));
    // done runs the direction the plan points — "kg up" for a gain, "kg down" for a lose.
    const doneTpl = p.targetKg >= p.startKg ? copy.goalUp : copy.goalDown;
    const under = el("div", "row between t12 m num");
    under.append(
      el("span", "", fill(doneTpl[units], { n: wnum(bar.doneKg) })),
      el("span", "", fill(copy.goalToGo[units], { n: wnum(bar.toGoKg) })),
    );
    card.append(head, barEl, under);
    return card;
  };

  // ── This week — the server's seven days against its plan line. ──
  const weekCardEl = (d: DaysResponse): HTMLElement => {
    const card = el("div", "card rise rc-2");
    const head = el("div", "row between");
    head.append(el("span", "lab", copy.weekLabel));
    // The new-account board (web/progress-new): no bars yet, the plan named in the header and
    // one quiet line where the chart will be.
    if (!d.days.some((day) => day.logged)) {
      head.append(el("span", "est", fill(copy.weekPlan, { plan: kcalNumbers(lang)(d.targetKcal) })));
      card.append(head, el("p", "t13 m wempty", homeCopyFor(lang).nothingLogged));
      return card;
    }
    const bars = weekBarsEl(d.days.map((day) => day.logged ? day.calories : null), d.targetKcal, {
      todayIndex: d.days.findIndex((day) => day.when === "today"),
      letters,
      planLabel: kcalNumbers(lang)(d.targetKcal),
    });
    bars.setAttribute("aria-label", fill(copy.weekPlan, { plan: kcalNumbers(lang)(d.targetKcal) }));
    const chart = el("div", "wchart");
    chart.append(bars);
    card.append(head, chart);
    return card;
  };

  // ── The daily average (#893) — the days WITH meals, stacked, a week at a time. ──
  const ac = averageCopyFor(lang);
  const kn = kcalNumbers(lang);
  const swatch = (color: string, text: string): HTMLElement => {
    const k = el("span", "row");
    const i = el("i", "");
    i.style.background = color;
    k.append(i, document.createTextNode(text));
    return k;
  };
  const avgCardEl = (first: AverageResponse): HTMLElement => {
    const card = el("div", "card rise rc-5");
    const head = el("div", "row between");
    head.append(el("span", "lab", ac.title));
    const seg = el("div", "seg");
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", ac.title);
    const names = [ac.thisWeek, ac.lastWeek, ac.twoWeeksAgo, ac.threeWeeksAgo];
    const btns = names.map((label, w) => {
      const b = el("button", w === 0 ? "on" : "", label) as HTMLButtonElement;
      b.type = "button";
      b.setAttribute("aria-pressed", String(w === 0));
      seg.append(b);
      return b;
    });
    const body = el("div", "");
    const notice = el("p", "notice");
    notice.setAttribute("role", "alert");
    notice.hidden = true;
    const draw = (a: AverageResponse): void => {
      clear(body);
      const fig = el("div", "wnum");
      fig.append(el("b", "d d28 num", a.average === null ? "—" : kn(a.average.kcal)), el("span", "uw", ` ${UNIT_KCAL[lang]}`));
      const chart = el("div", "wchart");
      const svg = kitEl(averageBarsSvg(
        a.days.map((d) => d.logged ? { kcal: d.kcal!, protein_g: d.protein_g!, carbs_g: d.carbs_g!, fat_g: d.fat_g! } : null),
        a.planKcal, { letters, planLabel: kn(a.planKcal), height: 130 },
      ));
      svg.setAttribute("aria-label", fill(ac.chartAria, { kcal: a.average === null ? "—" : kn(a.average.kcal) }));
      chart.append(svg);
      const legend = el("div", "row t12 m aglg");
      legend.append(swatch("var(--macro-protein)", ac.protein), swatch("var(--macro-carbs)", ac.carbs), swatch("var(--macro-fat)", ac.fat));
      body.append(fig, chart, legend);
    };
    let seq = 0;
    btns.forEach((b, w) => b.addEventListener("click", () => {
      if (b.classList.contains("on")) return;
      const mine = ++seq;
      void api<AverageResponse>(`/diary/average?week=${w}`).then((a) => {
        if (mine !== seq) return;
        notice.hidden = true;
        btns.forEach((x, i) => { x.classList.toggle("on", i === w); x.setAttribute("aria-pressed", String(i === w)); });
        draw(a);
      }).catch(async (err: unknown) => {
        console.error(err);
        if (err instanceof Unauthenticated) { await render(); return; }
        notice.textContent = refusalWords(err);
        notice.hidden = false;
      });
    }));
    seg.classList.add("ags");
    card.append(head, seg, body, notice);
    draw(first);
    return card;
  };

  // ── Energy (#893) — burned beside eaten, this week's daily averages. Burned is Apple Health's,
  // which a browser cannot connect: without it the card says where it lives and draws no bars. ──
  const energyCardEl = (a: AverageResponse): HTMLElement => {
    const card = el("div", "card rise rc-6");
    const head = el("div", "row between");
    head.append(el("span", "lab", ac.energy), el("span", "est", ac.energyEst));
    const e = a.energy;
    const sign = (x: number): string => (x < 0 ? `\u2212${kn(-x)}` : x > 0 ? `+${kn(x)}` : kn(0));
    const col = (label: string, value: string): HTMLElement => {
      const c = el("div", "ecol");
      c.append(el("div", "t12 m", label), el("b", "d d22 num", value));
      return c;
    };
    const cols = el("div", "row ecols");
    cols.append(
      col(ac.burned, e?.burned == null ? "—" : kn(e.burned)),
      col(ac.eaten, e === null ? "—" : kn(e.eaten)),
      col(ac.difference, e?.difference == null ? "—" : sign(e.difference)),
    );
    card.append(head, cols);
    if (e?.burned == null) {
      card.append(el("p", "t13 m eask", ac.needHealth));
      return card;
    }
    card.setAttribute("aria-label", fill(ac.energyAria, { b: kn(e.burned), e: kn(e.eaten), d: e.difference === null ? "—" : sign(e.difference) }));
    const chart = el("div", "wchart");
    chart.append(kitEl(energyBarsSvg(a.days.map((d) => d.logged ? { burned: d.burned, eaten: d.kcal! } : null), { letters })));
    const key = el("div", "row t12 m aglg");
    key.append(swatch("var(--line)", ac.burned), swatch("var(--accent)", ac.eaten));
    card.append(chart, key);
    return card;
  };

  // ── The BMI card — the server's figure, the neutral band labels, the "?" explains. ──
  const bmiCardEl = (w: WeightsResponse): HTMLElement => {
    const card = el("div", "card rise rc-4");
    const head = el("div", "row between");
    const help = el("button", "bmihelp") as HTMLButtonElement;
    help.type = "button";
    help.setAttribute("aria-label", copy.bmiHelp);
    help.setAttribute("aria-expanded", "false");
    help.setAttribute("aria-controls", "bmi-explainer");
    help.append(el("i", "ico i-help"));
    head.append(el("span", "lab", bmi.bmi), help);
    card.append(head);

    if (w.bmi === null) {
      card.append(dashFigure(), logEntry(copy.bmiEmpty));
      return card;
    }

    const value = el("div", "wnum");
    // "25.0" — a BMI is one decimal always (Kirill's direction), so the whole-number shape
    // `numbers` picks is wrong here.
    value.append(el("b", "d d28 num", decimalNumbers(lang)(w.bmi.value)));
    card.append(value);

    const on = BMI_SEGMENTS.findIndex((s) => s.id === w.bmi!.range);
    // The board's .bmi: four 8px segments and an 18px tick, pixel-true at any card width.
    card.append(bmiBarEl(
      BMI_SEGMENTS.length, on, Math.round(bmiTick(w.bmi.value, w.bmi.range) * 1000) / 10,
    ));

    const labels = el("div", "bmil");
    BMI_SEGMENTS.forEach((s, i) => {
      labels.append(el("span", i === on ? "on" : "", bmiRangeLabel(s.id, lang)));
    });
    card.append(labels);

    const explainer = el("div", "t12 m bmix", bmi.bmiExplainer);
    explainer.id = "bmi-explainer";
    explainer.hidden = true;
    help.addEventListener("click", () => {
      explainer.hidden = !explainer.hidden;
      help.setAttribute("aria-expanded", String(!explainer.hidden));
    });
    card.append(explainer);

    // "From 73.4kg and 172cm" — the weigh-in the figure was computed on, and the profile's height.
    const heightCm = me?.profile.height_cm ?? null;
    const kg = w.latest?.kg ?? me?.profile.weight_kg ?? null;
    if (heightCm !== null && kg !== null) {
      card.append(el("div", "t12 m bmis", fill(copy.bmiFrom, {
        w: fill(copy.weightNow[units], { n: wnum(kg) }),
        h: heightText(heightCm, units, lang),
      })));
    }
    return card;
  };

  // ── Weight changes and the way into every weigh-in (ieat-app#891). ──
  const wh = weighHistoryCopyFor(lang);
  const signed = (kg: number): string => {
    const shown = Math.round((units === "imperial" ? kgToLb(kg) : kg) * 10) / 10;
    return fill(wh.rowWeight[units], { n: `${shown > 0 ? "+" : shown < 0 ? "−" : ""}${decimalNumbers(lang)(Math.abs(shown))}` });
  };
  const historyLink = (): HTMLElement => {
    const a = el("a", "wih-link", `${wh.historyTitle} ›`) as HTMLAnchorElement;
    a.href = "#/progress/weigh-ins";
    return a;
  };
  const changesCardEl = (c: WeightChanges): HTMLElement => {
    const card = el("div", "card rise rc-1");
    card.append(el("span", "lab", wh.changesTitle));
    const rows: [string, number | null][] = [
      [wh.change3, c.d3], [wh.change7, c.d7], [wh.change14, c.d14], [wh.change30, c.d30], [wh.change90, c.d90], [wh.changeAll, c.all],
    ];
    for (const [label, kg] of rows) {
      const r = el("div", "row between wch");
      r.append(el("span", "", label), el("b", "num", kg === null ? "—" : signed(kg)));
      card.append(r);
    }
    return card;
  };

  // ── The draw: weights for the range, and the week the two right-hand cards read. ──
  const [w, d, avg, ms] = await Promise.all([
    api<WeightsResponse>(`/weights?range=${range}`),
    api<DaysResponse>(`/diary/days?from=${monday}&to=${sunday}`),
    api<AverageResponse>(`/diary/average?week=0`),
    getMilestones().catch(() => null),
  ]);

  // The boards' bar on every tab: the streak chip — .wnar keeps it to the wrapped ≤760 row,
  // where every narrow board draws it — and the calendar button, whose pick lands on Home's
  // diary for the day (the day is Home's).
  if (d.streak > 0) {
    const hc = homeCopyFor(lang);
    const chip = kitEl(tagx({
      icon: "streak", text: n(d.streak), aria: fill(hc.phoneStreakAria, { n: n(d.streak) }),
    })) as HTMLElement;
    chip.classList.add("wnar");
    frame.bar.append(chip);
  }
  const hcPick = homeCopyFor(lang);
  const cal = dayPickerButton({
    label: hcPick.pickDay, value: () => localDate(zone), max: () => localDate(zone),
    onPick: (picked) => { location.hash = `#/?d=${encodeURIComponent(picked)}`; },
  });
  frame.bar.append(cal.button, cal.input);

  fillWeight(w);
  leftCol.append(wCard);
  if (w.latest !== null) leftCol.append(historyLink(), changesCardEl(w.changes));
  if (w.projection !== null) leftCol.append(goalCardEl(w.projection));
  leftCol.append(avgCardEl(avg), energyCardEl(avg));
  rightCol.append(weekCardEl(d), streakCard(d, earnedCount(ms)), bmiCardEl(w));

  return wrap;
}
