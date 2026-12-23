import { existsSync } from "fs";
// Onboarding: the shape, the sequence, and the boundary an admin cannot cross.
//
// The tests that matter here are the refusals. Editable copy is a feature with an obvious failure
// mode — an admin removes a question, or renames an option value, and the app either renders blank
// chips or collects nothing for a field the calorie target is computed from. Every `expect(...ok)
// .toBe(false)` below is one of those failures caught at the save rather than on a phone.

import { describe, expect, it } from "bun:test";
import { branded } from "./brand.ts";
import { ONBOARDING_CONTENT } from "./onboarding-content.ts";
import {
  DASH_PLACES, DEFAULT_ONBOARDING_CONTENT, ONBOARDING_INTERSTITIALS, ONBOARDING_PLACES, ONBOARDING_SCREENS,
  ONBOARDING_STEPS,
  KCAL_FLOOR, COUNTRY_CODES, countryFlag, countryFromRegion, countryLabel, countryOptions, resolveCountry,
  suggestionFirst, LANGS, type CountryCode,
  type CountrySignals,
  REPORTABLE_FIELDS, SCREEN_FIELDS, disabledScreens,
  FRENCH_TOAST_READING, WELCOME_IMAGE_KEYS, WELCOME_IMAGE_FILES, WELCOME_PLATES, welcomeImageIn, onboardingContentFor, screenForStep, usableContent, usableContentFor, validateOnboardingContent,
  medicalOptionValues,
  type OnboardingContent, type Profile,
} from "./index.ts";

it("keeps one admin medical list, sorted by localized label with none last", () => {
  const content = structuredClone(DEFAULT_ONBOARDING_CONTENT);
  const medical = content.screens.find((s) => s.id === "medical")!;
  medical.options!.med_migraine = { label: "Migraine" };
  expect(validateOnboardingContent(content).ok).toBe(true);
  expect(medicalOptionValues(content, "en")).toEqual([
    "lowsugar", "med_bp", "ldl", "med_iron", "med_joints", "kidneys", "med_migraine", "none",
  ]);
  medical.options!.bad = { label: "Bad" };
  expect(validateOnboardingContent(content).ok).toBe(false);
});

function profile(over: Partial<Profile> = {}): Profile {
  return {
    user_id: "u1", lang: "en", goal: null, sex: null, birth_year: null, height_cm: null,
    weight_kg: null, weight_measured_at: null, target_weight_kg: null, activity: null, pace: null,
    units: null, struggles: null, counted_before: null, barriers: null, situations: null, streak_goal_days: null, fiber_goal_g: null, sugar_goal_g: null, sodium_goal_mg: null, milestone_celebrations: true, streak_on_home: true, addback_burned: true, addback_rollover: true, meal_focus_offer: true, country: null,
    restrictions: [], medical_limitations: null, food_allergies: null, product_limitations: null,
    onboarded_at: null,
    ...over,
  };
}

/** A complete profile, one field short of done. */
const ANSWERED = profile({
  goal: "lose", sex: "male", birth_year: 1990, height_cm: 183, weight_kg: 93,
  target_weight_kg: 88, activity: "some", pace: "steady", country: "de",
});

const clone = (c: OnboardingContent): OnboardingContent => structuredClone(c);

describe("screens cover the steps", () => {
  it("collects every step in exactly one group", () => {
    const collected = ONBOARDING_SCREENS.flatMap((id) => [...SCREEN_FIELDS[id]]);
    expect([...collected].sort()).toEqual([...ONBOARDING_STEPS].sort());
    // No step in two groups — which would mean a question asked twice, and copy for it in two
    // places that can disagree.
    expect(new Set(collected).size).toBe(collected.length);
  });

  it("finds the group for every step", () => {
    for (const step of ONBOARDING_STEPS) {
      expect(ONBOARDING_SCREENS).toContain(screenForStep(step));
    }
  });

  it("keeps at most two entry fields in any group", () => {
    // Outlived the screens that needed it, and kept for the reason in the note on `SCREEN_FIELDS`:
    // a chat asks one thing at a time, and this is what stops the next person pairing three numbers
    // back into one form.
    for (const id of ONBOARDING_SCREENS) {
      expect(SCREEN_FIELDS[id].length, id).toBeLessThanOrEqual(2);
    }
  });

  it("asks the numbers before the goal weight that is checked against them", () => {
    // The wrong-direction check reads the current weight, and the BMR quick win needs sex, year and
    // height. Both are silently wrong if this order moves.
    const at = (s: string) => (ONBOARDING_STEPS as readonly string[]).indexOf(s);
    expect(at("weight_kg")).toBeLessThan(at("target_weight_kg"));
    for (const f of ["sex", "birth_year", "height_cm"]) {
      expect(at(f)).toBeLessThan(at("weight_kg"));
    }
  });
});

describe("the shipped copy", () => {
  it("validates", () => {
    const result = validateOnboardingContent(DEFAULT_ONBOARDING_CONTENT);
    // Printed, not just asserted: a failure here should say WHAT is wrong with the default.
    if (!result.ok) throw new Error(result.errors.join("\n"));
    expect(result.ok).toBe(true);
  });

  it("has a sentence for every question the app asks", () => {
    for (const screen of DEFAULT_ONBOARDING_CONTENT.screens) {
      for (const field of SCREEN_FIELDS[screen.id]) {
        expect(screen.asks[field]?.lines?.length, `${screen.id}.${field}`).toBeGreaterThan(0);
      }
    }
  });

  it("asks the units, and keeps the stored answer metric either way", () => {
    // The toggle changes the DISPLAY, never the stored numbers — height_cm stays centimetres.
    // The units question itself rides on the rulers, not on a screen of its own.
    expect(ONBOARDING_SCREENS as readonly string[]).not.toContain("units");
    expect(ONBOARDING_STEPS as readonly string[]).not.toContain("units");
  });

  it("labels every option the app can render", () => {
    for (const screen of DEFAULT_ONBOARDING_CONTENT.screens) {
      if (!screen.options) continue;
      for (const [key, o] of Object.entries(screen.options)) {
        expect(o.label.trim(), `${screen.id}.${key}`).not.toBe("");
      }
    }
  });

  it("offers 'other' as a sex, labelled in every shipped language", () => {
    // A third enum value the chips cannot render is a dead option. `screenOptionValues` supplies
    // the order; the content owes each a label, in every language.
    for (const lang of LANGS) {
      const sex = onboardingContentFor(lang).screens.find((s) => s.id === "sex")!;
      expect(sex.options?.other?.label.trim(), `sex.options.other (${lang})`).toBeTruthy();
    }
  });

  it("names no competitor, and promises nothing about billing", () => {
    // Scanned over the WHOLE of the content, not just the welcome: the "no card" claim used to sit
    // on the about screen's mascot line as well, and a rule that reads one screen is a rule that
    // moves the sentence to the next one. It survived the merge that introduced the paywall it
    // contradicted, asserted by four E2E flows the whole time — one of which shoots the App Store
    // screenshots.
    const words = JSON.stringify(DEFAULT_ONBOARDING_CONTENT).toLowerCase();

    // "No email" was a trust point here until issue #95, when sign-in started asking both
    // providers for the address. A promise the product no longer keeps is worse than no promise,
    // and this is the copy four E2E flows read — including the one that shoots the screenshots.
    expect(words).not.toContain("no email");
    for (const competitor of ["cal ai", "calai", "myfitnesspal", "noom", "yazio", "lose it"]) {
      expect(words).not.toContain(competitor);
    }
    // The three the paywall ruled out. Narrow on purpose: a checker that flagged every occurrence
    // of "card" would fail on a future screen that legitimately explains the price.
    for (const promise of [/\bno card\b/, /\bno trial\b/, /nothing to cancel/]) {
      expect(words).not.toMatch(promise);
    }
    // An unqualified "free" is the one claim DECISIONS.md rules out by name. design-notes.md allows
    // exactly two forms — "free to try" and "N days free" — so those are stripped before looking,
    // which is what keeps this enforceable rather than a comment somebody has to remember.
    const unqualified = words
      .replace(/\bfree to try\b/g, "")
      .replace(/\b(a week|\d+ days?) free\b/g, "")
      // A "free text" instruction is about a box, not a claim about a price.
      .replace(/\bfree text\b/g, "");
    expect(unqualified).not.toMatch(/\bfree\b/);
  });

  it("quotes the calorie floor the code actually enforces", () => {
    // A safety guarantee described in copy that the arithmetic does not implement is the worst
    // sentence this repo could ship.
    const floor = DEFAULT_ONBOARDING_CONTENT.building.floorTitle;
    expect(floor).toContain("{floor}");
    expect(Object.values(KCAL_FLOOR).every((v) => v > 0)).toBe(true);
  });
});

