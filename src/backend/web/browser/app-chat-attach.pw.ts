// kirmalyshev-org/calodex_app#5893: angles added to a focused meal are uploaded under a repeat key
// the draft's photos row carries. A lost answer or a reload mid-upload costs nothing: the photos
// are back in the composer, and the next Send repeats under the SAME key — the meal gains them once.
// A refusal the server ANSWERED rotates the key, because once() replays what it stored.

import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, logMeal, sessionToken, test } from "./fixtures.ts";
import type { DayResponse } from "@eait/shared/contract";

const FIXTURE = "src/backend/web/browser/fixture-meal.png";
const PNG = readFileSync(FIXTURE);

async function mealId(page: Page): Promise<string> {
  await logMeal(page);
  const day = await page.request.get("/api/v1/diary/day", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
  });
  expect(day.status()).toBe(200);
  const meals = (await day.json() as DayResponse).meals;
  return meals[meals.length - 1]!.id;
}

/** The meal's photo count on the SERVER, not anything the page drew. */
async function photoCount(page: Page, id: string): Promise<number> {
  const day = await page.request.get("/api/v1/diary/day", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
  });
  const meal = (await day.json() as DayResponse).meals.find((m) => m.id === id);
  return meal?.photos ?? 0;
}

/** Photos straight into the meal, as the phone's own upload would — no composer involved. */
async function seedPhotos(page: Page, id: string, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    const res = await page.request.post(`/api/v1/meals/${id}/photos`, {
      headers: { authorization: `Bearer ${await sessionToken(page)}` },
      multipart: { photo: { name: `angle${i}.png`, mimeType: "image/png", buffer: PNG } },
    });
    expect(res.status(), await res.text()).toBe(200);
  }
}

/** The hash is the router: a same-document change, the way the draft spec drives it. */
function hashTo(page: Page, hash: string): Promise<void> {
  return page.evaluate((h) => { Reflect.get(globalThis, "location").hash = h; }, hash);
}

/** Chat in focus mode on the meal, one photo attached, everything drawn. */
async function focusedWithPhoto(page: Page, id: string, count = 1): Promise<void> {
  await hashTo(page, `#/chat?focus=${id}`);
  await expect(page.locator(".thread li.focus-meal .card")).toContainText("kcal");
  const files = Array.from({ length: count }, () => FIXTURE);
  await page.locator('input[type="file"]').setInputFiles(files);
  await expect(page.locator(".chips .chip")).toHaveCount(count);
}

/** The clientId a multipart POST carried, read off the raw body; null when none was sent. */
function clientIdOf(body: string | null): string | null {
  if (body === null) return null;
  const match = /name="clientId"\r\n\r\n([0-9a-f-]{36})/.exec(body);
  return match?.[1] ?? null;
}

/** Intercept the attach POSTs, recording each body; `hold` gates the FIRST one until released. */
async function watchAttachPosts(page: Page, id: string, holdFirst: boolean) {
  const posts: { body: string | null }[] = [];
  let release!: () => void;
  let seen!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const requested = new Promise<void>((resolve) => { seen = resolve; });
  await page.route(`**/api/v1/meals/${id}/photos`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts.push({ body: route.request().postData() });
    if (holdFirst && posts.length === 1) {
      seen();
      await gate;
      return route.abort("connectionreset").catch(() => {});
    }
    return route.fallback();
  });
  return { posts, release, requested: () => requested };
}

test("a reload mid-upload then Send lands the photos once, under the same key", async ({ inWebApp: page }) => {
  const id = await mealId(page);
  const before = await photoCount(page, id);

  const watch = await watchAttachPosts(page, id, true);
  await focusedWithPhoto(page, id);
  await page.getByRole("button", { name: "Send the photo" }).click();
  await watch.requested();

  await page.reload();
  // The photos are back in the composer: nothing was taken out of the draft for the upload.
  await expect(page.locator(".thread li.focus-meal .card")).toContainText("kcal");
  await expect(page.locator(".chips .chip")).toContainText("fixture-meal.png");
  watch.release();

  await page.getByRole("button", { name: "Send the photo" }).click();
  await expect.poll(() => photoCount(page, id), { timeout: 10000 }).toBe(before + 1);
  await expect.poll(() => watch.posts.length, { timeout: 10000 }).toBe(2);
  const [first, second] = watch.posts;
  expect(clientIdOf(first!.body)).not.toBeNull();
  expect(clientIdOf(second!.body)).toBe(clientIdOf(first!.body));
  // The answer reached the server once: the composer is empty of them.
  await expect(page.locator(".chips .chip")).toHaveCount(0);
});

test("an answer lost after the photos landed then Send lands them once", async ({ inWebApp: page }) => {
  const id = await mealId(page);
  const before = await photoCount(page, id);

  // The first POST goes to the server but its ANSWER is broken on the way back.
  const posts: (string | null)[] = [];
  await page.route(`**/api/v1/meals/${id}/photos`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts.push(route.request().postData());
    if (posts.length > 1) return route.fallback();
    await route.fetch();
    return route.abort("connectionreset").catch(() => {});
  });

  await focusedWithPhoto(page, id);
  await page.getByRole("button", { name: "Send the photo" }).click();
  // The server took them; the page only saw a failure, so the photos are still in the composer.
  await expect.poll(() => photoCount(page, id), { timeout: 10000 }).toBe(before + 1);
  await expect(page.locator(".chips .chip")).toContainText("fixture-meal.png");

  await page.getByRole("button", { name: "Send the photo" }).click();
  // The repeat goes under the SAME key: the count does not move again, and the composer clears —
  // once() replays the stored 'attached'.
  await expect.poll(() => posts.length, { timeout: 10000 }).toBe(2);
  await expect(page.locator(".chips .chip")).toHaveCount(0, { timeout: 10000 });
  expect(await photoCount(page, id)).toBe(before + 1);
  expect(clientIdOf(posts[0]!)).not.toBeNull();
  expect(clientIdOf(posts[1]!)).toBe(clientIdOf(posts[0]!));
});

