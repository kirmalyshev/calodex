// The Subscription panel after a return to the tab: it reads the current account again and draws
// that answer in the open panel, without losing the panel to a slow or refused read.
import type { Page } from "@playwright/test";
import type { ProfileResponse } from "@eait/shared/contract";
import { dayMonthAt } from "@eait/shared";
import { expect, test } from "./fixtures.ts";

const DAY_MS = 86_400_000;

type Edit = (body: ProfileResponse, read: number) => void;

interface Reads {
  count: () => number;
  reset: () => void;
}

/** Every GET /profile after this route is installed, edited by the spec; failures count as reads too. */
const stubProfile = async (page: Page, edit: Edit, fails: () => boolean = () => false): Promise<Reads> => {
  let count = 0;
  await page.route("**/v1/profile", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    count += 1;
    if (fails()) return route.fulfill({ status: 500, json: { error: "down" } });
    const res = await route.fetch();
    const body = await res.json() as ProfileResponse;
    edit(body, count);
    return route.fulfill({ response: res, json: body });
  });
  return { count: () => count, reset: () => { count = 0; } };
};

const trial = (body: ProfileResponse, ends: Date, daysLeft = 2): void => {
  body.entitlement = {
    ...body.entitlement,
    active: true,
    expiresAt: ends.toISOString(),
    trial: true,
    trialDaysLeft: daysLeft,
    lapsed: false,
    productId: "yearly",
    source: "app_store",
    bonusUntil: null,
  };
};

const paid = (body: ProfileResponse, ends: Date): void => {
  body.entitlement = {
    ...body.entitlement,
    active: true,
    expiresAt: ends.toISOString(),
    trial: false,
    trialDaysLeft: null,
    lapsed: false,
    productId: "yearly",
    source: "app_store",
    bonusUntil: null,
  };
};

const ended = (body: ProfileResponse): void => {
  body.entitlement = {
    ...body.entitlement,
    active: false,
    expiresAt: null,
    trial: false,
    trialDaysLeft: null,
    lapsed: true,
    productId: null,
    source: null,
    bonusUntil: null,
  };
};

/** Reach You and open the panel under the stubbed profile. The reload is what replaces the fixture's cached first read. */
const openSubscription = async (page: Page) => {
  await page.goto("/#/you");
  await page.reload();
  const row = page.getByRole("button", { name: /^Subscription/ });
  await expect(row).toBeVisible();
  await row.click();
  const panel = page.getByRole("dialog", { name: "Subscription" });
  await expect(panel).toBeVisible();
  return panel;
};

/** The return signal, as a string because this suite typechecks without the DOM library. */
const tabReturns = (page: Page): Promise<unknown> =>
  page.evaluate(`document.dispatchEvent(new Event("visibilitychange"))`);

const shownDate = (zone: string, at: Date): string => dayMonthAt("en", zone, at);

test("a trial renewed while the tab was away is drawn from the return read", async ({ inWebApp: page }) => {
  const trialEnds = new Date(Date.now() + 2 * DAY_MS);
  const renewedEnds = new Date(Date.now() + 300 * DAY_MS);
  let zone = "UTC";
  let state: "trial" | "paid" = "trial";
  const reads = await stubProfile(page, (body) => {
    zone = body.timezone;
    if (state === "trial") trial(body, trialEnds);
    else paid(body, renewedEnds);
  });
  const panel = await openSubscription(page);
  await expect(panel).toContainText("Your free trial");

  state = "paid";
  reads.reset();
  await tabReturns(page);

  await expect(panel).toContainText(`until ${shownDate(zone, renewedEnds)}`);
  await expect(panel).not.toContainText("Your free trial");
  expect(reads.count()).toBe(1);
});

test("a period that ended while the tab was away is drawn from the return read", async ({ inWebApp: page }) => {
  const firstEnds = new Date(Date.now() + 40 * DAY_MS);
  let zone = "UTC";
  let state: "paid" | "ended" = "paid";
  const reads = await stubProfile(page, (body) => {
    zone = body.timezone;
    if (state === "paid") paid(body, firstEnds);
    else ended(body);
  });
  const panel = await openSubscription(page);
  await expect(panel).toContainText(`until ${shownDate(zone, firstEnds)}`);

  state = "ended";
  reads.reset();
  await tabReturns(page);

  await expect(panel).toContainText("ended");
  await expect(panel).not.toContainText(`until ${shownDate(zone, firstEnds)}`);
  expect(reads.count()).toBe(1);
});

test("a failed return read leaves the panel as it was, without an error", async ({ inWebApp: page }) => {
  const trialEnds = new Date(Date.now() + 2 * DAY_MS);
  let fail = false;
  const reads = await stubProfile(page, (body) => trial(body, trialEnds), () => fail);
  const panel = await openSubscription(page);
  await expect(panel).toContainText("Your free trial");

  fail = true;
  reads.reset();
  await tabReturns(page);

  await expect.poll(reads.count).toBe(1);
  await page.waitForTimeout(100);
  await expect(panel).toContainText("Your free trial");
  await expect(panel.locator(".error, .notice")).toHaveCount(0);
});


test("a return read keeps the panel's scroll place", async ({ inWebApp: page }) => {
  await page.setViewportSize({ width: 390, height: 280 });
  const firstEnds = new Date(Date.now() + 2 * DAY_MS);
  const laterEnds = new Date(Date.now() + 5 * DAY_MS);
  let daysLeft = 2;
  const reads = await stubProfile(page, (body) => trial(body, daysLeft === 2 ? firstEnds : laterEnds, daysLeft));
  const panel = await openSubscription(page);
  await expect(panel).toContainText("Your free trial");
  const before = await panel.innerText();
  const scroll = await panel.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    return el.scrollTop;
  });
  expect(scroll).toBeGreaterThan(0);

  daysLeft = 5;
  reads.reset();
  await tabReturns(page);

  await expect(panel).not.toHaveText(before);
  expect(reads.count()).toBe(1);
  expect(await panel.evaluate((el) => el.scrollTop)).toBe(scroll);
});

