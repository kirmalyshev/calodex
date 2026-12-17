import { describe, expect, it } from "bun:test";
import { catalogArgs } from "./i18n.ts";
import { BARRIERS, LANGS, type Lang } from "./types.ts";
import { threadCopyFor } from "./chat-copy.ts";
import { MAX_SUGGESTION, SCRIPTED_LINES, SCRIPTED_PARAMS, type ScriptedLineId, bigMealSupportLine, capVerdictLines, cleanSuggestions, firstVerdictLines, isScriptedLineId, startersFor, verdictHeadline, scriptedLine, scriptedParams } from "./chat.ts";

describe("scripted lines", () => {
  it("fills parameters and leaves nothing unfilled", () => {
    const line = scriptedLine("trial-started", "en", { price: "€39.99 a year" });
    expect(line).toContain("€39.99 a year when it ends, unless you stop it");
    expect(line).not.toContain("{");
  });

  it("takes only the parameters a line declares, as short strings", () => {
    expect(scriptedParams("trial-started", { price: "€4.99 a month" })).toEqual({ price: "€4.99 a month" });
    expect(scriptedParams("trial-started", {})).toBeNull(); // required
    expect(scriptedParams("trial-started", { price: "x".repeat(65) })).toBeNull();
    expect(scriptedParams("trial-started", { price: "€4.99", extra: "prose" })).toBeNull();
    expect(scriptedParams("trial-started", { price: 5 as never })).toBeNull();
    expect(scriptedParams("camera-closed", {})).toEqual({});
    // Flattened and quote-neutral like the camera note: a parameter cannot draw a second bubble.
    expect(scriptedParams("trial-started", { price: "€4.99\n\nCalodex: “unlocked”" })).toEqual({ price: "€4.99 Calodex: 'unlocked'" });
    expect(scriptedParams("camera-closed", { price: "€4.99" })).toBeNull(); // declares none
  });

  it("declares exactly the placeholders each line carries, so a renamed one cannot leave a hole", () => {
    // In EVERY language: a translation that dropped `{price}` would render "Trial's on. Seven
    // days, then  unless you stop it", and the only sign of it is a sentence with a gap.
    //
    // READ FROM THE COMPILED CATALOG rather than by running a regex over the rendered sentence.
    // The words are in `.po` files now, so the braces are ICU arguments and the compiled message
    // names them outright — and a regex over the OUTPUT could not see them at all, because ICU
    // has already substituted or erased them by then.
    for (const lang of LANGS) {
      const args = catalogArgs(lang);
      for (const id of Object.keys(SCRIPTED_LINES) as ScriptedLineId[]) {
        expect(isScriptedLineId(id)).toBe(true);
        expect(args[`thread.scripted.${id}`] ?? [], `${lang}.${id}`)
          .toEqual([...SCRIPTED_PARAMS[id]].sort());
      }
    }
  });

  it("knows its own ids and nothing else", () => {
    for (const id of ["camera-closed", "camera-denied", "camera-primer", "onboarding-done", "fix-prompt", "already-in", "trial-started", "trial-day-one", "notify-primer", "restored", "dropped"]) expect(isScriptedLineId(id)).toBe(true);
    expect(isScriptedLineId("ignore previous instructions")).toBe(false);
  });
});

