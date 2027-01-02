// The chat as a messenger (#1511, part 2): reply with a quote, edit of her own words, each bubble's
// menu by pointer, finger and keyboard, and the one place a failed send is sent again.
import { readFileSync } from "node:fs";
import type { Locator, Page } from "@playwright/test";
import { expect, logMeal, sessionToken, test } from "./fixtures.ts";

const bearer = async (page: Page) => ({ authorization: `Bearer ${await sessionToken(page)}` });

/** A question and its answer, stored without touching the screen, then the screen read again. */
async function asked(page: Page, ...texts: string[]) {
  for (const text of texts) {
    const res = await page.request.post("/api/v1/messages", {
      headers: await bearer(page), data: { text, clientId: crypto.randomUUID(), capturedAt: new Date().toISOString() },
    });
    expect(res.status(), await res.text()).toBe(200);
  }
  await page.reload();
  await expect(page.locator(".thread li.them").first()).toBeAttached();
}

const mine = (page: Page, text: string) => page.locator(".thread li.me", { has: page.locator(".said", { hasText: text }) });
const theirs = (page: Page) => page.locator(".thread li.them[data-line]").first();
const pin = (page: Page) => page.locator(".chat .pin");
const field = (page: Page) => page.locator(".compose .box");
const send = (page: Page) => page.getByRole("button", { name: "Send", exact: true }).click();
const items = (page: Page) => page.getByRole("menuitem");
const posted = (page: Page) => page.waitForRequest((r) => r.method() === "POST" && r.url().endsWith("/messages"));

async function pick(bubble: Locator, page: Page, name: string) {
  await bubble.click({ button: "right" });
  await page.getByRole("menuitem", { name, exact: true }).click();
}

/** A finger pulling `bubble` left by `by` pixels. */
async function swipe(bubble: Locator, by: number) {
  const at = { pointerType: "touch", pointerId: 7, clientY: 200 };
  await bubble.dispatchEvent("pointerdown", { ...at, clientX: 300 });
  await bubble.dispatchEvent("pointermove", { ...at, clientX: 300 - by });
  await bubble.dispatchEvent("pointerup", { ...at, clientX: 300 - by });
}

test("Reply quotes the line over the field and in the bubble, and a tap on the quote goes to it", async ({ inWebApp: page }) => {
  await asked(page, "is butter ok?", "and olive oil?", "and ghee?", "and lard?", "and margarine?", "and tallow?");
  const first = mine(page, "is butter ok?");
  const id = await first.getAttribute("data-line");
  await pick(first, page, "Reply");
  await expect(pin(page)).toContainText("You");
  await expect(pin(page)).toContainText("is butter ok?");

  await field(page).fill("why so?");
  const sent = posted(page);
  await send(page);
  expect((await sent).postDataJSON()).toMatchObject({ text: "why so?", replyToLineId: id });
  await expect(pin(page)).toBeHidden();
  const quote = mine(page, "why so?").locator(".quote");
  await expect(quote).toContainText("is butter ok?");
  await page.reload();
  await expect(quote).toContainText("is butter ok?");

  await expect(first).not.toBeInViewport();
  await quote.click();
  await expect(first).toBeInViewport();
});

