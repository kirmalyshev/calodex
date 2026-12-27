// The paywall's words (W9 · kirmalyshev/eait#96): plans → gift → the one offer, then
// catching-up and welcome, plus the phone's dock, trial reminder and lapsed cards.
// The boards are `product/design/pro/{web,phone}/pay-*.html` on ieat-app main (3d2b4357+).
// Completeness in all eight languages is `localizedGaps`' job in `copy.i18n.test.ts`; this file
// holds the table's own contract: the keys exist, the placeholders survive, the English is the
// boards' words, and the claims gate passes over every language.

import { describe, expect, it } from "bun:test";
import { lintCopy } from "../claims.ts";
import { fill, LANG_TAG, LANGS_READY } from "../lang.ts";
import { paywallPercent } from "../paywall.ts";
import { LANGS, type Lang } from "../types.ts";
import { PAY_COPY, payCopyFor, dockLabel, heldPhotoWords, offersFreeDays, webFreeDays } from "./pay-copy.ts";

const KEYS = [
  "plansTitle", "plansHeroAlt",
  "planYearly", "planMonthly", "trialBadge", "pricePerYear", "pricePerMonth",
  "yearlySub", "monthlySub", "perMonthSave", "benefitPhoto", "benefitPlan", "benefitChat",
  "startTrial", "trialNote", "trialNotePhone",
  "purchaseFailedTitle", "purchaseFailedNote", "purchasePendingTitle", "purchasePendingNote",
  "giftTitle", "giftAlt", "giftNote", "giftOpen",
  "offerTitle", "offerAlt", "offerOff", "offerPrice", "offerPerMonth",
  "offerClaim", "offerDecline", "offerNote",
  "storeThanks", "catchingUp",
  "welcomeTitle", "welcomeSub", "welcomeBack",
  "subscribingPhone",
  "goalCtaPhone", "subscribePhone", "seePlansPhone", "heldTitle", "heldNote",
  "trialEnds", "trialEndsNote", "trialEndsCancel", "renewsLabelPhone",
  "lapsedTitlePhone",
  "closeLabel", "restoreLink", "redeemLink", "termsLink", "privacyLink",
  "plansFreeTitle", "plansUnlockTitle", "planSave", "billedYearly", "perMonthShort",
  "tryTitle", "tryToday", "tryDay", "tryRemind", "tryBill", "tryThenBilled", "noPaymentDue",
  "tryCta", "offerSpecialTitle", "offerClaimTrial", "offerTrialNote", "offerVsMonthly",
  "promoBand", "promoFooter", "offerTrialFoot",
] as const;

const TIME_UNITS = ["second", "minute", "hour", "day", "week", "month", "year"] as const;
const NO_SPACES: readonly Lang[] = ["ja", "zh-Hans", "zh-Hant", "th"];
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * CLDR's own unit words for the language, in every plural form `Intl` exposes here. The product
 * deliberately never formats measurements through `Intl` (lang.ts); this is a test oracle, not
 * product formatting. Matching a full word from its start rather than its end lets the same word catch
 * ordinary case inflections — Hindi `मिनटों`, Russian `минут` — without a per-language grammar.
 */
const localizedTimeWords = (lang: Lang): { word: string; exact: boolean }[] => {
  const tag = LANG_TAG[lang];
  const words = new Map<string, boolean>();
  for (const unit of TIME_UNITS) {
    const formatted = new Intl.NumberFormat(tag, { style: "unit", unit, unitDisplay: "long" });
    for (const n of [0, 1, 2, 5, 11]) {
      // ICU may give the long form as an abbreviation (`ம.` in Tamil before ICU 79). The dot is
      // stripped from the oracle word, so whether the raw CLDR form ended in one has to be kept here.
      const raw = formatted.format(n).toLocaleLowerCase(tag).replace(/[\p{Nd}\s]+/gu, "");
      const word = raw.replace(/[\p{P}]+/gu, "");
      if (!word) continue;
      const exact = raw.endsWith(".") || (word.match(/\p{L}/gu) ?? []).length === 1;
      words.set(word, (words.get(word) ?? true) && exact);
    }
  }
  return [...words].map(([word, exact]) => ({ word, exact }));
};

