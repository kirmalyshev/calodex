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
