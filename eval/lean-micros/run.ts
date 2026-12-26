// `run.ts` — the calodex#1363 measure: does the lean photo answer's four meal-level fields
// (satfat / fibre / sugar / sodium) land closer to a hand-built reference than the zeros `widen`
// wrote, and does grounding still improve on the model alone.
//
//   bun eval/lean-micros/run.ts --env <file> --before <main checkout> --foodref <csv> [--after .]
//                               [--n 3] [--repeat 5] [--concurrency 2] [--max-usd 5]
//
// ARMS. `before` and `after` are worktree paths — for #1363, before was a checkout of main's code
// (`widen` still writing 0 for the four), after this PR's tree. A dish runs the SAME lean call
// through both, interleaved, so a slow provider hour does not favour one arm.
//
// NUMBERS. Three micro series per dish: `before` (old lean + old grounding — the zeros baseline),
// `model` (new lean, ungrounded), `merged` (new lean + grounding against a food_ref snapshot in
// memoryStore). The reference is `micros-dishes.json` beside this file — Nutrition5k ingredient
// grams × per-100g from the hand match in `micros-ref.json`, plus listed salt grams × 387 mg.
//
// INPUTS. `--foodref` is a CSV of the `food_ref` table with the columns FOOD_REF_COLUMNS names
// (any snapshot; the run only reads it). `--env` is a dotenv file read in-process — the key lands
// on process.env, is never an argv and never printed. `--max-usd` aborts when summed `usage.cost`
// crosses it — the cap is the caller's, not the gateway's. Images are the dishes' `rgb.png`
// (`fetch-images.ts` pulls them); the dish JSONs pin each image's sha256.
//
// Run from the repo root. It writes no repo file: the report is stdout plus a JSON dump when
// `--out <file>` is given; `--dump <file>` appends one NDJSON line per call (grounded items with
// their `food` snapshots) for `report.ts` and the worst-error diagnosis.

import { resolve } from "node:path";
import { appendFileSync, writeFileSync } from "node:fs";
import { flag, loadEnv, tapUsage, percentile } from "./helpers.ts";

// ── argv ─────────────────────────────────────────────────────────────────────────────────────

const envPath = resolve(flag("env", ".env")!);
const beforeRoot = flag("before");
if (!beforeRoot) {
  console.error("[eval] --before <path to a checkout of the code being compared against> is required");
  process.exit(2);
}
const afterRoot = flag("after", ".")!;
const foodRefCsv = flag("foodref");
if (!foodRefCsv) {
  console.error("[eval] --foodref <csv> is required — a food_ref table snapshot with the named columns");
  process.exit(2);
}
const dir = flag("dir", "eval/lean-micros")!;
const limit = Number(flag("n", "0")) || 0;
const concurrency = Number(flag("concurrency", "2"));
const maxUsd = Number(flag("max-usd", "5"));
const repeat = Number(flag("repeat", "1"));
const outFile = flag("out");
/** `--dump <file>`: append one NDJSON line per call — items with their `food` snapshot, so the
 *  offline arms (all-or-nothing catalog) and the worst-error diagnosis need no second bill. */
const dumpFile = flag("dump");
/** `--only id1,id2`: restrict to named dishes — a diagnostic rerun without a full pass. */
const only = flag("only")?.split(",").map((s) => s.trim()).filter(Boolean);
const dishesFile = resolve(dir, "micros-dishes.json");

const envKeys = await loadEnv(envPath);
if (!process.env.EAIT__BACKEND__LLM_API_KEY) {
  console.error(`[eval] ${envPath} loaded ${envKeys.length} name(s) but no EAIT__BACKEND__LLM_API_KEY`);
  process.exit(2);
}

// ── the two arms ─────────────────────────────────────────────────────────────────────────────

interface Arm {
  name: string;
  ports: any;
  groundAnalysis: (deps: any, a: any, c?: string | null) => Promise<{ analysis: any; grounded: number }>;
  itemScanner: (cb: () => void) => any;
  prepareAnalysis: (a: any) => { analysis: any };
  memoryStore: () => any;
  explainTargets: (p: any) => any;
}

