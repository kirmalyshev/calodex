import { describe, expect, it } from "bun:test";
import { LANGS, type Lang } from "./types.ts";
import { LANG_LABEL, LANGS_READY } from "./lang.ts";
import { branded } from "./brand.ts";
import {
  DEFAULT_ONBOARDING_CONTENT, ONBOARDING_SCREENS, SCREEN_FIELDS, optionLabel, screenOptionValues,
  validateOnboardingContent,
} from "./onboarding.ts";
import { ONBOARDING_CONTENT, onboardingContentFor, usableContentFor } from "./onboarding-content.ts";
import { genderedRussian } from "./lang.ts";
import { usableFirstMeal } from "./onboarding.ts";
import { AMBIGUOUS_AGE, checkDirection, checkNumber, switchedLine } from "./onboarding-chat.ts";
import { chatCopyFor } from "./onboarding-chat-copy.ts";

// Onboarding is the one flow where a missing sentence is not a wart: `usableContent` drops a whole
// revision that is missing an ask, because a question with nothing to ask it with is a conversation
// that stops. So a translation of it is checked the way the English is — through the validator that
// guards the admin's write, in every language.

describe("every language's onboarding content", () => {
  it("describes saving the plan and meals at sign-up without implying a purchase", () => {
    expect(onboardingContentFor("en").signup.line).toBe("Your plan and meals follow you to a new phone.");
    expect(onboardingContentFor("vi").signup.heading).toBe("Lưu kế hoạch của bạn");
    expect(onboardingContentFor("id").signup.heading).toBe("Simpan rencanamu");
    expect(onboardingContentFor("sl").signup.heading).toBe("Shrani svoj načrt");
    const subscriptionWords = /subscription|subscri|abonn|abo|susc|đăng ký|langgan|подпис|підпис|абонамент|abonim|సబ్‌స్క్రి|சந்தா|ਸਬਸ|ସବସ|सब्स|सदस्य|സബ്സ|ಚಂದಾದಾ|સબ્સ|সাবস্ক|naroč|pretplat|predplat|předplat|tilauk|előfiz|συνδρο|สมัคร|prenumer|subskryp|订阅|訂閱|구독|サブスク|assinatura/iu;
    for (const oldWord of ["підписка", "předplatné", "subscripció", "subscrição", "абонамент"]) {
      expect(oldWord, `regression guard misses ${oldWord}`).toMatch(subscriptionWords);
    }
    for (const lang of LANGS_READY) {
      expect(onboardingContentFor(lang).signup.heading, `${lang}.signup.heading`).not.toMatch(subscriptionWords);
      expect(onboardingContentFor(lang).signup.line, `${lang}.signup.line`).not.toMatch(subscriptionWords);
    }
  });

  it("ships translated labels for the three new medical choices", () => {
    const english = onboardingContentFor("en").screens.find((screen) => screen.id === "medical")?.options;
    for (const lang of LANGS_READY) {
      const options = onboardingContentFor(lang).screens.find((screen) => screen.id === "medical")?.options;
      for (const key of ["med_bp", "med_iron", "med_joints"]) {
        const label = options?.[key]?.label;
        expect(label?.trim(), `${lang}.medical.${key}`).toBeTruthy();
        if (lang !== "en") expect(label, `${lang}.medical.${key} is untranslated`).not.toBe(english?.[key]?.label);
      }
    }
  });

  it("ships the diet multi-select instruction in every language", () => {
    const english = onboardingContentFor("en").screens.find((screen) => screen.id === "diet")?.asks.diet?.lines[1];
    expect(english).toBe("Pick all that apply.");
    for (const lang of LANGS_READY) {
      const line = onboardingContentFor(lang).screens.find((screen) => screen.id === "diet")?.asks.diet?.lines[1];
      expect(line?.trim(), `${lang}.diet asks.lines[1]`).toBeTruthy();
      if (lang !== "en") expect(line, `${lang}.diet instruction is untranslated`).not.toBe(english);
    }
  });

  it("ships a localized placeholder for the user's own medical condition", () => {
    const english = onboardingContentFor("en").screens.find((screen) => screen.id === "medical")?.asks.medical?.placeholder;
    expect(english).toBe("Your own condition");
    for (const lang of LANGS_READY) {
      const placeholder = onboardingContentFor(lang).screens.find((screen) => screen.id === "medical")?.asks.medical?.placeholder;
      expect(placeholder?.trim(), `${lang}.medical placeholder`).toBeTruthy();
      if (lang !== "en") expect(placeholder, `${lang}.medical placeholder is untranslated`).not.toBe(english);
    }
  });

  it("is the same editorial revision, so one funnel number covers every language", () => {
    for (const lang of LANGS) {
      expect(onboardingContentFor(lang).version, lang).toBe(DEFAULT_ONBOARDING_CONTENT.version);
    }
  });

  it("asks the goal question in natural spoken phrasing in every shipped language", () => {
    const expected: Partial<Record<Lang, string>> = {
      en: "What's your goal?",
      fr: "Quel est ton objectif ?",
      de: "Was ist dein Ziel?",
      it: "Qual è il tuo obiettivo?",
      es: "¿Cuál es tu objetivo?",
      vi: "Mục tiêu của bạn là gì?",
      id: "Apa tujuanmu?",
      ru: "Какая у тебя цель?",
      "pt-BR": "Qual é o seu objetivo?",
      ja: "目標は何ですか？",
      ko: "목표가 뭐예요?",
      "zh-Hans": "你的目标是什么？",
      "zh-Hant": "你的目標是什麼？",
      tr: "Hedefin ne?",
      pl: "Jaki jest twój cel?",
      nl: "Wat is je doel?",
      uk: "Яка в тебе мета?",
      sv: "Vad är ditt mål?",
      th: "เป้าหมายของคุณคืออะไร?",
      hi: "आपका लक्ष्य क्या है?",
      cs: "Jaký je tvůj cíl?",
      ro: "Care este obiectivul tău?",
      el: "Ποιος είναι ο στόχος σου;",
      hu: "Mi a célod?",
      da: "Hvad er dit mål?",
      fi: "Mikä on tavoitteesi?",
      no: "Hva er målet ditt?",
      sk: "Aký je tvoj cieľ?",
      hr: "Koji je tvoj cilj?",
      sl: "Kakšen cilj imaš?",
      ca: "Quin és el teu objectiu?",
      ms: "Apakah matlamat anda?",
      "pt-PT": "Qual é o teu objetivo?",
      bn: "আপনার লক্ষ্য কী?",
      gu: "તમારું લક્ષ્ય શું છે?",
      kn: "ನಿಮ್ಮ ಗುರಿ ಏನು?",
      ml: "നിങ്ങളുടെ ലക്ഷ്യം എന്താണ്?",
      mr: "तुमचे ध्येय काय आहे?",
      or: "ଆପଣଙ୍କ ଲକ୍ଷ୍ୟ କ’ଣ?",
      pa: "ਤੁਹਾਡਾ ਟੀਚਾ ਕੀ ਹੈ?",
      ta: "உங்கள் இலக்கு என்ன?",
      te: "మీ లక్ష్యం ఏమిటి?",
      bg: "Каква е целта ти?",
      sq: "Cili është synimi yt?",
    };
    for (const lang of LANGS_READY) {
      const line = onboardingContentFor(lang).screens.find((screen) => screen.id === "goal")?.asks.goal?.lines[0];
      expect(line, lang).toBe(expected[lang]);
    }
  });

  it("passes the validator the admin's own saves go through", () => {
    for (const lang of LANGS) {
      const result = validateOnboardingContent(onboardingContentFor(lang));
      // Printed rather than merely asserted: a failure here should say WHICH sentence is wrong.
      if (!result.ok) throw new Error(`${lang} (${LANG_LABEL[lang]}):\n${result.errors.join("\n")}`);
      expect(result.ok).toBe(true);
    }
  });

  it("has a sentence for every question, in every language", () => {
    for (const lang of LANGS) {
      for (const screen of onboardingContentFor(lang).screens) {
        for (const field of SCREEN_FIELDS[screen.id]) {
          expect(screen.asks[field]?.lines?.length, `${lang}.${screen.id}.${field}`).toBeGreaterThan(0);
        }
      }
    }
  });

  it("labels every option in every language — a blank chip is a tappable hole", () => {
    // THROUGH THE SAME FALLBACK THE RENDERER USES, not against the stored content, because the
    // content is no longer the only source: a country's name is CLDR's (`optionLabel`), and
    // asserting the content carries one would demand every country's name in forty-two languages be
    // typed by hand. What must hold is that the chip has words on it, wherever they came from.
    for (const lang of LANGS) {
      for (const screen of onboardingContentFor(lang).screens) {
        for (const key of screenOptionValues(screen.id, lang)) {
          const label = screen.options?.[key]?.label ?? optionLabel(screen.id, key, lang);
          expect(label.trim(), `${lang}.${screen.id}.${key}`).toBeTruthy();
          // And it is a NAME, not the code falling through. `optionLabel` returns the bare value
          // when it has nothing, which on a chip looks like a label and is not one.
          expect(label.trim(), `${lang}.${screen.id}.${key} rendered its own code`).not.toBe(key);
        }
      }
    }
  });

  it("keeps the Hungarian cap note direct rather than shaped-by-the-limit", () => {
    expect(onboardingContentFor("hu").summary.capNote).toBe("Ez a tempó meghaladja a napi változás korlátját, ezért a tiéd a korlátra van állítva: a tested napi energiafelhasználásának {share}%-a.");
    expect(onboardingContentFor("hu").summary.capNote).not.toContain("a korlát szerint alakul");
  });

  it("keeps every placeholder the composer fills — a dropped one renders as a hole in a number", () => {
    // `{floor}`, `{share}` and the limit-cap `{n}` are substituted by code. A translator who drops
    // one produces a sentence with a figure missing and no error anywhere.
    for (const lang of LANGS) {
      const c = onboardingContentFor(lang);
      expect(c.building.floorTitle, lang).toContain("{floor}");
      expect(c.building.limitCap.ldl, lang).toContain("{n}");
      expect(c.building.limitCap.kidneys, lang).toContain("{n}");
      expect(c.summary.floorMarker, lang).toContain("{floor}");
      expect(c.summary.capNote, lang).toContain("{share}");
      // The beats' computed fills — a hidden (empty) template drops its placeholder legitimately.
      if (c.beats.echo.rest !== "") expect(c.beats.echo.rest, lang).toContain("{rest}");
      expect(c.beats.prelim.gap, lang).toContain("{delta}");
      expect(c.beats.prelim.keepTitle, lang).toContain("{burn}");
      // The target ruler's and the pace screen's computed fills.
      for (const k of ["lowest", "now", "nowLowest", "deltaDown", "deltaUp"] as const) {
        expect(c.target.markers[k], lang).toContain("{weight}");
      }
      expect(c.target.suggestion.down, lang).toContain("{weight}");
      expect(c.target.suggestion.up, lang).toContain("{pct}");
      expect(c.pace.rate, lang).toContain("{rate}");
      expect(c.pace.result, lang).toContain("{target}");
      expect(c.pace.result, lang).not.toContain("{kcal}");
      expect(c.pace.heading?.lose, lang).toBeTruthy();
      expect(c.pace.heading?.gain, lang).toBeTruthy();
      if (c.pace.echo !== "") {
        expect(c.pace.echo, lang).toContain("{from}");
        expect(c.pace.echo, lang).toContain("{to}");
      }
      // The plan screen's computed fills.
      for (const k of [c.plan.goal.lose, c.plan.goal.gain, c.plan.info.targetLose, c.plan.info.targetGain, c.plan.loader.lose, c.plan.loader.gain]) {
        expect(k, lang).toContain("{kg}");
        expect(k, lang).toContain("{month}");
      }
      expect(c.plan.goal.maintain, lang).toContain("{kg}");
      expect(c.plan.goal.maintainRange, lang).toContain("{range}");
      expect(c.plan.satFat.perDay, lang).toContain("{g}");
      expect(c.plan.first.step, lang).toContain("{kcal}");
      expect(c.plan.chart.estimateAria, lang).toContain("{from}");
      expect(c.plan.chart.estimateAria, lang).toContain("{to}");
    }
  });

  it("keeps the compiled first-meal words when the served block is missing, empty or partial", () => {
    const own = onboardingContentFor("de").firstMeal;
    for (const served of [undefined, null, {}, { ...own, ask: "" }, { ask: "x" }, "nope"]) {
      expect(usableFirstMeal(served, own)).toBe(own);
    }
    const served = { ...own, ask: "Admin's ask" };
    expect(usableFirstMeal(served, own)).toBe(served);
  });

  it("has the refusals' readers prefer a served revision over the compiled one", () => {
    const r = structuredClone(onboardingContentFor("en").refusals);
    r.invalid.age = "A"; r.ambiguousAge.confirm = "B {age}"; r.direction.switchToLose = "C"; r.switched.gain = "D";
    expect((checkNumber("birth_year", "abc", "en", { refusals: r }) as { line: string }).line).toBe("A");
    expect(AMBIGUOUS_AGE("en", r).confirm(30)).toBe("B 30");
    expect(checkDirection("gain", 80, 70, "en", r)!.switchLabel).toBe("C");
    expect(switchedLine("gain", "en", r)).toBe("D");
    // `switched.lose` is code on purpose — the pacing brake an admin edit must not weaken.
    expect(switchedLine("lose", "en", r)).toBe(chatCopyFor("en").switched.lose);
  });

  it("introduces no placeholder nothing fills", () => {
    // Per-key: `{year}`/`{age}` belong to the ambiguous-age exchange alone — one straying into
    // another key is a literal brace on screen, and a shared set could not see it.
    const common = new Set(["floor", "share", "n", "rest", "burn", "delta", "weight", "pct", "rate", "from", "to", "target", "month", "kcal", "kg", "range", "g"]);
    const own: Record<string, readonly string[]> = {
      "refusals.ambiguousAge.line": ["year"],
      "refusals.ambiguousAge.confirm": ["age"],
    };
    for (const lang of LANGS) {
      for (const [at, text] of Object.entries(flatten(onboardingContentFor(lang)))) {
        const known = new Set([...common, ...(own[at] ?? [])]);
        for (const m of text.matchAll(/\{(\w+)\}/g)) {
          expect(known.has(m[1]!), `${lang}.${at} uses {${m[1]}}`).toBe(true);
        }
      }
    }
  });

  it("says the same screens in the same order, so the funnel rows line up", () => {
    for (const lang of LANGS) {
      expect(onboardingContentFor(lang).screens.map((s) => s.id), lang).toEqual([...ONBOARDING_SCREENS]);
    }
  });

  it("is English for a language nobody has written, never undefined", () => {
    expect(onboardingContentFor("en")).toEqual(branded(ONBOARDING_CONTENT.en));
    expect(DEFAULT_ONBOARDING_CONTENT).toEqual(branded(ONBOARDING_CONTENT.en));
  });

  it("says nothing that is false where the line now stands (#50)", () => {
    // The web asks for a sign-in BEFORE the first question, so "No account needed to start" was
    // false there, and one content tree cannot say it on the phone only. The restrictions ask's
    // free-text sentence went with it — the web's chips screen has no text field.
    const welcomeClaim: Record<Lang, string> = {
      en: "No account needed to start",
      fr: "Pas besoin de compte pour commencer",
      de: "Zum Starten brauchst du kein Konto",
      it: "Per iniziare non serve un account",
      es: "No hace falta cuenta para empezar",
      vi: "Bắt đầu thì không cần tài khoản",
      id: "Mulai tanpa perlu akun",
      ru: "Чтобы начать, аккаунт не нужен",
      "pt-BR": "Não precisa de conta para começar",
      ja: "始めるのにアカウントは不要です",
      ko: "시작하는 데 계정이 필요 없어요",
      "zh-Hans": "无需账号即可开始",
      "zh-Hant": "不需要帳號即可開始",
      tr: "Başlamak için hesap gerekmez",
      pl: "Aby zacząć, nie potrzebujesz konta",
      nl: "Geen account nodig om te beginnen",
      uk: "Щоб почати, обліковий запис не потрібен",
      sv: "Du behöver inget konto för att börja",
      th: "ไม่ต้องมีบัญชีเพื่อเริ่มต้น",
      hi: "शुरू करने के लिए खाते की ज़रूरत नहीं",
      cs: "Ke startu nepotřebuješ účet",
      ro: "Nu ai nevoie de cont ca să începi",
      el: "Δεν χρειάζεσαι λογαριασμό για να ξεκινήσεις",
      hu: "A kezdéshez nem kell fiók",
      da: "Du behøver ikke en konto for at starte",
      fi: "Aloittamiseen ei tarvita tiliä",
      no: "Du trenger ikke konto for å begynne",
      sk: "Na začiatok nepotrebuješ účet",
      hr: "Za početak ti ne treba račun",
      sl: "Za začetek ne potrebuješ računa",
      ca: "No cal cap compte per començar",
      ms: "Tidak perlu akaun untuk bermula",
      "pt-PT": "Não precisas de conta para começar",
      bn: "শুরু করতে অ্যাকাউন্ট লাগে না",
      gu: "શરૂ કરવા માટે ખાતાની જરૂર નથી",
      kn: "ಪ್ರಾರಂಭಿಸಲು ಖಾತೆ ಬೇಕಿಲ್ಲ",
      ml: "തുടങ്ങാൻ അക്കൗണ്ട് വേണ്ട",
      mr: "सुरू करण्यासाठी खाते लागत नाही",
      or: "ଆରମ୍ଭ କରିବାକୁ ଖାତା ଦରକାର ନାହିଁ",
      pa: "ਸ਼ੁਰੂ ਕਰਨ ਲਈ ਖਾਤੇ ਦੀ ਲੋੜ ਨਹੀਂ",
      ta: "தொடங்க கணக்கு தேவையில்லை",
      te: "ప్రారంభించడానికి ఖాతా అవసరం లేదు",
      ar: "لا حاجة إلى حساب للبدء",
      bg: "Не е нужен акаунт, за да започнеш",
      sq: "Nuk të duhet llogari për të filluar",
    };
    const freeText = /free text|texte libre|Freitext|testo libero|texto libre|Viết tự do|Teks bebas|Свободный текст/i;
    for (const lang of LANGS) {
      const c = onboardingContentFor(lang);
      expect(c.welcome.lines.join(" "), lang).not.toContain(welcomeClaim[lang]!);
      // No screen may ask for free text — the answer set is enumerable everywhere.
      for (const screen of c.screens) {
        for (const ask of Object.values(screen.asks)) {
          expect(ask.lines.join(" "), `${lang}.${screen.id}`).not.toMatch(freeText);
        }
      }
    }
  });
});