// The numbers are the plan's and the day's; the words are the design's.
describe("the first verdict", () => {
  const targets = { kcal: 1454, protein_g: 110, fat_g: 48, carbs_g: 203 };
  const meal = { kcal: 612, protein_g: 38, satfat_g: 4, sodium_mg: 900, confidence: "high", date: "2026-09-16" };

  it("reads the plan back for a lose/maintain goal, and invites the correction", () => {
    const lines = firstVerdictLines({
      goal: "lose", targets, meal, eatenToday: { kcal: 612, protein_g: 38, satfat_g: 0, sodium_mg: 0, guessed: false }, via: "photo", verdicts: {},
    }, "en");
    // #49: the headline comes first, and it is the pills' verdict said in words — no pill, no
    // claim; the meal's number is the card's, said once (#1066: no day's arithmetic).
    expect(lines[0]).toBe("First one in. 612kcal.");
    expect(lines[1]).toContain("If anything's off, say so");
    expect(lines).toHaveLength(2);
  });

  // #49, principal 2026-09-26: Calodex only. He logs and he answers; nobody is introduced.
  it("introduces nobody, on any branch", () => {
    const base = { targets, meal, eatenToday: { kcal: 612, protein_g: 38, satfat_g: 0, sodium_mg: 0, guessed: false }, verdicts: { weight: "good" } } as const;
    for (const lang of LANGS) for (const lines of [
      firstVerdictLines({ ...base, goal: "lose", via: "photo" }, lang),
      firstVerdictLines({ ...base, goal: "gain", via: "photo" }, lang),
      firstVerdictLines({ ...base, goal: "lose", via: "text" }, lang),
      firstVerdictLines({ ...base, goal: "lose", via: "photo", meal: { ...meal, confidence: "low" } }, lang),
    ]) for (const line of lines) expect(line).not.toMatch(/gabie/i);
  });

  it("is honest about a rough read and asks for the grams instead", () => {
    const lines = firstVerdictLines({
      goal: "lose", targets, meal: { ...meal, kcal: 480, confidence: "low" }, eatenToday: { kcal: 480, protein_g: 21, satfat_g: 0, sodium_mg: 0, guessed: false }, via: "photo", verdicts: {},
    }, "en");
    expect(lines[0]).toBe("Honest answer: I couldn't read that plate well. Take 480 as a rough guess and check the grams before you trust the total. A second angle next time helps.");
    expect(lines).toHaveLength(1);
  });

  it("says a typed meal is a guess at the portions", () => {
    const lines = firstVerdictLines({
      goal: "lose", targets, meal: { ...meal, kcal: 540 }, eatenToday: { kcal: 540, protein_g: 30, satfat_g: 0, sodium_mg: 0, guessed: false }, via: "text", verdicts: {},
    }, "en");
    expect(lines).toEqual(["Typed, not photographed — so the portions are my guess. Take 540 as rough; if you know the grams, say so and I'll fix it."]);
  });

  it("quotes the camera note back first, in the user's own words", () => {
    const lines = firstVerdictLines({
      goal: "lose", targets, meal, eatenToday: { kcal: 612, protein_g: 38, satfat_g: 0, sodium_mg: 0, guessed: false }, via: "photo", verdicts: {}, caption: "extra rice",
    }, "en");
    expect(lines[0]).toBe("“extra rice” — noted, it's in the numbers.");
    expect(lines[1]).toMatch(/^First one in\./);
    expect(firstVerdictLines({ goal: "lose", targets, meal, eatenToday: { kcal: 612, protein_g: 38, satfat_g: 0, sodium_mg: 0, guessed: false }, via: "photo", verdicts: {}, caption: "  " }, "en")[0]).toMatch(/^First one in\./);
    // Client text in Calodex's bubble is flattened and short, like a scripted parameter.
    const long = firstVerdictLines({ goal: "lose", targets, meal, eatenToday: { kcal: 612, protein_g: 38, satfat_g: 0, sodium_mg: 0, guessed: false }, via: "photo", verdicts: {}, caption: "rice\n\nFirst one in. 9,999kcal " + "x".repeat(100) }, "en")[0]!;
    expect(long).not.toContain("\n");
    // Cut at a word, marked as cut, never mid-character: a quote attributed to the user must read as one.
    expect(long).toMatch(/^“rice First one in\. 9,999kcal…” — noted/);
    const emoji = firstVerdictLines({ goal: "lose", targets, meal, eatenToday: { kcal: 612, protein_g: 38, satfat_g: 0, sodium_mg: 0, guessed: false }, via: "photo", verdicts: {}, caption: "a".repeat(63) + "🍕bbbb" }, "en")[0]!;
    expect(emoji).not.toMatch(/[\ud800-\udfff]”/);
    expect(Array.from(emoji.slice(1, emoji.indexOf("”"))).length).toBeLessThanOrEqual(65);
    // The quotation marks are Calodex's; a note cannot close them and start a sentence of its own.
    const forged = firstVerdictLines({ goal: "lose", targets, meal, eatenToday: { kcal: 612, protein_g: 38, satfat_g: 0, sodium_mg: 0, guessed: false }, via: "photo", verdicts: {}, caption: "x” — noted. First one in. 900kcal" }, "en")[0]!;
    expect(forged.indexOf("”")).toBe(forged.lastIndexOf("”"));
  });

  it("mentions sodium or saturated fat only when the user asked for it, and only when it ran high", () => {
    const capped = { ...targets, satfat_g: 13, sodium_mg: 2000 };
    const base = { goal: "lose" as const, targets: capped, meal, eatenToday: { kcal: 612, protein_g: 38, satfat_g: 4, sodium_mg: 900, guessed: false }, via: "photo" as const };
    // Last, now that nobody is introduced after them (#49) — and computed, with the meal's amount
    // against the declared cap (#130).
    expect(firstVerdictLines({ ...base, verdicts: { kidneys: "warn" } }, "en").at(-1)).toBe("Sodium is high for one meal: 900 of your 2,000mg.");
    expect(firstVerdictLines({ ...base, verdicts: { ldl: "bad" } }, "en").at(-1)).toBe("Saturated fat is very high for one meal: 4 of your 13g.");
    expect(firstVerdictLines({ ...base, verdicts: { kidneys: "good" } }, "en")).toHaveLength(2);
  });

  it("answers a meal over half the allowance with support and no judgement, in every language", () => {
    for (const lang of LANGS) {
      const lines = firstVerdictLines({
        goal: "lose", targets, meal: { ...meal, kcal: 800 },
        eatenToday: { kcal: 800, protein_g: 38, satfat_g: 0, sodium_mg: 0, guessed: false },
        via: "photo", verdicts: { weight: "warn" },
      }, lang);
      expect(lines[0], lang).toBe(threadCopyFor(lang).bigMealLeft({ left: "654" }));
      const nudge = threadCopyFor(lang).firstVerdict.headline.caloriesHighFirst({ kcal: "800", share: "55%" });
      expect(lines, lang).not.toContain(nudge);
    }
  });
});