async function arm(name: string, root: string, fetchImpl: typeof fetch): Promise<Arm> {
  const [ports, ground, partial, analysis, store, shared] = await Promise.all([
    import(`file://${root}/src/backend/llm/openrouter.ts`),
    import(`file://${root}/src/backend/engine/ground.ts`),
    import(`file://${root}/src/backend/llm/partial.ts`),
    import(`file://${root}/src/backend/engine/analysis.ts`),
    import(`file://${root}/src/backend/store.memory.ts`),
    import(`file://${root}/src/shared/index.ts`),
  ]);
  return {
    name,
    ports: ports.openRouterPorts({
      apiKey: process.env.EAIT__BACKEND__LLM_API_KEY,
      model: "qwen/qwen3-vl-235b-a22b-instruct",
      chatModel: "x-ai/grok-4.6",
      baseUrl: "https://openrouter.ai/api/v1/chat/completions",
      timeoutMs: 90_000,
      maxTokens: 16_000,
      routeMaxTokens: 400,
      routeStallMs: 15_000,
      reasoningEffort: "off",
      providerOrder: ["parasail", "deepinfra"],
      providerSort: "throughput",
      fallbackModels: ["qwen/qwen3-vl-30b-a3b-instruct"],
      fetchImpl,
    }),
    groundAnalysis: ground.groundAnalysis,
    itemScanner: partial.itemScanner,
    prepareAnalysis: analysis.prepareAnalysis,
    memoryStore: store.memoryStore,
    explainTargets: shared.explainTargets,
  };
}

// ── the profile every photo is judged against ────────────────────────────────────────────────

const PROFILE = {
  user_id: "eval", lang: "en", goal: "lose", sex: "male", birth_year: 1990, height_cm: 183,
  weight_kg: 93, weight_measured_at: null, target_weight_kg: 92, activity: "some",
  pace: "steady", country: "US", units: "metric", struggles: [], counted_before: null,
  barriers: null, situations: null, streak_goal_days: null, milestone_celebrations: true,
  fiber_goal_g: null, sugar_goal_g: null, sodium_goal_mg: null, addback_burned: true,
  addback_rollover: true, meal_focus_offer: true,
  restrictions: [], medical_limitations: null, food_allergies: null, product_limitations: null,
  onboarded_at: "2026-01-01T00:00:00Z",
};

// ── food_ref: a CSV snapshot, into a memory store per arm ────────────────────────────────────

const FOOD_REF_COLUMNS = [
  "id", "source", "name", "name_de", "name_en", "names", "category",
  "kcal_per_100g", "protein_g_per_100g", "carbs_g_per_100g", "fat_g_per_100g",
  "satfat_g_per_100g", "fiber_g_per_100g", "sugar_g_per_100g", "sodium_mg_per_100g",
  "portions", "source_url", "attribution",
];

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let f = "", row: string[] = [], q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { f += '"'; i++; }
      else if (c === '"') q = false;
      else f += c;
      continue;
    }
    if (c === '"') { q = true; continue; }
    if (c === ",") { row.push(f); f = ""; continue; }
    if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(f); rows.push(row); row = []; f = ""; continue;
    }
    f += c;
  }
  if (f !== "" || row.length) { row.push(f); rows.push(row); }
  return rows;
}

