# eval/lean-micros — the calodex#1363 measure

Does the lean photo answer's four meal-level fields (`satfat_g`, `fiber_g`, `sugar_g`,
`sodium_mg`) land closer to a reference than the zeros `widen` used to write, and does grounding
in the food catalog improve on the model alone?

## Files

- `micros-ref.json` — the hand match: Nutrition5k ingredient name → `food_ref` row id, each pick
  verified to carry all four micros per 100 g.
- `micros-dishes.json` — the 25 eligible dishes (every >5%-kcal ingredient mapped) with the
  computed reference per dish: `Σ grams × per-100/100` over the matched rows, plus listed `salt`
  grams × 387 mg sodium.
- `dishes/dish_*.json` — the Nutrition5k truth each reference was computed from: per-ingredient
  name/grams/kcal/macros, `image_url`, `image_sha256`.
- `micros-results.json` — the raw 5-pass results the PR's table was computed from.
- `run.ts` — the billed runner: `--before`/`--after` are worktree paths whose
  `src/backend` is imported directly; each dish runs the same lean call through both arms,
  interleaved. `--dump` writes per-call NDJSON for `report.ts`.
- `report.ts` — the offline pass over a `--dump` file: coverage split, the #566
  all-or-nothing arm, the worst merged errors.
- `fetch-images.ts` — pulls `dishes/*.png` from the pinned `image_url`s (sha256-checked; images
  are not in git).
- `helpers.ts` — flag/env/usage plumbing, shared.

## Data licence

The dish JSONs and images derive from **Nutrition5k** — Google Research's dataset of cafeteria
plates with lab-measured per-ingredient nutrition, licensed **CC BY 4.0**
(<https://github.com/google-research-datasets/Nutrition5k>). Paper: Thames et al., "Nutrition5k:
Towards Automatic Nutritional Understanding of Generic Food", CVPR 2021. Images are the
dataset's `imagery/realsense_overhead/<dish>/rgb.png`; the JSONs are its
`metadata/dish_metadata_cafe*.csv` rounded to 0.1. The `food_ref` row ids in `micros-ref.json`
name rows of the product's own catalog (USDA SR / CIQUAL sources).

## Running it

```
bun eval/lean-micros/fetch-images.ts                       # pull the 25 PNGs (sha256-pinned)
bun eval/lean-micros/run.ts --env <file with EAIT__BACKEND__LLM_API_KEY> \
    --before <path to a main checkout> --after . --foodref <food_ref.csv> \
    [--n 25] [--repeat 5] [--concurrency 2] [--max-usd 5] [--dump /tmp/dump.ndjson] [--out rows.json]
bun eval/lean-micros/report.ts --dump /tmp/dump.ndjson --foodref <food_ref.csv>
```

`<food_ref.csv>` is a snapshot of the `food_ref` table with the columns `run.ts` lists in
`FOOD_REF_COLUMNS` (`id,source,name,name_de,name_en,names,category,*_per_100g,portions,
source_url,attribution`). `psql ... \copy (select …) to stdout csv header` produces it. Model,
provider order and reasoning settings mirror production (`qwen3-vl-235b`, parasail+deepinfra,
reasoning off). It bills real money — `--max-usd` aborts on the summed `usage.cost`; a 25-dish
5-pass interleaved run cost $0.28.

## What it showed (calodex#1363)

5 interleaved passes over the 25 dishes, prod model: the four micros' median |err| —
satfat 2.8 → 1.5, fibre 2.4 → 1.9, sugar 6.2 → 2.4, sodium 287.3 → 172.0 mg (before zeros →
merged). The per-nutrient catalog merge did **not** beat the model alone beyond pass spread and
was strictly worse on the third of calls whose plate was only partly grounded — which is why the
merge was dropped and the model's four figures ship as-is (#566's rule unchanged: the catalog
sum still answers only when every item matched).