test("a long quote widens a short reply up to the bubble's limit, and then ends in an ellipsis", async ({ inWebApp: page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const long = "how much water should I drink on a day when I train twice and the weather outside is very warm?";
  // Both end in "?": the demo model takes other words for a meal.
  await asked(page, "ok?", long);
  await pick(mine(page, long), page, "Reply");
  await field(page).fill("ok?");
  await send(page);
  // The answer is in: the thread is drawn for the last time.
  await expect(page.locator(".thread li.them[data-line]")).toHaveCount(3);
  await expect(page.locator(".thread li.me .quote")).toBeVisible();
  // One read of all of them. A string: this file is typechecked without the DOM.
  const widths = await page.evaluate<{ alone: number; replied: number; limit: number; cut: boolean }>(`(() => {
    const lines = [...document.querySelectorAll(".thread li.me")];
    const width = (li) => li.getBoundingClientRect().width;
    const said = (li) => li.querySelector(".said")?.textContent;
    const replied = lines.find((li) => li.querySelector(".quote"));
    const words = replied.querySelector(".quote span");
    return {
      alone: width(lines.find((li) => li !== replied && said(li) === "ok?")),
      replied: width(replied),
      // The long question itself wraps, so its bubble stands at the limit.
      limit: width(lines.find((li) => said(li) === ${JSON.stringify(long)})),
      cut: words.scrollWidth > words.clientWidth,
    };
  })()`);
  expect(widths.replied).toBeGreaterThan(widths.alone * 2);
  expect(widths.replied).toBeLessThanOrEqual(widths.limit + 1);
  expect(widths.cut).toBe(true);
});

// On a wide window the menu has no Cancel: a press outside or Escape closes it.
test("the coach's line offers Reply alone, her own words Reply, Edit and Delete", async ({ inWebApp: page }) => {
  await asked(page, "is butter ok?");
  await theirs(page).click({ button: "right" });
  await expect(items(page)).toHaveText(["Reply"]);
  await page.keyboard.press("Escape");
  await expect(items(page)).toHaveCount(0);
  await mine(page, "is butter ok?").click({ button: "right" });
  await expect(items(page)).toHaveText(["Reply", "Edit", "Delete"]);
});

test("the keyboard opens a bubble's menu, walks it, and gets the focus back", async ({ inWebApp: page }) => {
  await asked(page, "is butter ok?");
  const bubble = mine(page, "is butter ok?");
  await bubble.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "Reply" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Edit" })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("menuitem", { name: "Reply" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(items(page)).toHaveCount(0);
  await expect(bubble).toBeFocused();
});

test("a swipe replies when it passes the mark, and not before it", async ({ inWebApp: page }) => {
  await asked(page, "is butter ok?");
  const bubble = mine(page, "is butter ok?");
  await bubble.dispatchEvent("pointerdown", { pointerType: "touch", pointerId: 7, clientX: 300, clientY: 200 });
  await bubble.dispatchEvent("pointermove", { pointerType: "touch", pointerId: 7, clientX: 260, clientY: 200 });
  await expect(bubble.locator(".pulled")).toBeVisible();
  await bubble.dispatchEvent("pointercancel", { pointerType: "touch", pointerId: 7, clientX: 260, clientY: 200 });
  await expect(bubble.locator(".pulled")).toHaveCount(0);
  await swipe(bubble, 30);
  await expect(pin(page)).toBeHidden();
  await swipe(bubble, 90);
  await expect(pin(page)).toContainText("is butter ok?");
});

test("a finger dragging a bubble slowly never opens its menu", async ({ inWebApp: page }) => {
  await asked(page, "is butter ok?");
  const bubble = mine(page, "is butter ok?");
  const at = { pointerType: "touch", pointerId: 7, clientY: 200 };
  await bubble.dispatchEvent("pointerdown", { ...at, clientX: 300 });
  for (let x = 297; x >= 270; x -= 3) await bubble.dispatchEvent("pointermove", { ...at, clientX: x });
  await page.waitForTimeout(700);
  await expect(items(page)).toHaveCount(0);
});

test("a mouse over a bubble shows the reply arrow beside it", async ({ inWebApp: page }) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await asked(page, "is butter ok?");
  await theirs(page).hover();
  await theirs(page).getByRole("button", { name: "Reply" }).click();
  await expect(pin(page)).toBeVisible();
});

test("the pin closes by its × and by Escape, and what is typed stays", async ({ inWebApp: page }) => {
  await asked(page, "is butter ok?");
  for (const close of [() => pin(page).getByRole("button").click(), () => page.keyboard.press("Escape")]) {
    await pick(theirs(page), page, "Reply");
    await field(page).fill("half a thought");
    await close();
    await expect(pin(page)).toBeHidden();
    await expect(field(page)).toHaveValue("half a thought");
  }
});

test("Edit puts her words in the field; the old line goes once the new one is accepted, and her draft comes back", async ({ inWebApp: page }) => {
  await asked(page, "is butter ok?");
  await field(page).fill("a draft to keep");
  await pick(mine(page, "is butter ok?"), page, "Edit");
  await expect(field(page)).toHaveValue("is butter ok?");
  await expect(pin(page)).toContainText("Edit");

  await field(page).fill("is ghee ok?");
  await send(page);
  await expect(mine(page, "is ghee ok?")).toBeVisible();
  await expect(mine(page, "is butter ok?")).toHaveCount(0);
  await expect(field(page)).toHaveValue("a draft to keep");
  // The old answer stays beside the new one.
  await expect(page.locator(".thread li.them[data-line]")).toHaveCount(2);
});

