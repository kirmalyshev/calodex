import { describe, expect, it } from "bun:test";
import {
  askLines, chatCopyFor, DEFAULT_ONBOARDING_CONTENT, explainTargets, LANGS, LANGS_READY,
  LANG_LABEL, promptById, UNIT_KCAL, lintCopy, onboardingContentFor, projectGoal,
  kcalNumbers, signupCopyFor,
  spellUnit,
  type Lang, type Profile,
} from "@eait/shared";
import { blankProfile } from "../store.ts";
import { APPLINK_COPY_BY_LANG, PAGE_COPY_BY_LANG, appLinkCopyFor, pageCopyFor } from "./copy.ts";
import { chat, plan, question, shell, type PlanView } from "./page.ts";

/**
 * A plan page takes the computed view, not a bag of strings — the fixture builds the profile the
 * boards' persona wears and runs the real arithmetic once, so nothing here retypes a number.
 */
const PERSONA: Profile = {
  user_id: "i18n", lang: "en", goal: "lose", sex: "female", birth_year: 1990,
  height_cm: 170, weight_kg: 80, weight_measured_at: null, target_weight_kg: 70,
  activity: "few", pace: "steady", units: null, struggles: [], counted_before: null, barriers: null, situations: null, streak_goal_days: null, fiber_goal_g: null, sugar_goal_g: null, sodium_goal_mg: null, milestone_celebrations: true, streak_on_home: true, addback_burned: true, addback_rollover: true, meal_focus_offer: true, country: "de",
  restrictions: [], medical_limitations: null, food_allergies: null,
  product_limitations: null, onboarded_at: "2026-01-01T00:00:00Z",
};

function planView(lang: Lang, hasWebApp = false): PlanView {
  const { targets, basis } = explainTargets(PERSONA);
  return {
    profile: { ...PERSONA, lang }, targets, basis,
    projection: projectGoal(PERSONA, basis),
    content: onboardingContentFor(lang), next: "/start/signup", back: "/start/q", hasWebApp, lang,
  };
}

describe("what /start says for itself, in eight languages", () => {
  it("has every key in every language — the type says so, this says it out loud", () => {
    const keys = Object.keys(pageCopyFor("en")).sort();
    for (const lang of LANGS) {
      expect(Object.keys(pageCopyFor(lang)).sort(), lang).toEqual(keys);
      for (const [k, v] of Object.entries(pageCopyFor(lang))) {
        // CountForms leaves ({n} per plural category) are objects, not strings.
        if (typeof v === "string") expect(v.trim(), `${lang}.${k}`).not.toBe("");
      }
    }
  });

  it("carries no account-setup lead on the front door (#3758)", () => {
    for (const lang of LANGS) {
      expect("frontDoorLead" in pageCopyFor(lang), lang).toBe(false);
    }
  });

  it("keeps every placeholder code fills, and introduces none", () => {
    for (const lang of LANGS) {
      const copy = pageCopyFor(lang);
      expect(copy.belowHealthyTarget, lang).toContain("{kg}");
      // The code page's lead names the address the code went to — `{email}` is filled with it,
      // so a translation that drops it renders "sent to ." over a page that cannot explain.
      expect(copy.emailCodeLead, lang).toContain("{email}");
      // The too-many note's one number is a counted minute form — `{min}` holds the whole
      // "12 minutes" the language's own count rule produces.
      expect(copy.emailTooMany, lang).toContain("{min}");
      // A meal card's three. Dropping `{unit}` is how `UNIT_KCAL` and a translation come apart.
      for (const ph of ["{kcal}", "{unit}", "{protein}"]) {
        expect(copy.cardMacros, `${lang}.cardMacros`).toContain(ph);
      }
      // "QUESTION 3 OF 10" was English on every question page, under an `<html lang="de">`.
      for (const ph of ["{step}", "{total}"]) {
        expect(copy.progress, `${lang}.progress`).toContain(ph);
      }
      // The consent label's two placeholders are the document names — a translation that drops one
      // renders an agreement that names half of what it means.
      for (const ph of ["{terms}", "{privacy}"]) {
        expect(signupCopyFor(lang).termsLabel, `${lang}.termsLabel`).toContain(ph);
      }
      // The sign-up screen's words live in `SIGNUP_COPY` (#110) — the same placeholder discipline
      // applies there.
      for (const [k, v] of Object.entries({ ...copy, ...signupCopyFor(lang) })) {
        // CountForms leaves ({n} per plural category) are objects, not strings — their `{n}`
        // is the one placeholder a count form may carry, and it is whitelisted already.
        if (typeof v !== "string") continue;
        for (const m of v.matchAll(/\{(\w+)\}/g)) {
          expect(
            ["provider", "kg", "protein", "floor", "kcal", "unit", "step", "total", "weeks", "terms", "privacy", "tab", "days", "n", "price", "email", "min", "time", "link"],
            `${lang}.${k}`,
          ).toContain(m[1] ?? "");
        }
      }
    }
  });

  it("passes the claims gate in English, which is the language the gate can read", () => {
    // Stated rather than hidden: `claims.ts` matches English patterns, so running it over the
    // German would pass regardless and prove nothing. The seven translations are protected by
    // being translations OF this.
    expect(lintCopy(
      // The strings, for the same reason as the walk above — `Record<string, string>`
      // is what lintCopy takes and a CountForms leaf is not a string.
      Object.fromEntries(Object.entries({ ...pageCopyFor("en"), ...signupCopyFor("en"), ...appLinkCopyFor("en") })
        .filter((e): e is [string, string] => typeof e[1] === "string")),
    )).toEqual([]);
  });

  it("declares its language to the browser, because a screen reader picks a voice from it", () => {
    for (const lang of LANGS) {
      expect(shell("t", "<p>b</p>", lang), lang).toContain(`<html lang="${lang}">`);
    }
  });
});

