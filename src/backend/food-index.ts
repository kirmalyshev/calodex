// The in-memory index behind `Store.foodCandidates` (#615), plus the name analysis the matcher
// shares with it.
//
// Grounding asks the catalog which row a recognised name should read its density from, and it
// asks that once per item per meal. As a SQL `~* all(...)` over `food_ref` that was a transaction
// per item — 30-50 ms a meal through the pool — so the rows live here instead: an inverted index
// from each name token (and its plural spellings) to the rows carrying it. The store is consulted
// only to build or refresh the index.
//
// THE CONTRACT IS THE OLD QUERY'S, minus its cap: an English name carrying EVERY word, as a
// whole word or a plural, all four macros present, shortest name first then alphabetical — every
// such row (#637). The ranking between candidates is the engine's (`engine/ground.ts`); this
// finds the pool. Both store implementations answer through THIS code, so memory and Postgres
// cannot drift apart.
//
// `analyzeFoodRow` precomputes the facts about a row name that never change while the name does
// not (tokens, canonical forms, prep states, head, brand caps). It runs EAGERLY for every indexed
// row — a fresh index pays it once at build — so a lookup that touches a row for the first time
// is still a Map read, keeping the per-item cost under a millisecond even on cold rows.
//
// #637: the pool is the WHOLE intersection of the query's tokens. It used to stop at the first
// 300 by name length, which is how a frequent token ("chicken", 300+ shorter-named rows) evicted
// the right row before the scorer ever saw it. Scoring the whole intersection is what the
// stem->class `flags` on each analysis are for: they turn the per-row "how many of this row's
// tokens did the query not say" into one lookup per QUERY word, not per ROW word.

import type { FoodRef } from "@eait/shared";

export const words = (s: string): string[] => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1);
/** For COMPARING words only ("apple" = "apples", "tomatoes" = "tomato"): the lookup keeps words whole. */
export const stem = (w: string) => w.replace(/ies$/, "y").replace(/es$/, "").replace(/s$/, "").replace(/e$/, "");
export const singular = (w: string) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
/** One canonical form per word, both sides: "cheese" = "cheeses" = "cherries" = "cherry". */
export const norm = (w: string) => stem(w.endsWith("ies") && w.length > 3 ? `${w.slice(0, -3)}y` : singular(w));

/**
 * The words `Store.searchFoods` asks for (calodex#1419): the query split on everything that is
 * not a letter or digit, as typed, first-seen order, no repeats. The pieces are letters and
 * digits only, so they can reach a `~*` pattern unescaped and a query holding none — punctuation
 * alone — asks for nothing, never for every row. Both stores split through THIS function so
 * memory and Postgres cannot drift apart. The plural spellings a word also answers are
 * `searchFoodForms` — counted here BEFORE them, so a lone plural still runs the one-word path.
 */
export const searchFoodWords = (query: string): string[] =>
  [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 0))];

/**
 * The forms ONE query word stands for in the search patterns (calodex#1419): as typed, its `s`
 * off (`singular`), `-ies` as `-y` and `-oes` as `-o` — "potatoes" answers potatoes|potatoe|potato,
 * "strawberries" strawberries|strawberrie|strawberry, "eggs" eggs|egg.
 */
export const searchFoodForms = (w: string): string[] =>
  [...new Set([
    w, singular(w),
    w.length > 3 && w.endsWith("ies") ? `${w.slice(0, -3)}y` : w,
    w.length > 3 && w.endsWith("oes") ? `${w.slice(0, -3)}o` : w,
  ])];

/**
 * calodex#1446 — the everyday↔catalogue word pairs: what a person types (left, folded) → the
 * word the stored names use (right, folded stem). A pair fires only when the typed word IS the
 * trigger plus one of its own endings (`papas` fires `papa` → patata; `papaya`, `papada`,
 * `manioca`, `manitas` never do). `searchWordExtras` adds the right side as EXTRA forms of the
 * word, so a row matching only through a pair ranks below every row matching as typed, and a
 * pair can never rename or reorder a direct hit. Keys are per language: ru and es carry the
 * Spain-Spanish / formal-Russian spellings the catalogue uses; the form is open for other
 * languages to add theirs. Every target was checked against the catalogue's translated names;
 * words that also name another food stay OUT or rely on the typed-first ordering ("картошка" is
 * a pastry too — it still answers the pastry first).
 */
