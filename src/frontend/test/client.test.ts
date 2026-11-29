// The web client, checked from outside it.
//
// IN `test/` RATHER THAN BESIDE THE CODE because `web/tsconfig.json` sets `types: []` on purpose —
// this workspace is the only one whose code runs in a browser, and a `Bun.file` that typechecks
// there is a `Bun.file` that ships to a page and is undefined. A bun test file beside it would have
// to undo that; `test/tsconfig.json` is the bun half, and the browser config excludes it.
//
// These cover what a file can prove. The rendering is proven by driving a real browser
// (`backend/web/browser`, `bun run web:e2e`).

import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const source = (name: string): string =>
  readFileSync(join(import.meta.dir, "..", name), "utf8");

/**
 * The same file with its comments removed.
 *
 * Every rule below is about what the CODE does, and this house comments heavily — `api.ts` explains
 * at length why the bearer is not in `localStorage`, and `shell.ts` says "text, never innerHTML". A
 * check that reads those as violations is a check that forbids explaining itself, which is how a
 * comment ends up deleted to make a test pass.
 */
const code = (name: string): string => source(name)
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .split("\n").filter((l) => !l.trimStart().startsWith("//")).join("\n");

/**
 * Every file the browser bundle is built from — since #87 that is not one `main.ts` but the shell
 * plus `screens/` (#87's split): a rule checked on one file while the code moved to another is a
 * rule that stopped holding. `server/`, `test/` and `dist/` are the OTHER halves; `.css.ts` modules
 * are strings, not markup, and the surface's own test reads them through its screen.
 */
const CLIENT_FILES = readdirSync(join(import.meta.dir, ".."), { recursive: true })
  .map(String)
  .filter((f) => f.endsWith(".ts") && !f.endsWith(".css.ts"))
  .filter((f) => !f.startsWith("server/") && !f.startsWith("test/") && !f.startsWith("dist/") && !f.startsWith("node_modules/"));

const clientCode = (): string[] => CLIENT_FILES.map(code);
const clientJoined = (): string => CLIENT_FILES.map(source).join("\n");

describe("the client speaks the contract rather than a copy of it", () => {
  it("names no response shape of its own", () => {
    // `api<{ messages: ... }>(...)` is the bug that shipped: an inline structural type for a
    // response `shared/contract.ts` already describes. It typechecks and it is a second copy —
    // which is what the root AGENTS.md forbids: "if you change an endpoint and only one side
    // breaks, you changed it in the wrong place."
    const inline = clientCode().flatMap((f) => [...f.matchAll(/api<\{([^}]*)\}>/g)].map((m: RegExpMatchArray) => m[0]));
    expect(inline).toEqual([]);
  });

  it("takes its response types from the contract", () => {
    const client = clientJoined();
    expect(client).toContain('from "@eait/shared/contract"');
    for (const t of ["ChatHistoryResponse", "DayResponse", "ProfileResponse"]) {
      expect(`${t}: ${client.includes(t)}`).toBe(`${t}: true`);
    }
  });

  it("calls the API relatively, and never the other origin by name", () => {
    // `connect-src 'self'` makes the browser enforce this, but a call written to the API's own
    // hostname would fail at runtime rather than here, and the fix that suggests itself then is
    // CORS — a door this backend does not have and must not grow.
    const api = code("api.ts");
    expect(api).toContain('fetch(`/api/v1${path}`');
    for (const f of clientCode()) {
      expect(f).not.toMatch(/https?:\/\/api\./);
    }
  });

  it("keeps the bearer out of storage", () => {
    // A token in localStorage survives the tab and is readable by any script that ever runs on this
    // origin — an origin that also serves the admin.
    const api = code("api.ts");
    expect(api).not.toContain("localStorage");
    expect(api).not.toContain("sessionStorage");
  });

  it("builds every node through the one helper, never innerHTML", () => {
    // Everything on these screens came from a server response or from a person, and the shell's CSP
    // has no 'unsafe-inline' to fall back on.
    for (const f of clientCode()) {
      expect(f).not.toContain("innerHTML");
      // No inline handler either: the shell is served under a nonce policy, which refuses `onclick=`
      // outright — so one added here is a control that silently stops working.
      expect(f).not.toMatch(/\son[a-z]+=["']/);
    }
  });
});

describe("the pages that are one template literal contain no backtick", () => {
  // FOUR TIMES IN ONE BRANCH. `admin.page.ts`, the shell, `store.pg.ts` and `admin.page.ts` again:
  // a comment written in the house style — which quotes identifiers in backticks — landed inside a
  // template literal and ended it. The failure is a TypeScript parse error a hundred lines away
  // from the edit, and every time it cost a round trip to work out.
  //
  // These files are one big literal each, so the rule is simply: no backtick anywhere between the
  // opening one and the closing one. Cheaper than remembering.
  const enclosed: Array<[string, string, RegExp]> = [
    ["backend/api/admin.page.ts", "adminPage", /=> `([\s\S]*)`;\s*$/],
    ["frontend/server/index.ts", "shell", /return `<!doctype html>([\s\S]*?)`;\n}/],
  ];

  for (const [file, what, re] of enclosed) {
    it(`${file} — the ${what} document`, () => {
      const body = re.exec(readFileSync(join(import.meta.dir, "..", "..", file), "utf8"))?.[1];
      expect(`${file}: ${body !== undefined}`).toBe(`${file}: true`);
      // `${...}` interpolation is legitimate; a bare backtick is not.
      expect(body!.includes("`")).toBe(false);
    });
  }
});

