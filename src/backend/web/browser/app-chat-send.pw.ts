// The sent words fly from the field to their place (#1511), from wherever the thread was read.
import type { Page } from "@playwright/test";
import { expect, sessionToken, test } from "./fixtures.ts";

/** A thread of several screens, stored without touching the screen, then read again. */
async function longThread(page: Page) {
  const headers = { authorization: `Bearer ${await sessionToken(page)}` };
  for (let i = 0; i < 12; i++) {
    const res = await page.request.post("/api/v1/messages", {
      headers, data: { text: `is dish ${i} fine?`, clientId: crypto.randomUUID(), capturedAt: new Date().toISOString() },
    });
    expect(res.status(), await res.text()).toBe(200);
  }
  await page.reload();
  await expect(page.locator(".thread li.them")).toHaveCount(12);
}

/** Sends `words` and reads the sent bubble's bottom at every frame of its first 600 ms, the answer
    let through: the dots that follow delivery go to the thread's end too. Strings: this file is
    typechecked without the DOM. */
async function flight(page: Page, words: string) {
  await page.locator(".compose .box").fill(words);
  const field = await page.evaluate<number>(`document.querySelector(".compose .box").getBoundingClientRect().bottom`);
  await page.evaluate(`(() => {
    const seen = window.__flight = [];
    let first = 0;
    const frame = (now) => {
      const li = [...document.querySelectorAll(".thread li.me")].find((n) => n.querySelector(".said")?.textContent === ${JSON.stringify(words)});
      if (li) { first ||= now; seen.push(li.getBoundingClientRect().bottom); }
      if (!first || now - first < 600) requestAnimationFrame(frame); else window.__landed = true;
    };
    requestAnimationFrame(frame);
  })()`);
  await page.locator(".compose .box").press("Enter");
  await page.waitForFunction(() => Reflect.get(globalThis, "__landed") === true);
  return { field, frames: await page.evaluate<number[]>("window.__flight") };
}

/** It starts at the field and only rises to where it lands. */
function expectRise({ field, frames }: { field: number; frames: number[] }) {
  const landed = frames.at(-1)!;
  expect(Math.abs(frames[0]! - field)).toBeLessThan(30);
  expect(Math.min(...frames)).toBeGreaterThan(landed - 2);
}

const scrollTo = (page: Page, top: string) => page.evaluate(`(() => { const t = document.querySelector(".thread"); t.scrollTop = ${top}; })()`);
const jump = (page: Page) => page.locator(".chat .jump");

for (const [where, top] of [
  ["one screen up", "t.scrollTop - t.clientHeight"],
  ["several screens up", "0"],
] as const) {
  test(`a send while reading ${where} flies from the field to the thread's end`, async ({ inWebApp: page }) => {
    await longThread(page);
    await scrollTo(page, top);
    await expect(jump(page)).toBeVisible();
    expectRise(await flight(page, "and this one?"));
  });
}

test("a send right after the jump button flies the same way", async ({ inWebApp: page }) => {
  await longThread(page);
  await scrollTo(page, "0");
  await jump(page).click();
  expectRise(await flight(page, "and this one?"));
});

test("a send answering a pinned line flies the same way", async ({ inWebApp: page }) => {
  await longThread(page);
  await scrollTo(page, "0");
  await page.locator(".thread li.me").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Reply", exact: true }).click();
  await expect(page.locator(".chat .pin")).toBeVisible();
  expectRise(await flight(page, "and why so?"));
});

// A reload between the server storing her line and the page dropping its kept copy.
test("a line the server has stored is not drawn a second time from the outbox", async ({ inWebApp: page }) => {
  const posted: string[] = [];
  page.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith("/messages")) posted.push((r.postDataJSON() as { clientId: string }).clientId); });
  // The screen's own first read is over before anything is held: held, the composer never comes.
  await expect(page.locator(".compose .box")).toBeVisible();
  // Held: first the read that follows the answer, so the copy is not dropped; then the replay, so the
  // copy is still kept while the screen is read. A held request dies with the reload.
  let holdRead = true, holdSend = false;
  let held = (): void => {};
  const readHeld = new Promise<void>((done) => { held = done; });
  await page.route("**/api/v1/messages?*", (r) => holdRead ? (held(), new Promise<void>(() => {})) : r.fallback());
  await page.route("**/api/v1/messages", (r) => holdSend && r.request().method() === "POST" ? new Promise<void>(() => {}) : r.fallback());
  const answered = page.waitForResponse((r) => r.request().method() === "POST" && r.url().endsWith("/messages"));
  await page.locator(".compose .box").fill("why so?");
  await page.locator(".compose .box").press("Enter");
  await (await answered).finished();
  // The page asks for that read a moment after the answer: lifted sooner, it drops the copy.
  await readHeld;
  holdRead = false;
  holdSend = true;
  await page.reload();
  const mine = page.locator(".thread li.me", { hasText: "why so?" });
  await expect(page.locator(".thread li.them")).toHaveCount(1);
  await expect.poll(() => posted.length).toBe(2);
  await expect(mine).toHaveCount(1);
  // Let through, it is the same turn: one line, one answer.
  holdSend = false;
  await page.reload();
  await expect.poll(() => posted.length).toBe(3);
  expect(new Set(posted).size).toBe(1);
  await expect(mine).toHaveCount(1);
  await expect(page.locator(".thread li.them")).toHaveCount(1);
});

// An answer with a card over its words: the nutrient bar, the one card an answer carries.
for (const width of [390, 1280]) {
  test(`an answer with a nutrient bar keeps its time at the bottom right, at ${width}px`, async ({ inWebApp: page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.locator(".compose .box").fill("how is my protein today?");
    await page.locator(".compose .box").press("Enter");
    const bubble = page.locator(".thread li.them .bub", { has: page.locator(".mb") });
    await expect(bubble.locator(".say-p")).toBeVisible();
    await page.waitForTimeout(500);
    const box = async (of: string) => (await bubble.locator(of).boundingBox())!;
    const [all, card, words, time] = [(await bubble.boundingBox())!, await box(".mb"), await box(".say-p"), await box(".ts")];
    expect(words.y - (card.y + card.height)).toBeGreaterThanOrEqual(6);
    expect(all.x + all.width - (time.x + time.width)).toBeLessThan(16);
    // In the last line of the words, or under them where it does not fit: never a gap of a line.
    expect(time.y).toBeLessThan(words.y + words.height + 6);
  });
}
