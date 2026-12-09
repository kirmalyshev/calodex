import { countryFlag, countryLabel, countryMatches, countrySearchNames, type CountryCode, type Lang } from "@eait/shared";
import { brandSvg } from "@eait/shared/ui/icons";
import { pageCopyFor } from "../copy.ts";
import { ctaSubmit, wtop } from "./board.ts";
import { escape, shell } from "./shell.ts";

/**
 * The country screen (board `onboarding/web/16-country.html`), drawn for W3: the ask as a
 * say-line, the search field on top, the ISO grid — flags, names, the resolved pick
 * preselected — and "Somewhere else" last, because it is a sentinel and not a region.
 *
 * The choice is a RADIO GRID plus Continue rather than one tap per option: the board draws the
 * selected state and the button that commits it, and the POST is the same `answer` the walk
 * took — one code, validated against the offered list on the server, never trusted.
 *
 * The search narrows TWO ways because it must work without the one script: CONTROL_SCRIPT's
 * `input` handler hides rows live, and without it the magnifier re-GETs the SAME form — it is the
 * first submit button, so Enter in the field takes its `formmethod="get"` and `q` travels with the
 * checked `answer` instead of dropping it (the register's rule for /start).
 */
export interface CountryView {
  /** The ask's first line — `asks.country.lines` of the content, in the account's language. */
  ask: string;
  /** The search box's placeholder, from the same content block. */
  placeholder: string;
  /** `countryOptions(lang)` — CLDR-sorted for this reader, `other` last. */
  options: readonly (CountryCode | "other")[];
  /** The resolved pick, preselected — a hint confirmed is still a hint confirmed aloud. */
  selected: CountryCode | "other" | null;
  /** The content's own label for the sentinel ("Somewhere else"). */
  otherLabel: string;
  /** The live `?q=` filter — what a no-script search typed. */
  query: string;
  error: string | null;
  /** The form's target — `/start/country`. */
  action: string;
  lang: Lang;
}

export function country(v: CountryView): string {
  const PAGE_COPY = pageCopyFor(v.lang);
  // The GET filter narrows the rendered list to the query plus `other`, which is the choice
  // that still answers when nothing matches — a filter that hid it would dead-end a real place.
  const filtered = v.query.trim() === "" ? v.options : v.options.filter((c) =>
    c === "other" || countryMatches(c, v.lang, v.query),
  );
  // The resolved pick pins to the top, checked — iOS leads the grid with the locale's country,
  // dark-ringed and ticked, ahead of the alphabetical rest. Never the sentinel: "Somewhere
  // else" stays last whether it is hinted or not.
  const options = v.selected !== null && v.selected !== "other" && filtered.includes(v.selected)
    ? [v.selected, ...filtered.filter((c) => c !== v.selected)]
    : filtered;
  // The pick may be filtered OUT of the grid; it then rides as a hidden input AFTER the radios,
  // so a row the user can see and check always wins, and the pick is never silently dropped.
  const held = v.selected !== null && !options.includes(v.selected)
    ? `<input type="hidden" name="answer" value="${escape(v.selected)}">` : "";
  const rows = options.map((c) => {
    const label = c === "other" ? v.otherLabel : countryLabel(c, v.lang);
    // The sentinel draws an ellipsis where a flag would sit — it is a region of no kind.
    const flag = c === "other" ? "…" : (countryFlag(c) ?? "");
    return `    <label class="opt"><input type="radio" name="answer" value="${escape(c)}"` +
      `${c === v.selected ? " checked" : ""}` +
      `${c === "other" ? "" : ` data-search-local="${escape(countrySearchNames(c, v.lang)[0]!)}" data-search-en="${escape(countryLabel(c, "en"))}"`}>` +
      `<span class="flag${c === "other" ? " any" : ""}">${escape(flag)}</span>` +
      `<span>${escape(label)}</span><span class="ck"></span></label>`;
  }).join("\n");

  return shell(PAGE_COPY.titleStart, `${wtop()}
<div class="wmain one pastbar"><div class="wcol">
<div class="cty">
<div class="say sayi">${brandSvg("eait", { size: 28, class: "appicon" })}<h1 class="q">${escape(v.ask)}</h1></div>
${v.error ? `<p class="notice" role="alert">${escape(v.error)}</p>` : ""}
<form method="post" action="${escape(v.action)}">
  <div class="srch"><button class="srchgo" type="submit" formmethod="get" aria-label="${escape(v.placeholder)}"><i class="ico i-search" aria-hidden="true"></i></button><input type="search" name="q" value="${escape(v.query)}" placeholder="${escape(v.placeholder)}" aria-label="${escape(v.placeholder)}"></div>
  <div class="opts">
${rows}
  </div>
  ${held}
  ${ctaSubmit(PAGE_COPY.continueLabel)}
</form>
</div>
</div></div>
`, v.lang, "ob");
}