describe("validation refuses what would break the app", () => {
  const bad = (mutate: (c: OnboardingContent) => unknown) => {
    const result = validateOnboardingContent(mutate(clone(DEFAULT_ONBOARDING_CONTENT)));
    expect(result.ok).toBe(false);
    return result.ok ? [] : result.errors;
  };

  it("a welcome image that is no bundled key (ieat-app#2669)", () => {
    // Never a URL: the image is a key into the app's WELCOME_IMAGES registry, so an admin cannot
    // point the welcome at an upload. A key nobody bundled is refused the same way.
    for (const image of ["https://example.com/x.webp", "no-such-hero", 7, {}]) {
      const errors = bad((c) => { (c.welcome as { image?: unknown }).image = image; return c; });
      expect(errors.join(" ")).toContain("welcome.image");
    }
  });

  it("a welcome image that IS a bundled key is fine", () => {
    const c = clone(DEFAULT_ONBOARDING_CONTENT);
    c.welcome.image = WELCOME_IMAGE_KEYS[0];
    expect(validateOnboardingContent(c).ok).toBe(true);
  });

  it("a welcome plate is an uploaded photo's sha and its figures (#4321)", () => {
    const plate = { photo: "a".repeat(64), kcal: 420, proteinG: 18, carbsG: 40, fatG: 20 };
    const c = clone(DEFAULT_ONBOARDING_CONTENT);
    c.welcome.plate = plate;
    expect(validateOnboardingContent(c).ok).toBe(true);
    for (const wrong of [{ photo: "https://x/y.webp" }, { kcal: 0 }, { proteinG: -1 }, { carbsG: "40" }, { fatG: undefined }]) {
      const errors = bad((c) => { (c.welcome as { plate?: unknown }).plate = { ...plate, ...wrong }; return c; });
      expect(errors.join(" ")).toContain("welcome.plate");
    }
    expect(bad((c) => { (c.welcome as { plate?: unknown }).plate = "salmon"; return c; }).join(" ")).toContain("welcome.plate");
  });

  it("welcome plates are a plate per country, and nothing but countries (#4321)", () => {
    const plate = { photo: "a".repeat(64), kcal: 420, proteinG: 18, carbsG: 40, fatG: 20 };
    const c = clone(DEFAULT_ONBOARDING_CONTENT);
    c.welcome.plates = { de: plate, th: plate };
    expect(validateOnboardingContent(c).ok).toBe(true);
    for (const wrong of [{ other: plate }, { zz: plate }, { de: { ...plate, kcal: 0 } }, [plate]]) {
      const errors = bad((c) => { (c.welcome as { plates?: unknown }).plates = wrong; return c; });
      expect(errors.join(" ")).toContain("welcome.plates");
    }
  });

  it("a welcome line carrying a claim the scoped set does not cover (ieat-app#2669)", () => {
    // The welcome is the one block that runs the FULL claim set — the copy it shares a revision
    // with opts into the scoped list because its own legitimate answers are "Lose weight" and
    // "Diabetes". A stranger's first sentence has no such answer, so "lose weight fast" in a
    // welcome line is refused where the same words in a question's ask are not.
    const errors = bad((c) => { c.welcome.lines = ["Lose weight fast", "Your plan"]; return c; });
    expect(errors.join(" ")).toContain("welcome");
    // And the button is the same block.
    const cta = bad((c) => { c.welcome.cta = "Lose weight now"; return c; });
    expect(cta.join(" ")).toContain("welcome");
  });

  it("a missing screen", () => {
    const errors = bad((c) => {
      c.screens = c.screens.filter((s) => s.id !== "sex");
      return c;
    });
    expect(errors.join(" ")).toContain("sex");
  });

  it("a duplicated screen", () => {
    const errors = bad((c) => {
      c.screens = [...c.screens, c.screens[0]!];
      return c;
    });
    expect(errors.join(" ")).toContain("twice");
  });

  it("a question with nothing to ask it with", () => {
    // THE CHAT-SPECIFIC ONE. A missing ask is not a degraded screen — the conversation reaches a
    // field the target math needs and has no sentence to pose it with.
    const errors = bad((c) => {
      delete c.screens.find((s) => s.id === "weight")!.asks.weight_kg;
      return c;
    });
    expect(errors.join(" ")).toContain("weight_kg");
  });

  it("an empty ask", () => {
    bad((c) => {
      c.screens.find((s) => s.id === "goal")!.asks.goal!.lines = [];
      return c;
    });
    bad((c) => {
      c.screens.find((s) => s.id === "goal")!.asks.goal!.lines = ["   "];
      return c;
    });
  });

  it("an ask for a field this group does not collect", () => {
    const errors = bad((c) => {
      c.screens.find((s) => s.id === "goal")!.asks.weight_kg = { lines: ["How heavy?"] };
      return c;
    });
    expect(errors.join(" ")).toContain("weight_kg");
  });

  it("an option value outside the closed vocabulary", () => {
    const errors = bad((c) => {
      const goal = c.screens.find((s) => s.id === "goal")!;
      goal.options = { ...goal.options, sprint: { label: "Sprint" } };
      return c;
    });
    expect(errors.join(" ")).toContain("sprint");
  });

  it("a missing option label — the blank tappable chip", () => {
    const errors = bad((c) => {
      const activity = c.screens.find((s) => s.id === "activity")!;
      delete activity.options!.many;
      return c;
    });
    expect(errors.join(" ")).toContain("many");
  });

  it("a bubble long enough to clip on a small phone", () => {
    const errors = bad((c) => {
      c.screens[0]!.asks.goal!.lines = ["x".repeat(400)];
      return c;
    });
    expect(errors.join(" ")).toContain("characters");
  });

  it("a front door that is a wall", () => {
    bad((c) => {
      c.welcome.lines = ["one", "two", "three", "four", "five"];
      return c;
    });
    // An EMPTY welcome is allowed since ieat-app#2756 — the photo and the two doors carry the
    // screen; every optional line may hide.
    const ok = validateOnboardingContent(clone(DEFAULT_ONBOARDING_CONTENT));
    expect(ok.ok).toBe(true);
  });

  it("disabling a screen whose answer feeds the calorie target", () => {
    // THE ONE THAT MATTERS MOST. An admin who could switch off "activity" would be shipping a
    // target computed from a multiplier nobody chose, to every new user, silently.
    const errors = bad((c) => {
      c.screens.find((s) => s.id === "activity")!.enabled = false;
      return c;
    });
    expect(errors.join(" ")).toContain("calorie target");
  });

  it("a plan card with a hole in it", () => {
    bad((c) => {
      c.summary.kcalLabel = "";
      return c;
    });
    bad((c) => {
      c.building.floorBody = "";
      return c;
    });
  });

  it("an empty QUESTION line is refused, naming the line", () => {
    // `lines` may hide a subtitle — never the first line, which is the question itself (#2756).
    expect(bad((c) => {
      c.screens[0]!.asks.goal!.lines = [""];
      return c;
    }).join(" ")).toContain("lines[0]");
  });

  it("an empty button label is refused, naming the field", () => {
    expect(bad((c) => {
      c.welcome.cta = "";
      return c;
    }).join(" ")).toContain("welcome.cta");
  });

  it("a placeholder in any welcome word is refused — nothing fills it", () => {
    // The welcome's words take no fills, so a `{…}` an admin types renders as a literal brace on
    // the first screen a stranger reads.
    expect(bad((c) => { c.welcome.cta = "Start {now}"; return c; }).join(" ")).toContain("welcome.cta");
    expect(bad((c) => { c.welcome.signin = "I already have {one}"; return c; }).join(" ")).toContain("welcome.signin");
    expect(bad((c) => { c.welcome.lines = ["Hi {name}"]; return c; }).join(" ")).toContain("welcome.lines");
  });

  it("reports every problem at once, not the first", () => {
    const errors = bad((c) => {
      c.screens[0]!.asks.goal!.lines = [""];
      c.welcome.cta = "";
      return c;
    });
    expect(errors.length).toBeGreaterThan(1);
    expect(errors.join(" ")).toContain("lines[0]");
    expect(errors.join(" ")).toContain("welcome.cta");
  });

  it("junk", () => {
    expect(validateOnboardingContent(null).ok).toBe(false);
    expect(validateOnboardingContent("nope").ok).toBe(false);
    expect(validateOnboardingContent({ version: 1 }).ok).toBe(false);
    expect(validateOnboardingContent({ version: 0, screens: [], summary: {} }).ok).toBe(false);
  });
});