export const SEARCH_WORD_PAIRS: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  ru: {
    "картошк": ["картофел"],          // картошка/картошки/картошкой → картофель/картофеля
    "сгущенк": ["сгущенн"],           // сгущёнка → сгущённое молоко
  },
  es: {
    "papa": ["patat"],                // papa(s) → patata(s)
    "frijol": ["judi", "alubi"],      // frijol(es) → judía(s) / alubia(s)
    "porot": ["judi", "alubi"],       // poroto(s)
    "habichuel": ["judi", "alubi"],   // habichuela(s)
    "vainit": ["judi"],               // vainita(s)
    "ejote": ["judi"],                // ejote(s)
    "mani": ["cacahuete"],            // maní → cacahuete
    "palta": ["aguacate"],            // palta → aguacate
    "camaron": ["gamba"],             // camarón/camarones → gamba(s)
    "frutill": ["fresa"],             // frutilla(s) → fresa(s)
    "damasc": ["albaricoque"],        // damasco(s) → albaricoque(s)
    "elote": ["maiz"],                // elote(s) → maíz
    "choclo": ["maiz"],               // choclo → maíz
    "camot": ["batat", "boniat"],     // camote(s) → batata / boniato
    "guineo": ["banan", "platan"],    // guineo → banana / plátano
    "repollo": ["col"],               // repollo → col
    "arvej": ["guisante"],            // arveja(s) → guisante(s)
    "chicharo": ["guisante"],         // chícharo(s) → guisante(s)
    "jitomat": ["tomate"],            // jitomate → tomate
    "nieve": ["helad"],               // nieve → helado
    "zapallit": ["calabacin"],        // zapallito → calabacín
    "zapall": ["calabaz"],            // zapallo → calabaza
  },
};

/**
 * Russian inflection endings whose stripped stem still names the same word — adjective
 * ("жареная"→"жарен") and common noun cases ("молока"→"молок", "сельди"→"сельд"). Longest
 * first; the chain stops when no ending leaves a stem of ≥4 letters.
 */
const RU_STEM_ENDINGS = [
  "ами", "ями", "ого", "его", "ому", "ему", "ыми", "ими", "ою", "ею",
  "ая", "яя", "ое", "ее", "ый", "ий", "ой", "ые", "ие", "ую", "юю",
  "ом", "ем", "ах", "ях", "ам", "ям", "ов", "ев", "ей",
  "а", "я", "ы", "и", "е", "у", "ю", "о", "ь", "ью",
] as const;

/**
 * The endings an ADDED form (pair target or inflection stem) may still carry in a stored name —
 * the name word must be the extra plus one of these, never the extra plus an arbitrary tail:
 * "patat" reaches "patata(s)" but "higa" never reaches "hígado", and a short extra like "col"
 * only takes plural tails so "cola"/"brócoli" stay out. The derivational tails keep ru
 * adjectives ("картофельный" from "картофел") reachable.
 */
const RU_EXTRA_TAILS = [
  "ьного", "ьному", "ьными", "ьный", "ьная", "ьное", "ьные", "ьным", "ьном", "ьных", "ьнюю",
  "ского", "скому", "скими", "ский", "ская", "ское", "ские", "ским", "ском", "ских", "скую",
  "ьского", "ьскому", "ьскими", "ьский", "ьская", "ьское", "ьские", "ьским", "ьском", "ьских", "ьскую",
  "иной", "иному", "иным", "ином", "иных", "ина", "ины", "ину",
  ...RU_STEM_ENDINGS,
] as const;
const ES_EXTRA_TAILS = ["as", "os", "es", "a", "o", "e", "s"] as const;
const ES_SHORT_TAILS = ["es", "s"] as const;

