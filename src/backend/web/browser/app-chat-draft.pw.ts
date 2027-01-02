// The web chat composer keeps an unfinished turn: input is never lost to a tab switch or a reload.
// These drive the SPA as a person does; the account switch clears the session cookie without a
// sign-out, because the draft must still stay scoped to whoever typed it.
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import type { DayResponse } from "@eait/shared/contract";
import { expect, logMeal, onboardFast, sessionToken, signIn, test } from "./fixtures.ts";

const FIXTURE = "src/backend/web/browser/fixture-meal.png";
const ASK = "What did you eat?";
const box = (page: Page) => page.locator(".compose .box");

async function expectChatOpen(page: Page): Promise<void> {
  await expect(page.getByRole("heading", { name: "Chat" })).toBeAttached();
  await expect(box(page)).toBeVisible();
}

async function enterChat(page: Page, subject: string): Promise<void> {
  await page.addInitScript("delete window.SpeechRecognition; delete window.webkitSpeechRecognition;");
  await signIn(page, subject);
  await onboardFast(page);
  await page.goto("/#/chat");
  await expectChatOpen(page);
}

async function homeThenChat(page: Page): Promise<void> {
  await page.getByRole("link", { name: "Home" }).click();
  await expect(page.getByRole("heading", { name: "Home" })).toBeAttached();
  await page.getByRole("link", { name: "Chat" }).click();
  await expect(page.getByRole("heading", { name: "Chat" })).toBeAttached();
}

async function mealIds(page: Page, count: number): Promise<string[]> {
  for (let i = 0; i < count; i++) await logMeal(page);
  const day = await page.request.get("/api/v1/diary/day", {
    headers: { authorization: `Bearer ${await sessionToken(page)}` },
  });
  expect(day.status()).toBe(200);
  return ((await day.json()) as DayResponse).meals.map((meal) => meal.id);
}

async function enterChatWithMeals(page: Page, subject: string, count: number): Promise<string[]> {
  await page.addInitScript("delete window.SpeechRecognition; delete window.webkitSpeechRecognition;");
  await signIn(page, subject);
  await onboardFast(page);
  const ids = await mealIds(page, count);
  await page.goto("/#/chat");
  await expectChatOpen(page);
  return ids;
}


/** The outbox rows as IndexedDB holds them — the copy a reload would read, not the page's memory. */
async function outboxRows(page: Page): Promise<{ id: string; held?: { kind: string } }[]> {
  // A string evaluate, like every IndexedDB read in these specs: the backend tsconfig has no DOM
  // types, and a function evaluate would typecheck browser globals as node ones.
  return await page.evaluate(`new Promise((resolve, reject) => {
    const open = indexedDB.open("eait", 1);
    open.onsuccess = () => {
      const read = open.result.transaction("outbox", "readonly").objectStore("outbox").get("entries");
      read.onsuccess = () => resolve(read.result ?? []);
      read.onerror = () => reject(read.error);
    };
    open.onerror = () => reject(open.error);
  })`) as { id: string; held?: { kind: string } }[];
}

function hashTo(page: Page, hash: string): Promise<void> {
  return page.evaluate((h) => { Reflect.get(globalThis, "location").hash = h; }, hash);
}

/** Set the hash and wait for the rebuilt composer's own node: plain and an unfound focus look alike. */
async function hashToRebuiltComposer(page: Page, hash: string): Promise<void> {
  await box(page).evaluate((node) => node.setAttribute("data-before-hash", ""));
  await hashTo(page, hash);
  await page.waitForFunction(() => {
    const doc = Reflect.get(globalThis, "document") as {
      querySelector(selector: string): { hasAttribute(name: string): boolean } | null;
    };
    const composer = doc.querySelector(".compose .box");
    return composer !== null && !composer.hasAttribute("data-before-hash");
  });
}

/** An onboarded account signing in again lands in the app, not back on the first-run questions. */
async function signInAgain(page: Page, subject: string): Promise<void> {
  await page.goto("/start");
  await page.getByRole("link", { name: /already have an account/i }).click();
  await page.getByRole("button", { name: /Continue with google/i }).click();
  await page.getByRole("textbox").fill(subject);
  await page.getByRole("button").click();
  await expect(page).toHaveURL(/\/$|\/start\/(q|country)/);
}