describe("the retired privacy promise cannot come back", () => {
  // Issue #95. Sign-in asks both providers for the address now, so "No email, no name." is false.
  // It is guarded on the WRITE, because an admin can type it back in, and on the READ, because a
  // host that saved it BEFORE the binary changed would otherwise serve it for ever — the stored
  // revision wins over the compiled default, and re-shipping the app does not touch it.
  const withWelcome = (lines: string[]) => {
    const c = clone(DEFAULT_ONBOARDING_CONTENT);
    c.welcome.lines = lines;
    return c;
  };

  it("refuses the write, naming the claim", () => {
    const out = validateOnboardingContent(withWelcome(["No email, no name.", "Ready?"]));
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.errors.join("\n")).toContain("retired-no-email");
  });

  it("refuses it anywhere in the revision, not only in the welcome", () => {
    const c = clone(DEFAULT_ONBOARDING_CONTENT);
    c.summary.capNote = "Estimates. We never ask for your email.";
    expect(validateOnboardingContent(c).ok).toBe(false);
  });

  it("falls back to the shipped welcome when a STORED revision still carries it", () => {
    // The half that repairs a host which saved the sentence before this shipped. Narrow on
    // purpose: the welcome block is swapped, and the admin's other copy survives.
    const stored = withWelcome(["No email, no name.", "Ready?"]);
    stored.summary.cta = "Admin's own words";

    const served = usableContent(stored);
    expect(served.welcome.lines).toEqual(DEFAULT_ONBOARDING_CONTENT.welcome.lines);
    expect(served.summary.cta).toBe("Admin's own words");
  });

  it("leaves the true sentences that replaced it alone", () => {
    // The rule matches the CLAIM, not the subject. These are what the product says now.
    const c = withWelcome(["We email you about your account.", "Your email address is erased with it."]);
    expect(validateOnboardingContent(c).ok).toBe(true);
  });
});

describe("the billing claims cannot be typed back in (ieat-app#2766)", () => {
  // #2757 moved `firstMeal.ask/afterAsk` ("One meal on me") and `signup.line` (the subscription)
  // into admin-editable content — before that, the free/trial/price rules were a test over the
  // COMPILED English only, so an admin or an experiment variant could write "Free forever" or
  // "Three meals on me" and nothing at the save refused it. The same rules the compiled copy is
  // held to now run on every stored revision and variant.
  const bad = (mutate: (c: OnboardingContent) => unknown) => {
    const result = validateOnboardingContent(mutate(clone(DEFAULT_ONBOARDING_CONTENT)));
    expect(result.ok).toBe(false);
    return result.ok ? [] : result.errors;
  };

  it("refuses a bigger free allowance — 'Three meals on me' is not 'One meal on me'", () => {
    const errors = bad((c) => {
      c.firstMeal.ask = "Three meals on me. Photo, or just tell me?";
      return c;
    });
    expect(errors.join("\n")).toContain("free-meals");
    // The shipped promise is ONE, and stays allowed — word or digit.
    const c = clone(DEFAULT_ONBOARDING_CONTENT);
    c.firstMeal.ask = "1 meal on me. Photo, or just tell me?";
    expect(validateOnboardingContent(c).ok).toBe(true);
  });

  it("refuses 'Free forever' and 'free trial' — 'free' qualifies or it does not appear", () => {
    expect(bad((c) => { c.firstMeal.afterAsk = "Free forever, for every meal."; return c; })
      .join("\n")).toContain("unqualified-free");
    expect(bad((c) => { c.signup.line = "Start your free trial today."; return c; })
      .join("\n")).toContain("unqualified-free");
    // The three forms DECISIONS.md allows pass: "free to try", "N days free", "free text".
    const c = clone(DEFAULT_ONBOARDING_CONTENT);
    c.signup.line = "It is free to try — 3 days free, then the subscription.";
    c.firstMeal.tell = "Tell me what you ate — free text or a photo.";
    expect(validateOnboardingContent(c).ok).toBe(true);
  });

  it("refuses the promises the paywall retired — the card, the trial, the cancelling", () => {
    expect(bad((c) => { c.summary.capNote = "Estimates. No card needed."; return c; })
      .join("\n")).toContain("billing-promise");
    expect(bad((c) => { c.signup.line = "No trial, no fuss — join"; return c; })
      .join("\n")).toContain("billing-promise");
    expect(bad((c) => { c.health.body = "Nothing to cancel later."; return c; })
      .join("\n")).toContain("billing-promise");
  });

  it("refuses a named competitor and a quoted price", () => {
    expect(bad((c) => { c.health.body = "Sent here from MyFitnessPal?"; return c; })
      .join("\n")).toContain("competitor");
    expect(bad((c) => { c.signup.line = "Only $4.99 a month."; return c; })
      .join("\n")).toContain("price");
    // The continental shape too — the figure first, the symbol after.
    expect(bad((c) => { c.signup.line = "Nur 9,99 € im Monat."; return c; })
      .join("\n")).toContain("price");
  });

  it("reads an experiment variant's lines, not only the block's own", () => {
    const errors = bad((c) => {
      const goal = c.screens.find((s) => s.id === "goal")!;
      goal.asks.goal!.variants = { now: ["Free forever — which fits you?"] };
      return c;
    });
    expect(errors.join("\n")).toContain("unqualified-free");
  });

  it("reads the welcome through the same list, on top of its full set", () => {
    const errors = bad((c) => { c.welcome.lines = ["Free forever.", "Ready?"]; return c; });
    expect(errors.join("\n")).toContain("unqualified-free");
  });
});

describe("validation allows what an admin is meant to do", () => {
  const good = (mutate: (c: OnboardingContent) => OnboardingContent) => {
    const result = validateOnboardingContent(mutate(clone(DEFAULT_ONBOARDING_CONTENT)));
    if (!result.ok) throw new Error(result.errors.join("\n"));
    return result.content;
  };

  it("rewriting every word", () => {
    const c = good((x) => {
      for (const s of x.screens) {
        for (const a of Object.values(s.asks)) a.lines = ["Rewritten"];
        if (s.options) for (const o of Object.values(s.options)) o.label = "New label";
      }
      x.welcome.lines = ["A whole new opening"];
      return x;
    });
    expect(c.screens[0]!.asks.goal!.lines).toEqual(["Rewritten"]);
  });

  it("splitting one question into two bubbles", () => {
    const c = good((x) => {
      x.screens.find((s) => s.id === "goal")!.asks.goal!.lines = ["First.", "Second?"];
      return x;
    });
    expect(c.screens.find((s) => s.id === "goal")!.asks.goal!.lines).toHaveLength(2);
  });

  it("switching off the one optional screen", () => {
    const c = good((x) => {
      x.screens.find((s) => s.id === "country")!.enabled = false;
      return x;
    });
    expect(disabledScreens(c)).toEqual(["country"]);
  });

  it("dropping an optional hint", () => {
    good((x) => {
      delete x.screens.find((s) => s.id === "activity")!.options!.some!.hint;
      return x;
    });
  });

  it("hiding every optional line, one empty string at a time (#2756)", () => {
    // The welcome needs no words at all — the photo and the two doors carry the screen.
    good((x) => {
      x.welcome.lines = [];
      return x;
    });
    good((x) => {
      x.welcome.lines = ["", "Still a welcome."];
      return x;
    });
    // A subtitle after the question may hide; the question may not.
    good((x) => {
      x.screens.find((s) => s.id === "goal")!.asks.goal!.lines = ["Which fits you?", ""];
      return x;
    });
    good((x) => {
      x.screens.find((s) => s.id === "age")!.asks.birth_year!.placeholder = "";
      return x;
    });
    good((x) => {
      x.screens.find((s) => s.id === "activity")!.options!.some!.hint = "";
      return x;
    });
  });
});

