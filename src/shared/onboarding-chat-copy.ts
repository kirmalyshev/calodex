// The words around the questions, in every language the product speaks.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// WHY THIS IS ONE TABLE PER LANGUAGE RATHER THAN A TABLE PER SENTENCE
//
// `onboarding-chat.ts` holds the BRANCHES — which caption a first struggle writes, which marker
// the pace card owes, when a two-digit age is ambiguous. Those are rules, they are tested, and a
// translator has no business moving them. What a translator does have business with is the
// wording of each branch once it has been chosen, and that is what is here.
//
// ONE OBJECT PER LANGUAGE, because a voice is a property of the whole side of a conversation and
// not of a string: somebody writing the Vietnamese should see the five captions, the two refusals
// and the chart's accessible name together, in one place, and hear whether they sound like one
// person. Eight separate `Localized` tables would be the same words and a worse review.
//
// v2 (#82) RETIRED the conversation layer the boards no longer draw: the per-answer reactions, the
// goal cards and their citations, the support moments, the quick-reply dock and the replies that
// read the previous answer. What survives is the talk the new screens still need — the refusals,
// the chart words, the on-track captions — plus the beats that were never copy to begin with.
//
// THE PERCENTAGES THAT COME FROM CODE STAY COMING FROM CODE. `{share}` is filled from
// `MAX_SURPLUS_SHARE`, `{age}` from `MIN_AGE`, `{floor}` from the computed floor, in every
// language, because a safety guarantee described in copy that the arithmetic does not implement
// is the worst sentence this repo could ship — and the way that happens is somebody changing a
// constant and not eight prose strings.
// ─────────────────────────────────────────────────────────────────────────────────────────────

import { t, type CountForms, type Localized } from "./lang.ts";
import type { Barrier, CountedBefore, Lang } from "./types.ts";

/** A card's words; `source` names the study when one is quoted. Mirrors `SupportCard`. */
export interface CardCopy {
  title: string;
  body: string;
  source?: string;
}


/** Everything Calodex says back, for one language. Branching stays in `onboarding-chat.ts`. */
export interface ChatCopy {
  idlePlaceholder: string;
  /** The one button under every screen that answers something. */
  continueLabel: string;
  /** A failed answer save: the answer is still on screen, Continue sends it again. */
  saveKept: string;
  /** `{age}` from `MIN_AGE`. */
  underAgeCard: CardCopy;
  underAge: { ask: string; confirm: string; placeholder: string; stopped: string[]; endedPlaceholder: string };
  /** `{kg}` is the lowest healthy weight for this height. */
  belowHealthy: CardCopy;
  /** The pacing brake on a switched-to-lose answer — code, never content: an edit must not weaken it. */
  switched: { lose: string };
  /** `{kg}` a week, appended to the share-cap note when there is a rate to name. */
  capNoteTail: string;
  goalEdit: { cleared: string; worthSetting: string };
  /**
   * The target ruler's own markers. `{weight}` is a formatted weight WITH unit (weightDisplay);
   * the sign's role is carried by picking down/up, because "−" is U+2212, not a hyphen.
   */
  target: { lowest: string; now: string; nowLowest: string; deltaDown: string; deltaUp: string };
  /**
   * The pace screen's numbers and the marker its result owes. `{rate}` is the projection's
   * kgPerWeek formatted with its unit ("0.4kg" / "0.9lb") — never the pace's requested rate;
   * `{floor}` is the computed floor. `capMarker`/`floorMarker` are the one small line under it.
   */
  pace: {
    rate: string;
    /** The words after the rate figure alone — "a week", said without the number. */
    rateSuffix: string;
    /** `{target}` with unit, `{month}` CLDR's, `{kcal}` the computed number. */
    result: string;
    capMarker: string;
    floorMarker: string;
    /** The answer echo above the pace pick (#1693): the user's own two weights, no verdict. */
    echo: string;
  };
  /**
   * The unit word beside a wheel's or ruler's big numeral — "32 years". The symbol units (cm,
   * kg, lb, ft, in) are `spellUnit`'s and stay symbols; only the words with no symbol live here.
   * `yearsCount` is the same word as a whole counted template — the age wheel's rows, where
   * Russian declines it per number ("32 года" beside "35 лет") and one flat word is wrong.
   */
  units: { years: string; yearsCount: CountForms };
  /**
   * The two beats inside the questions, neither of which asks anything. `baseline` prints the BMI
   * the typed height and weight compute on a neutral bar: the range labels are boundaries, never
   * category words, and `what` is the whole explanation — "Body mass index" (Kirill, 24 Oct:
   * nothing else). `prelim` is the mid-journey plan as two rows — "You burn ≈{burn}" → "You eat
   * {plan}", the gap labelled "your pace"; `keepTitle` is the maintainer's whole headline and
   * `{delta}` the signed gap between burn and plan.
   */
  baseline: {
    title: string; bmi: string; what: string;
    bands: { under: string; healthy: string; over: string; obese: string };
  };
  prelim: {
    title: string; burn: string; gap: string; eat: string; perDay: string; keepTitle: string;
  };
  /** Under the age question (05, ieat-app#2050): why it is asked. */
  ageWhy: string;
  /**
   * The answers said back as numbers, on the screens that follow them (polish §8, §10): the
   * weight's burn under the activity question, the days' burn under the target. `{rest}` and
   * `{burn}` are computed kcal, never typed.
   */
  echo: { rest: string; days: string };
  /**
   * The chart words, shared by every chart the app draws — onboarding's two-ways beat, the plan
   * graph, Progress. DIRECTION's verbatim chart table; `{weight}`/`{month}` filled by the caller.
   * `twoWays` is the chart's accessible NAME (VoiceOver/a11y), read where the pixels are not.
   */
  chart: {
    byEait: string;
    weightTrend: string;
    without: string;
    now: string;
    later: string;
    twoWays: string;
    estimatedProgress: string;
    estimate: string;
    target: string;
    monthEstimate: string;
    /**
     * The estimate graph's accessible NAME (board `15-plan`): "{from} now, {to} around {month}"
     * — the chart's two real ends and the month projectGoal lands on, as one whole template so a
     * language can order it its own way. A graphic nobody can see still owes its sentence.
     */
    estimateAria: string;
  };
  /** The plan card's goal line: `{delta}` is the formatted distance, `{month}` CLDR's landing. */
  plan: {
    goalLose: string; goalGain: string; goalMaintain: string;
    /** The arithmetic rows the plan page draws — the composition, not admin words. */
    rest: string; activity: string; pace: string; floor: string; protein: string;
  };
  /**
   * The target prompt's suggestion line: `{weight}` the suggested weight written the way the
   * reader's toggle spells it (`weightDisplay` — "73.5kg" or "162lb"), `{pct}` the whole percent
   * away from today. `down` for lose, `up` for gain; `maintain` is never asked a target.
   */
  targetSuggestion: { down: string; up: string };
  /** The target stepper: the button under it, and the SPOKEN labels of its − and + (VoiceOver). */
  stepper: { continue: string; less: string; more: string };
  /** The soft offer's title: `{kg}` the target, `{month}` CLDR's month and year. `offerHeadline`. */
  offerHeadline: string;
  /**
   * The plan headline over the progress graph (S6; board `15-plan`): `{n}` the amount to lose in
   * the reader's units, `{month}` the month `projectGoal` lands on, year included. `planHeadline`.
   * The unit word is part of the sentence and not a symbol beside it, so `metric` and `imperial`
   * are two whole templates. This is the ONE field the claims gate exempts from `weight-promise`
   * — `CLAIM_EXEMPTIONS` in `claims.ts` names it — and it is a promise the plan makes about a
   * goal the user already stated, computed, never written by hand.
   */
  planGoal: { metric: string; imperial: string };
  /**
   * The three value beats (#4021), boards 10c, 11d and 11e. `snap` is one photo = one meal, its
   * `alt` the bundled grain bowl's; `body` is the board's line, `bodyCounted` the one a reader who
   * has counted before hears instead (`snapBody`). `madeForYou` is one card per barrier pick — "You said" over the
   * answer, then `now[barrier]`, a feature the app has today; `invisible` quotes the plan's kcal as
   * `{kcal}` (`madeForYouCards`). `example` is the words around the example meal: the meal's own
   * words are the admin's (`onboarding-example.ts`), and its flags the verdict copy.
   */
  snap: { title: string; sub: string; body: string; bodyCounted: string; bullets: readonly [string, string]; alt: string };
  madeForYou: { title: string; youSaid: string; now: Record<Barrier, string> };
  example: { title: string; note: string; protein: string; carbs: string; fat: string };
}

const EN: ChatCopy = {
  idlePlaceholder:  "Message Calodex…",
  continueLabel: "Continue",
  saveKept: "Couldn't save that. Your answer is still here. Continue sends it again.",
  underAgeCard:  {
    title: "{app_name} is for {age} and over",
    body: "The way this app sets calorie targets is not designed for a body that is still growing.",
  },
  underAge:  {
    ask: "Sorry — I have to stop here. If a typo got us here, just send your real age.",
    confirm: "That's my real age",
    placeholder: "Your age",
    stopped: [
      "Then this is where we stop. I'm deleting everything you told me.",
      "Come back at {age} and I'll be around.",
    ],
    endedPlaceholder: "{app_name} is for {age} and over",
  },
  belowHealthy:  {
    title: "I can't set that as a target",
    body: "The lowest healthy weight for your height is about {kg}kg. We won't set a goal below it. If you're working with a doctor on something different, follow them rather than this app.",
  },
  switched:  {
    lose: "Switched — losing it is. Where would you like to be, in kg? Faster isn't better here — it's just harder to keep.",
  },
  capNoteTail:  " That's about {kg}kg a week.",
  goalEdit:  {
    cleared: "Your target weight no longer fitted that goal, so it's cleared — set a new one.",
    worthSetting: "Recorded. Your target weight no longer fits your goal, though — worth setting a new one.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · lowest we set",
    now: "{weight} · now",
    nowLowest: "{weight} · now · lowest we set",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} a week",
    rateSuffix: "a week",
    result: "{target} around {month} · {kcal}kcal a day",
    capMarker: "capped at {rate} a week",
    floorMarker: "never below {floor} · every pace lands here",
    echo: "From {from} to {to}.",
  },
  units: { years: "years", yearsCount: { one: "{n} year", other: "{n} years" } },
  baseline: {
    title: "Where you're starting",
    bmi: "BMI",
    what: "Body mass index",
    bands: { under: "below 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 and above" },
  },
  prelim: {
    title: "Your plan",
    burn: "You burn",
    gap: "{delta} your pace",
    eat: "You eat",
    perDay: "kcal a day",
    keepTitle: "You burn about {burn}kcal",
  },
  ageWhy: "Your metabolism changes with age, so we factor that in",
  echo: {
    rest: "At rest: {rest}kcal a day",
    days: "Your days burn {burn}kcal",
  },
  chart: {
    byEait: "with {app_name}",
    weightTrend: "Weight trend",
    without: "Without",
    now: "Now",
    later: "Later",
    twoWays: "Weight over time, drawn two ways: with a plan and without",
    estimatedProgress: "Estimated progress",
    estimate: "Estimate",
    target: "Target {weight}",
        monthEstimate: "{month} · estimate",
    estimateAria: "Estimated weight: {from} now, {to} around {month}",
  },
  plan: {
    goalLose: "Goal: lose {delta} by {month}",
    goalGain: "Goal: gain {delta} by {month}",
    goalMaintain: "Goal: keep my weight",
    rest: "Your body at rest burns", activity: "With your activity, about", pace: "For your pace, we adjust", floor: "The floor we won’t cross", protein: "Protein to aim for",
  },
  targetSuggestion:  {
    down: "I suggest {weight}, about {pct}% down, a good first goal",
    up: "I suggest {weight}, about {pct}% up, a good first goal",
  },
  stepper:  { continue: "Continue", less: "Less", more: "More" },
  offerHeadline:  "Get to {kg}kg by {month}",
  planGoal: { metric: "Goal: lose {n}kg by {month}", imperial: "Goal: lose {n} lbs by {month}" },
  snap: {
    title: "Snap it, done",
    sub: "One photo, one meal",
    body: "Point the camera at your plate. The rest is ours.",
    bodyCounted: "No scales, no typing grams. Faster than counting by hand.",
    bullets: ["Every meal counted from one photo", "Your plan, kept up to date"],
    alt: "A grain bowl",
  },
  madeForYou: {
    title: "What stopped you last time, and what's different now",
    youSaid: "You said",
    now: {
      too_long: "One photo a meal. We name the foods and the grams, you fix anything.",
      forgot: "A reminder at breakfast, lunch and dinner, only if that meal isn't logged yet.",
      invisible: "Every meal is checked against your {kcal}kcal the moment you log it.",
      no_idea: "Ask the chat what to eat next. It answers from what's left of your day.",
      stressful: "Nothing to weigh or type. A photo, a short note, and you're done.",
      nobody: "The chat answers any food question, any time, from your own plan.",
      creeping: "Log your weight and see the trend week by week, next to what you ate.",
      not_enough: "Each meal shows what's left of your day, so you see what's still to eat.",
    },
  },
  example: { title: "What one photo gives you", note: "An example. Yours are checked against your plan.", protein: "Protein", carbs: "Carbs", fat: "Fat" },
};

const FR: ChatCopy = {
  idlePlaceholder:  "Écrire à Calodex…",
  continueLabel: "Continuer",
  saveKept: "Impossible d'enregistrer. Ta réponse est toujours là. Continuer l'envoie à nouveau.",
  underAgeCard:  {
    title: "{app_name}, c'est à partir de {age} ans",
    body: "La façon dont cette app fixe les objectifs caloriques n'est pas conçue pour un corps qui grandit encore.",
  },
  underAge:  {
    ask: "Désolé — je dois m'arrêter là. Si c'est une faute de frappe, envoie-moi ton vrai âge.",
    confirm: "C'est mon vrai âge",
    placeholder: "Ton âge",
    stopped: [
      "Alors on s'arrête ici. J'efface tout ce que tu m'as dit.",
      "Reviens à {age} ans, je serai là.",
    ],
    endedPlaceholder: "{app_name}, c'est à partir de {age} ans",
  },
  belowHealthy:  {
    title: "Je ne peux pas fixer ça comme objectif",
    body: "Le poids sain le plus bas pour ta taille est d'environ {kg}kg. On ne fixera pas d'objectif en dessous. Si tu suis un autre objectif avec un médecin, écoute-le plutôt que cette appli.",
  },
  switched:  {
    lose: "D'accord, on vise plus bas. Où aimerais-tu arriver, en kg ? Ici, aller plus vite n'aide pas — c'est juste plus dur à tenir.",
  },
  capNoteTail:  " Ça fait environ {kg}kg par semaine.",
  goalEdit:  {
    cleared: "Ton poids cible ne collait plus à cet objectif, il est donc effacé — choisis-en un nouveau.",
    worthSetting: "Enregistré. Ton poids cible ne colle plus à ton objectif, cela dit — ça vaut le coup d'en fixer un nouveau.",
  },
  target: {
    lowest: "{weight} · le plus bas qu'on fixe",
    now: "{weight} · maintenant",
    nowLowest: "{weight} · maintenant · le plus bas qu'on fixe",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} par semaine",
    rateSuffix: "par semaine",
    result: "{target} vers {month} · {kcal}kcal par jour",
    capMarker: "plafonné à {rate} par semaine",
    floorMarker: "jamais sous {floor}, quel que soit le rythme",
    echo: "De {from} à {to}.",
  },
  units: { years: "ans", yearsCount: { one: "{n} an", other: "{n} ans" } },
  baseline: {
    title: "Ton point de départ",
    bmi: "IMC",
    what: "Indice de masse corporelle",
    bands: { under: "moins de 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 et plus" },
  },
  prelim: {
    title: "Ton plan",
    burn: "Tu brûles",
    gap: "{delta} ton rythme",
    eat: "Tu manges",
    perDay: "kcal par jour",
    keepTitle: "Tu brûles environ {burn}kcal",
  },
  ageWhy: "Ton métabolisme change avec l’âge, on en tient compte",
  echo: {
    rest: "Au repos : {rest}kcal par jour",
    days: "Tes journées brûlent {burn}kcal",
  },
  chart: {
    byEait: "avec {app_name}",
    weightTrend: "Tendance du poids",
    without: "Sans",
    now: "Maintenant",
    later: "Plus tard",
    twoWays: "Évolution du poids, dessinée deux fois : avec un plan et sans",
    estimatedProgress: "Progression estimée",
    estimate: "Estimation",
    target: "Cible {weight}",
        monthEstimate: "{month} · estimation",
    estimateAria: "Poids estimé : {from} maintenant, {to} vers {month}",
  },
  plan: {
    goalLose: "Objectif : perdre {delta} d'ici {month}",
    goalGain: "Objectif : prendre {delta} d'ici {month}",
    goalMaintain: "Objectif : garder mon poids",
    rest: "Au repos, ton corps brûle", activity: "Avec ton activité, environ", pace: "Pour ton rythme, on ajuste", floor: "Le plancher qu’on ne franchit pas", protein: "Protéines à viser",
  },
  targetSuggestion:  {
    down: "Je te propose {weight}, soit environ {pct} % de moins — un bon premier objectif",
    up: "Je te propose {weight}, soit environ {pct} % de plus — un bon premier objectif",
  },
  stepper:  { continue: "Continuer", less: "Moins", more: "Plus" },
  offerHeadline:  "Atteindre {kg}kg d'ici {month}",
  planGoal: { metric: "Objectif : perdre {n}kg d'ici {month}", imperial: "Objectif : perdre {n}lb d'ici {month}" },
  snap: {
    title: "Une photo, c'est fait",
    sub: "Une photo, un repas",
    body: "Vise ton assiette avec l'appareil photo. On s'occupe du reste.",
    bodyCounted: "Pas de balance, pas de grammes à taper. Plus rapide que de compter à la main.",
    bullets: ["Chaque repas compté à partir d'une photo", "Ton plan, toujours à jour"],
    alt: "Un bowl de céréales et légumes",
  },
  madeForYou: {
    title: "Ce qui a bloqué la dernière fois, et ce qui change maintenant",
    youSaid: "Tu as dit",
    now: {
      too_long: "Une photo par repas. On nomme les aliments et les grammes, tu corriges ce que tu veux.",
      forgot: "Un rappel au petit-déjeuner, au déjeuner et au dîner, seulement si ce repas n'est pas encore noté.",
      invisible: "Chaque repas est comparé à tes {kcal}kcal dès que tu le notes.",
      no_idea: "Demande au chat quoi manger ensuite. Il répond d'après ce qu'il reste de ta journée.",
      stressful: "Rien à peser ni à taper. Une photo, une petite note, et c'est fait.",
      nobody: "Le chat répond à toutes tes questions sur l'alimentation, à toute heure, d'après ton plan.",
      creeping: "Note ton poids et suis la tendance semaine après semaine, à côté de ce que tu as mangé.",
      not_enough: "Chaque repas montre ce qu'il reste de ta journée, pour voir ce qu'il te reste à manger.",
    },
  },
  example: { title: "Ce qu'une photo te donne", note: "Un exemple. Les tiens sont comparés à ton plan.", protein: "Protéines", carbs: "Glucides", fat: "Lipides" },
};

const DE: ChatCopy = {
  idlePlaceholder:  "Nachricht an Calodex…",
  continueLabel: "Weiter",
  saveKept: "Das konnte nicht gespeichert werden. Deine Antwort ist noch da. Mit Weiter wird sie erneut gesendet.",
  underAgeCard:  {
    title: "{app_name} ist ab {age}",
    body: "Die Art, wie diese App Kalorienziele setzt, ist nicht für einen Körper gedacht, der noch wächst.",
  },
  underAge:  {
    ask: "Tut mir leid — hier muss ich aufhören. Wenn ein Tippfehler schuld ist, schick mir einfach dein echtes Alter.",
    confirm: "Das ist mein echtes Alter",
    placeholder: "Dein Alter",
    stopped: [
      "Dann hören wir hier auf. Ich lösche alles, was du mir gesagt hast.",
      "Komm mit {age} wieder, ich bin da.",
    ],
    endedPlaceholder: "{app_name} ist ab {age}",
  },
  belowHealthy:  {
    title: "Das kann ich nicht als Ziel setzen",
    body: "Das niedrigste gesunde Gewicht für deine Größe liegt bei etwa {kg}kg. Darunter setzen wir kein Ziel. Wenn du mit einer Ärztin an etwas anderem arbeitest, folge ihr und nicht dieser App.",
  },
  switched:  {
    lose: "Umgestellt — abnehmen also. Wo möchtest du landen, in kg? Schneller ist hier nicht besser — nur schwerer zu halten.",
  },
  capNoteTail:  " Das sind etwa {kg}kg pro Woche.",
  goalEdit:  {
    cleared: "Dein Zielgewicht passte nicht mehr zu diesem Ziel, also ist es gelöscht — setz ein neues.",
    worthSetting: "Aufgenommen. Dein Zielgewicht passt allerdings nicht mehr zu deinem Ziel — es lohnt sich, ein neues zu setzen.",
  },
  target: {
    lowest: "{weight} · unser Minimum",
    now: "{weight} · jetzt",
    nowLowest: "{weight} · jetzt · unser Minimum",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} pro Woche",
    rateSuffix: "pro Woche",
    result: "{target} etwa im {month} · {kcal}kcal am Tag",
    capMarker: "auf {rate} pro Woche begrenzt",
    floorMarker: "nie unter {floor} · jedes Tempo landet hier",
    echo: "Von {from} auf {to}.",
  },
  units: { years: "Jahre", yearsCount: { one: "{n} Jahr", other: "{n} Jahre" } },
  baseline: {
    title: "Dein Ausgangspunkt",
    bmi: "BMI",
    what: "Body-Mass-Index",
    bands: { under: "unter 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 und mehr" },
  },
  prelim: {
    title: "Dein Plan",
    burn: "Du verbrennst",
    gap: "{delta} dein Tempo",
    eat: "Du isst",
    perDay: "kcal am Tag",
    keepTitle: "Du verbrennst etwa {burn}kcal",
  },
  ageWhy: "Dein Stoffwechsel verändert sich mit dem Alter, das rechnen wir ein",
  echo: {
    rest: "Im Ruhezustand: {rest}kcal am Tag",
    days: "Deine Tage verbrennen {burn}kcal",
  },
  chart: {
    byEait: "mit {app_name}",
    weightTrend: "Gewichtstrend",
    without: "Ohne",
    now: "Jetzt",
    later: "Später",
    twoWays: "Gewicht über die Zeit, zweimal gezeichnet: mit Plan und ohne",
    estimatedProgress: "Geschätzter Fortschritt",
    estimate: "Schätzung",
    target: "Ziel {weight}",
        monthEstimate: "{month} · Schätzung",
    estimateAria: "Geschätztes Gewicht: jetzt {from}, {to} etwa im {month}",
  },
  plan: {
    goalLose: "Ziel: {delta} abnehmen bis {month}",
    goalGain: "Ziel: {delta} zunehmen bis {month}",
    goalMaintain: "Ziel: mein Gewicht halten",
    rest: "Im Ruhezustand verbrennt dein Körper", activity: "Mit deiner Aktivität etwa", pace: "Für dein Tempo passen wir an", floor: "Die Grenze, die wir nicht unterschreiten", protein: "Dein Proteinziel",
  },
  targetSuggestion:  {
    down: "Ich schlage {weight} vor, etwa {pct}% weniger — ein gutes erstes Ziel",
    up: "Ich schlage {weight} vor, etwa {pct}% mehr — ein gutes erstes Ziel",
  },
  stepper:  { continue: "Weiter", less: "Weniger", more: "Mehr" },
  offerHeadline:  "{kg}kg bis {month}",
  planGoal: { metric: "Ziel: bis {month} {n}kg abnehmen", imperial: "Ziel: bis {month} {n}lb abnehmen" },
  snap: {
    title: "Knipsen, fertig",
    sub: "Ein Foto, eine Mahlzeit",
    body: "Halt die Kamera auf deinen Teller. Den Rest machen wir.",
    bodyCounted: "Keine Waage, kein Grammeintippen. Schneller als von Hand zählen.",
    bullets: ["Jede Mahlzeit aus einem Foto gezählt", "Dein Plan, immer aktuell"],
    alt: "Eine Getreide-Bowl",
  },
  madeForYou: {
    title: "Was dich letztes Mal gebremst hat, und was jetzt anders ist",
    youSaid: "Du hast gesagt",
    now: {
      too_long: "Ein Foto pro Mahlzeit. Wir nennen Lebensmittel und Gramm, du korrigierst, was nicht passt.",
      forgot: "Eine Erinnerung zum Frühstück, Mittag- und Abendessen, nur wenn diese Mahlzeit noch fehlt.",
      invisible: "Jede Mahlzeit wird mit deinen {kcal}kcal abgeglichen, sobald du sie einträgst.",
      no_idea: "Frag den Chat, was du als Nächstes essen kannst. Er antwortet mit dem, was von deinem Tag übrig ist.",
      stressful: "Nichts wiegen, nichts tippen. Ein Foto, eine kurze Notiz, fertig.",
      nobody: "Der Chat beantwortet jede Frage zum Essen, jederzeit, auf Basis deines Plans.",
      creeping: "Trag dein Gewicht ein und sieh den Verlauf Woche für Woche, neben dem, was du gegessen hast.",
      not_enough: "Jede Mahlzeit zeigt, was von deinem Tag übrig ist, damit du siehst, was du noch essen kannst.",
    },
  },
  example: { title: "Was ein Foto dir zeigt", note: "Ein Beispiel. Deine prüfen wir gegen deinen Plan.", protein: "Protein", carbs: "Kohlenhydrate", fat: "Fett" },
};

const IT: ChatCopy = {
  idlePlaceholder:  "Scrivi a Calodex…",
  continueLabel: "Continua",
  saveKept: "Non è stato possibile salvare. La tua risposta è ancora qui. Con Continua viene inviata di nuovo.",
  underAgeCard:  {
    title: "{app_name} è da {age} anni in su",
    body: "Il modo in cui questa app fissa gli obiettivi calorici non è pensato per un corpo che sta ancora crescendo.",
  },
  underAge:  {
    ask: "Mi dispiace — qui devo fermarmi. Se è stato un errore di battitura, mandami la tua età vera.",
    confirm: "È la mia età vera",
    placeholder: "La tua età",
    stopped: [
      "Allora ci fermiamo qui. Sto cancellando tutto quello che mi hai detto.",
      "Torna a {age} anni e io ci sarò.",
    ],
    endedPlaceholder: "{app_name} è da {age} anni in su",
  },
  belowHealthy:  {
    title: "Non posso impostarlo come obiettivo",
    body: "Il peso sano più basso per la tua altezza è circa {kg}kg. Sotto quello non fissiamo obiettivi. Se il tuo medico ti ha indicato altro, segui le sue indicazioni e non questa app.",
  },
  switched:  {
    lose: "Invertito — si perde peso, allora. Dove ti piacerebbe arrivare, in kg? Andare più veloce non è meglio: è solo più difficile da mantenere.",
  },
  capNoteTail:  " Fa circa {kg}kg a settimana.",
  goalEdit:  {
    cleared: "Il tuo peso obiettivo non corrispondeva più a quell'obiettivo, quindi è stato azzerato — impostane uno nuovo.",
    worthSetting: "Registrato. Il tuo peso obiettivo però non corrisponde più al tuo obiettivo — vale la pena impostarne uno nuovo.",
  },
  target: {
    lowest: "{weight} · il minimo che fissiamo",
    now: "{weight} · ora",
    nowLowest: "{weight} · ora · il minimo che fissiamo",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} a settimana",
    rateSuffix: "a settimana",
    result: "{target} verso {month} · {kcal}kcal al giorno",
    capMarker: "limitato a {rate} a settimana",
    floorMarker: "mai sotto {floor} · ogni ritmo arriva qui",
    echo: "Da {from} a {to}.",
  },
  units: { years: "anni", yearsCount: { one: "{n} anno", other: "{n} anni" } },
  baseline: {
    title: "Il tuo punto di partenza",
    bmi: "IMC",
    what: "Indice di massa corporea",
    bands: { under: "sotto 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 e oltre" },
  },
  prelim: {
    title: "Il tuo piano",
    burn: "Tu bruci",
    gap: "{delta} il tuo ritmo",
    eat: "Tu mangi",
    perDay: "kcal al giorno",
    keepTitle: "Bruci circa {burn}kcal",
  },
  ageWhy: "Il tuo metabolismo cambia con l’età, e ne teniamo conto",
  echo: {
    rest: "A riposo: {rest}kcal al giorno",
    days: "Le tue giornate bruciano {burn}kcal",
  },
  chart: {
    byEait: "con {app_name}",
    weightTrend: "Andamento del peso",
    without: "Senza",
    now: "Ora",
    later: "Dopo",
    twoWays: "Peso nel tempo, disegnato due volte: con un piano e senza",
    estimatedProgress: "Progressi stimati",
    estimate: "Stima",
    target: "Obiettivo {weight}",
        monthEstimate: "{month} · stima",
    estimateAria: "Peso stimato: {from} ora, {to} intorno a {month}",
  },
  plan: {
    goalLose: "Obiettivo: perdere {delta} entro {month}",
    goalGain: "Obiettivo: prendere {delta} entro {month}",
    goalMaintain: "Obiettivo: mantenere il mio peso",
    rest: "A riposo il tuo corpo brucia", activity: "Con la tua attività, circa", pace: "Per il tuo ritmo, correggiamo", floor: "Il minimo sotto cui non scendiamo", protein: "Proteine da raggiungere",
  },
  targetSuggestion:  {
    down: "Ti suggerisco {weight}, circa il {pct}% in meno — un buon primo obiettivo",
    up: "Ti suggerisco {weight}, circa il {pct}% in più — un buon primo obiettivo",
  },
  stepper:  { continue: "Continua", less: "Meno", more: "Più" },
  offerHeadline:  "Arriva a {kg}kg entro {month}",
  planGoal: { metric: "Obiettivo: perdere {n}kg entro {month}", imperial: "Obiettivo: perdere {n}lb entro {month}" },
  snap: {
    title: "Uno scatto, fatto",
    sub: "Una foto, un pasto",
    body: "Inquadra il piatto. Al resto pensiamo noi.",
    bodyCounted: "Niente bilancia, niente grammi da digitare. Più veloce che contare a mano.",
    bullets: ["Ogni pasto contato da una sola foto", "Il tuo piano, sempre aggiornato"],
    alt: "Una ciotola di cereali e verdure",
  },
  madeForYou: {
    title: "Cosa non ha funzionato l'ultima volta, e cosa cambia adesso",
    youSaid: "Hai detto",
    now: {
      too_long: "Una foto a pasto. Noi riconosciamo cibi e grammi, tu correggi quello che serve.",
      forgot: "Un promemoria a colazione, pranzo e cena, solo se quel pasto non è ancora registrato.",
      invisible: "Ogni pasto viene confrontato con le tue {kcal}kcal appena lo registri.",
      no_idea: "Chiedi alla chat cosa mangiare dopo. Risponde in base a quello che resta della tua giornata.",
      stressful: "Niente da pesare né da scrivere. Una foto, una breve nota, e hai finito.",
      nobody: "La chat risponde a qualsiasi domanda sul cibo, in qualsiasi momento, in base al tuo piano.",
      creeping: "Registra il tuo peso e guarda l'andamento settimana per settimana, accanto a quello che hai mangiato.",
      not_enough: "Ogni pasto mostra quanto resta della tua giornata, così vedi cosa puoi ancora mangiare.",
    },
  },
  example: { title: "Cosa ti dà una foto", note: "Un esempio. I tuoi vengono confrontati con il tuo piano.", protein: "Proteine", carbs: "Carboidrati", fat: "Grassi" },
};

const ES: ChatCopy = {
  idlePlaceholder:  "Escribe a Calodex…",
  continueLabel: "Continuar",
  saveKept: "No se pudo guardar. Tu respuesta sigue aquí. Con Continuar se envía otra vez.",
  underAgeCard:  {
    title: "{app_name} es para {age} años en adelante",
    body: "La forma en que esta app fija objetivos de calorías no está pensada para un cuerpo que todavía está creciendo.",
  },
  underAge:  {
    ask: "Lo siento — aquí tengo que parar. Si ha sido una errata, mándame tu edad de verdad.",
    confirm: "Es mi edad de verdad",
    placeholder: "Tu edad",
    stopped: [
      "Entonces aquí lo dejamos. Estoy borrando todo lo que me has contado.",
      "Vuelve a los {age} y aquí estaré.",
    ],
    endedPlaceholder: "{app_name} es para {age} años en adelante",
  },
  belowHealthy:  {
    title: "No puedo poner eso como objetivo",
    body: "El peso saludable más bajo para tu altura es de unos {kg}kg. No fijamos objetivos por debajo. Si estás trabajando otra cosa con un médico, hazle caso a él y no a esta app.",
  },
  switched:  {
    lose: "Cambiado — perder, entonces. ¿Dónde te gustaría llegar, en kg? Más rápido no es mejor aquí — solo es más difícil de sostener.",
  },
  capNoteTail:  " Eso son unos {kg}kg por semana.",
  goalEdit:  {
    cleared: "Tu peso objetivo ya no encajaba con ese objetivo, así que se ha borrado — pon uno nuevo.",
    worthSetting: "Registrado. Eso sí, tu peso objetivo ya no encaja con tu objetivo — merece la pena poner uno nuevo.",
  },
  target: {
    lowest: "{weight} · el mínimo que fijamos",
    now: "{weight} · ahora",
    nowLowest: "{weight} · ahora · el mínimo que fijamos",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} a la semana",
    rateSuffix: "a la semana",
    result: "{target} hacia {month} · {kcal}kcal al día",
    capMarker: "limitado a {rate} por semana",
    floorMarker: "nunca por debajo de {floor} · cada ritmo llega aquí",
    echo: "De {from} a {to}.",
  },
  units: { years: "años", yearsCount: { one: "{n} año", other: "{n} años" } },
  baseline: {
    title: "Tu punto de partida",
    bmi: "IMC",
    what: "Índice de masa corporal",
    bands: { under: "menos de 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 o más" },
  },
  prelim: {
    title: "Tu plan",
    burn: "Quemas",
    gap: "{delta} tu ritmo",
    eat: "Comes",
    perDay: "kcal al día",
    keepTitle: "Quemas unas {burn}kcal",
  },
  ageWhy: "Tu metabolismo cambia con la edad, y lo tenemos en cuenta",
  echo: {
    rest: "En reposo: {rest}kcal al día",
    days: "Tus días queman {burn}kcal",
  },
  chart: {
    byEait: "con {app_name}",
    weightTrend: "Tendencia del peso",
    without: "Sin",
    now: "Ahora",
    later: "Después",
    twoWays: "Peso a lo largo del tiempo, dibujado dos veces: con un plan y sin él",
    estimatedProgress: "Progreso estimado",
    estimate: "Estimación",
    target: "Meta {weight}",
        monthEstimate: "{month} · estimación",
    estimateAria: "Peso estimado: {from} ahora, {to} hacia {month}",
  },
  plan: {
    goalLose: "Objetivo: perder {delta} para {month}",
    goalGain: "Objetivo: ganar {delta} para {month}",
    goalMaintain: "Objetivo: mantener mi peso",
    rest: "En reposo tu cuerpo quema", activity: "Con tu actividad, unas", pace: "Para tu ritmo, ajustamos", floor: "El mínimo del que no bajamos", protein: "Proteína objetivo",
  },
  targetSuggestion:  {
    down: "Te sugiero {weight}, alrededor de un {pct}% menos — una buena primera meta",
    up: "Te sugiero {weight}, alrededor de un {pct}% más — una buena primera meta",
  },
  stepper:  { continue: "Continuar", less: "Menos", more: "Más" },
  offerHeadline:  "Llegar a {kg}kg en {month}",
  planGoal: { metric: "Objetivo: bajar {n}kg para {month}", imperial: "Objetivo: bajar {n}lb para {month}" },
  snap: {
    title: "Una foto y listo",
    sub: "Una foto, una comida",
    body: "Apunta la cámara a tu plato. Del resto nos encargamos nosotros.",
    bodyCounted: "Sin báscula ni gramos que teclear. Más rápido que contar a mano.",
    bullets: ["Cada comida contada con una sola foto", "Tu plan, siempre al día"],
    alt: "Un bol de cereales y verduras",
  },
  madeForYou: {
    title: "Qué te frenó la última vez, y qué cambia ahora",
    youSaid: "Has dicho",
    now: {
      too_long: "Una foto por comida. Nosotros ponemos los alimentos y los gramos, tú corriges lo que haga falta.",
      forgot: "Un aviso en el desayuno, la comida y la cena, solo si aún no la has registrado.",
      invisible: "Cada comida se compara con tus {kcal}kcal en cuanto la registras.",
      no_idea: "Pregunta al chat qué comer ahora. Responde según lo que queda de tu día.",
      stressful: "Nada que pesar ni escribir. Una foto, una nota corta y listo.",
      nobody: "El chat responde cualquier pregunta sobre comida, a cualquier hora, a partir de tu plan.",
      creeping: "Registra tu peso y mira la tendencia semana a semana, junto a lo que has comido.",
      not_enough: "Cada comida muestra lo que queda de tu día, para que veas lo que aún puedes comer.",
    },
  },
  example: { title: "Lo que te da una foto", note: "Un ejemplo. Las tuyas se comparan con tu plan.", protein: "Proteína", carbs: "Carbohidratos", fat: "Grasa" },
};

const VI: ChatCopy = {
  idlePlaceholder:  "Nhắn cho Calodex…",
  continueLabel: "Tiếp tục",
  saveKept: "Không lưu được. Câu trả lời của bạn vẫn còn đây. Bấm Tiếp tục để gửi lại.",
  underAgeCard:  {
    title: "{app_name} dành cho {age} tuổi trở lên",
    body: "Cách ứng dụng này đặt mục tiêu calo không được thiết kế cho một cơ thể vẫn đang lớn.",
  },
  underAge:  {
    ask: "Xin lỗi — mình phải dừng ở đây. Nếu chỉ là gõ nhầm, bạn gửi lại tuổi thật nhé.",
    confirm: "Đó là tuổi thật của mình",
    placeholder: "Tuổi của bạn",
    stopped: [
      "Vậy thì chúng mình dừng ở đây. Mình đang xóa mọi điều bạn đã kể.",
      "Quay lại khi {age} tuổi nhé, mình vẫn ở đây.",
    ],
    endedPlaceholder: "{app_name} dành cho {age} tuổi trở lên",
  },
  belowHealthy:  {
    title: "Mình không đặt được mức đó làm mục tiêu",
    body: "Cân nặng khỏe mạnh thấp nhất với chiều cao của bạn là khoảng {kg}kg. Chúng mình không đặt mục tiêu dưới mức đó. Nếu bạn đang theo một hướng khác cùng bác sĩ, hãy nghe bác sĩ chứ đừng nghe ứng dụng này.",
  },
  switched:  {
    lose: "Đã chuyển — vậy là giảm cân. Bạn muốn về mức nào, tính bằng kg? Nhanh hơn không có nghĩa là tốt hơn — chỉ khó giữ hơn thôi.",
  },
  capNoteTail:  " Tính ra khoảng {kg}kg mỗi tuần.",
  goalEdit:  {
    cleared: "Cân nặng mục tiêu của bạn không còn hợp với mục tiêu đó nữa nên đã được xóa — đặt lại một mức mới nhé.",
    worthSetting: "Đã ghi. Có điều cân nặng mục tiêu của bạn không còn hợp với mục tiêu nữa — nên đặt lại một mức mới.",
  },
  target: {
    lowest: "{weight} · mức thấp nhất có thể đặt",
    now: "{weight} · hiện tại",
    nowLowest: "{weight} · hiện tại · mức thấp nhất có thể đặt",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} một tuần",
    rateSuffix: "một tuần",
    result: "{target} vào khoảng {month} · {kcal}kcal một ngày",
    capMarker: "giới hạn ở {rate} mỗi tuần",
    floorMarker: "không bao giờ dưới {floor} · mọi tốc độ đều đến đây",
    echo: "Từ {from} đến {to}.",
  },
  units: { years: "tuổi", yearsCount: { other: "{n} tuổi" } },
  baseline: {
    title: "Điểm xuất phát của bạn",
    bmi: "BMI",
    what: "Chỉ số khối cơ thể",
    bands: { under: "dưới 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "từ 30 trở lên" },
  },
  prelim: {
    title: "Kế hoạch của bạn",
    burn: "Bạn đốt",
    gap: "{delta} tốc độ của bạn",
    eat: "Bạn ăn",
    perDay: "kcal một ngày",
    keepTitle: "Bạn đốt khoảng {burn}kcal",
  },
  ageWhy: "Trao đổi chất thay đổi theo tuổi, nên chúng tôi tính cả điều đó",
  echo: {
    rest: "Lúc nghỉ: {rest}kcal một ngày",
    days: "Những ngày của bạn đốt {burn}kcal",
  },
  chart: {
    byEait: "với {app_name}",
    weightTrend: "Xu hướng cân nặng",
    without: "Không có kế hoạch",
    now: "Hiện tại",
    later: "Về sau",
    twoWays: "Cân nặng theo thời gian, vẽ hai cách: có kế hoạch và không",
    estimatedProgress: "Tiến triển ước tính",
    estimate: "Ước tính",
    target: "Mục tiêu {weight}",
    monthEstimate: "{month} · ước tính",
    estimateAria: "Cân nặng ước tính: {from} hiện tại, {to} vào khoảng {month}",
  },
  plan: {
    goalLose: "Mục tiêu: giảm {delta} vào khoảng {month}",
    goalGain: "Mục tiêu: tăng {delta} vào khoảng {month}",
    goalMaintain: "Mục tiêu: giữ cân nặng",
    rest: "Lúc nghỉ, cơ thể bạn đốt", activity: "Với mức vận động của bạn, khoảng", pace: "Điều chỉnh theo tốc độ của bạn", floor: "Mức sàn, không bao giờ thấp hơn", protein: "Đạm cần hướng tới",
  },
  targetSuggestion:  {
    down: "Mình gợi ý {weight}, tức xuống khoảng {pct}% — một mục tiêu đầu tiên hợp lý",
    up: "Mình gợi ý {weight}, tức lên khoảng {pct}% — một mục tiêu đầu tiên hợp lý",
  },
  stepper:  { continue: "Tiếp tục", less: "Bớt", more: "Thêm" },
  offerHeadline:  "Đạt {kg}kg vào {month}",
  planGoal: { metric: "Mục tiêu: giảm {n}kg vào {month}", imperial: "Mục tiêu: giảm {n}lb vào {month}" },
  snap: {
    title: "Chụp là xong",
    sub: "Một ảnh, một bữa",
    body: "Hướng camera vào đĩa ăn. Phần còn lại để mình lo.",
    bodyCounted: "Không cần cân, không phải gõ từng gam. Nhanh hơn tự đếm bằng tay.",
    bullets: ["Mỗi bữa được tính từ một tấm ảnh", "Kế hoạch của bạn luôn được cập nhật"],
    alt: "Một bát ngũ cốc trộn rau",
  },
  madeForYou: {
    title: "Lần trước điều gì cản bạn, và bây giờ có gì khác",
    youSaid: "Câu trả lời của bạn",
    now: {
      too_long: "Mỗi bữa một tấm ảnh. Mình nhận ra món ăn và số gam, bạn chỉ cần sửa chỗ nào chưa đúng.",
      forgot: "Nhắc vào bữa sáng, trưa và tối, chỉ khi bữa đó chưa được ghi.",
      invisible: "Mỗi bữa được đối chiếu ngay với mức của bạn: {kcal}kcal.",
      no_idea: "Hỏi chat nên ăn gì tiếp. Câu trả lời dựa trên phần còn lại trong ngày của bạn.",
      stressful: "Không cần cân, không cần gõ. Một tấm ảnh, một ghi chú ngắn là xong.",
      nobody: "Chat trả lời mọi câu hỏi về ăn uống, bất cứ lúc nào, dựa trên kế hoạch của chính bạn.",
      creeping: "Ghi cân nặng và xem xu hướng theo từng tuần, ngay cạnh những gì bạn đã ăn.",
      not_enough: "Mỗi bữa cho thấy phần còn lại trong ngày, để bạn biết mình còn nên ăn gì.",
    },
  },
  example: { title: "Một tấm ảnh cho bạn những gì", note: "Đây là ví dụ. Bữa của bạn được đối chiếu với kế hoạch của bạn.", protein: "Đạm", carbs: "Tinh bột", fat: "Chất béo" },
};

const ID: ChatCopy = {
  idlePlaceholder:  "Kirim pesan ke Calodex…",
  continueLabel: "Lanjutkan",
  saveKept: "Tidak bisa disimpan. Jawabanmu masih di sini. Lanjutkan akan mengirimnya lagi.",
  underAgeCard:  {
    title: "{app_name} untuk usia {age} ke atas",
    body: "Cara aplikasi ini menetapkan target kalori tidak dirancang untuk tubuh yang masih tumbuh.",
  },
  underAge:  {
    ask: "Maaf — aku harus berhenti di sini. Kalau tadi salah ketik, kirim saja umur aslimu.",
    confirm: "Itu umur asliku",
    placeholder: "Umurmu",
    stopped: [
      "Kalau begitu kita berhenti di sini. Aku sedang menghapus semua yang kamu ceritakan.",
      "Datang lagi saat {age} tahun, aku akan ada di sini.",
    ],
    endedPlaceholder: "{app_name} untuk usia {age} ke atas",
  },
  belowHealthy:  {
    title: "Aku tidak bisa menetapkan itu sebagai target",
    body: "Berat sehat terendah untuk tinggimu sekitar {kg}kg. Kami tidak menetapkan tujuan di bawah itu. Kalau kamu sedang menjalani hal lain bersama dokter, ikuti dokternya, bukan aplikasi ini.",
  },
  switched:  {
    lose: "Diganti — jadi menurunkan. Kamu ingin sampai di angka berapa, dalam kg? Lebih cepat bukan berarti lebih baik — hanya lebih sulit dijaga.",
  },
  capNoteTail:  " Itu sekitar {kg}kg per minggu.",
  goalEdit:  {
    cleared: "Berat targetmu sudah tidak cocok dengan tujuan itu, jadi dihapus — tetapkan yang baru.",
    worthSetting: "Tercatat. Tapi berat targetmu sudah tidak cocok dengan tujuanmu — sebaiknya tetapkan yang baru.",
  },
  target: {
    lowest: "{weight} · batas terendah kami",
    now: "{weight} · sekarang",
    nowLowest: "{weight} · sekarang · batas terendah kami",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} seminggu",
    rateSuffix: "seminggu",
    result: "{target} sekitar {month} · {kcal}kcal sehari",
    capMarker: "dibatasi pada {rate} seminggu",
    floorMarker: "tidak pernah di bawah {floor} · semua tempo sampai di sini",
    echo: "Dari {from} ke {to}.",
  },
  units: { years: "tahun", yearsCount: { other: "{n} tahun" } },
  baseline: {
    title: "Titik awalmu",
    bmi: "IMT",
    what: "Indeks massa tubuh",
    bands: { under: "di bawah 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 ke atas" },
  },
  prelim: {
    title: "Rencanamu",
    burn: "Kamu membakar",
    gap: "{delta} tempomu",
    eat: "Kamu makan",
    perDay: "kcal sehari",
    keepTitle: "Kamu membakar sekitar {burn}kcal",
  },
  ageWhy: "Metabolismemu berubah seiring usia, jadi kami memperhitungkannya",
  echo: {
    rest: "Saat istirahat: {rest}kcal sehari",
    days: "Harimu membakar {burn}kcal",
  },
  chart: {
    byEait: "dengan {app_name}",
    weightTrend: "Tren berat badan",
    without: "Tanpa",
    now: "Sekarang",
    later: "Nanti",
    twoWays: "Berat badan dari waktu ke waktu, digambar dua cara: dengan rencana dan tanpa",
    estimatedProgress: "Perkiraan progres",
    estimate: "Perkiraan",
    target: "Target {weight}",
        monthEstimate: "{month} · perkiraan",
    estimateAria: "Perkiraan berat: {from} sekarang, {to} sekitar {month}",
  },
  plan: {
    goalLose: "Target: turun {delta} pada {month}",
    goalGain: "Target: naik {delta} menjelang {month}",
    goalMaintain: "Target: pertahankan berat badan aku",
    rest: "Saat istirahat tubuhmu membakar", activity: "Dengan aktivitasmu, sekitar", pace: "Untuk tempomu, kami sesuaikan", floor: "Batas bawah yang tidak dilewati", protein: "Target protein",
  },
  targetSuggestion:  {
    down: "Kusarankan {weight}, turun sekitar {pct}% — target pertama yang bagus",
    up: "Kusarankan {weight}, naik sekitar {pct}% — target pertama yang bagus",
  },
  stepper:  { continue: "Lanjut", less: "Kurangi", more: "Tambah" },
  offerHeadline:  "Capai {kg}kg pada {month}",
  planGoal: { metric: "Target: turun {n}kg pada {month}", imperial: "Target: turun {n}lb pada {month}" },
  snap: {
    title: "Foto, beres",
    sub: "Satu foto, satu kali makan",
    body: "Arahkan kamera ke piringmu. Sisanya urusan kami.",
    bodyCounted: "Tanpa timbangan, tanpa mengetik gram. Lebih cepat daripada menghitung manual.",
    bullets: ["Setiap makanan dihitung dari satu foto", "Rencanamu selalu terbarui"],
    alt: "Semangkuk biji-bijian dan sayur",
  },
  madeForYou: {
    title: "Apa yang menghambatmu dulu, dan apa yang beda sekarang",
    youSaid: "Jawabanmu",
    now: {
      too_long: "Satu foto tiap makan. Kami kenali makanan dan gramnya, kamu tinggal koreksi.",
      forgot: "Pengingat saat sarapan, makan siang, dan makan malam, hanya kalau makan itu belum dicatat.",
      invisible: "Setiap makanan langsung dicek dengan targetmu: {kcal}kkal.",
      no_idea: "Tanya chat mau makan apa berikutnya. Jawabannya dari sisa jatah harimu.",
      stressful: "Tak perlu menimbang atau mengetik. Satu foto, catatan singkat, selesai.",
      nobody: "Chat menjawab pertanyaan soal makanan apa pun, kapan pun, dari rencanamu sendiri.",
      creeping: "Catat berat badanmu dan lihat trennya minggu demi minggu, di samping apa yang kamu makan.",
      not_enough: "Setiap makanan menunjukkan sisa jatah harimu, jadi kamu tahu apa yang masih perlu dimakan.",
    },
  },
  example: { title: "Yang kamu dapat dari satu foto", note: "Ini contoh. Punyamu dicek dengan rencanamu.", protein: "Protein", carbs: "Karbohidrat", fat: "Lemak" },
};

const RU: ChatCopy = {
  idlePlaceholder:  "Написать Calodex…",
  continueLabel: "Продолжить",
  saveKept: "Не удалось сохранить. Твой ответ всё ещё здесь. «Продолжить» отправит его снова.",
  underAgeCard:  {
    title: "{app_name} — с {age} лет",
    body: "То, как это приложение ставит цели по калориям, не рассчитано на тело, которое ещё растёт.",
  },
  underAge:  {
    ask: "Извини — здесь мне придётся остановиться. Если это опечатка, просто пришли настоящий возраст.",
    confirm: "Это мой настоящий возраст",
    placeholder: "Твой возраст",
    stopped: [
      "Тогда на этом мы остановимся. Я удаляю все твои ответы.",
      "Возвращайся в {age} — я буду здесь.",
    ],
    endedPlaceholder: "{app_name} — с {age} лет",
  },
  belowHealthy:  {
    title: "Не могу поставить это как цель",
    body: "Самый низкий здоровый вес для твоего роста — около {kg}кг. Ниже мы цель не ставим. Если ты работаешь над чем-то другим с врачом, слушай его, а не это приложение.",
  },
  switched:  {
    lose: "Переключил — значит худеем. Куда хочешь прийти, в кг? Быстрее здесь не значит лучше — просто труднее удержать.",
  },
  capNoteTail:  " Это примерно {kg}кг в неделю.",
  goalEdit:  {
    cleared: "Твой целевой вес больше не подходил к этой цели, поэтому он сброшен — поставь новый.",
    worthSetting: "Записал. Правда, целевой вес больше не сходится с твоей целью — стоит поставить новый.",
  },
  target: {
    lowest: "{weight} · минимум, который мы задаём",
    now: "{weight} · сейчас",
    nowLowest: "{weight} · сейчас · минимум, который мы задаём",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} в неделю",
    rateSuffix: "в неделю",
    // The month stays NOMINATIVE ("это примерно январь 2027"), like the old projection line —
    // CLDR gives us no declension to put after «к».
    result: "{target} · ориентир — {month} · {kcal}ккал в день",
    capMarker: "ограничено до {rate} в неделю",
    floorMarker: "никогда ниже {floor} · при любом темпе",
    echo: "С {from} до {to}.",
  },
  units: { years: "лет", yearsCount: { one: "{n} год", few: "{n} года", many: "{n} лет", other: "{n} года" } },
  baseline: {
    title: "Твоя точка отсчёта",
    bmi: "ИМТ",
    what: "Индекс массы тела",
    bands: { under: "ниже 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 и выше" },
  },
  prelim: {
    title: "Твой план",
    burn: "Ты сжигаешь",
    gap: "{delta} твой темп",
    eat: "Ты ешь",
    perDay: "ккал в день",
    keepTitle: "Ты сжигаешь около {burn}ккал",
  },
  ageWhy: "С возрастом обмен веществ меняется, мы это учитываем",
  echo: {
    rest: "В покое: {rest}ккал в день",
    days: "Твои дни сжигают {burn}ккал",
  },
  chart: {
    byEait: "с {app_name}",
    weightTrend: "Динамика веса",
    without: "Без",
    now: "Сейчас",
    later: "Позже",
    twoWays: "Вес со временем — с планом и без него",
    estimatedProgress: "Оценка прогресса",
    estimate: "Оценка",
    target: "Цель {weight}",
        monthEstimate: "{month} · оценка",
    estimateAria: "Оценка веса: {from} сейчас, {to} — {month}",
  },
  plan: {
    goalLose: "Цель: сбросить {delta} · ориентир — {month}",
    goalGain: "Цель: набрать {delta} · ориентир — {month}",
    goalMaintain: "Цель: сохранить вес",
    rest: "В покое твоё тело сжигает", activity: "С твоей активностью — около", pace: "Под твой темп корректируем", floor: "Порог, ниже которого не идём", protein: "Белок — ориентир",
  },
  targetSuggestion:  {
    down: "Предлагаю {weight} — примерно на {pct}% меньше, хорошая первая цель",
    up: "Предлагаю {weight} — примерно на {pct}% больше, хорошая первая цель",
  },
  stepper:  { continue: "Продолжить", less: "Меньше", more: "Больше" },
  offerHeadline:  "Цель {kg}кг. Срок: {month}",
  planGoal: {
    metric: "Цель: минус {n}кг. Срок: {month}",
    // The SYMBOL, as every other language writes it: the word "фунтов" is the genitive plural and
    // reads wrong beside 1 or 2–4, which no amount of {n} fixes from inside the template.
    imperial: "Цель: минус {n}lb. Срок: {month}",
  },
  snap: {
    title: "Фото — и готово",
    sub: "Одно фото — один приём пищи",
    body: "Наведи камеру на тарелку. Остальное — за нами.",
    bodyCounted: "Без весов и ввода граммов. Быстрее, чем считать вручную.",
    bullets: ["Каждый приём пищи посчитан по одному фото", "Твой план всегда актуален"],
    alt: "Боул с крупой",
  },
  madeForYou: {
    title: "Что мешало в прошлый раз и что изменилось теперь",
    youSaid: "Твой ответ",
    now: {
      too_long: "Одно фото на приём пищи. Мы называем продукты и граммы, а ты поправляешь что угодно.",
      forgot: "Напоминание в завтрак, обед и ужин — только если этот приём пищи ещё не записан.",
      invisible: "Каждый приём пищи сразу сверяется с твоей нормой: {kcal}ккал.",
      no_idea: "Спроси в чате, что съесть дальше. Ответ учитывает, сколько осталось на сегодня.",
      stressful: "Ничего не нужно взвешивать или вводить. Фото, короткая заметка — и всё.",
      nobody: "Чат ответит на любой вопрос о еде в любое время, исходя из твоего плана.",
      creeping: "Записывай вес и смотри тренд по неделям рядом с тем, что было в тарелке.",
      not_enough: "Каждый приём пищи показывает, сколько осталось на день, — видно, что ещё стоит съесть.",
    },
  },
  example: { title: "Что даёт одно фото", note: "Это пример. Твои сверяются с твоим планом.", protein: "Белки", carbs: "Углеводы", fat: "Жиры" },
};

const SQ: ChatCopy = {
  idlePlaceholder:  "Mesazh për Calodex…",
  continueLabel: "Vazhdo",
  saveKept: "Nuk u ruajt dot. Përgjigja jote është ende këtu. Vazhdo e dërgon sërish.",
  underAgeCard:  {
    title: "{app_name} është për {age} e më lart",
    body: "Mënyra si ky aplikacion vendos qëllimet kalorike s’është menduar për një trup që ende rritet.",
  },
  underAge:  {
    ask: "Më vjen keq — duhet të ndalem këtu. Nëse na solli këtu një shtypje e gabuar, më dërgo thjesht moshën tënde të vërtetë.",
    confirm: "Kjo është mosha ime e vërtetë",
    placeholder: "Mosha jote",
    stopped: [
      "Atëherë këtu ndalemi. Po fshij gjithçka më the.",
      "Kthehu në {age} — do të jem këtu.",
    ],
    endedPlaceholder: "{app_name} është për {age} e më lart",
  },
  belowHealthy:  {
    title: "Nuk mund ta vendos këtë si qëllim",
    body: "Pesha më e ulët e shëndetshme për gjatësinë tënde është rreth {kg}kg. Nuk vendosim qëllim nën të. Nëse po punon me një mjek për diçka tjetër, ndiqe atë, jo këtë aplikacion.",
  },
  switched:  {
    lose: "U ndërrua — humbja e peshës pra. Ku do të doje të arrish, në kg? Më shpejt këtu s’është më mirë — thjesht mbajtja është më e vështirë.",
  },
  capNoteTail:  " Kjo është rreth {kg}kg në javë.",
  goalEdit:  {
    cleared: "Pesha jote e qëllimit s’i përshtatej më asaj qëllimi, ndaj u pastrua — vendos një të re.",
    worthSetting: "U regjistrua. Por pesha e qëllimit s’i përshtatet më qëllimit tënd — ia vlen të vendosësh një të re.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · më e ulëta që vendosim",
    now: "{weight} · tani",
    nowLowest: "{weight} · tani · më e ulëta që vendosim",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} në javë",
    rateSuffix: "në javë",
    result: "{target} rreth {month} · {kcal}kcal në ditë",
    capMarker: "kufizuar te {rate} në javë",
    floorMarker: "kurrë nën {floor} · çdo ritëm mbërrin këtu",
    echo: "Nga {from} në {to}.",
  },
  units: { years: "vjet", yearsCount: { one: "{n} vit", other: "{n} vjet" } },
  baseline: {
    title: "Nga ku nis",
    bmi: "ITM",
    what: "Indeksi i masës trupore",
    bands: { under: "nën 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 e më lart" },
  },
  prelim: {
    title: "Plani yt",
    burn: "Ti djeg",
    gap: "{delta} ritmi yt",
    eat: "Ti ha",
    perDay: "kcal në ditë",
    keepTitle: "Djeg rreth {burn}kcal",
  },
  ageWhy: "Metabolizmi yt ndryshon me moshën — kështu që e marrim parasysh",
  echo: {
    rest: "Në pushim: {rest}kcal në ditë",
    days: "Ditët e tua djegin {burn}kcal",
  },
  chart: {
    byEait: "me {app_name}",
    weightTrend: "Trendi i peshës",
    without: "Pa",
    now: "Tani",
    later: "Më vonë",
    twoWays: "Pesha me kohën, vizatuar në dy mënyra: me plan dhe pa",
    estimatedProgress: "Përparimi i parashikuar",
    estimate: "Vlerësim",
    target: "Qëllimi {weight}",
        monthEstimate: "{month} · vlerësim",
    estimateAria: "Pesha e parashikuar: {from} tani, {to} rreth {month}",
  },
  plan: {
    goalLose: "Qëllimi: humb {delta} deri {month}",
    goalGain: "Qëllimi: shto {delta} deri {month}",
    goalMaintain: "Qëllimi: ruaje peshën time",
    rest: "Trupi yt në pushim djeg", activity: "Me aktivitetin tënd, rreth", pace: "Për ritmin tënd, e rregullojmë", floor: "Pragu që s’e kalojmë", protein: "Proteina për të synuar",
  },
  targetSuggestion:  {
    down: "Sugjeroj {weight} — rreth {pct}% poshtë, një qëllim i parë i mirë",
    up: "Sugjeroj {weight} — rreth {pct}% lart, një qëllim i parë i mirë",
  },
  stepper:  { continue: "Vazhdo", less: "Më pak", more: "Më shumë" },
  offerHeadline:  "{kg}kg deri në {month}",
  planGoal: { metric: "Qëllimi: humb {n}kg deri {month}", imperial: "Qëllimi: humb {n} funt deri {month}" },
  snap: {
    title: "Një foto dhe gati",
    sub: "Një foto, një vakt",
    body: "Drejtoje kamerën te pjata. Pjesën tjetër e bëjmë ne.",
    bodyCounted: "Pa peshore, pa shtypur gramë. Më shpejt se numërimi me dorë.",
    bullets: ["Çdo vakt i llogaritur nga një foto", "Plani yt, gjithmonë i përditësuar"],
    alt: "Një tas me drithëra",
  },
  madeForYou: {
    title: "Çfarë të ndaloi herën e kaluar dhe çfarë ndryshon tani",
    youSaid: "Ti the",
    now: {
      too_long: "Një foto për çdo vakt. Ne emërtojmë ushqimet dhe gramët, ti rregullon çfarë të duash.",
      forgot: "Një kujtesë në mëngjes, drekë dhe darkë, vetëm nëse ai vakt s’është shënuar ende.",
      invisible: "Çdo vakt krahasohet me {kcal}kcal e tua sapo e shënon.",
      no_idea: "Pyet chat-in çfarë të hash më pas. Përgjigjet sipas asaj që të ka mbetur nga dita.",
      stressful: "Asgjë për të peshuar apo shkruar. Një foto, një shënim i shkurtër dhe mbarove.",
      nobody: "Chat-i u përgjigjet pyetjeve për ushqimin në çdo kohë, sipas planit tënd.",
      creeping: "Shëno peshën dhe shih ecurinë javë pas jave, pranë asaj që ke ngrënë.",
      not_enough: "Çdo vakt tregon sa të ka mbetur nga dita, që të shohësh çfarë mund të hash ende.",
    },
  },
  example: { title: "Çfarë të jep një foto", note: "Një shembull. Vaktet e tua krahasohen me planin tënd.", protein: "Proteina", carbs: "Karbohidrate", fat: "Yndyrë" },
};

const BG: ChatCopy = {
  idlePlaceholder:  "Съобщение до Calodex…",
  continueLabel: "Продължи",
  saveKept: "Не успя да се запази. Отговорът ти е още тук. „Продължи“ ще го изпрати пак.",
  underAgeCard:  {
    title: "{app_name} е за {age} и повече години",
    body: "Начинът, по който това приложение задава калорични цели, не е предназначен за тяло, което още расте.",
  },
  underAge:  {
    ask: "Съжалявам — тук трябва да спра. Ако дотук ни докара печатна грешка, просто ми изпрати истинската си възраст.",
    confirm: "Това е истинската ми възраст",
    placeholder: "Твоята възраст",
    stopped: [
      "Тогава тук спираме. Изтривам всичко, което ми каза.",
      "Върни се на {age} — ще съм тук.",
    ],
    endedPlaceholder: "{app_name} е за {age} и повече години",
  },
  belowHealthy:  {
    title: "Не мога да задам това като цел",
    body: "Най-ниското здравословно тегло за твоя ръст е около {kg}кг. Няма да задаваме цел под него. Ако работиш с лекар върху нещо различно, следвай него, а не това приложение.",
  },
  switched:  {
    lose: "Смених — значи отслабване. Къде искаш да стигнеш, в кг? По-бързо тук не е по-добре — просто е по-трудно да се задържи.",
  },
  capNoteTail:  " Това е около {kg}кг на седмица.",
  goalEdit:  {
    cleared: "Целевото ти тегло вече не отговаряше на тази цел, затова е изчистено — задай ново.",
    worthSetting: "Записах. Обаче целевото ти тегло вече не пасва на целта — струва си да зададеш ново.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · най-ниското, което задаваме",
    now: "{weight} · сега",
    nowLowest: "{weight} · сега · най-ниското, което задаваме",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} на седмица",
    rateSuffix: "на седмица",
    result: "{target} · около {month} · {kcal}ккал на ден",
    capMarker: "ограничено до {rate} на седмица",
    floorMarker: "никога под {floor} · всяко темпо стига тук",
    echo: "От {from} до {to}.",
  },
  units: { years: "години", yearsCount: { one: "{n} година", other: "{n} години" } },
  baseline: {
    title: "Откъде тръгваш",
    bmi: "ИТМ",
    what: "Индекс на телесната маса",
    bands: { under: "под 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 и повече" },
  },
  prelim: {
    title: "Твоят план",
    burn: "Ти изгаряш",
    gap: "{delta} твоето темпо",
    eat: "Ти ядеш",
    perDay: "ккал на ден",
    keepTitle: "Изгаряш около {burn}ккал",
  },
  ageWhy: "Обмяната на веществата се мени с възрастта — затова я отчитаме",
  echo: {
    rest: "В покой: {rest}ккал на ден",
    days: "Дните ти изгарят {burn}ккал",
  },
  chart: {
    byEait: "с {app_name}",
    weightTrend: "Динамика на теглото",
    without: "Без",
    now: "Сега",
    later: "По-късно",
    twoWays: "Теглото във времето, начертано по два начина: с план и без",
    estimatedProgress: "Очакван напредък",
    estimate: "Оценка",
    target: "Цел {weight}",
        monthEstimate: "{month} · оценка",
    estimateAria: "Очаквано тегло: {from} сега, {to} — около {month}",
  },
  plan: {
    goalLose: "Цел: отслабване с {delta} до {month}",
    goalGain: "Цел: наддаване с {delta} до {month}",
    goalMaintain: "Цел: поддържане на теглото ми",
    rest: "Тялото ти в покой изгаря", activity: "С твоята активност — около", pace: "Към твоето темпо коригираме", floor: "Прагът, който няма да прекрачим", protein: "Протеин — ориентир",
  },
  targetSuggestion:  {
    down: "Предлагам {weight} — около {pct}% надолу, добра първа цел",
    up: "Предлагам {weight} — около {pct}% нагоре, добра първа цел",
  },
  stepper:  { continue: "Продължи", less: "По-малко", more: "Повече" },
  offerHeadline:  "Стигни {kg}кг до {month}",
  planGoal: { metric: "Цел: отслабване с {n}кг до {month}", imperial: "Цел: отслабване с {n} паунда до {month}" },
  snap: {
    title: "Снимка и готово",
    sub: "Една снимка, едно хранене",
    body: "Насочи камерата към чинията. Останалото е наша грижа.",
    bodyCounted: "Без кантар и въвеждане на грамове. По-бързо от броенето на ръка.",
    bullets: ["Всяко хранене се изчислява от една снимка", "Планът ти винаги е актуален"],
    alt: "Купа със зърнени храни",
  },
  madeForYou: {
    title: "Какво те спря миналия път и какво е различно сега",
    youSaid: "Твоят отговор",
    now: {
      too_long: "Една снимка на хранене. Ние разпознаваме храните и грамовете, а ти поправяш каквото трябва.",
      forgot: "Напомняне за закуска, обяд и вечеря — само ако това хранене още не е записано.",
      invisible: "Всяко хранене веднага се сверява с нормата ти: {kcal}ккал.",
      no_idea: "Питай чата какво да хапнеш след това. Отговорът е според това, което остава от деня ти.",
      stressful: "Нищо за теглене или писане. Снимка, кратка бележка и толкова.",
      nobody: "Чатът отговаря на всеки въпрос за храна по всяко време, според твоя план.",
      creeping: "Записвай теглото си и следи тенденцията седмица по седмица до това, което е било в чинията.",
      not_enough: "Всяко хранене показва какво остава от деня, така че виждаш какво още да хапнеш.",
    },
  },
  example: { title: "Какво дава една снимка", note: "Това е пример. Твоите се сверяват с твоя план.", protein: "Протеини", carbs: "Въглехидрати", fat: "Мазнини" },
};

const TE: ChatCopy = {
  idlePlaceholder:  "Calodexకు మెసేజ్ పంపండి…",
  continueLabel: "కొనసాగించండి",
  saveKept: "అది సేవ్ కాలేదు. మీ సమాధానం ఇంకా ఇక్కడే ఉంది. \"కొనసాగించండి\" నొక్కితే అది మళ్ళీ పంపబడుతుంది.",
  underAgeCard:  {
    title: "{app_name} {age} ఏళ్లు, అంతకంటే ఎక్కువ వయసు వారి కోసం",
    body: "ఈ యాప్ కేలరీ లక్ష్యాలను నిర్ణయించే విధానం ఇంకా ఎదుగుతున్న శరీరం కోసం రూపొందించబడలేదు.",
  },
  underAge:  {
    ask: "క్షమించండి — నేను ఇక్కడే ఆపాలి. టైపింగ్ పొరపాటు వల్ల ఇలా జరిగితే, మీ అసలు వయసు పంపండి.",
    confirm: "అదే నా అసలు వయసు",
    placeholder: "మీ వయసు",
    stopped: [
      "అయితే మనం ఇక్కడే ఆగుదాం. మీరు చెప్పినవన్నీ తొలగిస్తున్నాను.",
      "{age} ఏళ్లు వచ్చాక తిరిగి రండి, నేను ఇక్కడే ఉంటాను.",
    ],
    endedPlaceholder: "{app_name} {age} ఏళ్లు, అంతకంటే ఎక్కువ వయసు వారి కోసం",
  },
  belowHealthy:  {
    title: "దాన్ని లక్ష్యంగా పెట్టలేను",
    body: "మీ ఎత్తుకు అత్యల్ప ఆరోగ్యకరమైన బరువు సుమారు {kg} kg. దాని కంటే తక్కువ లక్ష్యాన్ని మేము పెట్టము. మీరు డాక్టర్‌తో కలిసి వేరే దానిపై పని చేస్తుంటే, ఈ యాప్ కాదు, వారి సలహాను పాటించండి.",
  },
  switched:  {
    lose: "మార్చాను — అయితే బరువు తగ్గడమే. మీరు ఎంత బరువుకు చేరాలనుకుంటున్నారు, kgలో? ఇక్కడ వేగంగా ఉండటం మెరుగు కాదు — దాన్ని నిలబెట్టుకోవడం కష్టం అవుతుంది, అంతే.",
  },
  capNoteTail:  " అది వారానికి సుమారు {kg} kg.",
  goalEdit:  {
    cleared: "మీ లక్ష్య బరువు ఇకపై ఆ లక్ష్యానికి సరిపోలేదు, అందుకే అది తీసివేయబడింది — కొత్తది సెట్ చేయండి.",
    worthSetting: "నమోదైంది. కానీ మీ లక్ష్య బరువు ఇకపై మీ లక్ష్యానికి సరిపోదు — కొత్తది సెట్ చేయడం మంచిది.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · మేము పెట్టే కనిష్ఠం",
    now: "{weight} · ఇప్పుడు",
    nowLowest: "{weight} · ఇప్పుడు · మేము పెట్టే కనిష్ఠం",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "వారానికి {rate}",
    rateSuffix: "వారానికి",
    result: "సుమారు {month} నాటికి {target} · రోజుకు {kcal}kcal",
    capMarker: "పరిమితం చేయబడింది: వారానికి {rate}",
    floorMarker: "ఎప్పుడూ {floor} కంటే తక్కువ కాదు · ఏ వేగమైనా ఇక్కడికే చేరుతుంది",
    echo: "{from} నుండి {to} వరకు.",
  },
  units: { years: "ఏళ్లు", yearsCount: { one: "{n} ఏడాది", other: "{n} ఏళ్లు" } },
  baseline: {
    title: "మీ ప్రారంభ స్థాయి",
    bmi: "BMI",
    what: "బాడీ మాస్ ఇండెక్స్",
    bands: { under: "18.5 కంటే తక్కువ", healthy: "18.5–24.9", over: "25–29.9", obese: "30 మరియు అంతకంటే ఎక్కువ" },
  },
  prelim: {
    title: "మీ ప్రణాళిక",
    burn: "మీరు ఖర్చు చేసేది",
    gap: "{delta} మీ వేగం",
    eat: "మీరు తింటారు",
    perDay: "kcal రోజుకు",
    keepTitle: "మీరు సుమారు {burn}kcal ఖర్చు చేస్తారు",
  },
  ageWhy: "వయసుతో పాటు మీ జీవక్రియ మారుతుంది, అందుకే దాన్ని లెక్కలోకి తీసుకుంటాం",
  echo: {
    rest: "విశ్రాంతిలో: రోజుకు {rest}kcal",
    days: "మీ రోజులు {burn}kcal ఖర్చు చేస్తాయి",
  },
  chart: {
    byEait: "{app_name}తో",
    weightTrend: "బరువు ధోరణి",
    without: "లేకుండా",
    now: "ఇప్పుడు",
    later: "తర్వాత",
    twoWays: "కాలక్రమేణా బరువు, రెండు విధాలుగా: ప్లాన్‌తో, ప్లాన్ లేకుండా",
    estimatedProgress: "అంచనా ప్రోగ్రెస్",
    estimate: "అంచనా",
    target: "లక్ష్యం {weight}",
        monthEstimate: "{month} · అంచనా",
    estimateAria: "అంచనా బరువు: ఇప్పుడు {from}, సుమారు {month} నాటికి {to}",
  },
  plan: {
    goalLose: "లక్ష్యం: −{delta} · {month} నాటికి",
    goalGain: "లక్ష్యం: +{delta} · {month} నాటికి",
    goalMaintain: "లక్ష్యం: నా బరువును నిలుపుకోవడం",
    rest: "విశ్రాంతిలో మీ శరీరం ఖర్చు చేసేది", activity: "మీ కార్యకలాపంతో, సుమారు", pace: "మీ వేగానికి తగ్గట్టు మేము చేసే సర్దుబాటు", floor: "మేము దాటని కనీస పరిమితి", protein: "లక్ష్యంగా పెట్టుకోవాల్సిన ప్రోటీన్",
  },
  targetSuggestion:  {
    down: "{weight} సూచిస్తున్నాను, సుమారు {pct}% తక్కువ, మంచి మొదటి లక్ష్యం",
    up: "{weight} సూచిస్తున్నాను, సుమారు {pct}% ఎక్కువ, మంచి మొదటి లక్ష్యం",
  },
  stepper:  { continue: "కొనసాగించండి", less: "తక్కువ", more: "ఎక్కువ" },
  offerHeadline:  "లక్ష్యం: {month} నాటికి {kg} kg",
  planGoal: { metric: "లక్ష్యం: −{n} kg · {month} నాటికి", imperial: "లక్ష్యం: −{n} lb · {month} నాటికి" },
  snap: {
    title: "ఫోటో తీయండి, అంతే",
    sub: "ఒక ఫోటో, ఒక భోజనం",
    body: "కెమెరాను మీ ప్లేట్ వైపు చూపండి. మిగతాది మేం చూసుకుంటాం.",
    bodyCounted: "త్రాసు అక్కర్లేదు, గ్రాములు టైప్ చేయక్కర్లేదు. చేత్తో లెక్కపెట్టడం కంటే వేగం.",
    bullets: ["ప్రతి భోజనం ఒక్క ఫోటోతో లెక్కించబడుతుంది", "మీ ప్లాన్, ఎప్పుడూ అప్‌డేట్‌గా"],
    alt: "ధాన్యాల బౌల్",
  },
  madeForYou: {
    title: "గతసారి ఏది ఆపింది, ఇప్పుడు ఏం మారింది",
    youSaid: "మీ సమాధానం",
    now: {
      too_long: "ప్రతి భోజనానికి ఒక ఫోటో. ఆహారాలు, గ్రాములు మేం చెప్తాం, ఏదైనా మీరు సరిచేయవచ్చు.",
      forgot: "బ్రేక్‌ఫాస్ట్, లంచ్, డిన్నర్ సమయంలో ఒక రిమైండర్, ఆ భోజనం ఇంకా లాగ్ కాకపోతే మాత్రమే.",
      invisible: "ప్రతి భోజనం లాగ్ చేసిన వెంటనే మీ {kcal}kcal తో సరిచూడబడుతుంది.",
      no_idea: "తర్వాత ఏం తినాలో చాట్‌ను అడగండి. మీ రోజులో మిగిలిన దాన్ని బట్టి అది సమాధానం ఇస్తుంది.",
      stressful: "తూకం వేయాల్సింది లేదు, టైప్ చేయాల్సింది లేదు. ఒక ఫోటో, చిన్న నోట్, అయిపోయింది.",
      nobody: "ఆహారం గురించి ఏ ప్రశ్నకైనా, ఎప్పుడైనా, మీ సొంత ప్లాన్ ఆధారంగా చాట్ సమాధానం ఇస్తుంది.",
      creeping: "మీ బరువు లాగ్ చేసి, వారం వారం ట్రెండ్ చూడండి, మీరు తిన్న దాని పక్కనే.",
      not_enough: "ప్రతి భోజనం మీ రోజులో ఎంత మిగిలిందో చూపిస్తుంది, కాబట్టి ఇంకా ఏం తినాలో తెలుస్తుంది.",
    },
  },
  example: { title: "ఒక్క ఫోటో మీకు ఏమిస్తుంది", note: "ఇది ఒక ఉదాహరణ. మీ భోజనాలు మీ ప్లాన్‌తో సరిచూడబడతాయి.", protein: "ప్రోటీన్", carbs: "కార్బ్స్", fat: "ఫ్యాట్" },
};

const TA: ChatCopy = {
  idlePlaceholder:  "Calodex-க்குச் செய்தி…",
  continueLabel: "தொடர்க",
  saveKept: "அதைச் சேமிக்க முடியவில்லை. உங்கள் பதில் இன்னும் இங்கே உள்ளது. தொடர்க என்பதை அழுத்தினால் மீண்டும் அனுப்பப்படும்.",
  underAgeCard:  {
    title: "{app_name} {age} வயது மற்றும் அதற்கு மேற்பட்டவர்களுக்கானது",
    body: "இந்த ஆப் கலோரி இலக்குகளை அமைக்கும் முறை, இன்னும் வளர்ந்து வரும் உடலுக்காக வடிவமைக்கப்படவில்லை.",
  },
  underAge:  {
    ask: "மன்னிக்கவும் — இங்கே நிறுத்த வேண்டும். தட்டச்சுப் பிழையால் இப்படி ஆனது என்றால், உங்கள் உண்மையான வயதை அனுப்புங்கள்.",
    confirm: "அதுதான் என் உண்மையான வயது",
    placeholder: "உங்கள் வயது",
    stopped: [
      "அப்படியென்றால் இங்கே நிறுத்துகிறோம். நீங்கள் சொன்ன அனைத்தையும் நீக்குகிறேன்.",
      "{age} வயதில் திரும்பி வாருங்கள், நான் இங்கே இருப்பேன்.",
    ],
    endedPlaceholder: "{app_name} {age} வயது மற்றும் அதற்கு மேற்பட்டவர்களுக்கானது",
  },
  belowHealthy:  {
    title: "அதை இலக்காக அமைக்க முடியாது",
    body: "உங்கள் உயரத்திற்கான மிகக் குறைந்த ஆரோக்கியமான எடை சுமார் {kg} kg. அதற்குக் கீழ் இலக்கை அமைக்க மாட்டோம். வேறு ஏதாவது திட்டத்தில் மருத்துவருடன் இணைந்து செயல்பட்டால், இந்த ஆப்பை விட அவரது ஆலோசனையைப் பின்பற்றுங்கள்.",
  },
  switched:  {
    lose: "மாற்றப்பட்டது — எடை குறைப்புதான். எந்த எடையை அடைய விரும்புகிறீர்கள், kg-இல்? இங்கே வேகமாகச் செல்வது சிறந்தது அல்ல — தக்கவைப்பதுதான் கடினமாகும்.",
  },
  capNoteTail:  " அது வாரத்திற்குச் சுமார் {kg} kg.",
  goalEdit:  {
    cleared: "உங்கள் இலக்கு எடை அந்தக் குறிக்கோளுக்குப் பொருந்தவில்லை, அதனால் அது அகற்றப்பட்டது — புதிய ஒன்றை அமையுங்கள்.",
    worthSetting: "பதிவுசெய்யப்பட்டது. ஆனால் உங்கள் இலக்கு எடை இப்போது உங்கள் குறிக்கோளுக்குப் பொருந்தவில்லை — புதிய ஒன்றை அமைப்பது நல்லது.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · நாங்கள் அமைக்கும் குறைந்தபட்சம்",
    now: "{weight} · இப்போது",
    nowLowest: "{weight} · இப்போது · நாங்கள் அமைக்கும் குறைந்தபட்சம்",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "வாரத்திற்கு {rate}",
    rateSuffix: "வாரத்திற்கு",
    result: "{month} வாக்கில் {target} · ஒரு நாளைக்கு {kcal}kcal",
    capMarker: "வரம்பிடப்பட்டது: வாரத்திற்கு {rate}",
    floorMarker: "எப்போதும் குறைந்தது {floor} · எல்லா வேகமும் இங்கே வந்து சேரும்",
    echo: "{from} முதல் {to} வரை.",
  },
  units: { years: "ஆண்டுகள்", yearsCount: { one: "{n} ஆண்டு", other: "{n} ஆண்டுகள்" } },
  baseline: {
    title: "உங்கள் தொடக்க நிலை",
    bmi: "BMI",
    what: "உடல் நிறை குறியீட்டெண்",
    bands: { under: "18.5-க்குக் கீழ்", healthy: "18.5–24.9", over: "25–29.9", obese: "30 மற்றும் அதற்கு மேல்" },
  },
  prelim: {
    title: "உங்கள் திட்டம்",
    burn: "நீங்கள் எரிப்பது",
    gap: "{delta} உங்கள் வேகம்",
    eat: "நீங்கள் சாப்பிடுவது",
    perDay: "kcal ஒரு நாளைக்கு",
    keepTitle: "நீங்கள் சுமார் {burn}kcal எரிக்கிறீர்கள்",
  },
  ageWhy: "வயதுடன் உங்கள் வளர்சிதை மாற்றம் மாறுகிறது, அதனால் அதைக் கணக்கில் கொள்கிறோம்",
  echo: {
    rest: "ஓய்வில்: ஒரு நாளைக்கு {rest}kcal",
    days: "உங்கள் நாட்கள் {burn}kcal எரிக்கின்றன",
  },
  chart: {
    byEait: "{app_name} உடன்",
    weightTrend: "எடைப் போக்கு",
    without: "இல்லாமல்",
    now: "இப்போது",
    later: "பின்னர்",
    twoWays: "காலப்போக்கில் எடை, இரண்டு விதமாக: திட்டத்துடனும் திட்டம் இல்லாமலும்",
    estimatedProgress: "மதிப்பிடப்பட்ட முன்னேற்றம்",
    estimate: "மதிப்பீடு",
    target: "இலக்கு {weight}",
        monthEstimate: "{month} · மதிப்பீடு",
    estimateAria: "மதிப்பிடப்பட்ட எடை: இப்போது {from}, {month} வாக்கில் {to}",
  },
  plan: {
    goalLose: "இலக்கு: −{delta} · {month} வரை",
    goalGain: "இலக்கு: +{delta} · {month} வரை",
    goalMaintain: "இலக்கு: என் எடையைத் தக்கவைப்பது",
    rest: "ஓய்வில் உங்கள் உடல் எரிப்பது", activity: "உங்கள் செயல்பாட்டுடன், சுமார்", pace: "உங்கள் வேகத்திற்கு ஏற்ப, சரிசெய்கிறோம்", floor: "நாங்கள் கடக்காத குறைந்தபட்ச வரம்பு", protein: "இலக்காகக் கொள்ள வேண்டிய புரதம்",
  },
  targetSuggestion:  {
    down: "நான் பரிந்துரைப்பது {weight}, சுமார் {pct}% குறைவு, நல்ல முதல் இலக்கு",
    up: "நான் பரிந்துரைப்பது {weight}, சுமார் {pct}% அதிகம், நல்ல முதல் இலக்கு",
  },
  stepper:  { continue: "தொடர்க", less: "குறைவு", more: "அதிகம்" },
  offerHeadline:  "{month} க்குள் {kg} kg-ஐ அடையுங்கள்",
  planGoal: { metric: "இலக்கு: −{n} kg · {month} வரை", imperial: "இலக்கு: −{n} lb · {month} வரை" },
  snap: {
    title: "ஒரு படம், அவ்வளவுதான்",
    sub: "ஒரு படம், ஒரு உணவு",
    body: "கேமராவை உங்கள் தட்டை நோக்கிக் காட்டுங்கள். மீதியை நாங்கள் பார்த்துக்கொள்கிறோம்.",
    bodyCounted: "எடைத்தராசு இல்லை, கிராம் தட்டச்சு இல்லை. கையால் கணக்கிடுவதைவிட வேகம்.",
    bullets: ["ஒவ்வொரு உணவும் ஒரே படத்திலிருந்து கணக்கிடப்படும்", "உங்கள் திட்டம், எப்போதும் புதுப்பிக்கப்பட்டது"],
    alt: "தானியக் கிண்ணம்",
  },
  madeForYou: {
    title: "கடந்த முறை எது தடுத்தது, இப்போது என்ன மாறியுள்ளது",
    youSaid: "உங்கள் பதில்",
    now: {
      too_long: "ஒரு உணவுக்கு ஒரு படம். உணவுகளையும் கிராம்களையும் நாங்கள் சொல்கிறோம், எதையும் நீங்கள் திருத்தலாம்.",
      forgot: "காலை, மதியம், இரவு உணவு நேரத்தில் ஒரு நினைவூட்டல், அந்த உணவு இன்னும் பதிவாகாவிட்டால் மட்டும்.",
      invisible: "ஒவ்வொரு உணவும் பதிவு செய்த உடனே உங்கள் {kcal}kcal-உடன் சரிபார்க்கப்படும்.",
      no_idea: "அடுத்து என்ன சாப்பிடலாம் என்று சாட்டிடம் கேளுங்கள். உங்கள் நாளில் மீதமிருப்பதை வைத்து அது பதில் சொல்லும்.",
      stressful: "எடை போடவோ தட்டச்சு செய்யவோ தேவையில்லை. ஒரு படம், ஒரு சிறு குறிப்பு, முடிந்தது.",
      nobody: "உணவு பற்றிய எந்தக் கேள்விக்கும் சாட் பதில் சொல்லும், எந்த நேரத்திலும், உங்கள் சொந்தத் திட்டத்திலிருந்து.",
      creeping: "உங்கள் எடையைப் பதிவு செய்து, வாரா வாரம் போக்கைப் பாருங்கள், நீங்கள் சாப்பிட்டதன் அருகிலேயே.",
      not_enough: "ஒவ்வொரு உணவிலும் நாளில் எவ்வளவு மீதம் என்று தெரியும், அதனால் இன்னும் என்ன சாப்பிட வேண்டும் என்று புரியும்.",
    },
  },
  example: { title: "ஒரு படம் உங்களுக்கு என்ன தரும்", note: "இது ஒரு எடுத்துக்காட்டு. உங்கள் உணவுகள் உங்கள் திட்டத்துடன் சரிபார்க்கப்படும்.", protein: "புரதம்", carbs: "கார்ப்ஸ்", fat: "கொழுப்பு" },
};

const PA: ChatCopy = {
  idlePlaceholder:  "Calodex ਨੂੰ ਮੈਸੇਜ ਕਰੋ…",
  continueLabel: "ਜਾਰੀ ਰੱਖੋ",
  saveKept: "ਇਹ ਸੇਵ ਨਹੀਂ ਹੋ ਸਕਿਆ। ਤੁਹਾਡਾ ਜਵਾਬ ਹਾਲੇ ਵੀ ਇੱਥੇ ਹੈ। ਜਾਰੀ ਰੱਖੋ ਦਬਾਉਣ 'ਤੇ ਇਹ ਦੁਬਾਰਾ ਭੇਜਿਆ ਜਾਵੇਗਾ।",
  underAgeCard:  {
    title: "{app_name} {age} ਸਾਲ ਅਤੇ ਉਸ ਤੋਂ ਵੱਧ ਉਮਰ ਲਈ ਹੈ",
    body: "ਇਹ ਐਪ ਜਿਸ ਤਰ੍ਹਾਂ ਕੈਲੋਰੀ ਟੀਚੇ ਤੈਅ ਕਰਦੀ ਹੈ, ਉਹ ਵਧ ਰਹੇ ਸਰੀਰ ਲਈ ਨਹੀਂ ਬਣਿਆ।",
  },
  underAge:  {
    ask: "ਮਾਫ਼ ਕਰਨਾ — ਇੱਥੇ ਹੀ ਰੁਕਣਾ ਪਵੇਗਾ। ਜੇ ਟਾਈਪਿੰਗ ਦੀ ਗ਼ਲਤੀ ਨਾਲ ਇਹ ਹੋਇਆ ਹੈ, ਤਾਂ ਬੱਸ ਆਪਣੀ ਅਸਲੀ ਉਮਰ ਭੇਜੋ।",
    confirm: "ਇਹੀ ਮੇਰੀ ਅਸਲੀ ਉਮਰ ਹੈ",
    placeholder: "ਤੁਹਾਡੀ ਉਮਰ",
    stopped: [
      "ਤਾਂ ਅਸੀਂ ਇੱਥੇ ਹੀ ਰੁਕਦੇ ਹਾਂ। ਤੁਹਾਡੀ ਦੱਸੀ ਹਰ ਗੱਲ ਡਿਲੀਟ ਕੀਤੀ ਜਾ ਰਹੀ ਹੈ।",
      "{age} ਸਾਲ ਦੀ ਉਮਰ ਵਿੱਚ ਵਾਪਸ ਆਓ, ਮੈਂ ਇੱਥੇ ਹੀ ਹਾਂ।",
    ],
    endedPlaceholder: "{app_name} {age} ਸਾਲ ਅਤੇ ਉਸ ਤੋਂ ਵੱਧ ਉਮਰ ਲਈ ਹੈ",
  },
  belowHealthy:  {
    title: "ਇਸ ਨੂੰ ਟੀਚਾ ਨਹੀਂ ਬਣਾਇਆ ਜਾ ਸਕਦਾ",
    body: "ਤੁਹਾਡੇ ਕੱਦ ਲਈ ਸਭ ਤੋਂ ਘੱਟ ਸਿਹਤਮੰਦ ਭਾਰ ਲਗਭਗ {kg} kg ਹੈ। ਅਸੀਂ ਇਸ ਤੋਂ ਘੱਟ ਟੀਚਾ ਨਹੀਂ ਰੱਖਦੇ। ਜੇ ਕਿਸੇ ਡਾਕਟਰ ਨਾਲ ਕੁਝ ਹੋਰ ਤੈਅ ਹੋਇਆ ਹੈ, ਤਾਂ ਇਸ ਐਪ ਦੀ ਬਜਾਏ ਉਨ੍ਹਾਂ ਦੀ ਸਲਾਹ ਮੰਨੋ।",
  },
  switched:  {
    lose: "ਬਦਲ ਦਿੱਤਾ — ਤਾਂ ਭਾਰ ਘਟਾਉਣਾ ਹੈ। ਟੀਚਾ ਕਿੰਨਾ ਰੱਖੀਏ, kg ਵਿੱਚ? ਇੱਥੇ ਤੇਜ਼ ਹੋਣਾ ਬਿਹਤਰ ਨਹੀਂ — ਬੱਸ ਉਸ ਨੂੰ ਬਣਾਈ ਰੱਖਣਾ ਔਖਾ ਹੁੰਦਾ ਹੈ।",
  },
  capNoteTail:  " ਇਹ ਲਗਭਗ {kg} kg ਪ੍ਰਤੀ ਹਫ਼ਤਾ ਹੈ।",
  goalEdit:  {
    cleared: "ਤੁਹਾਡਾ ਟੀਚਾ ਭਾਰ ਹੁਣ ਉਸ ਟੀਚੇ ਨਾਲ ਮੇਲ ਨਹੀਂ ਖਾਂਦਾ ਸੀ, ਇਸ ਲਈ ਇਸ ਨੂੰ ਹਟਾ ਦਿੱਤਾ ਗਿਆ — ਨਵਾਂ ਸੈੱਟ ਕਰੋ।",
    worthSetting: "ਨੋਟ ਕਰ ਲਿਆ। ਪਰ ਤੁਹਾਡਾ ਟੀਚਾ ਭਾਰ ਹੁਣ ਤੁਹਾਡੇ ਟੀਚੇ ਨਾਲ ਮੇਲ ਨਹੀਂ ਖਾਂਦਾ — ਨਵਾਂ ਸੈੱਟ ਕਰਨਾ ਚੰਗਾ ਰਹੇਗਾ।",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · ਸਾਡਾ ਘੱਟੋ-ਘੱਟ",
    now: "{weight} · ਹੁਣ",
    nowLowest: "{weight} · ਹੁਣ · ਸਾਡਾ ਘੱਟੋ-ਘੱਟ",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} ਪ੍ਰਤੀ ਹਫ਼ਤਾ",
    rateSuffix: "ਪ੍ਰਤੀ ਹਫ਼ਤਾ",
    result: "{month} ਦੇ ਆਸ-ਪਾਸ {target} · {kcal}kcal ਪ੍ਰਤੀ ਦਿਨ",
    capMarker: "ਸੀਮਿਤ: {rate} ਪ੍ਰਤੀ ਹਫ਼ਤਾ",
    floorMarker: "{floor} ਤੋਂ ਕਦੇ ਘੱਟ ਨਹੀਂ · ਹਰ ਰਫ਼ਤਾਰ ਇੱਥੇ ਹੀ ਆਉਂਦੀ ਹੈ",
    echo: "{from} ਤੋਂ {to} ਤੱਕ।",
  },
  units: { years: "ਸਾਲ", yearsCount: { one: "{n} ਸਾਲ", other: "{n} ਸਾਲ" } },
  baseline: {
    title: "ਤੁਹਾਡਾ ਸ਼ੁਰੂਆਤੀ ਆਧਾਰ",
    bmi: "BMI",
    what: "ਬਾਡੀ ਮਾਸ ਇੰਡੈਕਸ",
    bands: { under: "18.5 ਤੋਂ ਘੱਟ", healthy: "18.5–24.9", over: "25–29.9", obese: "30 ਅਤੇ ਇਸ ਤੋਂ ਵੱਧ" },
  },
  prelim: {
    title: "ਤੁਹਾਡੀ ਯੋਜਨਾ",
    burn: "ਤੁਸੀਂ ਖ਼ਰਚ ਕਰਦੇ ਹੋ",
    gap: "{delta} ਤੁਹਾਡੀ ਰਫ਼ਤਾਰ",
    eat: "ਤੁਸੀਂ ਖਾਂਦੇ ਹੋ",
    perDay: "kcal ਪ੍ਰਤੀ ਦਿਨ",
    keepTitle: "ਤੁਸੀਂ ਲਗਭਗ {burn}kcal ਖ਼ਰਚ ਕਰਦੇ ਹੋ",
  },
  ageWhy: "ਉਮਰ ਨਾਲ ਤੁਹਾਡਾ ਮੈਟਾਬੋਲਿਜ਼ਮ ਬਦਲਦਾ ਹੈ, ਇਸ ਲਈ ਅਸੀਂ ਇਸ ਨੂੰ ਧਿਆਨ ਵਿੱਚ ਰੱਖਦੇ ਹਾਂ",
  echo: {
    rest: "ਆਰਾਮ ਦੀ ਹਾਲਤ ਵਿੱਚ: {rest}kcal ਪ੍ਰਤੀ ਦਿਨ",
    days: "ਤੁਹਾਡੇ ਦਿਨ {burn}kcal ਖ਼ਰਚ ਕਰਦੇ ਹਨ",
  },
  chart: {
    byEait: "{app_name} ਨਾਲ",
    weightTrend: "ਭਾਰ ਦਾ ਰੁਝਾਨ",
    without: "ਬਿਨਾਂ",
    now: "ਹੁਣ",
    later: "ਬਾਅਦ ਵਿੱਚ",
    twoWays: "ਸਮੇਂ ਨਾਲ ਭਾਰ, ਦੋ ਤਰ੍ਹਾਂ: ਪਲਾਨ ਨਾਲ ਅਤੇ ਬਿਨਾਂ",
    estimatedProgress: "ਅੰਦਾਜ਼ਨ ਪ੍ਰਗਤੀ",
    estimate: "ਅੰਦਾਜ਼ਾ",
    target: "ਟੀਚਾ {weight}",
        monthEstimate: "{month} · ਅੰਦਾਜ਼ਾ",
    estimateAria: "ਅੰਦਾਜ਼ਨ ਭਾਰ: ਹੁਣ {from}, {month} ਦੇ ਆਸ-ਪਾਸ {to}",
  },
  plan: {
    goalLose: "ਟੀਚਾ: −{delta} · {month} ਤੱਕ",
    goalGain: "ਟੀਚਾ: +{delta} · {month} ਤੱਕ",
    goalMaintain: "ਟੀਚਾ: ਭਾਰ ਬਣਾਈ ਰੱਖਣਾ",
    rest: "ਆਰਾਮ ਦੀ ਹਾਲਤ ਵਿੱਚ ਤੁਹਾਡਾ ਸਰੀਰ ਖ਼ਰਚ ਕਰਦਾ ਹੈ", activity: "ਤੁਹਾਡੀ ਸਰਗਰਮੀ ਨਾਲ, ਲਗਭਗ", pace: "ਤੁਹਾਡੀ ਰਫ਼ਤਾਰ ਮੁਤਾਬਕ, ਅਸੀਂ ਬਦਲਾਅ ਕਰਦੇ ਹਾਂ", floor: "ਘੱਟੋ-ਘੱਟ ਸੀਮਾ, ਜਿਸ ਤੋਂ ਹੇਠਾਂ ਅਸੀਂ ਨਹੀਂ ਜਾਂਦੇ", protein: "ਪ੍ਰੋਟੀਨ ਦਾ ਟੀਚਾ",
  },
  targetSuggestion:  {
    down: "ਮੇਰਾ ਸੁਝਾਅ ਹੈ {weight}, ਲਗਭਗ {pct}% ਘੱਟ, ਇੱਕ ਚੰਗਾ ਪਹਿਲਾ ਟੀਚਾ",
    up: "ਮੇਰਾ ਸੁਝਾਅ ਹੈ {weight}, ਲਗਭਗ {pct}% ਵੱਧ, ਇੱਕ ਚੰਗਾ ਪਹਿਲਾ ਟੀਚਾ",
  },
  stepper:  { continue: "ਜਾਰੀ ਰੱਖੋ", less: "ਘੱਟ", more: "ਵੱਧ" },
  offerHeadline:  "{month} ਤੱਕ {kg} kg ਤੱਕ ਪਹੁੰਚੋ",
  planGoal: { metric: "ਟੀਚਾ: −{n} kg · {month} ਤੱਕ", imperial: "ਟੀਚਾ: −{n} lb · {month} ਤੱਕ" },
  snap: {
    title: "ਫ਼ੋਟੋ ਲਓ, ਬੱਸ ਹੋ ਗਿਆ",
    sub: "ਇੱਕ ਫ਼ੋਟੋ, ਇੱਕ ਖਾਣਾ",
    body: "ਕੈਮਰਾ ਆਪਣੀ ਥਾਲੀ ਵੱਲ ਕਰੋ। ਬਾਕੀ ਸਾਡੇ ਜ਼ਿੰਮੇ।",
    bodyCounted: "ਨਾ ਤੱਕੜੀ, ਨਾ ਗ੍ਰਾਮ ਟਾਈਪ ਕਰਨੇ। ਹੱਥ ਨਾਲ ਗਿਣਨ ਨਾਲੋਂ ਤੇਜ਼।",
    bullets: ["ਹਰ ਖਾਣਾ ਇੱਕ ਫ਼ੋਟੋ ਤੋਂ ਗਿਣਿਆ ਜਾਂਦਾ ਹੈ", "ਤੁਹਾਡਾ ਪਲਾਨ, ਹਮੇਸ਼ਾ ਅੱਪਡੇਟ"],
    alt: "ਅਨਾਜ ਦਾ ਇੱਕ ਬਾਊਲ",
  },
  madeForYou: {
    title: "ਪਿਛਲੀ ਵਾਰ ਕੀ ਰੁਕਾਵਟ ਬਣੀ, ਤੇ ਹੁਣ ਕੀ ਵੱਖਰਾ ਹੈ",
    youSaid: "ਤੁਹਾਡਾ ਜਵਾਬ",
    now: {
      too_long: "ਹਰ ਖਾਣੇ ਦੀ ਇੱਕ ਫ਼ੋਟੋ। ਅਸੀਂ ਚੀਜ਼ਾਂ ਤੇ ਗ੍ਰਾਮ ਦੱਸਦੇ ਹਾਂ, ਜੋ ਚਾਹੋ ਠੀਕ ਕਰ ਲਓ।",
      forgot: "ਨਾਸ਼ਤੇ, ਦੁਪਹਿਰ ਤੇ ਰਾਤ ਦੇ ਖਾਣੇ ਵੇਲੇ ਇੱਕ ਰਿਮਾਈਂਡਰ, ਸਿਰਫ਼ ਜੇ ਉਹ ਖਾਣਾ ਹਾਲੇ ਦਰਜ ਨਾ ਹੋਵੇ।",
      invisible: "ਹਰ ਖਾਣਾ ਦਰਜ ਕਰਦੇ ਹੀ ਤੁਹਾਡੇ {kcal}kcal ਨਾਲ ਮਿਲਾਇਆ ਜਾਂਦਾ ਹੈ।",
      no_idea: "ਅੱਗੇ ਕੀ ਖਾਣਾ ਹੈ, ਚੈਟ ਨੂੰ ਪੁੱਛੋ। ਇਹ ਤੁਹਾਡੇ ਦਿਨ ਦੇ ਬਚੇ ਹਿੱਸੇ ਮੁਤਾਬਕ ਜਵਾਬ ਦਿੰਦੀ ਹੈ।",
      stressful: "ਨਾ ਤੋਲਣਾ, ਨਾ ਟਾਈਪ ਕਰਨਾ। ਇੱਕ ਫ਼ੋਟੋ, ਛੋਟਾ ਜਿਹਾ ਨੋਟ, ਤੇ ਕੰਮ ਪੂਰਾ।",
      nobody: "ਚੈਟ ਖਾਣੇ ਬਾਰੇ ਹਰ ਸਵਾਲ ਦਾ ਜਵਾਬ ਦਿੰਦੀ ਹੈ, ਕਿਸੇ ਵੀ ਵੇਲੇ, ਤੁਹਾਡੇ ਆਪਣੇ ਪਲਾਨ ਤੋਂ।",
      creeping: "ਆਪਣਾ ਭਾਰ ਦਰਜ ਕਰੋ ਤੇ ਹਫ਼ਤੇ-ਦਰ-ਹਫ਼ਤੇ ਰੁਝਾਨ ਵੇਖੋ, ਜੋ ਖਾਧਾ ਉਸ ਦੇ ਨਾਲ।",
      not_enough: "ਹਰ ਖਾਣੇ 'ਤੇ ਦਿਸਦਾ ਹੈ ਕਿ ਦਿਨ ਦਾ ਕਿੰਨਾ ਬਚਿਆ ਹੈ, ਤਾਂ ਜੋ ਪਤਾ ਰਹੇ ਕਿ ਹਾਲੇ ਕੀ ਖਾਣਾ ਬਾਕੀ ਹੈ।",
    },
  },
  example: { title: "ਇੱਕ ਫ਼ੋਟੋ ਤੋਂ ਤੁਹਾਨੂੰ ਕੀ ਮਿਲਦਾ ਹੈ", note: "ਇਹ ਇੱਕ ਉਦਾਹਰਣ ਹੈ। ਤੁਹਾਡੇ ਖਾਣੇ ਤੁਹਾਡੇ ਪਲਾਨ ਨਾਲ ਮਿਲਾਏ ਜਾਂਦੇ ਹਨ।", protein: "ਪ੍ਰੋਟੀਨ", carbs: "ਕਾਰਬਸ", fat: "ਫ਼ੈਟ" },
};

const OR: ChatCopy = {
  idlePlaceholder:  "Calodex କୁ ମେସେଜ୍ କରନ୍ତୁ…",
  continueLabel: "ଜାରି ରଖନ୍ତୁ",
  saveKept: "ଏହା ସେଭ୍ ହୋଇପାରିଲା ନାହିଁ। ଆପଣଙ୍କ ଉତ୍ତର ଏଠାରେ ଅଛି। “ଜାରି ରଖନ୍ତୁ” ଦବାଇଲେ ଏହା ପୁଣି ପଠାହେବ।",
  underAgeCard:  {
    title: "{app_name} {age} ବର୍ଷ ଓ ତଦୂର୍ଧ୍ୱ ପାଇଁ",
    body: "ଏହି ଆପ୍ ଯେଉଁ ଉପାୟରେ କ୍ୟାଲୋରୀ ଲକ୍ଷ୍ୟ ସ୍ଥିର କରେ, ତାହା ଏବେ ବି ବଢ଼ୁଥିବା ଶରୀର ପାଇଁ ତିଆରି ନୁହେଁ।",
  },
  underAge:  {
    ask: "ଦୁଃଖିତ — ମୋତେ ଏଠାରେ ରହିଯିବାକୁ ପଡ଼ିବ। ଯଦି ଟାଇପିଂ ଭୁଲ୍ ପାଇଁ ଏପରି ହେଲା, ତେବେ କେବଳ ଆପଣଙ୍କ ପ୍ରକୃତ ବୟସ ପଠାନ୍ତୁ।",
    confirm: "ଏହା ମୋର ପ୍ରକୃତ ବୟସ",
    placeholder: "ଆପଣଙ୍କ ବୟସ",
    stopped: [
      "ତେବେ ଆମେ ଏଠାରେ ରହିଯିବା। ଆପଣ ମୋତେ କହିଥିବା ସବୁକିଛି ମୁଁ ଡିଲିଟ୍ କରୁଛି।",
      "{age} ବର୍ଷ ହେଲେ ଫେରି ଆସନ୍ତୁ, ମୁଁ ଏଠାରେ ଥିବି।",
    ],
    endedPlaceholder: "{app_name} {age} ବର୍ଷ ଓ ତଦୂର୍ଧ୍ୱ ପାଇଁ",
  },
  belowHealthy:  {
    title: "ମୁଁ ତାହାକୁ ଲକ୍ଷ୍ୟ ଭାବେ ସେଟ୍ କରିପାରିବି ନାହିଁ",
    body: "ଆପଣଙ୍କ ଉଚ୍ଚତା ପାଇଁ ସବୁଠୁ କମ୍ ସୁସ୍ଥ ଓଜନ ପ୍ରାୟ {kg} kg। ଆମେ ଏହାଠାରୁ କମ୍ ଲକ୍ଷ୍ୟ ରଖୁନାହୁଁ। ଯଦି ଆପଣ ଡାକ୍ତରଙ୍କ ସହ ଅଲଗା କିଛି ସ୍ଥିର କରିଛନ୍ତି, ତେବେ ଏହି ଆପ୍ ବଦଳରେ ତାଙ୍କ କଥା ମାନନ୍ତୁ।",
  },
  switched:  {
    lose: "ବଦଳିଗଲା — ତେବେ ଓଜନ କମାଇବା। kg ରେ କେତେ ପର୍ଯ୍ୟନ୍ତ ଯିବାକୁ ଚାହାଁନ୍ତି? ଏଠାରେ ଦ୍ରୁତ ମାନେ ଭଲ ନୁହେଁ — କେବଳ ବଜାୟ ରଖିବା କଷ୍ଟକର।",
  },
  capNoteTail:  " ଏହା ସପ୍ତାହକୁ ପ୍ରାୟ {kg} kg।",
  goalEdit:  {
    cleared: "ଆପଣଙ୍କ ଲକ୍ଷ୍ୟ ଓଜନ ଆଉ ସେହି ଲକ୍ଷ୍ୟ ସହ ମେଳ ଖାଉ ନ ଥିଲା, ତେଣୁ ଏହାକୁ ହଟାଯାଇଛି — ଏକ ନୂଆ ସେଟ୍ କରନ୍ତୁ।",
    worthSetting: "ଦର୍ଜ ହେଲା। ତେବେ ଆପଣଙ୍କ ଲକ୍ଷ୍ୟ ଓଜନ ଆଉ ଆପଣଙ୍କ ଲକ୍ଷ୍ୟ ସହ ମେଳ ଖାଉନାହିଁ — ଏକ ନୂଆ ସେଟ୍ କରିବା ଭଲ।",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · ଆମର ସର୍ବନିମ୍ନ",
    now: "{weight} · ଏବେ",
    nowLowest: "{weight} · ଏବେ · ଆମର ସର୍ବନିମ୍ନ",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} ପ୍ରତି ସପ୍ତାହ",
    rateSuffix: "ପ୍ରତି ସପ୍ତାହ",
    result: "{month} ଆଖପାଖରେ {target} · {kcal}kcal ପ୍ରତିଦିନ",
    capMarker: "ସୀମିତ: {rate} ପ୍ରତି ସପ୍ତାହ",
    floorMarker: "{floor} ରୁ କେବେ କମ୍ ନୁହେଁ · ସବୁ ଗତି ଏଠାରେ ପହଞ୍ଚେ",
    echo: "{from} ରୁ {to} ପର୍ଯ୍ୟନ୍ତ।",
  },
  units: { years: "ବର୍ଷ", yearsCount: { one: "{n} ବର୍ଷ", other: "{n} ବର୍ଷ" } },
  baseline: {
    title: "ଆପଣଙ୍କ ଆରମ୍ଭିକ ଆଧାର",
    bmi: "BMI",
    what: "ବଡି ମାସ୍ ଇଣ୍ଡେକ୍ସ",
    bands: { under: "18.5 ତଳେ", healthy: "18.5–24.9", over: "25–29.9", obese: "30 ଏବଂ ତାହାଠାରୁ ଅଧିକ" },
  },
  prelim: {
    title: "ଆପଣଙ୍କ ଯୋଜନା",
    burn: "ଆପଣ ଖର୍ଚ୍ଚ କରନ୍ତି",
    gap: "{delta} ଆପଣଙ୍କ ଗତି",
    eat: "ଆପଣ ଖାଆନ୍ତି",
    perDay: "kcal ପ୍ରତିଦିନ",
    keepTitle: "ଆପଣ ପ୍ରାୟ {burn}kcal ଖର୍ଚ୍ଚ କରନ୍ତି",
  },
  ageWhy: "ବୟସ ସହ ଆପଣଙ୍କ ମେଟାବୋଲିଜମ୍ ବଦଳେ, ତେଣୁ ଆମେ ତାହା ହିସାବକୁ ନେଉ",
  echo: {
    rest: "ବିଶ୍ରାମରେ: {rest}kcal ପ୍ରତିଦିନ",
    days: "ଆପଣଙ୍କ ଦିନ {burn}kcal ଖର୍ଚ୍ଚ କରେ",
  },
  chart: {
    byEait: "{app_name} ସହ",
    weightTrend: "ଓଜନ ଧାରା",
    without: "ବିନା",
    now: "ଏବେ",
    later: "ପରେ",
    twoWays: "ସମୟ ସହ ଓଜନ, ଦୁଇ ଉପାୟରେ: ପ୍ଲାନ୍ ସହ ଓ ବିନା",
    estimatedProgress: "ଆନୁମାନିକ ପ୍ରଗତି",
    estimate: "ଅନୁମାନ",
    target: "ଲକ୍ଷ୍ୟ {weight}",
        monthEstimate: "{month} · ଅନୁମାନ",
    estimateAria: "ଆନୁମାନିକ ଓଜନ: ଏବେ {from}, {month} ଆଖପାଖରେ {to}",
  },
  plan: {
    goalLose: "ଲକ୍ଷ୍ୟ: {month} ସୁଦ୍ଧା {delta} କମାଇବା",
    goalGain: "ଲକ୍ଷ୍ୟ: {month} ସୁଦ୍ଧା {delta} ବଢ଼ାଇବା",
    goalMaintain: "ଲକ୍ଷ୍ୟ: ମୋ ଓଜନ ବଜାୟ ରଖିବା",
    rest: "ବିଶ୍ରାମରେ ଆପଣଙ୍କ ଶରୀର ଖର୍ଚ୍ଚ କରେ", activity: "ଆପଣଙ୍କ ସକ୍ରିୟତା ସହ, ପ୍ରାୟ", pace: "ଆପଣଙ୍କ ଗତି ପାଇଁ, ଆମେ ସଜାଡ଼ୁ", floor: "ଯେଉଁ ସୀମା ଆମେ ପାର କରୁନାହୁଁ", protein: "ପ୍ରୋଟିନ୍ ଲକ୍ଷ୍ୟ",
  },
  targetSuggestion:  {
    down: "ମୋ ପରାମର୍ଶ {weight}, ପ୍ରାୟ {pct}% କମ୍, ଏକ ଭଲ ପ୍ରଥମ ଲକ୍ଷ୍ୟ",
    up: "ମୋ ପରାମର୍ଶ {weight}, ପ୍ରାୟ {pct}% ଅଧିକ, ଏକ ଭଲ ପ୍ରଥମ ଲକ୍ଷ୍ୟ",
  },
  stepper:  { continue: "ଜାରି ରଖନ୍ତୁ", less: "କମ୍", more: "ଅଧିକ" },
  offerHeadline:  "{month} ସୁଦ୍ଧା {kg} kg ରେ ପହଞ୍ଚନ୍ତୁ",
  planGoal: { metric: "ଲକ୍ଷ୍ୟ: {month} ସୁଦ୍ଧା {n} kg କମାଇବା", imperial: "ଲକ୍ଷ୍ୟ: {month} ସୁଦ୍ଧା {n} lb କମାଇବା" },
  snap: {
    title: "ଫଟୋ ନିଅନ୍ତୁ, ବାସ୍",
    sub: "ଗୋଟିଏ ଫଟୋ, ଗୋଟିଏ ଖାଦ୍ୟ",
    body: "କ୍ୟାମେରା ଆପଣଙ୍କ ଥାଳି ଆଡ଼କୁ ରଖନ୍ତୁ। ବାକି ଆମର।",
    bodyCounted: "ତରାଜୁ ନାହିଁ, ଗ୍ରାମ୍ ଟାଇପ୍ କରିବା ନାହିଁ। ହାତରେ ଗଣିବାଠାରୁ ଶୀଘ୍ର।",
    bullets: ["ପ୍ରତିଟି ଖାଦ୍ୟ ଗୋଟିଏ ଫଟୋରୁ ହିସାବ ହୁଏ", "ଆପଣଙ୍କ ପ୍ଲାନ୍, ସବୁବେଳେ ଅପଡେଟ୍"],
    alt: "ଶସ୍ୟର ଏକ ବାଟି",
  },
  madeForYou: {
    title: "ଗତଥର କ'ଣ ଅଟକାଇଲା, ଆଉ ଏଥର କ'ଣ ଅଲଗା",
    youSaid: "ଆପଣଙ୍କ ଉତ୍ତର",
    now: {
      too_long: "ପ୍ରତି ଖାଦ୍ୟର ଗୋଟିଏ ଫଟୋ। ଆମେ ଖାଦ୍ୟ ଓ ଗ୍ରାମ୍ କହୁ, ଆପଣ ଯାହା ଚାହାନ୍ତି ସୁଧାରି ନିଅନ୍ତୁ।",
      forgot: "ଜଳଖିଆ, ମଧ୍ୟାହ୍ନ ଓ ରାତ୍ରି ଭୋଜନ ବେଳେ ଏକ ରିମାଇଣ୍ଡର୍, କେବଳ ଯଦି ସେହି ଖାଦ୍ୟ ଏଯାଏଁ ଲଗ୍ ହୋଇନାହିଁ।",
      invisible: "ପ୍ରତିଟି ଖାଦ୍ୟ ଲଗ୍ କରିବା ମାତ୍ରେ ଆପଣଙ୍କ {kcal}kcal ସହ ମିଳାଇ ଦେଖାଯାଏ।",
      no_idea: "ପରେ କ'ଣ ଖାଇବେ, ଚାଟ୍‌କୁ ପଚାରନ୍ତୁ। ଆପଣଙ୍କ ଦିନର ଯାହା ବାକି ଅଛି, ସେଥିରୁ ଏହା ଉତ୍ତର ଦିଏ।",
      stressful: "ଓଜନ କରିବା ବା ଟାଇପ୍ କରିବା ନାହିଁ। ଗୋଟିଏ ଫଟୋ, ଛୋଟ ଏକ ନୋଟ୍, ବାସ୍।",
      nobody: "ଚାଟ୍ ଖାଦ୍ୟ ବିଷୟରେ ଯେକୌଣସି ପ୍ରଶ୍ନର ଉତ୍ତର ଦିଏ, ଯେକୌଣସି ସମୟରେ, ଆପଣଙ୍କ ନିଜ ପ୍ଲାନ୍‌ରୁ।",
      creeping: "ଆପଣଙ୍କ ଓଜନ ଲଗ୍ କରନ୍ତୁ ଓ ସପ୍ତାହକୁ ସପ୍ତାହ ଧାରା ଦେଖନ୍ତୁ, ଯାହା ଖାଇଛନ୍ତି ତା' ପାଖରେ।",
      not_enough: "ପ୍ରତିଟି ଖାଦ୍ୟରେ ଦିନର କେତେ ବାକି ଦେଖାଯାଏ, ତେଣୁ ଆଉ କ'ଣ ଖାଇବା ବାକି ଜାଣିପାରିବେ।",
    },
  },
  example: { title: "ଗୋଟିଏ ଫଟୋରୁ ଆପଣ କ'ଣ ପାଆନ୍ତି", note: "ଏହା ଏକ ଉଦାହରଣ। ଆପଣଙ୍କ ଖାଦ୍ୟ ଆପଣଙ୍କ ପ୍ଲାନ୍ ସହ ମିଳାଇ ଦେଖାଯାଏ।", protein: "ପ୍ରୋଟିନ୍", carbs: "କାର୍ବସ୍", fat: "ଫ୍ୟାଟ୍" },
};

const MR: ChatCopy = {
  idlePlaceholder:  "Calodex ला मेसेज करा…",
  continueLabel: "पुढे जा",
  saveKept: "हे सेव्ह करता आले नाही. तुमचे उत्तर अजून इथेच आहे. पुढे जा दाबल्यास ते पुन्हा पाठवले जाईल.",
  underAgeCard:  {
    title: "{app_name} {age} आणि त्यापुढील वयासाठी आहे",
    body: "हे ॲप ज्या पद्धतीने कॅलरी लक्ष्य ठरवते, ती अजून वाढत असलेल्या शरीरासाठी बनवलेली नाही.",
  },
  underAge:  {
    ask: "माफ करा — मला इथे थांबावे लागेल. टायपिंगच्या चुकीमुळे असे झाले असल्यास, फक्त तुमचे खरे वय पाठवा.",
    confirm: "हेच माझे खरे वय आहे",
    placeholder: "तुमचे वय",
    stopped: [
      "मग आपण इथेच थांबूया. तुम्ही मला सांगितलेले सर्व मी हटवत आहे.",
      "वय {age} झाल्यावर परत या, मी इथेच असेन.",
    ],
    endedPlaceholder: "{app_name} {age} आणि त्यापुढील वयासाठी आहे",
  },
  belowHealthy:  {
    title: "हे लक्ष्य म्हणून ठेवता येत नाही",
    body: "तुमच्या उंचीसाठी सर्वात कमी निरोगी वजन सुमारे {kg} kg आहे. आम्ही याच्या खाली ध्येय ठेवणार नाही. डॉक्टरांसोबत काही वेगळे ठरले असल्यास, या ॲपऐवजी त्यांचा सल्ला पाळा.",
  },
  switched:  {
    lose: "बदलले — म्हणजे वजन कमी करायचे. kg मध्ये, किती वजनापर्यंत पोहोचायचे आहे? इथे जलद म्हणजे चांगले नाही — फक्त टिकवणे कठीण होते.",
  },
  capNoteTail:  " म्हणजे सुमारे {kg} kg प्रति आठवडा.",
  goalEdit:  {
    cleared: "तुमचे ध्येय वजन आता त्या ध्येयाशी जुळत नव्हते, म्हणून ते काढून टाकले — नवीन सेट करा.",
    worthSetting: "नोंद घेतली. पण तुमचे ध्येय वजन आता तुमच्या ध्येयाशी जुळत नाही — नवीन सेट करणे चांगले.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · आमचे किमान",
    now: "{weight} · आता",
    nowLowest: "{weight} · आता · आमचे किमान",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} प्रति आठवडा",
    rateSuffix: "प्रति आठवडा",
    result: "{month} च्या सुमारास {target} · दिवसाला {kcal}kcal",
    capMarker: "मर्यादित: {rate} प्रति आठवडा",
    floorMarker: "कधीही {floor} पेक्षा कमी नाही · प्रत्येक वेग इथेच येतो",
    echo: "{from} पासून {to} पर्यंत.",
  },
  units: { years: "वर्षे", yearsCount: { one: "{n} वर्ष", other: "{n} वर्षे" } },
  baseline: {
    title: "तुमचा सुरुवातीचा आधार",
    bmi: "BMI",
    what: "बॉडी मास इंडेक्स",
    bands: { under: "18.5 पेक्षा कमी", healthy: "18.5–24.9", over: "25–29.9", obese: "30 आणि त्यापेक्षा जास्त" },
  },
  prelim: {
    title: "तुमची योजना",
    burn: "तुम्ही खर्च करता",
    gap: "{delta} तुमचा वेग",
    eat: "तुम्ही खाता",
    perDay: "kcal दिवसाला",
    keepTitle: "तुम्ही सुमारे {burn}kcal खर्च करता",
  },
  ageWhy: "वयानुसार तुमचा मेटाबॉलिझम बदलतो, म्हणून आम्ही तेही लक्षात घेतो",
  echo: {
    rest: "विश्रांतीत: दिवसाला {rest}kcal",
    days: "तुमचे दिवस {burn}kcal खर्च करतात",
  },
  chart: {
    byEait: "{app_name} सोबत",
    weightTrend: "वजनाचा कल",
    without: "विना",
    now: "आता",
    later: "नंतर",
    twoWays: "कालांतराने वजन, दोन प्रकारे: प्लॅनसह आणि प्लॅनशिवाय",
    estimatedProgress: "अंदाजित प्रगती",
    estimate: "अंदाज",
    target: "लक्ष्य {weight}",
        monthEstimate: "{month} · अंदाज",
    estimateAria: "अंदाजित वजन: आता {from}, {month} च्या सुमारास {to}",
  },
  plan: {
    goalLose: "ध्येय: −{delta} · {month} पर्यंत",
    goalGain: "ध्येय: +{delta} · {month} पर्यंत",
    goalMaintain: "ध्येय: माझे वजन टिकवणे",
    rest: "विश्रांतीत तुमचे शरीर खर्च करते", activity: "तुमच्या ॲक्टिव्हिटीसह, सुमारे", pace: "तुमच्या वेगानुसार, आम्ही बदल करतो", floor: "किमान मर्यादा, जिच्या खाली आम्ही जात नाही", protein: "प्रोटीनचे लक्ष्य",
  },
  targetSuggestion:  {
    down: "माझी सूचना: {weight}, सुमारे {pct}% कमी, एक चांगले पहिले ध्येय",
    up: "माझी सूचना: {weight}, सुमारे {pct}% जास्त, एक चांगले पहिले ध्येय",
  },
  stepper:  { continue: "पुढे जा", less: "कमी", more: "जास्त" },
  offerHeadline:  "{month} पर्यंत {kg} kg गाठा",
  planGoal: { metric: "ध्येय: −{n} kg · {month} पर्यंत", imperial: "ध्येय: −{n} lb · {month} पर्यंत" },
  snap: {
    title: "फोटो काढा, झालं",
    sub: "एक फोटो, एक जेवण",
    body: "कॅमेरा तुमच्या ताटाकडे धरा. बाकी आमच्याकडे.",
    bodyCounted: "वजनकाटा नाही, ग्रॅम टाइप करणे नाही. हाताने मोजण्यापेक्षा जलद.",
    bullets: ["प्रत्येक जेवण एका फोटोवरून मोजले जाते", "तुमचा प्लॅन, नेहमी अपडेट"],
    alt: "धान्याचा एक बाऊल",
  },
  madeForYou: {
    title: "मागच्या वेळी काय अडले, आणि आता काय वेगळे आहे",
    youSaid: "तुमचे उत्तर",
    now: {
      too_long: "प्रत्येक जेवणाचा एक फोटो. आम्ही पदार्थ आणि ग्रॅम सांगतो, तुम्ही हवे ते दुरुस्त करा.",
      forgot: "नाश्ता, दुपारचे आणि रात्रीचे जेवण यांच्या वेळी एक रिमाइंडर, फक्त ते जेवण अजून नोंदवले नसेल तरच.",
      invisible: "प्रत्येक जेवण नोंदवताच ते तुमच्या {kcal}kcal शी ताडून पाहिले जाते.",
      no_idea: "पुढे काय खायचे ते चॅटला विचारा. तुमच्या दिवसात जे उरले आहे त्यावरून ते उत्तर देते.",
      stressful: "वजन करणे नाही, टाइप करणे नाही. एक फोटो, छोटी नोंद, आणि झाले.",
      nobody: "चॅट खाण्याविषयीच्या कोणत्याही प्रश्नाचे उत्तर देते, कधीही, तुमच्या स्वतःच्या प्लॅनवरून.",
      creeping: "तुमचे वजन नोंदवा आणि आठवड्यागणिक कल पाहा, खाल्लेल्याच्या शेजारीच.",
      not_enough: "प्रत्येक जेवणावर दिवसाचे किती उरले ते दिसते, म्हणजे अजून काय खायचे ते कळते.",
    },
  },
  example: { title: "एका फोटोतून तुम्हाला काय मिळते", note: "हे एक उदाहरण आहे. तुमची जेवणे तुमच्या प्लॅनशी ताडून पाहिली जातात.", protein: "प्रोटीन", carbs: "कार्ब्स", fat: "फॅट" },
};

const ML: ChatCopy = {
  idlePlaceholder:  "Calodex-ന് സന്ദേശം അയയ്ക്കൂ…",
  continueLabel: "തുടരുക",
  saveKept: "അത് സംരക്ഷിക്കാനായില്ല. നിങ്ങളുടെ ഉത്തരം ഇപ്പോഴും ഇവിടെയുണ്ട്. തുടരുക അമർത്തിയാൽ അത് വീണ്ടും അയയ്ക്കും.",
  underAgeCard:  {
    title: "{app_name} {age} വയസ്സും അതിനു മുകളിലുമുള്ളവർക്കുള്ളതാണ്",
    body: "ഈ ആപ്പ് കലോറി ലക്ഷ്യങ്ങൾ നിശ്ചയിക്കുന്ന രീതി ഇപ്പോഴും വളരുന്ന ശരീരത്തിനായി രൂപകൽപ്പന ചെയ്തതല്ല.",
  },
  underAge:  {
    ask: "ക്ഷമിക്കണം — എനിക്ക് ഇവിടെ നിർത്തേണ്ടിവരും. ഒരു ടൈപ്പിംഗ് പിശക് കാരണമാണ് ഇതെങ്കിൽ, നിങ്ങളുടെ ശരിയായ പ്രായം അയയ്ക്കൂ.",
    confirm: "അതാണ് എന്റെ ശരിയായ പ്രായം",
    placeholder: "നിങ്ങളുടെ പ്രായം",
    stopped: [
      "എങ്കിൽ നമ്മൾ ഇവിടെ നിർത്തുന്നു. നിങ്ങൾ എന്നോട് പറഞ്ഞതെല്ലാം ഞാൻ ഇല്ലാതാക്കുന്നു.",
      "{age} വയസ്സാകുമ്പോൾ തിരികെ വരൂ, ഞാൻ ഇവിടെയുണ്ടാകും.",
    ],
    endedPlaceholder: "{app_name} {age} വയസ്സും അതിനു മുകളിലുമുള്ളവർക്കുള്ളതാണ്",
  },
  belowHealthy:  {
    title: "അത് ലക്ഷ്യമായി വയ്ക്കാൻ എനിക്കാവില്ല",
    body: "നിങ്ങളുടെ ഉയരത്തിനുള്ള ഏറ്റവും കുറഞ്ഞ ആരോഗ്യകരമായ ഭാരം ഏകദേശം {kg} kg ആണ്. അതിന് താഴെ ഞങ്ങൾ ലക്ഷ്യം വയ്ക്കില്ല. മറ്റെന്തെങ്കിലും ഒരു ഡോക്ടറുമായി ചേർന്ന് ചെയ്യുന്നുണ്ടെങ്കിൽ, ഈ ആപ്പിനെക്കാൾ അവരെ പിന്തുടരൂ.",
  },
  switched:  {
    lose: "മാറ്റി — ഭാരം കുറയ്ക്കാം. kg-ൽ, എത്രയിൽ എത്താനാണ് ആഗ്രഹം? ഇവിടെ വേഗം കൂടുന്നത് നല്ലതല്ല — നിലനിർത്താൻ കൂടുതൽ ബുദ്ധിമുട്ടാകും എന്നേയുള്ളൂ.",
  },
  capNoteTail:  " അതായത് ആഴ്ചയിൽ ഏകദേശം {kg} kg.",
  goalEdit:  {
    cleared: "നിങ്ങളുടെ ലക്ഷ്യ ഭാരം ആ ലക്ഷ്യവുമായി ഇനി ചേരാത്തതിനാൽ അത് നീക്കം ചെയ്തു — പുതിയൊരെണ്ണം സജ്ജമാക്കൂ.",
    worthSetting: "രേഖപ്പെടുത്തി. പക്ഷേ നിങ്ങളുടെ ലക്ഷ്യ ഭാരം ഇനി നിങ്ങളുടെ ലക്ഷ്യവുമായി ചേരുന്നില്ല — പുതിയൊരെണ്ണം സജ്ജമാക്കുന്നത് നല്ലതാണ്.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · ഞങ്ങൾ വയ്ക്കുന്ന ഏറ്റവും കുറഞ്ഞത്",
    now: "{weight} · ഇപ്പോൾ",
    nowLowest: "{weight} · ഇപ്പോൾ · ഞങ്ങൾ വയ്ക്കുന്ന ഏറ്റവും കുറഞ്ഞത്",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "ആഴ്ചയിൽ {rate}",
    rateSuffix: "ആഴ്ചയിൽ",
    result: "{month} ആകുമ്പോഴേക്കും {target} · ദിവസം {kcal}kcal",
    capMarker: "പരിമിതപ്പെടുത്തിയത്: ആഴ്ചയിൽ {rate}",
    floorMarker: "ഒരിക്കലും {floor} എന്നതിന് താഴെയല്ല · എല്ലാ ഗതിയും ഇവിടെയെത്തുന്നു",
    echo: "{from} മുതൽ {to} വരെ.",
  },
  units: { years: "വയസ്സ്", yearsCount: { one: "{n} വയസ്സ്", other: "{n} വയസ്സ്" } },
  baseline: {
    title: "നിങ്ങളുടെ തുടക്കനില",
    bmi: "BMI",
    what: "ബോഡി മാസ് ഇൻഡക്സ്",
    bands: { under: "18.5-ൽ താഴെ", healthy: "18.5–24.9", over: "25–29.9", obese: "30-ഉം അതിനും മുകളിൽ" },
  },
  prelim: {
    title: "നിങ്ങളുടെ പ്ലാൻ",
    burn: "നിങ്ങൾ ചെലവഴിക്കുന്നത്",
    gap: "{delta} നിങ്ങളുടെ ഗതി",
    eat: "നിങ്ങൾ കഴിക്കുന്നത്",
    perDay: "kcal ദിവസം",
    keepTitle: "നിങ്ങൾ ഏകദേശം {burn}kcal ചെലവഴിക്കുന്നു",
  },
  ageWhy: "പ്രായത്തിനനുസരിച്ച് നിങ്ങളുടെ മെറ്റബോളിസം മാറുന്നു, അതിനാൽ ഞങ്ങൾ അത് കണക്കിലെടുക്കുന്നു",
  echo: {
    rest: "വിശ്രമത്തിൽ: ദിവസം {rest}kcal",
    days: "നിങ്ങളുടെ ദിവസങ്ങൾ {burn}kcal ചെലവഴിക്കുന്നു",
  },
  chart: {
    byEait: "{app_name}-നൊപ്പം",
    weightTrend: "ഭാരത്തിന്റെ പ്രവണത",
    without: "ഇല്ലാതെ",
    now: "ഇപ്പോൾ",
    later: "പിന്നീട്",
    twoWays: "കാലക്രമേണയുള്ള ഭാരം, രണ്ട് രീതിയിൽ: പ്ലാനോടെയും പ്ലാനില്ലാതെയും",
    estimatedProgress: "കണക്കാക്കിയ പുരോഗതി",
    estimate: "ഏകദേശ കണക്ക്",
    target: "ലക്ഷ്യം {weight}",
        monthEstimate: "{month} · ഏകദേശ കണക്ക്",
    estimateAria: "കണക്കാക്കിയ ഭാരം: ഇപ്പോൾ {from}, {month} ആകുമ്പോഴേക്കും {to}",
  },
  plan: {
    goalLose: "ലക്ഷ്യം: −{delta} · {month} ആകുമ്പോഴേക്കും",
    goalGain: "ലക്ഷ്യം: +{delta} · {month} ആകുമ്പോഴേക്കും",
    goalMaintain: "ലക്ഷ്യം: എന്റെ ഭാരം നിലനിർത്തുക",
    rest: "വിശ്രമത്തിൽ നിങ്ങളുടെ ശരീരം എരിക്കുന്നത്", activity: "നിങ്ങളുടെ പ്രവർത്തനത്തോടെ, ഏകദേശം", pace: "നിങ്ങളുടെ ഗതിക്കായി ഞങ്ങൾ ക്രമീകരിക്കുന്നത്", floor: "ഞങ്ങൾ താഴെ പോകാത്ത മിനിമം", protein: "ലക്ഷ്യമിടേണ്ട പ്രോട്ടീൻ",
  },
  targetSuggestion:  {
    down: "ഞാൻ നിർദ്ദേശിക്കുന്നത് {weight}, ഏകദേശം {pct}% കുറവ്, ഒരു നല്ല ആദ്യ ലക്ഷ്യം",
    up: "ഞാൻ നിർദ്ദേശിക്കുന്നത് {weight}, ഏകദേശം {pct}% കൂടുതൽ, ഒരു നല്ല ആദ്യ ലക്ഷ്യം",
  },
  stepper:  { continue: "തുടരുക", less: "കുറവ്", more: "കൂടുതൽ" },
  offerHeadline:  "{month} ആകുമ്പോഴേക്കും {kg} kg-ൽ എത്തൂ",
  planGoal: { metric: "ലക്ഷ്യം: −{n} kg · {month} ആകുമ്പോഴേക്കും", imperial: "ലക്ഷ്യം: −{n} lb · {month} ആകുമ്പോഴേക്കും" },
  snap: {
    title: "ഫോട്ടോ എടുക്കൂ, അത്രമാത്രം",
    sub: "ഒരു ഫോട്ടോ, ഒരു ഭക്ഷണം",
    body: "ക്യാമറ നിങ്ങളുടെ പ്ലേറ്റിലേക്ക് പിടിക്കൂ. ബാക്കി ഞങ്ങൾ നോക്കിക്കൊള്ളാം.",
    bodyCounted: "തുലാസില്ല, ഗ്രാം ടൈപ്പ് ചെയ്യേണ്ട. കൈകൊണ്ട് എണ്ണുന്നതിനെക്കാൾ വേഗം.",
    bullets: ["ഓരോ ഭക്ഷണവും ഒരൊറ്റ ഫോട്ടോയിൽ നിന്ന് കണക്കാക്കുന്നു", "നിങ്ങളുടെ പ്ലാൻ, എപ്പോഴും അപ്‌ഡേറ്റ്"],
    alt: "ധാന്യങ്ങളുടെ ഒരു ബൗൾ",
  },
  madeForYou: {
    title: "കഴിഞ്ഞ തവണ എന്താണ് തടഞ്ഞത്, ഇപ്പോൾ എന്താണ് വ്യത്യാസം",
    youSaid: "നിങ്ങളുടെ ഉത്തരം",
    now: {
      too_long: "ഓരോ ഭക്ഷണത്തിനും ഒരു ഫോട്ടോ. വിഭവങ്ങളും ഗ്രാമും ഞങ്ങൾ പറയും, എന്തും നിങ്ങൾക്ക് തിരുത്താം.",
      forgot: "പ്രാതൽ, ഉച്ചഭക്ഷണം, അത്താഴം സമയത്ത് ഒരു ഓർമ്മപ്പെടുത്തൽ, ആ ഭക്ഷണം ഇതുവരെ ലോഗ് ചെയ്തിട്ടില്ലെങ്കിൽ മാത്രം.",
      invisible: "ഓരോ ഭക്ഷണവും ലോഗ് ചെയ്യുന്ന നിമിഷം തന്നെ നിങ്ങളുടെ {kcal}kcal-മായി ഒത്തുനോക്കുന്നു.",
      no_idea: "അടുത്തത് എന്ത് കഴിക്കണമെന്ന് ചാറ്റിനോട് ചോദിക്കൂ. നിങ്ങളുടെ ദിവസത്തിൽ ബാക്കിയുള്ളത് നോക്കി അത് മറുപടി തരും.",
      stressful: "തൂക്കാനോ ടൈപ്പ് ചെയ്യാനോ ഒന്നുമില്ല. ഒരു ഫോട്ടോ, ഒരു ചെറിയ കുറിപ്പ്, കഴിഞ്ഞു.",
      nobody: "ഭക്ഷണത്തെക്കുറിച്ചുള്ള ഏത് ചോദ്യത്തിനും, എപ്പോൾ വേണമെങ്കിലും, നിങ്ങളുടെ സ്വന്തം പ്ലാനിൽ നിന്ന് ചാറ്റ് മറുപടി തരും.",
      creeping: "നിങ്ങളുടെ ഭാരം ലോഗ് ചെയ്ത്, ആഴ്ചതോറുമുള്ള ട്രെൻഡ് കാണൂ, കഴിച്ചതിന്റെ തൊട്ടടുത്ത്.",
      not_enough: "ഓരോ ഭക്ഷണത്തിലും ദിവസത്തിൽ ഇനി എത്ര ബാക്കിയുണ്ടെന്ന് കാണാം, അതിനാൽ ഇനി എന്ത് കഴിക്കാനുണ്ടെന്ന് അറിയാം.",
    },
  },
  example: { title: "ഒരു ഫോട്ടോ നിങ്ങൾക്ക് എന്ത് നൽകുന്നു", note: "ഇതൊരു ഉദാഹരണമാണ്. നിങ്ങളുടെ ഭക്ഷണങ്ങൾ നിങ്ങളുടെ പ്ലാനുമായി ഒത്തുനോക്കുന്നു.", protein: "പ്രോട്ടീൻ", carbs: "കാർബ്സ്", fat: "കൊഴുപ്പ്" },
};

const KN: ChatCopy = {
  idlePlaceholder:  "Calodex ಗೆ ಸಂದೇಶ ಕಳುಹಿಸಿ…",
  continueLabel: "ಮುಂದುವರಿಸಿ",
  saveKept: "ಅದನ್ನು ಉಳಿಸಲಾಗಲಿಲ್ಲ. ನಿಮ್ಮ ಉತ್ತರ ಇನ್ನೂ ಇಲ್ಲೇ ಇದೆ. ಮುಂದುವರಿಸಿ ಒತ್ತಿದರೆ ಅದು ಮತ್ತೆ ಕಳುಹಿಸಲ್ಪಡುತ್ತದೆ.",
  underAgeCard:  {
    title: "{app_name} {age} ವರ್ಷ ಮತ್ತು ಅದಕ್ಕಿಂತ ಮೇಲ್ಪಟ್ಟವರಿಗಾಗಿ",
    body: "ಈ ಆ್ಯಪ್ ಕ್ಯಾಲೊರಿ ಗುರಿಗಳನ್ನು ಹೊಂದಿಸುವ ರೀತಿ ಇನ್ನೂ ಬೆಳೆಯುತ್ತಿರುವ ದೇಹಕ್ಕಾಗಿ ರೂಪಿಸಲಾಗಿಲ್ಲ.",
  },
  underAge:  {
    ask: "ಕ್ಷಮಿಸಿ — ನಾನು ಇಲ್ಲಿಗೆ ನಿಲ್ಲಿಸಬೇಕು. ಟೈಪಿಂಗ್ ತಪ್ಪಿನಿಂದ ಹೀಗಾಗಿದ್ದರೆ, ನಿಮ್ಮ ನಿಜವಾದ ವಯಸ್ಸನ್ನು ಕಳುಹಿಸಿ.",
    confirm: "ಅದೇ ನನ್ನ ನಿಜವಾದ ವಯಸ್ಸು",
    placeholder: "ನಿಮ್ಮ ವಯಸ್ಸು",
    stopped: [
      "ಹಾಗಾದರೆ ನಾವು ಇಲ್ಲಿಗೆ ನಿಲ್ಲಿಸುತ್ತೇವೆ. ನೀವು ಹೇಳಿದ ಎಲ್ಲವನ್ನೂ ನಾನು ಅಳಿಸುತ್ತಿದ್ದೇನೆ.",
      "{age} ವರ್ಷವಾದಾಗ ಮತ್ತೆ ಬನ್ನಿ, ನಾನು ಇಲ್ಲೇ ಇರುತ್ತೇನೆ.",
    ],
    endedPlaceholder: "{app_name} {age} ವರ್ಷ ಮತ್ತು ಅದಕ್ಕಿಂತ ಮೇಲ್ಪಟ್ಟವರಿಗಾಗಿ",
  },
  belowHealthy:  {
    title: "ಅದನ್ನು ಗುರಿಯಾಗಿ ಹೊಂದಿಸಲು ನನಗೆ ಸಾಧ್ಯವಿಲ್ಲ",
    body: "ನಿಮ್ಮ ಎತ್ತರಕ್ಕೆ ಕನಿಷ್ಠ ಆರೋಗ್ಯಕರ ತೂಕ ಸುಮಾರು {kg} kg. ಅದಕ್ಕಿಂತ ಕಡಿಮೆ ಗುರಿಯನ್ನು ನಾವು ಹೊಂದಿಸುವುದಿಲ್ಲ. ನೀವು ವೈದ್ಯರೊಂದಿಗೆ ಬೇರೆ ಏನಾದರೂ ಯೋಜನೆ ಮಾಡುತ್ತಿದ್ದರೆ, ಈ ಆ್ಯಪ್ ಬದಲು ಅವರ ಸಲಹೆಯನ್ನು ಅನುಸರಿಸಿ.",
  },
  switched:  {
    lose: "ಬದಲಾಯಿಸಲಾಗಿದೆ — ತೂಕ ಇಳಿಸುವುದು. kg ನಲ್ಲಿ ನೀವು ಎಷ್ಟು ತಲುಪಲು ಬಯಸುತ್ತೀರಿ? ಇಲ್ಲಿ ವೇಗ ಹೆಚ್ಚಿದ್ದರೆ ಉತ್ತಮವಲ್ಲ — ಅದನ್ನು ಕಾಯ್ದುಕೊಳ್ಳುವುದು ಕಷ್ಟವಷ್ಟೇ.",
  },
  capNoteTail:  " ಅದು ವಾರಕ್ಕೆ ಸುಮಾರು {kg} kg.",
  goalEdit:  {
    cleared: "ನಿಮ್ಮ ಗುರಿ ತೂಕ ಆ ಗುರಿಗೆ ಇನ್ನು ಹೊಂದುತ್ತಿರಲಿಲ್ಲ, ಹಾಗಾಗಿ ಅದನ್ನು ತೆರವುಗೊಳಿಸಲಾಗಿದೆ — ಹೊಸದನ್ನು ಹೊಂದಿಸಿ.",
    worthSetting: "ದಾಖಲಿಸಲಾಗಿದೆ. ಆದರೆ ನಿಮ್ಮ ಗುರಿ ತೂಕ ಇನ್ನು ನಿಮ್ಮ ಗುರಿಗೆ ಹೊಂದುತ್ತಿಲ್ಲ — ಹೊಸದನ್ನು ಹೊಂದಿಸುವುದು ಒಳ್ಳೆಯದು.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · ನಮ್ಮ ಕನಿಷ್ಠ",
    now: "{weight} · ಈಗ",
    nowLowest: "{weight} · ಈಗ · ನಮ್ಮ ಕನಿಷ್ಠ",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "ವಾರಕ್ಕೆ {rate}",
    rateSuffix: "ವಾರಕ್ಕೆ",
    result: "ಸುಮಾರು {month} ವೇಳೆಗೆ {target} · ದಿನಕ್ಕೆ {kcal}kcal",
    capMarker: "ಸೀಮಿತ: ವಾರಕ್ಕೆ {rate}",
    floorMarker: "ಯಾವಾಗಲೂ ಕನಿಷ್ಠ {floor} · ಪ್ರತಿಯೊಂದು ವೇಗವೂ ಇಲ್ಲಿಗೆ ಬರುತ್ತದೆ",
    echo: "{from} ರಿಂದ {to} ವರೆಗೆ.",
  },
  units: { years: "ವರ್ಷ", yearsCount: { one: "{n} ವರ್ಷ", other: "{n} ವರ್ಷಗಳು" } },
  baseline: {
    title: "ನಿಮ್ಮ ಆರಂಭಿಕ ಸ್ಥಿತಿ",
    bmi: "BMI",
    what: "ಬಾಡಿ ಮಾಸ್ ಇಂಡೆಕ್ಸ್",
    bands: { under: "18.5 ಕ್ಕಿಂತ ಕಡಿಮೆ", healthy: "18.5–24.9", over: "25–29.9", obese: "30 ಮತ್ತು ಅದಕ್ಕಿಂತ ಹೆಚ್ಚು" },
  },
  prelim: {
    title: "ನಿಮ್ಮ ಯೋಜನೆ",
    burn: "ನೀವು ಖರ್ಚು ಮಾಡುತ್ತೀರಿ",
    gap: "{delta} ನಿಮ್ಮ ವೇಗ",
    eat: "ನೀವು ತಿನ್ನುತ್ತೀರಿ",
    perDay: "kcal ದಿನಕ್ಕೆ",
    keepTitle: "ನೀವು ಸುಮಾರು {burn}kcal ಖರ್ಚು ಮಾಡುತ್ತೀರಿ",
  },
  ageWhy: "ವಯಸ್ಸಿನೊಂದಿಗೆ ನಿಮ್ಮ ಚಯಾಪಚಯ ಬದಲಾಗುತ್ತದೆ, ಹಾಗಾಗಿ ನಾವು ಅದನ್ನು ಲೆಕ್ಕಕ್ಕೆ ತೆಗೆದುಕೊಳ್ಳುತ್ತೇವೆ",
  echo: {
    rest: "ವಿಶ್ರಾಂತಿಯಲ್ಲಿ: ದಿನಕ್ಕೆ {rest}kcal",
    days: "ನಿಮ್ಮ ದಿನಗಳು {burn}kcal ಖರ್ಚು ಮಾಡುತ್ತವೆ",
  },
  chart: {
    byEait: "{app_name} ಜೊತೆ",
    weightTrend: "ತೂಕದ ಪ್ರವೃತ್ತಿ",
    without: "ಇಲ್ಲದೆ",
    now: "ಈಗ",
    later: "ಮುಂದೆ",
    twoWays: "ಕಾಲಾನಂತರದಲ್ಲಿ ತೂಕ, ಎರಡು ರೀತಿಯಲ್ಲಿ: ಪ್ಲಾನ್‌ನೊಂದಿಗೆ ಮತ್ತು ಪ್ಲಾನ್ ಇಲ್ಲದೆ",
    estimatedProgress: "ಅಂದಾಜು ಪ್ರಗತಿ",
    estimate: "ಅಂದಾಜು",
    target: "ಗುರಿ {weight}",
        monthEstimate: "{month} · ಅಂದಾಜು",
    estimateAria: "ಅಂದಾಜು ತೂಕ: ಈಗ {from}, ಸುಮಾರು {month} ವೇಳೆಗೆ {to}",
  },
  plan: {
    goalLose: "ಗುರಿ: {month} ವೇಳೆಗೆ {delta} ಇಳಿಸುವುದು",
    goalGain: "ಗುರಿ: {month} ವೇಳೆಗೆ {delta} ಹೆಚ್ಚಿಸುವುದು",
    goalMaintain: "ಗುರಿ: ನನ್ನ ತೂಕ ಕಾಯ್ದುಕೊಳ್ಳುವುದು",
    rest: "ವಿಶ್ರಾಂತಿಯಲ್ಲಿ ನಿಮ್ಮ ದೇಹ ಖರ್ಚು ಮಾಡುವುದು", activity: "ನಿಮ್ಮ ಚಟುವಟಿಕೆಯೊಂದಿಗೆ, ಸುಮಾರು", pace: "ನಿಮ್ಮ ವೇಗಕ್ಕೆ ತಕ್ಕಂತೆ ಹೊಂದಾಣಿಕೆ", floor: "ನಾವು ದಾಟದ ಕನಿಷ್ಠ ಮಿತಿ", protein: "ಗುರಿಯಾಗಿಸಬೇಕಾದ ಪ್ರೋಟೀನ್",
  },
  targetSuggestion:  {
    down: "ನನ್ನ ಸಲಹೆ {weight}, ಸುಮಾರು {pct}% ಕಡಿಮೆ, ಉತ್ತಮ ಮೊದಲ ಗುರಿ",
    up: "ನನ್ನ ಸಲಹೆ {weight}, ಸುಮಾರು {pct}% ಹೆಚ್ಚು, ಉತ್ತಮ ಮೊದಲ ಗುರಿ",
  },
  stepper:  { continue: "ಮುಂದುವರಿಸಿ", less: "ಕಡಿಮೆ", more: "ಹೆಚ್ಚು" },
  offerHeadline:  "{month} ವೇಳೆಗೆ {kg} kg ತಲುಪಿ",
  planGoal: { metric: "ಗುರಿ: {month} ವೇಳೆಗೆ {n} kg ಇಳಿಸುವುದು", imperial: "ಗುರಿ: {month} ವೇಳೆಗೆ {n} lb ಇಳಿಸುವುದು" },
  snap: {
    title: "ಫೋಟೋ ತೆಗೆಯಿರಿ, ಅಷ್ಟೇ",
    sub: "ಒಂದು ಫೋಟೋ, ಒಂದು ಊಟ",
    body: "ಕ್ಯಾಮೆರಾವನ್ನು ನಿಮ್ಮ ತಟ್ಟೆಯ ಕಡೆ ಹಿಡಿಯಿರಿ. ಉಳಿದದ್ದು ನಮ್ಮದು.",
    bodyCounted: "ತಕ್ಕಡಿ ಬೇಡ, ಗ್ರಾಂ ಟೈಪ್ ಮಾಡುವುದು ಬೇಡ. ಕೈಯಿಂದ ಎಣಿಸುವುದಕ್ಕಿಂತ ವೇಗ.",
    bullets: ["ಪ್ರತಿ ಊಟ ಒಂದೇ ಫೋಟೋದಿಂದ ಲೆಕ್ಕವಾಗುತ್ತದೆ", "ನಿಮ್ಮ ಪ್ಲಾನ್, ಯಾವಾಗಲೂ ಅಪ್‌ಡೇಟ್"],
    alt: "ಧಾನ್ಯದ ಒಂದು ಬೌಲ್",
  },
  madeForYou: {
    title: "ಹಿಂದಿನ ಸಲ ಏನು ತಡೆಯಿತು, ಈಗ ಏನು ಬೇರೆ",
    youSaid: "ನಿಮ್ಮ ಉತ್ತರ",
    now: {
      too_long: "ಪ್ರತಿ ಊಟಕ್ಕೆ ಒಂದು ಫೋಟೋ. ಆಹಾರಗಳು ಮತ್ತು ಗ್ರಾಂಗಳನ್ನು ನಾವು ಹೇಳುತ್ತೇವೆ, ಏನನ್ನಾದರೂ ನೀವು ಸರಿಪಡಿಸಬಹುದು.",
      forgot: "ತಿಂಡಿ, ಮಧ್ಯಾಹ್ನ ಮತ್ತು ರಾತ್ರಿ ಊಟದ ಹೊತ್ತಿಗೆ ಒಂದು ರಿಮೈಂಡರ್, ಆ ಊಟ ಇನ್ನೂ ಲಾಗ್ ಆಗದಿದ್ದರೆ ಮಾತ್ರ.",
      invisible: "ಪ್ರತಿ ಊಟವನ್ನು ಲಾಗ್ ಮಾಡಿದ ಕೂಡಲೇ ನಿಮ್ಮ {kcal}kcal ಜೊತೆ ಹೋಲಿಸಲಾಗುತ್ತದೆ.",
      no_idea: "ಮುಂದೆ ಏನು ತಿನ್ನಬೇಕು ಎಂದು ಚಾಟ್ ಅನ್ನು ಕೇಳಿ. ನಿಮ್ಮ ದಿನದಲ್ಲಿ ಉಳಿದಿರುವುದನ್ನು ನೋಡಿ ಅದು ಉತ್ತರಿಸುತ್ತದೆ.",
      stressful: "ತೂಕ ಮಾಡುವುದಿಲ್ಲ, ಟೈಪ್ ಮಾಡುವುದಿಲ್ಲ. ಒಂದು ಫೋಟೋ, ಚಿಕ್ಕ ಟಿಪ್ಪಣಿ, ಮುಗಿಯಿತು.",
      nobody: "ಆಹಾರದ ಬಗ್ಗೆ ಯಾವುದೇ ಪ್ರಶ್ನೆಗೆ, ಯಾವಾಗ ಬೇಕಾದರೂ, ನಿಮ್ಮದೇ ಪ್ಲಾನ್ ಆಧರಿಸಿ ಚಾಟ್ ಉತ್ತರಿಸುತ್ತದೆ.",
      creeping: "ನಿಮ್ಮ ತೂಕವನ್ನು ಲಾಗ್ ಮಾಡಿ, ವಾರದಿಂದ ವಾರಕ್ಕೆ ಟ್ರೆಂಡ್ ನೋಡಿ, ನೀವು ತಿಂದದ್ದರ ಪಕ್ಕದಲ್ಲೇ.",
      not_enough: "ಪ್ರತಿ ಊಟ ನಿಮ್ಮ ದಿನದಲ್ಲಿ ಎಷ್ಟು ಉಳಿದಿದೆ ಎಂದು ತೋರಿಸುತ್ತದೆ, ಹಾಗಾಗಿ ಇನ್ನೂ ಏನು ತಿನ್ನಬೇಕು ಎಂದು ತಿಳಿಯುತ್ತದೆ.",
    },
  },
  example: { title: "ಒಂದು ಫೋಟೋ ನಿಮಗೆ ಏನು ಕೊಡುತ್ತದೆ", note: "ಇದು ಒಂದು ಉದಾಹರಣೆ. ನಿಮ್ಮ ಊಟಗಳನ್ನು ನಿಮ್ಮ ಪ್ಲಾನ್ ಜೊತೆ ಹೋಲಿಸಲಾಗುತ್ತದೆ.", protein: "ಪ್ರೋಟೀನ್", carbs: "ಕಾರ್ಬ್ಸ್", fat: "ಕೊಬ್ಬು" },
};

const GU: ChatCopy = {
  idlePlaceholder:  "Calodex ને મેસેજ કરો…",
  continueLabel: "ચાલુ રાખો",
  saveKept: "આ સેવ ન થઈ શક્યું. તમારો જવાબ હજી અહીં જ છે. ચાલુ રાખો દબાવતાં તે ફરીથી મોકલાશે.",
  underAgeCard:  {
    title: "{app_name} {age} અને તેથી વધુ ઉંમરના લોકો માટે છે",
    body: "આ ઍપ જે રીતે કેલરી લક્ષ્ય નક્કી કરે છે, તે હજી વિકસતા શરીર માટે બનાવાયેલી નથી.",
  },
  underAge:  {
    ask: "માફ કરશો — મારે અહીં જ અટકવું પડશે. જો ટાઇપની ભૂલથી આવું થયું હોય, તો બસ તમારી સાચી ઉંમર મોકલો.",
    confirm: "આ જ મારી સાચી ઉંમર છે",
    placeholder: "તમારી ઉંમર",
    stopped: [
      "તો આપણે અહીં જ અટકીએ છીએ. તમે કહેલી દરેક વાત ડિલીટ થઈ રહી છે.",
      "{age} વર્ષની ઉંમરે ફરી આવજો, હું અહીં જ હોઈશ.",
    ],
    endedPlaceholder: "{app_name} {age} અને તેથી વધુ ઉંમરના લોકો માટે છે",
  },
  belowHealthy:  {
    title: "આને લક્ષ્ય તરીકે સેટ કરી શકાય નહીં",
    body: "તમારી ઊંચાઈ માટે સૌથી ઓછું સ્વસ્થ વજન લગભગ {kg} kg છે. અમે તેનાથી ઓછું ધ્યેય નક્કી કરતા નથી. જો કોઈ ડૉક્ટર સાથે કંઈક અલગ નક્કી થયું હોય, તો આ ઍપને બદલે તેમની સલાહ માનો.",
  },
  switched:  {
    lose: "બદલી દીધું — તો વજન ઘટાડવાનું છે. લક્ષ્ય કેટલું રાખીએ, kg માં? અહીં વધુ ઝડપ વધુ સારી નથી — બસ તેને જાળવવું વધુ મુશ્કેલ બને છે.",
  },
  capNoteTail:  " આ લગભગ {kg} kg પ્રતિ અઠવાડિયું છે.",
  goalEdit:  {
    cleared: "તમારું લક્ષ્ય વજન હવે એ ધ્યેય સાથે મેળ ખાતું ન હતું, તેથી તે હટાવી દેવાયું — નવું સેટ કરો.",
    worthSetting: "નોંધી લીધું. જોકે, તમારું લક્ષ્ય વજન હવે તમારા ધ્યેય સાથે મેળ ખાતું નથી — નવું સેટ કરવું સારું રહેશે.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · અમારું ન્યૂનતમ",
    now: "{weight} · અત્યારે",
    nowLowest: "{weight} · અત્યારે · અમારું ન્યૂનતમ",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} પ્રતિ અઠવાડિયું",
    rateSuffix: "પ્રતિ અઠવાડિયું",
    result: "{month} આસપાસ {target} · {kcal}kcal પ્રતિ દિવસ",
    capMarker: "{rate} પ્રતિ અઠવાડિયું પર મર્યાદિત",
    floorMarker: "ક્યારેય {floor} થી ઓછું નહીં · દરેક ઝડપ અહીં જ પહોંચે છે",
    echo: "{from} થી {to} સુધી.",
  },
  units: { years: "વર્ષ", yearsCount: { one: "{n} વર્ષ", other: "{n} વર્ષ" } },
  baseline: {
    title: "તમારો શરૂઆતનો આધાર",
    bmi: "BMI",
    what: "બોડી માસ ઇન્ડેક્સ",
    bands: { under: "18.5 થી ઓછું", healthy: "18.5–24.9", over: "25–29.9", obese: "30 અને તેથી વધુ" },
  },
  prelim: {
    title: "તમારી યોજના",
    burn: "તમે ખર્ચો છો",
    gap: "{delta} તમારી ઝડપ",
    eat: "તમે ખાઓ છો",
    perDay: "kcal પ્રતિ દિવસ",
    keepTitle: "તમે લગભગ {burn}kcal ખર્ચો છો",
  },
  ageWhy: "ઉંમર સાથે તમારું મેટાબોલિઝમ બદલાય છે, તેથી અમે તેને ધ્યાનમાં લઈએ છીએ",
  echo: {
    rest: "આરામની સ્થિતિમાં: {rest}kcal પ્રતિ દિવસ",
    days: "તમારા દિવસો {burn}kcal ખર્ચે છે",
  },
  chart: {
    byEait: "{app_name} સાથે",
    weightTrend: "વજનનો ટ્રેન્ડ",
    without: "વિના",
    now: "અત્યારે",
    later: "પછી",
    twoWays: "સમય સાથે વજન, બે રીતે દોરેલું: પ્લાન સાથે અને પ્લાન વિના",
    estimatedProgress: "અંદાજિત પ્રગતિ",
    estimate: "અંદાજ",
    target: "લક્ષ્ય {weight}",
        monthEstimate: "{month} · અંદાજ",
    estimateAria: "અંદાજિત વજન: અત્યારે {from}, {month} આસપાસ {to}",
  },
  plan: {
    goalLose: "ધ્યેય: −{delta} · {month} સુધીમાં",
    goalGain: "ધ્યેય: +{delta} · {month} સુધીમાં",
    goalMaintain: "ધ્યેય: મારું વજન જાળવવું",
    rest: "આરામની સ્થિતિમાં તમારું શરીર ખર્ચે છે", activity: "તમારી પ્રવૃત્તિ સાથે, લગભગ", pace: "તમારી ઝડપ માટે, અમે ગોઠવણ કરીએ છીએ", floor: "ન્યૂનતમ મર્યાદા, જેનાથી નીચે અમે જતા નથી", protein: "પ્રોટીનનું લક્ષ્ય",
  },
  targetSuggestion:  {
    down: "મારું સૂચન {weight} છે, લગભગ {pct}% ઓછું, એક સારું પહેલું ધ્યેય",
    up: "મારું સૂચન {weight} છે, લગભગ {pct}% વધુ, એક સારું પહેલું ધ્યેય",
  },
  stepper:  { continue: "ચાલુ રાખો", less: "ઓછું", more: "વધુ" },
  offerHeadline:  "{month} સુધીમાં {kg} kg સુધી પહોંચો",
  planGoal: { metric: "ધ્યેય: −{n} kg · {month} સુધીમાં", imperial: "ધ્યેય: −{n} lb · {month} સુધીમાં" },
  snap: {
    title: "ફોટો લો, બસ થઈ ગયું",
    sub: "એક ફોટો, એક ભોજન",
    body: "કૅમેરા તમારી થાળી તરફ રાખો. બાકીનું અમે સંભાળીએ છીએ.",
    bodyCounted: "ન ત્રાજવું, ન ગ્રામ ટાઇપ કરવાના. હાથે ગણવા કરતાં ઝડપી.",
    bullets: ["દરેક ભોજન એક ફોટોથી ગણાય છે", "તમારો પ્લાન, હંમેશાં અપડેટ"],
    alt: "અનાજનો એક બાઉલ",
  },
  madeForYou: {
    title: "ગઈ વખતે શું અટકાવ્યું, અને હવે શું અલગ છે",
    youSaid: "તમારો જવાબ",
    now: {
      too_long: "દરેક ભોજનનો એક ફોટો. અમે વાનગીઓ અને ગ્રામ જણાવીએ, તમે જે જોઈએ તે સુધારી લો.",
      forgot: "નાસ્તા, બપોર અને રાતના જમવા વખતે એક રિમાઇન્ડર, માત્ર જો એ ભોજન હજી નોંધાયું ન હોય.",
      invisible: "દરેક ભોજન નોંધતાં જ તમારા {kcal}kcal સાથે સરખાવાય છે.",
      no_idea: "હવે શું ખાવું તે ચૅટને પૂછો. તમારા દિવસમાં જે બાકી છે તેના આધારે તે જવાબ આપે છે.",
      stressful: "ન કંઈ તોલવાનું, ન ટાઇપ કરવાનું. એક ફોટો, નાની નોંધ, અને કામ પૂરું.",
      nobody: "ચૅટ ખોરાક વિશેના કોઈ પણ સવાલનો જવાબ આપે છે, ગમે ત્યારે, તમારા પોતાના પ્લાન પરથી.",
      creeping: "તમારું વજન નોંધો અને અઠવાડિયે અઠવાડિયે વલણ જુઓ, તમે જે ખાધું તેની સાથે.",
      not_enough: "દરેક ભોજન પર દિવસનું કેટલું બાકી છે તે દેખાય છે, જેથી ખબર રહે કે હજી શું ખાવાનું છે.",
    },
  },
  example: { title: "એક ફોટો તમને શું આપે છે", note: "આ એક ઉદાહરણ છે. તમારાં ભોજન તમારા પ્લાન સાથે સરખાવાય છે.", protein: "પ્રોટીન", carbs: "કાર્બ્સ", fat: "ફૅટ" },
};

const BN: ChatCopy = {
  idlePlaceholder:  "Calodex-কে মেসেজ করুন…",
  continueLabel: "চালিয়ে যান",
  saveKept: "এটি সেভ করা যায়নি। আপনার উত্তর এখনও এখানে আছে। চালিয়ে যান চাপলে আবার পাঠানো হবে।",
  underAgeCard:  {
    title: "{app_name} {age} বছর ও তার বেশি বয়সীদের জন্য",
    body: "এই অ্যাপ যেভাবে ক্যালরির লক্ষ্যমাত্রা ঠিক করে, তা এখনও বেড়ে ওঠা শরীরের জন্য তৈরি নয়।",
  },
  underAge:  {
    ask: "দুঃখিত — এখানেই থামতে হবে। টাইপ করতে ভুল হয়ে থাকলে আপনার আসল বয়সটা পাঠান।",
    confirm: "এটাই আমার আসল বয়স",
    placeholder: "আপনার বয়স",
    stopped: [
      "তাহলে এখানেই থামছি। আপনি যা যা বলেছেন সব মুছে ফেলছি।",
      "{age} বছর বয়সে ফিরে আসুন, আমি থাকব।",
    ],
    endedPlaceholder: "{app_name} {age} বছর ও তার বেশি বয়সীদের জন্য",
  },
  belowHealthy:  {
    title: "এটাকে লক্ষ্য হিসেবে রাখতে পারছি না",
    body: "আপনার উচ্চতার জন্য সর্বনিম্ন স্বাস্থ্যকর ওজন প্রায় {kg} kg। আমরা এর নিচে লক্ষ্য রাখি না। আপনি যদি ডাক্তারের সঙ্গে অন্য কিছু নিয়ে কাজ করেন, তাহলে এই অ্যাপের বদলে তাঁর পরামর্শ মানুন।",
  },
  switched:  {
    lose: "বদলে দিয়েছি — তাহলে ওজন কমানো। কোথায় পৌঁছাতে চান, kg-তে? এখানে দ্রুত মানেই ভালো নয় — শুধু ধরে রাখা কঠিন হয়।",
  },
  capNoteTail:  " এটা সপ্তাহে প্রায় {kg} kg।",
  goalEdit:  {
    cleared: "আপনার লক্ষ্য ওজন আর সেই লক্ষ্যের সঙ্গে মিলছিল না, তাই সেটা খালি করা হয়েছে — নতুন একটা সেট করুন।",
    worthSetting: "রেকর্ড করা হলো। তবে আপনার লক্ষ্য ওজন আর আপনার লক্ষ্যের সঙ্গে মিলছে না — নতুন একটা সেট করা ভালো।",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · আমাদের সর্বনিম্ন",
    now: "{weight} · এখন",
    nowLowest: "{weight} · এখন · আমাদের সর্বনিম্ন",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "সপ্তাহে {rate}",
    rateSuffix: "প্রতি সপ্তাহে",
    result: "{month} নাগাদ {target} · দিনে {kcal}kcal",
    capMarker: "সীমাবদ্ধ: সপ্তাহে {rate}",
    floorMarker: "কখনো {floor}-এর নিচে নয় · প্রতিটি গতি এখানেই থামে",
    echo: "{from} থেকে {to}।",
  },
  units: { years: "বছর", yearsCount: { one: "{n} বছর", other: "{n} বছর" } },
  baseline: {
    title: "আপনার শুরুর অবস্থা",
    bmi: "BMI",
    what: "বডি মাস ইনডেক্স",
    bands: { under: "18.5-এর নিচে", healthy: "18.5–24.9", over: "25–29.9", obese: "30 এবং তার বেশি" },
  },
  prelim: {
    title: "আপনার পরিকল্পনা",
    burn: "আপনি খরচ করেন",
    gap: "{delta} আপনার গতি",
    eat: "আপনি খান",
    perDay: "kcal দিনে",
    keepTitle: "আপনি প্রায় {burn}kcal খরচ করেন",
  },
  ageWhy: "বয়সের সঙ্গে আপনার মেটাবলিজম বদলায়, তাই আমরা সেটা হিসাবে রাখি",
  echo: {
    rest: "বিশ্রামে: দিনে {rest}kcal",
    days: "আপনার দিনগুলো {burn}kcal খরচ করে",
  },
  chart: {
    byEait: "{app_name}-এর সঙ্গে",
    weightTrend: "ওজনের প্রবণতা",
    without: "ছাড়া",
    now: "এখন",
    later: "পরে",
    twoWays: "সময়ের সঙ্গে ওজন, দুইভাবে আঁকা: প্ল্যানসহ আর প্ল্যান ছাড়া",
    estimatedProgress: "আনুমানিক অগ্রগতি",
    estimate: "অনুমান",
    target: "লক্ষ্য ওজন {weight}",
        monthEstimate: "{month} · অনুমান",
    estimateAria: "আনুমানিক ওজন: এখন {from}, {month} নাগাদ {to}",
  },
  plan: {
    goalLose: "লক্ষ্য: −{delta} · {month} নাগাদ",
    goalGain: "লক্ষ্য: +{delta} · {month} নাগাদ",
    goalMaintain: "লক্ষ্য: ওজন ধরে রাখা",
    rest: "বিশ্রামে আপনার শরীর খরচ করে", activity: "আপনার কার্যকলাপসহ, প্রায়", pace: "আপনার গতির জন্য আমরা সমন্বয় করি", floor: "ন্যূনতম সীমা, যার নিচে আমরা যাই না", protein: "প্রোটিনের লক্ষ্যমাত্রা",
  },
  targetSuggestion:  {
    down: "আমার পরামর্শ {weight}, প্রায় {pct}% কম, প্রথম লক্ষ্য হিসেবে ভালো",
    up: "আমার পরামর্শ {weight}, প্রায় {pct}% বেশি, প্রথম লক্ষ্য হিসেবে ভালো",
  },
  stepper:  { continue: "চালিয়ে যান", less: "কম", more: "বেশি" },
  offerHeadline:  "{month} নাগাদ {kg} kg-তে পৌঁছান",
  planGoal: { metric: "লক্ষ্য: −{n} kg · {month} নাগাদ", imperial: "লক্ষ্য: −{n} lb · {month} নাগাদ" },
  snap: {
    title: "ছবি তুলুন, ব্যস",
    sub: "একটা ছবি, একটা খাবার",
    body: "ক্যামেরা আপনার থালার দিকে ধরুন। বাকিটা আমাদের।",
    bodyCounted: "দাঁড়িপাল্লা নেই, গ্রাম টাইপ করা নেই। হাতে গোনার চেয়ে দ্রুত।",
    bullets: ["প্রতিটি খাবার একটা ছবি থেকেই হিসাব হয়", "আপনার প্ল্যান, সবসময় আপডেট"],
    alt: "শস্যের একটা বাটি",
  },
  madeForYou: {
    title: "গতবার কী আটকে দিয়েছিল, আর এবার কী আলাদা",
    youSaid: "আপনার উত্তর",
    now: {
      too_long: "প্রতি খাবারে একটা ছবি। আমরা খাবার আর গ্রাম বলে দিই, আপনি যা খুশি ঠিক করে নিন।",
      forgot: "সকালের জলখাবার, দুপুর আর রাতের খাবারের সময় একটা রিমাইন্ডার, শুধু যদি সেই খাবার এখনও লগ না হয়ে থাকে।",
      invisible: "প্রতিটি খাবার লগ করামাত্র আপনার {kcal}kcal-এর সঙ্গে মিলিয়ে দেখা হয়।",
      no_idea: "এরপর কী খাবেন, চ্যাটকে জিজ্ঞেস করুন। আপনার দিনের যা বাকি, তা দেখে উত্তর দেয়।",
      stressful: "ওজন মাপা বা টাইপ করার কিছু নেই। একটা ছবি, ছোট একটা নোট, ব্যস।",
      nobody: "চ্যাট খাবার নিয়ে যেকোনো প্রশ্নের উত্তর দেয়, যেকোনো সময়, আপনার নিজের প্ল্যান থেকে।",
      creeping: "ওজন লগ করুন আর সপ্তাহে সপ্তাহে প্রবণতা দেখুন, যা খেয়েছেন তার পাশেই।",
      not_enough: "প্রতিটি খাবারে দেখা যায় দিনের কতটা বাকি, তাই বুঝতে পারেন আর কী খাওয়া বাকি।",
    },
  },
  example: { title: "একটা ছবি থেকে কী পান", note: "এটা একটা উদাহরণ। আপনার খাবার আপনার প্ল্যানের সঙ্গে মিলিয়ে দেখা হয়।", protein: "প্রোটিন", carbs: "কার্বস", fat: "ফ্যাট" },
};

const PT_PT: ChatCopy = {
  idlePlaceholder:  "Mensagem para o Calodex…",
  continueLabel: "Continuar",
  saveKept: "Não foi possível guardar. A tua resposta continua aqui. Continuar envia-a de novo.",
  underAgeCard:  {
    title: "O {app_name} é para quem tem {age} anos ou mais",
    body: "A forma como esta app define os alvos de calorias não foi pensada para um corpo que ainda está a crescer.",
  },
  underAge:  {
    ask: "Desculpa — tenho de parar aqui. Se foi um erro de escrita, envia só a tua idade real.",
    confirm: "Essa é a minha idade real",
    placeholder: "A tua idade",
    stopped: [
      "Então paramos aqui. Vou apagar tudo o que me contaste.",
      "Volta quando tiveres {age} anos e eu ando por cá.",
    ],
    endedPlaceholder: "O {app_name} é para quem tem {age} anos ou mais",
  },
  belowHealthy:  {
    title: "Não posso definir isso como alvo",
    body: "O peso saudável mais baixo para a tua altura é cerca de {kg} kg. Não definimos um objetivo abaixo disso. Se estiveres a seguir outra orientação com um médico, segue-a em vez desta app.",
  },
  switched:  {
    lose: "Feito — vamos perder peso. Onde gostavas de chegar, em kg? Mais rápido não é melhor aqui — só é mais difícil de manter.",
  },
  capNoteTail:  " Isso dá cerca de {kg} kg por semana.",
  goalEdit:  {
    cleared: "O teu peso-alvo já não encaixava nesse objetivo, por isso foi apagado — define um novo.",
    worthSetting: "Registado. Mas o teu peso-alvo já não encaixa no teu objetivo — vale a pena definir um novo.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · o mínimo que definimos",
    now: "{weight} · agora",
    nowLowest: "{weight} · agora · o mínimo que definimos",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} por semana",
    rateSuffix: "por semana",
    result: "{target} por volta de {month} · {kcal}kcal por dia",
    capMarker: "limitado a {rate} por semana",
    floorMarker: "nunca abaixo de {floor} · todos os ritmos chegam aqui",
    echo: "De {from} para {to}.",
  },
  units: { years: "anos", yearsCount: { one: "{n} ano", other: "{n} anos" } },
  baseline: {
    title: "O teu ponto de partida",
    bmi: "IMC",
    what: "Índice de massa corporal",
    bands: { under: "abaixo de 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 ou mais" },
  },
  prelim: {
    title: "O teu plano",
    burn: "Gastas",
    gap: "{delta} o teu ritmo",
    eat: "Comes",
    perDay: "kcal por dia",
    keepTitle: "Gastas cerca de {burn}kcal",
  },
  ageWhy: "O teu metabolismo muda com a idade, por isso temos isso em conta",
  echo: {
    rest: "Em repouso: {rest}kcal por dia",
    days: "Os teus dias gastam {burn}kcal",
  },
  chart: {
    byEait: "com o {app_name}",
    weightTrend: "Tendência do peso",
    without: "Sem",
    now: "Agora",
    later: "Depois",
    twoWays: "Peso ao longo do tempo, desenhado de duas formas: com um plano e sem",
    estimatedProgress: "Progresso estimado",
    estimate: "Estimativa",
    target: "Alvo {weight}",
        monthEstimate: "{month} · estimativa",
    estimateAria: "Peso estimado: {from} agora, {to} por volta de {month}",
  },
  plan: {
    goalLose: "Objetivo: −{delta} até {month}",
    goalGain: "Objetivo: +{delta} até {month}",
    goalMaintain: "Objetivo: manter o peso",
    rest: "O teu corpo em repouso gasta", activity: "Com a tua atividade, cerca de", pace: "Para o teu ritmo, ajustamos", floor: "O mínimo abaixo do qual não descemos", protein: "Proteína a atingir",
  },
  targetSuggestion:  {
    down: "Sugiro {weight}, cerca de {pct}% a menos, um bom primeiro objetivo",
    up: "Sugiro {weight}, cerca de {pct}% a mais, um bom primeiro objetivo",
  },
  stepper:  { continue: "Continuar", less: "Menos", more: "Mais" },
  offerHeadline:  "Chegar a {kg} kg até {month}",
  planGoal: { metric: "Objetivo: −{n} kg até {month}", imperial: "Objetivo: −{n} lb até {month}" },
  snap: {
    title: "Uma foto e está feito",
    sub: "Uma foto, uma refeição",
    body: "Aponta a câmara ao prato. O resto é connosco.",
    bodyCounted: "Sem balança, sem escrever gramas. Mais rápido do que contar à mão.",
    bullets: ["Cada refeição contada a partir de uma foto", "O teu plano, sempre em dia"],
    alt: "Uma taça de cereais e legumes",
  },
  madeForYou: {
    title: "O que te travou da última vez, e o que muda agora",
    youSaid: "Disseste",
    now: {
      too_long: "Uma foto por refeição. Nós identificamos os alimentos e as gramas, tu corriges o que for preciso.",
      forgot: "Um lembrete ao pequeno-almoço, almoço e jantar, só se essa refeição ainda não estiver registada.",
      invisible: "Cada refeição é comparada com as tuas {kcal}kcal assim que a registas.",
      no_idea: "Pergunta ao chat o que comer a seguir. Ele responde com base no que resta do teu dia.",
      stressful: "Nada para pesar nem escrever. Uma foto, uma nota curta, e está feito.",
      nobody: "O chat responde a qualquer pergunta sobre comida, a qualquer hora, com base no teu plano.",
      creeping: "Regista o teu peso e vê a tendência semana a semana, ao lado do que comeste.",
      not_enough: "Cada refeição mostra o que resta do teu dia, para veres o que ainda falta comer.",
    },
  },
  example: { title: "O que uma foto te dá", note: "Um exemplo. As tuas são comparadas com o teu plano.", protein: "Proteína", carbs: "Hidratos", fat: "Gordura" },
};

const MS: ChatCopy = {
  idlePlaceholder:  "Mesej Calodex…",
  continueLabel: "Teruskan",
  saveKept: "Itu tidak dapat disimpan. Jawapan anda masih ada di sini. Teruskan akan menghantarnya semula.",
  underAgeCard:  {
    title: "{app_name} untuk {age} tahun ke atas",
    body: "Cara aplikasi ini menetapkan sasaran kalori tidak direka untuk badan yang masih membesar.",
  },
  underAge:  {
    ask: "Maaf — saya terpaksa berhenti di sini. Jika ini berlaku kerana salah taip, hantar sahaja umur sebenar anda.",
    confirm: "Itu umur sebenar saya",
    placeholder: "Umur anda",
    stopped: [
      "Kalau begitu, kita berhenti di sini. Saya memadam semua yang anda beritahu saya.",
      "Kembalilah pada umur {age} tahun, saya masih ada.",
    ],
    endedPlaceholder: "{app_name} untuk {age} tahun ke atas",
  },
  belowHealthy:  {
    title: "Saya tidak boleh menetapkan itu sebagai sasaran",
    body: "Berat sihat terendah untuk ketinggian anda ialah kira-kira {kg} kg. Kami tidak akan menetapkan matlamat di bawahnya. Jika doktor anda menasihatkan sesuatu yang berbeza, ikut nasihat doktor dan bukan aplikasi ini.",
  },
  switched:  {
    lose: "Sudah ditukar — turun berat. Anda mahu ke berapa, dalam kg? Lebih pantas tidak lebih baik di sini — cuma lebih sukar dikekalkan.",
  },
  capNoteTail:  " Itu kira-kira {kg} kg seminggu.",
  goalEdit:  {
    cleared: "Berat sasaran anda tidak lagi sesuai dengan matlamat itu, jadi ia dikosongkan — tetapkan yang baharu.",
    worthSetting: "Direkodkan. Tetapi berat sasaran anda tidak lagi sesuai dengan matlamat anda — elok tetapkan yang baharu.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · terendah yang kami tetapkan",
    now: "{weight} · sekarang",
    nowLowest: "{weight} · sekarang · terendah yang kami tetapkan",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} seminggu",
    rateSuffix: "seminggu",
    result: "{target} sekitar {month} · {kcal}kcal sehari",
    capMarker: "dihadkan pada {rate} seminggu",
    floorMarker: "tidak kurang daripada {floor} · setiap kadar berakhir di sini",
    echo: "Daripada {from} kepada {to}.",
  },
  units: { years: "tahun", yearsCount: { one: "{n} tahun", other: "{n} tahun" } },
  baseline: {
    title: "Titik permulaan anda",
    bmi: "BMI",
    what: "Indeks jisim badan",
    bands: { under: "bawah 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 ke atas" },
  },
  prelim: {
    title: "Pelan anda",
    burn: "Anda membakar",
    gap: "{delta} kadar anda",
    eat: "Anda makan",
    perDay: "kcal sehari",
    keepTitle: "Anda membakar kira-kira {burn}kcal",
  },
  ageWhy: "Metabolisme anda berubah mengikut usia, jadi kami mengambil kira perkara itu",
  echo: {
    rest: "Ketika rehat: {rest}kcal sehari",
    days: "Hari-hari anda membakar {burn}kcal",
  },
  chart: {
    byEait: "dengan {app_name}",
    weightTrend: "Trend berat",
    without: "Tanpa",
    now: "Sekarang",
    later: "Kemudian",
    twoWays: "Berat dari semasa ke semasa, dilukis dua cara: dengan pelan dan tanpa pelan",
    estimatedProgress: "Anggaran kemajuan",
    estimate: "Anggaran",
    target: "Sasaran {weight}",
        monthEstimate: "{month} · anggaran",
    estimateAria: "Anggaran berat: {from} sekarang, {to} sekitar {month}",
  },
  plan: {
    goalLose: "Matlamat: −{delta} menjelang {month}",
    goalGain: "Matlamat: +{delta} menjelang {month}",
    goalMaintain: "Matlamat: kekalkan berat saya",
    rest: "Badan anda ketika rehat membakar", activity: "Dengan aktiviti anda, kira-kira", pace: "Untuk kadar anda, kami laraskan", floor: "Had minimum yang tidak akan kami lepasi", protein: "Sasaran protein",
  },
  targetSuggestion:  {
    down: "Saya cadangkan {weight}, kira-kira {pct}% kurang, matlamat pertama yang baik",
    up: "Saya cadangkan {weight}, kira-kira {pct}% lebih, matlamat pertama yang baik",
  },
  stepper:  { continue: "Teruskan", less: "Kurang", more: "Lagi" },
  offerHeadline:  "Sasaran {kg} kg menjelang {month}",
  planGoal: { metric: "Matlamat: −{n} kg menjelang {month}", imperial: "Matlamat: −{n} lb menjelang {month}" },
  snap: {
    title: "Ambil gambar, siap",
    sub: "Satu foto, satu hidangan",
    body: "Halakan kamera ke pinggan anda. Selebihnya serahkan kepada kami.",
    bodyCounted: "Tanpa penimbang, tanpa menaip gram. Lebih pantas daripada mengira secara manual.",
    bullets: ["Setiap hidangan dikira daripada satu foto", "Pelan anda sentiasa dikemas kini"],
    alt: "Semangkuk bijirin dan sayur",
  },
  madeForYou: {
    title: "Apa yang menghalang anda dulu, dan apa yang berbeza kini",
    youSaid: "Jawapan anda",
    now: {
      too_long: "Satu foto setiap hidangan. Kami kenal pasti makanan dan gramnya, anda betulkan apa-apa sahaja.",
      forgot: "Peringatan waktu sarapan, makan tengah hari dan makan malam, hanya jika hidangan itu belum direkodkan.",
      invisible: "Setiap hidangan disemak serta-merta dengan sasaran anda: {kcal}kcal.",
      no_idea: "Tanya chat apa nak makan seterusnya. Jawapannya berdasarkan baki hari anda.",
      stressful: "Tiada apa perlu ditimbang atau ditaip. Satu foto, nota ringkas, dan siap.",
      nobody: "Chat menjawab apa-apa soalan tentang makanan, bila-bila masa, berdasarkan pelan anda sendiri.",
      creeping: "Rekod berat anda dan lihat trendnya minggu demi minggu, di sebelah apa yang anda makan.",
      not_enough: "Setiap hidangan menunjukkan baki hari anda, jadi anda nampak apa yang masih perlu dimakan.",
    },
  },
  example: { title: "Apa yang anda dapat daripada satu foto", note: "Ini contoh. Hidangan anda disemak dengan pelan anda.", protein: "Protein", carbs: "Karbohidrat", fat: "Lemak" },
};

const CA: ChatCopy = {
  idlePlaceholder:  "Escriu a Calodex…",
  continueLabel: "Continua",
  saveKept: "No s'ha pogut desar. La teva resposta encara és aquí. Amb Continua, s'envia de nou.",
  underAgeCard:  {
    title: "{app_name} és a partir dels {age} anys",
    body: "La manera com aquesta app fixa els objectius de calories no està pensada per a un cos que encara creix.",
  },
  underAge:  {
    ask: "Ho sento — m'he d'aturar aquí. Si ha estat un error en escriure, envia'm la teva edat real.",
    confirm: "Aquesta és la meva edat real",
    placeholder: "La teva edat",
    stopped: [
      "Llavors aquí ens aturem. Elimino tot el que m'has dit.",
      "Torna quan tinguis {age} anys i aquí seré.",
    ],
    endedPlaceholder: "{app_name} és a partir dels {age} anys",
  },
  belowHealthy:  {
    title: "No puc fixar això com a objectiu",
    body: "El pes saludable més baix per a la teva alçada és d'uns {kg} kg. No fixarem cap objectiu per sota. Si un metge et porta un pla diferent, segueix les seves indicacions i no les d'aquesta app.",
  },
  switched:  {
    lose: "Canviat — doncs a baixar. On t'agradaria arribar, en kg? Aquí més ràpid no és millor — només és més difícil de mantenir.",
  },
  capNoteTail:  " Això són uns {kg} kg per setmana.",
  goalEdit:  {
    cleared: "El teu pes objectiu ja no encaixava amb aquesta meta, així que s'ha esborrat — fixa'n un de nou.",
    worthSetting: "Registrat. Tot i així, el teu pes objectiu ja no encaixa amb la teva meta — val la pena fixar-ne un de nou.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · el mínim que fixem",
    now: "{weight} · ara",
    nowLowest: "{weight} · ara · el mínim que fixem",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} per setmana",
    rateSuffix: "per setmana",
    result: "{target} cap a {month} · {kcal}kcal al dia",
    capMarker: "limitat a {rate} per setmana",
    floorMarker: "mai per sota de {floor} · tots els ritmes acaben aquí",
    echo: "De {from} a {to}.",
  },
  units: { years: "anys", yearsCount: { one: "{n} any", other: "{n} anys" } },
  baseline: {
    title: "El teu punt de partida",
    bmi: "IMC",
    what: "Índex de massa corporal",
    bands: { under: "menys de 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 o més" },
  },
  prelim: {
    title: "El teu pla",
    burn: "Cremes",
    gap: "{delta} el teu ritme",
    eat: "Menjes",
    perDay: "kcal al dia",
    keepTitle: "Cremes unes {burn}kcal",
  },
  ageWhy: "El metabolisme canvia amb l'edat, i ho tenim en compte",
  echo: {
    rest: "En repòs: {rest}kcal al dia",
    days: "Els teus dies cremen {burn}kcal",
  },
  chart: {
    byEait: "amb {app_name}",
    weightTrend: "Tendència del pes",
    without: "Sense",
    now: "Ara",
    later: "Més endavant",
    twoWays: "El pes al llarg del temps, dibuixat de dues maneres: amb un pla i sense",
    estimatedProgress: "Progrés estimat",
    estimate: "Estimació",
    target: "Objectiu: {weight}",
        monthEstimate: "{month} · estimació",
    estimateAria: "Pes estimat: {from} ara, {to} cap a {month}",
  },
  plan: {
    goalLose: "Meta: −{delta} cap a {month}",
    goalGain: "Meta: +{delta} cap a {month}",
    goalMaintain: "Meta: mantenir el pes",
    rest: "En repòs, el teu cos crema", activity: "Amb la teva activitat, unes", pace: "Pel teu ritme, ajustem", floor: "El mínim que no travessem", protein: "Proteïna a assolir",
  },
  targetSuggestion:  {
    down: "Et proposo {weight}, un {pct} % menys: un bon primer objectiu",
    up: "Et proposo {weight}, un {pct} % més: un bon primer objectiu",
  },
  stepper:  { continue: "Continua", less: "Menys", more: "Més" },
  offerHeadline:  "{kg} kg cap a {month}",
  planGoal: { metric: "Meta: −{n} kg cap a {month}", imperial: "Meta: −{n} lb cap a {month}" },
  snap: {
    title: "Una foto i fet",
    sub: "Una foto, un àpat",
    body: "Apunta la càmera al plat. De la resta ens n'encarreguem nosaltres.",
    bodyCounted: "Sense bàscula ni grams per teclejar. Més ràpid que comptar a mà.",
    bullets: ["Cada àpat comptat amb una sola foto", "El teu pla, sempre al dia"],
    alt: "Un bol de cereals i verdures",
  },
  madeForYou: {
    title: "Què et va frenar l'última vegada, i què canvia ara",
    youSaid: "Has dit",
    now: {
      too_long: "Una foto per àpat. Nosaltres posem els aliments i els grams, tu corregeixes el que calgui.",
      forgot: "Un avís a l'esmorzar, el dinar i el sopar, només si aquell àpat encara no està registrat.",
      invisible: "Cada àpat es compara amb les teves {kcal}kcal tan bon punt el registres.",
      no_idea: "Pregunta al xat què menjar ara. Respon segons el que queda del teu dia.",
      stressful: "Res a pesar ni a escriure. Una foto, una nota curta, i fet.",
      nobody: "El xat respon qualsevol pregunta sobre menjar, a qualsevol hora, a partir del teu pla.",
      creeping: "Registra el teu pes i mira la tendència setmana a setmana, al costat del que has menjat.",
      not_enough: "Cada àpat mostra el que queda del teu dia, perquè vegis el que encara pots menjar.",
    },
  },
  example: { title: "El que et dona una foto", note: "Un exemple. Els teus es comparen amb el teu pla.", protein: "Proteïna", carbs: "Carbohidrats", fat: "Greix" },
};

const SL: ChatCopy = {
  idlePlaceholder:  "Sporočilo za Calodexa…",
  continueLabel: "Nadaljuj",
  saveKept: "Tega ni bilo mogoče shraniti. Tvoj odgovor je še vedno tu. Gumb Nadaljuj ga pošlje znova.",
  underAgeCard:  {
    title: "{app_name} je za starost od {age} let naprej",
    body: "Način, kako ta aplikacija določa ciljne vrednosti kalorij, ni zasnovan za telo, ki še raste.",
  },
  underAge:  {
    ask: "Oprosti — tu se moram ustaviti. Če je kriva tipkarska napaka, mi pošlji svojo pravo starost.",
    confirm: "To je moja prava starost",
    placeholder: "Tvoja starost",
    stopped: [
      "Potem se tu ustaviva. Brišem vse tvoje odgovore.",
      "Vrni se pri {age} letih, tu bom.",
    ],
    endedPlaceholder: "{app_name} je za starost od {age} let naprej",
  },
  belowHealthy:  {
    title: "Tega ne morem nastaviti kot ciljno težo",
    body: "Najnižja zdrava teža za tvojo višino je približno {kg} kg. Cilja pod njo ne nastavimo. Če z zdravnikom delaš na nečem drugem, upoštevaj zdravnika, ne te aplikacije.",
  },
  switched:  {
    lose: "Preklopljeno — torej izguba teže. Kam želiš priti, v kg? Hitreje tu ni bolje — le težje se ohrani.",
  },
  capNoteTail:  " To je približno {kg} kg na teden.",
  goalEdit:  {
    cleared: "Tvoja ciljna teža se ni več ujemala s tem ciljem, zato je ponastavljena — nastavi novo.",
    worthSetting: "Zabeleženo. Tvoja ciljna teža pa se ne ujema več s ciljem — splača se nastaviti novo.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · najnižje, kar nastavimo",
    now: "{weight} · zdaj",
    nowLowest: "{weight} · zdaj · najnižje, kar nastavimo",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} na teden",
    rateSuffix: "na teden",
    result: "{target} · predvidoma {month} · {kcal}kcal na dan",
    capMarker: "omejeno na {rate} tedensko",
    floorMarker: "nikoli pod {floor} · vsak tempo pristane tu",
    echo: "Od {from} do {to}.",
  },
  units: { years: "let", yearsCount: { one: "{n} leto", other: "{n} let" } },
  baseline: {
    title: "Tvoje izhodišče",
    bmi: "ITM",
    what: "Indeks telesne mase",
    bands: { under: "pod 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 in več" },
  },
  prelim: {
    title: "Tvoj načrt",
    burn: "Porabiš",
    gap: "{delta} tvoj tempo",
    eat: "Ješ",
    perDay: "kcal na dan",
    keepTitle: "Porabiš približno {burn}kcal",
  },
  ageWhy: "Presnova se s starostjo spreminja, zato to upoštevamo",
  echo: {
    rest: "V mirovanju: {rest}kcal na dan",
    days: "Tvoji dnevi porabijo {burn}kcal",
  },
  chart: {
    byEait: "z {app_name}",
    weightTrend: "Gibanje teže",
    without: "Brez",
    now: "Zdaj",
    later: "Pozneje",
    twoWays: "Teža skozi čas, prikazana na dva načina: z načrtom in brez njega",
    estimatedProgress: "Ocenjen napredek",
    estimate: "Ocena",
    target: "Ciljna teža {weight}",
        monthEstimate: "{month} · ocena",
    estimateAria: "Ocenjena teža: zdaj {from}; {to} · predvidoma {month}",
  },
  plan: {
    goalLose: "Cilj: −{delta} · predvidoma {month}",
    goalGain: "Cilj: +{delta} · predvidoma {month}",
    goalMaintain: "Cilj: ohraniti težo",
    rest: "Tvoje telo v mirovanju porabi", activity: "S tvojo aktivnostjo približno", pace: "Za tvoj tempo prilagodimo", floor: "Spodnja meja, pod katero ne gremo", protein: "Beljakovine, ki jih ciljaš",
  },
  targetSuggestion:  {
    down: "Predlagam {weight}, približno {pct} % manj, dober prvi cilj",
    up: "Predlagam {weight}, približno {pct} % več, dober prvi cilj",
  },
  stepper:  { continue: "Nadaljuj", less: "Manj", more: "Več" },
  offerHeadline:  "Cilj {kg} kg · predvidoma {month}",
  planGoal: { metric: "Cilj: −{n} kg · predvidoma {month}", imperial: "Cilj: −{n} lb · predvidoma {month}" },
  snap: {
    title: "Fotka in to je to",
    sub: "Ena fotka, en obrok",
    body: "Usmeri kamero v krožnik. Za ostalo poskrbimo mi.",
    bodyCounted: "Brez tehtnice in tipkanja gramov. Hitreje kot štetje na roke.",
    bullets: ["Vsak obrok izračunan iz ene fotke", "Tvoj načrt vedno posodobljen"],
    alt: "Skleda z žitaricami in zelenjavo",
  },
  madeForYou: {
    title: "Kaj te je zadnjič oviralo in kaj je zdaj drugače",
    youSaid: "Tvoj odgovor",
    now: {
      too_long: "Ena fotka na obrok. Prepoznamo živila in grame, ti pa popraviš karkoli.",
      forgot: "Opomnik ob zajtrku, kosilu in večerji — samo če ta obrok še ni vpisan.",
      invisible: "Vsak obrok takoj primerjamo s tvojim ciljem: {kcal}kcal.",
      no_idea: "Vprašaj klepet, kaj pojesti naslednje. Odgovori glede na to, kar ti ostane od dneva.",
      stressful: "Nič tehtanja ali tipkanja. Fotka, kratka opomba in to je to.",
      nobody: "Klepet odgovori na katerokoli vprašanje o hrani, kadarkoli, na podlagi tvojega načrta.",
      creeping: "Vpisuj težo in spremljaj trend iz tedna v teden ob tem, kar je bilo na krožniku.",
      not_enough: "Vsak obrok pokaže, kaj ti ostane od dneva, da vidiš, kaj še pojesti.",
    },
  },
  example: { title: "Kaj da ena fotka", note: "To je primer. Tvoje obroke primerjamo s tvojim načrtom.", protein: "Beljakovine", carbs: "Ogljikovi hidrati", fat: "Maščobe" },
};

const HR: ChatCopy = {
  idlePlaceholder:  "Poruka za Calodexa…",
  continueLabel: "Nastavi",
  saveKept: "To se nije moglo spremiti. Odgovor je još tu. Dodirom na Nastavi šalje se ponovno.",
  underAgeCard:  {
    title: "{app_name} je za dob {age}+",
    body: "Način na koji ova aplikacija postavlja kalorijske ciljeve nije namijenjen tijelu koje još raste.",
  },
  underAge:  {
    ask: "Žao mi je — ovdje moram stati. Ako je posrijedi tipfeler, samo pošalji svoju pravu dob.",
    confirm: "To je moja prava dob",
    placeholder: "Tvoja dob",
    stopped: [
      "Onda ovdje stajemo. Brišem sve tvoje odgovore.",
      "Vrati se s {age} — bit ću tu.",
    ],
    endedPlaceholder: "{app_name} je za dob {age}+",
  },
  belowHealthy:  {
    title: "To ne mogu postaviti kao ciljnu težinu",
    body: "Najniža zdrava težina za tvoju visinu je oko {kg} kg. Cilj ispod nje nećemo postaviti. Ako s liječnikom radiš na nečem drugom, slijedi liječnika, a ne ovu aplikaciju.",
  },
  switched:  {
    lose: "Prebačeno — mršavljenje. Gdje želiš biti, u kg? Brže ovdje nije bolje — samo je teže održati.",
  },
  capNoteTail:  " To je oko {kg} kg tjedno.",
  goalEdit:  {
    cleared: "Tvoja ciljna težina više nije odgovarala tom cilju pa je poništena — postavi novu.",
    worthSetting: "Primljeno. Ciljna težina ipak više ne odgovara tvom cilju — vrijedi postaviti novu.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · najniže što postavljamo",
    now: "{weight} · sada",
    nowLowest: "{weight} · sada · najniže što postavljamo",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} tjedno",
    rateSuffix: "tjedno",
    result: "{target} · procjena: {month} · {kcal}kcal dnevno",
    capMarker: "ograničeno na {rate} tjedno",
    floorMarker: "nikad ispod {floor} · svaki tempo završava ovdje",
    echo: "Od {from} do {to}.",
  },
  units: { years: "god.", yearsCount: { one: "{n} godina", other: "{n} god." } },
  baseline: {
    title: "Tvoja polazna točka",
    bmi: "BMI",
    what: "Indeks tjelesne mase",
    bands: { under: "ispod 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 i više" },
  },
  prelim: {
    title: "Tvoj plan",
    burn: "Trošiš",
    gap: "{delta} tvoj tempo",
    eat: "Jedeš",
    perDay: "kcal dnevno",
    keepTitle: "Trošiš oko {burn}kcal",
  },
  ageWhy: "Metabolizam se mijenja s godinama, pa to uračunavamo",
  echo: {
    rest: "U mirovanju: {rest}kcal dnevno",
    days: "Tvoji dani troše {burn}kcal",
  },
  chart: {
    byEait: "uz {app_name}",
    weightTrend: "Kretanje težine",
    without: "Bez",
    now: "Sada",
    later: "Kasnije",
    twoWays: "Težina kroz vrijeme, nacrtana na dva načina: s planom i bez njega",
    estimatedProgress: "Procijenjeni napredak",
    estimate: "Procjena",
    target: "Ciljna težina {weight}",
        monthEstimate: "{month} · procjena",
    estimateAria: "Procijenjena težina: sada {from}, {to} — procjena: {month}",
  },
  plan: {
    goalLose: "Cilj: −{delta} · {month}",
    goalGain: "Cilj: +{delta} · {month}",
    goalMaintain: "Cilj: zadržati težinu",
    rest: "Tijelo u mirovanju troši", activity: "S tvojom aktivnošću, oko", pace: "Za tvoj tempo prilagođavamo", floor: "Donja granica koju ne prelazimo", protein: "Ciljani unos proteina",
  },
  targetSuggestion:  {
    down: "Predlažem {weight}, oko {pct}% manje — dobar prvi cilj",
    up: "Predlažem {weight}, oko {pct}% više — dobar prvi cilj",
  },
  stepper:  { continue: "Nastavi", less: "Manje", more: "Više" },
  offerHeadline:  "Cilj: {kg} kg · {month}",
  planGoal: { metric: "Cilj: −{n} kg · {month}", imperial: "Cilj: −{n} lb · {month}" },
  snap: {
    title: "Slikaj i gotovo",
    sub: "Jedna fotka, jedan obrok",
    body: "Usmjeri kameru prema tanjuru. Ostalo je na nama.",
    bodyCounted: "Bez vage i upisivanja grama. Brže od ručnog brojanja.",
    bullets: ["Svaki obrok izračunat iz jedne fotke", "Tvoj plan uvijek ažuran"],
    alt: "Zdjela sa žitaricama i povrćem",
  },
  madeForYou: {
    title: "Što te prošli put kočilo i što je sada drukčije",
    youSaid: "Tvoj odgovor",
    now: {
      too_long: "Jedna fotka po obroku. Mi prepoznamo namirnice i grame, a ti ispraviš što god treba.",
      forgot: "Podsjetnik za doručak, ručak i večeru — samo ako taj obrok još nije upisan.",
      invisible: "Svaki obrok odmah uspoređujemo s tvojim ciljem: {kcal}kcal.",
      no_idea: "Pitaj chat što pojesti sljedeće. Odgovara prema onome što ti je ostalo od dana.",
      stressful: "Ništa za vaganje ni tipkanje. Fotka, kratka bilješka i to je to.",
      nobody: "Chat odgovara na svako pitanje o hrani, bilo kada, prema tvom planu.",
      creeping: "Upisuj težinu i prati trend iz tjedna u tjedan uz ono što je bilo na tanjuru.",
      not_enough: "Svaki obrok pokazuje što ti je ostalo od dana, pa vidiš što još pojesti.",
    },
  },
  example: { title: "Što daje jedna fotka", note: "Ovo je primjer. Tvoje obroke uspoređujemo s tvojim planom.", protein: "Proteini", carbs: "Ugljikohidrati", fat: "Masti" },
};

const SK: ChatCopy = {
  idlePlaceholder:  "Calodex čaká na správu…",
  continueLabel: "Pokračovať",
  saveKept: "Nepodarilo sa to uložiť. Tvoja odpoveď je stále tu. Ťuknutím na Pokračovať ju pošleš znova.",
  underAgeCard:  {
    title: "{app_name} je od {age} rokov",
    body: "Spôsob, akým táto aplikácia nastavuje kalorické normy, nie je určený pre telo, ktoré ešte rastie.",
  },
  underAge:  {
    ask: "Prepáč — tu musím skončiť. Ak sme sa sem dostali kvôli preklepu, pošli svoj skutočný vek.",
    confirm: "To je môj skutočný vek",
    placeholder: "Tvoj vek",
    stopped: [
      "Tak tu končíme. Mažem všetky tvoje odpovede.",
      "Vráť sa, keď budeš mať {age}, budem tu.",
    ],
    endedPlaceholder: "{app_name} je od {age} rokov",
  },
  belowHealthy:  {
    title: "Toto ako cieľ nastaviť nemôžem",
    body: "Najnižšia zdravá váha pre tvoju výšku je asi {kg} kg. Cieľ pod ňou nenastavíme. Ak s lekárom pracuješ na niečom inom, riaď sa ním, nie touto aplikáciou.",
  },
  switched:  {
    lose: "Prepnuté — ideme chudnúť. Kde chceš byť, v kg? Rýchlejšie tu neznamená lepšie — len ťažšie udržateľné.",
  },
  capNoteTail:  " To je asi {kg} kg za týždeň.",
  goalEdit:  {
    cleared: "Tvoja cieľová váha už k tomuto cieľu nesedela, tak sme ju vymazali — nastav novú.",
    worthSetting: "Zapísané. Tvoja cieľová váha však už nesedí s tvojím cieľom — oplatí sa nastaviť novú.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · najnižšia, akú nastavíme",
    now: "{weight} · teraz",
    nowLowest: "{weight} · teraz · najnižšia, akú nastavíme",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} za týždeň",
    rateSuffix: "za týždeň",
    result: "{target} približne {month} · {kcal}kcal denne",
    capMarker: "obmedzené na {rate} za týždeň",
    floorMarker: "nikdy pod {floor} · pri každom tempe",
    echo: "Z {from} na {to}.",
  },
  units: { years: "rokov", yearsCount: { one: "{n} rok", other: "{n} r." } },
  baseline: {
    title: "Tvoj východiskový bod",
    bmi: "BMI",
    what: "Index telesnej hmotnosti",
    bands: { under: "pod 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 a viac" },
  },
  prelim: {
    title: "Tvoj plán",
    burn: "Spáliš",
    gap: "{delta} tvoje tempo",
    eat: "Ješ",
    perDay: "kcal denne",
    keepTitle: "Spáliš asi {burn}kcal",
  },
  ageWhy: "Metabolizmus sa s vekom mení, preto to zohľadňujeme",
  echo: {
    rest: "V pokoji: {rest}kcal denne",
    days: "Tvoje dni spália {burn}kcal",
  },
  chart: {
    byEait: "s {app_name}",
    weightTrend: "Vývoj váhy",
    without: "Bez",
    now: "Teraz",
    later: "Neskôr",
    twoWays: "Váha v čase, dvoma spôsobmi: s plánom a bez neho",
    estimatedProgress: "Odhadovaný pokrok",
    estimate: "Odhad",
    target: "Cieľová váha {weight}",
        monthEstimate: "{month} · odhad",
    estimateAria: "Odhadovaná váha: teraz {from}, {to} približne {month}",
  },
  plan: {
    goalLose: "Cieľ: −{delta} · {month}",
    goalGain: "Cieľ: +{delta} · {month}",
    goalMaintain: "Cieľ: udržať si váhu",
    rest: "Tvoje telo v pokoji spáli", activity: "S tvojou aktivitou asi", pace: "Pre tvoje tempo upravujeme", floor: "Minimum, pod ktoré nejdeme", protein: "Odporúčané bielkoviny",
  },
  targetSuggestion:  {
    down: "Navrhujem {weight}, asi o {pct} % menej, dobrý prvý cieľ",
    up: "Navrhujem {weight}, asi o {pct} % viac, dobrý prvý cieľ",
  },
  stepper:  { continue: "Pokračovať", less: "Menej", more: "Viac" },
  offerHeadline:  "Cieľ {kg} kg · {month}",
  planGoal: { metric: "Cieľ: −{n} kg · {month}", imperial: "Cieľ: −{n} lb · {month}" },
  snap: {
    title: "Odfoť a máš hotovo",
    sub: "Jedna fotka, jedno jedlo",
    body: "Nasmeruj fotoaparát na tanier. O zvyšok sa postaráme my.",
    bodyCounted: "Bez váhy a písania gramov. Rýchlejšie ako počítanie ručne.",
    bullets: ["Každé jedlo spočítané z jednej fotky", "Tvoj plán vždy aktuálny"],
    alt: "Miska s obilninami a zeleninou",
  },
  madeForYou: {
    title: "Čo ti naposledy bránilo a čo je teraz inak",
    youSaid: "Tvoja odpoveď",
    now: {
      too_long: "Jedna fotka na jedlo. Rozpoznáme potraviny aj gramy, ty čokoľvek opravíš.",
      forgot: "Pripomienka pri raňajkách, obede a večeri — len ak to jedlo ešte nie je zapísané.",
      invisible: "Každé jedlo hneď porovnáme s tvojou normou: {kcal}kcal.",
      no_idea: "Opýtaj sa chatu, čo zjesť ďalej. Odpovie podľa toho, čo ti z dňa zostáva.",
      stressful: "Nič na váženie ani písanie. Fotka, krátka poznámka a hotovo.",
      nobody: "Chat odpovie na akúkoľvek otázku o jedle, kedykoľvek, podľa tvojho plánu.",
      creeping: "Zapisuj si váhu a sleduj trend týždeň po týždni vedľa toho, čo bolo na tanieri.",
      not_enough: "Každé jedlo ukáže, čo ti z dňa zostáva, takže vidíš, čo ešte zjesť.",
    },
  },
  example: { title: "Čo dá jedna fotka", note: "Je to ukážka. Tvoje jedlá porovnávame s tvojím plánom.", protein: "Bielkoviny", carbs: "Sacharidy", fat: "Tuky" },
};

const NO: ChatCopy = {
  idlePlaceholder:  "Melding til Calodex…",
  continueLabel: "Fortsett",
  saveKept: "Det kunne ikke lagres. Svaret ditt er fortsatt her. Fortsett sender det på nytt.",
  underAgeCard:  {
    title: "{app_name} er for {age} år og oppover",
    body: "Måten denne appen setter kalorirammer på, er ikke laget for en kropp som fortsatt vokser.",
  },
  underAge:  {
    ask: "Beklager — jeg må stoppe her. Hvis det var en skrivefeil, send bare den riktige alderen din.",
    confirm: "Det er min riktige alder",
    placeholder: "Alderen din",
    stopped: [
      "Da stopper vi her. Jeg sletter alt du har fortalt meg.",
      "Kom tilbake når du er {age}, så er jeg her.",
    ],
    endedPlaceholder: "{app_name} er for {age} år og oppover",
  },
  belowHealthy:  {
    title: "Den målvekten kan jeg ikke sette",
    body: "Den laveste sunne vekten for høyden din er rundt {kg} kg. Vi setter ikke et mål under den. Hvis du jobber med en lege mot noe annet, følg legen i stedet for denne appen.",
  },
  switched:  {
    lose: "Byttet — da går vi ned. Hvor vil du lande, i kg? Raskere er ikke bedre her — det er bare vanskeligere å holde.",
  },
  capNoteTail:  " Det er rundt {kg} kg i uken.",
  goalEdit:  {
    cleared: "Målvekten din passet ikke lenger til det målet, så den er nullstilt — sett en ny.",
    worthSetting: "Notert. Målvekten din passer likevel ikke lenger til målet ditt — lurt å sette en ny.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · laveste vi setter",
    now: "{weight} · nå",
    nowLowest: "{weight} · nå · laveste vi setter",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} i uken",
    rateSuffix: "i uken",
    result: "{target} rundt {month} · {kcal}kcal om dagen",
    capMarker: "begrenset til {rate} i uken",
    floorMarker: "aldri under {floor} · alle tempoer lander her",
    echo: "Fra {from} til {to}.",
  },
  units: { years: "år", yearsCount: { one: "{n} år", other: "{n} år" } },
  baseline: {
    title: "Utgangspunktet ditt",
    bmi: "KMI",
    what: "Kroppsmasseindeks",
    bands: { under: "under 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 og over" },
  },
  prelim: {
    title: "Planen din",
    burn: "Du forbrenner",
    gap: "{delta} tempoet ditt",
    eat: "Du spiser",
    perDay: "kcal om dagen",
    keepTitle: "Du forbrenner rundt {burn}kcal",
  },
  ageWhy: "Stoffskiftet endrer seg med alderen, så vi regner det inn",
  echo: {
    rest: "I hvile: {rest}kcal om dagen",
    days: "Dagene dine forbrenner {burn}kcal",
  },
  chart: {
    byEait: "med {app_name}",
    weightTrend: "Vekttrend",
    without: "Uten",
    now: "Nå",
    later: "Senere",
    twoWays: "Vekt over tid, tegnet på to måter: med plan og uten",
    estimatedProgress: "Anslått fremgang",
    estimate: "Anslag",
    target: "Målvekt {weight}",
        monthEstimate: "{month} · anslag",
    estimateAria: "Anslått vekt: {from} nå, {to} rundt {month}",
  },
  plan: {
    goalLose: "Mål: −{delta} innen {month}",
    goalGain: "Mål: +{delta} innen {month}",
    goalMaintain: "Mål: holde vekten",
    rest: "Kroppen din forbrenner i hvile", activity: "Med aktiviteten din, rundt", pace: "For tempoet ditt justerer vi", floor: "Den nedre grensen vi ikke går under", protein: "Protein å sikte mot",
  },
  targetSuggestion:  {
    down: "Jeg foreslår {weight}, rundt {pct} % ned, et godt første mål",
    up: "Jeg foreslår {weight}, rundt {pct} % opp, et godt første mål",
  },
  stepper:  { continue: "Fortsett", less: "Mindre", more: "Mer" },
  offerHeadline:  "{kg} kg innen {month}",
  planGoal: { metric: "Mål: −{n} kg innen {month}", imperial: "Mål: −{n} lb innen {month}" },
  snap: {
    title: "Knips, ferdig",
    sub: "Ett bilde, ett måltid",
    body: "Rett kameraet mot tallerkenen. Resten fikser vi.",
    bodyCounted: "Ingen vekt, ingen gram å taste inn. Raskere enn å telle for hånd.",
    bullets: ["Hvert måltid telt fra ett bilde", "Planen din, alltid oppdatert"],
    alt: "En bolle med korn og grønnsaker",
  },
  madeForYou: {
    title: "Hva som stoppet deg sist, og hva som er annerledes nå",
    youSaid: "Du sa",
    now: {
      too_long: "Ett bilde per måltid. Vi navngir matvarene og grammene, du retter det som trengs.",
      forgot: "En påminnelse til frokost, lunsj og middag, bare hvis det måltidet ikke er logget ennå.",
      invisible: "Hvert måltid sammenlignes med dine {kcal}kcal med en gang du logger det.",
      no_idea: "Spør chatten hva du skal spise nå. Den svarer ut fra det som er igjen av dagen din.",
      stressful: "Ingenting å veie eller skrive. Et bilde, et kort notat, ferdig.",
      nobody: "Chatten svarer på alle spørsmål om mat, når som helst, ut fra din egen plan.",
      creeping: "Logg vekten din og se trenden uke for uke, ved siden av det du har spist.",
      not_enough: "Hvert måltid viser hva som er igjen av dagen din, så du ser hva du har igjen å spise.",
    },
  },
  example: { title: "Hva ett bilde gir deg", note: "Et eksempel. Dine sammenlignes med planen din.", protein: "Protein", carbs: "Karbohydrater", fat: "Fett" },
};

const FI: ChatCopy = {
  idlePlaceholder:  "Kirjoita Calodexille…",
  continueLabel: "Jatka",
  saveKept: "Tallennus epäonnistui. Vastauksesi on yhä tässä. Jatka lähettää sen uudelleen.",
  underAgeCard:  {
    title: "{app_name} on {age} vuotta täyttäneille",
    body: "Tapa, jolla tämä sovellus asettaa kalorien tavoitetasot, ei sovi vielä kasvavalle keholle.",
  },
  underAge:  {
    ask: "Valitettavasti minun on lopetettava tähän. Jos syynä oli kirjoitusvirhe, lähetä vain oikea ikäsi.",
    confirm: "Tämä on oikea ikäni",
    placeholder: "Ikäsi",
    stopped: [
      "Sitten lopetamme tähän. Poistan kaiken, mitä kerroit minulle.",
      "Palaa, kun olet {age}, olen täällä.",
    ],
    endedPlaceholder: "{app_name} on {age} vuotta täyttäneille",
  },
  belowHealthy:  {
    title: "En voi asettaa tuota tavoitepainoksi",
    body: "Pituudellesi alin terve paino on noin {kg} kg. Emme aseta tavoitetta sen alle. Jos teet lääkärin kanssa töitä jonkin muun tavoitteen eteen, noudata hänen ohjeitaan tämän sovelluksen sijaan.",
  },
  switched:  {
    lose: "Vaihdettu – painonpudotus siis. Mihin haluaisit päätyä, kilogrammoina? Nopeampi ei ole tässä parempi – vain vaikeampi pitää.",
  },
  capNoteTail:  " Se on noin {kg} kg viikossa.",
  goalEdit:  {
    cleared: "Tavoitepainosi ei enää sopinut siihen tavoitteeseen, joten se tyhjennettiin – aseta uusi.",
    worthSetting: "Tallennettu. Tavoitepainosi ei kuitenkaan enää sovi tavoitteeseesi – uusi kannattaa asettaa.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · alin, jonka asetamme",
    now: "{weight} · nyt",
    nowLowest: "{weight} · nyt · alin, jonka asetamme",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} viikossa",
    rateSuffix: "viikossa",
    result: "{target} · arvio: {month} · {kcal}kcal päivässä",
    capMarker: "rajoitettu enintään {rate} viikossa",
    floorMarker: "ei koskaan alle {floor} · tahdista riippumatta",
    echo: "Nykyisestä {from} tavoitepainoon {to}.",
  },
  units: { years: "vuotta", yearsCount: { one: "{n} vuosi", other: "{n} vuotta" } },
  baseline: {
    title: "Lähtötasosi",
    bmi: "BMI",
    what: "Painoindeksi",
    bands: { under: "alle 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 tai yli" },
  },
  prelim: {
    title: "Suunnitelmasi",
    burn: "Kulutat",
    gap: "{delta} tahtisi",
    eat: "Syöt",
    perDay: "kcal päivässä",
    keepTitle: "Kulutat noin {burn}kcal",
  },
  ageWhy: "Aineenvaihdunta muuttuu iän myötä, joten otamme sen huomioon",
  echo: {
    rest: "Levossa: {rest}kcal päivässä",
    days: "Päiväsi kuluttavat {burn}kcal",
  },
  chart: {
    byEait: "{app_name}-sovelluksella",
    weightTrend: "Painon kehitys",
    without: "Ilman",
    now: "Nyt",
    later: "Myöhemmin",
    twoWays: "Paino ajan mittaan kahdella tavalla piirrettynä: suunnitelman kanssa ja ilman",
    estimatedProgress: "Arvioitu edistyminen",
    estimate: "Arvio",
    target: "Tavoitepaino {weight}",
        monthEstimate: "{month} · arvio",
    estimateAria: "Arvioitu paino: nyt {from}, {to} arviolta {month}",
  },
  plan: {
    goalLose: "Tavoite: −{delta} · {month}",
    goalGain: "Tavoite: +{delta} · {month}",
    goalMaintain: "Tavoite: painon säilyttäminen",
    rest: "Levossa kehosi kuluttaa", activity: "Aktiivisuutesi kanssa noin", pace: "Tahtisi mukaan säädämme", floor: "Alaraja, jonka alle emme mene", protein: "Proteiinin tavoitetaso",
  },
  targetSuggestion:  {
    down: "Ehdotan {weight}, noin {pct} % vähemmän, hyvä ensimmäinen tavoite",
    up: "Ehdotan {weight}, noin {pct} % enemmän, hyvä ensimmäinen tavoite",
  },
  stepper:  { continue: "Jatka", less: "Vähemmän", more: "Enemmän" },
  offerHeadline:  "Tavoitepaino {kg} kg · {month}",
  planGoal: { metric: "Tavoite: −{n} kg · {month}", imperial: "Tavoite: −{n} lb · {month}" },
  snap: {
    title: "Kuva, ja valmista",
    sub: "Yksi kuva, yksi ateria",
    body: "Osoita kameralla lautasta. Me hoidamme loput.",
    bodyCounted: "Ei vaakaa, ei grammojen näpyttelyä. Nopeampaa kuin laskeminen käsin.",
    bullets: ["Jokainen ateria laskettu yhdestä kuvasta", "Suunnitelmasi aina ajan tasalla"],
    alt: "Viljakulho",
  },
  madeForYou: {
    title: "Mikä viimeksi pysäytti, ja mikä nyt on toisin",
    youSaid: "Sanoit",
    now: {
      too_long: "Yksi kuva ateriaa kohden. Me nimeämme ruoat ja grammat, sinä korjaat mitä haluat.",
      forgot: "Muistutus aamiaisella, lounaalla ja päivällisellä, vain jos sitä ateriaa ei ole vielä kirjattu.",
      invisible: "Jokaista ateriaa verrataan {kcal}kcal:n tavoitteeseesi heti, kun kirjaat sen.",
      no_idea: "Kysy chatilta, mitä syödä seuraavaksi. Se vastaa sen mukaan, mitä päivästäsi on jäljellä.",
      stressful: "Ei mitään punnittavaa tai kirjoitettavaa. Kuva, lyhyt huomautus, ja valmista.",
      nobody: "Chat vastaa mihin tahansa ruokakysymykseen milloin tahansa, oman suunnitelmasi pohjalta.",
      creeping: "Kirjaa painosi ja näe suunta viikko viikolta, syömisesi rinnalla.",
      not_enough: "Jokainen ateria näyttää, mitä päivästäsi on jäljellä, joten näet, mitä voit vielä syödä.",
    },
  },
  example: { title: "Mitä yksi kuva kertoo", note: "Esimerkki. Sinun ateriasi verrataan suunnitelmaasi.", protein: "Proteiini", carbs: "Hiilihydraatit", fat: "Rasva" },
};

const DA: ChatCopy = {
  idlePlaceholder:  "Skriv til Calodex…",
  continueLabel: "Fortsæt",
  saveKept: "Det kunne ikke gemmes. Dit svar er her stadig. Fortsæt sender det igen.",
  underAgeCard:  {
    title: "{app_name} er fra {age} år",
    body: "Den måde, appen sætter kaloriemål på, er ikke lavet til en krop, der stadig vokser.",
  },
  underAge:  {
    ask: "Beklager — jeg er nødt til at stoppe her. Hvis det skyldes en tastefejl, så send bare din rigtige alder.",
    confirm: "Det er min rigtige alder",
    placeholder: "Din alder",
    stopped: [
      "Så stopper vi her. Jeg sletter alt, hvad du har fortalt mig.",
      "Kom tilbage, når du er {age}, så er jeg her.",
    ],
    endedPlaceholder: "{app_name} er fra {age} år",
  },
  belowHealthy:  {
    title: "Det kan jeg ikke sætte som målvægt",
    body: "Den laveste sunde vægt for din højde er cirka {kg} kg. Vi sætter ikke et mål under den. Hvis du arbejder sammen med en læge om noget andet, så følg lægen frem for denne app.",
  },
  switched:  {
    lose: "Skiftet — så er det vægttab. Hvor vil du gerne ende, i kg? Hurtigere er ikke bedre her — det er bare sværere at holde.",
  },
  capNoteTail:  " Det er cirka {kg} kg om ugen.",
  goalEdit:  {
    cleared: "Din målvægt passede ikke længere til det mål, så den er nulstillet — sæt en ny.",
    worthSetting: "Noteret. Din målvægt passer dog ikke længere til dit mål — det er værd at sætte en ny.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · laveste vi sætter",
    now: "{weight} · nu",
    nowLowest: "{weight} · nu · laveste vi sætter",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} om ugen",
    rateSuffix: "om ugen",
    result: "{target} omkring {month} · {kcal}kcal om dagen",
    capMarker: "begrænset til {rate} om ugen",
    floorMarker: "aldrig under {floor} · alle tempi lander her",
    echo: "Fra {from} til {to}.",
  },
  units: { years: "år", yearsCount: { one: "{n} år", other: "{n} år" } },
  baseline: {
    title: "Dit udgangspunkt",
    bmi: "BMI",
    what: "Body mass index",
    bands: { under: "under 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 og derover" },
  },
  prelim: {
    title: "Din plan",
    burn: "Du forbrænder",
    gap: "{delta} dit tempo",
    eat: "Du spiser",
    perDay: "kcal om dagen",
    keepTitle: "Du forbrænder cirka {burn}kcal",
  },
  ageWhy: "Dit stofskifte ændrer sig med alderen, så det regner vi med",
  echo: {
    rest: "I hvile: {rest}kcal om dagen",
    days: "Dine dage forbrænder {burn}kcal",
  },
  chart: {
    byEait: "med {app_name}",
    weightTrend: "Vægtudvikling",
    without: "Uden",
    now: "Nu",
    later: "Senere",
    twoWays: "Vægt over tid, tegnet på to måder: med en plan og uden",
    estimatedProgress: "Anslåede fremskridt",
    estimate: "Skøn",
    target: "Målvægt {weight}",
        monthEstimate: "{month} · skøn",
    estimateAria: "Anslået vægt: {from} nu, {to} omkring {month}",
  },
  plan: {
    goalLose: "Mål: −{delta} inden {month}",
    goalGain: "Mål: +{delta} inden {month}",
    goalMaintain: "Mål: hold min vægt",
    rest: "Din krop forbrænder i hvile", activity: "Med din aktivitet, cirka", pace: "Til dit tempo justerer vi", floor: "Bundgrænsen, vi ikke går under", protein: "Protein at sigte efter",
  },
  targetSuggestion:  {
    down: "Jeg foreslår {weight}, cirka {pct} % ned, et godt første mål",
    up: "Jeg foreslår {weight}, cirka {pct} % op, et godt første mål",
  },
  stepper:  { continue: "Fortsæt", less: "Mindre", more: "Mere" },
  offerHeadline:  "Nå {kg} kg inden {month}",
  planGoal: { metric: "Mål: −{n} kg inden {month}", imperial: "Mål: −{n} lb inden {month}" },
  snap: {
    title: "Ét billede, så er det klaret",
    sub: "Ét billede, ét måltid",
    body: "Peg kameraet mod tallerkenen. Resten klarer vi.",
    bodyCounted: "Ingen vægt, ingen gram at taste ind. Hurtigere end at tælle i hånden.",
    bullets: ["Hvert måltid regnet ud fra ét billede", "Din plan, altid opdateret"],
    alt: "En kornskål",
  },
  madeForYou: {
    title: "Hvad stoppede dig sidst, og hvad er anderledes nu",
    youSaid: "Du sagde",
    now: {
      too_long: "Ét billede pr. måltid. Vi finder maden og grammene, du retter det, du vil.",
      forgot: "En påmindelse til morgenmad, frokost og aftensmad, kun hvis måltidet ikke er logget endnu.",
      invisible: "Hvert måltid holdes op mod dine {kcal}kcal, så snart du logger det.",
      no_idea: "Spørg chatten, hvad du skal spise nu. Den svarer ud fra det, der er tilbage af din dag.",
      stressful: "Intet at veje eller skrive. Et billede, en kort note, og så er det klaret.",
      nobody: "Chatten svarer på alle madspørgsmål, når som helst, ud fra din egen plan.",
      creeping: "Log din vægt og følg udviklingen uge for uge, ved siden af det, du har spist.",
      not_enough: "Hvert måltid viser, hvad der er tilbage af din dag, så du kan se, hvad du stadig mangler at spise.",
    },
  },
  example: { title: "Hvad ét billede giver dig", note: "Et eksempel. Dine måltider tjekkes mod din plan.", protein: "Protein", carbs: "Kulhydrater", fat: "Fedt" },
};

const HU: ChatCopy = {
  idlePlaceholder:  "Üzenet Calodexnek…",
  continueLabel: "Tovább",
  saveKept: "Ezt nem sikerült menteni. A válaszod még itt van. A Tovább újra elküldi.",
  underAgeCard:  {
    title: "{Az} {app_name} {age} éves kortól használható",
    body: "Az app kalóriacél-számítása nem olyan szervezetre készült, amely még növésben van.",
  },
  underAge:  {
    ask: "Sajnálom — itt meg kell állnom. Ha elírás volt, küldd el a valódi életkorodat.",
    confirm: "Ez a valódi életkorom",
    placeholder: "Életkorod",
    stopped: [
      "Akkor itt megállunk. Törlöm mindazt, amit elmondtál.",
      "Gyere vissza {age} évesen, itt leszek.",
    ],
    endedPlaceholder: "{Az} {app_name} {age} éves kortól használható",
  },
  belowHealthy:  {
    title: "Ezt nem tudom célként beállítani",
    body: "A magasságodhoz tartozó legalacsonyabb egészséges testsúly kb. {kg} kg. Ennél alacsonyabb célt nem állítunk be. Ha orvossal dolgozol valami máson, az ő útmutatását kövesd, ne ezt az appot.",
  },
  switched:  {
    lose: "Átállítva — akkor fogyás. Hová szeretnél eljutni, kg-ban? A gyorsabb itt nem jobb — csak nehezebb megtartani.",
  },
  capNoteTail:  " Ez hetente kb. {kg} kg.",
  goalEdit:  {
    cleared: "A célsúlyod már nem illett ehhez a célhoz, ezért töröltük — állíts be újat.",
    worthSetting: "Elmentve. A célsúlyod viszont már nem illik a célodhoz — érdemes újat beállítani.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · legalacsonyabb cél",
    now: "{weight} · most",
    nowLowest: "{weight} · most · legalacsonyabb cél",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "heti {rate}",
    rateSuffix: "hetente",
    result: "{target} · kb. {month} · napi {kcal}kcal",
    capMarker: "legfeljebb heti {rate}",
    floorMarker: "sosem megy {floor} alá · minden tempó itt köt ki",
    echo: "{from} → {to}.",
  },
  units: { years: "év", yearsCount: { one: "{n} év", other: "{n} év" } },
  baseline: {
    title: "A kiindulópontod",
    bmi: "BMI",
    what: "Testtömegindex",
    bands: { under: "18.5 alatt", healthy: "18.5–24.9", over: "25–29.9", obese: "30 vagy több" },
  },
  prelim: {
    title: "A terved",
    burn: "Elégetsz",
    gap: "{delta} a tempód",
    eat: "Eszel",
    perDay: "kcal naponta",
    keepTitle: "Nagyjából {burn}kcal-t égetsz el",
  },
  ageWhy: "Az anyagcseréd az életkorral változik, ezt is beszámítjuk",
  echo: {
    rest: "Nyugalomban: napi {rest}kcal",
    days: "A napjaid elégetnek {burn}kcal-t",
  },
  chart: {
    byEait: "{az} {app_name_tel}",
    weightTrend: "Testsúlytrend",
    without: "Nélküle",
    now: "Most",
    later: "Később",
    twoWays: "Testsúly az idő függvényében, kétféleképp: tervvel és terv nélkül",
    estimatedProgress: "Becsült haladás",
    estimate: "Becslés",
    target: "Cél: {weight}",
        monthEstimate: "{month} · becslés",
    estimateAria: "Becsült testsúly: most {from}, kb. {month}: {to}",
  },
  plan: {
    goalLose: "Cél: −{delta} · határidő: {month}",
    goalGain: "Cél: +{delta} · határidő: {month}",
    goalMaintain: "Cél: a testsúlyom megtartása",
    rest: "Nyugalomban a tested ennyit éget el", activity: "Az aktivitásoddal nagyjából", pace: "A tempódhoz igazítunk", floor: "Az alsó határ, amit nem lépünk át", protein: "Fehérjecél",
  },
  targetSuggestion:  {
    down: "Javaslatom: {weight}, kb. {pct}%-kal kevesebb, jó első cél",
    up: "Javaslatom: {weight}, kb. {pct}%-kal több, jó első cél",
  },
  stepper:  { continue: "Tovább", less: "Kevesebb", more: "Több" },
  offerHeadline:  "Cél: {kg} kg · határidő: {month}",
  planGoal: { metric: "Cél: −{n} kg · határidő: {month}", imperial: "Cél: −{n} lb · határidő: {month}" },
  snap: {
    title: "Egy fotó, és kész",
    sub: "Egy fotó, egy étkezés",
    body: "Fordítsd a kamerát a tányérra. A többit mi intézzük.",
    bodyCounted: "Se mérleg, se grammok begépelése. Gyorsabb, mint kézzel számolni.",
    bullets: ["Minden étkezés kiszámolva egyetlen fotóból", "A terved, mindig naprakészen"],
    alt: "Gabonás tál",
  },
  madeForYou: {
    title: "Mi akasztott meg legutóbb, és mi más most",
    youSaid: "Ezt mondtad",
    now: {
      too_long: "Étkezésenként egy fotó. Mi megnevezzük az ételeket és a grammokat, te bármit javíthatsz.",
      forgot: "Emlékeztető reggelinél, ebédnél és vacsoránál, csak ha az az étkezés még nincs rögzítve.",
      invisible: "Amint rögzítesz egy étkezést, összevetjük a {kcal}kcal-os kereteddel.",
      no_idea: "Kérdezd meg a chatet, mit egyél legközelebb. Abból válaszol, ami a napodból még hátravan.",
      stressful: "Semmit nem kell lemérni vagy begépelni. Egy fotó, egy rövid megjegyzés, és kész.",
      nobody: "A chat bármikor válaszol bármilyen étkezési kérdésre, a saját terved alapján.",
      creeping: "Rögzítsd a testsúlyod, és kövesd hétről hétre az alakulását, mellette azzal, amit ettél.",
      not_enough: "Minden étkezésnél látod, mennyi maradt a napodból, így tudod, mit ehetsz még.",
    },
  },
  example: { title: "Mit ad egyetlen fotó", note: "Csak egy példa. A tiédet a terved alapján ellenőrizzük.", protein: "Fehérje", carbs: "Szénhidrát", fat: "Zsír" },
};

const EL: ChatCopy = {
  idlePlaceholder:  "Μήνυμα προς Calodex…",
  continueLabel: "Συνέχεια",
  saveKept: "Δεν ήταν δυνατή η αποθήκευση. Η απάντησή σου είναι ακόμα εδώ. Πάτα Συνέχεια για να σταλεί ξανά.",
  underAgeCard:  {
    title: "Το {app_name} είναι για ηλικίες {age} και άνω",
    body: "Ο τρόπος που αυτή η εφαρμογή ορίζει στόχους θερμίδων δεν είναι σχεδιασμένος για σώμα που ακόμα αναπτύσσεται.",
  },
  underAge:  {
    ask: "Συγγνώμη — πρέπει να σταματήσω εδώ. Αν φταίει κάποιο τυπογραφικό, απλώς στείλε την πραγματική σου ηλικία.",
    confirm: "Αυτή είναι η πραγματική μου ηλικία",
    placeholder: "Η ηλικία σου",
    stopped: [
      "Τότε σταματάμε εδώ. Διαγράφω όλα όσα μου είπες.",
      "Έλα ξανά στα {age} και θα είμαι εδώ.",
    ],
    endedPlaceholder: "Το {app_name} είναι για ηλικίες {age} και άνω",
  },
  belowHealthy:  {
    title: "Δεν μπορώ να το ορίσω ως στόχο",
    body: "Το χαμηλότερο υγιές βάρος για το ύψος σου είναι περίπου {kg} kg. Δεν θα ορίσουμε στόχο κάτω από αυτό. Αν δουλεύεις με γιατρό για κάτι διαφορετικό, ακολούθησε τις ιατρικές οδηγίες κι όχι αυτή την εφαρμογή.",
  },
  switched:  {
    lose: "Έγινε — πάμε για απώλεια. Πού θα ήθελες να φτάσεις, σε kg; Το πιο γρήγορο δεν είναι καλύτερο εδώ — απλώς πιο δύσκολο να διατηρηθεί.",
  },
  capNoteTail:  " Αυτό είναι περίπου {kg} kg την εβδομάδα.",
  goalEdit:  {
    cleared: "Το βάρος-στόχος σου δεν ταίριαζε πια με αυτόν τον στόχο, οπότε διαγράφηκε — όρισε νέο.",
    worthSetting: "Καταχωρίστηκε. Το βάρος-στόχος σου όμως δεν ταιριάζει πια με τον στόχο σου — αξίζει να ορίσεις νέο.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · το κατώτατο που ορίζουμε",
    now: "{weight} · τώρα",
    nowLowest: "{weight} · τώρα · το κατώτατο που ορίζουμε",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} την εβδομάδα",
    rateSuffix: "την εβδομάδα",
    result: "{target} περίπου έως {month} · {kcal}kcal την ημέρα",
    capMarker: "περιορισμένο σε {rate} την εβδομάδα",
    floorMarker: "ποτέ κάτω από {floor} · κάθε ρυθμός καταλήγει εδώ",
    echo: "Από {from} σε {to}.",
  },
  units: { years: "έτη", yearsCount: { one: "{n} έτος", other: "{n} έτη" } },
  baseline: {
    title: "Το σημείο εκκίνησής σου",
    bmi: "ΔΜΣ",
    what: "Δείκτης μάζας σώματος",
    bands: { under: "κάτω από 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 και άνω" },
  },
  prelim: {
    title: "Το πλάνο σου",
    burn: "Καίς",
    gap: "{delta} ο ρυθμός σου",
    eat: "Τρως",
    perDay: "kcal την ημέρα",
    keepTitle: "Καίς περίπου {burn}kcal",
  },
  ageWhy: "Ο μεταβολισμός σου αλλάζει με την ηλικία, γι' αυτό το υπολογίζουμε",
  echo: {
    rest: "Σε ηρεμία: {rest}kcal την ημέρα",
    days: "Οι μέρες σου καίνε {burn}kcal",
  },
  chart: {
    byEait: "με το {app_name}",
    weightTrend: "Τάση βάρους",
    without: "Χωρίς",
    now: "Τώρα",
    later: "Αργότερα",
    twoWays: "Το βάρος στον χρόνο, με δύο τρόπους: με πλάνο και χωρίς",
    estimatedProgress: "Εκτιμώμενη πρόοδος",
    estimate: "Εκτίμηση",
    target: "Στόχος {weight}",
        monthEstimate: "{month} · εκτίμηση",
    estimateAria: "Εκτιμώμενο βάρος: {from} τώρα, {to} περίπου έως {month}",
  },
  plan: {
    goalLose: "Στόχος: −{delta} έως {month}",
    goalGain: "Στόχος: +{delta} έως {month}",
    goalMaintain: "Στόχος: να διατηρήσω το βάρος μου",
    rest: "Σε ηρεμία το σώμα σου καίει", activity: "Με τη δραστηριότητά σου, περίπου", pace: "Για τον ρυθμό σου, προσαρμόζουμε", floor: "Το κατώτατο όριο που δεν περνάμε", protein: "Στόχος πρωτεΐνης",
  },
  targetSuggestion:  {
    down: "Προτείνω {weight}, περίπου {pct}% λιγότερο, ένας καλός πρώτος στόχος",
    up: "Προτείνω {weight}, περίπου {pct}% περισσότερο, ένας καλός πρώτος στόχος",
  },
  stepper:  { continue: "Συνέχεια", less: "Λιγότερο", more: "Περισσότερο" },
  offerHeadline:  "{kg} kg έως {month}",
  planGoal: { metric: "Στόχος: −{n} kg έως {month}", imperial: "Στόχος: −{n} lb έως {month}" },
  snap: {
    title: "Μια φωτογραφία, τέλος",
    sub: "Μία φωτογραφία, ένα γεύμα",
    body: "Στρέψε την κάμερα στο πιάτο. Τα υπόλοιπα τα αναλαμβάνουμε εμείς.",
    bodyCounted: "Χωρίς ζυγαριά, χωρίς πληκτρολόγηση γραμμαρίων. Πιο γρήγορα από το μέτρημα με το χέρι.",
    bullets: ["Κάθε γεύμα υπολογίζεται από μία φωτογραφία", "Το πλάνο σου, πάντα ενημερωμένο"],
    alt: "Ένα μπολ με δημητριακά",
  },
  madeForYou: {
    title: "Τι σε σταμάτησε την προηγούμενη φορά και τι αλλάζει τώρα",
    youSaid: "Είπες",
    now: {
      too_long: "Μία φωτογραφία ανά γεύμα. Εμείς βρίσκουμε τα τρόφιμα και τα γραμμάρια, εσύ διορθώνεις ό,τι θέλεις.",
      forgot: "Υπενθύμιση στο πρωινό, στο μεσημεριανό και στο βραδινό, μόνο αν το γεύμα δεν έχει καταγραφεί ακόμα.",
      invisible: "Κάθε γεύμα ελέγχεται με βάση τις {kcal}kcal σου μόλις το καταγράψεις.",
      no_idea: "Ρώτα το chat τι να φας μετά. Απαντά με βάση ό,τι απομένει από τη μέρα σου.",
      stressful: "Τίποτα για ζύγισμα ή πληκτρολόγηση. Μια φωτογραφία, μια σύντομη σημείωση, και τέλος.",
      nobody: "Το chat απαντά σε κάθε ερώτηση για το φαγητό, οποιαδήποτε ώρα, με βάση το δικό σου πλάνο.",
      creeping: "Κατέγραψε το βάρος σου και δες την τάση εβδομάδα με εβδομάδα, δίπλα σε ό,τι έφαγες.",
      not_enough: "Κάθε γεύμα δείχνει τι απομένει από τη μέρα σου, ώστε να βλέπεις τι μένει ακόμα να φας.",
    },
  },
  example: { title: "Τι σου δίνει μία φωτογραφία", note: "Ένα παράδειγμα. Τα δικά σου γεύματα ελέγχονται με βάση το πλάνο σου.", protein: "Πρωτεΐνη", carbs: "Υδατάνθρακες", fat: "Λιπαρά" },
};

const RO: ChatCopy = {
  idlePlaceholder:  "Scrie-i lui Calodex…",
  continueLabel: "Continuă",
  saveKept: "Nu s-a putut salva. Răspunsul tău e încă aici. Continuă îl trimite din nou.",
  underAgeCard:  {
    title: "{app_name} e de la {age} ani",
    body: "Modul în care aplicația stabilește țintele de calorii nu e gândit pentru un corp aflat încă în creștere.",
  },
  underAge:  {
    ask: "Îmi pare rău — trebuie să mă opresc aici. Dacă e o greșeală de tastare, trimite-mi vârsta reală.",
    confirm: "Asta e vârsta mea reală",
    placeholder: "Vârsta ta",
    stopped: [
      "Atunci ne oprim aici. Șterg tot ce mi-ai spus.",
      "Revino la {age} ani și o să fiu aici.",
    ],
    endedPlaceholder: "{app_name} e de la {age} ani",
  },
  belowHealthy:  {
    title: "Nu pot seta asta ca țintă",
    body: "Cea mai mică greutate sănătoasă pentru înălțimea ta e de aproximativ {kg} kg. Nu stabilim un obiectiv sub ea. Dacă lucrezi cu un medic la altceva, urmează-i sfaturile, nu pe ale acestei aplicații.",
  },
  switched:  {
    lose: "Am schimbat — deci slăbim. Unde ai vrea să ajungi, în kg? Mai repede nu e mai bine aici — e doar mai greu de menținut.",
  },
  capNoteTail:  " Asta înseamnă cam {kg} kg pe săptămână.",
  goalEdit:  {
    cleared: "Greutatea țintă nu se mai potrivea cu acest obiectiv, așa că a fost ștearsă — setează una nouă.",
    worthSetting: "Am notat. Totuși, greutatea țintă nu se mai potrivește cu obiectivul tău — merită să setezi una nouă.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · minimul nostru",
    now: "{weight} · acum",
    nowLowest: "{weight} · acum · minimul nostru",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} pe săptămână",
    rateSuffix: "pe săptămână",
    result: "{target} cam în {month} · {kcal}kcal pe zi",
    capMarker: "plafonat la {rate} pe săptămână",
    floorMarker: "niciodată sub {floor} · orice ritm ajunge aici",
    echo: "De la {from} la {to}.",
  },
  units: { years: "ani", yearsCount: { one: "{n} an", other: "{n} ani" } },
  baseline: {
    title: "Punctul tău de pornire",
    bmi: "IMC",
    what: "Indicele de masă corporală",
    bands: { under: "sub 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 și peste" },
  },
  prelim: {
    title: "Planul tău",
    burn: "Arzi",
    gap: "{delta} ritmul tău",
    eat: "Mănânci",
    perDay: "kcal pe zi",
    keepTitle: "Arzi cam {burn}kcal",
  },
  ageWhy: "Metabolismul se schimbă odată cu vârsta, așa că ținem cont de asta",
  echo: {
    rest: "În repaus: {rest}kcal pe zi",
    days: "Zilele tale ard {burn}kcal",
  },
  chart: {
    byEait: "cu {app_name}",
    weightTrend: "Tendința greutății",
    without: "Fără",
    now: "Acum",
    later: "Mai târziu",
    twoWays: "Greutatea în timp, desenată în două feluri: cu plan și fără",
    estimatedProgress: "Progres estimat",
    estimate: "Estimare",
    target: "Țintă {weight}",
        monthEstimate: "{month} · estimare",
    estimateAria: "Greutate estimată: {from} acum, {to} cam în {month}",
  },
  plan: {
    goalLose: "Obiectiv: −{delta} până în {month}",
    goalGain: "Obiectiv: +{delta} până în {month}",
    goalMaintain: "Obiectiv: să-mi mențin greutatea",
    rest: "În repaus, corpul tău arde", activity: "Cu activitatea ta, cam", pace: "Pentru ritmul tău, ajustăm", floor: "Pragul minim sub care nu coborâm", protein: "Ținta de proteine",
  },
  targetSuggestion:  {
    down: "Îți sugerez {weight}, cu aproximativ {pct}% mai puțin, un prim obiectiv bun",
    up: "Îți sugerez {weight}, cu aproximativ {pct}% mai mult, un prim obiectiv bun",
  },
  stepper:  { continue: "Continuă", less: "Mai puțin", more: "Mai mult" },
  offerHeadline:  "{kg} kg până în {month}",
  planGoal: { metric: "Obiectiv: −{n} kg până în {month}", imperial: "Obiectiv: −{n} lb până în {month}" },
  snap: {
    title: "O poză și gata",
    sub: "O poză, o masă",
    body: "Îndreaptă camera spre farfurie. Restul e treaba noastră.",
    bodyCounted: "Fără cântar, fără grame tastate. Mai rapid decât număratul de mână.",
    bullets: ["Fiecare masă calculată dintr-o poză", "Planul tău, mereu la zi"],
    alt: "Un bol cu cereale și legume",
  },
  madeForYou: {
    title: "Ce te-a oprit data trecută și ce e diferit acum",
    youSaid: "Ai spus",
    now: {
      too_long: "O poză la fiecare masă. Noi numim alimentele și gramele, tu corectezi ce e nevoie.",
      forgot: "Un memento la micul dejun, la prânz și la cină, doar dacă masa respectivă nu e încă înregistrată.",
      invisible: "Fiecare masă e comparată cu ținta ta de {kcal}kcal imediat ce o înregistrezi.",
      no_idea: "Întreabă chatul ce să mănânci mai departe. Răspunde pornind de la ce a mai rămas din ziua ta.",
      stressful: "Nimic de cântărit sau de tastat. O poză, o notă scurtă și gata.",
      nobody: "Chatul răspunde la orice întrebare despre mâncare, oricând, pornind de la planul tău.",
      creeping: "Notează-ți greutatea și vezi tendința săptămână de săptămână, lângă ce ai mâncat.",
      not_enough: "Fiecare masă arată ce a mai rămas din ziua ta, ca să vezi ce mai ai de mâncat.",
    },
  },
  example: { title: "Ce îți oferă o poză", note: "Un exemplu. Ale tale sunt comparate cu planul tău.", protein: "Proteine", carbs: "Carbohidrați", fat: "Grăsimi" },
};

const CS: ChatCopy = {
  idlePlaceholder:  "Zpráva pro Calodex…",
  continueLabel: "Pokračovat",
  saveKept: "Nepodařilo se to uložit. Tvoje odpověď tu pořád je. Tlačítko Pokračovat ji odešle znovu.",
  underAgeCard:  {
    title: "{app_name} je od {age} let",
    body: "Způsob, jakým aplikace nastavuje kalorické cíle, není určen pro tělo, které ještě roste.",
  },
  underAge:  {
    ask: "Promiň — tady musím skončit. Pokud jde o překlep, prostě pošli svůj skutečný věk.",
    confirm: "To je můj skutečný věk",
    placeholder: "Tvůj věk",
    stopped: [
      "Tak tady končíme. Mažu všechny tvoje odpovědi.",
      "Vrať se, až ti bude {age}, budu tu.",
    ],
    endedPlaceholder: "{app_name} je od {age} let",
  },
  belowHealthy:  {
    title: "Tohle jako cíl nastavit nemůžu",
    body: "Nejnižší zdravá váha pro tvou výšku je asi {kg} kg. Cíl pod ni nenastavíme. Pokud s lékařem řešíš něco jiného, řiď se jím, ne touto aplikací.",
  },
  switched:  {
    lose: "Přepnuto — tak hubneme. Kam se chceš dostat, v kg? Rychleji tu neznamená líp — jen se to hůř udrží.",
  },
  capNoteTail:  " To je asi {kg} kg týdně.",
  goalEdit:  {
    cleared: "Tvoje cílová váha už k tomuto cíli neseděla, takže je smazaná — nastav novou.",
    worthSetting: "Zapsáno. Tvoje cílová váha ale už k cíli nesedí — vyplatí se nastavit novou.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · nejnižší, co nastavíme",
    now: "{weight} · teď",
    nowLowest: "{weight} · teď · nejnižší, co nastavíme",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} týdně",
    rateSuffix: "týdně",
    result: "{target} · odhad: {month} · {kcal}kcal denně",
    capMarker: "omezeno na {rate} týdně",
    floorMarker: "nikdy pod {floor} · při každém tempu",
    echo: "Z {from} na {to}.",
  },
  units: { years: "let", yearsCount: { one: "{n} rok", other: "{n} let" } },
  baseline: {
    title: "Tvůj výchozí bod",
    bmi: "BMI",
    what: "Index tělesné hmotnosti",
    bands: { under: "pod 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 a více" },
  },
  prelim: {
    title: "Tvůj plán",
    burn: "Spálíš",
    gap: "{delta} tvoje tempo",
    eat: "Jíš",
    perDay: "kcal denně",
    keepTitle: "Spálíš zhruba {burn}kcal",
  },
  ageWhy: "S věkem se mění metabolismus, a tak s tím počítáme",
  echo: {
    rest: "V klidu: {rest}kcal denně",
    days: "Tvoje dny spálí {burn}kcal",
  },
  chart: {
    byEait: "s {app_name}",
    weightTrend: "Vývoj váhy",
    without: "Bez",
    now: "Teď",
    later: "Později",
    twoWays: "Váha v čase, dvěma způsoby: s plánem a bez něj",
    estimatedProgress: "Odhadovaný pokrok",
    estimate: "Odhad",
    target: "Cíl {weight}",
        monthEstimate: "{month} · odhad",
    estimateAria: "Odhadovaná váha: teď {from}, odhad na {month}: {to}",
  },
  plan: {
    goalLose: "Cíl: −{delta} · orientačně {month}",
    goalGain: "Cíl: +{delta} · orientačně {month}",
    goalMaintain: "Cíl: udržet váhu",
    rest: "Tvoje tělo v klidu spálí", activity: "S tvou aktivitou zhruba", pace: "Pro tvoje tempo upravujeme", floor: "Minimum, pod které nejdeme", protein: "Cílové bílkoviny",
  },
  targetSuggestion:  {
    down: "Navrhuji {weight}, zhruba o {pct} % méně, dobrý první cíl",
    up: "Navrhuji {weight}, zhruba o {pct} % více, dobrý první cíl",
  },
  stepper:  { continue: "Pokračovat", less: "Méně", more: "Více" },
  offerHeadline:  "Cíl: {kg} kg · orientačně {month}",
  planGoal: { metric: "Cíl: −{n} kg · orientačně {month}", imperial: "Cíl: −{n} lb · orientačně {month}" },
  snap: {
    title: "Vyfoť a máš hotovo",
    sub: "Jedna fotka, jedno jídlo",
    body: "Namiř foťák na talíř. O zbytek se postaráme.",
    bodyCounted: "Žádná váha, žádné vypisování gramů. Rychlejší než počítání ručně.",
    bullets: ["Každé jídlo spočítané z jedné fotky", "Tvůj plán vždy aktuální"],
    alt: "Miska s obilovinami a zeleninou",
  },
  madeForYou: {
    title: "Co ti minule bránilo a co je teď jinak",
    youSaid: "Tvoje odpověď",
    now: {
      too_long: "Jedna fotka na jídlo. Poznáme potraviny i gramy, ty cokoli opravíš.",
      forgot: "Připomínka u snídaně, oběda a večeře — jen když to jídlo ještě není zapsané.",
      invisible: "Každé jídlo hned porovnáme s tvým cílem: {kcal}kcal.",
      no_idea: "Zeptej se chatu, co sníst dál. Odpoví podle toho, co ti ze dne zbývá.",
      stressful: "Nic k vážení ani psaní. Fotka, krátká poznámka a hotovo.",
      nobody: "Chat odpoví na jakoukoli otázku o jídle, kdykoli, podle tvého plánu.",
      creeping: "Zapisuj váhu a sleduj trend týden po týdnu vedle toho, co bylo na talíři.",
      not_enough: "Každé jídlo ukáže, co ti ze dne zbývá, takže vidíš, co ještě sníst.",
    },
  },
  example: { title: "Co dá jedna fotka", note: "Je to ukázka. Tvoje jídla porovnáváme s tvým plánem.", protein: "Bílkoviny", carbs: "Sacharidy", fat: "Tuky" },
};

const HI: ChatCopy = {
  idlePlaceholder:  "Calodex को मैसेज करें…",
  continueLabel: "जारी रखें",
  saveKept: "यह सेव नहीं हो सका। आपका जवाब अभी भी यहीं है। जारी रखें दबाने पर यह फिर से भेजा जाएगा।",
  underAgeCard:  {
    title: "{app_name} {age} साल और उससे ज़्यादा उम्र के लिए है",
    body: "यह ऐप जिस तरह कैलोरी लक्ष्य तय करता है, वह बढ़ते हुए शरीर के लिए नहीं बना है।",
  },
  underAge:  {
    ask: "माफ़ कीजिए — यहीं रुकना होगा। अगर टाइपिंग की गलती से ऐसा हुआ है, तो बस अपनी असली उम्र भेजें।",
    confirm: "यही मेरी असली उम्र है",
    placeholder: "आपकी उम्र",
    stopped: [
      "तो हम यहीं रुकते हैं। आपकी बताई हर बात डिलीट की जा रही है।",
      "{age} की उम्र में वापस आइए, मैं यहीं हूँ।",
    ],
    endedPlaceholder: "{app_name} {age} साल और उससे ज़्यादा उम्र के लिए है",
  },
  belowHealthy:  {
    title: "इसे लक्ष्य नहीं बनाया जा सकता",
    body: "आपकी लंबाई के हिसाब से सबसे कम स्वस्थ वज़न लगभग {kg} kg है। हम इससे कम लक्ष्य नहीं रखते। अगर किसी डॉक्टर के साथ कुछ और तय हुआ है, तो इस ऐप की जगह उनकी सलाह मानें।",
  },
  switched:  {
    lose: "बदल दिया — तो वज़न घटाना है। लक्ष्य कितना रखें, kg में? यहाँ तेज़ होना बेहतर नहीं — बस उसे बनाए रखना मुश्किल होता है।",
  },
  capNoteTail:  " यह लगभग {kg} kg प्रति हफ़्ता है।",
  goalEdit:  {
    cleared: "आपका लक्ष्य वज़न अब उस लक्ष्य से मेल नहीं खाता था, इसलिए उसे हटा दिया गया — नया सेट करें।",
    worthSetting: "नोट कर लिया। हालाँकि आपका लक्ष्य वज़न अब आपके लक्ष्य से मेल नहीं खाता — नया सेट करना अच्छा रहेगा।",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · हमारा न्यूनतम",
    now: "{weight} · अभी",
    nowLowest: "{weight} · अभी · हमारा न्यूनतम",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} प्रति हफ़्ता",
    rateSuffix: "प्रति हफ़्ता",
    result: "{month} के आसपास {target} · {kcal}kcal प्रति दिन",
    capMarker: "{rate} प्रति हफ़्ता पर सीमित",
    floorMarker: "{floor} से कभी कम नहीं · हर रफ़्तार यहीं आती है",
    echo: "{from} से {to} तक।",
  },
  units: { years: "साल", yearsCount: { one: "{n} साल", other: "{n} साल" } },
  baseline: {
    title: "आपका शुरुआती आधार",
    bmi: "BMI",
    what: "बॉडी मास इंडेक्स",
    bands: { under: "18.5 से कम", healthy: "18.5–24.9", over: "25–29.9", obese: "30 और उससे अधिक" },
  },
  prelim: {
    title: "आपकी योजना",
    burn: "आप खर्च करते हैं",
    gap: "{delta} आपकी रफ़्तार",
    eat: "आप खाते हैं",
    perDay: "kcal प्रति दिन",
    keepTitle: "आप लगभग {burn}kcal खर्च करते हैं",
  },
  ageWhy: "उम्र के साथ आपका मेटाबॉलिज़्म बदलता है, इसलिए हम इसे ध्यान में रखते हैं",
  echo: {
    rest: "आराम की स्थिति में: {rest}kcal प्रति दिन",
    days: "आपके दिन {burn}kcal खर्च करते हैं",
  },
  chart: {
    byEait: "{app_name} के साथ",
    weightTrend: "वज़न का रुझान",
    without: "बिना",
    now: "अभी",
    later: "बाद में",
    twoWays: "समय के साथ वज़न, दो तरह से: प्लान के साथ और बिना",
    estimatedProgress: "अनुमानित प्रगति",
    estimate: "अनुमान",
    target: "लक्ष्य {weight}",
        monthEstimate: "{month} · अनुमान",
    estimateAria: "अनुमानित वज़न: अभी {from}, {month} के आसपास {to}",
  },
  plan: {
    goalLose: "लक्ष्य: −{delta} · {month} तक",
    goalGain: "लक्ष्य: +{delta} · {month} तक",
    goalMaintain: "लक्ष्य: वज़न बनाए रखना",
    rest: "आराम की स्थिति में आपका शरीर खर्च करता है", activity: "आपकी गतिविधि के साथ, लगभग", pace: "आपकी रफ़्तार के हिसाब से समायोजन", floor: "न्यूनतम सीमा, जिसके नीचे हम नहीं जाते", protein: "प्रोटीन का लक्ष्य",
  },
  targetSuggestion:  {
    down: "मेरा सुझाव है {weight}, लगभग {pct}% कम, एक अच्छा पहला लक्ष्य",
    up: "मेरा सुझाव है {weight}, लगभग {pct}% ज़्यादा, एक अच्छा पहला लक्ष्य",
  },
  stepper:  { continue: "जारी रखें", less: "कम", more: "ज़्यादा" },
  offerHeadline:  "{month} तक {kg} kg तक पहुँचें",
  planGoal: { metric: "लक्ष्य: −{n} kg · {month} तक", imperial: "लक्ष्य: −{n} lb · {month} तक" },
  snap: {
    title: "फ़ोटो लें, बस हो गया",
    sub: "एक फ़ोटो, एक खाना",
    body: "कैमरा अपनी थाली की ओर करें। बाकी हम संभाल लेंगे।",
    bodyCounted: "न तराज़ू, न ग्राम टाइप करना। हाथ से गिनने से तेज़।",
    bullets: ["हर खाना एक फ़ोटो से गिना जाता है", "आपका प्लान, हमेशा अपडेट"],
    alt: "अनाज का एक बाउल",
  },
  madeForYou: {
    title: "पिछली बार क्या रुकावट बनी, और अब क्या अलग है",
    youSaid: "आपका जवाब",
    now: {
      too_long: "हर खाने की एक फ़ोटो। हम खाने और ग्राम बताते हैं, आप जो चाहें ठीक कर लें।",
      forgot: "नाश्ते, दोपहर और रात के खाने पर एक रिमाइंडर, सिर्फ़ तब जब वह खाना अभी दर्ज न हो।",
      invisible: "हर खाना दर्ज करते ही आपके {kcal}kcal से मिलाया जाता है।",
      no_idea: "चैट से पूछें कि आगे क्या खाएँ। वह आपके दिन के बचे हिस्से के हिसाब से जवाब देती है।",
      stressful: "न तौलना, न टाइप करना। एक फ़ोटो, एक छोटा-सा नोट, और काम हो गया।",
      nobody: "चैट खाने से जुड़े हर सवाल का जवाब देती है, कभी भी, आपके अपने प्लान के हिसाब से।",
      creeping: "अपना वज़न दर्ज करें और हफ़्ते-दर-हफ़्ते का रुझान देखें, जो खाया उसके साथ।",
      not_enough: "हर खाने पर दिखता है कि दिन का कितना बचा है, ताकि पता रहे कि अभी क्या खाना बाकी है।",
    },
  },
  example: { title: "एक फ़ोटो से आपको क्या मिलता है", note: "यह एक उदाहरण है। आपके खाने आपके प्लान से मिलाए जाते हैं।", protein: "प्रोटीन", carbs: "कार्ब्स", fat: "फ़ैट" },
};

const TH: ChatCopy = {
  idlePlaceholder:  "ส่งข้อความถึง Calodex…",
  continueLabel: "ต่อไป",
  saveKept: "บันทึกไม่สำเร็จ คำตอบของคุณยังอยู่ แตะ ต่อไป เพื่อส่งอีกครั้ง",
  underAgeCard:  {
    title: "{app_name} สำหรับผู้ที่อายุ {age} ปีขึ้นไป",
    body: "วิธีที่แอปนี้ตั้งเป้าแคลอรีไม่ได้ออกแบบมาสำหรับร่างกายที่ยังเติบโตอยู่",
  },
  underAge:  {
    ask: "ขอโทษนะ — เราต้องหยุดตรงนี้ ถ้าพิมพ์ผิด ก็ส่งอายุจริงมาได้เลย",
    confirm: "นี่คืออายุจริงของฉัน",
    placeholder: "อายุของคุณ",
    stopped: [
      "งั้นเราหยุดกันตรงนี้ เรากำลังลบทุกอย่างที่คุณบอกมา",
      "กลับมาตอนอายุ {age} นะ เรายังอยู่ตรงนี้",
    ],
    endedPlaceholder: "{app_name} สำหรับผู้ที่อายุ {age} ปีขึ้นไป",
  },
  belowHealthy:  {
    title: "เราตั้งค่านั้นเป็นเป้าไม่ได้",
    body: "น้ำหนักต่ำสุดที่ยังดีต่อสุขภาพสำหรับส่วนสูงของคุณคือประมาณ {kg} กก. เราจะไม่ตั้งเป้าหมายต่ำกว่านี้ ถ้าคุณกำลังดูแลกับแพทย์ในแนวทางอื่น ให้ทำตามแพทย์แทนแอปนี้",
  },
  switched:  {
    lose: "สลับแล้ว — ลดน้ำหนักนะ อยากไปถึงกี่ กก.? เร็วกว่าไม่ได้ดีกว่า — แค่รักษาไว้ยากกว่า",
  },
  capNoteTail:  " ประมาณ {kg} กก. ต่อสัปดาห์",
  goalEdit:  {
    cleared: "น้ำหนักเป้าหมายของคุณไม่เข้ากับเป้าหมายนั้นแล้ว เราจึงล้างออก — ตั้งใหม่ได้เลย",
    worthSetting: "บันทึกแล้ว แต่น้ำหนักเป้าหมายของคุณไม่เข้ากับเป้าหมายแล้ว — ควรตั้งใหม่",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · ต่ำสุดที่เราตั้งให้",
    now: "{weight} · ตอนนี้",
    nowLowest: "{weight} · ตอนนี้ · ต่ำสุดที่เราตั้งให้",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} ต่อสัปดาห์",
    rateSuffix: "ต่อสัปดาห์",
    result: "{target} ราว{month} · {kcal}kcal ต่อวัน",
    capMarker: "จำกัดที่ {rate} ต่อสัปดาห์",
    floorMarker: "ไม่ต่ำกว่า {floor} · ทุกความเร็วจบที่นี่",
    echo: "จาก {from} เป็น {to}",
  },
  units: { years: "ปี", yearsCount: { one: "{n} ปี", other: "{n} ปี" } },
  baseline: {
    title: "จุดเริ่มต้นของคุณ",
    bmi: "BMI",
    what: "ดัชนีมวลกาย",
    bands: { under: "ต่ำกว่า 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 ขึ้นไป" },
  },
  prelim: {
    title: "แผนของคุณ",
    burn: "คุณเผาผลาญ",
    gap: "{delta} ความเร็วของคุณ",
    eat: "คุณกิน",
    perDay: "kcal ต่อวัน",
    keepTitle: "คุณเผาผลาญประมาณ {burn}kcal",
  },
  ageWhy: "การเผาผลาญเปลี่ยนไปตามอายุ เราจึงนำมาคำนวณด้วย",
  echo: {
    rest: "ขณะพัก: {rest}kcal ต่อวัน",
    days: "วันของคุณเผาผลาญ {burn}kcal",
  },
  chart: {
    byEait: "ใช้ {app_name}",
    weightTrend: "แนวโน้มน้ำหนัก",
    without: "ไม่ใช้",
    now: "ตอนนี้",
    later: "ภายหลัง",
    twoWays: "น้ำหนักตามเวลา วาดสองแบบ: มีแผนและไม่มีแผน",
    estimatedProgress: "ความคืบหน้าโดยประมาณ",
    estimate: "ประมาณการ",
    target: "เป้า {weight}",
        monthEstimate: "{month} · ประมาณการ",
    estimateAria: "น้ำหนักโดยประมาณ: ตอนนี้ {from} ราว{month} {to}",
  },
  plan: {
    goalLose: "เป้าหมาย: ลด {delta} ภายใน{month}",
    goalGain: "เป้าหมาย: เพิ่ม {delta} ภายใน{month}",
    goalMaintain: "เป้าหมาย: รักษาน้ำหนัก",
    rest: "ร่างกายขณะพักเผาผลาญ", activity: "รวมกิจกรรมของคุณ ประมาณ", pace: "สำหรับความเร็วของคุณ เราปรับ", floor: "ขั้นต่ำที่เราจะไม่ต่ำกว่า", protein: "โปรตีนที่ควรได้",
  },
  targetSuggestion:  {
    down: "เราแนะนำ {weight} น้อยลงประมาณ {pct}% เป็นเป้าหมายแรกที่ดี",
    up: "เราแนะนำ {weight} มากขึ้นประมาณ {pct}% เป็นเป้าหมายแรกที่ดี",
  },
  stepper:  { continue: "ต่อไป", less: "น้อยลง", more: "มากขึ้น" },
  offerHeadline:  "ไปถึง {kg} กก. ภายใน{month}",
  planGoal: { metric: "เป้าหมาย: ลด {n} กก. ภายใน{month}", imperial: "เป้าหมาย: ลด {n} ปอนด์ ภายใน{month}" },
  snap: {
    title: "ถ่ายปุ๊บ เสร็จปั๊บ",
    sub: "รูปเดียว หนึ่งมื้อ",
    body: "หันกล้องไปที่จาน ที่เหลือเราจัดการเอง",
    bodyCounted: "ไม่ต้องชั่ง ไม่ต้องพิมพ์กรัม เร็วกว่านับเองด้วยมือ",
    bullets: ["ทุกมื้อคำนวณจากรูปเดียว", "แผนของคุณอัปเดตอยู่เสมอ"],
    alt: "ชามธัญพืช",
  },
  madeForYou: {
    title: "ครั้งก่อนอะไรทำให้คุณหยุด และครั้งนี้ต่างไปยังไง",
    youSaid: "คุณบอกว่า",
    now: {
      too_long: "มื้อละหนึ่งรูป เราบอกชื่ออาหารและกรัมให้ คุณแก้ได้ทุกอย่าง",
      forgot: "เตือนตอนมื้อเช้า กลางวัน และเย็น เฉพาะเมื่อมื้อนั้นยังไม่ได้บันทึก",
      invisible: "ทุกมื้อจะถูกเทียบกับ {kcal}kcal ของคุณทันทีที่บันทึก",
      no_idea: "ถามแชตได้เลยว่ามื้อต่อไปกินอะไรดี แชตจะตอบจากสิ่งที่เหลือในวันของคุณ",
      stressful: "ไม่ต้องชั่ง ไม่ต้องพิมพ์ แค่รูปเดียวกับโน้ตสั้นๆ ก็เสร็จ",
      nobody: "แชตตอบทุกคำถามเรื่องอาหารได้ทุกเวลา โดยอิงจากแผนของคุณเอง",
      creeping: "บันทึกน้ำหนักแล้วดูแนวโน้มรายสัปดาห์ เทียบกับสิ่งที่คุณกิน",
      not_enough: "ทุกมื้อแสดงว่าวันนี้เหลืออีกเท่าไร คุณจะเห็นว่ายังกินอะไรได้อีก",
    },
  },
  example: { title: "รูปเดียวบอกอะไรคุณได้บ้าง", note: "นี่คือตัวอย่าง มื้อของคุณจะถูกตรวจเทียบกับแผนของคุณ", protein: "โปรตีน", carbs: "คาร์บ", fat: "ไขมัน" },
};

const SV: ChatCopy = {
  idlePlaceholder:  "Skriv till Calodex…",
  continueLabel: "Fortsätt",
  saveKept: "Kunde inte spara det. Ditt svar finns kvar. Fortsätt skickar det igen.",
  underAgeCard:  {
    title: "{app_name} är för {age} år och uppåt",
    body: "Sättet appen sätter kalorimål på är inte gjort för en kropp som fortfarande växer.",
  },
  underAge:  {
    ask: "Förlåt — jag måste stanna här. Om det blev ett skrivfel, skicka bara din riktiga ålder.",
    confirm: "Det är min riktiga ålder",
    placeholder: "Din ålder",
    stopped: [
      "Då slutar vi här. Jag raderar allt du har berättat.",
      "Kom tillbaka när du är {age}, så finns jag här.",
    ],
    endedPlaceholder: "{app_name} är för {age} år och uppåt",
  },
  belowHealthy:  {
    title: "Det kan jag inte sätta som mål",
    body: "Den lägsta hälsosamma vikten för din längd är cirka {kg} kg. Vi sätter inget mål under den. Om du jobbar med en läkare mot något annat, följ läkarens råd hellre än den här appen.",
  },
  switched:  {
    lose: "Bytt — då går vi ner. Var vill du landa, i kg? Snabbare är inte bättre här — bara svårare att hålla.",
  },
  capNoteTail:  " Det är cirka {kg} kg i veckan.",
  goalEdit:  {
    cleared: "Din målvikt passade inte längre med det målet, så den är borttagen — sätt en ny.",
    worthSetting: "Noterat. Din målvikt passar dock inte längre med ditt mål — sätt gärna en ny.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · lägsta vi sätter",
    now: "{weight} · nu",
    nowLowest: "{weight} · nu · lägsta vi sätter",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} i veckan",
    rateSuffix: "i veckan",
    result: "{target} runt {month} · {kcal}kcal per dag",
    capMarker: "begränsat till {rate} i veckan",
    floorMarker: "aldrig under {floor} · varje tempo landar här",
    echo: "Från {from} till {to}.",
  },
  units: { years: "år", yearsCount: { one: "{n} år", other: "{n} år" } },
  baseline: {
    title: "Din utgångspunkt",
    bmi: "BMI",
    what: "Kroppsmasseindex",
    bands: { under: "under 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 och högre" },
  },
  prelim: {
    title: "Din plan",
    burn: "Du förbränner",
    gap: "{delta} ditt tempo",
    eat: "Du äter",
    perDay: "kcal per dag",
    keepTitle: "Du förbränner cirka {burn}kcal",
  },
  ageWhy: "Ämnesomsättningen förändras med åldern, så vi räknar med det",
  echo: {
    rest: "I vila: {rest}kcal per dag",
    days: "Dina dagar förbränner {burn}kcal",
  },
  chart: {
    byEait: "med {app_name}",
    weightTrend: "Viktkurva",
    without: "Utan",
    now: "Nu",
    later: "Senare",
    twoWays: "Vikt över tid, ritad på två sätt: med plan och utan",
    estimatedProgress: "Uppskattade framsteg",
    estimate: "Uppskattning",
    target: "Mål {weight}",
        monthEstimate: "{month} · uppskattning",
    estimateAria: "Uppskattad vikt: {from} nu, {to} runt {month}",
  },
  plan: {
    goalLose: "Mål: −{delta} till {month}",
    goalGain: "Mål: +{delta} till {month}",
    goalMaintain: "Mål: hålla min vikt",
    rest: "Din kropp förbränner i vila", activity: "Med din aktivitet, cirka", pace: "För ditt tempo justerar vi", floor: "Gränsen vi aldrig går under", protein: "Protein att sikta på",
  },
  targetSuggestion:  {
    down: "Jag föreslår {weight}, cirka {pct} % ner, ett bra första mål",
    up: "Jag föreslår {weight}, cirka {pct} % upp, ett bra första mål",
  },
  stepper:  { continue: "Fortsätt", less: "Mindre", more: "Mer" },
  offerHeadline:  "Nå {kg} kg till {month}",
  planGoal: { metric: "Mål: −{n} kg till {month}", imperial: "Mål: −{n} lb till {month}" },
  snap: {
    title: "Knäpp, klart",
    sub: "Ett foto, en måltid",
    body: "Rikta kameran mot tallriken. Resten fixar vi.",
    bodyCounted: "Ingen våg, inga gram att knappa in. Snabbare än att räkna för hand.",
    bullets: ["Varje måltid räknad från ett foto", "Din plan, alltid uppdaterad"],
    alt: "En bowl med fullkorn",
  },
  madeForYou: {
    title: "Vad som stoppade dig förra gången, och vad som är annorlunda nu",
    youSaid: "Du sa",
    now: {
      too_long: "Ett foto per måltid. Vi anger livsmedlen och gram, du rättar det som behövs.",
      forgot: "En påminnelse till frukost, lunch och middag, bara om den måltiden inte är loggad än.",
      invisible: "Varje måltid jämförs med dina {kcal}kcal så fort du loggar den.",
      no_idea: "Fråga chatten vad du ska äta härnäst. Den svarar utifrån vad som är kvar av din dag.",
      stressful: "Inget att väga eller skriva. Ett foto, en kort anteckning, klart.",
      nobody: "Chatten svarar på alla frågor om mat, när som helst, utifrån din egen plan.",
      creeping: "Logga din vikt och se trenden vecka för vecka, bredvid det du har ätit.",
      not_enough: "Varje måltid visar vad som är kvar av din dag, så du ser vad du har kvar att äta.",
    },
  },
  example: { title: "Vad ett foto ger dig", note: "Ett exempel. Dina jämförs med din plan.", protein: "Protein", carbs: "Kolhydrater", fat: "Fett" },
};

const UK: ChatCopy = {
  idlePlaceholder:  "Написати Calodex…",
  continueLabel: "Продовжити",
  saveKept: "Не вдалося зберегти. Твоя відповідь усе ще тут. «Продовжити» надішле її знову.",
  underAgeCard:  {
    title: "{app_name} — від {age} років",
    body: "Те, як ця програма ставить цілі за калоріями, не розраховане на тіло, яке ще росте.",
  },
  underAge:  {
    ask: "Вибач — тут мені доведеться зупинитися. Якщо це одрук, просто надішли свій справжній вік.",
    confirm: "Це мій справжній вік",
    placeholder: "Твій вік",
    stopped: [
      "Тоді на цьому зупинимося. Я видаляю всі твої відповіді.",
      "Повертайся, коли тобі буде {age}, — я буду тут.",
    ],
    endedPlaceholder: "{app_name} — від {age} років",
  },
  belowHealthy:  {
    title: "Не можу поставити це як мету",
    body: "Найнижча здорова вага для твого зросту — близько {kg} кг. Нижче ми мету не ставимо. Якщо ти працюєш над чимось іншим із лікарем, дослухайся до лікаря, а не до цієї програми.",
  },
  switched:  {
    lose: "Перемкнуто — отже, худнемо. До якої ваги хочеш прийти, у кг? Швидше тут не означає краще — просто важче втримати.",
  },
  capNoteTail:  " Це приблизно {kg} кг на тиждень.",
  goalEdit:  {
    cleared: "Твоя цільова вага більше не відповідала цій меті, тож її скинуто — постав нову.",
    worthSetting: "Записано. Щоправда, цільова вага більше не відповідає твоїй меті — варто поставити нову.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · мінімум, який ми ставимо",
    now: "{weight} · зараз",
    nowLowest: "{weight} · зараз · мінімум, який ми ставимо",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} на тиждень",
    rateSuffix: "на тиждень",
    result: "{target} · орієнтир — {month} · {kcal}ккал на день",
    capMarker: "обмежено до {rate} на тиждень",
    floorMarker: "ніколи не нижче {floor} · за будь-якого темпу",
    echo: "З {from} до {to}.",
  },
  units: { years: "років", yearsCount: { one: "{n} рік", other: "{n} р." } },
  baseline: {
    title: "Твоя точка відліку",
    bmi: "ІМТ",
    what: "Індекс маси тіла",
    bands: { under: "нижче 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 і вище" },
  },
  prelim: {
    title: "Твій план",
    burn: "Ти спалюєш",
    gap: "{delta} твій темп",
    eat: "Ти їси",
    perDay: "ккал на день",
    keepTitle: "Ти спалюєш близько {burn}ккал",
  },
  ageWhy: "З віком обмін речовин змінюється, тож ми це враховуємо",
  echo: {
    rest: "У спокої: {rest}ккал на день",
    days: "Твої дні спалюють {burn}ккал",
  },
  chart: {
    byEait: "з {app_name}",
    weightTrend: "Динаміка ваги",
    without: "Без",
    now: "Зараз",
    later: "Пізніше",
    twoWays: "Вага з часом — з планом і без нього",
    estimatedProgress: "Оцінка прогресу",
    estimate: "Оцінка",
    target: "Ціль {weight}",
        monthEstimate: "{month} · оцінка",
    estimateAria: "Оцінка ваги: {from} зараз, {to} — орієнтовно {month}",
  },
  plan: {
    goalLose: "Мета: −{delta} · орієнтир — {month}",
    goalGain: "Мета: +{delta} · орієнтир — {month}",
    goalMaintain: "Мета: зберегти вагу",
    rest: "У спокої твоє тіло спалює", activity: "З твоєю активністю — близько", pace: "Під твій темп коригуємо", floor: "Межа, нижче якої не йдемо", protein: "Білок — орієнтир",
  },
  targetSuggestion:  {
    down: "Пропоную {weight} — приблизно на {pct}% менше, гарна перша мета",
    up: "Пропоную {weight} — приблизно на {pct}% більше, гарна перша мета",
  },
  stepper:  { continue: "Продовжити", less: "Менше", more: "Більше" },
  offerHeadline:  "Мета: {kg} кг · орієнтир — {month}",
  planGoal: { metric: "Мета: −{n} кг · орієнтир — {month}", imperial: "Мета: −{n} lb · орієнтир — {month}" },
  snap: {
    title: "Фото — і готово",
    sub: "Одне фото — один прийом їжі",
    body: "Наведи камеру на тарілку. Решту зробимо ми.",
    bodyCounted: "Без ваг і введення грамів. Швидше, ніж рахувати вручну.",
    bullets: ["Кожен прийом їжі пораховано з одного фото", "Твій план завжди актуальний"],
    alt: "Боул із крупою",
  },
  madeForYou: {
    title: "Що заважало минулого разу і що інакше тепер",
    youSaid: "Твоя відповідь",
    now: {
      too_long: "Одне фото на прийом їжі. Ми називаємо продукти й грами, а ти виправляєш що завгодно.",
      forgot: "Нагадування на сніданок, обід і вечерю — лише якщо цей прийом їжі ще не записано.",
      invisible: "Кожен прийом їжі одразу звіряється з твоєю нормою: {kcal}ккал.",
      no_idea: "Спитай у чаті, що з'їсти далі. Відповідь враховує, скільки лишилося на сьогодні.",
      stressful: "Нічого не треба зважувати чи вводити. Фото, коротка нотатка — і все.",
      nobody: "Чат відповість на будь-яке питання про їжу будь-коли, спираючись на твій план.",
      creeping: "Записуй вагу й дивись тренд тиждень за тижнем поруч із тим, що було в тарілці.",
      not_enough: "Кожен прийом їжі показує, скільки лишилося на день, — видно, що ще варто з'їсти.",
    },
  },
  example: { title: "Що дає одне фото", note: "Це приклад. Твої звіряються з твоїм планом.", protein: "Білки", carbs: "Вуглеводи", fat: "Жири" },
};

const NL: ChatCopy = {
  idlePlaceholder:  "Bericht aan Calodex…",
  continueLabel: "Verder",
  saveKept: "Dat kon niet worden opgeslagen. Je antwoord staat er nog. Met Verder stuur je het opnieuw.",
  underAgeCard:  {
    title: "{app_name} is voor {age} jaar en ouder",
    body: "De manier waarop deze app caloriedoelen stelt, is niet bedoeld voor een lichaam dat nog groeit.",
  },
  underAge:  {
    ask: "Sorry — hier moet ik stoppen. Was het een typfout, stuur dan gewoon je echte leeftijd.",
    confirm: "Dat is mijn echte leeftijd",
    placeholder: "Je leeftijd",
    stopped: [
      "Dan stoppen we hier. Ik verwijder alles wat je me hebt verteld.",
      "Kom terug als je {age} bent, dan ben ik er.",
    ],
    endedPlaceholder: "{app_name} is voor {age} jaar en ouder",
  },
  belowHealthy:  {
    title: "Dat kan ik niet als doel instellen",
    body: "Het laagste gezonde gewicht voor je lengte is ongeveer {kg} kg. Lager zetten we geen doel. Werk je met een arts aan iets anders, volg dan je arts en niet deze app.",
  },
  switched:  {
    lose: "Omgezet — afvallen dus. Waar wil je uitkomen, in kg? Sneller is hier niet beter — alleen lastiger vol te houden.",
  },
  capNoteTail:  " Dat is ongeveer {kg} kg per week.",
  goalEdit:  {
    cleared: "Je streefgewicht paste niet meer bij dat doel, dus het is gewist — stel een nieuw in.",
    worthSetting: "Genoteerd. Je streefgewicht past alleen niet meer bij je doel — het loont om een nieuw in te stellen.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · ons minimum",
    now: "{weight} · nu",
    nowLowest: "{weight} · nu · ons minimum",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} per week",
    rateSuffix: "per week",
    result: "{target} rond {month} · {kcal}kcal per dag",
    capMarker: "begrensd tot {rate} per week",
    floorMarker: "nooit onder {floor} · elk tempo komt hier uit",
    echo: "Van {from} naar {to}.",
  },
  units: { years: "jaar", yearsCount: { one: "{n} jaar", other: "{n} jaar" } },
  baseline: {
    title: "Je uitgangspunt",
    bmi: "BMI",
    what: "Body mass index",
    bands: { under: "onder 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 en hoger" },
  },
  prelim: {
    title: "Je plan",
    burn: "Je verbrandt",
    gap: "{delta} je tempo",
    eat: "Je eet",
    perDay: "kcal per dag",
    keepTitle: "Je verbrandt ongeveer {burn}kcal",
  },
  ageWhy: "Je stofwisseling verandert met de leeftijd, dus daar rekenen we mee",
  echo: {
    rest: "In rust: {rest}kcal per dag",
    days: "Je dagen verbranden {burn}kcal",
  },
  chart: {
    byEait: "met {app_name}",
    weightTrend: "Gewichtstrend",
    without: "Zonder",
    now: "Nu",
    later: "Later",
    twoWays: "Gewicht in de tijd, op twee manieren getekend: met een plan en zonder",
    estimatedProgress: "Geschatte voortgang",
    estimate: "Schatting",
    target: "Doel {weight}",
        monthEstimate: "{month} · schatting",
    estimateAria: "Geschat gewicht: nu {from}, rond {month} {to}",
  },
  plan: {
    goalLose: "Doel: {delta} afvallen vóór {month}",
    goalGain: "Doel: {delta} aankomen vóór {month}",
    goalMaintain: "Doel: mijn gewicht houden",
    rest: "In rust verbrandt je lichaam", activity: "Met je activiteit ongeveer", pace: "Voor je tempo passen we aan", floor: "De grens waar we niet onder gaan", protein: "Eiwit om naar te streven",
  },
  targetSuggestion:  {
    down: "Ik stel {weight} voor, zo'n {pct}% eraf, een goed eerste doel",
    up: "Ik stel {weight} voor, zo'n {pct}% erbij, een goed eerste doel",
  },
  stepper:  { continue: "Verder", less: "Minder", more: "Meer" },
  offerHeadline:  "Naar {kg} kg vóór {month}",
  planGoal: { metric: "Doel: {n} kg afvallen vóór {month}", imperial: "Doel: {n} lbs afvallen vóór {month}" },
  snap: {
    title: "Foto maken, klaar",
    sub: "Eén foto, één maaltijd",
    body: "Richt de camera op je bord. De rest doen wij.",
    bodyCounted: "Geen weegschaal, geen grammen intikken. Sneller dan met de hand tellen.",
    bullets: ["Elke maaltijd geteld vanaf één foto", "Je plan, altijd bijgewerkt"],
    alt: "Een graanbowl",
  },
  madeForYou: {
    title: "Wat je de vorige keer tegenhield, en wat er nu anders is",
    youSaid: "Jij zei",
    now: {
      too_long: "Eén foto per maaltijd. Wij noemen de producten en de grammen, jij past aan wat niet klopt.",
      forgot: "Een herinnering bij ontbijt, lunch en avondeten, alleen als die maaltijd nog niet is ingevoerd.",
      invisible: "Elke maaltijd wordt vergeleken met je {kcal}kcal zodra je hem invoert.",
      no_idea: "Vraag de chat wat je nu kunt eten. Hij antwoordt op basis van wat er over is van je dag.",
      stressful: "Niets wegen of typen. Een foto, een korte notitie, en klaar.",
      nobody: "De chat beantwoordt elke vraag over eten, op elk moment, vanuit je eigen plan.",
      creeping: "Voer je gewicht in en zie de trend week na week, naast wat je hebt gegeten.",
      not_enough: "Elke maaltijd laat zien wat er over is van je dag, zodat je ziet wat je nog kunt eten.",
    },
  },
  example: { title: "Wat één foto je geeft", note: "Een voorbeeld. Die van jou worden vergeleken met je plan.", protein: "Eiwit", carbs: "Koolhydraten", fat: "Vet" },
};

const PL: ChatCopy = {
  idlePlaceholder:  "Wiadomość do Calodexa…",
  continueLabel: "Dalej",
  saveKept: "Nie udało się tego zapisać. Twoja odpowiedź wciąż tu jest. „Dalej” wyśle ją ponownie.",
  underAgeCard:  {
    title: "{app_name} jest dla osób od {age} lat",
    body: "Sposób, w jaki ta aplikacja ustala cele kaloryczne, nie jest przeznaczony dla ciała, które wciąż rośnie.",
  },
  underAge:  {
    ask: "Przepraszam — muszę się tu zatrzymać. Jeśli to przez literówkę, po prostu wyślij swój prawdziwy wiek.",
    confirm: "To mój prawdziwy wiek",
    placeholder: "Twój wiek",
    stopped: [
      "W takim razie tu kończymy. Usuwam wszystkie twoje odpowiedzi.",
      "Wróć, gdy skończysz {age} lat — będę tu.",
    ],
    endedPlaceholder: "{app_name} jest dla osób od {age} lat",
  },
  belowHealthy:  {
    title: "Nie mogę ustawić tego jako celu",
    body: "Najniższa zdrowa waga dla twojego wzrostu to około {kg} kg. Nie ustawimy celu poniżej niej. Jeśli pracujesz z lekarzem nad czymś innym, kieruj się jego zaleceniami, a nie tą aplikacją.",
  },
  switched:  {
    lose: "Przestawione — czyli chudnięcie. Ile chcesz ważyć, w kg? Szybciej nie znaczy tu lepiej — po prostu trudniej to utrzymać.",
  },
  capNoteTail:  " To około {kg} kg tygodniowo.",
  goalEdit:  {
    cleared: "Twoja waga docelowa nie pasowała już do tego celu, więc ją wyczyszczono — ustaw nową.",
    worthSetting: "Zapisano. Twoja waga docelowa nie pasuje jednak już do celu — warto ustawić nową.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · nasze minimum",
    now: "{weight} · teraz",
    nowLowest: "{weight} · teraz · nasze minimum",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} tygodniowo",
    rateSuffix: "tygodniowo",
    result: "{target} — szacunkowo {month} · {kcal}kcal dziennie",
    capMarker: "ograniczone do {rate} tygodniowo",
    floorMarker: "nigdy poniżej {floor} · tu kończy każde tempo",
    echo: "Od {from} do {to}.",
  },
  units: { years: "lat", yearsCount: { one: "{n} rok", other: "{n} l." } },
  baseline: {
    title: "Twój punkt wyjścia",
    bmi: "BMI",
    what: "Wskaźnik masy ciała",
    bands: { under: "poniżej 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 i więcej" },
  },
  prelim: {
    title: "Twój plan",
    burn: "Spalasz",
    gap: "{delta} twoje tempo",
    eat: "Jesz",
    perDay: "kcal dziennie",
    keepTitle: "Spalasz około {burn}kcal",
  },
  ageWhy: "Metabolizm zmienia się z wiekiem, więc to uwzględniamy",
  echo: {
    rest: "W spoczynku: {rest}kcal dziennie",
    days: "Twoje dni spalają {burn}kcal",
  },
  chart: {
    byEait: "z {app_name}",
    weightTrend: "Trend wagi",
    without: "Bez",
    now: "Teraz",
    later: "Później",
    twoWays: "Waga w czasie, na dwa sposoby: z planem i bez",
    estimatedProgress: "Szacowane postępy",
    estimate: "Szacunek",
    target: "Cel {weight}",
        monthEstimate: "{month} · szacunkowo",
    estimateAria: "Szacowana waga: teraz {from}, {to} — szacunkowo {month}",
  },
  plan: {
    goalLose: "Cel: schudnąć {delta} · orientacyjnie {month}",
    goalGain: "Cel: przytyć {delta} · orientacyjnie {month}",
    goalMaintain: "Cel: utrzymać wagę",
    rest: "Twoje ciało w spoczynku spala", activity: "Z twoją aktywnością około", pace: "Pod twoje tempo dostosowujemy", floor: "Próg, poniżej którego nie schodzimy", protein: "Cel białka",
  },
  targetSuggestion:  {
    down: "Proponuję {weight}, około {pct}% mniej — dobry pierwszy cel",
    up: "Proponuję {weight}, około {pct}% więcej — dobry pierwszy cel",
  },
  stepper:  { continue: "Dalej", less: "Mniej", more: "Więcej" },
  offerHeadline:  "Cel: {kg} kg · orientacyjnie {month}",
  planGoal: { metric: "Cel: schudnąć {n} kg · orientacyjnie {month}", imperial: "Cel: schudnąć {n} lb · orientacyjnie {month}" },
  snap: {
    title: "Zdjęcie i gotowe",
    sub: "Jedno zdjęcie, jeden posiłek",
    body: "Skieruj aparat na talerz. Resztą zajmiemy się my.",
    bodyCounted: "Bez wagi i wpisywania gramów. Szybciej niż liczenie ręcznie.",
    bullets: ["Każdy posiłek policzony z jednego zdjęcia", "Twój plan zawsze aktualny"],
    alt: "Miska z kaszą i warzywami",
  },
  madeForYou: {
    title: "Co przeszkadzało ostatnio i co jest teraz inaczej",
    youSaid: "Twoja odpowiedź",
    now: {
      too_long: "Jedno zdjęcie na posiłek. My rozpoznajemy produkty i gramy, ty poprawiasz, co trzeba.",
      forgot: "Przypomnienie przy śniadaniu, obiedzie i kolacji — tylko jeśli ten posiłek nie jest jeszcze zapisany.",
      invisible: "Każdy posiłek od razu porównujemy z twoim celem: {kcal}kcal.",
      no_idea: "Zapytaj czat, co zjeść dalej. Odpowie na podstawie tego, co zostało z dnia.",
      stressful: "Nic do ważenia ani wpisywania. Zdjęcie, krótka notatka i gotowe.",
      nobody: "Czat odpowie na każde pytanie o jedzenie, o każdej porze, na podstawie twojego planu.",
      creeping: "Zapisuj wagę i patrz na trend tydzień po tygodniu obok tego, co było na talerzu.",
      not_enough: "Każdy posiłek pokazuje, ile zostało z dnia, więc widzisz, co jeszcze zjeść.",
    },
  },
  example: { title: "Co daje jedno zdjęcie", note: "To przykład. Twoje posiłki porównujemy z twoim planem.", protein: "Białko", carbs: "Węglowodany", fat: "Tłuszcz" },
};

const TR: ChatCopy = {
  idlePlaceholder:  "Calodex'e yaz…",
  continueLabel: "Devam",
  saveKept: "Kaydedilemedi. Yanıtın hâlâ burada. Devam onu tekrar gönderir.",
  underAgeCard:  {
    title: "{app_name} {age} yaş ve üzeri içindir",
    body: "Bu uygulamanın kalori hedeflerini belirleme şekli, hâlâ büyüyen bir vücut için tasarlanmadı.",
  },
  underAge:  {
    ask: "Üzgünüm — burada durmam gerekiyor. Bir yazım hatası yüzündense, gerçek yaşını gönder yeter.",
    confirm: "Bu benim gerçek yaşım",
    placeholder: "Yaşın",
    stopped: [
      "O zaman burada duruyoruz. Bana anlattığın her şeyi siliyorum.",
      "{age} yaşında geri gel, ben buralarda olurum.",
    ],
    endedPlaceholder: "{app_name} {age} yaş ve üzeri içindir",
  },
  belowHealthy:  {
    title: "Bunu hedef olarak koyamam",
    body: "Boyun için en düşük sağlıklı kilo yaklaşık {kg} kg. Bunun altında bir hedef koymayız. Bir doktorla farklı bir şey üzerinde çalışıyorsan, bu uygulamayı değil onu dinle.",
  },
  switched:  {
    lose: "Değiştirildi — kilo veriyoruz. kg olarak nereye varmak istersin? Burada daha hızlı daha iyi değil — sadece korunması daha zor.",
  },
  capNoteTail:  " Bu, haftada yaklaşık {kg} kg.",
  goalEdit:  {
    cleared: "Hedef kilon artık bu amaca uymuyordu, bu yüzden silindi — yenisini belirle.",
    worthSetting: "Kaydedildi. Ama hedef kilon artık amacına uymuyor — yenisini belirlemeye değer.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · koyduğumuz en düşük",
    now: "{weight} · şu an",
    nowLowest: "{weight} · şu an · koyduğumuz en düşük",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "haftada {rate}",
    rateSuffix: "haftada",
    result: "{month} civarında {target} · günde {kcal}kcal",
    capMarker: "haftada {rate} olarak sınırlandı",
    floorMarker: "asla {floor} altında değil · her tempo burada kalır",
    echo: "{from} → {to}.",
  },
  units: { years: "yaş", yearsCount: { one: "{n} yaş", other: "{n} yaş" } },
  baseline: {
    title: "Başlangıç noktan",
    bmi: "VKİ",
    what: "Vücut kitle indeksi",
    bands: { under: "18.5 altı", healthy: "18.5–24.9", over: "25–29.9", obese: "30 ve üzeri" },
  },
  prelim: {
    title: "Planın",
    burn: "Yakarsın",
    gap: "{delta} tempon",
    eat: "Yersin",
    perDay: "kcal/gün",
    keepTitle: "Yaklaşık {burn}kcal yakarsın",
  },
  ageWhy: "Metabolizman yaşla değişir, biz de bunu hesaba katarız",
  echo: {
    rest: "Dinlenirken: günde {rest}kcal",
    days: "Günlerin {burn}kcal yakar",
  },
  chart: {
    byEait: "{app_name} ile",
    weightTrend: "Kilo eğilimi",
    without: "Olmadan",
    now: "Şimdi",
    later: "Sonra",
    twoWays: "Zaman içinde kilo, iki şekilde çizildi: planla ve plansız",
    estimatedProgress: "Tahmini ilerleme",
    estimate: "Tahmin",
    target: "Hedef {weight}",
        monthEstimate: "{month} · tahmini",
    estimateAria: "Tahmini kilo: şu an {from}, {month} civarında {to}",
  },
  plan: {
    goalLose: "Hedef: {month} tarihine kadar {delta} vermek",
    goalGain: "Hedef: {month} tarihine kadar {delta} almak",
    goalMaintain: "Hedef: kilomu korumak",
    rest: "Vücudun dinlenirken yakar", activity: "Aktivitenle birlikte yaklaşık", pace: "Tempona göre ayarlıyoruz", floor: "Geçmediğimiz alt sınır", protein: "Hedeflenecek protein",
  },
  targetSuggestion:  {
    down: "{weight} öneriyorum, yaklaşık %{pct} aşağı, iyi bir ilk hedef",
    up: "{weight} öneriyorum, yaklaşık %{pct} yukarı, iyi bir ilk hedef",
  },
  stepper:  { continue: "Devam", less: "Daha az", more: "Daha fazla" },
  offerHeadline:  "{month} tarihine kadar {kg} kg'a ulaş",
  planGoal: { metric: "Hedef: {month} tarihine kadar {n} kg vermek", imperial: "Hedef: {month} tarihine kadar {n} lb vermek" },
  snap: {
    title: "Çek, bitti",
    sub: "Bir fotoğraf, bir öğün",
    body: "Kamerayı tabağına doğrult. Gerisi bizde.",
    bodyCounted: "Tartı yok, gram yazmak yok. Elle saymaktan daha hızlı.",
    bullets: ["Her öğün tek fotoğrafla hesaplanır", "Planın hep güncel"],
    alt: "Bir tahıl kâsesi",
  },
  madeForYou: {
    title: "Geçen sefer seni ne durdurdu, şimdi ne farklı",
    youSaid: "Dedin ki",
    now: {
      too_long: "Her öğün için bir fotoğraf. Yiyecekleri ve gramları biz söyleriz, istediğini sen düzeltirsin.",
      forgot: "Kahvaltı, öğle ve akşam yemeğinde bir hatırlatma; yalnızca o öğün henüz kaydedilmediyse.",
      invisible: "Her öğün, kaydettiğin anda {kcal}kcal hedefinle karşılaştırılır.",
      no_idea: "Sırada ne yiyeceğini sohbete sor. Gününden kalana göre yanıt verir.",
      stressful: "Tartacak ya da yazacak bir şey yok. Bir fotoğraf, kısa bir not, o kadar.",
      nobody: "Sohbet, her yemek sorusunu istediğin an kendi planına göre yanıtlar.",
      creeping: "Kilonu kaydet, haftadan haftaya gidişatı yediklerinin yanında gör.",
      not_enough: "Her öğün gününden kalanı gösterir; böylece daha ne yiyebileceğini görürsün.",
    },
  },
  example: { title: "Tek fotoğraf sana ne verir", note: "Bir örnek. Seninkiler planına göre kontrol edilir.", protein: "Protein", carbs: "Karbonhidrat", fat: "Yağ" },
};

const ZH_HANT: ChatCopy = {
  idlePlaceholder:  "傳訊息給 Calodex…",
  continueLabel: "繼續",
  saveKept: "無法儲存。你的答案還在，按「繼續」會再傳送一次。",
  underAgeCard:  {
    title: "{app_name} 適用於 {age} 歲以上",
    body: "這個 App 設定熱量目標的方式，並不是為仍在發育的身體設計的。",
  },
  underAge:  {
    ask: "抱歉，我只能到此為止。如果是打錯字，直接傳你的真實年齡給我就好。",
    confirm: "這是我的真實年齡",
    placeholder: "你的年齡",
    stopped: [
      "那我們就到這裡。我會刪除你告訴我的所有資料。",
      "等你 {age} 歲再回來，我會在這裡。",
    ],
    endedPlaceholder: "{app_name} 適用於 {age} 歲以上",
  },
  belowHealthy:  {
    title: "我無法把它設為目標",
    body: "以你的身高來說，最低的健康體重約為 {kg} 公斤。我們不會設定低於此的目標。如果你正和醫師進行其他計畫，請遵從醫師，而不是這個 App。",
  },
  switched:  {
    lose: "已切換，那就減重。你想達到幾公斤？這裡不是越快越好，越快只會越難維持。",
  },
  capNoteTail:  "大約每週 {kg} 公斤。",
  goalEdit:  {
    cleared: "你的目標體重已經不符合這個目標，所以已清除，請設定新的目標體重。",
    worthSetting: "已記錄。不過你的目標體重已經不符合你的目標，建議設定新的目標體重。",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · 我們設定的最低值",
    now: "{weight} · 目前",
    nowLowest: "{weight} · 目前 · 我們設定的最低值",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "每週 {rate}",
    rateSuffix: "每週",
    result: "約 {month} 達到 {target} · 每天 {kcal}大卡",
    capMarker: "限制為每週 {rate}",
    floorMarker: "絕不低於 {floor} · 任何步調都在此打住",
    echo: "從 {from} 到 {to}。",
  },
  units: { years: "歲", yearsCount: { one: "{n} 歲", other: "{n} 歲" } },
  baseline: {
    title: "你的起點",
    bmi: "身體質量指數（BMI）",
    what: "身體質量指數",
    bands: { under: "低於 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 及以上" },
  },
  prelim: {
    title: "你的計畫",
    burn: "你消耗",
    gap: "{delta} 你的步調",
    eat: "你攝取",
    perDay: "大卡/天",
    keepTitle: "你消耗約 {burn}大卡",
  },
  ageWhy: "你的代謝會隨年齡改變，所以我們把它納入計算",
  echo: {
    rest: "靜止時：每天 {rest}大卡",
    days: "你的日子消耗 {burn}大卡",
  },
  chart: {
    byEait: "使用 {app_name}",
    weightTrend: "體重趨勢",
    without: "不使用",
    now: "現在",
    later: "之後",
    twoWays: "體重隨時間的變化，兩種畫法：有計畫和沒有計畫",
    estimatedProgress: "預估進度",
    estimate: "估計",
    target: "目標 {weight}",
        monthEstimate: "{month} · 估計",
    estimateAria: "預估體重：現在 {from}，約 {month} 達到 {to}",
  },
  plan: {
    goalLose: "目標：在 {month} 前減掉 {delta}",
    goalGain: "目標：在 {month} 前增加 {delta}",
    goalMaintain: "目標：維持我的體重",
    rest: "你的身體在靜止時消耗", activity: "加上你的活動量，大約", pace: "依你的步調，我們調整", floor: "我們不會低於的下限", protein: "蛋白質目標",
  },
  targetSuggestion:  {
    down: "我建議 {weight}，約減少 {pct}%，是不錯的第一個目標",
    up: "我建議 {weight}，約增加 {pct}%，是不錯的第一個目標",
  },
  stepper:  { continue: "繼續", less: "減少", more: "增加" },
  offerHeadline:  "在 {month} 前達到 {kg} 公斤",
  planGoal: { metric: "目標：在 {month} 前減掉 {n} 公斤", imperial: "目標：在 {month} 前減掉 {n} 磅" },
  snap: {
    title: "拍一張，就搞定",
    sub: "一張照片，一餐",
    body: "把鏡頭對準你的餐盤，剩下的交給我們。",
    bodyCounted: "不用秤，不用輸入克數。比手動計算更快。",
    bullets: ["每一餐都從一張照片算出", "你的計畫隨時更新"],
    alt: "穀物碗",
  },
  madeForYou: {
    title: "上次是什麼讓你停下來，這次有什麼不同",
    youSaid: "你說過",
    now: {
      too_long: "每餐一張照片。我們辨識食物和克數，有不對的你再改。",
      forgot: "早餐、午餐、晚餐時提醒你，只在那一餐還沒記錄時。",
      invisible: "每一餐在你記錄的當下，就會和你的 {kcal}大卡目標比對。",
      no_idea: "問問聊天下一餐吃什麼，它會根據你今天還剩下的額度回答。",
      stressful: "不用秤重，也不用打字。一張照片、一句簡短備註，就完成了。",
      nobody: "任何飲食問題，隨時都能問聊天，它會依照你自己的計畫回答。",
      creeping: "記錄體重，逐週看趨勢，並和你吃的東西放在一起看。",
      not_enough: "每一餐都會顯示今天還剩多少，讓你知道還能再吃些什麼。",
    },
  },
  example: { title: "一張照片能告訴你什麼", note: "這是範例。你的餐點會依照你的計畫比對。", protein: "蛋白質", carbs: "碳水化合物", fat: "脂肪" },
};

const ZH_HANS: ChatCopy = {
  idlePlaceholder:  "给 Calodex 发消息…",
  continueLabel: "继续",
  saveKept: "无法保存。你的回答还在，点击“继续”会再次发送。",
  underAgeCard:  {
    title: "{app_name} 仅供{age}岁及以上人士使用",
    body: "本 App 设定热量目标的方式，并不适用于仍在生长发育的身体。",
  },
  underAge:  {
    ask: "抱歉——我只能到此为止。如果是输错了，直接发送你的真实年龄就好。",
    confirm: "这就是我的真实年龄",
    placeholder: "你的年龄",
    stopped: [
      "那我们就到此为止。我会删除你告诉我的所有内容。",
      "等你{age}岁时再回来，我会在这里。",
    ],
    endedPlaceholder: "{app_name} 仅供{age}岁及以上人士使用",
  },
  belowHealthy:  {
    title: "我无法把这个设为目标",
    body: "按你的身高，最低健康体重约为{kg}公斤。我们不会设定低于此值的目标。如果你正在和医生一起朝其他方向努力，请听从医生的建议，而不是本 App。",
  },
  switched:  {
    lose: "已切换——那就减重。你想达到多少公斤？这里并不是越快越好——太快只会更难保持。",
  },
  capNoteTail:  "大约每周{kg}公斤。",
  goalEdit:  {
    cleared: "你的目标体重已不符合这个目标，因此已被清除——请设定一个新的。",
    worthSetting: "已记录。不过你的目标体重已不符合你的目标——建议设定一个新的。",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · 我们设定的最低值",
    now: "{weight} · 当前",
    nowLowest: "{weight} · 当前 · 我们设定的最低值",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "每周{rate}",
    rateSuffix: "每周",
    result: "约{month}达到{target} · 每天{kcal}千卡",
    capMarker: "限制为每周{rate}",
    floorMarker: "不低于{floor} · 任何节奏都以此为底线",
    echo: "从{from}到{to}。",
  },
  units: { years: "岁", yearsCount: { one: "{n}岁", other: "{n}岁" } },
  baseline: {
    title: "你的起点",
    bmi: "身体质量指数（BMI）",
    what: "身体质量指数",
    bands: { under: "低于 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 及以上" },
  },
  prelim: {
    title: "你的计划",
    burn: "你消耗",
    gap: "{delta} 你的节奏",
    eat: "你摄入",
    perDay: "千卡/天",
    keepTitle: "你消耗约 {burn}千卡",
  },
  ageWhy: "代谢会随年龄变化，所以我们会把它考虑进去",
  echo: {
    rest: "静息时：每天{rest}千卡",
    days: "你的日子消耗 {burn}千卡",
  },
  chart: {
    byEait: "使用 {app_name}",
    weightTrend: "体重趋势",
    without: "不使用",
    now: "现在",
    later: "以后",
    twoWays: "体重随时间的变化，两种画法：有计划和没有计划",
    estimatedProgress: "预估进度",
    estimate: "估算",
    target: "目标{weight}",
        monthEstimate: "{month} · 估算",
    estimateAria: "预估体重：现在{from}，约{month}达到{to}",
  },
  plan: {
    goalLose: "目标：减掉{delta}，预计{month}",
    goalGain: "目标：增加{delta}，预计{month}",
    goalMaintain: "目标：保持体重",
    rest: "你的身体静息时消耗", activity: "加上你的活动量，大约", pace: "根据你的节奏，我们调整", floor: "我们不会突破的底线", protein: "建议的蛋白质目标",
  },
  targetSuggestion:  {
    down: "我建议{weight}，约减少{pct}%，是不错的第一个目标",
    up: "我建议{weight}，约增加{pct}%，是不错的第一个目标",
  },
  stepper:  { continue: "继续", less: "减少", more: "增加" },
  offerHeadline:  "预计{month}达到{kg}公斤",
  planGoal: { metric: "目标：减掉{n}公斤，预计{month}", imperial: "目标：减掉{n}磅，预计{month}" },
  snap: {
    title: "拍一张，就搞定",
    sub: "一张照片，一餐",
    body: "把镜头对准你的餐盘，剩下的交给我们。",
    bodyCounted: "不用秤，不用输入克数。比手动计算更快。",
    bullets: ["每餐都从一张照片算出", "你的计划随时更新"],
    alt: "谷物碗",
  },
  madeForYou: {
    title: "上次是什么让你停下，这次有什么不同",
    youSaid: "你说过",
    now: {
      too_long: "每餐一张照片。我们识别食物和克数，有不对的你再改。",
      forgot: "早餐、午餐、晚餐时提醒你，仅在那一餐还没记录时。",
      invisible: "每一餐在你记录的那一刻，就会和你的 {kcal}千卡目标对照。",
      no_idea: "问问聊天下一餐吃什么，它会根据你今天还剩下的额度回答。",
      stressful: "不用称重，也不用打字。一张照片、一句简短备注，就完成了。",
      nobody: "任何饮食问题，随时都能问聊天，它会按照你自己的计划回答。",
      creeping: "记录体重，逐周查看趋势，并和你吃过的东西放在一起看。",
      not_enough: "每一餐都会显示今天还剩多少，让你知道还能再吃些什么。",
    },
  },
  example: { title: "一张照片能告诉你什么", note: "这是示例。你的餐食会按你的计划对照。", protein: "蛋白质", carbs: "碳水", fat: "脂肪" },
};

const KO: ChatCopy = {
  idlePlaceholder:  "Calodex에게 메시지…",
  continueLabel: "계속",
  saveKept: "저장하지 못했어요. 답변은 그대로 있어요. 계속을 누르면 다시 보내요.",
  underAgeCard:  {
    title: "{app_name}은 {age}세 이상을 위한 앱이에요",
    body: "이 앱의 칼로리 목표 설정 방식은 아직 성장 중인 몸을 위해 만들어지지 않았어요.",
  },
  underAge:  {
    ask: "죄송해요. 여기서 멈춰야 해요. 오타 때문이라면 실제 나이를 보내 주세요.",
    confirm: "실제 나이가 맞아요",
    placeholder: "나이",
    stopped: [
      "그럼 여기서 멈출게요. 알려 준 내용은 모두 삭제할게요.",
      "{age}세가 되면 다시 와 주세요. 기다리고 있을게요.",
    ],
    endedPlaceholder: "{app_name}은 {age}세 이상을 위한 앱이에요",
  },
  belowHealthy:  {
    title: "그 목표는 설정할 수 없어요",
    body: "키에 맞는 건강한 체중의 하한은 약 {kg}kg이에요. 그보다 낮은 목표는 설정하지 않아요. 의사와 다른 목표로 진행 중이라면 이 앱보다 의사의 안내를 따르세요.",
  },
  switched:  {
    lose: "전환했어요. 감량으로 가요. 목표 체중은 몇 kg인가요? 여기서는 빠르다고 좋은 게 아니에요. 유지하기가 더 어려울 뿐이에요.",
  },
  capNoteTail:  " 주당 약 {kg}kg이에요.",
  goalEdit:  {
    cleared: "목표 체중이 그 목표와 더 이상 맞지 않아서 지웠어요. 새로 설정해 주세요.",
    worthSetting: "기록했어요. 다만 목표 체중이 목표와 더 이상 맞지 않아요. 새로 설정하는 게 좋아요.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · 설정 가능한 최저치",
    now: "{weight} · 현재",
    nowLowest: "{weight} · 현재 · 설정 가능한 최저치",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "주당 {rate}",
    rateSuffix: "주당",
    result: "{month}쯤 {target} · 하루 {kcal}kcal",
    capMarker: "주당 {rate}로 제한됨",
    floorMarker: "최소 {floor} · 어떤 속도든 여기서 멈춰요",
    echo: "{from}에서 {to}로.",
  },
  units: { years: "세", yearsCount: { one: "{n}세", other: "{n}세" } },
  baseline: {
    title: "현재 기준점",
    bmi: "BMI",
    what: "체질량지수",
    bands: { under: "18.5 미만", healthy: "18.5–24.9", over: "25–29.9", obese: "30 이상" },
  },
  prelim: {
    title: "내 계획",
    burn: "소모",
    gap: "내 속도 {delta}",
    eat: "섭취",
    perDay: "kcal/일",
    keepTitle: "하루에 약 {burn}kcal를 써요",
  },
  ageWhy: "나이에 따라 대사가 달라지니 그만큼 반영해요",
  echo: {
    rest: "휴식 중: 하루 {rest}kcal",
    days: "하루에는 {burn}kcal를 써요",
  },
  chart: {
    byEait: "{app_name}과 함께",
    weightTrend: "체중 추이",
    without: "없이",
    now: "현재",
    later: "나중",
    twoWays: "시간에 따른 체중을 두 가지로 그렸어요: 플랜이 있을 때와 없을 때",
    estimatedProgress: "예상 진행 상황",
    estimate: "추정",
    target: "목표 {weight}",
        monthEstimate: "{month} · 추정",
    estimateAria: "예상 체중: 현재 {from}, {month}쯤 {to}",
  },
  plan: {
    goalLose: "목표: {month}까지 {delta} 감량",
    goalGain: "목표: {month}까지 {delta} 증량",
    goalMaintain: "목표: 체중 유지",
    rest: "휴식 중 몸이 쓰는 에너지", activity: "활동량을 더하면 약", pace: "속도에 맞춘 조정", floor: "더 낮추지 않는 최솟값", protein: "단백질 목표",
  },
  targetSuggestion:  {
    down: "{weight}를 추천해요. 약 {pct}% 감소로, 첫 목표로 좋아요",
    up: "{weight}를 추천해요. 약 {pct}% 증가로, 첫 목표로 좋아요",
  },
  stepper:  { continue: "계속", less: "줄이기", more: "늘리기" },
  offerHeadline:  "{month}까지 {kg}kg 달성",
  planGoal: { metric: "목표: {month}까지 {n}kg 감량", imperial: "목표: {month}까지 {n}lb 감량" },
  snap: {
    title: "찍으면 끝",
    sub: "사진 한 장, 식사 한 끼",
    body: "접시에 카메라를 비추세요. 나머지는 저희가 할게요.",
    bodyCounted: "저울도, 그램 입력도 필요 없어요. 손으로 세는 것보다 빨라요.",
    bullets: ["사진 한 장으로 모든 식사를 계산해요", "플랜은 항상 최신으로 유지돼요"],
    alt: "곡물 볼",
  },
  madeForYou: {
    title: "지난번엔 무엇 때문에 멈췄는지, 지금은 무엇이 다른지",
    youSaid: "이렇게 답했어요",
    now: {
      too_long: "식사마다 사진 한 장. 음식 이름과 그램은 저희가 찾고, 고칠 건 직접 고치면 돼요.",
      forgot: "아침, 점심, 저녁에 알림을 보내요. 그 식사를 아직 기록하지 않았을 때만요.",
      invisible: "기록하는 순간, 모든 식사를 하루 {kcal}kcal 목표와 비교해요.",
      no_idea: "다음에 뭘 먹을지 채팅에 물어보세요. 오늘 남은 양을 기준으로 답해요.",
      stressful: "무게를 재거나 입력할 필요가 없어요. 사진 한 장, 짧은 메모면 끝이에요.",
      nobody: "채팅은 언제든 어떤 음식 질문이든 내 플랜을 바탕으로 답해요.",
      creeping: "체중을 기록하고 주 단위 추세를 먹은 음식과 나란히 확인하세요.",
      not_enough: "식사마다 오늘 남은 양을 보여 줘서, 아직 더 먹을 수 있는 걸 알 수 있어요.",
    },
  },
  example: { title: "사진 한 장으로 알 수 있는 것", note: "예시예요. 내 식사는 내 플랜을 기준으로 확인해요.", protein: "단백질", carbs: "탄수화물", fat: "지방" },
};

const JA: ChatCopy = {
  idlePlaceholder:  "Calodexにメッセージ…",
  continueLabel: "続ける",
  saveKept: "保存できませんでした。回答は残っています。「続ける」でもう一度送信します。",
  underAgeCard:  {
    title: "{app_name}は{age}歳以上が対象です",
    body: "このアプリのカロリー目標の設定方法は、まだ成長中の体向けには作られていません。",
  },
  underAge:  {
    ask: "ごめんなさい、ここで止めなければなりません。入力ミスだった場合は、本当の年齢を送ってください。",
    confirm: "これが本当の年齢です",
    placeholder: "年齢",
    stopped: [
      "それでは、ここで終わりにします。教えてもらった内容はすべて削除します。",
      "{age}歳になったらまた来てください。待っています。",
    ],
    endedPlaceholder: "{app_name}は{age}歳以上が対象です",
  },
  belowHealthy:  {
    title: "その目標は設定できません",
    body: "あなたの身長での健康的な体重の下限は約{kg}kgです。これより低い目標は設定しません。医師と別の方針で取り組んでいる場合は、このアプリではなく医師の指示に従ってください。",
  },
  switched:  {
    lose: "切り替えました。減量ですね。何kgを目指しますか？速ければいいわけではありません。維持するのが難しくなるだけです。",
  },
  capNoteTail:  "1週間あたり約{kg}kgです。",
  goalEdit:  {
    cleared: "目標体重がその目標に合わなくなったので、リセットしました。新しく設定してください。",
    worthSetting: "記録しました。ただ、目標体重が今の目標に合っていないので、新しく設定するのがおすすめです。",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · 設定できる下限",
    now: "{weight} · 現在",
    nowLowest: "{weight} · 現在 · 設定できる下限",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "週{rate}",
    rateSuffix: "/週",
    result: "{month}ごろ{target} · 1日{kcal}kcal",
    capMarker: "週{rate}に制限",
    floorMarker: "{floor}を下回らない · どのペースでもここが下限",
    echo: "{from}から{to}へ。",
  },
  units: { years: "歳", yearsCount: { one: "{n}歳", other: "{n}歳" } },
  baseline: {
    title: "あなたの現在地",
    bmi: "BMI",
    what: "ボディマス指数",
    bands: { under: "18.5 未満", healthy: "18.5–24.9", over: "25–29.9", obese: "30 以上" },
  },
  prelim: {
    title: "あなたのプラン",
    burn: "あなたが消費",
    gap: "あなたのペース {delta}",
    eat: "あなたが食べる",
    perDay: "kcal/日",
    keepTitle: "あなたは約{burn}kcalを消費します",
  },
  ageWhy: "代謝は年齢とともに変わるので、それも計算に入れます",
  echo: {
    rest: "安静時：1日{rest}kcal",
    days: "あなたの一日は{burn}kcalを消費します",
  },
  chart: {
    byEait: "{app_name}あり",
    weightTrend: "体重の推移",
    without: "なし",
    now: "現在",
    later: "その後",
    twoWays: "体重の推移を2通りで表示：プランありとプランなし",
    estimatedProgress: "進捗の見込み",
    estimate: "見込み",
    target: "目標 {weight}",
        monthEstimate: "{month} · 見込み",
    estimateAria: "体重の見込み：現在{from}、{month}ごろ{to}",
  },
  plan: {
    goalLose: "目標：{month}までに{delta}減らす",
    goalGain: "目標：{month}までに{delta}増やす",
    goalMaintain: "目標：体重を維持する",
    rest: "安静時に体が消費するのは", activity: "活動量を含めると約", pace: "ペースに合わせた調整", floor: "これ以上は下げない下限", protein: "目指したいタンパク質",
  },
  targetSuggestion:  {
    down: "おすすめは{weight}。約{pct}%減で、最初の目標にちょうどいいです",
    up: "おすすめは{weight}。約{pct}%増で、最初の目標にちょうどいいです",
  },
  stepper:  { continue: "続ける", less: "減らす", more: "増やす" },
  offerHeadline:  "{month}までに{kg}kgへ",
  planGoal: { metric: "目標：{month}までに{n}kg減らす", imperial: "目標：{month}までに{n}lb減らす" },
  snap: {
    title: "撮るだけ、完了",
    sub: "写真1枚で1食",
    body: "お皿にカメラを向けるだけ。あとはおまかせください。",
    bodyCounted: "はかりも、グラムの入力もいりません。手で数えるより速い。",
    bullets: ["1枚の写真で毎食を計算", "プランはいつも最新に"],
    alt: "グレインボウル",
  },
  madeForYou: {
    title: "前回つまずいた理由と、今回ちがうところ",
    youSaid: "あなたの回答",
    now: {
      too_long: "1食につき写真1枚。食品名とグラム数はこちらで出すので、違うところだけ直してください。",
      forgot: "朝・昼・夜にリマインダー。その食事がまだ記録されていないときだけ届きます。",
      invisible: "記録したその場で、毎食を目標の{kcal}kcalと照らし合わせます。",
      no_idea: "次に何を食べるか、チャットに聞いてみてください。今日の残りをもとに答えます。",
      stressful: "量ったり入力したりは不要。写真1枚と短いメモで完了です。",
      nobody: "食事の質問ならいつでも、チャットがあなたのプランをもとに答えます。",
      creeping: "体重を記録すると、食べたものと並べて週ごとの推移を確認できます。",
      not_enough: "毎食ごとに今日の残りを表示。あとどれくらい食べられるかがわかります。",
    },
  },
  example: { title: "写真1枚でわかること", note: "これは一例です。あなたの食事はあなたのプランと照らし合わせます。", protein: "たんぱく質", carbs: "炭水化物", fat: "脂質" },
};

const PT_BR: ChatCopy = {
  idlePlaceholder:  "Mensagem para o Calodex…",
  continueLabel: "Continuar",
  saveKept: "Não foi possível salvar. Sua resposta continua aqui. Continuar envia de novo.",
  underAgeCard:  {
    title: "O {app_name} é para quem tem {age} anos ou mais",
    body: "O jeito como este app define metas de calorias não foi feito para um corpo que ainda está crescendo.",
  },
  underAge:  {
    ask: "Desculpe — preciso parar aqui. Se foi um erro de digitação, é só enviar sua idade real.",
    confirm: "Essa é minha idade real",
    placeholder: "Sua idade",
    stopped: [
      "Então paramos aqui. Vou apagar tudo o que você me contou.",
      "Volte quando tiver {age} anos e eu vou estar por aqui.",
    ],
    endedPlaceholder: "O {app_name} é para quem tem {age} anos ou mais",
  },
  belowHealthy:  {
    title: "Não posso definir isso como meta",
    body: "O menor peso saudável para sua altura é de cerca de {kg} kg. Não vamos definir uma meta abaixo disso. Se você segue outra orientação com um médico, siga essa orientação, e não este app.",
  },
  switched:  {
    lose: "Pronto — vamos perder. Onde você gostaria de chegar, em kg? Mais rápido não é melhor aqui — só é mais difícil de manter.",
  },
  capNoteTail:  " Isso dá cerca de {kg} kg por semana.",
  goalEdit:  {
    cleared: "Seu peso-meta não combinava mais com esse objetivo, então foi apagado — defina um novo.",
    worthSetting: "Registrado. Mas seu peso-meta não combina mais com seu objetivo — vale definir um novo.",
  },
  target: {
    // "55 · lowest we set" under the range's floor, "74 · now" beside today, "− 6kg" the
    // answer's distance from it.
    lowest: "{weight} · o mínimo que definimos",
    now: "{weight} · agora",
    nowLowest: "{weight} · agora · o mínimo que definimos",
    deltaDown: "− {weight}",
    deltaUp: "+ {weight}",
  },
  pace: {
    rate: "{rate} por semana",
    rateSuffix: "por semana",
    result: "{target} por volta de {month} · {kcal}kcal por dia",
    capMarker: "limitado a {rate} por semana",
    floorMarker: "nunca abaixo de {floor} · todo ritmo chega aqui",
    echo: "De {from} para {to}.",
  },
  units: { years: "anos", yearsCount: { one: "{n} ano", other: "{n} anos" } },
  baseline: {
    title: "Seu ponto de partida",
    bmi: "IMC",
    what: "Índice de massa corporal",
    bands: { under: "abaixo de 18.5", healthy: "18.5–24.9", over: "25–29.9", obese: "30 ou mais" },
  },
  prelim: {
    title: "Seu plano",
    burn: "Você gasta",
    gap: "{delta} seu ritmo",
    eat: "Você come",
    perDay: "kcal por dia",
    keepTitle: "Você gasta cerca de {burn}kcal",
  },
  ageWhy: "Seu metabolismo muda com a idade, por isso levamos isso em conta",
  echo: {
    rest: "Em repouso: {rest}kcal por dia",
    days: "Seus dias gastam {burn}kcal",
  },
  chart: {
    byEait: "com o {app_name}",
    weightTrend: "Tendência do peso",
    without: "Sem",
    now: "Agora",
    later: "Depois",
    twoWays: "Peso ao longo do tempo, desenhado de duas formas: com um plano e sem",
    estimatedProgress: "Progresso estimado",
    estimate: "Estimativa",
    target: "Meta {weight}",
        monthEstimate: "{month} · estimativa",
    estimateAria: "Peso estimado: {from} agora, {to} por volta de {month}",
  },
  plan: {
    goalLose: "Meta: perder {delta} até {month}",
    goalGain: "Meta: ganhar {delta} até {month}",
    goalMaintain: "Meta: manter meu peso",
    rest: "Seu corpo em repouso gasta", activity: "Com sua atividade, cerca de", pace: "Para o seu ritmo, ajustamos", floor: "O piso que não ultrapassamos", protein: "Meta de proteína",
  },
  targetSuggestion:  {
    down: "Sugiro {weight}, cerca de {pct}% a menos, uma boa primeira meta",
    up: "Sugiro {weight}, cerca de {pct}% a mais, uma boa primeira meta",
  },
  stepper:  { continue: "Continuar", less: "Menos", more: "Mais" },
  offerHeadline:  "Chegue a {kg} kg até {month}",
  planGoal: { metric: "Meta: perder {n} kg até {month}", imperial: "Meta: perder {n} lb até {month}" },
  snap: {
    title: "Uma foto e pronto",
    sub: "Uma foto, uma refeição",
    body: "Aponte a câmera para o prato. O resto é com a gente.",
    bodyCounted: "Sem balança, sem digitar gramas. Mais rápido que contar na mão.",
    bullets: ["Cada refeição contada a partir de uma foto", "Seu plano, sempre em dia"],
    alt: "Uma tigela de grãos e legumes",
  },
  madeForYou: {
    title: "O que te travou da última vez, e o que muda agora",
    youSaid: "Você disse",
    now: {
      too_long: "Uma foto por refeição. A gente identifica os alimentos e os gramas, você corrige o que precisar.",
      forgot: "Um lembrete no café da manhã, no almoço e no jantar, só se essa refeição ainda não foi registrada.",
      invisible: "Cada refeição é conferida com as suas {kcal}kcal assim que você registra.",
      no_idea: "Pergunte ao chat o que comer agora. Ele responde com base no que resta do seu dia.",
      stressful: "Nada para pesar nem digitar. Uma foto, uma nota curta, e pronto.",
      nobody: "O chat responde qualquer pergunta sobre comida, a qualquer hora, com base no seu plano.",
      creeping: "Registre seu peso e veja a tendência semana a semana, ao lado do que você comeu.",
      not_enough: "Cada refeição mostra o que resta do seu dia, para você ver o que ainda falta comer.",
    },
  },
  example: { title: "O que uma foto te mostra", note: "Um exemplo. As suas são conferidas com o seu plano.", protein: "Proteína", carbs: "Carboidratos", fat: "Gordura" },
};

export const CHAT_COPY: Localized<ChatCopy> = { en: EN, fr: FR, de: DE, it: IT, es: ES, vi: VI, id: ID, ru: RU, sq: SQ, bg: BG, te: TE, ta: TA, pa: PA, or: OR, mr: MR, ml: ML, kn: KN, gu: GU, bn: BN, "pt-PT": PT_PT, ms: MS, ca: CA, sl: SL, hr: HR, sk: SK, no: NO, fi: FI, da: DA, hu: HU, el: EL, ro: RO, cs: CS, hi: HI, th: TH, sv: SV, uk: UK, nl: NL, pl: PL, tr: TR, "zh-Hant": ZH_HANT, "zh-Hans": ZH_HANS, ko: KO, ja: JA, "pt-BR": PT_BR };

/** What Calodex says back, in one language. English for one nobody has written yet. */
export const chatCopyFor = (lang: Lang): ChatCopy => t(lang)(CHAT_COPY);

/** The snap beat's line under the photo: anyone who has counted before (any answer but "never")
 *  hears it is faster than by hand; "never" or no answer keeps the board's line. */
export function snapBody(counted: CountedBefore | null | undefined, lang: Lang): string {
  const c = chatCopyFor(lang).snap;
  return counted == null || counted === "never" ? c.body : c.bodyCounted;
}
