// The chat as a messenger (#1511): a bubble's menu, the thread that stays still while she reads
// above, the photos of one send in one bubble, and the dates between days.
import type { Page } from "@playwright/test";
import type { DayResponse } from "@eait/shared/contract";
import { expect, logMeal, sessionToken, test } from "./fixtures.ts";

const FIXTURE = "src/backend/web/browser/fixture-meal.png";

const bearer = async (page: Page) => ({ authorization: `Bearer ${await sessionToken(page)}` });

/** A question and its answer, stored without touching the screen. */
async function said(page: Page, text: string) {
  const res = await page.request.post("/api/v1/messages", {
    headers: await bearer(page), data: { text, clientId: crypto.randomUUID(), capturedAt: new Date().toISOString() },
  });
  expect(res.status(), await res.text()).toBe(200);
}

/** More lines than the window holds. */
async function longThread(page: Page) {
  for (let i = 1; i <= 10; i++) await said(page, `how did day ${i} go?`);
}

const list = (page: Page) => page.locator("ul.thread");
/** Numbers read as strings: this file is typechecked without the DOM. */
const fromEnd = (page: Page) => page.evaluate<number>(
  `(() => { const l = document.querySelector("ul.thread"); return l.scrollHeight - l.scrollTop - l.clientHeight; })()`);
const scrollTop = (page: Page) => page.evaluate<number>(`document.querySelector("ul.thread").scrollTop`);

async function openAtEnd(page: Page) {
  await page.reload();
  await expect(list(page).locator("li.them").first()).toBeAttached();
  await expect.poll(() => fromEnd(page)).toBeLessThan(2);
}

async function readAbove(page: Page) {
  await page.evaluate(`document.querySelector("ul.thread").scrollTop = 0`);
  await expect(page.locator(".jump")).toBeVisible();
}

test("a meal's menu corrects it: the meal is pinned over the field and the thread stays where she reads", async ({ inWebApp: page }) => {
  await logMeal(page);
  await longThread(page);
  await openAtEnd(page);
  await readAbove(page);

  await page.locator(".thread li.me.mealb").first().click({ button: "right" });
  await expect(page.getByRole("menuitem")).toHaveText(["Correct", "Delete", "Cancel"]);
  await page.getByRole("menuitem", { name: "Correct" }).click();
  await expect(page).toHaveURL(/#\/chat\?focus=/);
  await expect(page.locator(".chat .pin")).toContainText("kcal");
  expect(await scrollTop(page)).toBeLessThan(2);
});

test("a meal's menu deletes it after a confirmation, and Cancel keeps it", async ({ inWebApp: page }) => {
  await logMeal(page);
  await page.reload();
  const meal = page.locator(".thread li.me.mealb");
  const dialog = page.getByRole("dialog", { name: "Delete this meal?" });
  const ask = async () => {
    await meal.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await expect(dialog).toBeVisible();
  };
  await ask();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(meal).toHaveCount(1);

  await ask();
  await dialog.getByRole("button", { name: "Delete this meal" }).click();
  await expect(meal.locator(".card")).toHaveCount(0);
  await expect.poll(async () => {
    const day = await page.request.get("/api/v1/diary/day", { headers: await bearer(page) });
    return (await day.json() as DayResponse).meals.length;
  }).toBe(0);
});

test("a failed line's menu opens on a right click and on a held finger, and Delete drops the line", async ({ inWebApp: page }) => {
  await page.route("**/api/v1/messages", (route) => route.fulfill({
    contentType: "application/x-ndjson", body: '\n{"kind":"analysis-failed"}\n',
  }), { times: 1 });
  await page.locator(".compose .box").fill("is butter ok?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const line = page.locator(".thread li.failed");
  const menu = line.locator(".failmenu");
  await expect(line).toBeVisible();

  await line.locator(".said").click({ button: "right" });
  await expect(menu.locator("button:visible")).toHaveText(["Resend", "Delete"]);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  await line.locator(".said").dispatchEvent("pointerdown", { pointerType: "touch", clientX: 200, clientY: 200 });
  await expect(menu).toBeVisible();
  await menu.getByRole("button", { name: "Delete" }).click();
  await expect(line).toHaveCount(0);
});

test("the thread stays still while she reads above, and the button down counts what is new", async ({ inWebApp: page }) => {
  await longThread(page);
  await openAtEnd(page);
  await readAbove(page);
  const jump = page.locator(".jump");
  await expect(jump.locator(".n")).toBeHidden();

  await said(page, "is oatmeal good?");
  // Away and back: the thread is read and drawn again.
  await page.evaluate(`location.hash = "#/you"`);
  await expect(list(page)).toHaveCount(0);
  await page.evaluate(`location.hash = "#/chat"`);
  await expect(jump.locator(".n")).toHaveText("1");
  expect(await scrollTop(page)).toBeLessThan(2);

  await jump.click();
  await expect(jump).toBeHidden();
  await expect.poll(() => fromEnd(page)).toBeLessThan(2);
});

test("all photos of one send stand in one bubble, also after a reload", async ({ inWebApp: page }) => {
  await page.locator('input[type="file"]').setInputFiles([FIXTURE, FIXTURE, FIXTURE]);
  await page.getByRole("button", { name: "Send the photo" }).click();
  const bubble = page.locator(".thread li.me.pic");
  const whole = async () => {
    await expect(bubble.locator(".card")).toBeVisible();
    await expect(bubble).toHaveCount(1);
    await expect(bubble.locator(".album img")).toHaveCount(3);
  };
  await whole();
  await page.reload();
  await whole();
});

test("a date stands above the first line of each day", async ({ inWebApp: page }) => {
  await said(page, "how did my week go?");
  await said(page, "and today?");
  // The server stamps every line now: the first exchange is shown as yesterday's.
  await page.route("**/api/v1/messages?**", async (route) => {
    const res = await route.fetch();
    const body = await res.json() as { entries: { ts: string }[] };
    for (const e of body.entries.slice(0, 2)) e.ts = new Date(Date.parse(e.ts) - 86_400_000).toISOString();
    await route.fulfill({ response: res, json: body });
  });
  await page.reload();
  await expect(page.locator(".thread > li.day")).toHaveText(["Yesterday", "Today"]);
  await expect(page.locator(".thread > li").first()).toHaveClass(/\bday\b/);
});
