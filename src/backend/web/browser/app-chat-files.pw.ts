// Long text and attaching (#1511): the field grows; a file comes in by the chooser, a drop or a
// paste into one tray; what will not go is named; text over the server's limit is said before a send.
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, sessionToken, test } from "./fixtures.ts";
import type { ProfileResponse } from "@eait/shared/contract";

const PNG = readFileSync("src/backend/web/browser/fixture-meal.png");
const field = (page: Page) => page.locator(".compose .box");
const good = (page: Page) => page.locator(".tray .thumb:not(.bad)");
const pick = (page: Page, ...names: string[]) =>
  page.locator('input[type="file"]').setInputFiles(names.map((name) => ({ name, mimeType: name.endsWith(".pdf") ? "application/pdf" : "image/png", buffer: PNG })));

/** A drag or a paste carrying `names`, dispatched in the page: a string, this file has no DOM types. */
const carry = (page: Page, selector: string, type: string, names: string[]) => page.evaluate(`(() => {
  const data = new DataTransfer();
  for (const name of ${JSON.stringify(names)}) data.items.add(new File(["x"], name, { type: name.endsWith(".pdf") ? "application/pdf" : "image/png" }));
  const init = { bubbles: true, cancelable: true };
  const event = ${JSON.stringify(type)} === "paste" ? new ClipboardEvent("paste", { ...init, clipboardData: data }) : new DragEvent(${JSON.stringify(type)}, { ...init, dataTransfer: data });
  document.querySelector(${JSON.stringify(selector)}).dispatchEvent(event);
})()`);