/** The endings regex-group one extra may carry — the caller anchors the word edges. */
export const extraTail = (extra: string, lang: string): string =>
  lang === "ru" ? `(?:${RU_EXTRA_TAILS.join("|")})?`
    : `(?:${(extra.length >= 4 ? ES_EXTRA_TAILS : ES_SHORT_TAILS).join("|")})?`;

/** The word-trailing-half test a pair trigger and a stored extra share. */
const takesTail = (word: string, stem: string, lang: string): boolean =>
  word === stem ||
  (word.startsWith(stem) && new RegExp(`^${extraTail(stem, lang)}$`, "u").test(word.slice(stem.length)));

/** The stems a folded Russian word gains — one ending at a time until none strips. */
const ruStems = (w: string): string[] => {
  const stems: string[] = [];
  let cur = w;
  for (let i = 0; i < 3; i++) {
    const e = RU_STEM_ENDINGS.find((x) => cur.endsWith(x) && cur.length - x.length >= 4);
    if (e === undefined) break;
    cur = cur.slice(0, -e.length);
    stems.push(cur);
  }
  return stems;
};

/** The forms a folded Spanish word gains — the adjective plural's other gender, only: the
 * singular o/a swap invents different words ("pato"→"pata", "vino"→"viña"), so it lives in
 * `esGenderForms` and fires only when another word of the query fired a pair (calodex#1455). */
const esForms = (w: string): string[] => {
  const out: string[] = [];
  const swap = (s: string, end: string, to: string) => { if (s.endsWith(end)) out.push(`${s.slice(0, -end.length)}${to}`); };
  swap(w, "os", "as"); swap(w, "as", "os");
  for (const s of [...out]) out.push(singular(s));
  return out;
};

/** The singular o/a swap a folded Spanish word gains — gated on another word's pair firing. */
const esGenderForms = (w: string): string[] => {
  const out: string[] = [];
  if (w.endsWith("o")) out.push(`${w.slice(0, -1)}a`);
  if (w.endsWith("a")) out.push(`${w.slice(0, -1)}o`);
  return out;
};

/**
 * The pair targets a folded query word fires — the word itself must take the trigger's stem
 * at a word edge ("papa" and "papas" fire "papa→patat"; "papaya" never does).
 */
export const searchPairTargets = (foldedWord: string, lang: string): string[] => {
  const out = new Set<string>();
  for (const [trigger, targets] of Object.entries(SEARCH_WORD_PAIRS[lang] ?? {}))
    if (takesTail(foldedWord, trigger, lang))
      for (const t of targets) out.add(t);
  return [...out];
};

/**
 * The EXTRA forms a folded query word matches in a translated language (calodex#1446): its
 * pair targets and its inflection stems — the Russian stems and the Spanish plural swap on
 * every query, as they always fired; plus the singular o/a swap only when `genderSwap`,
 * i.e. ANOTHER word of the query fired a pair (calodex#1455) — on a pair-less word it
 * invents different words ("pato"→"pata" feet, "vino"→"viña" snails). These are tier
 * two — a row needing only them ranks below every row matching the word's own
 * `searchFoodForms`, so widening can never push a direct hit down. Other languages get
 * nothing: their statements stay byte for byte.
 */
export const searchWordExtras = (foldedWord: string, lang: string, genderSwap = false): string[] => {
  const out = new Set(
    lang === "ru" ? ruStems(foldedWord) : lang === "es" ? esForms(foldedWord) : []);
  if (genderSwap && lang === "es")
    for (const f of esGenderForms(foldedWord)) out.add(f);
  for (const t of searchPairTargets(foldedWord, lang)) out.add(t);
  return [...out];
};

