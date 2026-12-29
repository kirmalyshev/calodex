// calodex#1445: the row shows the translated name, so the add button's aria-label must say the
// same name — a screen reader hearing the English one reads a different food than the eye sees.
import { describe, expect, test } from "bun:test";

const read = (f: string) => Bun.file(new URL(`../${f}`, import.meta.url)).text();

describe("food search row's spoken name (#1445)", () => {
  test("the add button's aria-label names the name the row shows", async () => {
    const screen = await read("screens/food-search.ts");
    // One `name` binding feeds both the visible <b> and the aria-label, and it prefers the
    // account's language before falling back to the English columns and the primary name.
    expect(screen).toMatch(/const name = f\.names\[o\.lang\].*f\.name;/s);
    expect(screen).toContain('el("b", "", name)');
    expect(screen).toContain('add.setAttribute("aria-label", fill(done ? c.logged : c.log, { name }))');
    expect(screen).not.toContain("const name = f.name;");
  });
});