describe("usableContentFor", () => {
  it("falls back to THIS language's compiled-in copy, not to English", () => {
    // The whole point of the per-language fallback. A German whose host has never saved German
    // copy gets the German the binary ships with — falling back to English here would be the
    // "half the screens are English" failure #358 exists to prevent.
    expect(usableContentFor("de", null)).toBe(ONBOARDING_CONTENT.de!);
    expect(usableContentFor("de", { junk: true })).toBe(ONBOARDING_CONTENT.de!);
  });

  it("reads a stored revision for the language it was saved under", () => {
    const stored = structuredClone(ONBOARDING_CONTENT.de!);
    stored.version = 99;
    expect(usableContentFor("de", { de: stored }).version).toBe(99);
    // And the languages beside it are untouched by that save.
    expect(usableContentFor("fr", { de: stored })).toBe(ONBOARDING_CONTENT.fr!);
  });

  it("reads a LEGACY row — a bare OnboardingContent — as English and nothing else", () => {
    // Every host that pressed Save before this branch has one. It was English, because English was
    // all there was, and reading it as the German revision would serve English to Germans.
    const legacy = structuredClone(DEFAULT_ONBOARDING_CONTENT);
    legacy.version = 42;
    expect(usableContentFor("en", legacy).version).toBe(42);
    expect(usableContentFor("de", legacy)).toBe(ONBOARDING_CONTENT.de!);
  });
});