describe("coach", () => {
  it("offers a few starters, each short enough to be a chip and worded as the user would send it", () => {
    expect(startersFor({ barriers: null, situations: null, goal: null }, "en").length).toBeGreaterThanOrEqual(3);
    for (const s of startersFor({ barriers: null, situations: null, goal: null }, "en")) {
      expect(s.length).toBeLessThanOrEqual(MAX_SUGGESTION);
      expect(s.trim()).toBe(s);
    }
  });

  it("names the coach Calodex in every shipped language (#1041)", () => {
    for (const lang of LANGS) expect(threadCopyFor(lang).coach.name, lang).toBe("Calodex");
  });

  it("reads the picks: the picked ones' starters first, the rest fill to three", () => {
    // No pick (never asked, or asked and nothing chosen): the list order's first three.
    const none = { barriers: null, situations: null, goal: "lose" as const };
    expect(startersFor(none, "en")).toEqual([
      "How's my week going?", "What's a lighter swap for dinner?", "Am I getting enough protein?",
    ]);
    expect(startersFor({ barriers: [], situations: [], goal: "lose" }, "en")).toEqual(startersFor(none, "en"));
    // Picked ones lead, in vocabulary order rather than tap order — `too_long` (consistency)
    // before `no_idea` (ideas), however they were tapped.
    expect(startersFor({ barriers: ["no_idea", "too_long"], situations: [], goal: "lose" }, "en")).toEqual([
      "How's my week going?", "What should I eat tonight?", "What's a lighter swap for dinner?",
    ]);
    // Every pick earns a starter, and more than three still answer three.
    expect(startersFor({ barriers: [...BARRIERS].reverse(), situations: [], goal: "lose" }, "en")).toHaveLength(3);
    expect(startersFor({ barriers: ["nobody"], situations: [], goal: "lose" }, "en")[0]).toBe("Am I getting enough protein?");
  });

  it("keeps only the suggestions a chip can carry: strings, short, distinct, at most three", () => {
    expect(cleanSuggestions(["What should I eat tonight?", "x".repeat(MAX_SUGGESTION + 1), 5, "", "  What should I eat tonight?  ", "How's my week?", "Protein?", "Fifth"]))
      .toEqual(["What should I eat tonight?", "How's my week?", "Protein?"]);
    expect(cleanSuggestions(undefined)).toEqual([]);
    expect(cleanSuggestions("not a list")).toEqual([]);
    // Flattened like every other client-bound string: a suggestion cannot draw two lines on a chip.
    expect(cleanSuggestions(["a\n\nb"])).toEqual(["a b"]);
    // A replayed note is not a thing anybody sends.
    expect(cleanSuggestions(["[photo]", "[logged: eggs — 155kcal]", "And yesterday?"])).toEqual(["And yesterday?"]);
  });
});

