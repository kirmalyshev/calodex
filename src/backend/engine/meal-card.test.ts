// Creator 2/3 (ieat-app#3876): the server-rendered share card — both sizes, the dish-only rule,
// per-user scoping, and the no-photo fallback.

import { beforeEach, describe, expect, it, spyOn } from "bun:test";
import { grantEveryAccount } from "../dev/grant.ts";
import { UNIT_KCAL, localDate, mealCardCopyFor, mealCopyFor } from "@eait/shared";
import { configDefaults, type Config } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { memoryStore } from "../store.memory.ts";
import type { Store } from "../store.ts";
import { fakePush } from "../push/fake.ts";
import { logMail } from "../mail/log.ts";
import { FONT_FILES, mealCard, mealCardSvg, renderMealCardPng, type MealCardInput } from "./meal-card.ts";
import { fallbackFontFiles, fallbackPacksForText, missingFallbackCoverage, type PackKey } from "./meal-card-fonts.ts";
import { tofuCount } from "./meal-card-glyphs.ts";
import { MealCardRenderBusyError } from "./meal-card-render.ts";
import { CARD_REFERENCE_NAMES } from "./card-font-coverage.ts";
import { shareCardSupported } from "@eait/shared";
import { LANGS } from "@eait/shared";
import type { EngineDeps } from "./index.ts";

const CONFIG: Config = {
  ...configDefaults(),
  port: 0, databaseUrl: "memory://test",
  llmProvider: "demo", llmModel: "demo", llmApiKey: "unused",
  publicApiUrl: "https://api.test",
  landingUrl: "https://calodex.test",
};

let store: Store;
const makeDeps = (): EngineDeps => ({ store, config: CONFIG, llm: demoPorts(), push: fakePush(), mail: logMail() });

const png1x1 = (): Uint8Array => Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
const dimensions = (png: Uint8Array): { width: number; height: number } => {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
};

const input = (photo?: MealCardInput["photo"]): MealCardInput => ({
  name: "Salmon, rice, greens",
  kcal: 540,
  protein_g: 34,
  carbs_g: 48,
  fat_g: 23,
  lang: "en",
  basis: "meal as logged",
  link: "https://calodex.test/r/K7M2QD",
  items: [
    { name: "Salmon", grams: 140, kcal: 285 },
    { name: "Rice", grams: 160, kcal: 205 },
    { name: "Greens", grams: 140, kcal: 50 },
  ],
  ...(photo ? { photo } : {}),
});

async function onboard(): Promise<string> {
  const { userId } = await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
  return userId;
}

const countedScanText = (text: string, count: () => void): string => {
  const counted = new String(text);
  Object.defineProperty(counted, Symbol.iterator, {
    value: function* () {
      for (const ch of text) {
        count();
        yield ch;
      }
    },
  });
  return counted as unknown as string;
};

const seedMeal = async (userId: string, withPhoto = true): Promise<string> => {
  const id = crypto.randomUUID();
  await store.insertMeal({
    id, user_id: userId, ts: new Date().toISOString(), date: localDate("Europe/Berlin"),
    isFood: true, items: [{ name: "Salmon", grams: 140 }, { name: "Rice", grams: 150 }, { name: "Greens", grams: 90 }],
    kcal: 540, protein_g: 34, carbs_g: 48, fat_g: 23, satfat_g: 4, fiber_g: 5, sugar_g: 2,
    sodium_mg: 400, verdicts: { weight: "bad", ldl: "bad", kidneys: "warn" }, healthScore: null, confidence: "high", notes: "", corrected: false,
    model: "test",
  });
  if (withPhoto) await store.putPhotos(userId, id, [{ mime: "image/png", bytes: png1x1() }]);
  return id;
};

beforeEach(() => { store = grantEveryAccount(memoryStore(), 1_000_000); });