function csvToFoodRefs(csv: string): any[] {
  const rows = parseCsv(csv);
  const header = rows.shift()!;
  const idx = Object.fromEntries(header.map((h, i) => [h, i]));
  const num = (r: string[], c: string) => { const s = r[idx[c]!]!; return s === "" ? null : Number(s); };
  return rows.filter((r) => r.length === header.length).map((r) => ({
    id: r[idx.id!]!, source: r[idx.source!]!, name: r[idx.name!]!,
    name_de: r[idx.name_de!] === "" ? null : r[idx.name_de!]!,
    name_en: r[idx.name_en!] === "" ? null : r[idx.name_en!]!,
    names: JSON.parse(r[idx.names!]! || "{}"),
    category: r[idx.category!] === "" ? null : r[idx.category!]!,
    kcal_per_100g: num(r, "kcal_per_100g"), protein_g_per_100g: num(r, "protein_g_per_100g"),
    carbs_g_per_100g: num(r, "carbs_g_per_100g"), fat_g_per_100g: num(r, "fat_g_per_100g"),
    satfat_g_per_100g: num(r, "satfat_g_per_100g"), fiber_g_per_100g: num(r, "fiber_g_per_100g"),
    sugar_g_per_100g: num(r, "sugar_g_per_100g"), sodium_mg_per_100g: num(r, "sodium_mg_per_100g"),
    nutrients: {},
    portions: JSON.parse(r[idx.portions!]! || "[]"),
    source_url: r[idx.source_url!] === "" ? null : r[idx.source_url!]!,
    attribution: JSON.parse(r[idx.attribution!]! || "[]"),
  }));
}

// ── one call ────────────────────────────────────────────────────────────────────────────────

interface Attempt {
  ok: boolean; ms: number; msFirstItem?: number | undefined; costUsd?: number | null | undefined;
  kcal?: number | undefined; protein?: number | undefined; carbs?: number | undefined; fat?: number | undefined;
  satfat?: number | undefined; fiber?: number | undefined; sugar?: number | undefined; sodium?: number | undefined;
  items?: number | undefined; error?: string | undefined;
}

async function analyze(a: Arm, imagePath: string, deps: any, targets: any, pass: number): Promise<{ raw: Attempt; merged: Attempt }> {
  const started = Date.now();
  let msFirstItem: number | undefined;
  const scan = a.itemScanner(() => { msFirstItem ??= Date.now() - started; });
  let costUsd: number | null | undefined;
  try {
    const images = [new Uint8Array(await Bun.file(imagePath).arrayBuffer())];
    const rawMeal = await a.ports.analyzePhoto(
      { images, profile: PROFILE, targets, lean: true,
        onCost: (usd: number) => { costUsd = typeof usd === "number" ? (costUsd ?? 0) + usd : costUsd ?? null; } },
      scan,
    );
    const model = a.prepareAnalysis(rawMeal).analysis;
    const grounded = await a.groundAnalysis(deps, rawMeal);
    const merged = a.prepareAnalysis(grounded.analysis).analysis;
    if (dumpFile) {
      appendFileSync(dumpFile, JSON.stringify({
        arm: a.name, pass, dish: imagePath.split("/").pop()!.replace(/\.\w+$/, ""),
        grounded: grounded.grounded,
        model: { kcal: model.kcal, protein_g: model.protein_g, carbs_g: model.carbs_g, fat_g: model.fat_g, satfat_g: model.satfat_g, fiber_g: model.fiber_g, sugar_g: model.sugar_g, sodium_mg: model.sodium_mg },
        merged: { kcal: merged.kcal, protein_g: merged.protein_g, carbs_g: merged.carbs_g, fat_g: merged.fat_g, satfat_g: merged.satfat_g, fiber_g: merged.fiber_g, sugar_g: merged.sugar_g, sodium_mg: merged.sodium_mg },
        items: grounded.analysis.items.map((i: any) => ({
          name: i.name, name_en: i.name_en, grams: i.grams, kcal: i.kcal,
          food: i.food ? { name: i.food.name, source: i.food.source, per100: i.food.per100 } : null,
        })),
      }) + "\n");
    }
    const base = { ms: Date.now() - started, msFirstItem, costUsd };
    const pick = (m: any): Attempt => ({
      ok: true, ...base,
      kcal: m.kcal, protein: m.protein_g, carbs: m.carbs_g, fat: m.fat_g,
      satfat: m.satfat_g, fiber: m.fiber_g, sugar: m.sugar_g, sodium: m.sodium_mg,
      items: m.items?.length,
    });
    return { raw: pick(model), merged: pick(merged) };
  } catch (e) {
    const fail: Attempt = { ok: false, ms: Date.now() - started, msFirstItem, costUsd, error: (e as Error).message };
    return { raw: fail, merged: fail };
  }
}

