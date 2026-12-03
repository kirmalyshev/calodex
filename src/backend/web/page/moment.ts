// The beat cards inside the W2 walk — `baseline` (the BMI the typed height and weight compute)
// after the weight, `prelim` (the mid-journey plan: burn vs. the number the answers produce)
// after the pace, and the three value beats (#4021): `snap`, `made_for_you`, `example`. They
// collect nothing, so they are GET pages the redirect names (`?show=`), not POST handlers of
// their own: Continue is a link back into the walk.

import {
  ROUTES, madeForYouCards, spellUnit, wholeNumbers, type ServedExample,
} from "@eait/shared";
import {
  bmi, BMI_AXIS, BMI_SEGMENTS, bmiRange, bmiRangeLabel, chatCopyFor, explainTargets, fill, kcalNumbers, numbers, UNIT_KCAL,
} from "@eait/shared";
import { currentBrand, type Lang, type OnboardingContent, type Profile } from "@eait/shared";
import { pageCopyFor } from "../copy.ts";
import { IMG_URL_DIR, ctaLink, dash, say, wtop } from "./board.ts";
import { escape, shell } from "./shell.ts";

/**
 * `baseline` — the BMI the typed height and weight compute on the WHO band bar, the band's own
 * range label under it, and the one-line "what this is" the copy carries. Computed here from the
 * profile and never stored; a profile missing either number draws the title only.
 */
function baselineCards(profile: Profile, content: OnboardingContent, lang: Lang): string {
  const b = content.beats.baseline;
  // The band boundaries stay code: they are numbers-as-labels off the WHO edges, not copy.
  const bands = chatCopyFor(lang).baseline.bands;
  const value = bmi(profile.weight_kg, profile.height_cm);
  const band = value === null ? null
    : value < 18.5 ? "under" : value < 25 ? "healthy" : value < 30 ? "over" : "obese";
  const range = value === null ? null : bmiRange(value);
  const on = range === null ? -1 : BMI_SEGMENTS.findIndex((seg) => seg.id === range);
  const at = value === null ? 0 : BMI_AXIS.at(value);
  // The figure counts up while the marker slides (1.2 s, both): the whole part through `.count`,
  // the tenth after it in this language's separator.
  const shown = value === null ? "" : numbers(lang)(value);
  const whole = value === null ? 0 : Math.trunc(value);
  const tail = shown.replace(/^\d+/, "");
  const meter = value === null ? "" :
    `<div class="card bmi-c"><div class="bmi-h"><span>${escape(b.bmi)}</span>` +
    `<b aria-label="${escape(shown)}"><span class="count" style="--to:${whole};--d:.5s;animation-duration:1.2s"></span>${escape(tail)}</b></div>` +
    `<div class="bmi-b">${BMI_SEGMENTS.map((seg, i) => `<i${i === on ? ' class="cur"' : ""}></i>`).join("")}` +
    `<span class="bmi-k" style="left:${at}%"></span></div>` +
    `<div class="bmi-l">${BMI_SEGMENTS.map((seg, i) => `<span${i === on ? ' class="cur"' : ""}>${escape(bmiRangeLabel(seg.id, lang))}</span>`).join("")}</div>` +
    `<div class="bmi-w">${escape(bands[band!])}</div></div>`;
  return `<div class="bstack">${meter}` +
    `<p class="muted-sub">${escape(b.what)}</p></div>`;
}

/**
 * `prelim` — the mid-journey plan as ONE card (board 10b), its two rows: "You burn" (the maintenance number the answers
 * produce — `basis.tdee`, rest plus the days' own activity) against "You eat" (the plan's kcal),
 * with the signed gap named as the pace. `explainTargets` is the one path a kcal target may come
 * from, so the card reads it like every other plan surface. A flat-band profile has no burn to
 * split, and draws the plan's row only.
 */
export function prelimCards(profile: Profile, content: OnboardingContent, lang: Lang): string {
  const p = content.beats.prelim;
  const { targets, basis } = explainTargets(profile, new Date());
  const kn = kcalNumbers(lang);
  const signed = (x: number): string =>
    (Math.round(x) < 0 ? "−" : Math.round(x) > 0 ? "+" : "") + kn(Math.abs(Math.round(x)));
  const row = (label: string, figure: string, eat: boolean) =>
    `<div class="plr${eat ? " eat" : ""}" role="group" aria-label="${escape(`${label} ${figure} ${p.perDay}`)}">` +
    `<span>${escape(label)}</span><b class="num">${escape(figure)}</b></div>`;
  const delta = basis.tdee === null ? 0 : Math.round(targets.kcal - basis.tdee);
  // DIRECTION (How we got there): a deficit pace is care blue, a surplus the accent, zero muted.
  const tone = delta < 0 ? "care" : delta > 0 ? "up" : "flat";
  const burn = basis.tdee === null ? "" : row(p.burn, `≈${kn(basis.tdee)}`, false) +
    `<p class="plg ${tone}">${escape(fill(p.gap, { delta: signed(delta) }))}</p>`;
  return `<div class="bstack"><div class="card plc">${burn}${row(p.eat, kn(targets.kcal), true)}` +
    `<p class="plu" aria-hidden="true">${escape(p.perDay)}</p></div></div>`;
}