const hasLocalizedTimeWord = (lang: Lang, text: string): boolean => {
  const lower = text.toLocaleLowerCase(LANG_TAG[lang]);
  return localizedTimeWords(lang).some(({ word, exact }) => {
    if (NO_SPACES.includes(lang)) return lower.includes(word);
    // Full unit words keep prefix matching for inflections. Abbreviations and one-letter forms do not:
    // Tamil `ம.` must catch `ம.` without calling the ordinary word `மீண்டும்` a duration.
    const end = exact ? `(?![\\p{L}\\p{M}])` : "";
    return new RegExp(`(?<![\\p{L}\\p{M}])${escapeRe(word)}${end}`, "u").test(lower);
  });
};

describe("PAY_COPY", () => {
  it("has every key in every language", () => {
    for (const lang of LANGS_READY) {
      const copy = PAY_COPY[lang];
      expect(copy, lang).toBeDefined();
      for (const key of KEYS) {
        const value = copy![key as keyof typeof copy];
        for (const [sub, text] of typeof value === "object" ? Object.entries(value) : [["", value]]) {
          expect((text as string).length, `${lang}.${key}${sub ? "." + sub : ""}`).toBeGreaterThan(0);
        }
      }
    }
  });

  it("keeps every placeholder in every language", () => {
    // A dropped `{price}` renders the words around a hole — a plan card that cannot say what it
    // costs. The same class of bug `catalogArgs` catches for the migrated tables.
    const want: Record<string, readonly string[]> = {
      trialBadge: ["{days}"],
      pricePerYear: ["{price}"],
      pricePerMonth: ["{price}"],
      perMonthSave: ["{price}", "{percent}"],
      yearlySub: ["{trial}", "{price}"],
      monthlySub: ["{trial}", "{price}"],
      startTrial: ["{days}"],
      trialNote: ["{renewal}"],
      trialNotePhone: ["{renewal}"],
      offerOff: ["{percent}"],
      offerPrice: ["{price}"],
      offerPerMonth: ["{price}"],
      trialEndsNote: ["{renewal}"],
      plansFreeTitle: [],
      plansUnlockTitle: ["{app_name}"],
      planSave: ["{percent}"],
      billedYearly: ["{price}"],
      perMonthShort: ["{price}"],
      tryTitle: ["{app_name}"],
      tryDay: ["{day}"],
      tryBill: ["{renewal}"],
      tryThenBilled: ["{renewal}", "{date}"],
      tryCta: ["{price}"],
      offerTrialNote: ["{days}", "{renewal}"],
      offerTrialFoot: ["{days}", "{price}"],
      offerVsMonthly: ["{percent}"],
      promoBand: ["{percent}"],
      promoFooter: ["{price}", "{regular}"],
    };
    for (const lang of LANGS_READY) {
      const copy = PAY_COPY[lang]!;
      for (const [key, phs] of Object.entries(want)) {
        for (const ph of phs) {
          expect(copy[key as keyof typeof copy], `${lang}.${key}`).toContain(ph);
        }
      }
    }
  });

  it("gives every promo* string and offerTrialFoot exactly English's placeholders, in every language (ieat-app#3605, #3617)", () => {
    // Containment above misses the other direction: a translation that ADDS `{regular}` where the
    // English has none renders a literal brace the client never fills.
    const placeholders = (s: string) => [...s.matchAll(/\{\w+\}/g)].map((m) => m[0]).sort();
    for (const lang of LANGS_READY) {
      for (const key of ["promoBand", "promoFooter", "offerTrialFoot"] as const) {
        expect(placeholders(PAY_COPY[lang]![key]), `${lang}.${key}`).toEqual(placeholders(PAY_COPY.en[key]));
      }
    }
  });


  it("words a pending payment as unfinished rather than failed, in every language (calodex_app#5243)", () => {
    expect(PAY_COPY.en.purchasePendingTitle).toBe("Payment pending");
    expect(PAY_COPY.en.purchasePendingNote).toBe("The payment is still waiting for confirmation. Access opens when it goes through — there is no need to buy again.");
    for (const lang of LANGS_READY) {
      const copy = PAY_COPY[lang]!;
      expect(copy.purchasePendingTitle, `${lang}.purchasePendingTitle`).not.toMatch(/App Store|Google Play/i);
      expect(copy.purchasePendingNote, `${lang}.purchasePendingNote`).not.toMatch(/App Store|Google Play/i);
      // No clock is promised: the payment's own outcome decides, and the seven-day guard is a bound of ours,
      // never a time the user is told to expect access by. A digit is a duration whatever the language, and
      // the unit words are the language's own CLDR forms rather than English's four.
      expect(copy.purchasePendingTitle, `${lang}.purchasePendingTitle digit`).not.toMatch(/\p{Nd}/u);
      expect(copy.purchasePendingNote, `${lang}.purchasePendingNote digit`).not.toMatch(/\p{Nd}/u);
      expect(hasLocalizedTimeWord(lang, copy.purchasePendingTitle), `${lang}.purchasePendingTitle timing`).toBe(false);
      expect(hasLocalizedTimeWord(lang, copy.purchasePendingNote), `${lang}.purchasePendingNote timing`).toBe(false);
    }
    // The oracle's own proof: these added no digit, so the English-only pattern this replaced passed all three.
    expect(hasLocalizedTimeWord("ru", "Доступ откроется через несколько минут.")).toBe(true);
    expect(hasLocalizedTimeWord("de", "Der Zugriff wird innerhalb weniger Minuten freigeschaltet.")).toBe(true);
    expect(hasLocalizedTimeWord("ja", "数分以内にアクセスが開きます。")).toBe(true);
    expect(hasLocalizedTimeWord("hi", "कुछ मिनटों में एक्सेस खुल जाएगा।")).toBe(true);
    // ICU 78 abbreviates Tamil `hour` to `ம.`; that letter must not make `மீண்டும்` ("again") a time promise.
    expect(hasLocalizedTimeWord("ta", PAY_COPY.ta!.purchasePendingNote)).toBe(false);

    // The alert keeps each language's own paywall register: Indonesian speaks to `kamu`, Turkish to informal `sen`.
    expect(PAY_COPY.id!.purchasePendingNote).toContain("kamu");
    expect(PAY_COPY.id!.purchasePendingNote).not.toContain("Anda");
    expect(PAY_COPY.tr!.purchasePendingNote).toContain("satın almaya gerek yok");
    expect(PAY_COPY.tr!.purchasePendingNote).not.toContain("satın almanız");
    expect(PAY_COPY.es!.purchasePendingNote).toContain("El acceso se abrirá cuando se complete");
    expect(PAY_COPY.de!.purchasePendingNote).toContain("Der Zugriff wird freigeschaltet");
    expect(PAY_COPY.fr!.purchasePendingNote).toContain("Le paiement est toujours en attente de confirmation");
    expect(PAY_COPY.vi!.purchasePendingNote).toContain("Bạn sẽ có quyền truy cập");
    expect(PAY_COPY.nl!.purchasePendingNote).toContain("Je krijgt toegang zodra deze is gelukt");
    expect(PAY_COPY["zh-Hans"]!.purchasePendingNote).toContain("即可解锁访问权限");
    expect(PAY_COPY["zh-Hant"]!.purchasePendingNote).toContain("即可解鎖存取權限");
  });

  it("draws C's footer as the book does (pay-cal-c, ieat-app#3617)", () => {
    expect(PAY_COPY.en.offerTrialFoot.replace("{days}", "3").replace("{price}", "€19.99")).toBe("3 days free, then €19.99/year, renews automatically.");
  });

  it("uses natural spoken phrasing in paywall copy (ieat-app#3454)", () => {
    // Replaces stiff / literal machine-translation phrasing:
    // ja: plansUnlockTitle must say アンロック, not 解除 (cancel/release)
    expect(PAY_COPY.ja!.plansUnlockTitle).toContain("アンロック");
    expect(PAY_COPY.ja!.plansUnlockTitle).not.toContain("解除");
    // fr: noPaymentDue says "Rien à payer maintenant" (not "dû maintenant")
    expect(PAY_COPY.fr!.noPaymentDue).toBe("Rien à payer maintenant");
    // it: noPaymentDue says "Nessun pagamento adesso" (not "dovuto ora")
    expect(PAY_COPY.it!.noPaymentDue).toBe("Nessun pagamento adesso");
    // es: noPaymentDue says "No pagas nada ahora" (not "pendiente")
    expect(PAY_COPY.es!.noPaymentDue).toBe("No pagas nada ahora");
    // de: noPaymentDue says "Jetzt nichts zu zahlen" (not "Zahlung fällig")
    expect(PAY_COPY.de!.noPaymentDue).toBe("Jetzt nichts zu zahlen");
    // ru: offerSpecialTitle says "Специальное предложение"
    expect(PAY_COPY.ru!.offerSpecialTitle).toBe("Специальное предложение");
    // ru: plansUnlockTitle says "Дальше нужна подписка на {app_name}"
    expect(PAY_COPY.ru!.plansUnlockTitle).toBe("Дальше нужна подписка на {app_name}");
    // ro: offerClaimTrial does not use "Revendică"
    expect(PAY_COPY.ro!.offerClaimTrial).not.toContain("Revendică");
    // es: offerClaimTrial does not use "Canjea"
    expect(PAY_COPY.es!.offerClaimTrial).not.toContain("Canjea");
    // pt-BR: offerClaimTrial does not use "Resgatar"
    expect(PAY_COPY["pt-BR"]!.offerClaimTrial).not.toContain("Resgatar");
    // no: plansFreeTitle does not use "den gratis trialen"
    expect(PAY_COPY.no!.plansFreeTitle).not.toContain("den gratis trialen");
  });

  it("never restates the trial the CTA already named, in any language (ieat-app#3160)", () => {
    // `startTrial` owns the trial's length — "Try {days} days free" — and the terms line under it
    // opened with the same "{days} days free", saying it twice on one screen. The line keeps what
    // the store requires (the price after the trial, the period, auto-renew, the cancel path) but
    // must not restate the length: no `{days}` placeholder, and it cannot open with the badge's
    // own phrase — the rendered check also refuses a hardcoded restatement ("3 days free, then").
    for (const lang of LANGS_READY) {
      const copy = PAY_COPY[lang]!;
      const phrase = fill(copy.trialBadge, { days: "7" });
      for (const key of ["trialNote", "trialNotePhone"] as const) {
        expect(copy[key], `${lang}.${key}`).not.toContain("{days}");
        expect(fill(copy[key], { days: "7", renewal: "X" }).startsWith(phrase), `${lang}.${key}`).toBe(false);
      }
    }
  });

  it("draws the boards' words in English", () => {
    const en = payCopyFor("en" as Lang);
    // pay-plans
    expect(en.plansTitle).toBe("Know if every meal fits");
    expect(en.plansHeroAlt).toBe("Salmon, rice and greens on a plate");
    expect(en.planYearly).toBe("Yearly");
    expect(en.planMonthly).toBe("Monthly");
    expect(en.trialBadge).toBe("{days} days free");
    expect(en.pricePerYear).toBe("{price} a year");
    expect(en.pricePerMonth).toBe("{price} a month");
    // pay-paywall (phone): the benefits, the yearly sub-line, the captions, the free-meal card
    expect(en.perMonthSave).toBe("{price}/month · save {percent}");
    expect(en.benefitPhoto).toBe("One photo logs a meal");
    expect(en.benefitPlan).toBe("Every meal checked against your plan");
    expect(en.benefitChat).toBe("Ask Calodex about your day");
    expect(en.yearlySub).toBe("{trial}, {price} a year");
    expect(en.monthlySub).toBe("{trial}, {price} a month");
    expect(en.startTrial).toBe("Try {days} days free");
    expect(en.trialNote).toBe("Then {renewal} after the trial. Renews automatically until cancelled. Cancel any time in Profile › Subscription.");
    expect(en.trialNotePhone).toBe("Then {renewal} after the trial. Renews automatically until cancelled. Cancel in Settings › Apple ID › Subscriptions at least 24 hours before the trial ends. We'll remind you before the trial ends.");
    // pay-gift
    expect(en.giftTitle).toBe("We have a gift for you");
    expect(en.giftAlt).toBe("A wrapped gift box");
    expect(en.giftNote).toBe("One offer, shown only this once.");
    expect(en.giftOpen).toBe("Open");
    // pay-ultra
    expect(en.offerTitle).toBe("Your gift: yearly, for less");
    expect(en.offerAlt).toBe("Porridge with berries");
    expect(en.offerOff).toBe("{percent} off");
    expect(en.offerPrice).toBe("{price} / year");
    expect(en.offerPerMonth).toBe("≈ {price} a month");
    expect(en.offerClaim).toBe("Claim");
    expect(en.offerDecline).toBe("No thanks");
    expect(en.offerNote).toBe("Billed yearly. Cancel any time");
    // pay-catching-up
    expect(en.storeThanks).toBe("Thanks, the store has it");
    expect(en.catchingUp).toBe("Your account is catching up. A few seconds.");
    expect(en.subscribingPhone).toBe("Subscribing");
    // pay-welcome
    expect(en.welcomeTitle).toBe("You’re all set");
    expect(en.welcomeSub).toBe("Every meal gets an honest answer now, and your plan moves when your weight does.");
    expect(en.welcomeBack).toBe("Back to today");
    // pay-dock / pay-lapsed (phone, ieat-app#2816): one full-width goal-worded button
    expect(en.goalCtaPhone).toEqual({ lose: "Start losing weight", gain: "Start gaining weight", maintain: "Keep my weight", none: "Count calories" });
    expect(en.subscribePhone).toBe("Subscribe");
    // pay-var-c (#3443): after a decline Home shows one calm line over "See plans"
    expect(en.seePlansPhone).toBe("See plans");
    expect(en.heldTitle).toBe("Not logged yet");
    expect(en.heldNote).toBe("We'll log it when you subscribe.");
    // pay-trial-ends (phone and web): the one reminder, named from the board
    expect(en.trialEnds).toBe("Your free trial ends tomorrow");
    expect(en.trialEndsNote).toBe("Then {renewal}. Cancel today and nothing is charged.");
    expect(en.trialEndsCancel).toBe("Cancel today and nothing is charged.");
    expect(en.renewsLabelPhone).toBe("Renews");
    // pay-lapsed (phone)
    expect(en.lapsedTitlePhone).toBe("Your subscription has ended");
    // every modal board's chrome and the legal footer
    expect(en.closeLabel).toBe("Close");
    expect(en.restoreLink).toBe("Restore");
    expect(en.redeemLink).toBe("Redeem code");
    expect(en.termsLink).toBe("Terms");
    expect(en.privacyLink).toBe("Privacy");
    // pay-cal-a-newyear (ieat-app#3605): A's band and footer while the promotion is live; the board's words.
    expect(fill(en.promoBand, { percent: paywallPercent(50, "en") }).toUpperCase()).toBe("NEW YEAR \u221250%");
    expect(fill(en.promoFooter, { price: "€19.99", regular: "€39.99" })).toBe("€19.99 first year, then €39.99/year. Cancel any time.");
  });

  it("names the redeem-code foot link in the ruled languages (ieat-app#3694)", () => {
    expect(PAY_COPY.en.redeemLink).toBe("Redeem code");
    expect(PAY_COPY.de!.redeemLink).toBe("Code einlösen");
    expect(PAY_COPY.ru!.redeemLink).toBe("Ввести промокод");
    for (const lang of LANGS_READY) {
      expect(PAY_COPY[lang]!.redeemLink, lang).toBeTruthy();
    }
  });

  it("carries no claim the gate refuses, in any of the eight", () => {
    // The paywall is the most-attended copy in the product — a discount that overstates itself is
    // exactly what `exclusivity`/`guarantee` exist to stop, so the sweep runs here by name rather
    // than trusting a reviewer to notice.
    for (const lang of LANGS_READY) {
      // Flatten nested records so CLAIM_EXEMPTIONS can name a leaf (`PAY_COPY.goalCtaPhone.lose`).
      const fields: Record<string, string> = {};
      for (const [key, value] of Object.entries(PAY_COPY[lang]!)) {
        if (typeof value === "object") for (const [sub, text] of Object.entries(value)) fields[`PAY_COPY.${key}.${sub}`] = text as string;
        else fields[`PAY_COPY.${key}`] = value;
      }
      expect(lintCopy(fields), lang).toEqual([]);
    }
  }, 30_000);
});

