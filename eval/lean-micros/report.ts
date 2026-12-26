// `report.ts` — offline arms over a run.ts `--dump` file (NDJSON), no second bill.
//
//   bun eval/lean-micros/report.ts --dump <ndjson> --foodref <csv> [--dir eval/lean-micros]
//
// ARMS over the SAME recorded calls:
//   zeros  — the before arm's merged figure (old code: widen 0 + old grounding)
//   model  — the after arm's raw lean answer
//   merged — the after arm's merged figure (the catalog+model rule the eval measured)
//   allOr0 — the #566 rule as a meal figure: per nutrient, EVERY item's snapshot carries it ->
//            the catalog sum; otherwise the model's figure whole. In a photo eval nothing is
//            user-picked or scanned, so "base only for picked items" reduces to this.
//
// REPORTS: median |err| per nutrient x arm, split by catalog coverage of the call (all items
// grounded / partly / none); then, for sodium and sugar, the 5 worst merged errors with the
// items, the rows the matcher picked (their per-100 values) and the reference rows beside them.
//
// `--foodref` is the same FOOD_REF_COLUMNS CSV `run.ts` reads — the reference rows' names and
// per-100 values are looked up in it by header name.

import { flag, percentile } from "./helpers.ts";
import { resolve } from "node:path";

const dumpFile = flag("dump");
if (!dumpFile) { console.error("--dump <ndjson> is required"); process.exit(2); }
const foodRefCsv = flag("foodref");
if (!foodRefCsv) { console.error("--foodref <csv> is required"); process.exit(2); }
const dir = flag("dir", "eval/lean-micros")!;
const dishesFile = resolve(dir, "micros-dishes.json");
const refFile = resolve(dir, "micros-ref.json");

const KEYS = ["satfat_g", "fiber_g", "sugar_g", "sodium_mg"] as const;
type K = (typeof KEYS)[number];

const { dishes } = JSON.parse(await Bun.file(dishesFile).text()) as { dishes: any[] };
const { map } = JSON.parse(await Bun.file(refFile).text()) as { map: Record<string, string> };
const refDish = new Map(dishes.map((d) => [d.dish, d]));

// The same quoted-CSV parse run.ts uses; the reference rows are looked up by header name.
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

const rowsCsv = parseCsv(await Bun.file(foodRefCsv).text());
const header = rowsCsv.shift()!;
const ci = (name: string) => header.indexOf(name);
const num = (r: string[], i: number) => (r[i] === "" ? null : Number(r[i]));
const refRow: Record<string, { name: string; s: number | null; f: number | null; u: number | null; na: number | null }> = {};
for (const r of rowsCsv) {
  if (r.length !== header.length) continue;
  refRow[r[ci("id")]!] = {
    name: r[ci("name")]!,
    s: num(r, ci("satfat_g_per_100g")), f: num(r, ci("fiber_g_per_100g")),
    u: num(r, ci("sugar_g_per_100g")), na: num(r, ci("sodium_mg_per_100g")),
  };
}

const lines = (await Bun.file(dumpFile).text()).split("\n").filter(Boolean).map((l) => JSON.parse(l));

interface Call {
  arm: string; pass: number; dish: string; grounded: number;
  model: Record<K, number>; merged: Record<K, number>;
  items: { name: string; name_en?: string; grams: number; kcal: number;
           food: null | { name: string; source: string; per100: Partial<Record<"kcal" | "protein_g" | "carbs_g" | "fat_g" | K, number | null>> } }[];
}

const calls = lines as Call[];
const nItems = (c: Call) => c.items.filter((i) => i.grams > 0).length;
const coverage = (c: Call): "all" | "part" | "none" => {
  const n = nItems(c), g = c.items.filter((i) => i.grams > 0 && i.food).length;
  return g === 0 ? "none" : g === n ? "all" : "part";
};

/** Arm 3: catalog sum when every >0g item's snapshot carries the nutrient, else model whole. */
const allOr0 = (c: Call, k: K): number => {
  const items = c.items.filter((i) => i.grams > 0);
  if (items.length === 0) return c.model[k];
  if (items.every((i) => typeof i.food?.per100[k] === "number"))
    return items.reduce((s, i) => s + ((i.food!.per100[k] as number) * i.grams) / 100, 0);
  return c.model[k];
};