describe("the blocks around the questions (ieat-app#2757)", () => {
  const bad = (mutate: (c: OnboardingContent) => unknown) => {
    const result = validateOnboardingContent(mutate(clone(DEFAULT_ONBOARDING_CONTENT)));
    expect(result.ok).toBe(false);
    return result.ok ? [] : result.errors;
  };
  const good = (mutate: (c: OnboardingContent) => OnboardingContent) => {
    const result = validateOnboardingContent(mutate(clone(DEFAULT_ONBOARDING_CONTENT)));
    if (!result.ok) throw new Error(result.errors.join("\n"));
    return result.content;
  };
  it("refuses a missing or emptied required ui word", () => {
    expect(bad((c) => { delete (c as { ui?: unknown }).ui; return c; }).join(" ")).toContain("ui is required");
    expect(bad((c) => { c.ui.continueLabel = ""; return c; }).join(" ")).toContain("ui.continueLabel");
    expect(bad((c) => { c.ui.stepper.more = ""; return c; }).join(" ")).toContain("ui.stepper.more");
    expect(bad((c) => { c.ui.units.yearsCount.other = ""; return c; }).join(" ")).toContain("yearsCount.other");
  });

  it("lets the hideable beats lines be empty, never the required tables", () => {
    good((c) => { c.beats.ageWhy = ""; c.beats.echo.rest = ""; c.beats.echo.days = ""; return c; });
    expect(bad((c) => { c.beats.baseline.title = ""; return c; }).join(" ")).toContain("beats.baseline.title");
    expect(bad((c) => { c.beats.prelim.eat = ""; return c; }).join(" ")).toContain("beats.prelim.eat");
    expect(bad((c) => { delete (c as { beats?: unknown }).beats; return c; }).join(" ")).toContain("beats is required");
  });

  it("refuses a plural category that is not one, and keys nobody reads", () => {
    expect(bad((c) => { (c.ui.units.yearsCount as unknown as Record<string, unknown>).singular = "{n} year"; return c; }).join(" "))
      .toContain("yearsCount.singular");
    expect(bad((c) => { (c.ui as unknown as Record<string, unknown>).bogus = "x"; return c; }).join(" ")).toContain("ui.bogus");
    expect(bad((c) => { (c.ui.units as unknown as Record<string, unknown>).bogus = "x"; return c; }).join(" ")).toContain("ui.units.bogus");
    expect(bad((c) => { (c.beats as unknown as Record<string, unknown>).bogus = "x"; return c; }).join(" ")).toContain("beats.bogus");
    expect(bad((c) => { (c.beats.echo as unknown as Record<string, unknown>).bogus = "x"; return c; }).join(" ")).toContain("beats.echo.bogus");
  });

  it("refuses a template that drops the number code fills, and one that invents a placeholder", () => {
    expect(bad((c) => { c.ui.units.yearsCount.other = "years"; return c; }).join(" ")).toContain("{n}");
    expect(bad((c) => { c.beats.prelim.gap = "your pace"; return c; }).join(" ")).toContain("{delta}");
    expect(bad((c) => { c.beats.prelim.keepTitle = "you burn"; return c; }).join(" ")).toContain("{burn}");
    expect(bad((c) => { c.beats.echo.rest = "{bogus}"; return c; }).join(" ")).toContain("{bogus}");
    expect(bad((c) => { c.ui.continueLabel = "Go {now}"; return c; }).join(" ")).toContain("{now}");
  });

  it("refuses a missing or emptied target marker or suggestion, and a pace line that drops its figure", () => {
    expect(bad((c) => { delete (c as { target?: unknown }).target; return c; }).join(" ")).toContain("target is required");
    expect(bad((c) => { c.target.markers.now = ""; return c; }).join(" ")).toContain("target.markers.now");
    expect(bad((c) => { c.target.suggestion.down = ""; return c; }).join(" ")).toContain("target.suggestion.down");
    expect(bad((c) => { c.target.markers.now = "now"; return c; }).join(" ")).toContain("{weight}");
    expect(bad((c) => { c.pace.rate = "fast"; return c; }).join(" ")).toContain("{rate}");
    expect(bad((c) => { c.pace.result = "{target} soon"; return c; }).join(" ")).toContain("{month}");
    expect(bad((c) => { c.pace.echo = "{bogus}"; return c; }).join(" ")).toContain("{bogus}");
    expect(bad((c) => { c.target.suggestion.up = "try {wish}"; return c; }).join(" ")).toContain("{wish}");
  });

  it("lets the pace echo hide, never the required pace lines", () => {
    good((c) => { c.pace.echo = ""; return c; });
    expect(bad((c) => { c.pace.rateSuffix = ""; return c; }).join(" ")).toContain("pace.rateSuffix");
    expect(bad((c) => { delete (c as { pace?: unknown }).pace; return c; }).join(" ")).toContain("pace is required");
  });

  it("refuses target/pace keys nobody reads", () => {
    expect(bad((c) => { (c.target as unknown as Record<string, unknown>).bogus = "x"; return c; }).join(" ")).toContain("target.bogus");
    expect(bad((c) => { (c.target.markers as unknown as Record<string, unknown>).bogus = "x"; return c; }).join(" ")).toContain("target.markers.bogus");
    expect(bad((c) => { (c.pace as unknown as Record<string, unknown>).capMarker = "x"; return c; }).join(" ")).toContain("pace.capMarker");
  });

  it("refuses a plan line that drops its figure, a missing plan block, and a suggestion without {pct}", () => {
    expect(bad((c) => { delete (c as { plan?: unknown }).plan; return c; }).join(" ")).toContain("plan is required");
    expect(bad((c) => { c.plan.goal.lose = "Goal: lose"; return c; }).join(" ")).toContain("{kg}");
    expect(bad((c) => { c.plan.goal.lose = "Goal: lose {kg}"; return c; }).join(" ")).toContain("{month}");
    expect(bad((c) => { c.plan.first.step = "Photograph your next meal."; return c; }).join(" ")).toContain("{kcal}");
    expect(bad((c) => { c.plan.chart.estimateAria = "{from} to {to}"; return c; }).join(" ")).toContain("{month}");
    expect(bad((c) => { c.target.suggestion.down = "I suggest {weight}"; return c; }).join(" ")).toContain("{pct}");
    expect(bad((c) => { (c.plan.info as unknown as Record<string, unknown>).bogus = "x"; return c; }).join(" ")).toContain("plan.info.bogus");
  });

  it("lets the plan's change-anytime line hide, never the titles", () => {
    good((c) => { c.plan.changeAnytime = ""; return c; });
    expect(bad((c) => { c.plan.weightTitle = ""; return c; }).join(" ")).toContain("plan.weightTitle");
    expect(bad((c) => { c.plan.info.activity = ""; return c; }).join(" ")).toContain("plan.info.activity");
  });

  it("refuses a missing or emptied signup, health, live-activity and first-meal block (area d)", () => {
    for (const k of ["signup", "health", "liveActivity", "firstMeal"]) {
      expect(bad((c) => { delete (c as unknown as Record<string, unknown>)[k]; return c; }).join(" ")).toContain(`${k} is required`);
    }
    expect(bad((c) => { c.signup.heading = ""; return c; }).join(" ")).toContain("signup.heading");
    expect(bad((c) => { c.health.body = " "; return c; }).join(" ")).toContain("health.body");
    expect(bad((c) => { c.liveActivity.titles[1] = ""; return c; }).join(" ")).toContain("liveActivity.titles[1]");
    expect(bad((c) => { c.firstMeal.afterAsk = ""; return c; }).join(" ")).toContain("firstMeal.afterAsk");
    expect(bad((c) => { (c.firstMeal as unknown as Record<string, unknown>).bogus = "x"; return c; }).join(" ")).toContain("firstMeal.bogus");
  });

  it("refuses a refusals block that is missing, emptied or drops its figure (area e)", () => {
    expect(bad((c) => { delete (c as unknown as Record<string, unknown>).refusals; return c; }).join(" ")).toContain("refusals is required");
    expect(bad((c) => { c.refusals.invalid.age = ""; return c; }).join(" ")).toContain("refusals.invalid.age");
    expect(bad((c) => { c.refusals.ambiguousAge.line = "Send all four digits."; return c; }).join(" ")).toContain("{year}");
    expect(bad((c) => { c.refusals.ambiguousAge.confirm = "I'm older"; return c; }).join(" ")).toContain("{age}");
    expect(bad((c) => { c.refusals.direction.gain = "That is not a gain {weight}"; return c; }).join(" ")).toContain("{target}");
    expect(bad((c) => { c.refusals.direction.below = "A number below"; return c; }).join(" ")).toContain("{weight}");
    expect(bad((c) => { c.refusals.switched.gain = "Switched {kg}"; return c; }).join(" ")).toContain("{kg}");
    expect(bad((c) => { (c.refusals.direction as unknown as Record<string, unknown>).bogus = "x"; return c; }).join(" ")).toContain("refusals.direction.bogus");
  });

  it("keeps a stored pre-v28 revision's own blocks and fills refusals from this binary's language", () => {
    const stored = clone(onboardingContentFor("de"));
    stored.version = 27;
    delete (stored as unknown as Record<string, unknown>).refusals;
    stored.summary.cta = "Admin's own German words";
    const served = usableContentFor("de", { de: stored });
    expect(served.refusals).toEqual(onboardingContentFor("de").refusals);
    expect(served.summary.cta).toBe("Admin's own German words");
    expect(served.version).toBe(27);
  });

  it("keeps a stored pre-v27 revision's own blocks and fills the area (d) blocks from this binary's language", () => {
    const stored = clone(onboardingContentFor("de"));
    stored.version = 26;
    for (const k of ["signup", "health", "liveActivity", "firstMeal"]) delete (stored as unknown as Record<string, unknown>)[k];
    stored.summary.cta = "Admin's own German words";
    const served = branded(usableContentFor("de", { de: stored }));
    const own = onboardingContentFor("de");
    expect([served.signup, served.health, served.liveActivity, served.firstMeal])
      .toEqual([own.signup, own.health, own.liveActivity, own.firstMeal]);
    expect(served.summary.cta).toBe("Admin's own German words");
    expect(served.version).toBe(26);
  });

  it("keeps a stored pre-v26 revision's own blocks and fills plan from this binary's language", () => {
    const stored = clone(onboardingContentFor("de"));
    stored.version = 25;
    delete (stored as { plan?: unknown }).plan;
    stored.summary.cta = "Admin's own German words";
    const served = branded(usableContentFor("de", { de: stored }));
    expect(served.plan).toEqual(onboardingContentFor("de").plan);
    expect(served.summary.cta).toBe("Admin's own German words");
    expect(served.version).toBe(25);
  });

  it("keeps a stored pre-v25 revision's own blocks and fills target/pace from this binary's language", () => {
    const stored = clone(onboardingContentFor("de"));
    stored.version = 24;
    delete (stored as { target?: unknown }).target;
    delete (stored as { pace?: unknown }).pace;
    stored.summary.cta = "Admin's own German words";
    const served = usableContentFor("de", { de: stored });
    expect(served.target).toEqual(onboardingContentFor("de").target);
    expect(served.pace).toEqual(onboardingContentFor("de").pace);
    expect(served.summary.cta).toBe("Admin's own German words");
    expect(served.version).toBe(24);
  });

  it("keeps a stored pre-v24 revision's own blocks and fills ui/beats from this binary's language", () => {
    const stored = clone(onboardingContentFor("de"));
    stored.version = 20;
    delete (stored as { ui?: unknown }).ui;
    delete (stored as { beats?: unknown }).beats;
    stored.summary.cta = "Admin's own German words";
    const served = usableContentFor("de", { de: stored });
    expect(served.ui).toEqual(onboardingContentFor("de").ui);
    expect(served.beats).toEqual(onboardingContentFor("de").beats);
    expect(served.summary.cta).toBe("Admin's own German words");
    expect(served.version).toBe(20);
  });

  it("falls the ui block back when a stored revision emptied a required key", () => {
    const stored = clone(DEFAULT_ONBOARDING_CONTENT);
    stored.ui.continueLabel = "";
    stored.ui.idlePlaceholder = "Admin's own";
    const served = usableContent(stored);
    expect(served.ui).toEqual(DEFAULT_ONBOARDING_CONTENT.ui);
  });
});