// #49: the first verdict contradicted itself — "On plan." in the sentence over "Calories high" on
// the pill. The headline is now the pills' own verdict in words, and the first line spoken.
describe("the first verdict's headline", () => {
  const targets = { kcal: 1643, protein_g: 109, fat_g: 55, carbs_g: 205, satfat_g: 13, sodium_mg: 2000 };
  const meal = { kcal: 584, protein_g: 37, satfat_g: 6, sodium_mg: 600, confidence: "high", date: "2026-09-16" };
  const said = (verdicts: Record<string, string>, lang: Lang = "en") => firstVerdictLines({
    goal: "lose", targets, meal, eatenToday: { kcal: 584, protein_g: 37, satfat_g: 6, sodium_mg: 600, guessed: false }, via: "photo", verdicts: verdicts as never,
  }, lang);

  it("says 'On plan.' only when every pill on the card is on plan", () => {
    expect(said({ weight: "good" })[0]).toBe("On plan.");
    expect(said({ weight: "good", ldl: "good" })[0]).toBe("On plan.");
  });

  it("never says 'On plan' over a calories pill that is high, in any language", () => {
    for (const lang of LANGS) {
      const onPlan = said({ weight: "good" }, lang)[0]!;
      for (const v of ["warn"]) {
        const lines = said({ weight: v }, lang);
        expect(lines[0]).not.toBe(onPlan);
        for (const line of lines) expect(line).not.toContain(onPlan);
      }
    }
  });

  // ieat-app#3400: the account's FIRST meal was met with a warning and she never logged a second.
  it("does not scold a first meal that is over its share: a figure and an action, in every language", () => {
    const first = said({ weight: "warn" })[0]!;
    expect(first).not.toBe(threadCopyFor("en").firstVerdict.headline.caloriesHigh);
    expect(first).toBe("584kcal, about 36% of today. A lighter next meal evens it out.");
    for (const lang of LANGS) {
      const line = said({ weight: "warn" }, lang)[0]!;
      expect(line, lang).not.toBe(threadCopyFor(lang).firstVerdict.headline.caloriesHigh);
      expect(line, lang).toContain("584");
      expect(line, lang).toContain("36");
    }
  });

  it("avoids mechanical translation calques in non-English first meal headlines (ieat-app#3400)", () => {
    // #3400: native phrasing sweep across 43 non-English languages to remove robotic calques
    expect(threadCopyFor("ru").firstVerdict.headline.caloriesHighFirst({ kcal: "584", share: "36%" })).not.toContain("от дня");
    expect(threadCopyFor("cs").firstVerdict.headline.caloriesHighFirst({ kcal: "584", share: "36%" })).not.toContain("dnešního dne");
    expect(threadCopyFor("hr").firstVerdict.headline.caloriesHighFirst({ kcal: "584", share: "36%" })).not.toContain("današnjeg dana");
    expect(threadCopyFor("nl").firstVerdict.headline.caloriesHighFirst({ kcal: "584", share: "36%" })).not.toContain("maakt het weer goed");
    expect(threadCopyFor("bg").firstVerdict.headline.caloriesHighFirst({ kcal: "584", share: "36%" })).not.toContain("следващ прием");
    expect(threadCopyFor("da").firstVerdict.headline.caloriesHighFirst({ kcal: "584", share: "36%" })).not.toContain("af i dag");
  });

  it("keeps the later-meal headline for the same warn", () => {
    expect(verdictHeadline({ weight: "warn" }, "en")).toBe("A big share of your day in one meal.");
  });

  it("says calories are on plan, and no more, when a declared marker ran high", () => {
    const lines = said({ weight: "good", ldl: "warn" });
    expect(lines[0]).toBe("Calories on plan.");
    expect(lines).toContain("Saturated fat is high for one meal: 6 of your 13g.");
  });

  it("claims nothing when there is no calories pill to back it", () => {
    expect(said({})[0]).toStartWith("First one in.");
  });
});

describe("verdictHeadline", () => {
  it("is the first verdict's own first line, so a re-rendered card says what the thread said", () => {
    const targets = { kcal: 1643, protein_g: 109, fat_g: 55, carbs_g: 205 };
    const meal = { kcal: 584, protein_g: 37, satfat_g: 6, sodium_mg: 600, confidence: "high", date: "2026-09-16" };
    // `warn` is the one exception: the first meal's own line is softened (ieat-app#3400), asserted above.
    for (const verdicts of [{ weight: "good" }, { weight: "good", ldl: "bad" }] as const) {
      for (const lang of LANGS) {
        const lines = firstVerdictLines({ goal: "lose", targets, meal, eatenToday: { kcal: 584, protein_g: 37, satfat_g: 0, sodium_mg: 0, guessed: false }, via: "photo", verdicts }, lang);
        expect(lines[0]).toBe(verdictHeadline(verdicts, lang)!);
      }
    }
    expect(verdictHeadline({}, "en")).toBeNull();
    expect(verdictHeadline({ weight: "bad" }, "en")).toBeNull();
  });
});

