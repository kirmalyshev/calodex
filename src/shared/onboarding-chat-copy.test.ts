import { describe, expect, it } from "bun:test";
import { LANGS, type Lang, type Profile } from "./types.ts";
import { MAX_DEFICIT_SHARE, MAX_SURPLUS_SHARE, MIN_AGE, explainTargets } from "./targets.ts";
import { CHAT_COPY, chatCopyFor, snapBody } from "./onboarding-chat-copy.ts";
import { lintCopy } from "./claims.ts";
import {
  AMBIGUOUS_AGE, UNDER_AGE_CARD, belowHealthyCard, checkDirection, checkNumber,
  pacePreview, planRows, switchedLine,
} from "./onboarding-chat.ts";
import { DEFAULT_ONBOARDING_CONTENT } from "./onboarding.ts";
import { onboardingContentFor } from "./onboarding-content.ts";

// The words around the questions. `onboarding.ts`'s copy is admin-editable; this is not — the
// refusals, the chart's accessible name and the captions carry numbers and branches a translator
// must not move. What is asserted here is that every branch has words in every language — a line
// that falls back to English mid-flow is the wart that reads as the app breaking.

describe("every language's chat copy", () => {
  it("has a refusal for every number field, so no refusal is wordless", () => {
    for (const lang of LANGS) {
      const invalid = onboardingContentFor(lang).refusals.invalid;
      for (const field of ["age", "height_cm", "weight_kg", "target_weight_kg"] as const) {
        expect(invalid[field]?.trim(), `${lang}.invalid.${field}`).toBeTruthy();
      }
    }
  });

  it("has the new beats' words — baseline, prelim, echo, health, the Continue button — in every language", () => {
    for (const lang of LANGS) {
      const c = chatCopyFor(lang);
      expect(c.continueLabel.trim(), `${lang}.continue`).toBeTruthy();
      for (const key of ["title", "bmi", "what"] as const) {
        expect(c.baseline[key].trim(), `${lang}.baseline.${key}`).toBeTruthy();
      }
      for (const key of ["title", "burn", "eat", "perDay"] as const) {
        expect(c.prelim[key].trim(), `${lang}.prelim.${key}`).toBeTruthy();
      }
      for (const key of ["rest", "days"] as const) {
        expect(c.echo[key].trim(), `${lang}.echo.${key}`).toBeTruthy();
      }
      for (const key of ["title", "body"] as const) {
        expect(onboardingContentFor(lang).health[key].trim(), `${lang}.health.${key}`).toBeTruthy();
      }
    }
  });

  it("has every chart word, in every language — the a11y name most of all", () => {
    for (const lang of LANGS) {
      const ch = chatCopyFor(lang).chart;
      for (const key of ["byEait", "weightTrend", "without", "now", "later", "twoWays",
        "estimatedProgress", "estimate", "target", "monthEstimate"] as const) {
        expect(ch[key].trim(), `${lang}.chart.${key}`).toBeTruthy();
      }
      expect(ch.target, `${lang}.chart.target`).toContain("{weight}");
      expect(ch.monthEstimate, `${lang}.chart.monthEstimate`).toContain("{month}");
    }
  });

  it("keeps every placeholder code fills, and introduces none it does not", () => {
    const known = new Set([
      "share", "age", "kg", "year", "weight", "target", "n", "label", "pct", "month",
      "rate", "kcal", "floor", "delta", "from", "to", "coach", "burn", "rest",
    ]);
    for (const lang of LANGS) {
      for (const [at, text] of Object.entries(flatten(chatCopyFor(lang)))) {
        for (const m of text.matchAll(/\{(\w+)\}/g)) {
          expect(known.has(m[1]!), `${lang}.${at} uses {${m[1]}}`).toBe(true);
        }
      }
    }
    for (const lang of LANGS) {
      const copy = chatCopyFor(lang);
      expect(copy.underAgeCard.title, lang).toContain("{age}");
      expect(copy.belowHealthy.body, lang).toContain("{kg}");
      const rf = onboardingContentFor(lang).refusals;
      expect(rf.ambiguousAge.line, lang).toContain("{year}");
      expect(rf.ambiguousAge.confirm, lang).toContain("{age}");
      for (const k of ["gain", "lose"] as const) {
        expect(rf.direction[k], `${lang}.direction.${k}`).toContain("{weight}");
        expect(rf.direction[k], `${lang}.direction.${k}`).toContain("{target}");
      }
      // THE SWEEP ALONE DOES NOT HOLD THESE. The unknown-name half passes any name on the shared
      // list, so renaming `{weight}` to `{rate}` here would be green AND render a literal
      // `{rate}` on the pace screen. Each placeholder a reader fills is pinned by name.
      expect(rf.direction.above, `${lang}.direction.above`).toContain("{weight}");
      expect(rf.direction.below, `${lang}.direction.below`).toContain("{weight}");
      expect(copy.underAge.endedPlaceholder, `${lang}.underAge.endedPlaceholder`).toContain("{age}");
      expect(copy.underAge.stopped[1], `${lang}.underAge.stopped[1]`).toContain("{age}");
      // The pace line and its markers, the goal lines, the target ruler's markers.
      expect(copy.pace.result, `${lang}.pace.result`).toContain("{target}");
      expect(copy.pace.result, `${lang}.pace.result`).toContain("{month}");
      expect(copy.pace.result, `${lang}.pace.result`).toContain("{kcal}");
      expect(copy.pace.capMarker, `${lang}.pace.capMarker`).not.toContain("{rate}");
      expect(copy.pace.floorMarker, `${lang}.pace.floorMarker`).toContain("{floor}");
      expect(copy.plan.goalLose, `${lang}.plan.goalLose`).toContain("{delta}");
      expect(copy.plan.goalLose, `${lang}.plan.goalLose`).toContain("{month}");
      for (const k of ["lowest", "now", "deltaDown", "deltaUp"] as const) {
        expect(copy.target[k], `${lang}.target.${k}`).toContain("{weight}");
      }
      // The mid-journey plan and the echoed burns: the gap carries `{delta}` and the keep
      // variant `{burn}`; the echo lines carry `{rest}` and `{burn}` — computed kcal, never typed.
      expect(copy.prelim.gap, `${lang}.prelim.gap`).toContain("{delta}");
      expect(copy.prelim.keepTitle, `${lang}.prelim.keepTitle`).toContain("{burn}");
      expect(copy.echo.rest, `${lang}.echo.rest`).toContain("{rest}");
      expect(copy.echo.days, `${lang}.echo.days`).toContain("{burn}");
    }
  });

});

