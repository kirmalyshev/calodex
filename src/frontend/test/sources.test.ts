// calodex_app#4013 (App Review 1.4.1): every meal result on the web links "How we calculate", and
// that page links each published source. The browser draws it; here, the wiring a browser run
// would only catch by luck — each entry point carries the row, the route exists, and every source
// opens as a real external link.
import { describe, expect, test } from "bun:test";
import { SOURCE_TOPIC_ORDER, sourcesFor } from "../../shared/sources.ts";

const read = (f: string) => Bun.file(new URL(`../${f}`, import.meta.url)).text();

describe("How we calculate · Sources on the web (#4013)", () => {
  test("the meal sheet, the score overlay and the first verdict each carry the row", async () => {
    const meal = await read("screens/meal.ts");
    expect(meal).toContain("sheet.append(sourcesRow());");
    expect(meal).toMatch(/sc\.method\)\);\n\s*dlg\.append\(sourcesRow\(\)\);/);
    const first = await read("screens/first-meal.ts");
    expect(first).toContain("const srcRow = sourcesRow();");
    expect(first).toContain("card.append(srcRow);");
  });

  test("on the first verdict the page opens as a sheet and Back reopens the verdict, never leaving #/", async () => {
    // Leaving #/ fires first-meal's hashchange guard, which closes the verdict and skips the offer.
    const first = await read("screens/first-meal.ts");
    expect(first).toMatch(/srcRow\.addEventListener\("click", \(e\) => \{\n\s*e\.preventDefault\(\);/);
    expect(first).toContain("const reopen = (): void => openSheet(scrim, backTo);");
    expect(first).toContain("box.append(sourcesScreen(reopen));");
    expect(await read("screens/sources.ts")).toContain("if (onBack) { e.preventDefault(); onBack(); }");
  });

  test("returning from #/sources does not become the meal's origin, so Update still closes to the diary", async () => {
    expect(await read("screens/meal.ts")).toContain('if (!old.startsWith("#/meal/") && old !== "#/sources") cameFrom = old || "#/";');
  });

  test("the four scoped plan surfaces carry the row (#4185), Home's inside page 2 (#4214)", async () => {
    const today = await read("screens/today.ts");
    expect(today).toContain('p2.append(scoreHero(day), el("div", "hl"), rowsTwo, sourcesRow());');
    expect(today).toContain("dayw.append(card);");
    expect(today).not.toContain("dayw.append(card, sourcesRow());");
    expect(today).toContain('const rowsTwo = el("div", "rows rows2");');
    const css = await read("screens/today.css.ts");
    expect(css).toContain(".rows.rows2 { height: 116px; padding: 12px 20px 0; }");
    expect(css.indexOf(".rows.rows2.open { height: auto; }")).toBeGreaterThan(css.indexOf(".rows.rows2 { height: 116px; padding: 12px 20px 0; }"));
    expect(today).not.toContain("if (e.button !== 0 || day === null) return;");
    expect(today).not.toContain("if (to < 0 || to > 1 || day === null) return false;");
    const you = await read("screens/you.ts");
    expect(you).toMatch(/el\("span", "pest"[^\n]*\),\n\s*sourcesRow\(\),/);
    expect(you).toContain('optRow(sourcesCopyFor(lang).settingsEntry, "", () => { location.hash = "#/sources"; })');
  });

  test("the row opens the #/sources route, and the route is bound", async () => {
    expect(await read("shell.ts")).toContain('a.href = "#/sources";');
    expect(await read("main.ts")).toContain('screen("#/sources", () => sourcesScreen());');
  });

  test("every topic lists at least one source, and each is an external https link", async () => {
    for (const topic of SOURCE_TOPIC_ORDER) {
      expect(sourcesFor(topic).length, topic).toBeGreaterThan(0);
      for (const s of sourcesFor(topic)) expect(s.url, s.id).toStartWith("https://");
    }
    const screen = await read("screens/sources.ts");
    expect(screen).toContain('a.target = "_blank";');
    expect(screen).toContain('a.rel = "noopener";');
  });
});