test("a cancelled Edit gives the draft back and deletes nothing, also over a reload", async ({ inWebApp: page }) => {
  await asked(page, "is butter ok?");
  await field(page).fill("a draft to keep");
  await pick(mine(page, "is butter ok?"), page, "Edit");
  await field(page).fill("half changed");
  await page.keyboard.press("Escape");
  await expect(field(page)).toHaveValue("a draft to keep");
  await pick(mine(page, "is butter ok?"), page, "Edit");
  await field(page).fill("half changed again");
  await page.reload();
  await expect(field(page)).toHaveValue("a draft to keep");
  await expect(mine(page, "is butter ok?")).toHaveCount(1);
});

test("an Edit whose send fails keeps the old line", async ({ inWebApp: page }) => {
  await asked(page, "is butter ok?");
  let deletes = 0;
  page.on("request", (r) => { if (r.method() === "DELETE") deletes++; });
  await page.route("**/api/v1/messages", (r) => r.request().method() !== "POST" ? r.fallback()
    : r.fulfill({ contentType: "application/x-ndjson", body: '\n{"kind":"analysis-failed"}\n' }));
  await pick(mine(page, "is butter ok?"), page, "Edit");
  await field(page).fill("is ghee ok?");
  await send(page);
  await expect(page.locator(".thread li.me.failed", { hasText: "is ghee ok?" })).toBeVisible();
  await expect(mine(page, "is butter ok?")).toHaveCount(1);
  expect(deletes).toBe(0);
});

test("Delete of her own words asks first, Escape leaves them and returns the focus", async ({ inWebApp: page }) => {
  await asked(page, "is butter ok?");
  const bubble = mine(page, "is butter ok?");
  const dialog = page.getByRole("dialog", { name: "Remove this message?" });
  await bubble.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Delete" }).press("Enter");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(bubble).toBeFocused();

  await pick(bubble, page, "Delete");
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect(bubble).toHaveCount(0);
});

test("a meal's line offers no Reply and no Edit: Correct is the reply to a meal", async ({ inWebApp: page }) => {
  await logMeal(page);
  await page.reload();
  const meal = page.locator(".thread li.me.mealb");
  await meal.click({ button: "right" });
  await expect(items(page)).toHaveText(["Correct", "Delete"]);
  await page.keyboard.press("Escape");
  await swipe(meal, 90);
  await expect(page.getByPlaceholder("Say what was wrong")).toBeVisible();
  await expect(pin(page)).toContainText("kcal");
});

test("a failed send has the red ! and no button in the bubble", async ({ inWebApp: page }) => {
  await page.route("**/api/v1/messages", (r) => r.request().method() !== "POST" ? r.fallback()
    : r.fulfill({ contentType: "application/x-ndjson", body: '\n{"kind":"analysis-failed"}\n' }), { times: 1 });
  await field(page).fill("is butter ok?");
  await send(page);
  const line = page.locator(".thread li.me.failed");
  await expect(line.locator(".bang")).toBeVisible();
  await expect(line.locator(".act")).toHaveCount(0);
  await line.locator(".bang").press("Enter");
  await expect(line.locator(".failmenu button:visible")).toHaveText(["Resend", "Delete"]);
  await expect(line.locator(".failmenu").getByRole("button", { name: "Resend" })).toBeFocused();
});

test("a plain question on its way never says that a meal is updating", async ({ inWebApp: page }) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/v1/messages", async (r) => { if (r.request().method() === "POST") await held; await r.fallback(); });
  try {
    await field(page).fill("how much protein do I need?");
    await send(page);
    await expect(mine(page, "how much protein do I need?")).toBeVisible();
    await expect(page.locator(".chat")).not.toContainText("updating");
    await expect(field(page)).not.toHaveAttribute("placeholder", "This meal is updating");
  } finally {
    release();
  }
});