test("too-many answered, one removed, Send goes through under a NEW key", async ({ inWebApp: page }) => {
  const id = await mealId(page);
  // The limit is 4; a fresh meal holds 1. The composer's count goes stale at the open, so the
  // fill below is invisible to its pre-check and the server is what says no.
  expect(await photoCount(page, id)).toBe(1);

  const posts: (string | null)[] = [];
  await page.route(`**/api/v1/meals/${id}/photos`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts.push(route.request().postData());
    return route.fallback();
  });

  await hashTo(page, `#/chat?focus=${id}`);
  await expect(page.locator(".thread li.focus-meal .card")).toContainText("kcal");
  // Now the meal secretly fills to 3, behind the composer's back.
  await seedPhotos(page, id, 2);

  // Two photos picked: the composer thinks 1+2 fits in 4 and sends; the server knows 3+2 does not.
  await page.locator('input[type="file"]').setInputFiles([FIXTURE, FIXTURE]);
  await expect(page.locator(".chips .chip")).toHaveCount(2);
  await page.getByRole("button", { name: "Send the photo" }).click();
  await expect.poll(() => posts.length, { timeout: 10000 }).toBe(1);
  expect(await photoCount(page, id)).toBe(3);
  // The refusal was told, the photos stayed in the composer.
  await expect(page.locator(".chips .chip")).toHaveCount(2);

  // The person removes one — the list changed — and sends again: 3+1 fits.
  await page.locator(".chips .chip button").first().click();
  await expect(page.locator(".chips .chip")).toHaveCount(1);
  await page.getByRole("button", { name: "Send the photo" }).click();
  await expect.poll(() => posts.length, { timeout: 10000 }).toBe(2);
  await expect.poll(() => photoCount(page, id), { timeout: 10000 }).toBe(4);
  // A NEW key: once() would otherwise replay the 'too-many' it stored under the first one.
  expect(clientIdOf(posts[0]!)).not.toBeNull();
  expect(clientIdOf(posts[1]!)).not.toBeNull();
  expect(clientIdOf(posts[1]!)).not.toBe(clientIdOf(posts[0]!));
});

test("landed, answer lost, reload, Send crosses the pre-check limit and still lands once", async ({ inWebApp: page }) => {
  const id = await mealId(page);
  // One photo on the meal of a limit of four; two more land, and the answer dies on the wire.
  expect(await photoCount(page, id)).toBe(1);

  const posts: (string | null)[] = [];
  await page.route(`**/api/v1/meals/${id}/photos`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts.push(route.request().postData());
    if (posts.length > 1) return route.fallback();
    await route.fetch();
    return route.abort("connectionreset").catch(() => {});
  });

  await page.goto(`/#/chat?focus=${id}`);
  await expect(page.locator(".thread li.focus-meal .card")).toContainText("kcal");
  await page.locator('input[type="file"]').setInputFiles([FIXTURE, FIXTURE]);
  await expect(page.locator(".chips .chip")).toHaveCount(2);
  await page.getByRole("button", { name: "Send the photo" }).click();
  await expect.poll(() => photoCount(page, id), { timeout: 10000 }).toBe(3);

  // The reload reads the count WITH the landed two: the composer's pre-check sees 3 + 2 over the
  // limit of 4 and would refuse to send at all — but this list is the keyed repeat, not a new try.
  await page.reload();
  await expect(page.locator(".thread li.focus-meal .card")).toContainText("kcal");
  await expect(page.locator(".chips .chip")).toHaveCount(2);

  await page.getByRole("button", { name: "Send the photo" }).click();
  await expect.poll(() => posts.length, { timeout: 10000 }).toBe(2);
  // once() replays the stored 'attached': the count does not move and the composer clears.
  await expect(page.locator(".chips .chip")).toHaveCount(0, { timeout: 10000 });
  expect(await photoCount(page, id)).toBe(3);
  expect(clientIdOf(posts[1]!)).not.toBeNull();
  expect(clientIdOf(posts[1]!)).toBe(clientIdOf(posts[0]!));
});

test("a bare 502 after the photos landed is no answer: Send repeats under the same key", async ({ inWebApp: page }) => {
  const id = await mealId(page);
  const before = await photoCount(page, id);

  // The edge, not the server: a 502 with no body of ours says nothing about whether the upload landed.
  const posts: (string | null)[] = [];
  await page.route(`**/api/v1/meals/${id}/photos`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts.push(route.request().postData());
    if (posts.length > 1) return route.fallback();
    await route.fetch();
    return route.fulfill({ status: 502, contentType: "text/plain", body: "Bad Gateway" });
  });

  await focusedWithPhoto(page, id);
  await page.getByRole("button", { name: "Send the photo" }).click();
  await expect.poll(() => photoCount(page, id), { timeout: 10000 }).toBe(before + 1);
  await expect(page.locator(".chips .chip")).toContainText("fixture-meal.png");

  await page.getByRole("button", { name: "Send the photo" }).click();
  await expect.poll(() => posts.length, { timeout: 10000 }).toBe(2);
  // Nobody answered, so the key must not rotate: the repeat replays 'attached' and lands nothing twice.
  await expect(page.locator(".chips .chip")).toHaveCount(0, { timeout: 10000 });
  expect(await photoCount(page, id)).toBe(before + 1);
  expect(clientIdOf(posts[1]!)).toBe(clientIdOf(posts[0]!));
});