test("a plain draft with a photo does not open in a meal correction", async ({ page }) => {
  const [mealId] = await enterChatWithMeals(page, `draft-place-photo-${Date.now()}`, 1);
  await box(page).fill("plain chat words with their photo");
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveAttribute("title", "fixture-meal.png");

  await hashTo(page, `#/chat?focus=${mealId}`);
  await expect(page.getByPlaceholder("Say what was wrong")).toBeVisible();
  await expect(box(page)).toHaveValue("");
  await expect(page.locator(".tray .thumb")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Send the photo" })).toHaveCount(0);
  await expect(page.locator(".chat .pin")).toContainText("kcal");
});

test("plain and two meal corrections keep their own drafts across hash changes", async ({ page }) => {
  const [first, second] = await enterChatWithMeals(page, `draft-place-meals-${Date.now()}`, 2);
  await box(page).fill("the plain chat draft");

  await hashTo(page, `#/chat?focus=${first}`);
  await expect(box(page)).toHaveValue("");
  await box(page).fill("first meal correction");

  await hashTo(page, `#/chat?focus=${second}`);
  await expect(box(page)).toHaveValue("");
  await box(page).fill("second meal correction");

  await hashTo(page, `#/chat?focus=${first}`);
  await expect(box(page)).toHaveValue("first meal correction");
  await hashTo(page, `#/chat?focus=${second}`);
  await expect(box(page)).toHaveValue("second meal correction");
  await hashTo(page, "#/chat");
  await expect(box(page)).toHaveValue("the plain chat draft");
});

test("send clears only the place it was made in", async ({ page }) => {
  const [mealId] = await enterChatWithMeals(page, `draft-place-send-${Date.now()}`, 1);
  await box(page).fill("how did my week go?");

  await hashTo(page, `#/chat?focus=${mealId}`);
  await expect(box(page)).toHaveValue("");
  await box(page).fill("correction to send");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".thread li.me", { hasText: "correction to send" })).toBeVisible();
  // The pin went with the words: the field is plain chat's again, with its own draft.
  await expect(page).toHaveURL(/#\/chat$/);
  await expect(box(page)).toHaveValue("how did my week go?");

  await hashTo(page, `#/chat?focus=${mealId}`);
  await expect(box(page)).toHaveValue("");
  await box(page).fill("correction draft survives a plain send");
  await hashTo(page, "#/chat");
  await expect(box(page)).toHaveValue("how did my week go?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".thread li.them", { hasText: "Demo answer" })).toBeVisible();

  await hashTo(page, `#/chat?focus=${mealId}`);
  await expect(box(page)).toHaveValue("correction draft survives a plain send");
});

test("photos handed to a send are not saved again while it is out", async ({ page }) => {
  await enterChat(page, `draft-inflight-photo-${Date.now()}`);
  const bytes = readFileSync(FIXTURE);
  await page.locator('input[type="file"]').setInputFiles([
    { name: "first-meal.png", mimeType: "image/png", buffer: bytes },
    { name: "second-meal.png", mimeType: "image/png", buffer: bytes },
  ]);
  await expect(page.locator(".tray .thumb")).toHaveCount(2);

  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let seen!: () => void;
  const requested = new Promise<void>((resolve) => { seen = resolve; });
  await page.route("**/api/v1/meals/photo", async (route) => {
    seen();
    await held;
    await route.fallback().catch(() => {});
  });
  try {
    await page.getByRole("button", { name: "Send the photo" }).click();
    await requested;
    // They left the tray for her bubble.
    await expect(page.locator(".tray .thumb")).toHaveCount(0);

    await page.reload();
    await expectChatOpen(page);
    await expect(page.locator(".tray .thumb")).toHaveCount(0);
  } finally {
    release();
  }
});

test("an unfound focus id is plain chat for the draft, as it is for sending", async ({ page }) => {
  await enterChat(page, `draft-place-gone-${Date.now()}`);
  await box(page).fill("plain draft behind a missing meal");
  await hashToRebuiltComposer(page, "#/chat?focus=meal-that-is-not-there");
  await expect(page.getByPlaceholder(ASK)).toBeVisible();
  await expect(box(page)).toHaveValue("plain draft behind a missing meal");
});

test("sign-out clears the plain and every meal correction draft", async ({ page }) => {
  const subject = `draft-place-signout-${Date.now()}`;
  const [mealId] = await enterChatWithMeals(page, subject, 1);
  await box(page).fill("plain draft to clear");
  await hashTo(page, `#/chat?focus=${mealId}`);
  await expect(box(page)).toHaveValue("");
  await box(page).fill("correction draft to clear");

  await page.goto("/#/you/settings");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/start$/);

  await signInAgain(page, subject);
  await page.goto("/#/chat");
  await expectChatOpen(page);
  await expect(box(page)).toHaveValue("");
  await hashToRebuiltComposer(page, `#/chat?focus=${mealId}`);
  await expect(box(page)).toHaveValue("");
});