describe("the language picker on the plan page", () => {
  // No web application here: with one, the picker is not drawn — the language lives in the app's
  // own settings — so every picker assertion is against a deployment that has none.
  it("stays off the plan page where a web application holds the language already (#51)", () => {
    const html = plan(planView("de", true));
    expect(html).not.toContain('<select name="lang"');
    expect(html).not.toContain('action="/start/language"');
    // And back on a deployment with none, the picker is the only place to change it — so it stays.
    expect(plan(planView("de"))).toContain('<select name="lang"');
  });

  it("offers exactly LANGS_READY, labelled in each language's own name", () => {
    const html = plan(planView("de"));
    for (const code of LANGS_READY) {
      expect(html).toContain(`<option value="${code}"`);
      expect(html).toContain(LANG_LABEL[code]);
    }
    // Never a language the app cannot render end to end: choosing one looks like a bug.
    const offered = [...html.matchAll(/<option value="([\w-]+)"/g)].map((m) => m[1]);
    expect(offered.sort()).toEqual([...LANGS_READY].sort());
  });

  it("pre-selects the language being read, so the control is not lying", () => {
    for (const lang of LANGS_READY) {
      expect(plan(planView(lang)), lang).toContain(`<option value="${lang}" selected>`);
    }
  });

  it("selects nothing for a language it cannot offer, which is the English the page is in", () => {
    // An account can hold a language `LANGS_READY` does not claim — `PATCH /v1/profile` accepts
    // every `LANGS` code, because the model answers in all of them. The page then renders English
    // (fallback at the key) and the picker must not claim otherwise. With no `selected`, a browser
    // shows the first option, which is English: the control agrees with the page.
    const unready = LANGS.find((l) => !(LANGS_READY as readonly string[]).includes(l));
    if (unready === undefined) return; // every language is ready; nothing to disagree about
    expect(plan(planView(unready))).not.toContain("selected");
  });

  it("writes the card's own sentences in the asked language, with the figures grouped", () => {
    const de = plan(planView("de"));
    const content = onboardingContentFor("de");
    const { targets } = explainTargets(PERSONA);
    // The kcal card's caption is iOS's bare unit — the figure grouped for the reader (#2565).
    expect(de).toContain(`<span>${spellUnit("de", "kcal")}</span>`);
    expect(de).toContain(`--to:${targets.kcal}`);
    expect(de).not.toContain("kcal a day");
  });

  it("posts to the one route, which writes through the profile", () => {
    expect(plan(planView("en"))).toContain('action="/start/language"');
  });

  it("renders a question page in the asked language", () => {
    const de = question({
      prompt: promptById("birth_year")!,
      profile: blankProfile("t", "de"),
      content: onboardingContentFor("de"),
      lines: askLines(promptById("birth_year")!, { content: onboardingContentFor("de"), lang: "de" }, blankProfile("t", "de")),
      lang: "de",
      units: "metric",
      error: null,
      actions: [],
      action: "/start/q",
      segAction: "/start/q",
      current: [],
      draft: null,
      back: "/start",
      today: new Date("2025-01-01T00:00:00Z"),
    });
    expect(de).toContain(onboardingContentFor("de").ui.continueLabel);
    expect(de).not.toContain(">Continue<");
  });
});

