// The web bundle ships with no `node_modules` — `deploy/Dockerfile.web` runs `bun build` on the
// sources alone — so a value import inside `src/frontend` can only ever reach dependency-free
// modules. The one thing that must never get in is the i18n stack: `@lingui/*`, `shared/i18n.ts`,
// `shared/locales/*` — their words are written for the server and the phone, and a browser module
// that reaches them fails to resolve at image build, or silently bundles a second copy of the
// wording. Every string the browser prints therefore arrives ON the payload (`verdictInline`,
// `verdictLabels`, the stream's `line`) or out of a `Localized` table.
//
// The rule, pinned: a frontend file may VALUE-import (a) its own relative modules and (b) the
// shared modules on WEB_MODULES below; type imports are erased and free to go anywhere
// (`import type` from `@eait/shared` is the contract). Anything else — a bare package, or a shared
// module off the list — fails here, and any module the graph then reaches that imports `@lingui`
// or `i18n.ts`/`locales` fails with the whole path, so the leak is named, not just flagged.

import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const FRONTEND = resolve(import.meta.dir, "..");
const SHARED = resolve(FRONTEND, "../shared");

/** The shared modules the browser may value-import — dependency-free by construction. */
const WEB_MODULES = new Set([
  "app/",              // the per-surface Localized copy tables (shell-copy, home-copy, …)
  "ui/",               // the generated markup/tokens/icons — ui.test.ts pins their own imports
  "lang.ts",
  "brand.ts",
  "palette.ts",
  "design.ts",
  "types.ts",
  "dates.ts",
  "ticks.ts",            // a message's ticks — one table, no imports
  "chat-pin.ts",         // what the composer points at — one table, no runtime imports
  "health.ts",           // the field table and workout sums (#4960) — pure, on dates
  "health-copy.ts",      // the Health words the workout lines read — pure, on lang and health
  "workout-kinds.ts",
  "workout-copy.ts",
  "workout-format.ts",
  "workout-icons.ts",
  "meal-reminders.ts",
  "budget.ts",
  "meal-edit.ts",      // the grams→kcal rescale and the PATCH body (#188) — pure, contract+types
  "meal-portions-edit.ts", // the portions stepper's burst (#4537) — pure, contract only
  "meal-names.ts",     // what a meal is called on one line — pure
  "attempt.ts",        // what an answer to one send proves — pure
  "photo-queue.ts",    // the queue's states and its one move table (#4625) — pure
  "voice.ts",          // the composer's dictation rules (calodex_app#4104) — pure, contract only
  "meal-share.ts",     // one-line dish + kcal + macros + link share text (#3875) — pure, reads lang + meal-copy
  "meal-portions.ts",  // the portions switch's display arithmetic (#3877) — pure, types only
  "stream.ts",         // the NDJSON path only — its Lingui-fed readers live in chat-copy.ts
  "outbox.ts",
  "results.ts",
  "thread-order.ts",   // chronological placement of locally kept turns
  "thread-rows.ts",    // the chat's rows, the rule the phone draws by (calodex_app#4899) — pure
  "contract.ts",
  "entitlement.ts",    // the Subscription row's state rule (#175) — pure, reads dates.ts
  "paywall.ts",        // the exit offer's percent/price formatters (#451) — pure, reads lang.ts
  "free-analyses.ts",  // the free-analysis count both clients draw (#4622) — no imports
  "progress.ts",       // the card-state rule — pure, one contract type
  "sources.ts",        // the published sources behind a meal result (calodex_app#4013) — pure data
  "foods.ts",          // FOOD_SOURCES, the food tables those sources name — no imports
  "scores.ts",         // the BMI edges and the bar's segments (#155) — pure, reads targets.ts
  "targets.ts",        // the weigh-in panel's live plan preview and its weight band (#474) —
                       // the one copy of the arithmetic, pure (import type only)
  "restrictions.ts",   // the profile editor's medical set read (calodex_app#4020) — pure, reads targets.ts
  "health-copy.ts",    // the weigh-in's "couldn't load your weigh-ins" provenance line — a
                       // Localized table, reads health.ts + lang.ts only
  "onboarding.ts",     // the profile editor's option vocabulary and CLDR country names (#474)
  "onboarding-content.ts", // the compiled fallback when /onboarding's labels have not landed
  "onboarding-chat-copy.ts", // already in the graph through onboarding-chat.ts below
  "onboarding-chat.ts",    // the streak ask's kg per goal, `streakDelta` (#3933) — pure, but not
                           // small: it pulls in projection/targets/lang, plan-copy, onboarding-order
                           // and every language's chat copy (onboarding-chat-copy.ts)
  "milestones.ts",     // badge ids, names, criteria — pure, reads dates.ts only
  "micro-goals.ts",    // fibre/sugar/sodium goal limits (#914) — pure, types only
  "plan-screen.ts",    // what "Your plan" says, shared with the phone: pure, on the modules listed here
  "plan-reveal.ts",    // the B2a "How we got there" bar geometry and pace line (calodex_app#4213) — pure
]);