describe("share card options (q168)", () => {
  it("drops every calorie figure, badge and ingredient rows, when calories are off", () => {
    const svg = mealCardSvg({ ...input(), showKcal: false }, "post");
    for (const figure of ["kcal", "285", "205", ">540<"]) expect(svg).not.toContain(figure);
    expect(svg).toContain("140g");
  });

  const typed = ["Yum 🍣🔥 👨‍👩‍👧 🇩🇪 1️⃣", "طبق لذيذ Yum", "Dinner स्वादिष्ट खाना", "বাংলা ਪੰਜਾਬੀ ગુજરાતી ଓଡ଼ିଆ", "தமிழ் తెలుగు ಕನ್ನಡ മലയാളം", "親子丼 🍣"];

  it("draws typed emoji, Arabic and Indic text with no missing glyph", async () => {
    const plain = await renderMealCardPng({ ...input(), items: [] }, "post");
    for (const text of typed) {
      expect(tofuCount(text, FONT_FILES[3]!, "en"), text).toBe(0);
      expect(mealCardSvg({ ...input(), items: [], text }, "post"), text).toContain("<path transform=");
      const png = await renderMealCardPng({ ...input(), items: [], text }, "post");
      expect(Buffer.from(png).equals(Buffer.from(plain)), text).toBe(false);
    }
    expect(mealCardSvg({ ...input(), items: [{ name: "Sushi 🍣", grams: 80, kcal: 70 }] }, "post")).toContain("<path transform=");
  });

  it("renders a text or dish name carrying characters XML cannot", async () => {
    const bad = "a\uFFFEb\uFFFF\u0001\uD800c";
    const png = await renderMealCardPng({ ...input(), text: bad, items: [{ name: bad, grams: 10, kcal: 5 }] }, "post");
    expect(dimensions(png)).toEqual({ width: 1080, height: 1350 });
  });

  it("removes the frame, removes the kcal badge, and draws a custom text instead of the dish name", () => {
    const base = mealCardSvg(input(), "post");
    expect(base).toContain("<path"); // frame corners + badge are drawn by default
    const noFrame = mealCardSvg({ ...input(), showFrame: false }, "post");
    expect(noFrame.length).toBeLessThan(base.length);
    expect(noFrame).toContain("540");
    const noKcal = mealCardSvg({ ...input(), showKcal: false }, "post");
    expect(noKcal.length).toBeLessThan(base.length);
    expect(noKcal).not.toContain(">540<");
    expect(noKcal).toContain("34 G");
    const texted = mealCardSvg({ ...input(), text: "A <3 & B" }, "post");
    expect(texted).toContain("A &lt;3 &amp; B");
    expect(texted).not.toContain("Salmon, rice,");
    const both = mealCardSvg({ ...input(), showName: true, text: "Mine" }, "post");
    expect(both).toContain(">Mine<");
    expect(both).not.toContain("Salmon, rice,");
  });
});