/**
 * The spellings a token is indexed under: itself plus every form the query side can emit.
 * `lookupWords` singularises with `singular()` — "strawberries" arrives as "strawberrie",
 * "cookies" as "cookie", "fries" as "frie" — so every "-ies" word also indexes its "-ie"
 * and "-y" spellings, and either "-es" word both "-e" and its stripped tail ("tomatoes" ->
 * "tomatoe", "tomato"; "noodles" -> "noodle"), because any can be the dictionary spelling.
 */
const variants = (t: string): string[] => {
  if (t.length <= 3) return [t];
  if (t.endsWith("ies")) return [t, t.slice(0, -1), `${t.slice(0, -3)}y`];
  if (t.endsWith("es")) return [t, t.slice(0, -2), t.slice(0, -1)];
  if (t.endsWith("s") && !t.endsWith("ss")) return [t, t.slice(0, -1)];
  return [t];
};

/** Preparation-state words the matcher treats specially rather than as name content. */
export const STATES = new Set([
  "raw", "cooked", "roasted", "fried", "grilled", "broiled", "boiled", "baked", "toasted", "steamed",
  "stewed", "smoked", "braised", "mashed", "uncooked", "dry",
]);
/** The dry or agricultural form, as opposed to what is on the plate. */
export const RAW_STATE = new Set(["raw", "uncooked", "dry"]);
/** A plain way of serving a cooked food — every USDA prepared row also says "cooked", so it is these that tell a boiled chicken from a fried one. */
export const LIGHT_PREP = new Set(["boiled", "steamed", "baked", "roasted", "braised", "stewed", "mashed"]);
/** A specific preparation nobody asked for is a worse answer than the plain food. */
export const HARD_PREP = new Set(["fried", "grilled", "broiled", "toasted", "smoked"]);
/** Acronyms the catalog writes in caps that are not a brand. */
const NOT_BRAND = new Set(["usda", "nlea", "dha", "ara", "uht", "usa", "bbq"]);

// ── The name lexicon ──
//
// The scoring weights live in `engine/ground.ts`; the WORD CLASSES live here so the analysis each
// row carries already says which of its words are descriptor filler, a product made from the food,
// a sales form, a portion, or a substitute — a query only has to test membership, not classify.

/** USDA's descriptive filler ("Chicken, broilers or fryers, ... meat only"): length without meaning. */
export const FILLER = new Set([
  "broilers", "or", "fryers", "meat", "only", "skin", "boneless", "skinless", "with", "without", "separable", "lean",
  "fat", "trimmed", "all", "grades", "choice", "select", "retail", "cuts", "fresh", "unprepared", "cooked", "oven",
  "pan", "whole", "commercial", "bone", "small", "large", "medium", "regular", "generic", "type", "from", "not",
  "enriched", "unenriched", "includes", "eaten", "prepared", "recipe", "using", "home", "sweet",
  "drained", "salt", "added", "fast", "food", "foods", "deepfried", "deep",
]);
/** A word describing a PORTION of the food — the fat or the skin — not the food, unless asked. */
export const PORTION = new Set(["fat", "skin"]);
/**
 * A word that makes the row a product made FROM the food, or another dish entirely — the row is
 * not a match at all unless the name said the word. "Olive oil" is not olives, "Rice pudding" is
 * not rice, "Chicken soup" is not chicken.
 */
export const PRODUCT = new Set([
  "tart", "jelly", "pudding", "sandwich", "sandwiches", "pie", "soup", "nectar", "juice", "babyfood",
  "formula", "cake", "cookie", "cookies", "cereal", "drink", "beverage", "candy", "candies",
  "dessert", "pastry", "pastries", "bar", "yogurt", "oil", "oils", "relish", "chips",
  "crisps", "fries", "greens", "sauce", "gravy", "broth", "stock", "stew", "jam", "marmalade",
  "syrup", "spread", "dip", "dressing", "mayonnaise", "margarine", "flour", "starch", "powder",
  "extract", "supplement", "wine", "beer", "alcohol", "liqueur", "cider", "sausage", "loaf",
  "pizza", "wrap", "burrito", "taco", "quesadilla", "pancake", "waffle", "muffin", "bread",
  "fritter", "nuggets", "smoothie", "shake", "pasta",
  "noodles", "rice", "cracker", "crackers", "stick", "sticks", "mix", "bun",
]);
/** A word that marks the row a composite or a sales form: a penalty, not a refusal. */
export const COMPOSITE = new Set([
  "dried", "canned", "restaurant", "frozen", "snack", "flavor", "kit",
  "spray", "prepacked", "french", "school", "lunch", "burger", "salad", "milk",
  "cream", "cheese", "butter", "cured", "breakfast", "strips",
]);
/** Never a match for a food that did not name it. */
export const SUBSTITUTE = /\b(meatless|vegetarian|vegan|imitation|analog|substitute)\b/i;

