import { describe, expect, it } from "bun:test";
import { catalogArgs } from "./i18n.ts";
import { BARRIERS, LANGS } from "./types.ts";
import { threadCopyFor } from "./chat-copy.ts";
import { MAX_SUGGESTION, SCRIPTED_LINES, SCRIPTED_PARAMS, type ScriptedLineId, capVerdictLines, cleanSuggestions, isScriptedLineId, startersFor, verdictHeadline, scriptedLine, scriptedParams } from "./chat.ts";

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

  it("the notification primer names no operating system, in any language", () => {
    // The same primer is sent on iOS and Android; a system name in it is wrong on one of them
    // before the sentence is even read. English is pinned verbatim because this wording was
    // approved as public copy.
    expect(scriptedLine("notify-primer", "en")).toBe(
      "One more thing: your phone is about to ask about notifications. One a day and never more — the 20:30 line, plus a reminder the day before your trial ends if you're on one. Nothing else, ever.",
    );
    for (const lang of LANGS) {
      expect(scriptedLine("notify-primer", lang), lang).not.toMatch(/\biOS\b|\biPhone\b|\bAndroid\b/);
    }
  });

  it("the camera primer names no operating system, in any language", () => {
    // The same primer is sent before the first photo on iOS and Android. English is pinned
    // verbatim because this wording was approved as public copy.
    expect(scriptedLine("camera-primer", "en")).toBe(
      "One thing first: your phone will ask for the camera. I use it for the plate and nothing else — the photo is kept with the meal so you can see it in your diary, and erased with your account.",
    );
    for (const lang of LANGS) {
      expect(scriptedLine("camera-primer", lang), lang).not.toMatch(/\biOS\b|\biPhone\b|\bAndroid\b/);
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

// #49: a sentence over a card must never contradict the card's pills.
describe("verdictHeadline", () => {
  it("says 'On plan.' only when every pill on the card is on plan", () => {
    expect(verdictHeadline({ weight: "good" }, "en")).toBe("On plan.");
    expect(verdictHeadline({ weight: "good", ldl: "good" }, "en")).toBe("On plan.");
  });

  it("never says 'On plan' over a calories pill that is high, in any language", () => {
    for (const lang of LANGS) for (const weight of ["warn", "bad"] as const) {
      expect(verdictHeadline({ weight }, lang)).not.toContain(verdictHeadline({ weight: "good" }, lang)!);
    }
    expect(verdictHeadline({ weight: "bad" }, "en")).toBe("More than half your day in one meal.");
    expect(verdictHeadline({ weight: "warn" }, "en")).toBe("A big share of your day in one meal.");
  });

  it("says calories are on plan, and no more, when a declared marker ran high", () => {
    expect(verdictHeadline({ weight: "good", ldl: "warn" }, "en")).toBe("Calories on plan.");
  });

  it("claims nothing when there is no calories pill to back it", () => {
    expect(verdictHeadline({}, "en")).toBeNull();
  });
});

describe("capVerdictLines", () => {
  const targets = { kcal: 1454, protein_g: 110, fat_g: 48, carbs_g: 203, satfat_g: 13, sodium_mg: 2000 };
  const base = { targets, meal: { satfat_g: 4, sodium_mg: 900 }, eatenToday: { kcal: 612, protein_g: 38, satfat_g: 4, sodium_mg: 900 } };

  it("mentions sodium or saturated fat only when the user asked for it, and only when it ran high", () => {
    // Computed, with the meal's amount against the declared cap (#130).
    expect(capVerdictLines({ ...base, verdicts: { kidneys: "warn" } }, "en")).toEqual(["Sodium is high for one meal: 900 of your 2,000mg."]);
    expect(capVerdictLines({ ...base, verdicts: { ldl: "bad" } }, "en")).toEqual(["Saturated fat is very high for one meal: 4 of your 13g."]);
    expect(capVerdictLines({ ...base, verdicts: { kidneys: "good" } }, "en")).toEqual([]);
  });
});