const med = (xs: number[]) => percentile(xs, 0.5);
const pairs = new Map<string, { before: Call; after: Call }>();
for (const c of calls) {
  const key = `${c.pass}:${c.dish}`;
  const p = pairs.get(key) ?? ({} as { before: Call; after: Call });
  if (c.arm === "before") p.before = c; else p.after = c;
  pairs.set(key, p);
}

const err = (v: number, d: any, k: K) => Math.abs(v - d[k]);

console.log("median |err| per nutrient x arm, split by catalog coverage of the call");
console.log(`(calls: ${pairs.size} dish-pass pairs; zeros=before-arm merged, allOr0=#566 all-matched rule)\n`);
for (const cov of ["all", "part", "none", "TOTAL"] as const) {
  const sel = [...pairs.values()].filter((p) => p.before && p.after && (cov === "TOTAL" || coverage(p.after) === cov));
  if (sel.length === 0) continue;
  console.log(`── coverage: ${cov}  (n=${sel.length}) ──`);
  console.log("nutrient     zeros      model      merged     allOr0");
  for (const k of KEYS) {
    const cols = [
      sel.map((p) => err(p.before.merged[k], refDish.get(p.before.dish), k)),
      sel.map((p) => err(p.after.model[k], refDish.get(p.after.dish), k)),
      sel.map((p) => err(p.after.merged[k], refDish.get(p.after.dish), k)),
      sel.map((p) => err(allOr0(p.after, k), refDish.get(p.after.dish), k)),
    ].map((xs) => med(xs));
    console.log(`${k.padEnd(12)} ${cols.map((v) => (v === null ? "    —" : String(v.toFixed(1)).padStart(11))).join("")}`);
  }
  console.log();
}

// ── worst merged errors, sodium and sugar ────────────────────────────────────────────────────

const worstDishes = new Set<string>();
for (const k of ["sodium_mg", "sugar_g"] as const) {
  console.log(`══ ${k}: 5 worst merged errors ══`);
  const ranked = [...pairs.values()]
    .filter((p) => p.after)
    .map((p) => ({ p, e: err(p.after.merged[k], refDish.get(p.after.dish), k) }))
    .sort((a, b) => b.e - a.e)
    .slice(0, 5);
  for (const { p, e } of ranked) {
    const c = p.after;
    const d = refDish.get(c.dish)!;
    worstDishes.add(c.dish);
    console.log(`\n  ${c.dish} p${c.pass}  merged ${c.merged[k].toFixed(1)} vs ref ${d[k]}  |err| ${e.toFixed(1)}  (model ${c.model[k].toFixed(1)})`);
    console.log(`    model items -> matched row (per-100 ${k}):`);
    for (const i of c.items.filter((x) => x.grams > 0)) {
      const pv = i.food?.per100[k];
      console.log(`      ${(i.name_en ?? i.name).padEnd(28)} ${i.grams}g  ->  ${i.food ? `${i.food.name} [${i.food.source}] ${pv ?? "—"}` : "UNMATCHED"}`);
    }
  }
}

// ── the reference side for the same dishes: n5k ingredient -> the hand-matched row ───────────

console.log("\n══ reference side for the worst dishes (n5k ingredient grams -> ref row per-100) ══");
for (const id of worstDishes) {
  const d = JSON.parse(await Bun.file(resolve(dir, "dishes", `${id}.json`)).text());
  console.log(`\n  ${id}`);
  for (const i of d.ingredients ?? []) {
    const rid = map[i.name];
    const r = rid ? refRow[rid] : undefined;
    const cells = r ? `s${r.s} f${r.f} u${r.u} na${r.na}` : "unmapped";
    console.log(`      ${i.name.padEnd(24)} ${i.grams}g (${i.kcal}kcal)  ->  ${r ? `${r.name} [${rid}]` : "—"}  ${cells}`);
  }
}