describe("renewsPlain (ieat-app#3465)", () => {
  it("is the price-free auto-renew line in every language", () => {
    for (const lang of LANGS_READY) {
      const line = PAY_COPY[lang]!.renewsPlain;
      expect(line, lang).toBeTruthy();
      expect(line, lang).not.toMatch(/[{}\p{Nd}\p{Sc}]/u);
      expect(lintCopy({ "PAY_COPY.renewsPlain": line }), lang).toEqual([]);
    }
  });
});

// ieat-app#3628: `{days}` is filled with a bare number, so a count noun after it must agree with
// every count the store sells. SOLD is what is sold today (the 3-day trial, the 7-day promotion
// trial); a new length added here goes red wherever the copy cannot carry it. Czech and Slovak
// decline the noun by count (1 den/deň, 2–4 dny/dni, 5+ dní), so their strings use the
// abbreviation they already ship ("d" / "d.") instead of a declined noun.
describe("trial-day counts agree with the noun after them (ieat-app#3628)", () => {
  const SOLD = [3, 7];
  const KEYS = ["introTitle", "offerTrialFoot", "offerTrialNote", "startTrial", "trialBadge", "trialPromise"] as const;
  // `\b` is ASCII-only in JS, so "dní" never ends on one: the noun is closed by "not a letter" instead.
  const word = (n: number, nouns: string) => new RegExp(`(?<![\\p{L}\\d])${n} (${nouns})(?!\\p{L})`, "u");
  const wrong: Record<string, (n: number) => RegExp> = {
    // "po dobu 3 dnů" is the genitive plural, right for every count from 2.
    cs: (n) => word(n, n === 1 ? "dny|dní|dnů" : n <= 4 ? "den|dní" : "den|dny"),
    sk: (n) => word(n, n === 1 ? "dni|dní" : n <= 4 ? "deň|dní" : "deň|dni"),
  };

  for (const [lang, bad] of Object.entries(wrong)) {
    it(`${lang}: no declined day noun disagrees with a sold count`, () => {
      const copy = PAY_COPY[lang as keyof typeof PAY_COPY]!;
      for (const key of KEYS) {
        for (const n of SOLD) {
          const s = copy[key].replaceAll("{days}", String(n));
          expect(s, `${lang}.${key} at ${n}`).not.toMatch(bad(n));
        }
      }
    });
  }
});