describe("the readers of those tables", () => {
  const today = new Date("2026-09-24T12:00:00Z");
  const her = (lang: Lang): Profile => ({
    user_id: "u1", lang, goal: "lose", sex: "female", birth_year: 1994, height_cm: 172,
    weight_kg: 74, weight_measured_at: null, target_weight_kg: 68, activity: "few",
    pace: "steady", units: null, struggles: ["consistency"], counted_before: null, barriers: null, situations: null, streak_goal_days: null, fiber_goal_g: null, sugar_goal_g: null, sodium_goal_mg: null, milestone_celebrations: true, streak_on_home: true, addback_burned: true, addback_rollover: true, meal_focus_offer: true, country: "gb",
    restrictions: ["vegan", "ldl"], medical_limitations: null, food_allergies: null,
    product_limitations: null, onboarded_at: null,
  });

  it("say every branch in the asked language, with nothing left to fill", () => {
    for (const lang of LANGS) {
      const p = her(lang);
      const preview = pacePreview(p, "steady", today, lang, DEFAULT_ONBOARDING_CONTENT)!;
      const rf = onboardingContentFor(lang).refusals;
      const said = [
        switchedLine("gain", lang, rf), switchedLine("lose", lang, rf),
        UNDER_AGE_CARD(lang).title,
        belowHealthyCard(58, lang).body,
        AMBIGUOUS_AGE(lang, rf).line(90), AMBIGUOUS_AGE(lang, rf).confirm(90),
        checkDirection("gain", 93, 88, lang, rf)!.line,
        checkDirection("lose", 93, 95, lang, rf)!.line,
        preview.line!,
        ...planRows(p, explainTargets(p, today).targets, DEFAULT_ONBOARDING_CONTENT, lang)
          .flatMap((r) => [r.label, r.value]),
      ];
      for (const [i, line] of said.entries()) {
        expect(line, `${lang}[${i}]`).toBeTruthy();
        expect(line, `${lang}[${i}]`).not.toMatch(/\{\w+\}/);
      }
    }
  });

  it("keeps the cap marker informative without repeating the pace figure", () => {
    expect(chatCopyFor("en").pace.capMarker).toBe("capped for you");
    expect(chatCopyFor("de").pace.capMarker).toBe("für dich begrenzt");
    expect(chatCopyFor("ko").pace.capMarker).toBe("제한돼 있어요");
    for (const lang of LANGS) {
      const marker = chatCopyFor(lang).pace.capMarker;
      expect(marker, lang).toBeTruthy();
      expect(marker, lang).not.toContain("{rate}");
      expect(marker, lang).not.toMatch(/\d/);
      expect("capNoteTail" in chatCopyFor(lang), lang).toBe(false);
      expect("rate" in chatCopyFor(lang).pace, lang).toBe(false);
      expect("rateSuffix" in chatCopyFor(lang).pace, lang).toBe(false);
    }
  });

  it("quotes the minimum age the code enforces, in every language", () => {
    for (const lang of LANGS) {
      expect(UNDER_AGE_CARD(lang).title, lang).toContain(String(MIN_AGE));
    }
    expect(Math.round(MAX_DEFICIT_SHARE * 100)).toBeGreaterThan(0);
    expect(Math.round(MAX_SURPLUS_SHARE * 100)).toBeGreaterThan(0);
  });

  it("refuses a bad number with words in the reader's language", () => {
    for (const lang of LANGS) {
      const bad = checkNumber("height_cm", "nonsense", lang, { refusals: onboardingContentFor(lang).refusals });
      expect(bad.ok).toBe(false);
      if (!bad.ok && "line" in bad) expect(bad.line).toBe(onboardingContentFor(lang).refusals.invalid.height_cm);
    }
  });

  it("writes its figures in the reader's grouping — the German never reads 1,454", () => {
    expect(checkDirection("gain", 93.5, 90, "de", onboardingContentFor("de").refusals)!.line).toContain("93,5");
    expect(checkDirection("gain", 93.5, 90, "en", onboardingContentFor("en").refusals)!.line).toContain("93.5");
  });

  it("carries no claim the linter would refuse — every new template, every language", () => {
    // lintCopy over every rendered string the new surfaces can show: the captions, the pace line
    // with its placeholders filled, the chart words, the how/health beats.
    //
    // ONE SCOPED EXEMPTION, the same one `ONBOARDING_CLAIM_RULES` makes: `weight-promise` cannot
    // tell "lose 6kg" the user's own stated goal (the plan card echoes it back) from a promise.
    // `direction`, `plan`, `switched`, `goalEdit`, `belowHealthy` and `invalid` all quote the
    // user's own numbers back at them — they are out of the sweep for exactly that reason.
    // `planGoal` is out by S6's own published exemption — `CLAIM_EXEMPTIONS` names the qualified
    // key `CHAT_COPY.planGoal`, which is exactly this table flattened, so `lintCopy` alone would
    // not carry the qualifier through.
    const EXEMPT = /^(plan|planGoal|switched|goalEdit|belowHealthy|underAge|underAgeCard|targetSuggestion|target)\./;
    const FILL = {
      weight: "68kg", target: "68kg", delta: "6kg", month: "January 2027", kcal: "1,434",
      rate: "0.4kg", floor: "1,200", share: "20", age: "16", kg: "58", year: "1990",
      n: "13", label: "0–2", pct: "8", coach: "Gabie", burn: "1,900", rest: "1,500",
    };
    const filled = (s: string) =>
      s.replace(/\{(\w+)\}/g, (_, k: string) => FILL[k as keyof typeof FILL] ?? "X");
    for (const lang of LANGS) {
      const fields: Record<string, string> = {};
      for (const [at, text] of Object.entries(flatten(chatCopyFor(lang)))) {
        if (!EXEMPT.test(at)) fields[at] = filled(text);
      }
      const violations = lintCopy(fields).map((v) => `${v.field}: ${v.pattern} "${v.span}"`);
      expect(violations, lang).toEqual([]);
    }
  }, 30_000);
});

