// The subscription panel's trial length is read off the plan the sold product names (#3834):
// a legacy monthly trial already running must not borrow Yearly's length now that new trials are
// Yearly-only. DOM rendering is covered by the browser suite; this guard pins the selection rule.
import { expect, test } from "bun:test";

const src = await Bun.file(new URL("../screens/you.ts", import.meta.url)).text();

test("the running trial's length comes from its own product's plan", () => {
  expect(src).toContain('const yearly = !e.productId || /year/i.test(e.productId);');
  expect(src).toContain('current.paywall?.yearly?.trialDays : current.paywall?.monthly?.trialDays');
});

// The profile editor's Diet row (calodex_app#4027): the onboarding diets as one multi-select,
// placed above "Judged against", toggled by the shared rule, saved as `diet` in the one PATCH.
test("the profile editor carries the Diet row, toggled by the shared rule", () => {
  const diet = src.indexOf('body.append(editBlock("diet"');
  expect(diet).toBeGreaterThan(-1);
  expect(diet).toBeLessThan(src.indexOf('body.append(editBlock("medical"'));
  expect(src).toContain("draft.diet = toggleDiet(draft.diet, d as Diet)");
  expect(src).toContain("patchBody.diet = [...draft.diet]");
  // Once in dirty() (enables Save), once in the save handler (builds the PATCH).
  expect(src.split('draft.diet.join(",") !== dietsOf(p.restrictions).join(",")').length - 1).toBe(2);
  // The label is the onboarding content's own Diet row (one source, admin-editable).
  expect(src).toContain("diet: ob.building.rows.diet");
  // A diet the served content does not label is neither offered nor summarised.
  expect(src).toContain('screenOptionValues("diet", lang).filter((d) => dietOpts[d])');
  expect(src).toContain("draft.diet.flatMap((d) => dietOpts[d]?.label ?? [])");
});

// The profile editor's multi-pick rows (calodex_app#4111): Diet and Judged against draw the
// kit's check disc on every option (`.opt .ck`, filled on `.sel`), as the phone board does;
// the single-pick rows (Goal, Exercise, Country) keep their accent ✓.
test("multi-pick rows draw the kit's check disc, single-pick rows keep the ✓", () => {
  expect(src).toContain('const b = el("button", `pickrow${multi ? " opt" : ""}${selected ? " sel" : ""}`)');
  expect(src).toContain('if (multi) b.append(el("span", "ck"));');
  expect(src).toContain('else if (selected) b.append(el("span", "pck", "✓"));');
  expect(src).toContain('body.append(editBlock("diet", true,');
  expect(src).toContain('body.append(editBlock("medical", true,');
  for (const id of ["goal", "activity", "country"]) expect(src).toContain(`body.append(editBlock("${id}", false,`);
});


// #4195 review: the ISO country list is too long for an unfiltered inline editor. The country
// block keeps the search inside the open row, matches the shared local+English names, keeps the
// content's own sentinel label, and scrolls its own list instead of burying the rows below.
test("the profile country editor filters the ISO list", () => {
  expect(src).toContain('countryMatches(o.value as CountryCode, lang, field.value)');
  expect(src).toContain('field.type = "search";');
  expect(src).toContain('ob.screens.find((s) => s.id === "country")?.asks.country?.placeholder');
  expect(src).toContain('screenOptions(ob, "country").other?.label');
  expect(rule(".panel .peditopts.scroll")).toContain("max-height: 280px;");
});

/** The declarations of the one rule whose selector is exactly `selector` — so a weight is pinned
 *  to the rule that draws it, not to whichever rule happens to carry the same text. */
const css = await Bun.file(new URL("../shell.css.ts", import.meta.url)).text();
const rule = (selector: string): string => {
  const at = css.split("\n").findIndex((l) => l.startsWith(`${selector} {`));
  expect(at).toBeGreaterThan(-1);
  const rest = css.split("\n").slice(at).join("\n");
  return rest.slice(selector.length + 2, rest.indexOf("}"));
};

// calodex_app#4113, #4128: every option row — the units/language picker's and an expanded editor
// block's — is the board's `.opt` weight, 500, and 600 when held; the editor's options sit 14px
// in with a hairline between them.
test("option rows carry the board's .opt weights and the editor's indent", () => {
  expect(rule(".panel button.pickrow")).toContain("font-weight: 500;");
  expect(rule(".panel button.pickrow.sel")).toContain("font-weight: 600;");
  expect(rule(".panel .peditopts")).toContain("padding-bottom: 6px;");
  expect(rule(".panel .peditopts button.pickrow")).toContain("padding: 10px 0 10px 14px; border-top: 1px solid var(--hair);");
  expect(rule(".panel .peditopts button.pickrow:first-child")).toContain("border-top: 0;");
});

// calodex_app#4128: the units/language picker's held row is `.sel` like the editor's, so it is
// drawn 600 by the same rule instead of staying 500.
test("the units/language picker marks its held row sel", () => {
  expect(src).toContain('const b = el("button", `opt pickrow${held ? " sel" : ""}`)');
});