describe("content from a server this binary does not match", () => {
  // The whole point of fetching copy at runtime is that the two sides drift. A shipped app outlives
  // the server it was built against, so BOTH directions of drift are normal operation rather than
  // edge cases — and one of them already turned onboarding into a blank screen on a simulator.

  it("keeps a revision that carries a screen from a newer server", () => {
    const future = clone(DEFAULT_ONBOARDING_CONTENT);
    future.version = 99;
    future.screens.push({ id: "sleep" as never, asks: { hours: { lines: ["New question."] } } });
    // The extra screen is carried but never asked: the app walks `CHAT_PROMPTS`, which is compiled
    // in, so an id it has no field for cannot reach a renderer at all.
    expect(usableContent(future).version).toBe(99);
  });

  it("falls back entirely when a question this binary asks has no words", () => {
    const old = clone(DEFAULT_ONBOARDING_CONTENT);
    delete old.screens.find((s) => s.id === "pace")!.asks.pace;
    // Not "use it minus the missing ask" — that would be a conversation that stops dead on a field
    // the calorie target is computed from.
    expect(usableContent(old)).toBe(DEFAULT_ONBOARDING_CONTENT);
  });

  it("falls back entirely when a screen this binary needs is missing", () => {
    const old = clone(DEFAULT_ONBOARDING_CONTENT);
    old.screens = old.screens.filter((s) => s.id !== "target");
    expect(usableContent(old)).toBe(DEFAULT_ONBOARDING_CONTENT);
  });

  it("falls back on anything that is not content at all", () => {
    for (const junk of [null, undefined, 7, "{}", {}, { version: 1 }, { version: "x", screens: [], summary: {} }]) {
      expect(usableContent(junk)).toBe(DEFAULT_ONBOARDING_CONTENT);
    }
  });

  it("fills a cosmetic block that predates this binary, block by block", () => {
    // An interstitial asks nothing, so a revision missing one cannot produce a flow that skips a
    // question — charging the admin every word they edited would be a penalty with no defect.
    const old = clone(DEFAULT_ONBOARDING_CONTENT);
    old.version = 12;
    old.screens.find((s) => s.id === "goal")!.asks.goal!.lines = ["Edited"];
    delete (old as Partial<OnboardingContent>).summary;
    const used = usableContent(old);
    expect(used.version).toBe(12);
    expect(used.screens.find((s) => s.id === "goal")!.asks.goal!.lines).toEqual(["Edited"]);
    expect(used.summary).toBe(DEFAULT_ONBOARDING_CONTENT.summary);
  });

  it("keeps content that covers every question, whatever else it carries", () => {
    const fine = clone(DEFAULT_ONBOARDING_CONTENT);
    fine.version = 12;
    expect(usableContent(fine).version).toBe(12);
  });

  it("serves a stored welcome that hides every line (#2756)", () => {
    // The read-side mirror of the write rule: an admin's empty `lines` is a deliberate hide, not
    // a defect to repair with the fallback.
    const stored = clone(DEFAULT_ONBOARDING_CONTENT);
    stored.welcome.lines = [];
    stored.welcome.cta = "Admin's own button";
    const served = usableContent(stored);
    expect(served.welcome.lines).toEqual([]);
    expect(served.welcome.cta).toBe("Admin's own button");
  });

  it("serves a hidden subtitle, and retires a revision whose QUESTION is empty", () => {
    const stored = clone(DEFAULT_ONBOARDING_CONTENT);
    stored.screens[0]!.asks.goal!.lines = ["Which fits you?", ""];
    expect(usableContent(stored).screens[0]!.asks.goal!.lines).toEqual(["Which fits you?", ""]);
    stored.screens[0]!.asks.goal!.lines = ["", "Which fits you?"];
    expect(usableContent(stored)).toBe(DEFAULT_ONBOARDING_CONTENT);
  });
});

