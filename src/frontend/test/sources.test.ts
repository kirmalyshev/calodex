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
    expect(await read("screens/first-meal.ts")).toContain("card.append(sourcesRow());");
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