// ── run ──────────────────────────────────────────────────────────────────────────────────────

interface Dish {
  dish: string; image: string; kcal: number; protein_g: number; carbs_g: number; fat_g: number;
  satfat_g: number; fiber_g: number; sugar_g: number; sodium_mg: number;
}

const { dishes: fixture } = JSON.parse(await Bun.file(dishesFile).text()) as { dishes: Dish[] };
let dishes = limit > 0 ? fixture.slice(0, limit) : fixture;
if (only?.length) dishes = dishes.filter((d) => only.includes(d.dish));
console.log(`[eval] ${dishes.length} dish(es) x 2 arms (before=${beforeRoot} after=${resolve(afterRoot)})`);
console.log(`[eval] cap $${maxUsd}  ·  concurrency ${concurrency}\n`);

const tapBefore = tapUsage(), tapAfter = tapUsage();
const before = await arm("before", resolve(beforeRoot), tapBefore.fetchImpl);
const after = await arm("after", resolve(afterRoot), tapAfter.fetchImpl);

console.log("[eval] reading food_ref CSV…");
const foods = csvToFoodRefs(await Bun.file(resolve(foodRefCsv)).text());
const storeBefore = before.memoryStore(), storeAfter = after.memoryStore();
await storeBefore.putFoodRefs(foods);
await storeAfter.putFoodRefs(foods);
const depsBefore = { store: storeBefore }, depsAfter = { store: storeAfter };
console.log(`[eval] food_ref: ${foods.length} rows into each arm's store`);

const targetsBefore = before.explainTargets(PROFILE).targets;
const targetsAfter = after.explainTargets(PROFILE).targets;

let spent = 0;
interface Row { pass: number; dish: string; before: Attempt; model: Attempt; merged: Attempt }
const rows: Row[] = [];
for (let pass = 0; pass < repeat; pass++) {
  let next = 0;
  await Promise.all(Array.from({ length: concurrency }, async () => {
    while (next < dishes.length) {
      const d = dishes[next++]!;
      if (spent >= maxUsd) break;
      const b = await analyze(before, resolve(d.image), depsBefore, targetsBefore, pass);
      const a = await analyze(after, resolve(d.image), depsAfter, targetsAfter, pass);
      spent += (b.raw.costUsd ?? 0) + (a.raw.costUsd ?? 0);
      rows.push({ pass, dish: d.dish, before: b.merged, model: a.raw, merged: a.merged });
      console.log(
        `[eval] p${pass} ${d.dish}  before ${b.merged.ok ? "ok" : "ERR"}  after ${a.merged.ok ? "ok" : "ERR"}` +
        `  $${((b.raw.costUsd ?? 0) + (a.raw.costUsd ?? 0)).toFixed(4)}  (${(b.raw.ms / 1000).toFixed(1)}s/${(a.raw.ms / 1000).toFixed(1)}s)`,
      );
    }
  }));
  if (spent >= maxUsd) break;
}

// ── report ──────────────────────────────────────────────────────────────────────────────────

const med = (xs: number[]) => percentile(xs, 0.5) ?? 0;

console.log(`\n[eval] spent $${spent.toFixed(3)} over ${rows.length} dish(es)`);
const tokB = await tapBefore.totals(), tokA = await tapAfter.totals();
console.log(`[eval] tokens  before: ${tokB.calls} calls ${tokB.prompt}p/${tokB.completion}c  ·  after: ${tokA.calls} calls ${tokA.prompt}p/${tokA.completion}c`);
console.log(`[eval] latency p50/p90  before ${pct(rows.map(r => r.before.ms), 0.5)}/${pct(rows.map(r => r.before.ms), 0.9)}s  ·  after ${pct(rows.map(r => r.merged.ms), 0.5)}/${pct(rows.map(r => r.merged.ms), 0.9)}s  ·  first-item before ${pct(rows.map(r => r.before.msFirstItem ?? 0), 0.5)}s after ${pct(rows.map(r => r.merged.msFirstItem ?? 0), 0.5)}s`);