/** `snap` (10c): one photo is one meal — the grain bowl, the line under it, two ticks. */
function snapCard(lang: Lang): string {
  const c = chatCopyFor(lang).snap;
  const tick = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>`;
  return `<div class="bstack"><div class="card vb-snap"><img src="${IMG_URL_DIR}/grainbowl-sq.webp" alt="${escape(c.alt)}">` +
    `<p class="vb-sub">${escape(c.sub)}</p><p>${escape(c.body)}</p>` +
    `<ul>${c.bullets.map((b) => `<li>${tick}${escape(b)}</li>`).join("")}</ul></div></div>`;
}

/** `made_for_you` (11d): a card per barrier pick, `madeForYouCards`'s, the plan's kcal set bold. */
function madeForYouHtml(profile: Profile, content: OnboardingContent, lang: Lang): string {
  const c = chatCopyFor(lang).madeForYou;
  const cards = madeForYouCards(profile, { content, lang }, new Date()).map((card) => {
    // The figure is bold inside the one sentence; the sentence stays one template.
    const now = card.kcal === undefined ? escape(card.now)
      : escape(card.now).replace(escape(card.kcal), `<b>${escape(card.kcal)}</b>`);
    return `<div class="card vb-mfy"><span class="vb-lab">${escape(c.youSaid)}</span><b>${escape(card.said)}</b><p>${now}</p></div>`;
  });
  return `<div class="bstack">${cards.join("")}</div>`;
}

/** `example` (11e): the country's example meal, every word already in `lang`, flags as verdict pills. */
function exampleCard(ex: ServedExample, lang: Lang): string {
  const c = chatCopyFor(lang).example;
  const g = spellUnit(lang, "g");
  const n = wholeNumbers(lang);
  const macro = (label: string, grams: number) => `<span>${escape(label)}<b class="num">${escape(n(grams))}${escape(g)}</b></span>`;
  return `<div class="bstack"><div class="card vb-ex"><img src="${escape(ROUTES.onboardingAsset(ex.photo))}" alt="${escape(ex.alt)}">` +
    `<b class="vb-t">${escape(ex.title)}</b>` +
    `<p class="vb-k"><b class="num">${escape(kcalNumbers(lang)(ex.kcal))}</b>${escape(UNIT_KCAL[lang])}</p>` +
    `<div class="vb-m">${macro(c.protein, ex.protein_g)}${macro(c.carbs, ex.carbs_g)}${macro(c.fat, ex.fat_g)}</div>` +
    `<ul class="vb-i">${ex.items.map((i) => `<li><span>${escape(i.name)}</span><span class="num">${escape(n(i.grams))}${escape(g)}</span><b class="num">${escape(kcalNumbers(lang)(i.kcal))}</b></li>`).join("")}</ul>` +
    `<div class="vb-f">${ex.flags.map((f) => `<span class="${f.tone}">${escape(f.label)}</span>`).join("")}</div></div>` +
    `<p class="muted-sub">${escape(c.note)}</p></div>`;
}

/** An interstitial — the two beats between the questions. GET, not POST: they collect nothing,
 *  so the Continue is a link back into the walk. */
export function interstitial(
  place: "baseline" | "prelim" | "snap" | "made_for_you" | "example",
  profile: Profile,
  content: OnboardingContent,
  lang: Lang,
  continueHref: string,
  back: string,
  order?: readonly string[],
  example?: ServedExample,
): string {
  const beats = content.beats;
  const copy = chatCopyFor(lang);
  const inner = place === "baseline" ? baselineCards(profile, content, lang)
    : place === "snap" ? snapCard(lang)
    : place === "made_for_you" ? madeForYouHtml(profile, content, lang)
    : place === "example" ? (example ? exampleCard(example, lang) : "")
    : prelimCards(profile, content, lang);
  const title = place === "snap" ? copy.snap.title
    : place === "made_for_you" ? copy.madeForYou.title
    : place === "example" ? copy.example.title
    : place === "baseline" ? beats.baseline.title
    : profile.goal === "maintain"
      ? fill(beats.prelim.keepTitle, { burn: kcalNumbers(lang)(explainTargets(profile, new Date()).basis.tdee ?? 0) })
      : beats.prelim.title;
  const body = `${wtop()}
<div class="wmain one q mom"><div class="wcol">
${dash(place, lang, { href: back, label: pageCopyFor(lang).back }, order)}
<div class="igroup">
${say([title])}
${inner}
${ctaLink(continueHref, content.ui.continueLabel)}
</div>
</div></div>`;
  return shell(currentBrand().name, body, lang, "ob");
}
