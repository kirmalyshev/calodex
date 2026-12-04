// The chat composer's mic (#570, flagged by ieat-app#3494): through the browser's own speech
// recognition, and only once the server's `voice.input` switch is on — `voiceInputEnabled` rides
// the profile, and an account the flag is off for draws no button whether the API is there or not.
// With a stubbed recognizer a result lands in the field and is NOT sent.
import { expect, test } from "./fixtures.ts";

const SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const STUB = `
  window.SpeechRecognition = window.webkitSpeechRecognition = class {
    start() { setTimeout(() => {
      this.onresult({ results: [[{ transcript: "chicken salad and orange juice" }]] });
      this.onend();
    }, 20); }
    stop() { this.onend(); }
  };`;

// The admin's flip has no test backdoor: the profile answer itself is rewritten, the way
// `withProfile` in app-referral.pw.ts does it — the screen reads the same contract field.
async function voiceOn(page: import("@playwright/test").Page) {
  await page.route("**/api/v1/profile", async (route) => {
    const res = await route.fetch();
    const body = await res.json() as Record<string, any>;
    body.voiceInputEnabled = true;
    await route.fulfill({ response: res, json: body });
  });
}

test.describe("the flag off", () => {
  test("no mic is drawn even where the API exists", async ({ inWebApp: page }) => {
    await page.addInitScript(STUB);
    await page.reload();
    await expect(page.locator(".thread, .chat").first()).toBeVisible();
    await expect(page.locator(".cfield .vmic")).toHaveCount(0);
  });

  test("no mic without the API either", async ({ inWebApp: page }) => {
    await expect(page.locator(".thread, .chat").first()).toBeVisible();
    await expect(page.locator(".cfield .vmic")).toHaveCount(0);
  });
});

test.describe("the flag on", () => {
  test.use({ userAgent: SAFARI });
  test("no mic is drawn without the API", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript("delete window.SpeechRecognition; delete window.webkitSpeechRecognition;");
    await page.reload();
    await expect(page.locator(".thread, .chat").first()).toBeVisible();
    await expect(page.locator(".cfield .vmic")).toHaveCount(0);
  });

  test("the words land in the field and nothing is sent", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(STUB);
    await page.reload();
    const mic = page.getByRole("button", { name: "Speak instead of typing" });
    await mic.click();
    await expect(page.locator(".cfield textarea.box")).toHaveValue("chicken salad and orange juice");
    await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
    await expect(page.locator(".thread li.me")).toHaveCount(0);
  });

  // calodex_app#4104: the field's blur stops listening, so the stop press must not take focus from
  // it — or the blur stops first and the click reads "not listening" and starts again.
  test("stopping with the field focused stops, and keeps the words", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(`
      window.SpeechRecognition = window.webkitSpeechRecognition = class {
        start() { window.__starts = (window.__starts ?? 0) + 1;
          setTimeout(() => this.onresult({ results: [[{ transcript: "two eggs" }]] }), 20); }
        stop() { this.onend(); }
      };`);
    await page.reload();
    const box = page.locator(".cfield textarea.box");
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await expect(box).toHaveValue("two eggs");
    await box.focus();
    await page.getByRole("button", { name: "Stop listening" }).click();
    await expect(box).toHaveValue("two eggs");
    await expect(page.getByRole("button", { name: "Send" })).toBeVisible();
    expect(await page.evaluate("window.__starts")).toBe(1);
  });

  test("leaving the screen stops the recognizer", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(`
      window.SpeechRecognition = window.webkitSpeechRecognition = class {
        start() { setTimeout(() => this.onresult({ results: [[{ transcript: "two eggs" }]] }), 20); }
        stop() { window.__stops = (window.__stops ?? 0) + 1; this.onend(); }
      };`);
    await page.reload();
    await page.getByRole("button", { name: "Speak instead of typing" }).click();
    await expect(page.locator(".cfield textarea.box")).toHaveValue("two eggs");
    await page.evaluate("location.hash = '#/'");
    await expect.poll(() => page.evaluate("window.__stops")).toBe(1);
  });

  // The + menu is the phone's chooser and the phone has no Voice tile (ieat-app#3513): four tiles,
  // the same four with the flag on — the mic lives only in the composer's send slot.
  test("the + menu shows the phone's four tiles, and no Voice", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(STUB);
    await page.reload();
    await page.getByRole("button", { name: "Log a meal" }).click();
    await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText(["Photo", "Search", "Text", "Numbers"]);
  });

  // …and at phone width it is the phone's one row, not a wrap (ieat-app#3513).
  test("at 390px the chooser is one row", async ({ inWebApp: page }) => {
    await voiceOn(page);
    await page.addInitScript(STUB);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByRole("button", { name: "Log a meal" }).click();
    const row = page.locator(".cp-wrow");
    const tiles = page.getByRole("menu").getByRole("menuitem");
    await expect(tiles).toHaveCount(4);
    const box = await row.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeLessThanOrEqual(110);
  });
});
