// calodex_app#3840: the meal sheet keeps Correct in its footer CTA only; the ⋯ menu does not repeat it.
import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const meal = readFileSync(join(import.meta.dir, "..", "screens", "meal.ts"), "utf8");

describe("the web meal menu", () => {
  it("omits Correct and keeps the fix CTA on the sheet", () => {
    expect(meal).not.toContain('item("pencil", mc.phoneCorrect');
    expect(meal).toContain('const correct = kitEl(`<a class="cta s">${esc(mc.webCorrect)}</a>`) as HTMLAnchorElement');
  });

  it("orders the remaining rows save, photo, re-read, move, copy, report, delete", () => {
    const start = meal.indexOf("else popup.append(");
    const end = meal.indexOf("btn.addEventListener", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const menu = meal.slice(start, end);
    expect(menu).not.toContain('item("pencil", mc.phoneCorrect');
    const rows = [
      "...(saveAvailable ? [save] : [])",
      "...(leftSlots > 0 ? [addPhoto] : [])",
      "...((meal.photos ?? 0) > 0 ? [reread] : [])",
      'item("calendar-back", mc.phoneMenuMoveYesterday',
      "copyTo,",
      "report,",
      "del,",
    ].map((needle) => menu.indexOf(needle));
    for (const at of rows) expect(at).toBeGreaterThan(-1);
    for (let i = 1; i < rows.length; i += 1) expect(rows[i - 1]!).toBeLessThan(rows[i]!);
  });
});