/** Every string in a content tree, keyed well enough to name in a failure. */
function flatten(node: unknown, at = "", out: Record<string, string> = {}): Record<string, string> {
  if (typeof node === "string") { out[at] = node; return out; }
  if (Array.isArray(node)) { node.forEach((v, i) => flatten(v, `${at}[${i}]`, out)); return out; }
  if (typeof node === "object" && node !== null) {
    for (const [k, v] of Object.entries(node)) flatten(v, at === "" ? k : `${at}.${k}`, out);
  }
  return out;
}

describe("pace heading (ieat-app#3192)", () => {
  it("names the goal; maintain keeps the asked line; a revision without it gets the compiled-in one", async () => {
    const { paceHeading } = await import("./onboarding-chat.ts");
    const en = onboardingContentFor("en");
    expect(paceHeading(en, "lose", ["How fast?"], "en")).toEqual(["How fast you want to lose weight"]);
    expect(paceHeading(en, "gain", ["How fast?"], "en")).toEqual(["How fast you want to gain weight"]);
    expect(paceHeading(en, "maintain", ["How fast?"], "en")).toEqual(["How fast?"]);
    const { heading: _gone, ...paceOld } = en.pace;
    const old = { ...en, pace: paceOld };
    expect(paceHeading(old, "lose", ["How fast?"], "de")).toEqual([onboardingContentFor("de").pace.heading!.lose]);
  });
  it("no pace result prints a kcal figure", () => {
    for (const lang of LANGS) expect(onboardingContentFor(lang).pace.result, lang).not.toContain("{kcal}");
  });
});

