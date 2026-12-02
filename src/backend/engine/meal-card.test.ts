// Creator 2/3 (ieat-app#3876): the server-rendered share card — both sizes, the dish-only rule,
// per-user scoping, and the no-photo fallback.

import { beforeEach, describe, expect, it } from "bun:test";
import { grantEveryAccount } from "../dev/grant.ts";
import { light, localDate } from "@eait/shared";
import { configDefaults, type Config } from "../config.ts";
import { demoPorts } from "../llm/demo.ts";
import { memoryStore } from "../store.memory.ts";
import type { Store } from "../store.ts";
import { fakePush } from "../push/fake.ts";
import { logMail } from "../mail/log.ts";
import { mealCard, mealCardSvg, renderMealCardPng, type MealCardInput } from "./meal-card.ts";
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
  ...(photo ? { photo } : {}),
});

async function onboard(): Promise<string> {
  const { userId } = await store.upsertDeviceUser(crypto.randomUUID() + crypto.randomUUID(), "en");
  return userId;
}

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

describe("the server-rendered meal share card (#3876)", () => {
  it("draws the dish, kcal, macros, mark and link — never verdicts, health score or goal", () => {
    const svg = mealCardSvg(input({ mime: "image/png", bytes: png1x1() }), "story");
    for (const wanted of ["Salmon, rice, greens", "540", "34 g", "48 g", "23 g", "protein", "carbs", "fat", "calodex", "calodex.test/r/K7M2QD", "meal as logged"]) {
      expect(svg).toContain(wanted);
    }
    const renderedText = [...svg.matchAll(/>([^<>]+)</g)].map((m) => m[1]).join(" ");
    for (const forbidden of ["verdict", "health score", "Health score", "goal", "42", "high", "Calories high"]) {
      expect(renderedText).not.toContain(forbidden);
    }
  });



  it("shrinks a long localised basis instead of letting it run off the card", () => {
    const en = mealCardSvg(input(), "post");
    const ro = mealCardSvg({ ...input(), lang: "ro", basis: "masa așa cum a fost înregistrată" }, "post");
    const size = (svg: string): number => Number(/kcal · [^<]+/.exec(svg)![0].length && /font-size="(\d+)" font-weight="400" letter-spacing="0"[^>]*>kcal/.exec(svg)![1]);
    expect(size(ro)).toBeLessThan(size(en));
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

  it("falls back to the no-photo card for a WebP photo resvg cannot rasterise", () => {
    const svg = mealCardSvg(input({ mime: "image/webp", bytes: Uint8Array.from([82, 73, 70, 70]) }), "post");
    expect(svg).not.toContain("<image");
    expect(svg).toContain(light.accentTint);
  });

  it("reads only the caller's meal and photo, and another user's meal id is absent", async () => {
    const deps = makeDeps();
    const owner = await onboard();
    const stranger = await onboard();
    const id = await seedMeal(owner);
    expect(await mealCard(deps, stranger, id, "story")).toBeNull();
    const card = await mealCard(deps, owner, id, "story");
    expect(card?.mime).toBe("image/png");
    expect(card ? dimensions(card.bytes) : null).toEqual({ width: 1080, height: 1920 });
  });

  it("uses the meal as logged until portions land, and still renders a photo-less meal", async () => {
    const deps = makeDeps();
    const owner = await onboard();
    const id = await seedMeal(owner, false);
    const card = await mealCard(deps, owner, id, "post");
    expect(card ? dimensions(card.bytes) : null).toEqual({ width: 1080, height: 1350 });
  });
});