describe("the interstitials", () => {
  // None of these collects a profile field, so they stay out of ONBOARDING_SCREENS and
  // SCREEN_FIELDS — which is what keeps the three-layer boundary the same shape it was before they
  // existed. `struggles` is a question to the USER; nothing it collects reaches `explainTargets`.

  it("are not screens", () => {
    for (const id of ONBOARDING_INTERSTITIALS) {
      expect(ONBOARDING_SCREENS as readonly string[]).not.toContain(id);
    }
  });

  it("are places", () => {
    for (const place of ONBOARDING_INTERSTITIALS) expect(ONBOARDING_PLACES).toContain(place);
    for (const id of ONBOARDING_SCREENS) expect(ONBOARDING_PLACES).toContain(id);
  });

  it("no longer counts the three questions that had no reader", () => {
    // Cut on 2026-08-26: why now, the hardest moment, eating out. A place that is still counted is
    // a funnel row for a beat nobody meets, which reads as a cliff rather than as an absence.
    for (const gone of ["why", "moment", "eatout"]) {
      expect(ONBOARDING_PLACES as readonly string[]).not.toContain(gone);
      expect(ONBOARDING_INTERSTITIALS as readonly string[]).not.toContain(gone);
    }
  });

  it("are counted in the order a person meets them", () => {
    const at = (s: string) => (ONBOARDING_PLACES as readonly string[]).indexOf(s);
    expect(at("welcome")).toBe(0);
    expect(at("goal")).toBeLessThan(at("sex"));
    expect(at("weight")).toBeLessThan(at("activity"));
    expect(at("activity")).toBeLessThan(at("target"));
    expect(at("target")).toBeLessThan(at("pace"));
    // The two beats sit inside the questions: the BMI card after the activity, the mid-journey
    // plan after the pace — both read answers already given and write nothing.
    expect(at("activity")).toBeLessThan(at("baseline"));
    expect(at("baseline")).toBeLessThan(at("target"));
    expect(at("pace")).toBeLessThan(at("prelim"));
    expect(at("prelim")).toBeLessThan(at("counted"));
    // The three value beats (#4021): snap after counted, made for you after the situation, the
    // example meal after the last question and before the plan.
    expect(at("counted")).toBeLessThan(at("snap"));
    expect(at("snap")).toBeLessThan(at("barrier"));
    expect(at("barrier")).toBeLessThan(at("situation"));
    expect(at("situation")).toBeLessThan(at("made_for_you"));
    expect(at("made_for_you")).toBeLessThan(at("diet"));
    expect(at("diet")).toBeLessThan(at("medical"));
    expect(at("medical")).toBeLessThan(at("example"));
    expect(at("example")).toBeLessThan(at("summary"));
    // The plans sheet lands straight after the plan. `signup` keeps its historical funnel row
    // between it and the country for old builds' events; no current walk emits it.
    expect(at("summary")).toBeLessThan(at("paywall"));
    expect(at("paywall")).toBeLessThan(at("signup"));
    expect(at("signup")).toBeLessThan(at("country"));
    // #3878: the friend's link is applied silently at the country. The walk asks nothing for it,
    // and the funnel no longer prices a referral step.
    expect(at("country")).toBeLessThan(at("health"));
    expect(ONBOARDING_PLACES as readonly string[]).not.toContain("referral");
    expect(ONBOARDING_INTERSTITIALS as readonly string[]).not.toContain("referral");
    expect(ONBOARDING_INTERSTITIALS as readonly string[]).toContain("paywall");
  });
});

describe("referral onboarding content (#3878)", () => {
  it("ships no referral block in any language — the step it worded is gone", () => {
    for (const content of Object.values(ONBOARDING_CONTENT)) {
      expect((content as unknown as Record<string, unknown>).referral).toBeUndefined();
    }
  });
});

describe("the analytics vocabulary", () => {
  it("reports enumerated fields only", () => {
    // Never a weight, a height, a year of birth or free text: these are answers to a health
    // questionnaire about an identified person, and analytics rows outlive the account. The
    // enumerable picks — the counted/barrier/situation picks, diet and medical, whose v2 lists
    // are tamer than the retired eight — travel as tag lists the way `restrictions` always did.
    // `paywall` is in the list too: its result is a fixed three-word vocabulary, not an answer.
    for (const f of REPORTABLE_FIELDS) {
      expect(["goal", "sex", "activity", "pace", "counted_before", "barriers", "situations", "streak_goal_days", "diet", "medical", "country", "paywall"]).toContain(f);
    }
    for (const f of ["weight_kg", "height_cm", "birth_year", "target_weight_kg"]) {
      expect(REPORTABLE_FIELDS as readonly string[]).not.toContain(f);
    }
  });
});

describe("the country the phone already knows", () => {
  it("maps an ISO region onto its code", () => {
    expect(countryFromRegion("DE")).toBe("de");
    expect(countryFromRegion("gb")).toBe("gb");
    expect(countryFromRegion("BR")).toBe("br");
    expect(countryFromRegion("hr")).toBe("hr");
  });

  it("answers 'other' for a region ISO does not assign, and for none at all", () => {
    expect(countryFromRegion("AR")).toBe("ar");
    expect(countryFromRegion("RS")).toBe("rs");
    expect(countryFromRegion("zz")).toBe("other");
    expect(countryFromRegion(null)).toBe("other");
    expect(countryFromRegion(undefined)).toBe("other");
    expect(countryFromRegion("")).toBe("other");
  });

  it("only ever answers with a code the profile accepts", () => {
    for (const r of ["DE", "gb", "us", "RU", "zz", "", null]) {
      expect(COUNTRY_CODES as readonly string[]).toContain(countryFromRegion(r));
    }
  });
});