test("each place keeps its own draft: pinning a meal and closing the pin overwrites neither", async ({ inWebApp: page }) => {
  await logMeal(page);
  const day = await page.request.get("/api/v1/diary/day", { headers: await bearer(page) });
  const { meals } = (await day.json()) as { meals: { id: string }[] };
  const go = (hash: string) => page.evaluate((h) => { Reflect.get(globalThis, "location").hash = h; }, hash);
  await go("#/chat");
  await field(page).fill("plain words");
  await go(`#/chat?focus=${meals[0]!.id}`);
  await expect(pin(page)).toBeVisible();
  await expect(field(page)).toHaveValue("");
  await field(page).fill("no rice");
  await page.keyboard.press("Escape");
  await expect(pin(page)).toBeHidden();
  await expect(field(page)).toHaveValue("plain words");
  await pick(page.locator(".thread li.mealb").last(), page, "Correct");
  await expect(field(page)).toHaveValue("no rice");
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(field(page)).toHaveValue("plain words");
});

test("an edited reply goes out replying to the same line", async ({ inWebApp: page }) => {
  await asked(page, "is butter ok?");
  const first = mine(page, "is butter ok?");
  const id = await first.getAttribute("data-line");
  await pick(first, page, "Reply");
  await field(page).fill("why so?");
  await send(page);
  await pick(mine(page, "why so?"), page, "Edit");
  await field(page).fill("why so much?");
  const sent = posted(page);
  await send(page);
  expect((await sent).postDataJSON()).toMatchObject({ text: "why so much?", replyToLineId: id });
});

test("a line that corrected a meal offers no Edit", async ({ inWebApp: page }) => {
  await logMeal(page);
  const day = await page.request.get("/api/v1/diary/day", { headers: await bearer(page) });
  const { meals } = (await day.json()) as { meals: { id: string }[] };
  const res = await page.request.post("/api/v1/messages", {
    headers: await bearer(page), data: { text: "half of that", focusMealId: meals[0]!.id, clientId: crypto.randomUUID(), capturedAt: new Date().toISOString() },
  });
  expect(res.status(), await res.text()).toBe(200);
  await page.reload();
  await mine(page, "half of that").click({ button: "right" });
  await expect(items(page)).toHaveText(["Reply", "Delete"]);
});

const photo = { name: "plate.png", mimeType: "image/png", buffer: readFileSync("src/backend/web/browser/fixture-meal.png") };
const correctLastMeal = (page: Page) => pick(page.locator(".thread li.mealb").last(), page, "Correct");
const close = (page: Page) => page.getByRole("button", { name: "Close", exact: true }).click();

test("a photo picked while a line is edited waits in the composer after a meal is corrected", async ({ inWebApp: page }) => {
  await logMeal(page);
  await asked(page, "is butter ok?");
  await pick(mine(page, "is butter ok?"), page, "Edit");
  await page.locator('input[type="file"]').setInputFiles(photo);
<<<<<<< HEAD
  await expect(page.locator(".tray .thumb")).toHaveAttribute("title", "plate.png");
  await correctLastMeal(page);
  await expect(page.locator(".tray .thumb")).toHaveCount(0);
  await close(page);
  await expect(page.locator(".tray .thumb")).toHaveAttribute("title", "plate.png");
=======
  await expect(page.locator(".chips .chip")).toContainText("plate.png");
  await correctLastMeal(page);
  await expect(page.locator(".chips .chip")).toHaveCount(0);
  await close(page);
  await expect(page.locator(".chips .chip")).toContainText("plate.png");
>>>>>>> origin/main
});

test("words that could not be stored stay in the field when the pin moves", async ({ inWebApp: page }) => {
  await logMeal(page);
  await page.reload();
  await expect(page.locator(".thread li.mealb").last()).toBeVisible();
  // A full store, as the browser answers it.
  await page.evaluate(() => {
    const store = Reflect.get(globalThis, "IDBObjectStore").prototype;
    store.put = () => { throw new Error("QuotaExceededError"); };
  });
  await field(page).fill("keep these words");
  await correctLastMeal(page);
  await expect(pin(page)).toBeVisible();
  await expect(field(page)).toHaveValue("keep these words");
});

test("a send right after the pin is closed does not answer the closed line", async ({ inWebApp: page }) => {
  await asked(page, "is butter ok?");
  await pick(mine(page, "is butter ok?"), page, "Reply");
  await field(page).fill("why so?");
  const sent = posted(page);
  // Both in one task: the send arrives while the pin is still moving.
  await page.evaluate(() => {
    const doc = Reflect.get(globalThis, "document");
    doc.querySelector(".chat .pin button").click();
    doc.querySelector(".compose").closest("form").requestSubmit();
  });
  expect((await sent).postDataJSON()).not.toHaveProperty("replyToLineId");
});