describe("pace heading and legacy revisions (ieat-app#3192)", () => {
  it("still serves echo.days as an empty string: a shipped build discards the whole beats block without a string there", () => {
    for (const lang of LANGS) expect(onboardingContentFor(lang).beats.echo.days, lang).toBe("");
  });
  it("never swaps or copies: lose and gain differ in every language except where script is the only difference", () => {
    for (const lang of LANGS) {
      const h = onboardingContentFor(lang).pace.heading!;
      expect(h.lose, lang).not.toBe(h.gain);
      expect(h.lose, lang).not.toBe(onboardingContentFor(lang).screens.find((x) => x.id === "pace")?.asks?.pace?.lines?.[0]);
    }
  });
  it("a blank or non-string heading falls back to the asked line", async () => {
    const { paceHeading } = await import("./onboarding-chat.ts");
    const en = onboardingContentFor("en");
    const blank = { ...en, pace: { ...en.pace, heading: { lose: "  ", gain: "" } } };
    expect(paceHeading(blank, "lose", ["How fast?"], "en")).toEqual(["How fast?"]);
    expect(paceHeading(blank, "gain", ["How fast?"], "en")).toEqual(["How fast?"]);
  });
  it("validates old revisions: echo.days with {burn}; refuses no days, refuses a new {kcal} in result; a null or odd heading", () => {
    const en = onboardingContentFor("en");
    const ok = (f: (c: any) => void) => { const c = structuredClone(en) as any; f(c); return validateOnboardingContent(c); };
    expect(ok((c) => { c.beats.echo.days = "Your days burn {burn}kcal"; }).ok).toBe(true);
    expect(ok((c) => { delete c.beats.echo.days; }).ok).toBe(false);
    expect(ok((c) => { c.beats.echo.days = ""; }).ok).toBe(true);
    expect(ok((c) => { c.pace.result = "{target} around {month} · {kcal}kcal a day"; }).ok).toBe(false);
    expect(ok((c) => { delete c.pace.heading; }).ok).toBe(true);
    const nul = ok((c) => { c.pace.heading = null; });
    expect(nul.ok).toBe(false);
    expect(ok((c) => { c.pace.heading.extra = "x"; }).ok).toBe(false);
  });
});

describe("country screen asks the country of residence (#4218)", () => {
  it("title says live-in and a subtitle explains why, in every language", () => {
    const get = (lang: Parameters<typeof onboardingContentFor>[0]) => onboardingContentFor(lang).screens.find((s) => s.id === "country")?.asks.country?.lines;
    const en = get("en");
    expect(en?.[0]).toBe("Which country do you live in?");
    for (const lang of LANGS_READY) {
      const lines = get(lang);
      expect(lines?.[1]?.trim(), `${lang}.country subtitle`).toBeTruthy();
      if (lang !== "en") expect(lines, `${lang}.country untranslated`).not.toEqual(en);
    }
  });
});