test("the field grows with the words up to its limit of lines, then scrolls", async ({ inWebApp: page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const height = async () => (await field(page).boundingBox())!.height;
  await field(page).fill("one");
  const one = await height();
  await field(page).fill(Array(4).fill("line").join("\n"));
  expect(await height()).toBeGreaterThan(one + 50);
  await field(page).fill(Array(20).fill("line").join("\n"));
  // Six lines of 22 on a phone, ten from 500px.
  expect(await height()).toBeLessThanOrEqual(6 * 22 + 16);
  expect(await height()).toBeGreaterThan(6 * 22);
  await page.setViewportSize({ width: 700, height: 900 });
  await expect.poll(height).toBeGreaterThan(10 * 22);
});

test("dropped and pasted files join the chosen ones, and a wrong one is named among them", async ({ inWebApp: page }) => {
  await pick(page, "first.png");
  await carry(page, ".chat", "dragover", ["second.png"]);
  await expect(page.locator(".droplayer")).toContainText("Drop a photo here");
  await carry(page, ".chat", "drop", ["second.png", "menu.pdf"]);
  await expect(page.locator(".droplayer")).toBeHidden();
  // Into the tray alone: nothing is logged, and the screen stays.
  await expect(page).toHaveURL(/#\/chat$/);
  await expect(page.locator(".thread li.me")).toHaveCount(0);
  await expect(page.getByRole("alert")).toHaveText("menu.pdf: That file is not a photo this can read. JPEG, PNG or WebP.");
  // Its tile shakes and leaves; the line stays, over the tray.
  await expect(page.locator(".tray .thumb.bad")).toHaveCount(0);
  await expect(good(page)).toHaveCount(2);
  const line = (await page.getByRole("alert").boundingBox())!;
  expect(line.y + line.height).toBeLessThanOrEqual((await page.locator(".tray").boundingBox())!.y);
  // The next pick takes the line with it.
  await carry(page, ".compose .box", "paste", ["third.png"]);
  await expect(good(page).locator("img")).toHaveCount(3);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("several photos leave the tray for one bubble that shows them all", async ({ inWebApp: page }) => {
  // Held: the tray is empty from the press, not from the answer.
  let hold = true;
  await page.route("**/api/v1/meals/photo", (r) => hold ? new Promise<void>(() => {}) : r.fallback());
  await pick(page, "a.png", "b.png", "c.png");
  await page.getByRole("button", { name: "Send the photo" }).click();
  await expect(page.locator(".thread li.me .album.n3 img")).toHaveCount(3);
  await expect(page.locator(".tray .thumb")).toHaveCount(0);
  await expect(page.locator(".flying")).toHaveCount(0);
  hold = false;
  await page.reload();
  await expect(page.locator(".thread li.me .album.n3 img")).toHaveCount(3);
  await expect(page.locator(".tray .thumb")).toHaveCount(0);
  await expect(page.locator(".flying")).toHaveCount(0);
});

test("text over the server's limit is said before the send, and stays", async ({ inWebApp: page }) => {
  const res = await page.request.get("/api/v1/profile", { headers: { authorization: `Bearer ${await sessionToken(page)}` } });
  const max = (await res.json() as ProfileResponse).limits.maxTextChars!;
  let posted = 0;
  page.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith("/messages")) posted++; });
  const send = page.getByRole("button", { name: "Send", exact: true });
  await field(page).fill("a".repeat(max + 1));
  await expect(page.getByRole("alert")).toHaveText("Too long for one message");
  await expect(send).toBeDisabled();
  await field(page).press("Enter");
  await expect(field(page)).toHaveValue("a".repeat(max + 1));
  expect(posted).toBe(0);
  await field(page).fill("a".repeat(max));
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(send).toBeEnabled();
});

// The thread makes room for a photo send in one move: read at every frame.
for (const width of [390, 1280]) {
  test(`a photo bubble comes from under the input, over no line, and the thread only rises, at ${width}px`, async ({ inWebApp: page }) => {
    await page.setViewportSize({ width, height: 844 });
    const headers = { authorization: `Bearer ${await sessionToken(page)}` };
    for (let i = 0; i < 10; i++) {
      const res = await page.request.post("/api/v1/messages", {
        headers, data: { text: `is dish ${i} fine?`, clientId: crypto.randomUUID(), capturedAt: new Date().toISOString() },
      });
      expect(res.status(), await res.text()).toBe(200);
    }
    await page.reload();
    await expect(page.locator(".thread li.them")).toHaveCount(10);
    await pick(page, "a.png", "b.png", "c.png");
    await expect(good(page)).toHaveCount(3);
    await field(page).fill("lunch\nat the office\nwith bread");
    await page.waitForTimeout(500);
    // A string: this file is typechecked without the DOM.
    await page.evaluate(`(() => {
      const last = [...document.querySelectorAll(".thread li.them[data-line]")].at(-1).dataset.line;
      const seen = window.__frames = [];
      let first = 0;
      const frame = (now) => {
        const old = document.querySelector('.thread li[data-line="' + last + '"]');
        const mine = document.querySelector(".thread li.me.pic");
        if (mine) first ||= now;
        if (old) seen.push({ old: old.getBoundingClientRect().top, over: mine ? mine.previousElementSibling.getBoundingClientRect().bottom - mine.getBoundingClientRect().top : 0 });
        if (!first || now - first < 800) requestAnimationFrame(frame); else window.__done = true;
      };
      requestAnimationFrame(frame);
    })()`);
    await page.getByRole("button", { name: "Send the photo" }).click();
    await page.waitForFunction(() => Reflect.get(globalThis, "__done") === true);
    const frames = await page.evaluate<{ old: number; over: number }[]>("window.__frames");
    expect(Math.max(...frames.map((f) => f.over))).toBeLessThan(1);
    expect(Math.max(...frames.slice(1).map((f, i) => f.old - frames[i]!.old))).toBeLessThan(1);
  });
}

test("a photo too heavy after shrinking is named and set aside; the rest and the words wait", async ({ inWebApp: page }) => {
  // The server's own limit, made smaller than any photo can be shrunk to.
  await page.route("**/api/v1/profile", async (r) => {
    const res = await r.fetch();
    const body = await res.json() as ProfileResponse;
    await r.fulfill({ response: res, json: { ...body, limits: { ...body.limits, maxUploadBytes: 100 } } });
  });
  await page.reload();
  let posted = 0;
  page.on("request", (r) => { if (r.url().endsWith("/meals/photo")) posted++; });
  await pick(page, "a.png", "b.png");
  await field(page).fill("dinner");
  await page.getByRole("button", { name: "Send the photo" }).click();
  await expect(page.getByRole("alert")).toHaveText("a.png: That photo is too large to send.");
  await expect(good(page)).toHaveCount(1);
  await expect(field(page)).toHaveValue("dinner");
  expect(posted).toBe(0);
});

test("an answer that is there at once waits until her words have landed", async ({ inWebApp: page }) => {
  await page.evaluate(`(() => {
    const seen = window.__answers = [];
    let first = 0;
    const frame = (now) => {
      if (document.querySelector(".thread li.me")) first ||= now;
      const them = document.querySelector(".thread li.them[data-key^='dots:'] .bub, .thread li.them[data-line] .bub");
      if (them) seen.push({ at: now - first, opacity: Number(getComputedStyle(them).opacity) });
      if (!first || now - first < 600) requestAnimationFrame(frame); else window.__answered = true;
    };
    requestAnimationFrame(frame);
  })()`);
  await field(page).fill("is rice fine?");
  await field(page).press("Enter");
  await page.waitForFunction(() => Reflect.get(globalThis, "__answered") === true);
  const early = (await page.evaluate<{ at: number; opacity: number }[]>("window.__answers")).filter((f) => f.at < 180);
  expect(early.length).toBeGreaterThan(0);
  expect(Math.max(...early.map((f) => f.opacity))).toBeLessThan(0.05);
});
