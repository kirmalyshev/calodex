// The web chat composer keeps an unfinished turn: input is never lost to a tab switch or a reload.
// These drive the SPA as a person does; the account switch clears the session cookie without a
// sign-out, because the draft must still stay scoped to whoever typed it.
import type { Page } from "@playwright/test";
import { expect, onboardFast, signIn, test } from "./fixtures.ts";

const FIXTURE = "src/backend/web/browser/fixture-meal.png";
const ASK = "What did you eat?";
const box = (page: Page) => page.locator(".compose .box");

async function enterChat(page: Page, subject: string): Promise<void> {
  await page.addInitScript("delete window.SpeechRecognition; delete window.webkitSpeechRecognition;");
  await signIn(page, subject);
  await onboardFast(page);
  await page.goto("/#/chat");
  await expect(page.getByPlaceholder(ASK)).toBeVisible();
}

async function homeThenChat(page: Page): Promise<void> {
  await page.getByRole("link", { name: "Home" }).click();
  await expect(page.getByRole("heading", { name: "Home" })).toBeAttached();
  await page.getByRole("link", { name: "Chat" }).click();
  await expect(page.getByRole("heading", { name: "Chat" })).toBeAttached();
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
  await expect(box(page)).toHaveValue("half a thought about lunch");
});

test("a chosen photo survives a tab switch and a reload, and still sends", async ({ page }) => {
  await enterChat(page, `draft-photo-${Date.now()}`);
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".chips .chip")).toContainText("fixture-meal.png");
  await homeThenChat(page);
  await expect(page.locator(".chips .chip")).toContainText("fixture-meal.png");
  await page.reload();
  await expect(page.locator(".chips .chip")).toContainText("fixture-meal.png");
  await page.getByRole("button", { name: "Send the photo" }).click();
  await expect(page.locator(".thread")).toContainText("kcal");
});

test("a sent draft is cleared and does not come back on reload", async ({ page }) => {
  await enterChat(page, `draft-send-${Date.now()}`);
  await box(page).fill("how did my week go?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator(".thread li.them", { hasText: "Demo answer" })).toBeVisible();
  await page.reload();
  await expect(box(page)).toHaveValue("");

  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".chips .chip")).toContainText("fixture-meal.png");
  await page.getByRole("button", { name: "Send the photo" }).click();
  await expect(page.locator(".thread")).toContainText("kcal");
  await expect(page.locator(".chips .chip")).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".chips .chip")).toHaveCount(0);
});

test("a draft is cleared on sign-out", async ({ page }) => {
  const subject = `draft-signout-${Date.now()}`;
  await enterChat(page, subject);
  await box(page).fill("draft that must leave with me");
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".chips .chip")).toContainText("fixture-meal.png");
  await page.goto("/#/you/settings");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/start$/);

  await signInAgain(page, subject);
  await page.goto("/#/chat");
  await expect(box(page)).toHaveValue("");
  await expect(page.locator(".chips .chip")).toHaveCount(0);
});

test("another account in the same browser never sees the first account's draft", async ({ page }) => {
  const first = `draft-first-${Date.now()}`;
  const second = `draft-second-${Date.now()}`;
  await enterChat(page, first);
  await box(page).fill("the first account's unfinished words");
  await page.locator('input[type="file"]').setInputFiles(FIXTURE);
  await expect(page.locator(".chips .chip")).toContainText("fixture-meal.png");

  // The session disappears without the sign-out path running: the local draft survives, but only
  // for the account whose id is on it.
  await page.context().clearCookies();
  await signIn(page, second);
  await onboardFast(page);
  await page.goto("/#/chat");
  await expect(box(page)).toHaveValue("");
  await expect(page.locator(".chips .chip")).toHaveCount(0);
});
