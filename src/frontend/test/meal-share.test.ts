// #3989: the web share sheet carries the same per-device Show meal name switch as the phone.
// The switch defaults off, is remembered in browser storage, and reaches the rendered-card route
// only as `name=1` when it is on.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const meal = readFileSync(resolve(ROOT, "screens/meal.ts"), "utf8");
const shell = readFileSync(resolve(ROOT, "shell.ts"), "utf8");

describe("web share-card meal-name option", () => {
  test("the share sheet offers the localized switch and remembers it on this device", () => {
    expect(meal).toContain("cardCopy.showMealName");
    expect(meal).toContain('localStorage.getItem("eait.meal-card-name")');
    expect(meal).toContain('localStorage.setItem("eait.meal-card-name", showName ? "1" : "0")');
    expect(meal).toContain('setAttribute("role", "switch")');
    expect(meal).toContain('setAttribute("aria-checked", String(showName))');
  });

  test("the choice joins the rendered-card cache key and route only when on", () => {
    expect(meal).toContain("MEAL_CARD(meal.id, format, portionBasis(meal), withName)");
    expect(meal).toContain('${format}:${portionBasis(meal)}:${withName ? "1" : "0"}');
    expect(meal).toContain("const nameAtStart = showName");
    expect(meal).toContain("showName !== nameAtStart");
    expect(shell).toContain("name?: boolean");
    expect(shell).toContain('"&name=1"');
    expect(shell).not.toContain("name=0");
  });
});

describe("web one-Share entry and fallback", () => {
  test("the menu has one Share row that opens the preview", () => {
    expect(meal).toContain('item("share", mc.phoneMenuShare, () => openPanel(cardOverlay(meal)))');
    expect(meal).not.toContain('item("share", mealCardCopyFor(lang).shareCard');
  });

  test("a failed card download degrades to the text line rather than a dead share", () => {
    expect(meal).toContain("const shareLine = (): void =>");
    expect(meal).toContain('if (mode === "text" || !cards)');
    expect(meal).toContain("}).catch(shareLine);");
    expect(meal).toContain('mode = "text"; draw();');
    expect(meal).toContain('cards ? "story" : "text"');
  });
});