// calodex_app#5201: on Android the exit offer's renewal text and the purchase thanks name
// Google Play, not the App Store — in every language, in one table. The surface is chosen where
// the copy is built (payCopyFor), never where it is drawn, so an .tsx cannot pick the wrong
// store by forgetting to branch.
describe("payCopyFor store surface (calodex_app#5201)", () => {
  it("android swaps exactly storeThanks, and only where it differs (it, id)", () => {
    // `t` brands the table at runtime, so the ios contract is the surfaced copy itself: android
    // must differ from ios in storeThanks for Italian and Indonesian and in NOTHING anywhere else.
    for (const lang of LANGS_READY) {
      const ios = payCopyFor(lang, "ios");
      const android = payCopyFor(lang, "android");
      if (lang === "it" || lang === "id") {
        expect(android.storeThanks, `${lang} android thanks`).toBe(ios.storeThanksAndroid!);
        expect(android.storeThanks, `${lang} android names the store`).toContain("Google Play");
        expect(android.storeThanks, `${lang} android`).not.toContain("App Store");
        expect(ios.storeThanks, `${lang} ios keeps its store`).toContain("App Store");
      } else {
        expect((ios as { storeThanksAndroid?: string }).storeThanksAndroid, `${lang} carries no android key`).toBeUndefined();
        expect(android.storeThanks, `${lang} android thanks`).toBe(ios.storeThanks);
      }
      for (const key of Object.keys(ios) as (keyof typeof ios)[]) {
        if (key === "storeThanks" || key === "storeThanksAndroid") continue;
        expect(android[key], `${lang} android ${key}`).toEqual(ios[key]);
      }
    }
  });

  it("no ios store string names Google Play, in any language", () => {
    for (const lang of LANGS_READY) {
      expect(payCopyFor(lang, "ios").storeThanks, `${lang} ios thanks`).not.toContain("Google Play");
    }
  });

  it("the default surface is ios everywhere but an Android runtime", () => {
    expect(payCopyFor("en").offerTrialNote).toBe(PAY_COPY.en.offerTrialNote);
  });

  it("detects the Android runtime with no surface argument (v-rv1309)", () => {
    // The one test that fails when DETECTION breaks — a default of ios or a misspelt comparison
    // both stay green under every other test here, because they all pass the surface explicitly.
    const before = process.env.EXPO_OS;
    try {
      process.env.EXPO_OS = "android";
      expect(payCopyFor("id").storeThanks).toBe(PAY_COPY.id!.storeThanksAndroid!);
      process.env.EXPO_OS = "ios";
      expect(payCopyFor("id").storeThanks).toBe(PAY_COPY.id!.storeThanks);
    } finally {
      if (before === undefined) delete process.env.EXPO_OS;
      else process.env.EXPO_OS = before;
    }
  });

  it("the EXPO_OS read is a plain member expression, or babel never inlines it", async () => {
    // expo's define-plugin visits MemberExpression only: `process.env?.EXPO_OS` would survive the
    // transform unread, and Android would silently draw the ios copy — with every test here green,
    // because no test runtime is Metro. The pin reads the source the transform reads.
    const source = await Bun.file(new URL("./pay-copy.ts", import.meta.url).pathname).text();
    const impl = source.split("\n").filter((l) => l.includes("EXPO_OS") && l.includes("typeof process"));
    expect(impl.length).toBe(1);
    expect(impl[0]).toContain("process.env.EXPO_OS");
    expect(impl[0]).not.toContain("env?.");
  });
});