// Profile › "Your plan": what planScreen says, with the same B2a one-scale bars and quiet muted
// Sources row as /start/plan and iOS (one product, one design).
test("the Your plan panel draws planScreen, planHowBars and the quiet Sources row", async () => {
  const plan = await Bun.file(new URL("../screens/plan.ts", import.meta.url)).text();
  expect(src).toContain("openPanel(you.planLabel)");
  expect(src).not.toContain("openBasis");
  expect(plan).toContain("planScreen(input)");
  // The panel is drawn before the network answers, then again with the profile and the weights read together.
  expect(src).toContain('const [res, weights] = await Promise.all([api<ProfileResponse>("/profile"), api<WeightsResponse>("/weights?range=all")]);');
  expect(src.indexOf("draw(heldPlanArc(me!), heldPlanArc(me!) === null);")).toBeLessThan(src.indexOf("await Promise.all([api<ProfileResponse>"));
  expect(plan).toContain("planHowBars(basis, basis.planKcal)");
  expect(plan).toContain("planPaceLine(bars.deltaKcal");
  expect(plan).toContain('src.className = "ph-src-quiet"');
  expect(rule(".panel .ph-rest-bar")).toContain("background: var(--line);");
  expect(rule(".panel .ph-act-bar")).toContain("var(--accent)");
  expect(rule(".panel .ph-eat-bar")).toContain("background: var(--accent);");
  expect(rule(".panel .ph-gap-bar")).toContain("var(--care)");
  expect(rule(".panel .ph-src-quiet")).toContain("color: var(--muted);");
  expect(rule(".panel .yp-title")).toContain("white-space: pre-line;");
});

// calodex_app#4128: the units/language picker's held row is `.sel` like the editor's, so it is
// drawn 600 by the same rule instead of staying 500.
test("the units/language picker marks its held row sel", () => {
  expect(src).toContain('const b = el("button", `opt pickrow${held ? " sel" : ""}`)');
});

// calodex_app#4128: the units/language picker's held row is `.sel` like the editor's, so it is
// drawn 600 by the same rule instead of staying 500.
test("the units/language picker marks its held row sel", () => {
  expect(src).toContain('const b = el("button", `opt pickrow${held ? " sel" : ""}`)');
});

// Profile › "Your plan": what planScreen says, with the same B2a one-scale bars and quiet muted
// Sources row as /start/plan and iOS (one product, one design).
test("the Your plan panel draws planScreen, planHowBars and the quiet Sources row", async () => {
  const plan = await Bun.file(new URL("../screens/plan.ts", import.meta.url)).text();
  expect(src).toContain("openPanel(you.planLabel)");
  expect(src).not.toContain("openBasis");
  expect(plan).toContain("planScreen(input)");
  expect(plan).toContain("planHowBars(basis, basis.planKcal)");
  expect(plan).toContain("planPaceLine(bars.deltaKcal");
  expect(plan).toContain('src.className = "ph-src-quiet"');
  expect(rule(".panel .ph-rest-bar")).toContain("background: var(--line);");
  expect(rule(".panel .ph-act-bar")).toContain("var(--accent)");
  expect(rule(".panel .ph-eat-bar")).toContain("background: var(--accent);");
  expect(rule(".panel .ph-gap-bar")).toContain("var(--care)");
  expect(rule(".panel .ph-src-quiet")).toContain("color: var(--muted);");
  expect(rule(".panel .yp-title")).toContain("white-space: pre-line;");
});

// calodex_app#4128: the units/language picker's held row is `.sel` like the editor's, so it is
// drawn 600 by the same rule instead of staying 500.
test("the units/language picker marks its held row sel", () => {
  expect(src).toContain('const b = el("button", `opt pickrow${held ? " sel" : ""}`)');
});

// calodex_app#4213: Profile › "How we got there" uses the same B2a one-scale bars and quiet muted
// Sources row as /start/plan and iOS (one product, one design) — no four-row list, no retired
// "Your days" / "Your pace" labels, and zero raw hexes in the bar CSS.
// calodex_app#4128: a single pick is a radio in a radiogroup named by its row — one held, and
// choosing another is how it changes; `aria-pressed` would promise a toggle the user cannot undo.
// A multi pick IS a toggle and keeps `aria-pressed`.
test("single picks are radios in a named radiogroup, multi picks stay toggles", () => {
  // The editor's option lines.
  expect(src).toContain('if (multi) b.setAttribute("aria-pressed", String(selected));');
  expect(src).toContain('else { b.setAttribute("role", "radio"); b.setAttribute("aria-checked", String(selected)); }');
  expect(src).toContain('if (!multi) { list.setAttribute("role", "radiogroup"); list.setAttribute("aria-label", youRowLabel(id)); }');
  // The units/language picker.
  expect(src).toContain('body.setAttribute("role", "radiogroup");');
  expect(src).toContain('body.setAttribute("aria-label", title);');
  expect(src).toContain('b.setAttribute("role", "radio");\n      b.setAttribute("aria-checked", String(held));');
  expect(src).not.toContain('b.setAttribute("aria-pressed", String(held));');
});

test("an active paid period shows access until the date without promising renewal", () => {
  const panel = src.slice(src.indexOf("function openSubscription()"));
  const paid = panel.split('else if (sub.kind === "until") {')[1]!.split("} else")[0]!;
  expect(paid).not.toContain("renewsLabelPhone");
  expect(paid).toContain("statRow(you.subscription, fill(you.subscriptionUntil, { date: dayMonthAt(lang, zone, new Date(sub.date)) }))");
});