describe("the table itself", () => {
  it("names all eight and nothing else", () => {
    expect(Object.keys(PAGE_COPY_BY_LANG).sort()).toEqual([...LANGS_READY].sort());
  });
  it("the App Link landing's table names them all too (#2434)", () => {
    expect(Object.keys(APPLINK_COPY_BY_LANG).sort()).toEqual([...LANGS_READY].sort());
    for (const lang of LANGS) {
      expect(Object.keys(appLinkCopyFor(lang)).sort(), lang).toEqual(Object.keys(appLinkCopyFor("en")).sort());
    }
  });
});

describe("the front door's two buttons", () => {
  it("translate the verb and keep the brand, in every language", () => {
    // "Weiter mit Apple", never "Weiter mit Apfel". Same rule as `LANG_LABEL` and the product's
    // own name: a brand is the same string wherever it is read.
    for (const lang of LANGS) {
      const said = signupCopyFor(lang).continueWith;
      expect(said, lang).toContain("{provider}");
      expect(said.replace("{provider}", "Apple"), lang).toContain("Apple");
    }
    expect(signupCopyFor("de").continueWith.replace("{provider}", "Apple")).toBe("Weiter mit Apple");
  });
});

describe("the plan page's citations row (#4185)", () => {
  it("links the published sources page in a new tab when the web app serves it", () => {
    const html = plan(planView("en", true));
    expect(html).toContain('href="/#/sources" target="_blank" rel="noopener"');
    expect(html).toContain("How we calculate · Sources");
    expect(html.indexOf("How we calculate · Sources")).toBeGreaterThan(html.indexOf("</details>"));
  });

  it("renders no dead app link where there is no web app", () => {
    const html = plan(planView("en", false));
    expect(html).not.toContain('href="/#/sources"');
    expect(html).not.toContain("How we calculate · Sources");
  });
});

describe("the plan card's two figures", () => {
  // The stylesheet legitimately contains the string "kcal" — `--macro-kcal` is a token name (#78)
  // — and so does the markup: the kcal icon's class is `i-kcal`. The no-"kcal" assertions therefore
  // run on TEXT only, not on tags.
  const content = (html: string) =>
    html.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/class="[^"]*"/g, "");

  it("spell the kilocalorie the same way, on one card, in every language", () => {
    // A Russian plan card read "1 500kcal" with "Порог — 1500ккал." two lines under it. The
    // kcal card's caption is the content's own (`kcalLabel`), so the spelling beside the figure
    // is the language's and there is nothing else on the card to disagree with it.
    for (const lang of LANGS) {
      const html = plan(planView(lang));
      // The tile's caption is iOS's bare unit, spelled in the reader's language (#2565).
      expect(html, lang).toContain(`<span>${spellUnit(lang, "kcal")}</span>`);
    }
    const ru = content(plan(planView("ru")));
    expect(ru).toContain("ккал");
    expect(ru).not.toMatch(/>\s*kcal|kcal\s*</);
    expect(ru).not.toContain(" kcal ");
  });

  it("writes a MEAL CARD's figures in the reader's language too, not only the plan's", () => {
    // `plan()` was localized and these two were not, in the same file: the proposal card and every
    // card in the thread interpolated `${kcal}kcal · ${proteinG}g protein` raw. A Russian reader
    // got `1450kcal · 30g protein` underneath a plan page reading `Порог — 1 500ккал.` — the
    // wrong unit and the wrong grouping, on the surface where the number is the whole point.
    const card = { title: "Овсянка", kcal: 1450, proteinG: 30, verdicts: [] };
    for (const lang of LANGS) {
      const html = chat({ lines: [{ kind: "card", card }], notice: null, proposal: null, lang });
      expect(html, lang).toContain(UNIT_KCAL[lang]);
    }
    const ru = content(chat({ lines: [{ kind: "card", card }], notice: null, proposal: null, lang: "ru" }));
    expect(ru).toContain("ккал");
    expect(ru).not.toContain("kcal");
    expect(ru).toContain("белка");
    // A kcal figure is never grouped (ieat-app#1364): 1450, not 1 450.
    expect(ru).toContain(kcalNumbers("ru")(1450));
    expect(ru).not.toMatch(/1\s450/);
  });
});

// #49, principal 2026-09-26: Calodex only — /start's own words name nobody else either.
it("/start never mentions Gabie, in any language", () => {
  for (const lang of LANGS) {
    for (const [key, text] of Object.entries(pageCopyFor(lang))) {
      if (typeof text === "string") expect(text, `${lang}.${key}`).not.toMatch(/gabie/i);
    }
  }
});