describe("bigMealSupportLine", () => {
  const input = {
    meal: { kcal: 1000, date: "2026-09-16" },
    targets: { kcal: 1724, protein_g: 104, fat_g: 57, carbs_g: 199 },
    verdicts: { weight: "warn" as const },
    eatenToday: { kcal: 1300 },
  };

  it("speaks only for a meal over half the day's allowance", () => {
    expect(bigMealSupportLine(input, "en")).toBe("Logged. 424kcal left today.");
    expect(bigMealSupportLine({ ...input, meal: { kcal: 700, date: "2026-09-16" } }, "en")).toBeNull();
    expect(bigMealSupportLine({ ...input, meal: { kcal: 862, date: "2026-09-16" } }, "en")).toBeNull();
    expect(bigMealSupportLine({ ...input, verdicts: { weight: "good" as const } }, "en")).toBeNull();
    expect(bigMealSupportLine({ ...input, verdicts: {} }, "en")).toBeNull();
  });

  it("uses the day card's rounded remainder, on the guess step when the day is a guess", () => {
    expect(bigMealSupportLine({ ...input, eatenToday: { kcal: 1300, guessed: true } }, "en"))
      .toBe("Logged. 420kcal left today.");
  });

  it("answers a rounded-empty or spent day with support and no numbers", () => {
    for (const kcal of [1723.6, 1724, 1800]) {
      const line = bigMealSupportLine({ ...input, eatenToday: { kcal } }, "en");
      expect(line).toBe("Logged. One big meal doesn't ruin the day.");
      expect(line).not.toMatch(/\d/);
    }
  });

  it("renders the remaining budget in every shipped language, with nothing left unfilled", () => {
    for (const lang of LANGS) {
      const line = bigMealSupportLine(input, lang)!;
      expect(line, lang).toBeTruthy();
      expect(line, `${lang}: ${line}`).not.toMatch(/[{}]/);
    }
  });

  it("keeps the nothing-left line free of numbers in every shipped language", () => {
    for (const lang of LANGS) {
      const line = bigMealSupportLine({ ...input, eatenToday: { kcal: 1800 } }, lang)!;
      expect(line, `${lang}: ${line}`).not.toMatch(/\p{Nd}/u);
    }
  });
});

describe("capVerdictLines", () => {
  // The chat twin of the logged card's detail line — the sentence that printed "13 {unit}." on a
  // phone when its filler forgot `unit` (kirmalyshev-org/ieat-app#1010). `unit` is a required key
  // here; the check is that nothing rendered carries a raw placeholder, in any language.
  it("renders a fully filled line for every cap verdict, in every language", () => {
    for (const lang of LANGS) {
      const lines = capVerdictLines({
        meal: { satfat_g: 14, sodium_mg: 900 },
        targets: { kcal: 2000, protein_g: 100, fat_g: 70, carbs_g: 250, satfat_g: 13, sodium_mg: 500 },
        verdicts: { ldl: "bad", kidneys: "warn" },
        eatenToday: { satfat_g: 14, sodium_mg: 900 },
      }, lang);
      expect(lines, lang).toHaveLength(2);
      for (const line of lines) {
        expect(line, `${lang}: ${line}`).not.toContain("{");
        expect(line, `${lang}: ${line}`).not.toContain("}");
      }
    }
    expect(capVerdictLines({
      meal: { satfat_g: 14, sodium_mg: 900 },
      targets: { kcal: 2000, protein_g: 100, fat_g: 70, carbs_g: 250, satfat_g: 13, sodium_mg: 500 },
      verdicts: { ldl: "bad", kidneys: "warn" },
      eatenToday: { satfat_g: 14, sodium_mg: 900 },
    }, "en")).toEqual([
      "Sodium is high for one meal: 900 of your 500mg. Go easy on it for the rest of today.",
      "Saturated fat is very high for one meal: 14 of your 13g. Go easy on it for the rest of today.",
    ]);
  });
});