test("a half-written text draft survives a tab switch", async ({ page }) => {
  await enterChat(page, `draft-tab-${Date.now()}`);
  await box(page).fill("half a thought about dinner");
  await homeThenChat(page);
  await expect(box(page)).toHaveValue("half a thought about dinner");
});

test("a half-written text draft survives a reload", async ({ page }) => {
  await enterChat(page, `draft-reload-${Date.now()}`);
  await box(page).fill("half a thought about lunch");
  await page.reload();
  await expectChatOpen(page);
  await expect(box(page)).toHaveValue("half a thought about lunch");
});

test("a chosen photo survives a tab switch and a reload, and still sends", async ({ page }) => {
  await enterChat(page, `draft-photo-${Date.now()}`);
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveAttribute("title", "fixture-meal.png");
  await homeThenChat(page);
  await expect(page.locator(".tray .thumb")).toHaveAttribute("title", "fixture-meal.png");
  await page.reload();
  await expectChatOpen(page);
  await expect(page.locator(".tray .thumb")).toHaveAttribute("title", "fixture-meal.png");
  await page.getByRole("button", { name: "Send the photo" }).click();
  await expect(page.locator(".thread")).toContainText("kcal");
});

test("a sent draft is cleared and does not come back on reload", async ({ page }) => {
  await enterChat(page, `draft-send-${Date.now()}`);
  await box(page).fill("how did my week go?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".thread li.them", { hasText: "Demo answer" })).toBeVisible();
  await page.reload();
  await expectChatOpen(page);
  await expect(box(page)).toHaveValue("");

  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveAttribute("title", "fixture-meal.png");
  await page.getByRole("button", { name: "Send the photo" }).click();
  await expect(page.locator(".thread")).toContainText("kcal");
  await expect(page.locator(".tray .thumb")).toHaveCount(0);
  await page.reload();
  await expectChatOpen(page);
  await expect(page.locator(".tray .thumb")).toHaveCount(0);
});

test("a draft is cleared on sign-out", async ({ page }) => {
  const subject = `draft-signout-${Date.now()}`;
  await enterChat(page, subject);
  await box(page).fill("draft that must leave with me");
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveAttribute("title", "fixture-meal.png");
  // Durable BEFORE the sign-out, or the clear below has nothing to clear and the test proves
  // nothing (#1476): the save is a promise the composer's own wiring does not await.
  await expect.poll(async () => (await chatDraftRows(page)).some((r) => r.text === "draft that must leave with me"), { timeout: 10000 }).toBe(true);
  await expect.poll(async () => (await chatDraftRows(page)).some((r) => r.photos === 1), { timeout: 10000 }).toBe(true);
  await page.goto("/#/you/settings");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/start$/);

  await signInAgain(page, subject);
  await page.goto("/#/chat");
  await expectChatOpen(page);
  await expect(box(page)).toHaveValue("");
  await expect(page.locator(".tray .thumb")).toHaveCount(0);
});

test("another account in the same browser never sees the first account's draft", async ({ page }) => {
  const first = `draft-first-${Date.now()}`;
  const second = `draft-second-${Date.now()}`;
  await enterChat(page, first);
  await box(page).fill("the first account's unfinished words");
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveAttribute("title", "fixture-meal.png");

  // The session disappears without the sign-out path running: the local draft survives, but only
  // for the account whose id is on it.
  await page.context().clearCookies();
  await signIn(page, second);
  await onboardFast(page);
  await page.goto("/#/chat");
  await expectChatOpen(page);
  await expect(box(page)).toHaveValue("");
  await expect(page.locator(".tray .thumb")).toHaveCount(0);
});