describe("the first-meal screen's served words", () => {
  it("draws the compiled copy first and lets a failed fetch change nothing", () => {
    const src = code("screens/first-meal.ts");
    expect(src.indexOf("show(first)")).toBeGreaterThan(-1);
    expect(src.indexOf("show(first)")).toBeLessThan(src.indexOf("/onboarding?lang="));
    expect(src).toContain("usableFirstMeal(res?.content?.firstMeal, fm)");
    expect(src).toMatch(/\.catch\(\(\) => \{\}\)/);
    expect(src).not.toMatch(/await api<OnboardingContentResponse>/);
  });
});

describe("the servings editor", () => {
  it("is its own panel on every meal, opened by the chip beside the title (#3677)", () => {
    const src = code("screens/meal.ts");
    expect(src).toContain("const servingsPanel = (meal: MealRecord)");
    expect(src).toContain("const chip = el(\"button\", \"svchip\")");
    expect(src).toContain("chip.addEventListener(\"click\", () => openPanel(servingsPanel(meal)))");
    expect(src).toContain("mc.servingsChipLabel");
    expect(src).toContain("MAX_LABEL_SERVINGS");
    expect(src).toContain('count.setAttribute("aria-live", "polite")');
    expect(src).toContain('sum.setAttribute("aria-live", "polite")');
    expect(src).toContain("chip.disabled = updating");
    expect(src).toContain("const stored = mealServings(meal)");
    expect(src).not.toContain("const stored = meal.label.servings");
    expect(src).not.toContain("A LABEL MEAL'S CORRECTION IS ITS SERVINGS");
  });
});

describe("the meal rename editor", () => {
  it("opens from the tappable meal title, shows Tap to Name when unnamed, and uses mealDisplayName across surfaces (#3681)", () => {
    const meal = code("screens/meal.ts");
    expect(meal).toContain("const namePanel = (meal: MealRecord)");
    expect(meal).toContain("mealDisplayName(meal)");
    expect(meal).toContain("mc.tapToName");
    expect(meal).toContain("mc.renameLabel");
    expect(meal).toContain("MAX_MEAL_NAME");
    expect(meal).toContain("titleBtn.disabled = updating");
    expect(meal).toContain("renameMeal(meal.id");
    expect(code("kit.ts")).toContain("mealTitle(meal)");
    expect(code("screens/today.ts")).toContain("mealTitle(meal)");
    expect(code("screens/chat.ts")).toContain("mealTitle(meal)");
    expect(code("shell.ts")).toContain("mealDisplayName(meal)");
  });
});

describe("the paywall's B and C steps reach the funnel (ieat-app#3719)", () => {
  it("logs paywall_try on B and paywall_offer on C, each once per show", () => {
    const src = code("screens/pay.ts");
    expect(src.match(/postPaywallStep\("paywall_try"/g)).toHaveLength(1);
    expect(src.match(/postPaywallStep\("paywall_offer"/g)).toHaveLength(1);
  });
});

describe("anonymous use and Account's optional sign-in (#3752)", () => {
  it("has no sign-in wall: a browser without a session is sent into anonymous /start onboarding", () => {
    const shell = code("shell.ts");
    expect(shell).not.toContain("function signInScreen");
    expect(shell).toContain('location.replace("/start")');
    expect(shell).not.toContain("COPY.signedOutLead");
  });

  it("makes Account's optional sign-in row reach the sign-up directly", () => {
    expect(code("screens/you.ts")).toContain('offer.href = "/start/signup"');
  });

  it("words Account's optional sign-in row as saving the diary, from the shared sign-up table", () => {
    const screen = code("screens/you.ts");
    expect(screen).toContain("signupCopyFor(lang).saveDiary");
    expect(screen).not.toContain("you.web.signInOffer");
  });

  it("draws that row as the board's accented 15px panel row", () => {
    expect(code("screens/you.ts")).toContain('el("a", "opt acc")');
    const css = code("shell.css.ts");
    expect(css).toContain(".panel .opt { padding: 13px 0; font-size: 15px; }");
    expect(css).toContain(".panel .opt.acc { color: var(--accent); font-weight: 600; }");
  });
});