/** Where a shared module may never let the bundle reach. */
const FORBIDDEN = /(^|\/)i18n\.ts$|(^|\/)locales\//;

const walk = (dir: string, out: string[] = []): string[] => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === "node_modules" || name === "dist" || name === "server" || name === "test") continue;
    else if (name.endsWith(".ts")) out.push(p);
    else if (!name.includes(".")) walk(p, out);
  }
  return out;
};

/**
 * A file's VALUE imports: `import … from "…"` and `export … from "…"` statements minus the ones
 * marked `type` on the statement itself. `import { type X, y }` still counts — `y` is a value.
 */
const importsOf = (file: string): { spec: string; line: number }[] => {
  const src = readFileSync(file, "utf8");
  const out: { spec: string; line: number }[] = [];
  for (const m of src.matchAll(/(?:^|\n)[ \t]*(?:import|export)[ \t]+([^;]*?)\sfrom\s+["']([^"']+)["']/g)) {
    if (/^type\b/.test(m[1]!.trim())) continue;
    const line = src.slice(0, m.index).split("\n").length;
    out.push({ spec: m[2]!, line });
  }
  // Side-effect imports (`import "./x.ts"`) are value imports too.
  for (const m of src.matchAll(/(?:^|\n)[ \t]*import\s+["']([^"']+)["']/g)) {
    out.push({ spec: m[1]!, line: src.slice(0, m.index).split("\n").length });
  }
  return out;
};

const asFile = (base: string, spec: string): string | null => {
  if (!spec.startsWith(".")) return null;
  const p = resolve(dirname(base), spec);
  return p.endsWith(".ts") ? p : null;
};

/**
 * The ONE package the bundle may import, and from ONE file (ieat-app#2054): PostHog's slim build
 * with no script loader, so it fetches no code of its own under the nonce policy. Anything else —
 * its full build included — is still a package nobody decided to ship.
 */
const PACKAGE_EXEMPTION = { file: "analytics.ts", spec: "posthog-js/dist/module.slim.no-external" };

describe("the browser bundle's imports", () => {
  const files = walk(FRONTEND);
  test("only the listed shared modules, and never a package", () => {
    const bad: string[] = [];
    for (const f of files) {
      for (const { spec, line } of importsOf(f)) {
        if (f === resolve(FRONTEND, PACKAGE_EXEMPTION.file) && spec === PACKAGE_EXEMPTION.spec) continue;
        if (!spec.startsWith(".")) { bad.push(`${f}:${line} imports a package: "${spec}"`); continue; }
        const target = asFile(f, spec);
        if (target === null || !target.startsWith(SHARED)) continue;
        const rel = target.slice(SHARED.length + 1);
        if (![...WEB_MODULES].some((m) => m.endsWith("/") ? rel.startsWith(m) : rel === m)) {
          bad.push(`${f}:${line} imports ../shared/${rel} — not on WEB_MODULES`);
        }
      }
    }
    expect(bad).toEqual([]);
  });

  test("nothing in the graph reaches the i18n stack", () => {
    // DFS through the modules a frontend file value-imports; every forbidden edge reports the
    // whole path so the leak names itself.
    const bad: string[] = [];
    for (const f of files) {
      const seen = new Set<string>();
      const visit = (file: string, via: string[]): void => {
        if (seen.has(file)) return;
        seen.add(file);
        for (const { spec } of importsOf(file)) {
          if (!spec.startsWith(".")) {
            if (file.startsWith(SHARED)) bad.push([...via, file, `package "${spec}"`].join(" → "));
            continue;
          }
          const target = asFile(file, spec);
          if (target === null) continue;
          if (FORBIDDEN.test(target)) { bad.push([...via, file, target].join(" → ")); continue; }
          if (target.startsWith(SHARED) || target.startsWith(FRONTEND)) visit(target, [...via, file]);
        }
      };
      visit(f, []);
    }
    expect(bad).toEqual([]);
  });
});