test("the outbox write lands before the draft is cleared", async ({ page }) => {
  await page.addInitScript(`
    window.__chatSendOps = [];
    const ops = window.__chatSendOps;
    const stamp = (op) => ops.push(Math.round(performance.now()) + ":" + op);
    document.addEventListener("submit", () => stamp("SUBMIT"), true);
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (key === "entries") stamp("put:entries");
      if (typeof key === "string" && key.startsWith("chat-draft:")) stamp("put:draft:" + key.slice(-12));
      return put.call(this, value, key);
    };
    const del = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (key) {
      stamp("delete:" + (typeof key === "string" ? key.slice(-14) : "range"));
      return del.call(this, key);
    };
  `);
  await enterChat(page, `draft-order-${Date.now()}`);
  await box(page).fill("how did my week go?");
  // The draft's writes are serialized behind one another: wait until they settle, or saves queued
  // before the click land in the measurement as noise that has nothing to do with the send.
  await expect.poll(async () => {
    const before = await page.evaluate("window.__chatSendOps.length") as number;
    await new Promise((resolve) => setTimeout(resolve, 300));
    const after = await page.evaluate("window.__chatSendOps.length") as number;
    return before > 0 && before === after;
  }, { timeout: 10000 }).toBe(true);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".thread li.them", { hasText: "Demo answer" })).toBeVisible();

  // Only what the send itself does counts: draft saves from typing settle before the click, and
  // anything still landing after SUBMIT would be noise the ordering invariant is not about.
  const stamped = await page.evaluate("window.__chatSendOps") as string[];
  const ops = stamped.slice(stamped.findIndex((op) => op.endsWith("SUBMIT")) + 1).map((op) => op.replace(/^\d+:/, ""));
  const keptAt = ops.indexOf("put:entries");
  const clearedAt = ops.findIndex((op) => op.startsWith("delete"));
  expect(keptAt).toBeGreaterThanOrEqual(0);
  expect(clearedAt).toBeGreaterThan(keptAt);
  expect(await outboxRows(page)).toEqual([]);
});

test("when the outbox write itself fails, a send with no answer leaves the draft", async ({ page }) => {
  await page.addInitScript(`
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (key === "entries") throw new DOMException("the store is full", "QuotaExceededError");
      return put.call(this, value, key);
    };
  `);
  let posts = 0;
  await page.route("**/api/v1/messages", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts += 1;
    return route.abort("connectionreset");
  });
  await enterChat(page, `draft-store-fails-${Date.now()}`);
  await box(page).fill("words the store cannot keep");
  const send = page.getByRole("button", { name: "Send", exact: true });
  await send.click();
  await expect.poll(() => posts).toBe(1);
  await expect(send).toBeEnabled();
  await expect(box(page)).toHaveValue("words the store cannot keep");

  await page.reload();
  await expectChatOpen(page);
  await expect(box(page)).toHaveValue("words the store cannot keep");
  expect(await outboxRows(page)).toEqual([]);
});

test("a refused send leaves one held copy and nothing in the composer", async ({ page }) => {
  await page.route("**/api/v1/messages", (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    return route.fulfill({
      status: 402, contentType: "application/json",
      body: JSON.stringify({ error: "subscription-required" }),
    });
  });
  await enterChat(page, `draft-refusal-copy-${Date.now()}`);
  await box(page).fill("two boiled eggs");
  await page.getByRole("button", { name: "Send", exact: true }).click();

  const mine = page.locator(".thread li.me", { hasText: "two boiled eggs" });
  await expect(mine).toHaveCount(1);
  await expect(mine).toContainText("Logging meals needs a subscription. Start your free trial to carry on.");
  await expect(box(page)).toHaveValue("");
  const rows = await outboxRows(page);
  expect(rows).toHaveLength(1);
  expect(rows[0]?.held?.kind).toBe("subscription-required");
});

/** The chat-draft rows as IndexedDB holds them — the copy a reload would read. */
async function chatDraftRows(page: Page): Promise<{ key: string; photos: number; text?: string }[]> {
  return await page.evaluate(`new Promise((resolve, reject) => {
    const open = indexedDB.open("eait", 1);
    open.onsuccess = () => {
      const range = IDBKeyRange.bound("chat-draft:", "chat-draft:" + String.fromCharCode(0xffff));
      const rows = [];
      const cursorReq = open.result.transaction("outbox", "readonly").objectStore("outbox").openCursor(range);
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          rows.push({
            key: String(cursor.key),
            photos: Array.isArray(cursor.value.photos) ? cursor.value.photos.length : -1,
            text: typeof cursor.value.text === "string" ? cursor.value.text : undefined,
          });
          cursor.continue();
          return;
        }
        resolve(rows);
      };
      cursorReq.onerror = () => reject(cursorReq.error);
    };
    open.onerror = () => reject(open.error);
  })`) as { key: string; photos: number; text?: string }[];
}