describe("resolving the country, and deciding whether to ask", () => {
  it("takes an ISO region and does not ask", () => {
    expect(resolveCountry({ regions: ["DE"] })).toEqual({ country: "de", ask: false });
    // Every locale the phone lists, not only the first: an expat's second locale is the one that
    // knows where they are. This is the c91f16b7 case — a US App Store region on a phone whose
    // other locale is German (#359).
    expect(resolveCountry({ regions: [null, "zz", "gb"] })).toEqual({ country: "gb", ask: false });
  });

  it("asks when nothing answers, and suggests nothing", () => {
    expect(resolveCountry({})).toEqual({ country: "other", ask: true });
    // Argentina and Egypt are ISO regions now, so the first one answers outright; `other` is
    // what an unknown or absent region leaves.
    expect(resolveCountry({ regions: ["AR", "EG"] })).toEqual({ country: "ar", ask: false });
    expect(resolveCountry({ regions: ["zz"] })).toEqual({ country: "other", ask: true });
  });

  it("preselects the country a device region already names", () => {
    // ieat-app#3145: pt-BR is the second-largest onboarding cohort, and Brazil resolved to `other`
    // while the list lacked it — the question asked and offered them nowhere. The fix is every
    // shipped language's home, and an ISO region answers the question outright.
    expect(resolveCountry({ regions: ["BR"] })).toEqual({ country: "br", ask: false });
    expect(resolveCountry({ regions: ["HR"] })).toEqual({ country: "hr", ask: false });
    expect(resolveCountry({ regions: ["JP"] })).toEqual({ country: "jp", ask: false });
    expect(resolveCountry({ regions: ["IN"] })).toEqual({ country: "in", ask: false });
    expect(resolveCountry({ regions: ["TW"] })).toEqual({ country: "tw", ask: false });
    // The tag's region half is a region like any other: "pt-BR" seeds Brazil, still as a hint.
    expect(resolveCountry({ languages: ["pt-BR"] })).toEqual({ country: "br", ask: true });
    expect(resolveCountry({ languages: ["hr"] })).toEqual({ country: "hr", ask: true });
  });

  it("suggests from the language, and still asks", () => {
    // A language is a hint, never an answer: it says which supermarket they might know, not which
    // one they are standing in. So it seeds the question rather than skipping it.
    expect(resolveCountry({ languages: ["de"] })).toEqual({ country: "de", ask: true });
    expect(resolveCountry({ languages: ["vi"] })).toEqual({ country: "vn", ask: true });
    // A tag carries its own region, and that half is a region like any other.
    expect(resolveCountry({ languages: ["ru-RU"] })).toEqual({ country: "ru", ask: true });
    expect(resolveCountry({ languages: ["pt-PT"] })).toEqual({ country: "pt", ask: true });
    // A script subtag names the market a bare language cannot: "zh-Hans" is China, "zh-Hant" is
    // Taiwan, where a bare "zh" is the same coin flip "en" is.
    expect(resolveCountry({ languages: ["zh-Hans"] })).toEqual({ country: "cn", ask: true });
    expect(resolveCountry({ languages: ["zh-Hant"] })).toEqual({ country: "tw", ask: true });
    expect(resolveCountry({ languages: ["zh"] })).toEqual({ country: "other", ask: true });
    // A region subtag is a region like any other now that the list is the whole ISO set:
    // "es-SV" is El Salvador, not Sweden — only a four-letter subtag carries a script.
    expect(resolveCountry({ languages: ["es-SV"] })).toEqual({ country: "sv", ask: true });
    expect(resolveCountry({ languages: ["es-PA"] })).toEqual({ country: "pa", ask: true });
    // `uk` is the TLD spelling, not the ISO code; the standard's own code is `gb`.
    expect(resolveCountry({ languages: ["en-UK"] })).toEqual({ country: "other", ask: true });
    // English cannot tell gb from us, so it suggests neither — and Spanish is the same shape now
    // that Spain and Mexico are both large ISO markets. A coin flip offered first is not a suggestion.
    expect(resolveCountry({ languages: ["en"] })).toEqual({ country: "other", ask: true });
    expect(resolveCountry({ languages: ["es"] })).toEqual({ country: "other", ask: true });
  });

  it("suggests from the email's own country, and still asks", () => {
    expect(resolveCountry({ email: "someone@gmx.de" })).toEqual({ country: "de", ask: true });
    // A country-coded TLD is a region code, so a country joins the list and this starts reading
    // it in the same commit — there is no second table to remember.
    expect(resolveCountry({ email: "SOMEONE@Mail.RU" })).toEqual({ country: "ru", ask: true });
    expect(resolveCountry({ email: "quelquun@orange.fr" })).toEqual({ country: "fr", ask: true });
    expect(resolveCountry({ email: "seseorang@telkom.id" })).toEqual({ country: "id", ask: true });
    expect(resolveCountry({ email: "someone@bbc.co.uk" })).toEqual({ country: "gb", ask: true });
    // The addresses most people actually have say nothing, and neither does Apple's relay.
    expect(resolveCountry({ email: "someone@gmail.com" })).toEqual({ country: "other", ask: true });
    // Generic-use ccTLDs are not a country hint: most `.io`, `.me`, `.ai`, `.co`, `.tv` and `.am`
    // registrations are products, people or media outside those territories.
    for (const tld of ["ac", "ai", "am", "bz", "cc", "cf", "co", "cx", "fm", "ga", "gg", "gq", "io", "is", "la", "ly", "me", "ml", "nu", "pw", "sh", "so", "st", "tk", "to", "tv", "vc", "ws"]) {
      expect(resolveCountry({ email: `someone@example.${tld}` })).toEqual({ country: "other", ask: true });
    }
    expect(resolveCountry({ email: "x@privaterelay.appleid.com" })).toEqual({ country: "other", ask: true });
    expect(resolveCountry({ email: "not an address" })).toEqual({ country: "other", ask: true });
    expect(resolveCountry({ email: null })).toEqual({ country: "other", ask: true });
  });

  it("prefers the region to every hint, and the language to the email", () => {
    expect(resolveCountry({ regions: ["US"], languages: ["de"], email: "a@b.ru" }))
      .toEqual({ country: "us", ask: false });
    expect(resolveCountry({ languages: ["de"], email: "a@b.ru" }))
      .toEqual({ country: "de", ask: true });
  });

  it("only ever answers with a code the profile accepts", () => {
    const cases: CountrySignals[] = [
      {}, { regions: ["zz"] }, { languages: ["xx"] }, { email: "a@b.zz" },
      { email: "@" }, { regions: [undefined], languages: [null], email: "" },
    ];
    for (const c of cases) expect(COUNTRY_CODES as readonly string[]).toContain(resolveCountry(c).country);
  });
});

describe("the suggested answer, offered first", () => {
  it("moves the suggestion to the front and keeps everything else in order", () => {
    expect(suggestionFirst(COUNTRY_CODES, "us")).toEqual([
      "us", ...COUNTRY_CODES.filter((c) => c !== "us"),
    ]);
    // On the list the reader actually sees, which is sorted by name and not by code.
    expect(suggestionFirst(countryOptions("de"), "vn")[0]).toBe("vn");
  });

  it("changes nothing when there is no suggestion, or it is the sentinel", () => {
    expect(suggestionFirst(COUNTRY_CODES, null)).toEqual([...COUNTRY_CODES]);
    // "Somewhere else" promoted to the top is a suggestion to give up, and it is already the
    // value we are trying to get away from.
    expect(suggestionFirst(COUNTRY_CODES, "other")).toEqual([...COUNTRY_CODES]);
    expect(suggestionFirst(COUNTRY_CODES, "zz")).toEqual([...COUNTRY_CODES]);
  });
});

// ── The ISO list, against the languages the app speaks ─────────────────────────────────────