describe("the subscribe dock and a refused photo", () => {
  const pay = payCopyFor("en");

  it("the dock: the goal's words; with no goal, free days only when the store said so", () => {
    for (const free of ["free", "used", "unknown", "promo"] as const) {
      expect(dockLabel(pay, "lose", free)).toBe(pay.goalCtaPhone.lose);
      expect(dockLabel(pay, null, free)).toBe(free === "free" ? pay.plansFreeTitle : pay.subscribePhone);
    }
  });

  it("a refused photo: the note only while a subscription is needed, the title alone while the server catches up", () => {
    expect(heldPhotoWords(pay, { blocked: true, paid: false })).toEqual({ title: pay.heldTitle, note: pay.heldNote });
    expect(heldPhotoWords(pay, { blocked: true, paid: true })).toEqual({ title: pay.heldTitle, note: null });
    expect(heldPhotoWords(pay, { blocked: false, paid: false })).toBeNull();
    // Analyses granted while the store's money waits: no dock stands, so the row keeps Try again.
    expect(heldPhotoWords(pay, { blocked: false, paid: true })).toBeNull();
  });

  it("the web's dock reads free days from the plans it sells, by the plans page's own rule", () => {
    const yearly = (trialDays: number) => ({ yearly: { trialDays }, promoYearly: null });
    expect(webFreeDays(yearly(3), false)).toBe("free");
    expect(webFreeDays(yearly(0), false)).toBe("used");
    expect(webFreeDays(yearly(3), true)).toBe("used");
    expect(webFreeDays({ yearly: { trialDays: 3 }, promoYearly: { percent: 40 } }, false)).toBe("promo");
    expect(webFreeDays({ yearly: null, promoYearly: null }, false)).toBe("unknown");
    expect(webFreeDays(undefined, false)).toBe("unknown");
    expect(offersFreeDays({ trialDays: 3 }, true)).toBe(false);
  });
});