test("a failed draft read leaves the stored rows alone: typing loses no photo (#1476)", async ({ page }) => {
  await enterChat(page, `draft-readfail-${Date.now()}`);
  await box(page).fill("words with their photo");
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveAttribute("title", "fixture-meal.png");
  // Both rows durable before the sabotage.
  await expect.poll(async () => (await chatDraftRows(page)).some((r) => r.photos === 1), { timeout: 10000 }).toBe(true);

  // The next reload's chat-draft read fails once — a private-mode or quota-flavoured IndexedDB
  // refusal — then storage works again.
  await page.addInitScript(`
    const realGetAll = IDBObjectStore.prototype.getAll;
    IDBObjectStore.prototype.getAll = function (query) {
      const lower = query && typeof query === "object" && "lower" in query ? query.lower : null;
      if (typeof lower === "string" && lower.startsWith("chat-draft:") && !sessionStorage.getItem("draftSabotageDone")) {
        sessionStorage.setItem("draftSabotageDone", "1");
        throw new DOMException("the read is refused", "UnknownError");
      }
      return realGetAll.call(this, query);
    };
  `);
  await page.reload();
  // The composer opens EMPTY — the read failed — but the rows underneath must not be touched.
  await expectChatOpen(page);
  await expect(box(page)).toHaveValue("");
  await expect(page.locator(".tray .thumb")).toHaveCount(0);

  await box(page).pressSequentially("x");
  // Let the keystroke's save settle.
  await expect.poll(async () => (await chatDraftRows(page)).some((r) => r.text === "x"), { timeout: 10000 }).toBe(true);

  await page.reload();
  await expectChatOpen(page);
  // THE photos row survived: the photo is back in the composer. Red in two ways today — the
  // opening arm() deletes both rows outright, and the first keystroke writes photos: [] over it.
  await expect(page.locator(".tray .thumb")).toHaveAttribute("title", "fixture-meal.png");
});

test("a send that fails after sign-out does not write the draft back (#1476)", async ({ page }) => {
  const [mealId] = await enterChatWithMeals(page, `draft-signout-send-${Date.now()}`, 1);
  await hashTo(page, `#/chat?focus=${mealId}`);
  await expect(page.locator(".chat .pin")).toContainText("kcal");
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveAttribute("title", "fixture-meal.png");
  await expect.poll(async () => (await chatDraftRows(page)).some((r) => r.photos === 1), { timeout: 10000 }).toBe(true);

  // The upload hangs on the wire; the sign-out's own network call hangs too, so the moment the
  // upload fails is AFTER the draft rows were cleared but while the page is still alive.
  let releaseSend!: () => void;
  let releaseSignout!: () => void;
  const sendGate = new Promise<void>((r) => { releaseSend = r; });
  const signoutGate = new Promise<void>((r) => { releaseSignout = r; });
  await page.route(`**/api/v1/meals/${mealId}/photos`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await sendGate;
    return route.abort("connectionreset").catch(() => {});
  });
  await page.route("**/start/session/signout", async (route) => {
    await signoutGate;
    return route.fallback();
  });

  await page.getByRole("button", { name: "Send the photo" }).click();
  await page.goto("/#/you/settings");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  // The teardown clears every draft row, then hangs inside the sign-out call.
  await expect.poll(async () => (await chatDraftRows(page)).length, { timeout: 10000 }).toBe(0);

  // NOW the upload fails: its catch re-arms the composer — and without a guard, saves the rows back.
  releaseSend();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  expect((await chatDraftRows(page)).length).toBe(0);
  releaseSignout();
});

test("after a sign-in following sign-out the draft keeps words again (#1476)", async ({ page }) => {
  const subject = `draft-resignin-${Date.now()}`;
  await enterChat(page, subject);
  await page.goto("/#/you/settings");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/start$/);

  await signInAgain(page, subject);
  await page.goto("/#/chat");
  await expectChatOpen(page);
  await box(page).fill("typed after signing back in");
  await expect.poll(async () => (await chatDraftRows(page)).some((r) => r.text === "typed after signing back in"), { timeout: 10000 }).toBe(true);

  await page.reload();
  await expectChatOpen(page);
  await expect(box(page)).toHaveValue("typed after signing back in");
});