describe("the snap beat's line reads counted_before (#4021)", () => {
  it("speaks to someone who has counted by hand, and keeps the board's line otherwise", () => {
    expect(snapBody("stopped", "en")).toBe("No scales, no typing grams. Faster than counting by hand.");
    expect(snapBody("never", "en")).toBe("Point the camera at your plate. The rest is ours.");
    expect(snapBody(null, "en")).toBe("Point the camera at your plate. The rest is ours.");
    expect(snapBody("stopped", "de")).toBe(chatCopyFor("de").snap.bodyCounted);
    expect(snapBody(null, "de")).toBe(chatCopyFor("de").snap.body);
    expect(chatCopyFor("de").snap.bodyCounted).not.toBe(chatCopyFor("en").snap.bodyCounted);
  });

  it("has the counted line in every language, distinct and clean of claims", () => {
    for (const [lang, copy] of Object.entries(CHAT_COPY)) {
      const line = copy!.snap.bodyCounted;
      expect(line, lang).toBeTruthy();
      if (lang !== "en") expect(line, lang).not.toBe(CHAT_COPY.en.snap.bodyCounted);
      expect(lintCopy({ [`snap.bodyCounted.${lang}`]: line }), lang).toEqual([]);
    }
  });
});

describe("the under-16 stop (#65)", () => {
  const OLD = [
    "there is no account to delete", "il n'y a aucun compte à supprimer", "es gibt kein Konto zu löschen",
    "non c'è nessun account da cancellare", "no hay ninguna cuenta que borrar", "không có tài khoản nào để xoá",
    "tidak ada akun yang perlu dihapus", "удалять нечего",
  ];
  it("says what is happening — the delete — in every language, and never that there is no account", () => {
    expect(chatCopyFor("en").underAge.stopped[0]).toBe("Then this is where we stop. I'm deleting everything you told me.");
    for (const lang of LANGS) {
      const line = chatCopyFor(lang).underAge.stopped[0]!;
      for (const old of OLD) expect(line, lang).not.toContain(old);
      expect(line, lang).not.toMatch(/\b(sent|envoyé|geschickt|mandato|enviado|gửi|dikirim|отправля)/i);
    }
  });
});

/** Every string in the table, keyed well enough to name in a failure. */
function flatten(node: unknown, at = "", out: Record<string, string> = {}): Record<string, string> {
  if (typeof node === "string") { out[at] = node; return out; }
  if (Array.isArray(node)) { node.forEach((v, i) => flatten(v, `${at}[${i}]`, out)); return out; }
  if (typeof node === "object" && node !== null) {
    for (const [k, v] of Object.entries(node)) flatten(v, at === "" ? k : `${at}.${k}`, out);
  }
  return out;
}