/**
 * What was ADDED to the plain food: salt, sugar, a breadcrumb coat, a flavor. Read from the whole name, not word by word:
 * "with salt" and "without salt" are the same words to the classes above, and "no salt added" adds none. What "with"
 * adds ends at a "without"; a closed bracket is passed over, or read up to its own denial: "with carrots (without salt)" has no salt,
 * "with (iodised) salt" and "with (iodised salt)" have.
 */
const WITH = String.raw`\bwith\b(?! no\b)(?:(?!\bwithout\b)(?:\([^()]*\)|[^,;(]))*(?:\((?:(?!\b(?:without|no)\b)[^(),;])*)?`;
const TREATMENTS = [
  new RegExp(String.raw`(?<!\b(?:no|not|non)[ -])\b(?:salted|salt added)\b|${WITH}\bsalt\b(?![ -](?:reduced|free|substitute))`, "i"),
  new RegExp(String.raw`(?<!\b(?:not|non)[ -])\b(?:sweetened|sugared)\b|${WITH}\bsugar(?!s?[ -]?(?:snap|free|substitute))`, "i"),
  /\b(?:breaded|battered|crumbed|breadcrumbs)\b/i,
  /\b(?:chocolate|flavou?red)\b/i,
];
/** The treatments a name states, one bit each. */
export const treatmentsOf = (name: string): number =>
  TREATMENTS.reduce((bits, re, i) => (re.test(name) ? bits | (1 << i) : bits), 0);

/** A stem's word class, as a bit in `RowAnalysis.flags`. A stem may carry several classes. */
export const CLS_OTHER = 1, CLS_FILLER = 2, CLS_PRODUCT = 4, CLS_COMPOSITE = 8,
  CLS_PORTION = 16, CLS_CAP = 32;

export interface RowAnalysis {
  words: string[]; stems: string[]; states: string[];
  /** The states classified, once: the scorer reads four booleans instead of re-testing the sets. */
  stCooked: boolean; stRaw: boolean; stLight: boolean; stHard: boolean;
  headParts: string[] | null; headStem: string | null;
  caps: string[];
  /** Canonical stems of the row's non-state words, pre-classified for the scorer. */
  fillers: string[]; others: string[]; products: string[]; composites: string[]; portions: string[];
  substitute: boolean;
  /** `treatmentsOf` the name. */
  treatments: number;
  /**
   * Each non-state stem -> its CLS_* bits, and the DISTINCT stem count per class. The scorer
   * needs "how many of this class's stems did the query not say"; counting matches per query
   * stem is one `flags.get` instead of a loop over the row's tokens, which is what makes
   * scoring the whole intersection affordable (#637).
   */
  flags: Map<string, number>;
  nOthers: number; nFillers: number; nProducts: number; nComposites: number; nPortions: number;
  nCaps: number;
}

/**
 * The facts about a row name, computed once per `id\nname` pair. A pure function of the name, so
 * the cache is shared across every index instance — a rebuilt index, a cloned row and the memory
 * store all hit the same entries.
 */
/**
 * The name's head noun — the word that says what the row IS. A comma-inverted name declares it
 * first ("Chicken, broilers or fryers, meat only, cooked, fried" — the food is the first word and
 * the rest qualify it); a natural-order name declares it LAST ("Sugar pea raw" is a pea,
 * "Beef consomme with strips of crepe" is a crepe dish, "Salsa verde" is verde). #637: treating
 * every name as comma-inverted let a row whose own head the query never named win on brevity.
 * In the comma-less case the head is the last content word — states and fillers are never heads.
 */