test("a second tab clearing the draft does not cost this tab its photos row (#1476)", async ({ page, context }) => {
  await enterChat(page, `draft-twotab-${Date.now()}`);
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveAttribute("title", "fixture-meal.png");
  await expect.poll(async () => (await chatDraftRows(page)).some((r) => r.photos === 1), { timeout: 10000 }).toBe(true);

  // Tab B, same browser, same account: it reads the same draft and drops the attachment — a
  // deliberate empty, which clears both rows as it should.
  const other = await context.newPage();
  await other.goto("/#/chat");
  await expect(other.locator("h1", { hasText: "Chat" })).toBeVisible();
  await expect(other.locator(".tray .thumb")).toHaveAttribute("title", "fixture-meal.png");
  await other.locator(".tray .thumb .x").click();
  await expect(other.locator(".tray .thumb")).toHaveCount(0);
  await expect.poll(async () => (await chatDraftRows(page)).length, { timeout: 10000 }).toBe(0);

  // Tab A still holds the photo in ITS composer — and its next keystroke must put the photos row
  // back rather than write the words row alone over a gap.
  await expect(page.locator(".tray .thumb")).toHaveAttribute("title", "fixture-meal.png");
  await box(page).fill("h");
  await expect.poll(async () => (await chatDraftRows(page)).some((r) => r.text === "h"), { timeout: 10000 }).toBe(true);
  await expect.poll(async () => (await chatDraftRows(page)).some((r) => r.photos === 1), { timeout: 10000 }).toBe(true);

  await page.reload();
  await expectChatOpen(page);
  await expect(box(page)).toHaveValue("h");
  await expect(page.locator(".tray .thumb")).toHaveAttribute("title", "fixture-meal.png");
  await other.close();
});

test("an answered photo send after a reload leaves no photos row behind (#1476)", async ({ page }) => {
  const [mealId] = await enterChatWithMeals(page, `draft-sentphotos-${Date.now()}`, 1);
  await hashTo(page, `#/chat?focus=${mealId}`);
  await expect(page.locator(".chat .pin")).toContainText("kcal");
  await box(page).fill("it was only half the portion");
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveAttribute("title", "fixture-meal.png");
  await expect.poll(async () => (await chatDraftRows(page)).some((r) => r.photos === 1), { timeout: 10000 }).toBe(true);

  // The reload restores the draft UNTOUCHED: nothing typed or picked since the load.
  await page.reload();
  await expect(page.locator(".tray .thumb")).toHaveAttribute("title", "fixture-meal.png");
  await expect(box(page)).toHaveValue("it was only half the portion");

  await page.getByRole("button", { name: "Send the photo" }).click();
  // The server answers 'attached': the chip leaves the composer — and the row must leave with it.
  await expect(page.locator(".tray .thumb")).toHaveCount(0);
  await expect.poll(async () => {
    const rows = await chatDraftRows(page);
    return rows.every((r) => r.photos === 0 || r.photos === undefined || r.text !== undefined);
  }, { timeout: 10000 }).toBe(true);
  expect((await chatDraftRows(page)).some((r) => (r.photos ?? 0) > 0)).toBe(false);

  await page.reload();
  await expectChatOpen(page);
  await expect(page.locator(".tray .thumb")).toHaveCount(0);
  await expect(box(page)).toHaveValue("it was only half the portion");
});

/** The draft rows with whether the photos row carries a repeat key. */
async function chatDraftRowsWithKeys(page: Page): Promise<{ key: boolean; photos: number }[]> {
  return await page.evaluate(`new Promise((resolve, reject) => {
    const open = indexedDB.open("eait", 1);
    open.onsuccess = () => {
      const range = IDBKeyRange.bound("chat-draft:", "chat-draft:" + String.fromCharCode(0xffff));
      const rows = [];
      const cursorReq = open.result.transaction("outbox", "readonly").objectStore("outbox").openCursor(range);
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor === null) { resolve(rows); return; }
        const row = cursor.value;
        rows.push({ key: typeof row.key === "string", photos: Array.isArray(row.photos) ? row.photos.length : 0 });
        cursor.continue();
      };
      cursorReq.onerror = () => reject(cursorReq.error);
    };
    open.onerror = () => reject(open.error);
  })`);
}