function pct(xs: number[], p: number) { const v = percentile(xs, p); return v === null ? "—" : (v / 1000).toFixed(1); }

const passes = [...new Set(rows.map((r) => r.pass))].sort();
const sub = (p: number) => rows.filter((r) => r.pass === p);
const NUTRIENTS: [keyof Attempt, keyof Dish, string][] = [
  ["satfat", "satfat_g", "satfat_g"],
  ["fiber", "fiber_g", "fiber_g"],
  ["sugar", "sugar_g", "sugar_g"],
  ["sodium", "sodium_mg", "sodium_mg"],
];

/** Median |err| of one nutrient over one row set — pooled when p is -1, else pass p only. */
const medErr = (get: (r: Row) => Attempt, rk: keyof Dish, k: keyof Attempt, p: number): number => {
  const set = p < 0 ? rows : sub(p);
  const e = set.map((r) => {
    const d = dishes.find((x) => x.dish === r.dish)!;
    const v = get(r)[k];
    return typeof v === "number" && get(r).ok ? Math.abs(v - (d[rk] as number)) : NaN;
  }).filter((x) => !isNaN(x));
  return med(e);
};

console.log("\nmedian |err| per nutrient — pooled over passes, then each pass's median (the spread that tells signal from noise):");
console.log("nutrient     before-zeros   model-alone    merged-base   |   per-pass medians (zeros / model / merged)");
for (const [k, rk, label] of NUTRIENTS) {
  const pooled = [medErr(r => r.before, rk, k, -1), medErr(r => r.model, rk, k, -1), medErr(r => r.merged, rk, k, -1)];
  const perPass = passes.map((p) =>
    `${medErr(r => r.before, rk, k, p).toFixed(1)}/${medErr(r => r.model, rk, k, p).toFixed(1)}/${medErr(r => r.merged, rk, k, p).toFixed(1)}`,
  ).join("  ");
  console.log(
    `${label.padEnd(12)} ${pooled[0].toFixed(1).padStart(10)} ${pooled[1].toFixed(1).padStart(13)} ${pooled[2].toFixed(1).padStart(12)}   |   ${perPass}`,
  );
}
console.log("\nmedian |err| kcal+macros — before vs merged-after:");
for (const [k, rk, label] of [["kcal", "kcal", "kcal"], ["protein", "protein_g", "protein_g"], ["carbs", "carbs_g", "carbs_g"], ["fat", "fat_g", "fat_g"]] as [keyof Attempt, keyof Dish, string][]) {
  const perPass = passes.map((p) => `${medErr(r => r.before, rk, k, p).toFixed(1)}/${medErr(r => r.merged, rk, k, p).toFixed(1)}`).join("  ");
  console.log(
    `${label.padEnd(12)} ${medErr(r => r.before, rk, k, -1).toFixed(1).padStart(10)} ${medErr(r => r.merged, rk, k, -1).toFixed(1).padStart(13)}   |   ${perPass}`,
  );
}
console.log("\nper-pass cost/latency (the same-arm spread):");
for (const p of passes) {
  const set = sub(p);
  const usd = set.reduce((s, r) => s + (r.before.costUsd ?? 0) + (r.merged.costUsd ?? 0), 0);
  console.log(
    `  p${p}: $${usd.toFixed(3)}  ·  before p50 ${pct(set.map(r => r.before.ms), 0.5)}s  ·  after p50 ${pct(set.map(r => r.merged.ms), 0.5)}s` +
    `  ·  kcal |err| before ${medErr(r => r.before, "kcal", "kcal", p).toFixed(1)} after ${medErr(r => r.merged, "kcal", "kcal", p).toFixed(1)}`,
  );
}

if (outFile) {
  writeFileSync(outFile, JSON.stringify({ spent, rows }, null, 2));
  console.log(`\n[eval] rows -> ${outFile}`);
}