const headTokenOf = (name: string, rowWords: string[]): string => {
  // A parenthesised span explains the name, it is not part of it: "(with cheese)" in
  // "Pizza quattro formaggi (with cheese)" is a gloss, and "cheese" is not this row's head.
  const bare = name.replace(/\([^()]*\)|\[[^\[\]]*\]|\{[^{}]*\}/g, " ");
  if (/[,;]/.test(bare)) return bare.trim().split(/[\s,;:()]+/)[0] ?? "";
  for (const w of words(bare).reverse())
    if (w.length > 2 && !STATES.has(w) && !FILLER.has(w)) return w;
  return rowWords[0] ?? "";
};

const analysisByKey = new WeakMap<FoodRef, RowAnalysis>();
export function analyzeFoodRow(f: FoodRef): RowAnalysis {
  const name = f.name_en ?? f.name;
  const hit = analysisByKey.get(f);
  if (hit) return hit;
  const rowWords = words(name);
  const headToken = headTokenOf(name, rowWords);
  const a: RowAnalysis = {
    words: rowWords,
    stems: rowWords.map(norm),
    states: rowWords.filter((t) => STATES.has(t)),
    stCooked: rowWords.includes("cooked"),
    stRaw: rowWords.some((t) => RAW_STATE.has(t)),
    stLight: rowWords.some((t) => LIGHT_PREP.has(t)),
    stHard: rowWords.some((t) => HARD_PREP.has(t)),
    headParts: headToken.includes("-")
      ? headToken.toLowerCase().split("-").filter((p) => p.length > 1) : null,
    headStem: headToken.includes("-") ? null : norm(headToken.toLowerCase()),
    caps: name.split(/[^\p{L}\p{N}]+/u)
      .filter((t) => t.length >= 3 && /[A-Z]{2,}/.test(t) && !NOT_BRAND.has(t.toLowerCase()))
      .map((t) => norm(t.toLowerCase())),
    fillers: [], others: [], products: [], composites: [], portions: [],
    substitute: SUBSTITUTE.test(name),
    treatments: treatmentsOf(name),
    flags: new Map(), nOthers: 0, nFillers: 0, nProducts: 0, nComposites: 0, nPortions: 0, nCaps: 0,
  };
  const flag = (t: string, cls: number) => a.flags.set(t, (a.flags.get(t) ?? 0) | cls);
  for (let i = 0; i < rowWords.length; i++) {
    const w = rowWords[i]!;
    if (STATES.has(w)) continue;
    const t = a.stems[i]!;
    if (PRODUCT.has(w)) { a.products.push(t); flag(t, CLS_PRODUCT); }
    if (COMPOSITE.has(w)) { a.composites.push(t); flag(t, CLS_COMPOSITE); }
    if (PORTION.has(w)) { a.portions.push(t); flag(t, CLS_PORTION); }
    if (FILLER.has(w)) { a.fillers.push(t); flag(t, CLS_FILLER); } else { a.others.push(t); flag(t, CLS_OTHER); }
  }
  for (const c of a.caps) flag(c, CLS_CAP);
  for (const b of a.flags.values()) {
    if (b & CLS_OTHER) a.nOthers++;
    if (b & CLS_FILLER) a.nFillers++;
    if (b & CLS_PRODUCT) a.nProducts++;
    if (b & CLS_COMPOSITE) a.nComposites++;
    if (b & CLS_PORTION) a.nPortions++;
    if (b & CLS_CAP) a.nCaps++;
  }
  analysisByKey.set(f, a);
  return a;
}

const complete = (f: FoodRef): boolean =>
  f.name_en !== null && f.kcal_per_100g !== null && f.protein_g_per_100g !== null
  && f.carbs_g_per_100g !== null && f.fat_g_per_100g !== null;