test("a photo picked while the upload is out survives its answered failure (#1488)", async ({ page }) => {
  const [mealId] = await enterChatWithMeals(page, `draft-midupload-${Date.now()}`, 1);
  await hashTo(page, `#/chat?focus=${mealId}`);
  await expect(page.locator(".chat .pin")).toContainText("kcal");
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveCount(1);
  await expect.poll(async () => (await chatDraftRows(page)).some((r) => r.photos === 1), { timeout: 10000 }).toBe(true);

  // The upload hangs; a second photo is picked while it is out.
  let releaseUpload!: () => void;
  const uploadGate = new Promise<void>((r) => { releaseUpload = r; });
  await page.route(`**/api/v1/meals/${mealId}/photos`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await uploadGate;
    return route.fulfill({
      status: 500, contentType: "application/json",
      body: JSON.stringify({ error: "internal" }),
    });
  });
  await page.getByRole("button", { name: "Send the photo" }).click();
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveCount(2);
  await expect.poll(async () => (await chatDraftRows(page)).some((r) => r.photos === 2), { timeout: 10000 }).toBe(true);

  // The server ANSWERS a failure. The list is no longer the one that was sent, so no key exists
  // for it: the rotation must not mint one, and the row must never fall back to the send-time list.
  releaseUpload();
  await expect(page.locator(".notice")).toBeVisible();
  const rows = await chatDraftRowsWithKeys(page);
  const photosRow = rows.find((r) => r.photos > 0);
  expect(photosRow?.photos).toBe(2);
  expect(photosRow?.key).toBe(false);

  await page.reload();
  await expectChatOpen(page);
  await expect(page.locator(".tray .thumb")).toHaveCount(2);
});

/** The clientId a multipart POST carried, read off the raw body; null when none was sent. */
function clientIdOf(body: string | null): string | null {
  if (body === null) return null;
  const match = /name="clientId"\r\n\r\n([0-9a-f-]{36})/.exec(body);
  return match?.[1] ?? null;
}

/** Hold the shrink deterministically: the bundle's createImageBitmap waits on a page-level gate,
    so a pick can be made to land inside the shrink window rather than near it (#1488). */
async function shrinkGate(page: Page): Promise<void> {
  await page.addInitScript(`(() => {
    const real = window.createImageBitmap.bind(window);
    window.__shrinkHold = false;
    window.__shrinkRelease = null;
    window.createImageBitmap = async (...args) => {
      if (window.__shrinkHold) await new Promise((r) => { window.__shrinkRelease = r; });
      return real(...args);
    };
  })()`);
}

test("a photo picked during the shrink gets no key minted over it (#1488)", async ({ page }) => {
  await shrinkGate(page);
  const [mealId] = await enterChatWithMeals(page, `draft-shrinkpick-${Date.now()}`, 1);
  await hashTo(page, `#/chat?focus=${mealId}`);
  await expect(page.locator(".chat .pin")).toContainText("kcal");
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveCount(1);

  // The shrink is held: the Send is pressed, and the pick lands BEFORE the key is taken.
  await page.evaluate("window.__shrinkHold = true");
  await page.getByRole("button", { name: "Send the photo" }).click();
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveCount(2);

  let releaseUpload!: () => void;
  const uploadGate = new Promise<void>((r) => { releaseUpload = r; });
  await page.route(`**/api/v1/meals/${mealId}/photos`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await uploadGate;
    return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "internal" }) });
  });
  await page.evaluate("window.__shrinkRelease && window.__shrinkRelease()");
  releaseUpload();

  await expect(page.locator(".notice")).toBeVisible();
  const rows = await chatDraftRowsWithKeys(page);
  const photosRow = rows.find((r) => r.photos > 0);
  expect(photosRow?.photos).toBe(2);
  expect(photosRow?.key).toBe(false);
});

test("a restored key survives a photo picked during the shrink (#1488)", async ({ page }) => {
  await shrinkGate(page);
  const [mealId] = await enterChatWithMeals(page, `draft-shrinkkey-${Date.now()}`, 1);
  await hashTo(page, `#/chat?focus=${mealId}`);
  await expect(page.locator(".chat .pin")).toContainText("kcal");
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveCount(1);

  // The first upload dies with NO answer: the key stays. Read it off the wire.
  const keys: (string | null)[] = [];
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((r) => { releaseFirst = r; });
  await page.route(`**/api/v1/meals/${mealId}/photos`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    keys.push(clientIdOf(route.request().postData()));
    await firstGate;
    return route.abort("connectionreset").catch(() => {});
  });
  await page.getByRole("button", { name: "Send the photo" }).click();
  await expect.poll(() => keys.length, { timeout: 10000 }).toBe(1);
  releaseFirst();
  await expect(page.locator(".notice")).toBeVisible();

  await page.reload();
  await expect(page.locator(".tray .thumb")).toHaveCount(1);

  // Second Send, a pick during the shrink: the repeat must still go under the SAME key.
  await page.evaluate("window.__shrinkHold = true");
  const secondPosts: (string | null)[] = [];
  await page.unroute(`**/api/v1/meals/${mealId}/photos`);
  await page.route(`**/api/v1/meals/${mealId}/photos`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    secondPosts.push(clientIdOf(route.request().postData()));
    return route.abort("connectionreset").catch(() => {});
  });
  await page.getByRole("button", { name: "Send the photo" }).click();
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveCount(2);
  await page.evaluate("window.__shrinkRelease && window.__shrinkRelease()");
  await expect.poll(() => secondPosts.length, { timeout: 10000 }).toBe(1);
  expect(secondPosts[0]).toBe(keys[0]);
});