describe("the countries the question offers", () => {
  // THE DEFECT THIS PINS. The list was `de | gb | us | other` while the product shipped in eight
  // languages. A Vietnamese or Indonesian speaker was guaranteed to be asked the question — no
  // region in the list could answer it for them — and guaranteed to answer "Somewhere else", to a
  // question whose own words are "so I know your supermarket, not somebody else's". Asking
  // somebody where they shop and offering them nowhere is worse than not asking.

  /**
   * Where a speaker of each language is most likely to be standing. Every entry is an ISO
   * market, never `other` — the list's job is that no shipped language's home is a place it has
   * not tuned for (#3145's second wave: the same defect as pt-BR, for every cohort at once).
   *
   * The expectation lives HERE rather than in `onboarding.ts` because it is the specification:
   * the list may grow past it and must never shrink below it. Adding a language to `LANGS` with
   * no market fails this by name; so does dropping a country a language's entry names.
   */
  const HOME: Record<(typeof LANGS)[number], CountryCode> = {
    en: "gb", fr: "fr", de: "de", it: "it", es: "es", vi: "vn", id: "id", ru: "ru",
    "pt-BR": "br", ja: "jp", ko: "kr", "zh-Hans": "cn", "zh-Hant": "tw", tr: "tr", pl: "pl", nl: "nl",
    uk: "ua", sv: "se", th: "th", hi: "in", cs: "cz", ro: "ro", el: "gr", hu: "hu",
    da: "dk", fi: "fi", no: "no", sk: "sk", hr: "hr", sl: "si", ca: "es", ms: "my", "pt-PT": "pt",
    bn: "bd", gu: "in", kn: "in", ml: "in", mr: "in", or: "in", pa: "in", ta: "in", te: "in",
    ar: "sa", bg: "bg", sq: "al",
  };

  it("offers a country to every language the app speaks", () => {
    for (const lang of LANGS) {
      expect(COUNTRY_CODES as readonly string[],
        `${lang}: a speaker has nowhere to say where they shop`).toContain(HOME[lang]);
    }
  });

  it("hints at a language's home only when one market dominates it", () => {
    // The language→country hint and the HOME spec above are two views of the same judgement:
    // `resolveCountry` on the language tag alone must answer exactly the home HOME names. `en`
    // and `es` are exempt on purpose — gb/us and es/mx are real splits, and a coin flip pinned
    // to the top is a wrong answer half the time, offered first. Tags that carry their own
    // market ("pt-PT", "zh-Hans") resolve it on the way through, so even they are covered.
    // `ar` is the same shape as `en`: it is official in two dozen markets and no one of them
    // dominates it, so pinning `sa` to the top would be the coin flip this test exists to refuse.
    for (const lang of LANGS) {
      if (lang === "en" || lang === "es" || lang === "ar") continue;
      const { country } = resolveCountry({ languages: [lang.toLowerCase()] });
      expect(country, `${lang} hints ${country}, but HOME names ${HOME[lang]}`).toBe(HOME[lang]);
    }
  });

  it("is ISO regions CLDR can name, in every language — a typo renders as its own code", () => {
    for (const lang of LANGS) {
      for (const code of COUNTRY_CODES) {
        if (code === "other") continue;
        const label = countryLabel(code, lang);
        expect(label, `${lang}/${code}`).not.toBe(code.toUpperCase());
        expect(label.trim().length, `${lang}/${code}`).toBeGreaterThan(0);
      }
    }
  });

  it("names 'somewhere else' without pretending it is a place", () => {
    // `other` is a sentinel. `Intl.DisplayNames` has no region for it and must not be asked.
    expect(countryLabel("other", "de")).toBe("other");
    expect(countryLabel("de", "de")).toBe("Deutschland");
    expect(countryLabel("de", "ru")).toBe("Германия");
    expect(countryLabel("vn", "vi")).toBe("Việt Nam");
  });

  it("draws a flag for a real region and none for the sentinel", () => {
    // The regional indicators are computed — "de" spells 🇩🇪, "other" asks for nothing.
    expect(countryFlag("de")).toBe("🇩🇪");
    expect(countryFlag("gb")).toBe("🇬🇧");
    expect(countryFlag("vn")).toBe("🇻🇳");
    for (const code of COUNTRY_CODES) {
      if (code === "other") continue;
      expect(countryFlag(code), code).toHaveLength(4); // two surrogate pairs, always
    }
    expect(countryFlag("other")).toBeNull();
    expect(countryFlag("deu")).toBeNull();
    expect(countryFlag("xx-1")).toBeNull();
  });
});

describe("the order the countries are offered in", () => {
  it("sorts by the name the reader sees, not by the code", () => {
    // `Intl.Collator`, because a list of countries in code order is a list nobody can
    // scan, and "alphabetical" is not the same order in Russian as in German.
    const de = countryOptions("de").filter((c) => c !== "other").map((c) => countryLabel(c, "de"));
    expect(de).toEqual([...de].sort(new Intl.Collator("de").compare));
    const ru = countryOptions("ru").filter((c) => c !== "other").map((c) => countryLabel(c, "ru"));
    expect(ru).toEqual([...ru].sort(new Intl.Collator("ru").compare));
    // And the orders genuinely differ, or this is sorting nothing: Germany is Д in Russian and D
    // in German, Austria is А and Ö.
    expect(countryOptions("de")).not.toEqual(countryOptions("ru"));
  });

  it("keeps 'somewhere else' last, whatever the alphabet says", () => {
    for (const lang of LANGS) {
      expect(countryOptions(lang).at(-1), lang).toBe("other");
      expect([...countryOptions(lang)].sort()).toEqual([...COUNTRY_CODES].sort());
    }
  });
});

describe("the first-verdict arms (ieat-app#3165)", () => {
  it("bumps FIRST_VERDICT_VERSION with the arm list — a client below it cannot draw a new arm", async () => {
    const { FIRST_VERDICT_ARMS, FIRST_VERDICT_VERSION, isFirstVerdictArm } = await import("./onboarding.ts");
    // Change this pair together: an arm added without a bump reaches builds that cannot render it.
    expect([FIRST_VERDICT_VERSION, [...FIRST_VERDICT_ARMS]]).toEqual([1, ["own-meal", "welcome-plate"]]);
    expect(isFirstVerdictArm("own-meal")).toBe(true);
    expect(isFirstVerdictArm("free-week")).toBe(false);
    expect(isFirstVerdictArm(undefined)).toBe(false);
  });
});

describe("the paywall's B and C steps are their own funnel places (ieat-app#3719)", () => {
  it("sit right after `paywall`, are interstitials, and are not progress-dash segments", () => {
    const i = ONBOARDING_PLACES.indexOf("paywall");
    expect(ONBOARDING_PLACES.slice(i, i + 3)).toEqual(["paywall", "paywall_try", "paywall_offer"]);
    for (const p of ["paywall_try", "paywall_offer"] as const) {
      expect(ONBOARDING_INTERSTITIALS).toContain(p);
      expect(DASH_PLACES).not.toContain(p);
    }
  });
});

describe("the bundled plate per country (calodex_app#4321)", () => {
  it("gives DE, BR and TH their dish and everybody else the French toast", () => {
    expect(welcomeImageIn(undefined, "DE")).toBe("cordon-bleu");
    expect(welcomeImageIn("not-a-plate", "br")).toBe("chicken-rice");
    expect(welcomeImageIn(undefined, "TH")).toBe("krapao");
    for (const region of ["US", "", null, undefined, "xx"]) expect(welcomeImageIn(undefined, region)).toBe("french-toast");
  });

  it("keeps a hero an arm or an admin chose", () => {
    expect(welcomeImageIn("grain-bowl", "DE")).toBe("grain-bowl");
    expect(welcomeImageIn("french-toast", "DE")).toBe("french-toast");
  });

  it("keeps the saved French toast nutrients as whole-meal totals", () => {
    expect(FRENCH_TOAST_READING).toMatchObject({
      kcal: 746, proteinG: 14.6, carbsG: 116.2, fatG: 24.21,
      satFatG: 4.5, fiberG: 4.5, sugarG: 80, sodiumMg: 300,
    });
  });

  it("shows the analyzer’s French toast reading rounded to whole grams", () => {
    const { items, kcal } = FRENCH_TOAST_READING;
    expect(items.map(item => item.kcal)).toEqual([560, 120, 40, 25, 1]);
    expect(kcal).toBe(items.reduce((sum, item) => sum + item.kcal, 0));
    expect(WELCOME_PLATES["french-toast"]).toEqual({ kcal: 746, proteinG: 15, carbsG: 116, fatG: 24 });
  });

  it("has figures that close on their kcal and a file for every key", () => {
    for (const key of WELCOME_IMAGE_KEYS) {
      const p = WELCOME_PLATES[key];
      expect(Math.abs(p.proteinG * 4 + p.carbsG * 4 + p.fatG * 9 - p.kcal)).toBeLessThanOrEqual(10);
      expect(existsSync(new URL(`./assets/img/${WELCOME_IMAGE_FILES[key]}`, import.meta.url))).toBe(true);
    }
  });
});
