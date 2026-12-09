// The beat cards inside the W2 walk — `baseline` (the BMI the typed height and weight compute)
// after the weight, `prelim` (the mid-journey plan: burn vs. the number the answers produce)
// after the pace, and the three value beats (#4021): `snap`, `made_for_you`, `example`. They
// collect nothing, so they are GET pages the redirect names (`?show=`), not POST handlers of
// their own: Continue is a link back into the walk.

import {
  DEFAULT_EXAMPLE_TABLE, EXAMPLE_SEED_PHOTOS, ROUTES, madeForYouCards, snapBody, spellUnit, wholeNumbers, type ServedExample,
} from "@eait/shared";
import {
  bmi, BMI_AXIS, BMI_SEGMENTS, bmiRange, bmiRangeLabel, chatCopyFor, explainTargets, fill, kcalNumbers, numbers, UNIT_KCAL,
} from "@eait/shared";
import { currentBrand, type Lang, type OnboardingContent, type Profile, type RemovablePlace } from "@eait/shared";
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

const TICK = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5 9-10"/></svg>`;

/** `snap` (10c): one photo is one meal — the grain bowl, the line under it (`snapBody`, read from
 *  `counted_before`), two ticks. No card. */
function snapCard(profile: Profile, lang: Lang): string {
  const c = chatCopyFor(lang).snap;
  return `<div class="vb-tpl"><img src="${IMG_URL_DIR}/grainbowl-sq.webp" alt="${escape(c.alt)}">` +
    `<p class="vb-sub">${escape(c.sub)}</p><p>${escape(snapBody(profile.counted_before, lang))}</p>` +
    `<ul>${c.bullets.map((b) => `<li>${TICK}${escape(b)}</li>`).join("")}</ul></div>`;
}

/** The figure bold WHOLE inside its sentence — the number and the unit beside it, when it has one. */
function boldKcal(sentence: string, kcal: string, lang: Lang): string {
  const at = sentence.indexOf(kcal);
  if (at < 0) return sentence;
  const rest = sentence.slice(at + kcal.length);
  const unit = UNIT_KCAL[lang];
  const tail = rest.trimStart().startsWith(unit) ? rest.length - rest.trimStart().length + unit.length : 0;
  const end = at + kcal.length + tail;
  return `${sentence.slice(0, at)}<b>${sentence.slice(at, end)}</b>${sentence.slice(end)}`;
}

/** `made_for_you` (11d): a card per barrier pick, `madeForYouCards`'s, the plan's kcal set bold. */
function madeForYouHtml(profile: Profile, content: OnboardingContent, lang: Lang): string {
  const c = chatCopyFor(lang).madeForYou;
  const cards = madeForYouCards(profile, { content, lang }, new Date()).map((card) => {
    // The figure is bold inside the one sentence; the sentence stays one template.
    const now = card.kcal === undefined ? escape(card.now) : boldKcal(escape(card.now), escape(card.kcal), lang);
    return `<div class="vb-c"><div class="vb-was"><i>${escape(c.youSaid)}</i>${escape(card.said)}</div>` +
      `<div class="vb-now">${TICK}<span>${now}</span></div></div>`;
  });
  return `<div class="vb-mfy">${cards.join("")}</div>`;
}

/** `example` (11e): the country's example meal, every word already in `lang`, flags as verdict pills. */
function exampleCard(ex: ServedExample, lang: Lang): string {
  const c = chatCopyFor(lang).example;
  const g = spellUnit(lang, "g");
  const n = wholeNumbers(lang);
  const k = kcalNumbers(lang);
  // `/start` shares the web application's origin, where the API is exposed under `/api` (#393):
  // the contract path alone is the API host's spelling and the app edge never forwards it.
  const photo = `/api${ROUTES.onboardingAsset(ex.photo)}`;
  // The same fallback the phone draws (#4021): the served example's seed photo as a static
  // /start asset — the default seed when the photo is an admin upload — swapped in by CONTROL_SCRIPT.
  const fallback = `${IMG_URL_DIR}/${EXAMPLE_SEED_PHOTOS[ex.photo] ?? EXAMPLE_SEED_PHOTOS[DEFAULT_EXAMPLE_TABLE.default.photo]}`;
  const macro = (label: string, grams: number) => `<i>${escape(label)}<b class="num">${escape(n(grams))}${escape(g)}</b></i>`;
  return `<div class="vb-exw"><div class="vb-ex"><img src="${escape(photo)}" data-fallback="${escape(fallback)}" alt="${escape(ex.alt)}"><div class="vb-b">` +
    `<div class="vb-t"><span>${escape(ex.title)}</span><b class="num">${escape(k(ex.kcal))} <small>${escape(UNIT_KCAL[lang])}</small></b></div>` +
    `<div class="vb-m">${macro(c.protein, ex.protein_g)}${macro(c.carbs, ex.carbs_g)}${macro(c.fat, ex.fat_g)}</div>` +
    ex.items.map((i) => `<div class="vb-xi"><span>${escape(i.name)} <small class="num">${escape(n(i.grams))}${escape(g)}</small></span><span class="num">${escape(k(i.kcal))}</span></div>`).join("") +
    `<div class="vb-xv">${ex.flags.map((f) => `<span>${escape(f.label)}</span>`).join("")}</div></div></div>` +
    `<p class="vb-exn">${escape(c.note)}</p></div>`;
}

/** An interstitial — a beat between or after the questions (`RemovablePlace`). GET, not POST: they collect nothing,
 *  so the Continue is a link back into the walk. */
export function interstitial(
  place: RemovablePlace,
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
    : place === "snap" ? snapCard(profile, lang)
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