describe("the server-rendered meal share card (#3876)", () => {
  it("draws the dish, kcal, macros, mark and link — never verdicts, health score or goal", () => {
    const svg = mealCardSvg({ ...input({ mime: "image/png", bytes: png1x1() }), showName: true }, "story");
    expect(svg).toContain("<image");
    for (const wanted of ["Salmon, rice,", "greens", "540", "34 G", "48 G", "23 G", "PROTEIN", "CARBS", "FAT", "calodex", "calodex.test/r/K7M2QD", "meal as logged"]) {
      expect(svg).toContain(wanted);
    }
    const renderedText = [...svg.matchAll(/>([^<>]+)</g)].map((m) => m[1]).join(" ");
    for (const forbidden of ["verdict", "health score", "Health score", "goal", "42", "high", "Calories high"]) {
      expect(renderedText).not.toContain(forbidden);
    }
  });



  it("uppercases macro labels with the card locale's casing rules", () => {
    const svg = mealCardSvg({ ...input(), lang: "tr" }, "post");
    expect(svg).toContain("PROTEİN");
    expect(svg).toContain("KARBONHİDRAT");
    expect(svg).toContain("YAĞ");
    expect(svg).not.toContain("PROTEIN");
  });

  it("keeps every macro pill inside the margins and clear of the ingredient cards in every card language", () => {
    for (const lang of LANGS.filter(shareCardSupported)) {
      for (const format of ["story", "post"] as const) {
        const svg = mealCardSvg({ ...input(), lang }, format);
        const boxes = [...svg.matchAll(/<rect x="([0-9.]+)" y="([0-9.]+)" width="([0-9.]+)" height="86" rx="43" fill="rgba\(255,255,255,\.96\)" stroke="#1b7a45"/g)]
          .map((m) => ({ x: Number(m[1]), width: Number(m[3]) }));
        expect(boxes, `${lang}/${format}`).toHaveLength(3);
        for (const box of boxes) {
          expect(box.x, `${lang}/${format} left`).toBeGreaterThanOrEqual(64);
          expect(box.x + box.width, `${lang}/${format} right`).toBeLessThanOrEqual(600);
        }
      }
    }
  });

  it("leaves the dish name off by default and renders counted ingredient rows", () => {
    const svg = mealCardSvg(input({ mime: "image/png", bytes: png1x1() }), "post");
    expect(svg).not.toContain("Salmon, rice, greens");
    for (const wanted of ["Salmon", "285kcal · 140g", "Rice", "205kcal · 160g", "Greens", "50kcal · 140g", "34 G", "PROTEIN"]) {
      expect(svg).toContain(wanted);
    }
  });

  it("does not leak the hidden dish name through a one-item ingredient card", () => {
    const one = { ...input(), name: "A very long salmon rice bowl with greens", items: [{ name: "A very long salmon rice bowl with greens", grams: 380, kcal: 540 }] };
    const hidden = mealCardSvg(one, "post");
    expect(hidden).not.toContain("A very long salmon rice bowl with greens");
    expect(hidden).toContain("540kcal · 380g");
    const shown = mealCardSvg({ ...one, showName: true }, "post");
    expect(shown).toContain("bowl with greens");
  });

  it("wraps a long ingredient name inside its counted card instead of clipping it away", () => {
    const svg = mealCardSvg({ ...input(), items: [{ name: "Egg, peanuts & anchovies", grams: 80, kcal: 70 }] }, "post");
    expect(svg).toContain("Egg, peanuts &amp;");
    expect(svg).toContain("anchovies");
    expect(svg).not.toContain("anc…");
  });

  it("never draws a typed item's storage-unit grams", () => {
    const svg = mealCardSvg({ ...input(), items: [{ name: "Typed lunch", grams: 100, kcal: 500, typed: true }] }, "post");
    expect(svg).toContain("Typed lunch");
    expect(svg).toContain("500kcal");
    expect(svg).not.toContain("100 g");
  });

  it("renders the dish only when asked and clamps a long name to two lines", () => {
    const long = "French toast with mixed berries, maple syrup, icing sugar, toasted nuts and whipped cream";
    const svg = mealCardSvg({ ...input(), name: long, showName: true }, "post");
    expect(svg).toContain("French toast");
    expect(svg).toContain("…");
    expect((svg.match(/<text x="64" y="\d+" font-size="56" font-weight="800"/g) ?? []).length).toBeLessThanOrEqual(2);
  });

  it("breaks a very long unbroken dish name instead of letting it escape the card", () => {
    const svg = mealCardSvg({ ...input(), name: "x".repeat(100), showName: true }, "post");
    const titleLines = [...svg.matchAll(/<text x="64" y="\d+" font-size="56" font-weight="800"[^>]*>([^<]+)<\/text>/g)].map((m) => m[1]!);
    expect(titleLines.length).toBeGreaterThan(0);
    expect(titleLines.length).toBeLessThanOrEqual(2);
    for (const line of titleLines) expect([...line].length).toBeLessThanOrEqual(34);
    expect(titleLines.some((line) => line.endsWith("…"))).toBe(true);
  });

  it("covers and renders CJK, Korean and Thai card text without tofu", async () => {
    const cases = Object.entries(CARD_REFERENCE_NAMES).map(([lang, name]) => ({ lang: lang as (typeof LANGS)[number], name }));
    for (const c of cases) {
      const mc = mealCopyFor(c.lang);
      const copy = mealCardCopyFor(c.lang);
      const text = [c.name, copy.basisMeal, mc.macroProtein, mc.macroCarbs, mc.macroFat].join(" ");
      expect(missingFallbackCoverage(text, c.lang)).toEqual([]);
      // Fixed copy must not move to another regional face merely because the cross-script fallback
      // exists: the preferred pack is first and is sufficient for this locale's own card text.
      const packs = fallbackPacksForText(text, c.lang);
      if (c.lang === "ja" || c.lang === "zh-Hans" || c.lang === "zh-Hant" || c.lang === "ko") {
        const primary = ({ ja: "jp", "zh-Hans": "sc", "zh-Hant": "tc", ko: "kr" } as Record<string, PackKey>)[c.lang]!;
        expect(packs[1]).toBe(primary);
        expect(missingFallbackCoverage(text, c.lang, ["base", primary])).toEqual([]);
      }
      const png = await renderMealCardPng({ ...input(), lang: c.lang, name: c.name, basis: copy.basisMeal, showName: true }, "post");
      expect(dimensions(png)).toEqual({ width: 1080, height: 1350 });
      // The raster itself, not metadata: without the fallback files the same card must render
      // differently (tofu boxes or nothing), so a resvg/font-loading regression fails here even
      // though the coverage check above still passes. FONT_FILES alone carries no CJK or Thai.
      const bare = await renderMealCardPng({ ...input(), lang: c.lang, name: c.name, basis: copy.basisMeal, showName: true }, "post", FONT_FILES);
      expect(Buffer.from(png).equals(Buffer.from(bare))).toBe(false);
    }
  });

  it("covers every fixed string the card renders in every supported locale", () => {
    for (const lang of LANGS.filter(shareCardSupported)) {
      const mc = mealCopyFor(lang);
      const copy = mealCardCopyFor(lang);
      const text = [
        UNIT_KCAL[lang], copy.basisMeal, mc.macroProtein, mc.macroCarbs, mc.macroFat,
        "calodex", "eait.fit/r/abc123", "0123456789·",
      ].join(" ");
      expect(missingFallbackCoverage(text, lang), lang).toEqual([]);
    }
  });

  it("covers everyday meal names in the supported non-Montserrat scripts", () => {
    // These stand for what the user types: standard-input characters, loanwords and food-domain
    // characters rather than sentences copied out of the product's localized tables.
    const cases = [
      ["ja", "鮭の塩焼き"], ["ja", "鰻重"], ["ja", "蕎麦"], ["ja", "餃子"], ["ja", "炒飯"],
      ["ja", "牡蠣フライ"], ["ja", "蒟蒻"], ["ja", "牛蒡"], ["ja", "檸檬"], ["ja", "筍"], ["ja", "鰤大根"],
      ["ja", "咲く"], ["ja", "ハンバーグ★"], ["ja", "おにぎり○"], ["ja", "ご飯♪"],
      ["zh-Hans", "粽子"], ["zh-Hans", "馄饨"], ["zh-Hans", "麻辣烫"], ["zh-Hans", "煎饼果子"],
      ["zh-Hans", "蓝莓"], ["zh-Hans", "枸杞"], ["zh-Hans", "藜麦"], ["zh-Hans", "炖牛肉"],
      ["zh-Hans", "涮羊肉"], ["zh-Hans", "鲫鱼"], ["zh-Hans", "糍粑"], ["zh-Hans", "肉夹馍"], ["zh-Hans", "螺蛳粉"],
      ["zh-Hans", "热情"],
      ["zh-Hant", "餛飩"], ["zh-Hant", "螃蟹"], ["zh-Hant", "滷肉飯"], ["zh-Hant", "鍋貼"],
      ["zh-Hant", "碗粿"], ["zh-Hant", "粄條"], ["zh-Hant", "藜麥"], ["zh-Hant", "台灣"],
      ["ko", "김치찌개"], ["ko", "칼국수"], ["ko", "삼겹살"], ["ko", "떡볶이"], ["ko", "똠얌꿍"],
      ["ko", "김밥ㅋㅋ"], ["ko", "라면 ①"],
      ["th", "ผัดกะเพรา"], ["th", "ข้าวซอยไก่"],
      ["fr", "crème brûlée"], ["ru", "борщ"], ["el", "σουβλάκι"], ["uk", "пʼять"],
    ] as const;
    for (const [lang, name] of cases) expect(missingFallbackCoverage(name, lang), `${lang}: ${name}`).toEqual([]);
  });

  it("covers hanzi meal names across locale and script boundaries", async () => {
    const cases = [
      ["ko", "麻婆豆腐"], ["en", "親子丼"], ["zh-Hans", "牛肉麵"],
      ["zh-Hant", "寿司"], ["fr", "小籠包"],
    ] as const;
    for (const [lang, name] of cases) expect(missingFallbackCoverage(name, lang), `${lang}: ${name}`).toEqual([]);
    const rendered = await renderMealCardPng({ ...input(), lang: "en", name: "親子丼", showName: true }, "post");
    const bare = await renderMealCardPng({ ...input(), lang: "en", name: "親子丼", showName: true }, "post", FONT_FILES);
    expect(Buffer.from(rendered).equals(Buffer.from(bare))).toBe(false);
  });

  it("reads exact glyph coverage rather than a unicode-range chunk's metadata", () => {
    // 龥 (U+9FA5) sits in a generated Japanese chunk because common neighbours do, but it is outside
    // the common-input corpus. A range-metadata check would call it covered; the exact subset does not.
    expect(missingFallbackCoverage("龥", "ja")).toEqual(["龥"]);
  });

  it("resolves warm Japanese fallback fonts without scanning every character again", async () => {
    const ja = { ...input(), lang: "ja", name: "親子丼と味噌汁", basis: mealCardCopyFor("ja").basisMeal } as const;
    const scan = mealCardSvg(ja, "post").replace(/href="data:[^"]*"/g, 'href=""');
    let scanned = 0;
    const counted = countedScanText(scan, () => { scanned += 1; });
    const cold = await fallbackFontFiles(counted, "ja");
    expect(scanned).toBeGreaterThan(0);
    expect(cold.length).toBeGreaterThan(0);
    scanned = 0;
    const warm = await fallbackFontFiles(counted, "ja");
    expect(scanned).toBe(0);
    expect(warm).toEqual(cold);
  });

  it("keeps warm fallback font resolution specific to the profile language", async () => {
    let scanned = 0;
    const counted = countedScanText("親子丼", () => { scanned += 1; });
    const ja = await fallbackFontFiles(counted, "ja");
    expect(scanned).toBeGreaterThan(0);
    scanned = 0;
    const en = await fallbackFontFiles(counted, "en");
    expect(scanned).toBeGreaterThan(0);
    expect(en).not.toEqual(ja);
  });

  it("offers no card in the locales the renderer cannot shape, and one in every other script", () => {
    for (const lang of ["hi", "mr", "bn", "gu", "kn", "ml", "or", "pa", "ta", "te", "ar"] as const) {
      expect(shareCardSupported(lang)).toBe(false);
    }
    for (const lang of LANGS) {
      expect(shareCardSupported(lang)).toBe(!["hi", "mr", "bn", "gu", "kn", "ml", "or", "pa", "ta", "te", "ar"].includes(lang));
    }
  });

  it("keeps the event loop responsive while Japanese fallback fonts resolve", async () => {
    const ja = { ...input(), lang: "ja", name: "親子丼と味噌汁", basis: mealCardCopyFor("ja").basisMeal } as const;
    await renderMealCardPng(ja, "post");
    // The mechanism that kept the old <75 ms bound true: each render is posted to a worker, so a
    // task queued behind the four of them runs on this thread before the first PNG comes back.
    const posted = spyOn(Worker.prototype, "postMessage");
    const order: string[] = [];
    try {
      const renders = [...Array(4)].map(() => renderMealCardPng(ja, "post").then((png) => {
        order.push("render");
        return png;
      }));
      const queued = Bun.sleep(0).then(() => { order.push("loop"); });
      const pngs = await Promise.all(renders);
      await queued;
      expect(posted).toHaveBeenCalledTimes(4);
      for (const png of pngs) expect(dimensions(png)).toEqual({ width: 1080, height: 1350 });
      expect(order[0]).toBe("loop");
    } finally {
      posted.mockRestore();
    }
  });

  it("renders Story at 1080×1920 and Post at 1080×1350 as PNG", async () => {
    const story = await renderMealCardPng(input({ mime: "image/png", bytes: png1x1() }), "story");
    const post = await renderMealCardPng(input({ mime: "image/png", bytes: png1x1() }), "post");
    expect(Array.from(story.slice(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(dimensions(story)).toEqual({ width: 1080, height: 1920 });
    expect(dimensions(post)).toEqual({ width: 1080, height: 1350 });
  });

  it("renders without a photo rather than embedding a broken image", async () => {
    const svg = mealCardSvg(input(), "post");
    expect(svg).not.toContain("<image");
    const png = await renderMealCardPng(input(), "post");
    expect(dimensions(png)).toEqual({ width: 1080, height: 1350 });
  });

  it("falls back to the no-photo card for a broken WebP photo", () => {
    const svg = mealCardSvg(input({ mime: "image/webp", bytes: Uint8Array.from([82, 73, 70, 70]) }), "post");
    expect(svg).not.toContain("<image");
    expect(svg).toContain("#5f665e");
  });





  it("reads only the caller's meal and photo, and another user's meal id is absent", async () => {
    const deps = makeDeps();
    const owner = await onboard();
    const stranger = await onboard();
    const id = await seedMeal(owner);
    expect(await mealCard(deps, stranger, id, "story")).toBeNull();
    const card = await mealCard(deps, owner, id, "story");
    expect(card && "mime" in card ? card.mime : null).toBe("image/png");
    expect(card && "bytes" in card ? dimensions(card.bytes) : null).toEqual({ width: 1080, height: 1920 });
  });

  it("uses the meal as logged until portions land, and still renders a photo-less meal", async () => {
    const deps = makeDeps();
    const owner = await onboard();
    const id = await seedMeal(owner, false);
    const card = await mealCard(deps, owner, id, "post");
    expect(card && "bytes" in card ? dimensions(card.bytes) : null).toEqual({ width: 1080, height: 1350 });
  });

  it("renders the portions basis the switch selected, and refuses per-100g without weighed grams", async () => {
    const deps = makeDeps();
    const owner = await onboard();
    const id = await seedMeal(owner, false);
    await store.updateMeal(owner, id, { portions: { count: 4 } });
    const portion = await mealCard(deps, owner, id, "post", "portion");
    const whole = await mealCard(deps, owner, id, "post", "whole");
    const per100 = await mealCard(deps, owner, id, "post", "per100g");
    expect(portion && "bytes" in portion).toBe(true);
    expect(whole && "bytes" in whole).toBe(true);
    expect(per100 && "bytes" in per100).toBe(true);
    if (!portion || !("bytes" in portion) || !whole || !("bytes" in whole) || !per100 || !("bytes" in per100)) throw new Error("expected cards");
    expect(Buffer.from(whole.bytes).equals(Buffer.from(portion.bytes))).toBe(false);
    expect(Buffer.from(per100.bytes).equals(Buffer.from(portion.bytes))).toBe(false);

    const typedId = crypto.randomUUID();
    await store.insertMeal({
      id: typedId, user_id: owner, ts: new Date().toISOString(), date: localDate("Europe/Berlin"),
      isFood: true, items: [{ name: "typed meal", grams: 100, typed: true }],
      kcal: 500, protein_g: 20, carbs_g: 50, fat_g: 20, satfat_g: 4, fiber_g: 5, sugar_g: 2,
      sodium_mg: 400, verdicts: {}, healthScore: null, confidence: "low", notes: "", corrected: false,
      model: "test", portions: { count: 4 },
    });
    expect(await mealCard(deps, owner, typedId, "post", "per100g")).toEqual({ kind: "bad-basis" });
  });

  it("reads the raster header before embedding and refuses an image bomb the no-photo way", () => {
    const hugePng = png1x1();
    const view = new DataView(hugePng.buffer, hugePng.byteOffset, hugePng.byteLength);
    view.setUint32(16, 4097);
    view.setUint32(20, 2);
    expect(mealCardSvg(input({ mime: "image/png", bytes: hugePng }), "post")).not.toContain("<image");

    // A minimal JPEG SOF0 header: two tiny bytes of entropy after it, never enough to decode —
    // exactly the point. The guard decides from the header rather than asking resvg to allocate.
    const hugeJpeg = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x10, 0x00, 0x10, 0x00, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
    ]);
    expect(mealCardSvg(input({ mime: "image/jpeg", bytes: hugeJpeg }), "post")).not.toContain("<image");
    expect(mealCardSvg(input({ mime: "image/png", bytes: png1x1() }), "post")).toContain("<image");
    // The largest square the clients keep (#4309) still gets its photo.
    const kept = png1x1();
    new DataView(kept.buffer, kept.byteOffset).setUint32(16, 4032);
    new DataView(kept.buffer, kept.byteOffset).setUint32(20, 4032);
    expect(mealCardSvg(input({ mime: "image/png", bytes: kept }), "post")).toContain("<image");
  });

  it("times a stuck render out, replaces its worker, and bounds the waiting queue", async () => {
    await expect(renderMealCardPng(input(), "post", undefined, { timeoutMs: 1, queueMax: 8 }))
      .rejects.toThrow("timed out");
    // The replacement worker, not a wedged pool: the next ordinary render still produces a card.
    expect(dimensions(await renderMealCardPng(input(), "post", undefined, { timeoutMs: 10_000, queueMax: 8 })))
      .toEqual({ width: 1080, height: 1350 });

    const limits = { timeoutMs: 10_000, queueMax: 0 };
    const first = renderMealCardPng(input(), "post", undefined, limits);
    const second = renderMealCardPng(input(), "post", undefined, limits);
    const third = renderMealCardPng(input(), "post", undefined, limits);
    await expect(third).rejects.toBeInstanceOf(MealCardRenderBusyError);
    await Promise.all([first, second]);
  });

  it("checks language before reading the photo or the referral", async () => {
    const deps = makeDeps();
    const owner = await onboard();
    await deps.store.patchProfile(owner, { lang: "hi" });
    const id = await seedMeal(owner);
    let photoReads = 0;
    const inner = deps.store;
    deps.store = {
      ...inner,
      getPhoto: (...args: Parameters<typeof inner.getPhoto>) => {
        photoReads++;
        return inner.getPhoto(...args);
      },
    };
    expect(await mealCard(deps, owner, id, "post")).toEqual({ kind: "card-language-unsupported" });
    expect(photoReads).toBe(0);
  });
});