test("nothing is read for the panel once it is closed", async ({ inWebApp: page }) => {
  const trialEnds = new Date(Date.now() + 2 * DAY_MS);
  const reads = await stubProfile(page, (body) => trial(body, trialEnds));
  const panel = await openSubscription(page);
  await expect(panel).toContainText("Your free trial");
  reads.reset();

  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await tabReturns(page);
  await page.waitForTimeout(250);

  expect(reads.count()).toBe(0);
});

test("an answer for another account is not drawn in the open panel", async ({ inWebApp: page }) => {
  const trialEnds = new Date(Date.now() + 2 * DAY_MS);
  const otherEnds = new Date(Date.now() + 300 * DAY_MS);
  let zone = "UTC";
  let other = false;
  const reads = await stubProfile(page, (body) => {
    zone = body.timezone;
    if (!other) return trial(body, trialEnds);
    body.profile.user_id = "another-account";
    paid(body, otherEnds);
  });
  const panel = await openSubscription(page);
  await expect(panel).toContainText("Your free trial");

  other = true;
  reads.reset();
  await tabReturns(page);

  await expect.poll(reads.count).toBe(1);
  await page.waitForTimeout(100);
  await expect(panel).toContainText("Your free trial");
  await expect(panel).not.toContainText(shownDate(zone, otherEnds));
});

test("an older return answer does not replace a newer one", async ({ inWebApp: page }) => {
  const trialEnds = new Date(Date.now() + 2 * DAY_MS);
  const olderEnds = new Date(Date.now() + 40 * DAY_MS);
  const newerEnds = new Date(Date.now() + 300 * DAY_MS);
  let zone = "UTC";
  let open = false;
  let returns = 0;
  const gates = new Map<number, () => void>();

  await page.route("**/v1/profile", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = await res.json() as ProfileResponse;
    zone = body.timezone;
    if (!open) {
      trial(body, trialEnds);
      return route.fulfill({ response: res, json: body });
    }
    returns += 1;
    const read = returns;
    paid(body, read === 1 ? olderEnds : newerEnds);
    await new Promise<void>((resolve) => gates.set(read, resolve));
    return route.fulfill({ response: res, json: body });
  });

  const panel = await openSubscription(page);
  await expect(panel).toContainText("Your free trial");
  open = true;
  await page.evaluate(`document.dispatchEvent(new Event("visibilitychange")); document.dispatchEvent(new Event("visibilitychange"));`);
  await expect.poll(() => gates.size).toBe(2);

  gates.get(2)!();
  await expect(panel).toContainText(`until ${shownDate(zone, newerEnds)}`);
  gates.get(1)!();
  await page.waitForTimeout(200);

  await expect(panel).toContainText(`until ${shownDate(zone, newerEnds)}`);
  await expect(panel).not.toContainText(shownDate(zone, olderEnds));
  expect(returns).toBe(2);
});

test("a newer failed read does not erase an older answer", async ({ inWebApp: page }) => {
  const trialEnds = new Date(Date.now() + 2 * DAY_MS);
  const answeredEnds = new Date(Date.now() + 40 * DAY_MS);
  let zone = "UTC";
  let open = false;
  let returns = 0;
  const gates = new Map<number, () => void>();

  await page.route("**/v1/profile", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = await res.json() as ProfileResponse;
    zone = body.timezone;
    if (!open) {
      trial(body, trialEnds);
      return route.fulfill({ response: res, json: body });
    }
    returns += 1;
    const read = returns;
    if (read === 1) paid(body, answeredEnds);
    await new Promise<void>((resolve) => gates.set(read, resolve));
    if (read === 2) return route.fulfill({ status: 500, json: { error: "down" } });
    return route.fulfill({ response: res, json: body });
  });

  const panel = await openSubscription(page);
  await expect(panel).toContainText("Your free trial");
  open = true;
  await page.evaluate(`document.dispatchEvent(new Event("visibilitychange")); document.dispatchEvent(new Event("visibilitychange"));`);
  await expect.poll(() => gates.size).toBe(2);

  gates.get(2)!();
  await expect.poll(() => returns).toBe(2);
  gates.get(1)!();

  await expect(panel).toContainText(`until ${shownDate(zone, answeredEnds)}`);
  await expect(panel).not.toContainText("Your free trial");
});

test("closing after a return hands focus back to the Subscription row", async ({ inWebApp: page }) => {
  const trialEnds = new Date(Date.now() + 2 * DAY_MS);
  const renewedEnds = new Date(Date.now() + 300 * DAY_MS);
  let zone = "UTC";
  let state: "trial" | "paid" = "trial";
  const reads = await stubProfile(page, (body) => {
    zone = body.timezone;
    if (state === "trial") trial(body, trialEnds);
    else paid(body, renewedEnds);
  });
  const row = page.getByRole("button", { name: /^Subscription/ });
  await page.goto("/#/you");
  await page.reload();
  await expect(row).toBeVisible();
  await row.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", { name: "Subscription" });
  await expect(panel).toContainText("Your free trial");

  state = "paid";
  reads.reset();
  await tabReturns(page);
  await expect(panel).toContainText(`until ${shownDate(zone, renewedEnds)}`);

  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(row).toBeFocused();
});
