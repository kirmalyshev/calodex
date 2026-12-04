// The subscription panel's trial length is read off the plan the sold product names (#3834):
// a legacy monthly trial already running must not borrow Yearly's length now that new trials are
// Yearly-only. DOM rendering is covered by the browser suite; this guard pins the selection rule.
import { expect, test } from "bun:test";

const src = await Bun.file(new URL("../screens/you.ts", import.meta.url)).text();

test("the running trial's length comes from its own product's plan", () => {
  expect(src).toContain('const yearly = !e.productId || /year/i.test(e.productId);');
  expect(src).toContain('me!.paywall?.yearly?.trialDays : me!.paywall?.monthly?.trialDays');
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
  // Held is announced, not only drawn: the disc is an empty span with no name of its own.
  expect(src).toContain('if (multi) b.setAttribute("aria-pressed", String(selected));');
  expect(src).toContain('body.append(editBlock("diet", true,');
  expect(src).toContain('body.append(editBlock("medical", true,');
  for (const id of ["goal", "activity", "country"]) expect(src).toContain(`body.append(editBlock("${id}", false,`);
});

test("option rows carry the board's .opt weights: 500, held 600", async () => {
  const css = await Bun.file(new URL("../shell.css.ts", import.meta.url)).text();
  expect(css).toContain("font: inherit; font-size: 15px; font-weight: 500;");
  expect(css).toContain(".panel button.pickrow.sel { font-weight: 600; }");
});

// calodex_app#4113: an expanded editor block's options are the board's indented `.opt` rows —
// 14px in, a hairline between rows, 500 normally and 600 when held.
test("expanded profile options carry the board's indent, hairlines and weights", async () => {
  const css = await Bun.file(new URL("../shell.css.ts", import.meta.url)).text();
  expect(css).toContain(".panel .peditopts { padding-bottom: 6px; }");
  expect(css).toContain(".panel .peditopts button.pickrow { padding: 10px 0 10px 14px; border-top: 1px solid var(--hair); }");
  expect(css).toContain(".panel .peditopts button.pickrow:first-child { border-top: 0; }");
  expect(css).toContain("font: inherit; font-size: 15px; font-weight: 500;");
  expect(css).toContain(".panel button.pickrow.sel { font-weight: 600; }");
});

// calodex_app#4113: a single pick is announced as held or not held, in the editor and in the
// units/language picker — the accent ✓ is a glyph, not a state.
test("single-pick rows expose their held state", () => {
  expect(src).toContain('b.setAttribute("aria-pressed", String(selected));');
  expect(src).not.toContain('if (multi) b.setAttribute("aria-pressed", String(selected));');
  expect(src).toContain("const held = o.value === current;");
  expect(src).toContain('b.setAttribute("aria-pressed", String(held));');
});
