// The published sources behind the numbers a meal result shows (calodex_app#4013, App Review
// guideline 1.4.1). Each entry names, in `backs`, the constants it supports; `sources.test.ts`
// pins each of those to the value the source states, so a number cannot move without its source.
//
// `cite` is a bibliographic line and is NOT translated: a citation reads the same everywhere. The
// sentences around it are `SOURCES_COPY` (`app/sources-copy.ts`). The 1/3 and 1/2 shares named
// by a meal note, the deficit/surplus caps and the score's points are this product's own rules and
// cite nothing; the page says so in words. The food tables are `FOOD_SOURCES` (`foods.ts`).

import { FOOD_SOURCES } from "./foods.ts";

export interface HealthSource {
  id: string;
  /** Authors, title, venue, year — the same in every language. */
  cite: string;
  /** Resolves; checked by hand on the PR that adds it (bot walls answer 403 to curl). */
  url: string;
  /** The constants this source supports — each a key `sources.test.ts` pins. */
  backs: readonly string[];
}

export const HEALTH_SOURCES: readonly HealthSource[] = [
  {
    id: "mifflin",
    cite: "Mifflin MD, St Jeor ST, et al. A new predictive equation for resting energy expenditure in healthy individuals. Am J Clin Nutr. 1990;51(2):241–7.",
    url: "https://doi.org/10.1093/ajcn/51.2.241",
    backs: ["basalMetabolicRate"],
  },
  {
    id: "nhlbi",
    cite: "NHLBI. Clinical Guidelines on the Identification, Evaluation, and Treatment of Overweight and Obesity in Adults. 1998.",
    url: "https://www.ncbi.nlm.nih.gov/books/NBK2003/",
    backs: ["KCAL_FLOOR"],
  },
  {
    id: "wishnofsky",
    cite: "Wishnofsky M. Caloric equivalents of gained or lost weight. Am J Clin Nutr. 1958;6(5):542–6.",
    url: "https://doi.org/10.1093/ajcn/6.5.542",
    backs: ["KCAL_PER_KG"],
  },
  {
    id: "morton",
    cite: "Morton RW, et al. A systematic review, meta-analysis and meta-regression of the effect of protein supplementation on resistance training-induced gains in muscle mass and strength in healthy adults. Br J Sports Med. 2018;52(6):376–84.",
    url: "https://doi.org/10.1136/bjsports-2017-097608",
    backs: ["PROTEIN_PER_KG"],
  },
  {
    id: "who-diet",
    cite: "World Health Organization. Healthy diet. Fact sheet.",
    url: "https://www.who.int/news-room/fact-sheets/detail/healthy-diet",
    backs: ["FAT_SHARE", "HEALTH_SCORE.satfat"],
  },
  {
    id: "aha-satfat",
    cite: "American Heart Association. Saturated Fat.",
    url: "https://www.heart.org/en/healthy-living/healthy-eating/eat-smart/fats/saturated-fats",
    backs: ["SATFAT_CAP_LDL_G"],
  },
  {
    id: "who-sodium",
    cite: "World Health Organization. Guideline: Sodium intake for adults and children. 2012.",
    url: "https://www.who.int/publications/i/item/9789241504836",
    backs: ["SODIUM_CAP_KIDNEYS_MG", "HEALTH_SCORE.salt"],
  },
  {
    id: "kdigo",
    cite: "KDIGO. Clinical Practice Guideline for the Management of Blood Pressure in Chronic Kidney Disease. 2021.",
    url: "https://kdigo.org/guidelines/blood-pressure-in-ckd/",
    backs: ["SODIUM_CAP_KIDNEYS_MG"],
  },
  {
    id: "iom-dri",
    cite: "Institute of Medicine. Dietary Reference Intakes for Energy, Carbohydrate, Fiber, Fat, Fatty Acids, Cholesterol, Protein, and Amino Acids. 2005.",
    url: "https://doi.org/10.17226/10490",
    backs: ["HEALTH_SCORE.fibre"],
  },
];

/** What each part of the page explains, in page order, and the sources listed under it. */
export type SourceTopic = "target" | "macros" | "score" | "verdicts";

export const SOURCE_TOPICS: Record<SourceTopic, readonly string[]> = {
  target: ["mifflin", "nhlbi", "wishnofsky"],
  macros: ["morton", "who-diet"],
  score: ["who-diet", "who-sodium", "iom-dri"],
  verdicts: ["aha-satfat", "who-sodium", "kdigo"],
};

/** The topics in page order. */
export const SOURCE_TOPIC_ORDER: readonly SourceTopic[] = ["target", "macros", "score", "verdicts"];

/** The sources under one topic, in the order listed. */
export const sourcesFor = (topic: SourceTopic): HealthSource[] =>
  SOURCE_TOPICS[topic].map((id) => HEALTH_SOURCES.find((s) => s.id === id)!);

/** The food tables a user can look up, by name; fooddb's own recipes are not a published table. */
export const FOOD_TABLES: readonly string[] = Object.entries(FOOD_SOURCES)
  .filter(([id]) => id !== "recipe")
  .map(([, s]) => s!.name);