export interface FoodIndex {
  /** The rows whose English name carries every `words` entry, shortest name first — ALL of them. */
  candidates(words: string[]): FoodRef[];
  /** Add or replace rows by `id`. What `putFoodRefs` feeds the index. */
  upsert(rows: FoodRef[]): void;
  /** The rows the index holds (only complete, English-named ones count). */
  readonly size: number;
}

export function buildFoodIndex(rows: FoodRef[]): FoodIndex {
  const byId = new Map<string, FoodRef>();
  const tokensOf = new Map<string, string[]>();
  // Postings are positions into `ordered` — the catalog sorted shortest-name-first — so a lookup
  // merges already-sorted rank lists and stops at `limit`, never sorting a hit set per query.
  // `ordered`/`postings` are rebuilt lazily once after an upsert instead of per row.
  let ordered: FoodRef[] = [];
  let postings = new Map<string, number[]>();
  let dirty = true;

  const rebuild = () => {
    ordered = [...byId.values()].sort((a, b) =>
      a.name_en!.length - b.name_en!.length || (a.name_en! < b.name_en! ? -1 : 1));
    postings = new Map();
    // Walk `ordered` itself so every posting list is ascending in result order.
    ordered.forEach((f, i) => {
      for (const t of tokensOf.get(f.id) ?? []) {
        let p = postings.get(t);
        if (!p) postings.set(t, (p = []));
        p.push(i);
      }
    });
    dirty = false;
  };

  const unindex = (id: string) => { tokensOf.delete(id); };
  const index = (f: FoodRef) => {
    if (!complete(f)) return;
    unindex(f.id);
    tokensOf.set(f.id, [...new Set(words(f.name_en!).flatMap(variants))]);
    // Candidates are shared objects now, not per-call clones: freeze so a caller mutating one
    // fails loudly instead of silently corrupting the catalog every other lookup reads.
    byId.set(f.id, Object.freeze(f));
    analyzeFoodRow(f);
    dirty = true;
  };
  for (const f of rows) index(f);
  // Build-time cost, not a lookup's: the first `candidates` after a rebuild is already warm.
  rebuild();

  /** A word's rows, in result order: the merge of its variant postings (each already sorted). */
  const postingUnion = (w: string): number[] | null => {
    const parts = variants(w).map((v) => postings.get(v) ?? []);
    if (parts.every((p) => p.length === 0)) return null;
    if (parts.filter((p) => p.length > 0).length === 1) return parts.find((p) => p.length > 0)!;
    const heads = parts.map(() => 0);
    const out: number[] = [];
    for (;;) {
      let best = -1, val = Infinity;
      for (let i = 0; i < parts.length; i++) {
        const p = parts[i]!, h = heads[i]!;
        if (h < p.length && p[h]! < val) { val = p[h]!; best = i; }
      }
      if (best < 0) break;
      if (out[out.length - 1] !== val) out.push(val);
      heads[best]!++;
    }
    return out;
  };

  return {
    get size() {
      return byId.size;
    },
    upsert(rows) {
      for (const f of rows) {
        if (!complete(f)) { if (byId.delete(f.id)) { unindex(f.id); dirty = true; } continue; }
        index(f);
      }
    },
    candidates(queryWords) {
      if (queryWords.length === 0) return [];
      if (dirty) rebuild();
      const merged = queryWords.map((w) => postingUnion(w.toLowerCase()));
      if (merged.some((m) => !m || m.length === 0)) return [];
      merged.sort((a, b) => a!.length - b!.length);
      const [smallest, ...rest] = merged as [number[], ...number[][]];
      const others = rest.map((m) => new Set(m));
      const out: FoodRef[] = [];
      // No cap: every intersecting row reaches the scorer (#637 — the first 300 by name length
      // used to be the whole pool, which is how a frequent token evicted the right row).
      for (const r of smallest) if (others.every((s) => s.has(r))) out.push(ordered[r]!);
      return out;
    },
  };
}