test("an answered upload removes only the photos it sent, not one picked mid-upload (#1488)", async ({ page }) => {
  const [mealId] = await enterChatWithMeals(page, `draft-keepsent-${Date.now()}`, 1);
  await hashTo(page, `#/chat?focus=${mealId}`);
  await expect(page.locator(".chat .pin")).toContainText("kcal");
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveCount(1);

  let releaseUpload!: () => void;
  const uploadGate = new Promise<void>((r) => { releaseUpload = r; });
  await page.route(`**/api/v1/meals/${mealId}/photos`, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await uploadGate;
    return route.fallback();
  });
  await page.getByRole("button", { name: "Send the photo" }).click();
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveCount(2);

  // The server answers attached: the SENT photo leaves, the picked one stays, composer and row.
  releaseUpload();
  await expect(page.locator(".tray .thumb")).toHaveCount(1, { timeout: 15000 });
  await expect.poll(async () => (await chatDraftRows(page)).some((r) => r.photos === 1), { timeout: 10000 }).toBe(true);

  await page.reload();
  await expectChatOpen(page);
  await expect(page.locator(".tray .thumb")).toHaveCount(1);
});

test("a photo turn's answered send removes only the photos it sent (#1488)", async ({ page }) => {
  await enterChat(page, `draft-turnkeep-${Date.now()}`);
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveCount(1);

  let releaseSend!: () => void;
  const sendGate = new Promise<void>((r) => { releaseSend = r; });
  await page.route("**/api/v1/meals/photo", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await sendGate;
    return route.fallback();
  });
  await page.getByRole("button", { name: "Send the photo" }).click();
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  // The sent one left for her bubble; the tray holds the new pick alone.
  await expect(page.locator(".tray .thumb")).toHaveCount(1);

  releaseSend();
  await expect(page.locator(".thread li.me")).toHaveCount(1, { timeout: 15000 });
  await expect(page.locator(".tray .thumb")).toHaveCount(1);

  // The row must hold the kept photo BEFORE the reload, or the reload races its save (#1498).
  await expect.poll(async () => (await chatDraftRows(page)).some((r) => r.photos === 1), { timeout: 10000 }).toBe(true);
  await page.reload();
  await expectChatOpen(page);
  await expect(page.locator(".tray .thumb")).toHaveCount(1);
});

test("a photo picked during a photo turn's shrink survives a reload before the answer (#1498)", async ({ page }) => {
  await shrinkGate(page);
  await enterChat(page, `draft-turnshrink-${Date.now()}`);
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveCount(1);

  // The POST is held before the shrink lets go: the answer cannot arrive ahead of the reload.
  let postSeen!: () => void;
  const requested = new Promise<void>((r) => { postSeen = r; });
  let releaseSend!: () => void;
  const sendGate = new Promise<void>((r) => { releaseSend = r; });
  await page.route("**/api/v1/meals/photo", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    postSeen();
    await sendGate;
    return route.fallback();
  });

  // The shrink is held: the Send is pressed, and the second pick lands inside the shrink window.
  await page.evaluate("window.__shrinkHold = true");
  await page.getByRole("button", { name: "Send the photo" }).click();
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".tray .thumb")).toHaveCount(2);
  await page.evaluate("window.__shrinkRelease && window.__shrinkRelease()");

  // The POST on the wire means the turn is safe and clearForSend has run: the window is open —
  // the draft was cleared whole, and the row with the picked photo comes back only with the answer.
  await requested;
  await page.reload();
  releaseSend();
  await expectChatOpen(page);
  await expect(page.locator(".tray .thumb")).toHaveCount(1);
});

test("Chat opened while the sign-in is still slow stays open", async ({ page }) => {
  await enterChat(page, `draft-slow-signin-${Date.now()}`);
  let release = (): void => {};
  const held = new Promise<void>((done) => { release = done; });
  let asked = false;
  await page.route("**/start/session/token", async (r) => { asked = true; await held; await r.fallback(); });
  await page.goto("about:blank");
  await page.goto("/");
  await expect.poll(() => asked).toBe(true);
  await hashTo(page, "#/chat");
  release();
  await expectChatOpen(page);
  expect(new URL(page.url()).hash).toBe("#/chat");
});
