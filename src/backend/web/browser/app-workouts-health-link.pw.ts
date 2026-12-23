// The empty Workouts card's way to the iPhone app (calodex_app#5101): a button in an iPhone's
// browser, a QR code on a computer, neither on Android or with the switch off.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const COMPUTER = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";
const ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36";

/** The suite's web app runs with the switch off; this adds the tag the server writes when it is on. */
const switchOn = (page: Page) => page.route((url) => url.pathname === "/", async (route) => {
  const res = await route.fetch();
  await route.fulfill({ response: res, body: (await res.text()).replace("</head>", '<meta name="eait-health-link" content="1">\n</head>') });
});

const openEmpty = async (page: Page) => {
  await page.goto("/#/you/workouts");
  await page.reload();
  await expect(page.locator(".wks .card h2")).toBeVisible();
};

const button = (page: Page) => page.locator(".wks .card a.cta");
const code = (page: Page) => page.locator(".wks .card .wkscan");

test.describe("in an iPhone's browser", () => {
  test.use({ userAgent: IPHONE });
  test("the button, to the public address", async ({ inWebApp: page }) => {
    await switchOn(page);
    await openEmpty(page);
    await expect(button(page)).toHaveText("Connect Apple Health");
    await expect(button(page)).toHaveAttribute("href", "https://calodex.app/health");
    await expect(code(page)).toHaveCount(0);
  });
  test("nothing with the switch off", async ({ inWebApp: page }) => {
    await openEmpty(page);
    await expect(button(page)).toHaveCount(0);
    await expect(code(page)).toHaveCount(0);
  });
});

test.describe("on a computer", () => {
  test.use({ userAgent: COMPUTER });
  test("the code with its words", async ({ inWebApp: page }) => {
    await switchOn(page);
    await openEmpty(page);
    await expect(code(page).getByRole("img", { name: "Connect Apple Health" })).toBeVisible();
    await expect(code(page)).toContainText("Scan with your iPhone");
    await expect(button(page)).toHaveCount(0);
  });
  test("nothing with the switch off", async ({ inWebApp: page }) => {
    await openEmpty(page);
    await expect(button(page)).toHaveCount(0);
    await expect(code(page)).toHaveCount(0);
  });
});

test.describe("on Android", () => {
  test.use({ userAgent: ANDROID });
  test("the text only", async ({ inWebApp: page }) => {
    await switchOn(page);
    await openEmpty(page);
    await expect(button(page)).toHaveCount(0);
    await expect(code(page)).toHaveCount(0);
  });
});
